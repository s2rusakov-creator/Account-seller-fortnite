import { envOr } from '@/lib/env';
import {
  redact,
  type CollageImage,
  type EldoradoImage,
  type ListingInput,
  type MarketplaceAdapter,
  type UploadResult,
} from './types';

// Голый eldorado.gg отвечает 301 на www, а на редиректе fetch превращает
// POST в GET — запрос токена молча уходил бы не тем методом.
const DEFAULT_BASE = 'https://www.eldorado.gg';
const TOKEN_PATH = '/api/authentication/seller/token';
const DEFAULT_CREATE_PATH = '/api/flexibleOffers/account';
const DEFAULT_DELETE_PATH = '/api/flexibleOffersUser/me/{id}';
const IMAGE_UPLOAD_PATH = '/api/files/me/Offer';
// Fortnite: GET /api/library/16/Account (проверено 16.11.2026).
const DEFAULT_GAME_ID = '16';
const OFFERS_DASHBOARD_URL = 'https://www.eldorado.gg/dashboard/offers?category=Account';
// Описание оффера у Eldorado ограничено — режем, сохраняя статы и сводку.
const DESCRIPTION_MAX = 2000;
// Токен живёт 15 минут; берём новый за минуту до конца, чтобы он не истёк
// посреди загрузки.
const TOKEN_MARGIN_MS = 60_000;

function base(): string {
  // Ignore legacy proxy settings: seller credentials go only to Eldorado.
  return DEFAULT_BASE;
}

/**
 * Seller API Eldorado авторизуется парой client id / secret из кабинета
 * продавца. Сама пара доступа не даёт: её меняют на access token через
 * POST /api/authentication/seller/token, и уже он идёт в
 * `Authorization: Bearer`. Токен живёт 15 минут, поэтому держим его в памяти
 * инстанса и берём заново, когда истекает или площадка ответила 401.
 *
 * Схема — в swagger продавца (www.eldorado.gg/swagger/seller/index.html,
 * открывается только под входом продавца). Нужны две переменные:
 *   ELDORADO_CLIENT_ID      из кабинета
 *   ELDORADO_CLIENT_SECRET  из кабинета, показывается один раз
 * Адрес, пути и Fortnite gameId фиксированы. Старые настройки прокси игнорируются.
 */
let cachedToken: { value: string; expiresAt: number } | null = null;
let pendingToken: Promise<string> | null = null;

/** API validation messages may echo submitted fields; mask those too. */
function safeResponse(body: unknown, input?: ListingInput): unknown {
  const secrets = [
    ...Object.values(input?.credentials ?? {}),
    envOr('ELDORADO_CLIENT_SECRET', ''),
    cachedToken?.value,
  ].filter((value): value is string => typeof value === 'string' && value.length > 0)
    .sort((a, b) => b.length - a.length);
  const walk = (value: unknown): unknown => {
    if (typeof value === 'string') {
      return secrets.reduce((text, secret) => text.split(secret).join('***скрыто***'), value);
    }
    if (Array.isArray(value)) return value.map(walk);
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, walk(inner)]));
    }
    return value;
  };
  return walk(redact(body));
}

