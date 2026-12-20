import { createHmac, createHash } from 'node:crypto';
type Platform = 'gameboost' | 'eldorado';
const localDateFormat = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Moscow' });
const todayInMoscow = (date: Date) => localDateFormat.format(date);

function cents(input: string): number | undefined {
  if (!/^\d{1,8}(?:[.,]\d{1,2})?$/.test(input)) return;
  const [whole, fraction = ''] = input.split(/[.,]/);
  return Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
}

const GAMEBOOST = 'https://api.gameboost.com/v2';
const ELDORADO = 'https://www.eldorado.gg';

type Json = Record<string, unknown>;
const object = (value: unknown): Json => value && typeof value === 'object' && !Array.isArray(value) ? value as Json : {};
const text = (value: unknown): string => typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '';
const orderId = (value: unknown) => {
  const key = text(value);
  return key !== '.' && key !== '..' && /^[\w.-]{1,100}$/.test(key) ? key : undefined;
};
const amount = (value: unknown) => cents(text(value));

function gameboostMoney(value: unknown, currency = 'EUR'): number | undefined {
  if (typeof value !== 'object' || value === null) return amount(value);
  const money = object(value);
  // GameBoost returns integer minor units plus a decimal value in major units.
  const minor = money.amount;
  if (object(money.currency).code !== currency || typeof minor !== 'number' || !Number.isSafeInteger(minor) || minor < 0 ||
      (money.value != null && amount(money.value) !== minor)) return;
  return minor;
}

function instant(value: unknown): number | undefined {
  const raw = text(value);
  if (!raw) return;
  const numeric = Number(raw);
  const timestamp = Number.isFinite(numeric) ? (numeric < 1e11 ? numeric * 1000 : numeric) : Date.parse(raw);
  if (Number.isFinite(timestamp) && timestamp > 0 && timestamp < 8.64e15) return timestamp;
}

// Account identifiers stay inside the authenticated finance bridge.
function deliveryIdentity(value: unknown, game: string) {
  const secret = process.env.SALES_BRIDGE_SECRET?.trim();
  if (!secret) return {};
  const emails = new Set<string>();
  function visit(v: unknown) {
    if (typeof v === 'string') {
      for (const m of v.matchAll(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/ig)) emails.add(m[0].toLowerCase());
    } else if (v && typeof v === 'object') {
      for (const [k,x] of Object.entries(v)) if (!/password|secret|token|backup/i.test(k)) visit(x);
    }
  }
  visit(value);
  if (emails.size !== 1) return {};
  const identityGame = /^brawl stars$/i.test(game) ? 'bs' : /^fortnite$/i.test(game) ? 'fn' : undefined;
  return { mailboxHash: createHmac('sha256',createHash('sha256').update('market-v1:'+secret).digest('hex')).update('account-v1:'+Array.from(emails)[0]).digest('hex'), identityGame } as const;
}

function eldoradoIdentity(detail: Json) {
  const row = { ...detail, ...object(detail.order) };
  const offer = object(row.offer);
  return deliveryIdentity([row.accountDeliveryDetails, row.accountDetails, row.accountLogin,
    row.deliveryDetails, offer.accountDeliveryDetails], text(row.gameName ?? offer.gameName ?? object(row.game).name));
}

export interface MarketplaceOrder {
  mailboxHash?: string;
  identityGame?: string;
  platform: Platform;
  id: string;
  offerId?: string;
  state: 'paid' | 'completed' | 'refunded' | 'review';
  sourceStatus?: string;
  disputed?: boolean;
  date?: string;
  completedOn?: string;
  updated?: number;
  refundDate?: string;
  refundAmount?: number;
  gross?: number;
  credited?: number;
  fee?: number;
  currency?: string;
  walletReconciliation?: 'matched' | 'mismatch' | 'missing' | 'unavailable';
}

