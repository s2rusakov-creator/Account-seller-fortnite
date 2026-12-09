import { NextResponse } from 'next/server';
import { getAdapter } from '@/lib/marketplaces';
import { checkImageHosting, hostCollageImages, imageHostingConfigured } from '@/lib/marketplaces/image-hosting';
import type { CollageImage, EldoradoImage, ListingInput, ListingStats, UploadResult } from '@/lib/marketplaces/types';
import { MAX_TOTAL_IMAGE_BYTES, formatBytes, wireBytes } from '@/lib/upload-limits';
import { notifyBot } from '@/lib/notify-bot';
import { botEmailProvider } from '@/lib/bot-email-provider';
import { mailboxDomain } from '@/lib/email-provider';
import { verifyLinkedMailbox } from '@/lib/bot-mailbox';
import { readJsonObject } from '@/lib/request-json';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

interface UploadBody {
  dealId?: string;
  accountId?: string;
  displayName?: string;
  stats?: ListingStats;
  title?: string;
  description?: string;
  price?: number;
  currency?: string;
  marketplaces?: string[];
  dryRun?: boolean;
  checkImageHosting?: boolean;
  gameSlug?: string;
  credentials?: {
    login?: string;
    password?: string;
    email?: string;
    emailPassword?: string;
    emailProvider?: 'auto' | 'firstmail';
    notes?: string;
  };
  images?: { filename?: string; contentType?: string; base64?: string }[];
  /** Pages already published by /api/collage-image, sent instead of bytes. */
  imageUrls?: string[];
  eldoradoImages?: EldoradoImage[];
}

type Checked = { error: string } | { input: ListingInput; ids: string[]; dryRun: boolean };

const MAILBOX_ADDRESS_ERROR = 'Укажите полный адрес почты, например name@example.com.';

function validate(body: UploadBody): Checked {
  const dryRun = body.dryRun === true;

  if (!body.accountId?.trim()) return { error: 'Не указан аккаунт — сначала прочитайте раздевалку.' };
  if (!body.title?.trim()) return { error: 'Заголовок обязателен.' };
  if (!body.description?.trim()) return { error: 'Описание обязательно.' };

  const price = Number(body.price);
  if (!Number.isFinite(price) || price <= 0) return { error: 'Цена должна быть положительным числом.' };
  /**
   * A ceiling, because the marketplace has none and breaks instead.
   *
   * In the Brawl Stars build a price of ten billion passed GameBoost's own
   * validation and came back HTTP 500 — the shape of a number too large for
   * the column behind it — with nothing naming the field. No account sells for
   * six figures; refusing here names the problem instead.
   */
  if (price > 100_000) {
    return {
      error:
        `Цена ${price.toLocaleString('ru-RU')} вне диапазона — маркетплейс ответит 500, а не отказом. ` +
        'Проверьте лишний ноль.',
    };
  }

  const ids = Array.isArray(body.marketplaces) ? body.marketplaces : [];
  if (ids.length === 0) return { error: 'Выберите хотя бы одну площадку.' };
  for (const id of ids) {
    if (!getAdapter(id)) return { error: `Неизвестная площадка: ${id}` };
  }

  const login = body.credentials?.login?.trim() ?? '';
  const password = body.credentials?.password ?? '';
  const email = body.credentials?.email?.trim();
  // A real upload creates a sellable offer, so the buyer must actually receive
  // something; a dry run is only a payload preview and needs no credentials.
  if (!dryRun && (!login || !password)) {
    return { error: 'Для реальной загрузки нужны логин и пароль автовыдачи.' };
  }
  if (!dryRun && email && !mailboxDomain(email)) return { error: MAILBOX_ADDRESS_ERROR };

  const images: CollageImage[] = [];
  let totalBytes = 0;
  for (const [index, image] of (body.images ?? []).entries()) {
    if (!image?.base64) continue;
    const base64 = image.base64.replace(/^data:[^,]+,/, '');
    totalBytes += wireBytes(base64);
    images.push({
      filename: image.filename ?? `collage-${index + 1}.webp`,
      contentType: image.contentType ?? 'image/webp',
      base64,
    });
  }
  if (totalBytes > MAX_TOTAL_IMAGE_BYTES) {
    return {
      error:
        `Картинки весят ${formatBytes(totalBytes)} — больше ${formatBytes(MAX_TOTAL_IMAGE_BYTES)}, ` +
        'которые проходят в одном запросе. Публикуйте страницы по одной через /api/collage-image: ' +
        'полная раздевалка в один запрос не влезает никогда.',
    };
  }

  if (body.eldoradoImages !== undefined && (!Array.isArray(body.eldoradoImages)
    || body.eldoradoImages.some(image => !image || ['smallImage', 'largeImage', 'originalSizeImage']
      .some(key => typeof image[key as keyof EldoradoImage] !== 'string' || !image[key as keyof EldoradoImage].trim())))) {
    return { error: 'Некорректные ссылки загруженных картинок Eldorado.' };
  }

  return {
    ids,
    dryRun,
    input: {
      account: {
        accountId: body.accountId.trim(),
        displayName: body.displayName?.trim() || 'Fortnite',
      },
      stats: body.stats ?? {},
      // Pages the browser published one at a time before calling this, so a
      // listing is not capped at what one request body can carry.
      imageUrls: (body.imageUrls ?? []).filter((url) => typeof url === 'string' && url.length > 0),
      eldoradoImages: body.eldoradoImages,
      title: body.title.trim(),
      description: body.description.trim(),
      price,
      currency: body.currency?.trim() || 'USD',
      credentials: {
        login,
        password,
        email: email || undefined,
        emailPassword: body.credentials?.emailPassword || undefined,
        emailProvider: body.credentials?.emailProvider === 'firstmail' ? 'firstmail' : 'auto',
        notes: body.credentials?.notes?.trim() || undefined,
      },
      images,
      gameSlug: body.gameSlug?.trim() || 'fortnite',
    },
  };
}