async function requestToken(): Promise<string> {
  const response = await fetch(`${base()}${TOKEN_PATH}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({
      clientId: envOr('ELDORADO_CLIENT_ID', ''),
      clientSecret: envOr('ELDORADO_CLIENT_SECRET', ''),
    }),
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(20_000),
  });

  if (!response.ok) {
    throw new Error(`Eldorado: не удалось получить токен (HTTP ${response.status}). Проверьте CLIENT_ID, CLIENT_SECRET, срок действия и доступ нового аккаунта к Seller API.`);
  }

  const body = (await response.json()) as { accessToken?: string; expiresIn?: number };
  if (!body.accessToken) throw new Error('Eldorado token: в ответе нет accessToken');

  const lifetimeMs = (body.expiresIn ?? 900) * 1000;
  cachedToken = { value: body.accessToken, expiresAt: Date.now() + lifetimeMs - TOKEN_MARGIN_MS };
  return body.accessToken;
}

async function accessToken(): Promise<string> {
  if (cachedToken && cachedToken.expiresAt > Date.now()) return cachedToken.value;
  // Параллельные запросы ждут один обмен, а не плодят токены.
  pendingToken ??= requestToken().finally(() => {
    pendingToken = null;
  });
  return pendingToken;
}

/** Запрос к Seller API с токеном; на 401 токен сбрасывается и запрос повторяется один раз. */
async function authorizedFetch(url: string, init: RequestInit): Promise<Response> {
  const send = async () =>
    fetch(url, {
      ...init,
      headers: {
        authorization: `Bearer ${await accessToken()}`,
        // У FormData тип с границей ставит сам fetch — свой его бы сломал.
        ...(typeof init.body === 'string' ? { 'content-type': 'application/json' } : {}),
        accept: 'application/json',
      },
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(20_000),
    });

  const response = await send();
  if (response.status !== 401) return response;
  cachedToken = null;
  return send();
}

type OfferImage = EldoradoImage;

/** Upload one page directly, avoiding public Blob storage and request-size limits. */
export async function uploadEldoradoCollageImage(image: CollageImage): Promise<EldoradoImage> {
  if (!eldorado.isConfigured()) {
    throw new Error(`Не хватает настроек: ${eldorado.missingConfig().join(', ')}`);
  }
  const { default: sharp } = await import('sharp');
  const jpeg = await sharp(Buffer.from(image.base64.replace(/^data:[^,]+,/, ''), 'base64'))
    .jpeg({ quality: 90, mozjpeg: true }).toBuffer();
  return uploadImage(
    new Blob([new Uint8Array(jpeg)], { type: 'image/jpeg' }),
    image.filename.replace(/\.[a-z0-9]+$/i, '') + '.jpg',
  );
}

/**
 * Загружает картинку туда же, куда её кладёт форма eldorado.gg:
 * POST /api/files/me/Offer, multipart-поле `image`. В ответ приходят пути
 * трёх размеров с префиксом /offerimages/, а оффер ждёт их без префикса.
 *
 * В swagger продавца этого пути нет, и справка говорит, что картинки через
 * API не загружаются, — но без главной картинки оффер не создаётся
 * («Offer main image is missing»), так что другого пути нет.
 */
async function uploadImage(file: Blob, filename: string): Promise<OfferImage> {
  const form = new FormData();
  form.append('image', file, filename);

  const response = await authorizedFetch(`${base()}${IMAGE_UPLOAD_PATH}`, { method: 'POST', body: form });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`Eldorado не принял картинку ${filename}: HTTP ${response.status}`);
  }

  const paths = (JSON.parse(text) as { localPaths?: string[] }).localPaths ?? [];
  const [small, large, original] = paths.map((path) => path.replace(/^\/?offerimages\//, ''));
  if (!small || !large || !original) {
    throw new Error('Eldorado: в ответе загрузки картинки нет трёх путей изображений.');
  }
  return { smallImage: small, largeImage: large, originalSizeImage: original };
}

/**
 * Страницы коллажа в порядке объявления.
 *
 * Браузер публикует страницы в Blob по одной и присылает только ссылки, а
 * байты приходят, лишь когда ссылок нет; тогда маршрут сам публикует их и
 * дописывает ссылки. Поэтому к моменту загрузки полный список — это
 * imageUrls, а байты — запасной путь.
 */
async function collagePages(input: ListingInput): Promise<{ file: Blob; filename: string }[]> {
  const sources: { bytes: Buffer; filename: string }[] = [];
  if (input.imageUrls.length === 0) {
    for (const image of input.images as CollageImage[]) {
      sources.push({ bytes: Buffer.from(image.base64, 'base64'), filename: image.filename });
    }
  } else {
    for (const url of input.imageUrls) {
      const response = await fetch(url, { cache: 'no-store' });
      if (!response.ok) throw new Error(`Не удалось скачать страницу коллажа ${url}: HTTP ${response.status}`);
      const filename = decodeURIComponent(new URL(url).pathname.split('/').pop() || 'collage.webp');
      sources.push({ bytes: Buffer.from(await response.arrayBuffer()), filename });
    }
  }

  // Коллаж рисуется в WebP, а Eldorado берёт только PNG, JPEG и HEIC:
  // «File type is not supported». JPEG — потому что PNG той же страницы
  // в несколько раз тяжелее.
  const { default: sharp } = await import('sharp');
  const pages: { file: Blob; filename: string }[] = [];
  for (const source of sources) {
    const jpeg = await sharp(source.bytes).jpeg({ quality: 90, mozjpeg: true }).toBuffer();
    pages.push({
      file: new Blob([new Uint8Array(jpeg)], { type: 'image/jpeg' }),
      filename: source.filename.replace(/\.[a-z0-9]+$/i, '') + '.jpg',
    });
  }
  return pages;
}

/** /api/library/16/Account/attributes/offers requires numeric fields as well
 * as the legacy select fields. A range does not satisfy a numeric requirement.
 * Unknown values are omitted, never replaced with a fabricated zero.
 */
function countBucket(value: number | undefined, prefix: string): string {
  if (value == null || !Number.isFinite(value) || value < 1) return prefix + '-other';
  if (value < 50) return prefix + '-149';
  if (value < 100) return prefix + '-5099';
  if (value < 200) return prefix + '-100199';
  if (value < 500) return prefix + '-200499';
  return prefix + '-500plus';
}

function offerAttributes(input: ListingInput) {
  const { stats } = input;
  const v = stats.vbucks;
  const vbucks = v == null || !Number.isFinite(v) || v < 1 ? 'vbucks-other'
    : v < 500 ? 'vbucks-1499' : v < 1000 ? 'vbucks-500999'
    : v < 2000 ? 'vbucks-1199' : v < 5000 ? 'vbucks-2499' : 'vbucks-5';
  const selects = [
    ['fortnite-account-type', 'other'],
    ['fortnite-emotes', countBucket(stats.emoteCount, 'emotes')],
    ['fortnite-outfits-skins', countBucket(stats.outfitCount, 'outfits')],
    ['fortnite-pickaxes', countBucket(stats.pickaxeCount, 'pickaxes')],
    ['fortnite-vbucks', vbucks],
  ].map(([id, value]) => ({ id, type: 'Select', values: [value] }));
  const numeric = [
    { id: 'fortnite-emotes-numeric', value: stats.emoteCount },
    { id: 'fortnite-outfits-skins-numeric', value: stats.outfitCount },
    { id: 'fortnite-pickaxes-numeric', value: stats.pickaxeCount },
    // Metadata: units K, precision 1 (1,500 V-Bucks -> 1.5).
    { id: 'fortnite-v-bucks-numeric', value: v == null ? undefined : Math.round(v / 100) / 10 },
  ].filter(attribute => attribute.value != null && Number.isFinite(attribute.value))
    .map(attribute => ({ ...attribute, type: 'Numeric' }));
  return [...selects, ...numeric];
}

function statsError(input: ListingInput): string | undefined {
  const fields: [string, number | undefined, number][] = [
    ['Эмоции', input.stats.emoteCount, 1700],
    ['Скины', input.stats.outfitCount, 2800],
    ['Кирки', input.stats.pickaxeCount, 2300],
    ['В-Баксы', input.stats.vbucks, 50_000],
  ];
  for (const [label, value, max] of fields) {
    if (value == null) return `Eldorado требует точное количество «${label}». Обновите данные раздевалки; неизвестный баланс В-Баксов можно указать в форме оффера.`;
    if (!Number.isInteger(value) || value < 0 || value > max) {
      return `Eldorado: «${label}» должно быть целым числом от 0 до ${max}.`;
    }
  }
}

/** Почтовый веб-интерфейс по домену — Eldorado показывает его покупателю рядом с паролем. */
function emailProviderUrl(email: string): string {
  const domain = email.split('@')[1]?.toLowerCase() ?? '';
  const known: Record<string, string> = {
    'gmail.com': 'https://mail.google.com',
    'outlook.com': 'https://outlook.live.com',
    'hotmail.com': 'https://outlook.live.com',
    'live.com': 'https://outlook.live.com',
    'yahoo.com': 'https://mail.yahoo.com',
    'mail.ru': 'https://e.mail.ru',
    'bk.ru': 'https://e.mail.ru',
    'inbox.ru': 'https://e.mail.ru',
    'list.ru': 'https://e.mail.ru',
    'rambler.ru': 'https://mail.rambler.ru',
    'yandex.ru': 'https://mail.yandex.ru',
    'ya.ru': 'https://mail.yandex.ru',
    'gmx.com': 'https://www.gmx.com',
  };
  return known[domain] ?? (domain ? `https://${domain}` : '');
}

/** Fortnite access and email-based verification are separate from Supercell ID.
 * The mailbox is the MFA access method, never a substitute for the Epic password.
 */
function deliveryDetails(input: ListingInput) {
  const { login, password, email = '', emailPassword = '', notes } = input.credentials;
  return {
    id: null,
    accountDetails: { accountLogin: login, accountPassword: password },
    emailDetails: { emailProviderUrl: emailProviderUrl(email), emailLogin: email, emailPassword },
    mfaDetails: { mfaLogin: email, mfaPassword: emailPassword },
    additionalInfo: notes || 'Epic Games login. Email verification codes are available in the included mailbox.',
  };
}

function accountOfferPayload(input: ListingInput) {
  return {
    augmentedGame: {
      gameId: DEFAULT_GAME_ID,
      category: 'Account',
      // Epic credentials provide PC access; console links do not prove console access.
      tradeEnvironmentId: '0',
      offerAttributes: offerAttributes(input),
    },
    details: {
      offerTitle: input.title,
      description: input.description.slice(0, DESCRIPTION_MAX),
      guaranteedDeliveryTime: 'Instant',
      pricing: {
        quantity: 1,
        minQuantity: 1,
        pricePerUnit: { amount: input.price, currency: input.currency.toUpperCase() },
      },
    },
    accountDeliveryDetails: [deliveryDetails(input)],
  };
}

export const eldorado: MarketplaceAdapter = {
  id: 'eldorado',
  label: 'Eldorado',

  isConfigured() {
    return this.missingConfig().length === 0;
  },

  missingConfig() {
    const missing: string[] = [];
    if (!envOr('ELDORADO_CLIENT_ID', '')) missing.push('ELDORADO_CLIENT_ID');
    if (!envOr('ELDORADO_CLIENT_SECRET', '')) missing.push('ELDORADO_CLIENT_SECRET');
    return missing;
  },

  /**
   * AccountOfferCreatePrivateDTO из swagger продавца, в том виде, в каком его
   * шлёт форма самого eldorado.gg: атрибут — `{id, type, values}`, хотя
   * swagger показывает у него один `id`; цена в USD; при автовыдаче доставка
   * `Instant`, а quantity — число комплектов доступа.
   *
   * Картинки (mainOfferImage обязателен) дописывает upload() после загрузки
   * коллажа: в предпросмотре их ещё нет.
   */
  buildPayload(input: ListingInput) {
    return accountOfferPayload(input);
  },

  /**
   * Снятие объявления: DELETE /api/flexibleOffersUser/me/{id}.
   */
  async remove(offerId: string): Promise<void> {
    if (!this.isConfigured()) throw new Error(`Не хватает настроек: ${this.missingConfig().join(', ')}`);
    const path = DEFAULT_DELETE_PATH.replace('{id}', encodeURIComponent(offerId));

    const response = await authorizedFetch(`${base()}${path}`, { method: 'DELETE' });
    if (response.status === 404) {
      throw new Error('Eldorado: оффер не найден в текущем аккаунте. Если он создан на старом аккаунте, проверьте и снимите его там.');
    }
    if (!response.ok) {
      throw new Error(`Eldorado: не удалось снять оффер (HTTP ${response.status}).`);
    }
  },

  async upload(input, { dryRun }): Promise<UploadResult> {
    const payload = accountOfferPayload(input);
    const result: UploadResult = {
      marketplace: this.id,
      label: this.label,
      ok: false,
      dryRun,
      sentPayload: redact(payload),
    };

    if (dryRun) return { ...result, ok: true };
    if (!this.isConfigured()) {
      return { ...result, error: `Не хватает настроек: ${this.missingConfig().join(', ')}` };
    }

    const invalidStats = statsError(input);
    if (invalidStats) return { ...result, error: invalidStats };

    if (!input.credentials.login || !input.credentials.password || !input.credentials.email || !input.credentials.emailPassword) {
      return { ...result, error: 'Для Eldorado нужны логин и пароль Epic, почта и пароль от почты для автовыдачи и кодов подтверждения.' };
    }

    if (!input.eldoradoImages?.length && input.images.length === 0 && input.imageUrls.length === 0) {
      return { ...result, error: 'Eldorado требует главную картинку — сначала сгенерируйте коллаж.' };
    }

    const endpoint = `${base()}${DEFAULT_CREATE_PATH}`;
    let response: Response;
    try {
      // По одной и по порядку: первая страница (карточка профиля) — главная.
      const uploaded: OfferImage[] = [...(input.eldoradoImages ?? [])];
      if (!uploaded.length) {
        for (const page of await collagePages(input)) uploaded.push(await uploadImage(page.file, page.filename));
      }
      const [mainOfferImage, ...offerImages] = uploaded;
      Object.assign(payload.details, { mainOfferImage, offerImages });
      result.sentPayload = redact(payload);

      response = await authorizedFetch(endpoint, { method: 'POST', body: JSON.stringify(payload) });
    } catch (error) {
      // Отказ в токене (неверная пара, отозванные ключи) или в загрузке картинки.
      return { ...result, error: String(safeResponse(error instanceof Error ? error.message : String(error), input)) };
    }

    const text = await response.text();
    let body: unknown = text;
    try {
      body = JSON.parse(text);
    } catch {
      /* keep raw text */
    }

    if (!response.ok) {
      // Eldorado объясняет отказ в `messages`: {"code":400,"messages":["…"]}.
      const sanitized = safeResponse(body, input);
      const messages = (sanitized as { messages?: unknown })?.messages;
      const reason = Array.isArray(messages) && messages.length > 0 ? `: ${messages.join('; ')}` : '';
      return { ...result, responseBody: sanitized, error: `Eldorado HTTP ${response.status}${reason}` };
    }

    // 201 отдаёт FlexibleOfferPrivateDTO; ссылки на оффер в нём нет.
    const record = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>;
    const id = record.id;

    return {
      ...result,
      ok: true,
      responseBody: safeResponse(body, input),
      offerId: id ? String(id) : undefined,
      offerUrl: OFFERS_DASHBOARD_URL,
    };
  },
};