export function gameboostOrder(value: unknown): MarketplaceOrder | null {
  const row = object(value);
  const id = orderId(row.id);
  if (!id) return null;
  const status = text(row.status).toLowerCase();
  const completed = instant(row.completed_at);
  const purchased = instant(row.purchased_at ?? row.sold_at);
  const refunded = instant(row.refunded_at);
  if (status === 'pending' && !purchased && !completed) return null;
  const stage = refunded || ['refunded', 'canceled', 'cancelled'].includes(status) ? 'refunded'
    : completed && !row.dispute_case_id ? 'completed'
    : row.dispute_case_id ? 'review'
    : purchased || status === 'in_delivery' || status === 'delivered' ? 'paid' : 'review';
  const date = completed ?? purchased ?? instant(row.created_at);
  const currency = text(object(object(row.price).currency).code ?? row.currency ?? row.currencyCode ?? 'EUR').toUpperCase();
  const gross = gameboostMoney(row.price, currency);
  const credited = row.seller_earnings_estimated === true ? undefined : gameboostMoney(row.seller_earnings, currency);
  const fee = gameboostMoney(row.seller_fee, currency);
  const inferredFee = row.seller_fee == null && gross !== undefined && credited !== undefined && credited <= gross
    ? gross - credited : undefined;
  return {
    ...(stage==='completed' && !row.is_disputed ? deliveryIdentity([row.credentials,row.offer_credentials],text(object(row.game).name)) : {}),
    platform: 'gameboost', id, offerId: orderId(row.account_offer_id ?? row.account_id ?? object(row.account_offer).id),
    state: stage, sourceStatus: status || undefined,
    disputed: !!row.dispute_case_id,
    date: date === undefined ? undefined : todayInMoscow(new Date(date)), updated: instant(row.updated_at),
    completedOn: completed === undefined ? undefined : todayInMoscow(new Date(completed)),
    refundDate: stage === 'refunded' && (refunded ?? instant(row.updated_at))
      ? todayInMoscow(new Date((refunded ?? instant(row.updated_at))!)) : undefined,
    refundAmount: gameboostMoney(row.refund_amount ?? row.refunded_amount, currency),
    gross, fee: fee ?? inferredFee,
    credited: row.seller_fee != null && fee === undefined ? undefined : credited, currency,
  };
}

function money(value: unknown, fallbackCurrency?: string): { value: number; currency: string } | undefined {
  const field = object(value);
  const number = amount(field.amount ?? field.value ?? value);
  const currency = text(field.currency ?? field.currencyCode ?? fallbackCurrency).toUpperCase();
  if (number !== undefined && /^[A-Z]{3}$/.test(currency)) return { value: number, currency };
}

export function eldoradoOrder(value: unknown): MarketplaceOrder | null {
  const item = object(value);
  const row = { ...item, ...object(item.order) };
  const id = orderId(row.orderId ?? row.sellerOrderId ?? row.id);
  if (!id) return null;
  const currentState = object(row.state);
  const status = text(currentState.state ?? row.orderStatus ?? row.status ?? row.state).toLowerCase().replace(/[-_/\s]/g, '');
  const stateDate = instant(currentState.createdDate);
  const completeStatus = status === 'completed' || status === 'complete';
  const refundStatus = ['refunded', 'cancelled', 'canceled'].includes(status);
  const completed = instant(row.completedAt ?? row.completedDate ?? row.completionDate) ?? (completeStatus ? stateDate : undefined);
  const refunded = instant(row.refundedAt ?? row.refundedDate ?? row.cancelledAt ?? row.canceledAt) ??
    (refundStatus ? stateDate : undefined);
  if (['pending', 'awaitingpayment', 'unpaid', 'created'].includes(status) && !completed) return null;
  const state = refunded || refundStatus ? 'refunded'
    : ['disputed', 'indispute', 'delivereddisputed'].includes(status) ? 'review'
    : completeStatus || (!currentState.state && completed) ? 'completed'
    : ['paid', 'pendingdelivery', 'indelivery', 'delivered', 'received', 'paymentcompleted', 'waitingfordelivery'].includes(status) ? 'paid'
    : 'review';
  const listing = object(row.offer ?? row.flexibleOffer);
  const currency = text(row.currency ?? row.currencyCode);
  const gross = money(row.totalPrice ?? row.totalAmount ?? row.price, currency);
  const refund = money(row.refundAmount ?? row.refundedAmount, gross?.currency);
  const date = completed ?? (state === 'completed' ? undefined :
    instant(row.paidAt ?? row.purchaseDate ?? row.createdAt ?? row.creationDate ?? row.createdDate));
  return {
    platform: 'eldorado', id, offerId: orderId(row.offerId ?? row.flexibleOfferId ?? row.listingId ?? listing.id),
    state, date: date === undefined ? undefined : todayInMoscow(new Date(date)),
    completedOn: completed === undefined ? undefined : todayInMoscow(new Date(completed)),
    sourceStatus: status || undefined,
    disputed: ['disputed', 'indispute', 'delivereddisputed'].includes(status),
    updated: instant(row.updatedAt ?? row.updatedDate ?? row.lastModifiedAt) ?? stateDate,
    refundDate: refunded ? todayInMoscow(new Date(refunded)) : undefined,
    refundAmount: refund?.currency === gross?.currency ? refund?.value : undefined,
    gross: gross?.value, currency: gross?.currency,
  };
}

