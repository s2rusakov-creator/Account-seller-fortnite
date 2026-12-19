import test from 'node:test';
import assert from 'node:assert/strict';
import { POST } from '../src/app/api/finance-sales/route.ts';

const request = (body, authorization = 'Bearer bridge-secret', url = 'https://seller.example/api/finance-sales') =>
  new Request(url, { method: 'POST', headers: { authorization, 'content-type': 'application/json' }, body: JSON.stringify(body) });
const eur = (amount) => ({ amount, value: amount / 100, currency: { code: 'EUR' } });

test('finance bridge authenticates separately, validates operations, and hides private marketplace data', async () => {
  const previous = { ...process.env };
  const originalFetch = globalThis.fetch;
  let calls = 0;
  let eldoToken = 0;
  Object.assign(process.env, {
    SALES_BRIDGE_SECRET: 'bridge-secret', GAMEBOOST_API_KEY: 'seller-gameboost', GAMEBOOST_SALES_API_KEY: '',
    ELDORADO_CLIENT_ID: 'seller-eldorado', ELDORADO_CLIENT_SECRET: 'seller-eldorado-secret',
  });
  globalThis.fetch = async (target, options) => {
    calls++;
    const url = new URL(target);
    if (url.pathname === '/api/authentication/seller/token') {
      eldoToken++;
      assert.equal(options.method, 'POST');
      return Response.json({ accessToken: 'secret-eldorado' });
    }
    assert.equal(options.method, 'GET');
    assert.equal(options.redirect, 'error');
    if (url.origin === 'https://www.eldorado.gg') {
      assert.equal(options.headers.authorization, 'Bearer secret-eldorado');
      const order = { id: 'real-order', offerId: 'listing', totalPrice: { amount: 10, currency: 'USD' },
        state: { state: 'Completed', createdDate: '2025-11-09T22:00:00Z' }, accountCredentials: 'private' };
      if (url.pathname.endsWith('/seller/orders')) return Response.json({ items: [order] });
      if (url.pathname.endsWith('/real-order')) return Response.json({ ...order, sellerPayments: { sellerFees: { amount: 2, currency: 'USD' } } });
      return Response.json({ results: [{ orderId: 'real-order', id: 'payment-e', value: { amount: 8, currency: 'USD' } }] });
    }
    assert.equal(url.origin, 'https://api.gameboost.com');
    assert.equal(options.headers.authorization, 'Bearer seller-gameboost');
    if (url.pathname === '/v2/payments') {
      assert.equal(url.searchParams.get('filter[type]'), 'account_sale,account_sale_cancellation');
      return Response.json({ data: [6000, -6000, 6000].map((amount, index) => ({ id: index + 1, order_id: 12,
        type: amount < 0 ? 'account_sale_cancellation' : 'account_sale', amount_eur: eur(amount), note: 'private' })) });
    }
    if (url.pathname === '/v2/payouts/44') return Response.json({ data: {
      id: 44, status: 'completed', completed_at: '2025-11-09T22:00:00Z', requested_amount_eur: eur(6000),
      received_amount_eur: eur(5750), note: 'private',
    } });
    assert.equal(url.pathname, '/v2/account-orders');
    return Response.json({ data: [{ id: 12, status: 'delivered', completed_at: '2025-11-09T22:00:00Z', price: eur(7000),
      seller_fee: eur(1000), seller_earnings: eur(6000), buyer: 'private' }] });
  };
  try {
    delete process.env.SALES_BRIDGE_SECRET;
    assert.equal((await POST(request({ operation: 'status' }))).status, 403);
    process.env.SALES_BRIDGE_SECRET = 'bridge-secret';
    assert.equal((await POST(request({ operation: 'status' }, 'Bearer wrong'))).status, 403);
    assert.equal((await POST(request({ operation: 'order', platform: 'gameboost', orderId: '..' }))).status, 400);
    assert.equal((await POST(request({ operation: 'order', platform: 'gameboost', orderId: '.' }))).status, 400);
    assert.equal((await POST(request({ operation: 'orders', platform: 'eldorado', page: 0 }))).status, 400);
    assert.equal((await POST(request({ operation: 'orders', platform: 'gameboost', page: 2, url: 'https://example.com' }))).status, 400);
    assert.equal((await POST(request({ operation: 'status' }, undefined, 'https://seller.example/api/finance-sales?key=x'))).status, 400);
    assert.equal((await POST(request({ operation: 'order', platform: 'gameboost', orderId: 'A'.repeat(1000) }))).status, 400);
    assert.equal(calls, 0);
    assert.deepEqual(await (await POST(request({ operation: 'status' }))).json(), { gameboost: true, eldorado: true });
    const sales = await (await POST(request({ operation: 'orders', platform: 'gameboost', page: 1 }))).json();
    assert.equal(sales.orders[0].walletReconciliation, 'matched');
    assert.equal(sales.orders[0].credited, 6000);
    const eldo = await (await POST(request({ operation: 'orders', platform: 'eldorado', page: 1 }))).json();
    assert.equal(eldo.orders[0].date, '2025-11-10');
    assert.equal(eldo.orders[0].fee, 200);
    assert.equal(eldo.orders[0].walletReconciliation, 'matched');
    assert.equal(eldoToken, 1);
    const payout = await (await POST(request({ operation: 'payout', payoutId: '44' }))).json();
    assert.deepEqual(payout.payout, { reference: '44', date: '2025-11-10', amount: 6000, fee: 250 });
    assert.doesNotMatch(JSON.stringify({ sales, eldo, payout }), /seller-gameboost|secret-eldorado|private/);
  } finally {
    process.env = previous;
    globalThis.fetch = originalFetch;
  }
});
