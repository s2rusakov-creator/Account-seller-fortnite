/**
 * Order-only scope of Eldorado's official seller API. Nothing returned by this
 * module is evidence of a fee, credit to the wallet or completed withdrawal.
 */
const ordersUrl = 'https://www.eldorado.gg/api/v1/orders/me/seller/orders';
const maxPage = 1000;
const pageSize = 50;
const maxCursorLength = 384; // Still fits the finance bridge's 512-byte body.
const timestampFormat = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
const orderIdFormat = /^[A-Za-z0-9_.-]{1,100}$/;
const moscowDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Moscow' });

const states = {
  Initialized: 'review',
  Paid: 'paid',
  Delivered: 'paid',
  Received: 'paid',
  Disputed: 'review',
  DeliveredDisputed: 'review',
  PendingReview: 'review',
  Completed: 'completed',
  Canceled: 'refunded',
} as const;

type State = keyof typeof states;
type Json = Record<string, unknown>;
const object = (input: unknown): Json => input && typeof input === 'object' && !Array.isArray(input) ? input as Json : {};
const invalidUpstream = () => new Error('Invalid Eldorado seller orders response');

function isOpaqueCursor(input: unknown): input is string {
  // Permit printable ASCII, except quotes and backslashes that would expand
  // when serialized in the bridge's 512-byte JSON request body.
  return typeof input === 'string' && input.length <= maxCursorLength && /^[\x21\x23-\x5b\x5d-\x7e]+$/.test(input);
}

export function eldoradoReportPage(page: unknown, cursor: unknown): { cursorValue?: string } | null {
  if (typeof page !== 'number' || !Number.isInteger(page) || page < 1 || page > maxPage) return null;
  if (page === 1) return cursor === undefined ? {} : null;
  return isOpaqueCursor(cursor) ? { cursorValue: cursor } : null;
}

function instant(value: unknown): number | undefined {
  if (typeof value !== 'string' || !timestampFormat.test(value)) return;
  const parsed = Date.parse(value);
  const day = Date.parse(value.slice(0, 10));
  if (Number.isFinite(parsed) && Number.isFinite(day) && new Date(day).toISOString().slice(0, 10) === value.slice(0, 10)) return parsed;
}

function orderId(input: unknown): input is string {
  return typeof input === 'string' && input !== '.' && input !== '..' && orderIdFormat.test(input);
}

function normalizeOrder(input: unknown) {
  const order = object(input);
  const id = order.id;
  const offerId = order.offerId;
  const created = instant(order.createdDate);
  const current = object(order.state);
  const updated = instant(current.createdDate);
  const rawState = current.state;
  const price = object(order.totalPrice);
  const currency = price.currency;
  const decimal = typeof price.amount === 'number' && /^(\d{1,8})(?:\.(\d{1,2}))?$/.exec(String(price.amount));
  if (!orderId(id) || !orderId(offerId) || created === undefined || updated === undefined ||
      typeof rawState !== 'string' || !Object.hasOwn(states, rawState) ||
      typeof currency !== 'string' || !/^[A-Z]{3}$/.test(currency) || !decimal ||
      (order.hasBeenRefundedPostCompletion != null && typeof order.hasBeenRefundedPostCompletion !== 'boolean')) {
    throw invalidUpstream();
  }

  const status = rawState as State;
  const refunded = order.hasBeenRefundedPostCompletion === true;
  let completed = status === 'Completed' ? updated : undefined;
  if (completed === undefined && (refunded || status === 'Canceled') && Array.isArray(order.stateLogs)) {
    for (const entry of order.stateLogs) {
      const row = object(entry);
      const event = row.state === 'Completed' ? instant(row.createdDate) : undefined;
      if (event !== undefined && event <= updated && (completed === undefined || event > completed)) completed = event;
    }
  }

  return {
    platform: 'eldorado' as const,
    id, offerId,
    state: refunded ? 'refunded' as const : states[status],
    sourceStatus: refunded ? 'refunded' : status.toLowerCase(),
    disputed: status === 'Disputed' || status === 'DeliveredDisputed',
    date: moscowDate.format(completed ?? created),
    completedOn: completed === undefined ? undefined : moscowDate.format(completed),
    updated,
    // A canceled status has an event date; a post-completion flag alone doesn't.
    refundDate: status === 'Canceled' ? moscowDate.format(updated) : undefined,
    gross: Number(decimal[1]) * 100 + Number((decimal[2] ?? '').padEnd(2, '0')),
    currency,
    evidence: 'order_only' as const,
    walletReconciliation: 'unavailable' as const,
  };
}

export async function fetchEldoradoReportOrders({ cursorValue }: { cursorValue?: string }, token: string, signal: AbortSignal) {
  const url = new URL(ordersUrl);
  url.searchParams.set('displayFilter', 'DisplaySellingOrders');
  url.searchParams.set('pageSize', String(pageSize));
  url.searchParams.set('isAscendingDateOrder', 'false');
  if (cursorValue !== undefined) {
    url.searchParams.set('cursorValue', cursorValue);
    url.searchParams.set('pageDirection', 'Next');
  }
  const response = await fetch(url, {
    method: 'GET',
    headers: { accept: 'application/json', authorization: 'Bearer ' + token },
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(9000)]),
  });
  if (!response.ok) throw new Error('Eldorado seller orders unavailable');

  const payload = object(await response.json());
  const rows = payload.results === null ? [] : payload.results;
  if (!Array.isArray(rows) || rows.length > pageSize) throw invalidUpstream();
  const next = payload.nextPageCursor;
  let nextCursor: string | null = null;
  if (next != null) {
    if (!isOpaqueCursor(next) || !rows.length || next === cursorValue) throw invalidUpstream();
    nextCursor = next;
  }
  // Reject a damaged page instead of advancing the cursor and dropping orders.
  const orders = rows.map(normalizeOrder);
  if (new Set(orders.map((order) => order.id)).size !== orders.length) throw invalidUpstream();
  return { orders, received: rows.length, hasNext: nextCursor !== null, nextCursor };
}
