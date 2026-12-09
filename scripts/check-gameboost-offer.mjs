import assert from 'node:assert/strict';
import test from 'node:test';
import { gameboost } from '../src/lib/marketplaces/gameboost.ts';

const offer = {
  account: { accountId: 'test-epic-id', displayName: 'Test' },
  title: 'Fortnite Account | 15 Skins',
  description: 'Test fixture for the Fortnite template.',
  stats: {
    totalItems: 40, outfitCount: 15, emoteCount: 8, pickaxeCount: 3, gliderCount: 5,
    backblingCount: 4, wrapCount: 2, loadingScreenCount: 0, sprayCount: 3,
    vbucks: 1500, accountLevel: 42, ogCount: 2, platforms: ['psn'], emailVerified: true,
  },
  price: 8,
  currency: 'USD',
  credentials: {
    login: 'fake-epic-login', password: 'fake-epic-password',
    email: 'fake@example.invalid', emailPassword: 'fake-mail-password',
  },
  imageUrls: ['https://example.invalid/collage.webp'],
  images: [],
  gameSlug: 'fortnite',
};

test('Fortnite payload matches the GameBoost template and preserves zero counts', async () => {
  const expected = {
    platform: 'PC', outfits_count: 15, emotes_count: 8, pickaxes_count: 3,
    backblings_count: 4, gliders_count: 5, wraps_count: 2, loadings_count: 0,
    sprays_count: 3, account_level: 42, v_bucks_count: 1500,
  };
  const payload = gameboost.buildPayload(offer);
  assert.deepEqual(payload.account_data, expected);
  assert.deepEqual(gameboost.buildPayload({ ...offer, stats: { outfitCount: 0 } }).account_data,
    { platform: 'PC', outfits_count: 0 });
  assert.ok(payload.credentials[0].includes('Email password: fake-mail-password'));
  assert.equal(payload.email_password, undefined);
  const result = await gameboost.upload(offer, { dryRun: true });
  assert.deepEqual(result.sentPayload.account_data, expected);
  assert.doesNotMatch(JSON.stringify(result), /fake-(epic|mail)-password/);
});

test('GameBoost 422 identifies validation fields without exposing the upstream response', async (t) => {
  const previous = process.env.GAMEBOOST_API_KEY;
  process.env.GAMEBOOST_API_KEY = 'synthetic-key';
  t.after(() => {
    if (previous === undefined) delete process.env.GAMEBOOST_API_KEY;
    else process.env.GAMEBOOST_API_KEY = previous;
  });
  const fetchMock = t.mock.method(globalThis, 'fetch', async (_url, request) => {
    assert.equal(request.method, 'POST');
    assert.equal(JSON.parse(request.body).account_data.outfits_count, 15);
    return Response.json({
      message: 'echoed fake-epic-password',
      errors: {
        'account_data.platform': ['Invalid platform'],
        'image_urls.0': ['Cannot load image'],
        'fake-mail-password': ['Private data'],
      },
    }, { status: 422 });
  });
  const result = await gameboost.upload(offer, { dryRun: false });
  assert.equal(fetchMock.mock.callCount(), 1);
  assert.equal(result.ok, false);
  assert.match(result.error, /account_data\.platform, image_urls\.0/);
  assert.doesNotMatch(JSON.stringify(result), /fake-(epic|mail)-password/);
});