async function requestJson(url: string, label: string, token?: string, signal?: AbortSignal): Promise<unknown> {
  const response = await fetch(url, {
    method: 'GET',
    headers: {
      accept: 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    cache: 'no-store', redirect: 'error', signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(4000)]) : AbortSignal.timeout(7000),
  });
  if (!response.ok) throw new Error(`${label}: HTTP ${response.status}`);
  return response.json();
}

const gameKey = () => process.env.GAMEBOOST_SALES_API_KEY?.trim() || process.env.GAMEBOOST_API_KEY?.trim();
const eldoradoId = () => process.env.ELDORADO_CLIENT_ID?.trim();
const eldoradoSecret = () => process.env.ELDORADO_CLIENT_SECRET?.trim();

export function marketplaceReady(platform: Platform): boolean {
  return platform === 'gameboost' ? !!gameKey() : !!(eldoradoId() && eldoradoSecret());
}

function rowsOf(value: unknown, fields: string[]): unknown[] {
  if (Array.isArray(value)) return value;
  const payload = object(value);
  for (const field of fields) if (Array.isArray(payload[field])) return payload[field];
  if (payload.data && typeof payload.data === 'object') {
    for (const field of fields) {
      const rows = object(payload.data)[field];
      if (Array.isArray(rows)) return rows;
    }
  }
  throw new Error('Площадка вернула неизвестный формат списка заказов');
}

function marketplacePage(data: unknown, platform: Platform, page: number, limit: number) {
  const raw = rowsOf(data, platform === 'gameboost' ? ['data'] : ['orders', 'sellerOrders', 'items', 'results', 'data']);
  const rows = raw.map(platform === 'gameboost' ? gameboostOrder : eldoradoOrder);
  const envelope = object(data);
  const lastPage = Number(object(envelope.meta).last_page ?? envelope.totalPages ?? object(envelope.data).totalPages);
  const hasNext = Number.isFinite(lastPage) ? page < lastPage : raw.length >= limit;
  return { orders: rows.filter((order): order is MarketplaceOrder => !!order), received: raw.length, hasNext };
}

export async function fetchEldoradoOrdersPage(page: number, token?: string) {
  const limit = 50;
  const data = await requestJson(`${ELDORADO}/api/v1/orders/me/seller/orders?pageIndex=${page - 1}&pageSize=${limit}`, 'Eldorado заказы', token);
  return marketplacePage(data, 'eldorado', page, limit);
}

export async function fetchMarketplacePage(platform: Platform, page: number, token?: string) {
  if (platform === 'eldorado') return fetchEldoradoOrdersPage(page, token);
  const limit = 50;
  const data = await requestJson(`${GAMEBOOST}/account-orders?sort=-updated_at&per_page=${limit}&page=${page}`, 'GameBoost заказы', gameKey());
  return marketplacePage(data, platform, page, limit);
}

async function eldoradoOrderWithCommission(order: MarketplaceOrder, token: string, signal: AbortSignal): Promise<MarketplaceOrder> {
  const url = `${ELDORADO}/api/v1/orders/me/${encodeURIComponent(order.id)}?cancelLockGroup=Control`;
  let payload: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (signal.aborted) return order;
    try {
      payload = await requestJson(url, 'Eldorado детали заказа', token, signal);
      break;
    } catch (error) {
      if (attempt || (error instanceof Error && /HTTP 4(?!08|29)\d{2}/.test(error.message))) return order;
    }
  }
  const detail = object(object(payload).data ?? payload);
  const current = eldoradoOrder(detail);
  if (!current || current.id !== order.id || (current.updated && order.updated && current.updated < order.updated)) return order;
  if (current.state === 'refunded' || (current.state === 'review' && current.sourceStatus?.includes('disput'))) {
    return { ...order, state: current.state, sourceStatus: current.sourceStatus, disputed: current.disputed, updated: current.updated ?? order.updated,
      refundDate: current.refundDate, refundAmount: current.refundAmount, completedOn: current.completedOn ?? order.completedOn };
  }
  if (current.state !== 'completed' || current.gross !== order.gross || current.currency !== order.currency ||
      order.gross === undefined || order.currency === undefined) return order;
  const sellerPayments = object({ ...detail, ...object(detail.order) }.sellerPayments);
  const fee = money(sellerPayments.sellerFees);
  if (!fee || fee.currency !== order.currency || fee.value > order.gross) return order;
  return { ...order, ...eldoradoIdentity(detail), date: current.date ?? order.date, completedOn: current.completedOn ?? order.completedOn,
    fee: fee.value, credited: order.gross - fee.value };
}