/**
 * Creates the offer on every selected marketplace.
 *
 * Each adapter runs independently so one failing platform never blocks the
 * other. A dry run previews the payload and can check Blob access without writing any files.
 */
export async function POST(request: Request) {
  const body = await readJsonObject<UploadBody>(request);
  if (!body) {
    return NextResponse.json({ error: 'Тело запроса должно быть JSON-объектом.' }, { status: 400 });
  }

  const checked = validate(body);
  if ('error' in checked) return NextResponse.json({ error: checked.error }, { status: 400 });
  let mailboxWarning: string | undefined;
  const { credentials } = checked.input;
  if (checked.dryRun && credentials.email && !mailboxDomain(credentials.email)) {
    mailboxWarning = MAILBOX_ADDRESS_ERROR;
    credentials.email = undefined;
    credentials.emailPassword = undefined;
  }
  try {
    if (body.dealId) {
      const box = await verifyLinkedMailbox(request, body.dealId, 'fn', checked.input.credentials);
      credentials.emailProvider = box.provider === 'firstmail' ? 'firstmail' : 'auto';
    } else {
      credentials.emailProvider = await botEmailProvider(request, credentials.email) ?? credentials.emailProvider;
    }
  } catch (error) {
    const message = (error as Error).message;
    if (!checked.dryRun) return NextResponse.json({ error: message }, { status: body.dealId ? 409 : 503 });
    mailboxWarning ??= message;
  }

  const results: UploadResult[] = await Promise.all(
    checked.ids.map(async (id) => {
      const adapter = getAdapter(id)!;
      try {
        const input = { ...checked.input, imageUrls: [...checked.input.imageUrls] };
        // Blob belongs only to GameBoost. Its failures cannot abort Eldorado.
        if (id === 'gameboost' && !checked.dryRun && input.images.length) {
          if (!imageHostingConfigured()) {
            throw new Error('Для GameBoost подключите хранилище картинок Vercel Blob.');
          }
          const hosted = await hostCollageImages(input.images, input.account.accountId);
          input.imageUrls.push(...hosted.map(image => image.url));
        }
        return await adapter.upload(input, { dryRun: checked.dryRun });
      } catch (error) {
        return {
          marketplace: adapter.id,
          label: adapter.label,
          ok: false,
          dryRun: checked.dryRun,
          error: error instanceof Error ? error.message : 'Загрузка не удалась',
        };
      }
    }),
  );

  // Журнал сделок ведёт бот, и узнать о публикации ему больше неоткуда.
  if (!checked.dryRun && results.some((result) => result.ok)) {
    await notifyBot(request.headers.get('x-caller'), {
      game: 'fn',
      dealId: body.dealId,
      label: checked.input.account.displayName,
      price: checked.input.price,
      mailbox: checked.input.credentials.email,
      listings: results
        .filter((result) => result.ok)
        .map((result) => ({
          marketplace: result.label,
          id: result.marketplace,
          offerId: result.offerId,
          url: result.offerUrl,
        })),
    });
  }

  const imageHosting = checked.dryRun && body.checkImageHosting === true && checked.ids.includes('gameboost')
    ? await checkImageHosting()
    : undefined;
  return NextResponse.json({ dryRun: checked.dryRun, results, imageHosting, mailboxWarning });
}
