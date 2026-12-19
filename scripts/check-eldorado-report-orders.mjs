import test from 'node:test';
import assert from 'node:assert/strict';
import { POST } from '../src/app/api/finance-sales/route.ts';

const bridgeSecret = 'finance-bridge-fixture';
const cursorValue = 'ZX+/Vg==';
const urlSafeCursor = 'next_seller-cursor';
const request = (body, auth = 'Bearer ' + bridgeSecret) =>
  new Request('https://seller.example/api/finance-sales', {
    method: 'POST', headers: { authorization: auth, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
const page = (page, extra = {}) => ({ operation: 'report-orders-v1', platform: 'eldorado', page, ...extra });
const order = (id, status, extra = {}) => ({
  id, offerId: 'fixture-offer-' + id, totalPrice: { amount: 17.45, currency: 'USD' },
  createdDate: '2025-11-06T12:00:00Z', state: { state: status, createdDate: '2025-11-09T22:00:00Z' },
  ...extra,
});

test('official Eldorado bridge is read-only, cursor based, minimal, and fails closed', async (t) => {
  const priorFetch = globalThis.fetch;
  process.env.SALES_BRIDGE_SECRET = bridgeSecret;
  delete process.env.ELDORADO_CLIENT_ID;
  delete process.env.ELDORADO_CLIENT_SECRET;
  const calls = [];
  let getOrders;
  globalThis.fetch = async (target, options) => {
    const url = new URL(target);
    calls.push({ method: options.method, path: url.pathname });
    assert.equal(url.origin, 'https://www.eldorado.gg');
    assert.equal(options.cache, 'no-store');
    assert.equal(options.redirect, 'error');
    if (url.pathname === '/api/authentication/seller/token') {
      assert.equal(options.method, 'POST');
      assert.deepEqual(JSON.parse(options.body), { clientId: 'fixture-client', clientSecret: 'fixture-client-secret' });
      return Response.json({ accessToken: 'official-token-fixture', expiresIn: 900 });
    }
    assert.equal(url.pathname, '/api/v1/orders/me/seller/orders');
    assert.equal(options.method, 'GET');
    assert.deepEqual(options.headers, { accept: 'application/json', authorization: 'Bearer official-token-fixture' });
    assert.ok(options.signal instanceof AbortSignal);
    assert.equal(url.searchParams.get('displayFilter'), 'DisplaySellingOrders');
    assert.equal(url.searchParams.get('isAscendingDateOrder'), 'false');
    assert.equal(url.searchParams.get('pageSize'), '50');
    assert.ok(!url.searchParams.has('pageIndex') && !url.searchParams.has('cursorColumn'));
    return getOrders(url.searchParams);
  };

  let opaque;
  try {
    await t.test('advertises only the presence of both seller credentials; never queries status or bad requests upstream', async () => {
      assert.deepEqual((await (await POST(request({ operation: 'status' }))).json()).eldoradoReportOrdersV1, false);
      assert.equal((await POST(request(page(1)))).status, 503);
      process.env.ELDORADO_CLIENT_ID = 'fixture-client';
      process.env.ELDORADO_CLIENT_SECRET = ' ';
      assert.equal((await (await POST(request({ operation: 'status' }))).json()).eldoradoReportOrdersV1, false);
      process.env.ELDORADO_CLIENT_SECRET = 'fixture-client-secret';
      assert.equal((await (await POST(request({ operation: 'status' }))).json()).eldoradoReportOrdersV1, true);
      assert.equal((await POST(request(page(1), 'Bearer wrong'))).status, 403);
      for (const body of [page('1'), page(0), page(1001), page(1, { cursor: 'YWJj' }), page(2),
        page(2, { cursor: 'a'.repeat(385) }), page(2, { cursor: 'a b' }), page(2, { cursor: 'a\n' }),
        page(2, { cursor: 'a\0b' }), page(2, { cursor: 'a"b' }), page(2, { cursor: 'a\\b' }),
        page(1, { cursor: null }), page(1, { platform: 'gameboost' }), page(1, { cursorColumn: 'something' }),
        page(1, { operation: 'report-orders-v1', url: 'https://example.test' })]) {
        assert.equal((await POST(request(body))).status, 400, JSON.stringify(body));
      }
      assert.equal(calls.length, 0);
    });

    await t.test('reads exactly one documented list request and exposes no private fields, fees or wallet amounts', async () => {
      getOrders = (params) => {
        assert.ok(!params.has('cursorValue') && !params.has('pageDirection'));
        return Response.json({ results: [
          order('fixture-1', 'Completed', {
            buyerId: 'private-buyer', buyerUsername: 'private-name', accountDetails: 'private-account',
            credited: 17, sellerPayments: { sellerFees: 1 }, refundAmount: 5, walletReconciliation: 'matched',
            latestDispute: { explanation: 'private-dispute' },
          }),
          order('fixture-2', 'Completed', { hasBeenRefundedPostCompletion: true }),
          order('fixture-3', 'Canceled', { stateLogs: [
            { state: 'Completed', createdDate: '2025-11-08T12:00:00Z' },
            { state: 'Completed', createdDate: '2025-11-19T12:00:00Z' },
          ] }),
          order('fixture-4', 'Canceled'),
        ], nextPageCursor: cursorValue, previousPageCursor: 'private-previous-cursor' });
      };
      const response = await POST(request(page(1)));
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('cache-control'), 'private, no-store');
      const output = await response.text();
      assert.doesNotMatch(output, /private|buyer|credit|sellerPayment|refundAmount|matched|official-token|fixture-client/i);
      const result = JSON.parse(output);
      assert.equal(result.received, 4);
      assert.equal(result.hasNext, true);
      assert.equal(result.nextCursor, cursorValue);
      opaque = result.nextCursor;
      assert.deepEqual(result.orders[0], {
        platform: 'eldorado', id: 'fixture-1', offerId: 'fixture-offer-fixture-1', state: 'completed',
        sourceStatus: 'completed', disputed: false, date: '2025-11-10', completedOn: '2025-11-10',
        updated: Date.parse('2025-11-09T22:00:00Z'), gross: 1745, currency: 'USD',
        evidence: 'order_only', walletReconciliation: 'unavailable',
      });
      assert.equal(result.orders[1].state, 'refunded');
      assert.equal(result.orders[1].completedOn, '2025-11-10');
      assert.equal(result.orders[1].refundDate, undefined);
      assert.equal(result.orders[2].completedOn, '2025-11-08');
      assert.equal(result.orders[2].refundDate, '2025-11-10');
      assert.equal(result.orders[3].sourceStatus, 'canceled');
      assert.equal(result.orders[3].completedOn, undefined);
      assert.deepEqual(calls, [
        { method: 'POST', path: '/api/authentication/seller/token' },
        { method: 'GET', path: '/api/v1/orders/me/seller/orders' },
      ]);
    });

    await t.test('replays the opaque cursor only as cursorValue and normalizes states conservatively', async () => {
      getOrders = (params) => {
        assert.equal(params.get('cursorValue'), cursorValue);
        assert.equal(params.get('pageDirection'), 'Next');
        const states = ['Paid', 'Delivered', 'Received', 'Initialized', 'PendingReview', 'Disputed', 'DeliveredDisputed'];
        return Response.json({ results: states.map((status, i) => order('second-' + i, status)), nextPageCursor: urlSafeCursor });
      };
      const response = await POST(request(page(2, { cursor: opaque })));
      assert.equal(response.status, 200);
      const result = await response.json();
      assert.equal(result.received, 7);
      assert.deepEqual(result.orders.map((record) => record.state), ['paid', 'paid', 'paid', 'review', 'review', 'review', 'review']);
      assert.deepEqual(result.orders.map((record) => record.disputed), [false, false, false, false, false, true, true]);
      assert.ok(result.orders.every((record) => record.completedOn === undefined && record.evidence === 'order_only'));
      assert.equal(result.nextCursor, urlSafeCursor);
      assert.equal(result.hasNext, true);
      getOrders = (params) => {
        assert.equal(params.get('cursorValue'), urlSafeCursor);
        assert.equal(params.get('pageDirection'), 'Next');
        return Response.json({ results: [order('last', 'Paid')], nextPageCursor: null });
      };
      const finalResponse = await POST(request(page(3, { cursor: result.nextCursor })));
      assert.equal(finalResponse.status, 200);
      const finalPage = await finalResponse.json();
      assert.equal(finalPage.nextCursor, null);
      assert.equal(finalPage.hasNext, false);
      assert.equal(calls.length, 4);
    });

    await t.test('never drops invalid items or advances looping/broken pages, never falls back to private upstream routes', async () => {
      for (const payload of [
        { results: [order('bad-price', 'Completed', { totalPrice: { amount: 0.001, currency: 'USD' } })] },
        { results: [order('bad-date', 'Completed', { createdDate: '2025-02-30T12:00:00Z' })] },
        { results: [order('unknown', 'Unknown')] },
        { results: [order('same', 'Completed'), order('same', 'Paid')] },
        { results: Array.from({ length: 51 }, (_, i) => order('many-' + i, 'Completed')) },
        { results: [order('repeat', 'Paid')], nextPageCursor: cursorValue },
        { results: [order('bad-cursor', 'Paid')], nextPageCursor: 'a'.repeat(385) },
        { results: [order('bad-cursor', 'Paid')], nextPageCursor: 'with space' },
        { results: [order('bad-cursor', 'Paid')], nextPageCursor: 'hidden\r' },
        { results: [order('bad-cursor', 'Paid')], nextPageCursor: 'invalid"cursor' },
        { results: [], nextPageCursor: 'empty-but-not-done' },
        { items: [] },
      ]) {
        getOrders = () => Response.json(payload);
        const response = await POST(request(page(2, { cursor: opaque })));
        assert.equal(response.status, 502);
        assert.deepEqual(await response.json(), { error: 'upstream_unavailable' });
      }
      for (const status of [401, 403, 429, 500]) {
        const before = calls.length;
        getOrders = () => Response.json({ note: 'private-upstream-error' }, { status });
        const response = await POST(request(page(2, { cursor: opaque })));
        assert.equal(response.status, 502);
        assert.deepEqual(await response.json(), { error: 'upstream_unavailable' });
        assert.equal(calls.length - before, 1);
      }
      getOrders = () => Response.json({ results: null, nextPageCursor: null });
      assert.deepEqual(await (await POST(request(page(1)))).json(), { orders: [], received: 0, hasNext: false, nextCursor: null });
    });
  } finally {
    globalThis.fetch = priorFetch;
    delete process.env.SALES_BRIDGE_SECRET;
    delete process.env.ELDORADO_CLIENT_ID;
    delete process.env.ELDORADO_CLIENT_SECRET;
  }
});
