import { BlobAccessError, list, put } from '@vercel/blob';
import { createHash } from 'node:crypto';
import { envOr } from '@/lib/env';
import type { CollageImage } from './types';

/**
 * Puts the generated collage somewhere the marketplace can fetch it.
 *
 * GameBoost's v2 API takes `image_urls` — links to images hosted elsewhere —
 * not uploads. The collage is rendered in the browser and arrives here as
 * base64, so it has to be published before the offer can reference it.
 *
 * Vercel Blob is the store because that is where this deploys. Two ways in,
 * and which applies is not a preference:
 *
 *   On Vercel, a connected store authenticates over OIDC. It injects
 *   BLOB_READ_WRITE_TOKEN_STORE_ID and the SDK pairs that with the platform's
 *   own VERCEL_OIDC_TOKEN. There is no read-write token to find, which is why
 *   looking only for one fails there.
 *
 *   Anywhere else — a laptop, another host — there is no OIDC token, so a
 *   read-write token from the store's .env.local tab is required.
 *
 * The URLs are public by necessity: the marketplace fetches them anonymously
 * and a buyer's browser loads them from the listing. They hold cosmetic art
 * and nothing else — credentials travel as their own fields straight to the
 * marketplace API, and never through here.
 */

export interface HostedImage {
  url: string;
  filename: string;
}

/** Vercel names this per store; BLOB_STORE_ID is the SDK's own convention. */
function storeId(): string {
  return envOr('BLOB_READ_WRITE_TOKEN_STORE_ID', '') || envOr('BLOB_STORE_ID', '');
}

function hostingAuth() {
  const token = envOr('BLOB_READ_WRITE_TOKEN', '');
  // The token format already identifies the store. Older deployments may
  // still use that variable even after the store has been upgraded to OIDC.
  const legacyStore = /^vercel_blob_rw_([^_]+)_/.exec(token)?.[1];
  const store = storeId().replace(/^store_/, '') || legacyStore;
  return { store, token, legacyStore };
}

export function imageHostingConfigured(): boolean {
  const { store, token } = hostingAuth();
  return Boolean(store || token);
}

const MISSING_STORAGE = 'Подключите публичное хранилище Vercel Blob к проекту Fortnite для GameBoost.';
const STORAGE_ACCESS_DENIED = 'Vercel Blob отклонил доступ. Проверьте подключение хранилища к Production проекта Fortnite.';

export type ImageHostingCheck = { ok: true } | { ok: false; error: string };

async function withHostingAuth<T>(call: (auth: { storeId: string } | { token: string }) => Promise<T>): Promise<T> {
  const { store, token, legacyStore } = hostingAuth();
  if (!store) {
    if (!token) throw new Error(MISSING_STORAGE);
    return call({ token });
  }
  try {
    return await call({ storeId: store });
  } catch (error) {
    if (error instanceof BlobAccessError && store === legacyStore) return call({ token });
    throw error;
  }
}

/** Read-only check used by the offer preview. */
export async function checkImageHosting(): Promise<ImageHostingCheck> {
  if (!imageHostingConfigured()) return { ok: false, error: MISSING_STORAGE };
  try {
    const abortSignal = AbortSignal.timeout(6000);
    await withHostingAuth(auth => list({ ...auth, limit: 1, prefix: 'collages/', abortSignal }));
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof BlobAccessError
        ? STORAGE_ACCESS_DENIED
        : 'Не удалось проверить доступ к Vercel Blob. Проверьте подключение хранилища и повторите попытку.',
    };
  }
}

/**
 * A short, stable, non-reversible stand-in for the account id.
 *
 * The path becomes a public URL that a buyer and a marketplace both read. An
 * Epic account id in it would be handed to everyone who opens the listing, and
 * an account id is enough to start a support conversation about the account —
 * so it is hashed. Stable, so pages of one listing group together; short,
 * because nobody needs to read it.
 */
function accountToken(accountId: string): string {
  return createHash('sha256').update(accountId).digest('hex').slice(0, 12);
}

export async function hostCollageImages(
  images: CollageImage[],
  accountId: string,
): Promise<HostedImage[]> {
  if (!images.length) return [];

  // Changed content gets a new hash; identical re-uploads reuse the same path.
  const run = accountToken(accountId);

  return Promise.all(
    images.map(async (image) => {
      const bytes=Buffer.from(image.base64,'base64');
      const digest=createHash('sha256').update(image.contentType).update(bytes).digest('hex');
      const blob = await withHostingAuth(auth => put(
        `collages/${run}/${digest}/${image.filename}`,
        bytes,
        {
          access: 'public',
          contentType: image.contentType,
          ...auth,
          // The content hash already identifies this version of the page.
          addRandomSuffix: false,
          allowOverwrite:true,
        },
      )).catch((error: unknown) => {
        if (error instanceof BlobAccessError) {
          throw new Error(STORAGE_ACCESS_DENIED);
        }
        throw error;
      });
      return { url: blob.url, filename: image.filename };
    }),
  );
}
