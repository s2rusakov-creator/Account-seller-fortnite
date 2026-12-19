import test from 'node:test';
import assert from 'node:assert/strict';
import { POST } from '../src/app/api/finance-sales/route.ts';
import { reconcileGameboostOrders } from '../src/lib/finance-sales.ts';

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
    assert.deepEqual(await (await POST(request({ operation: 'status' }))).json(), { gameboost: true, eldorado: true, eldoradoReportOrdersV1: true });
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

test('signed GameBoost ledger follows pagination and ignores duplicate payment ids and unrelated orders', async () => {
  const previous = { ...process.env };
  const originalFetch = globalThis.fetch;
  process.env.GAMEBOOST_SALES_API_KEY = 'test-key';
  const monetary = (amount, code = 'EUR') => ({ amount, value: amount / 100, currency: { code } });
  const payment = (id, order, type, eur, usd) => ({ id, order_id: order, type,
    amount_eur: monetary(eur), ...(usd === undefined ? {} : { amount_usd: monetary(usd, 'USD') }) });
  const sale = 'account_sale';
  const reversal = 'account_sale_cancellation';
  const order = (id, state = 'completed', currency = 'EUR') => ({ platform: 'gameboost', id, state, currency, credited: 9000 });
  const firstSale = payment(1, 'sale', sale, 9000);
  const pages = [];
  globalThis.fetch = async (target, options) => {
    const url = new URL(target);
    assert.equal(url.origin + url.pathname, 'https://api.gameboost.com/v2/payments');
    assert.equal(options.method, 'GET');
    assert.equal(url.searchParams.get('filter[type]'), `${sale},${reversal}`);
    const page = url.searchParams.get('page');
    pages.push(page);
    return Response.json({ meta: { last_page: 2 }, data: page === '1' ? [
      firstSale, payment(2, 'sale', reversal, -9000), payment(3, 'usd', sale, 8900, 9000),
      payment(4, 'refund', sale, 9000), payment(5, 'open', sale, 9000), payment(90, 'unknown', sale, 99999),
    ] : [
      firstSale, payment(6, 'sale', sale, 9000), payment(7, 'refund', reversal, -9000),
      payment(8, 'invalid', reversal, 10), { ...payment(9, 'wrong-order', sale, 1000), serviceable_id: 'sale' },
    ] });
  };
  try {
    const result = await reconcileGameboostOrders([
      order('sale'), order('usd', 'completed', 'USD'), order('refund', 'refunded'), order('open', 'refunded'),
      order('refund-without-entries', 'refunded'), order('invalid'), order('paid', 'paid'),
    ]);
    assert.deepEqual(pages, ['1', '2']);
    assert.deepEqual(result.map((order) => order.walletReconciliation),
      ['matched', 'matched', 'matched', 'mismatch', 'missing', 'unavailable', undefined]);
    assert.equal(result[0].credited, 9000);
  } finally { process.env = previous; globalThis.fetch = originalFetch; }
});
