import { createHash, timingSafeEqual } from 'node:crypto';
import {
  fetchEldoradoOrder, fetchGameboostOrder, fetchGameboostPayout, fetchMarketplacePage, listGameboostPayouts, marketplaceReady,
  reconcileEldoradoOrders, reconcileGameboostOrders, type MarketplaceOrder,
} from '@/lib/finance-sales';
import { eldoradoReportPage, fetchEldoradoReportOrders } from '@/lib/eldorado-report-orders';
import { accessToken } from '@/lib/marketplaces/eldorado';

export const runtime = 'nodejs';
export const maxDuration = 45;

const hash = (value: string) => createHash('sha256').update(value, 'utf8').digest();
const reply = (data: unknown, status = 200) =>
  Response.json(data, { status, headers: { 'cache-control': 'private, no-store' } });
const id = (value: unknown) => typeof value === 'string' && value !== '.' && value !== '..' && /^[\w.-]{1,100}$/.test(value);
const MAX_BODY_BYTES = 512;

async function readOperation(request: Request) {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type') ?? '') ||
      Number(request.headers.get('content-length')) > MAX_BODY_BYTES || !request.body) return null;
  const reader = request.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let bytes = 0;
  let text = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_BODY_BYTES) {
        await reader.cancel();
        return null;
      }
      text += decoder.decode(value, { stream: true });
    }
    const body: unknown = JSON.parse(text + decoder.decode());
    if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
    return body as Record<string, unknown>;
  } catch {
    return null;
  }
}

function normalizedOrder(order: MarketplaceOrder) {
  const { platform, id, offerId, state, sourceStatus, disputed, date, completedOn, updated, refundDate,
    refundAmount, gross, credited, fee, currency, walletReconciliation } = order;
  const knownStatus = /^(?:delivered|received|canceled|cancelled|refunded|disputed|indispute|delivereddisputed|completed)$/;
  return { platform, id, offerId, state, ...(order.mailboxHash ? { mailboxHash: order.mailboxHash, identityGame: order.identityGame } : {}), sourceStatus: sourceStatus && knownStatus.test(sourceStatus) ? sourceStatus : undefined,
    disputed, date, completedOn, updated, refundDate, refundAmount, gross, credited, fee, currency, walletReconciliation };
}

export async function POST(request: Request): Promise<Response> {
  const secret = process.env.SALES_BRIDGE_SECRET?.trim();
  const header = request.headers.get('authorization');
  if (!secret || !header || !timingSafeEqual(hash(header), hash(`Bearer ${secret}`))) {
    return reply({ error: 'forbidden' }, 403);
  }
  if (new URL(request.url).search) return reply({ error: 'invalid_request' }, 400);
  const body = await readOperation(request);
  if (!body) return reply({ error: 'invalid_request' }, 400);
  const { operation, platform, page, orderId, payoutId } = body;
  const fields = Object.keys(body).length;
  try {
    if (operation === 'status' && fields === 1) {
      const eldorado = marketplaceReady('eldorado');
      return reply({ gameboost: marketplaceReady('gameboost'), eldorado, eldoradoReportOrdersV1: eldorado });
    }
    if (operation === 'report-orders-v1') {
      if (platform !== 'eldorado' || Object.keys(body).some((key) => !['operation', 'platform', 'page', 'cursor'].includes(key))) {
        return reply({ error: 'invalid_request' }, 400);
      }
      const requested = eldoradoReportPage(page, body.cursor);
      if (!requested) return reply({ error: 'invalid_request' }, 400);
      if (!marketplaceReady('eldorado')) return reply({ error: 'marketplace_unavailable' }, 503);
      return reply(await fetchEldoradoReportOrders(requested, await accessToken(), request.signal));
    }
    if ((operation === 'orders' || operation === 'order') && (platform === 'gameboost' || platform === 'eldorado') &&
        fields === 3 && (operation === 'orders' ? typeof page === 'number' && Number.isInteger(page) && page >= 1 && page <= 1000 : id(orderId))) {
      if (!marketplaceReady(platform)) return reply({ error: 'marketplace_unavailable' }, 503);
      const token = platform === 'eldorado' ? await accessToken() : undefined;
      const reconcile = (rows: MarketplaceOrder[]) => token ? reconcileEldoradoOrders(rows, token) : reconcileGameboostOrders(rows);
      if (operation === 'orders') {
        const { orders, received, hasNext } = await fetchMarketplacePage(platform, page as number, token);
        return reply({ orders: (await reconcile(orders)).map(normalizedOrder), received, hasNext });
      }
      const key = orderId as string;
      const order = token ? await fetchEldoradoOrder(key, token) : await fetchGameboostOrder(key);
      if (!order || order.id !== key) return reply({ order: null });
      const [reconciled] = await reconcile([order]);
      return reply({ order: normalizedOrder(reconciled!) });
    }
    if ((operation === 'payouts' && fields === 1) || (operation === 'payout' && fields === 2 && id(payoutId))) {
      if (!marketplaceReady('gameboost')) return reply({ error: 'marketplace_unavailable' }, 503);
      return operation === 'payouts' ? reply({ payouts: await listGameboostPayouts() })
        : reply({ payout: await fetchGameboostPayout(payoutId as string) });
    }
    return reply({ error: 'invalid_request' }, 400);
  } catch {
    return reply({ error: 'upstream_unavailable' }, 502);
  }
}