async function eldoradoWalletCredits(ids: Set<string>, token: string, signal: AbortSignal) {
  const credits = new Map<string, ReturnType<typeof money> | null>();
  const paymentIds = new Set<string>();
  const cursors = new Set<string>();
  const url = new URL(`${ELDORADO}/api/userpayment/me/payments`);
  url.search = new URLSearchParams({ pageSize: '50', pageDirection: 'Next', paymentsCategory: 'Sales' }).toString();
  try {
    for (let page = 0; page < 10 && credits.size < ids.size; page++) {
      const payload = await requestJson(url.href, 'Eldorado история продаж', token, signal);
      for (const payment of rowsOf(payload, ['results']).map(object)) {
        const order = orderId(payment.orderId);
        const paymentId = orderId(payment.id);
        if (!order || !ids.has(order) || (paymentId && paymentIds.has(paymentId))) continue;
        if (paymentId) paymentIds.add(paymentId);
        credits.set(order, credits.has(order) ? null : money(payment.value) ?? null);
      }
      const cursor = text(object(payload).nextPageCursor);
      if (!cursor || cursors.has(cursor)) break;
      cursors.add(cursor);
      url.searchParams.set('cursorValue', cursor);
    }
    return { credits, unavailable: false };
  } catch {
    return { credits, unavailable: true };
  }
}

export async function reconcileEldoradoOrders(orders: MarketplaceOrder[], token: string): Promise<MarketplaceOrder[]> {
  const completed = orders.filter((order) => order.platform === 'eldorado' && order.state === 'completed');
  if (!completed.length) return orders;
  const signal = AbortSignal.timeout(15000);
  const wallet = eldoradoWalletCredits(new Set(completed.map((order) => order.id)), token, signal);
  const details = new Map<string, MarketplaceOrder>();
  for (let index = 0; index < completed.length && !signal.aborted; index += 5) {
    const batch = await Promise.all(completed.slice(index, index + 5).map((order) => eldoradoOrderWithCommission(order, token, signal)));
    for (const order of batch) details.set(order.id, order);
  }
  const { credits, unavailable } = await wallet;
  return orders.map((listed) => {
    if (listed.platform !== 'eldorado') return listed;
    const order = details.get(listed.id) ?? listed;
    if (order.state !== 'completed' || order.credited === undefined) return order;
    const entry = credits.get(order.id);
    return {
      ...order,
      walletReconciliation: entry === null ? 'unavailable'
        : entry === undefined ? (unavailable ? 'unavailable' : 'missing')
        : entry.currency === order.currency && entry.value === order.credited ? 'matched' : 'mismatch',
    };
  });
}

export async function fetchGameboostOrder(id: string): Promise<MarketplaceOrder | null> {
  const key = gameKey();
  if (!key || !orderId(id)) throw new Error('GameBoost Seller API не настроен или неверный ID заказа');
  return gameboostOrder(object(await requestJson(`${GAMEBOOST}/account-orders/${encodeURIComponent(id)}`, 'GameBoost заказ', key)).data);
}

export async function fetchEldoradoOrder(id: string, token: string): Promise<MarketplaceOrder | null> {
  if (!orderId(id)) return null;
  const url = `${ELDORADO}/api/v1/orders/me/${encodeURIComponent(id)}?cancelLockGroup=Control`;
  const result = await requestJson(url, 'Eldorado заказ', token);
  const order = eldoradoOrder(object(result).data ?? result);
  return order?.id === id ? order : null;
}

const gameboostSaleTypes = ['account_sale', 'account_sale_cancellation'] as const;

function signedGameboostPayment(input: unknown, currency: string): number | undefined {
  const field = object(input);
  const minor = field.amount;
  if (object(field.currency).code !== currency || typeof minor !== 'number' || !Number.isSafeInteger(minor)) return;
  if (field.value != null) {
    const raw = text(field.value);
    const major = cents(raw.replace(/^-/, ''));
    if (major === undefined || major * (raw.startsWith('-') ? -1 : 1) !== minor) return;
  }
  return minor;
}

async function gameboostCredits(orders: MarketplaceOrder[], signal = AbortSignal.timeout(12000)): Promise<Map<string, number | null>> {
  const currencyById = new Map(orders.map((order) => [order.id, order.currency!]));
  const credits = new Map<string, number | null>();
  const uniquePayments = new Map<string, { order: string; type: unknown; value: number | undefined }>();
  if (!orders.length) return credits;
  for (let page = 1; page <= 20; page++) {
    const url = new URL(`${GAMEBOOST}/payments`);
    url.searchParams.set('filter[type]', gameboostSaleTypes.join(','));
    url.searchParams.set('filter[serviceable_id]', [...currencyById.keys()].join(','));
    url.searchParams.set('sort', 'id');
    url.searchParams.set('per_page', '50');
    url.searchParams.set('page', String(page));
    const data = object(await requestJson(url.href, 'GameBoost зачисления', gameKey(), signal));
    const rows = rowsOf(data, ['data']);
    for (const payment of rows.map(object)) {
      const order = orderId(payment.order_id);
      const currency = order ? currencyById.get(order) : undefined;
      const type = payment.type;
      if (!order || !currency || (type !== 'account_sale' && type !== 'account_sale_cancellation')) continue;
      const paymentId = orderId(payment.id);
      const field = currency === 'USD' ? payment.amount_usd : payment.amount_eur;
      const value = signedGameboostPayment(field, currency);
      const previous = paymentId ? uniquePayments.get(paymentId) : undefined;
      if (previous) {
        if (previous.order !== order || previous.type !== type || previous.value !== value) {
          credits.set(previous.order, null);
          credits.set(order, null);
        }
        continue;
      }
      if (paymentId) uniquePayments.set(paymentId, { order, type, value });
      if (credits.get(order) === null) continue;
      const sum = (credits.get(order) ?? 0) + (value ?? 0);
      const valid = value !== undefined && (type === 'account_sale' ? value >= 0 : value <= 0);
      credits.set(order, paymentId && valid && Number.isSafeInteger(sum) ? sum : null);
    }
    const lastPage = Number(object(data.meta).last_page);
    if (Number.isSafeInteger(lastPage) ? page >= lastPage : rows.length < 50) break;
    if (page === 20) throw new Error('GameBoost: достигнут предел страниц платежей');
  }
  return credits;
}

export async function reconcileGameboostOrders(orders: MarketplaceOrder[]): Promise<MarketplaceOrder[]> {
  const eligible = orders.filter((order) => order.platform === 'gameboost' &&
    (order.currency === 'EUR' || order.currency === 'USD') &&
    (order.state === 'refunded' || (order.state === 'completed' && order.credited !== undefined)));
  if (!eligible.length) return orders;
  const outcomes = new Map<string, MarketplaceOrder['walletReconciliation']>();
  const signal = AbortSignal.timeout(12000);
  for (let offset = 0; offset < eligible.length; offset += 40) {
    const batch = eligible.slice(offset, offset + 40);
    try {
      const credits = await gameboostCredits(batch, signal);
      for (const order of batch) {
        const sum = credits.get(order.id);
        const expected = order.state === 'refunded' ? 0 : order.credited;
        outcomes.set(order.id, sum === null ? 'unavailable' : sum === undefined ? 'missing'
          : sum === expected ? 'matched' : 'mismatch');
      }
    } catch {
      for (const order of batch) outcomes.set(order.id, 'unavailable');
    }
  }
  return orders.map((order) => {
    const status = outcomes.get(order.id);
    return status ? { ...order, walletReconciliation: status } : order;
  });
}

function gameboostPayout(row: Json) {
  const reference = orderId(row.id);
  const amountRequested = gameboostMoney(row.requested_amount_eur);
  const amountReceived = gameboostMoney(row.received_amount_eur);
  const date = instant(row.completed_at ?? row.paid_at);
  if (!reference || row.status !== 'completed' || !date || !amountRequested ||
      amountReceived === undefined || amountReceived > amountRequested) return null;
  return { reference, date: todayInMoscow(new Date(date)), amount: amountRequested, fee: amountRequested - amountReceived };
}

export async function fetchGameboostPayout(id: string) {
  const key = gameKey();
  if (!key || !orderId(id)) throw new Error('GameBoost Seller API не настроен или неверный ID выплаты');
  const row = object(object(await requestJson(`${GAMEBOOST}/payouts/${encodeURIComponent(id)}`, 'GameBoost выплата', key)).data);
  const payout = gameboostPayout(row);
  if (!payout || payout.reference !== id) throw new Error('Выплата GameBoost не завершена или суммы API требуют сверки');
  return payout;
}

export async function listGameboostPayouts() {
  const key = gameKey();
  if (!key) throw new Error('GameBoost Seller API не настроен');
  const url = new URL(`${GAMEBOOST}/payouts`);
  url.searchParams.set('filter[status]', 'completed');
  url.searchParams.set('sort', '-completed_at');
  url.searchParams.set('per_page', '10');
  const rows = rowsOf(await requestJson(url.href, 'GameBoost выплаты', key), ['data']);
  return rows.flatMap((row) => {
    const payout = gameboostPayout(object(row));
    return payout ? [payout] : [];
  });
}
