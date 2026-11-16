import { test } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { prepareMarketplaceImages } from '../src/lib/publish-images.ts';

const origin = 'https://www.eldorado.gg';
const tokenUrl = `${origin}/api/authentication/seller/token`;
const imageUrl = `${origin}/api/files/me/Offer`;
const createUrl = `${origin}/api/flexibleOffers/account`;
let sequence = 0;

async function scenario(run) {
  const env = { ...process.env }, fetch = globalThis.fetch;
  Object.assign(process.env, {
    ELDORADO_CLIENT_ID: 'new-client', ELDORADO_CLIENT_SECRET: 'new-secret',
    // Old production settings must not redirect new credentials to a proxy.
    ELDORADO_API_BASE: 'https://old-proxy.invalid', ELDORADO_GAME_ID: '56',
    ELDORADO_CREATE_PATH: '/old/create', ELDORADO_DELETE_PATH: '/old/{id}',
    ELDORADO_API_KEY: 'obsolete-key', ELDORADO_AUTH_HEADER: 'old-header',
  });
  try {
    const { eldorado } = await import(`../src/lib/marketplaces/eldorado.ts?test=${sequence++}`);
    const webp = await sharp({ create: { width: 4, height: 4, channels: 3, background: '#123456' } }).webp().toBuffer();
    const input = {
      account: { accountId: 'epic-id', displayName: 'Example' },
      stats: { outfitCount: 152, emoteCount: 50, pickaxeCount: 0, vbucks: 1500 },
      title: 'Fortnite account', description: 'Locker description', price: 42, currency: 'USD',
      credentials: { login: 'epic-login', password: 'epic-password', email: 'box@gmail.com', emailPassword: 'mail-password', notes: 'private delivery note' },
      images: [{ filename: 'cover.webp', contentType: 'image/webp', base64: webp.toString('base64') }],
      imageUrls: [], gameSlug: 'fortnite',
    };
    await run(eldorado, input);
  } finally {
    globalThis.fetch = fetch;
    process.env = env;
  }
}

test('dry run uses Fortnite fields and masks delivery secrets without making requests', () => scenario(async (adapter, input) => {
  globalThis.fetch = () => { throw new Error('dry run must not contact API'); };
  const payload = adapter.buildPayload(input);
  assert.equal(payload.augmentedGame.gameId, '16');
  assert.equal(payload.augmentedGame.tradeEnvironmentId, '0');
  const attrs = Object.fromEntries(payload.augmentedGame.offerAttributes.filter(a => a.type === 'Select').map(a => [a.id, a.values[0]]));
  assert.deepEqual(attrs, {
    'fortnite-account-type': 'other', 'fortnite-emotes': 'emotes-5099',
    'fortnite-outfits-skins': 'outfits-100199', 'fortnite-pickaxes': 'pickaxes-other',
    'fortnite-vbucks': 'vbucks-1199',
  });
  assert.deepEqual(payload.augmentedGame.offerAttributes.filter(a => a.type === 'Numeric'), [
    { id: 'fortnite-emotes-numeric', type: 'Numeric', value: 50 },
    { id: 'fortnite-outfits-skins-numeric', type: 'Numeric', value: 152 },
    { id: 'fortnite-pickaxes-numeric', type: 'Numeric', value: 0 },
    { id: 'fortnite-v-bucks-numeric', type: 'Numeric', value: 1.5 },
  ]);
  assert.equal(payload.accountDeliveryDetails[0].accountDetails.accountPassword, 'epic-password');
  const result = await adapter.upload(input, { dryRun: true });
  assert.equal(result.ok, true);
  for (const secret of Object.values(input.credentials)) assert.ok(!JSON.stringify(result).includes(secret));
  const unknown = adapter.buildPayload({ ...input, stats: {} });
  assert.ok(unknown.augmentedGame.offerAttributes.every(a => a.values[0].endsWith('other')));
}));

test('legacy API key does not count as configured; incomplete delivery does not contact API', () => scenario(async (adapter, input) => {
  globalThis.fetch = () => { throw new Error('must not contact API'); };
  delete process.env.ELDORADO_CLIENT_SECRET;
  assert.deepEqual(adapter.missingConfig(), ['ELDORADO_CLIENT_SECRET']);
  assert.equal(adapter.isConfigured(), false);
  assert.equal((await adapter.upload(input, { dryRun: false })).ok, false);
  process.env.ELDORADO_CLIENT_SECRET = 'new-secret';
  const result = await adapter.upload({ ...input, credentials: { login: 'epic-login', password: 'epic-password' } }, { dryRun: false });
  assert.equal(result.ok, false);
  assert.match(result.error, /почт/);
}));

test('token, JPEG images and live offer are sent in order; cached token is reused for removal', () => scenario(async (adapter, input) => {
  const calls = [];
  input.images.push({ ...input.images[0], filename: 'second.webp' });
  let images = 0;
  globalThis.fetch = async (url, init) => {
    calls.push(url);
    assert.equal(init.cache, 'no-store');
    assert.equal(init.redirect, 'error');
    assert.ok(init.signal instanceof AbortSignal);
    if (url === tokenUrl) {
      assert.deepEqual(JSON.parse(init.body), { clientId: 'new-client', clientSecret: 'new-secret' });
      return Response.json({ accessToken: 'token-one', expiresIn: 900 });
    }
    assert.equal(init.headers.authorization, 'Bearer token-one');
    if (url === imageUrl) {
      const image = init.body.get('image');
      assert.equal(image.type, 'image/jpeg');
      assert.equal(init.headers['content-type'], undefined);
      assert.equal((await sharp(Buffer.from(await image.arrayBuffer())).metadata()).format, 'jpeg');
      images++;
      return Response.json({ localPaths: [`/offerimages/${images}-s.jpg`, `/offerimages/${images}-l.jpg`, `/offerimages/${images}-o.jpg`] });
    }
    if (url === createUrl) {
      const payload = JSON.parse(init.body);
      // All four numeric fields are required independently of legacy ranges.
      const numeric = Object.fromEntries(payload.augmentedGame.offerAttributes.filter(a => a.type === 'Numeric').map(a => [a.id, a.value]));
      assert.deepEqual(numeric, {
        'fortnite-emotes-numeric': 50, 'fortnite-outfits-skins-numeric': 152,
        'fortnite-pickaxes-numeric': 0, 'fortnite-v-bucks-numeric': 1.5,
      });
      assert.equal(payload.details.mainOfferImage.originalSizeImage, '1-o.jpg');
      assert.equal(payload.details.offerImages[0].originalSizeImage, '2-o.jpg');
      assert.equal(payload.accountDeliveryDetails[0].accountDetails.accountPassword, 'epic-password');
      return Response.json({ id: 'new-offer', accountDeliveryDetails: payload.accountDeliveryDetails }, { status: 201 });
    }
    assert.equal(url, `${origin}/api/flexibleOffersUser/me/new-offer`);
    assert.equal(init.method, 'DELETE');
    return new Response(null, { status: 204 });
  };
  const result = await adapter.upload(input, { dryRun: false });
  assert.equal(result.ok, true); assert.equal(result.offerId, 'new-offer');
  for (const secret of Object.values(input.credentials)) assert.ok(!JSON.stringify(result).includes(secret));
  await adapter.remove('new-offer');
  assert.deepEqual(calls, [tokenUrl, imageUrl, imageUrl, createUrl, `${origin}/api/flexibleOffersUser/me/new-offer`]);
}));

test('missing and invalid numeric stats fail before contacting Eldorado; zero is a real value', () => scenario(async (adapter, input) => {
  globalThis.fetch = () => { throw new Error('invalid stats must not contact API'); };
  for (const key of ['emoteCount', 'outfitCount', 'pickaxeCount', 'vbucks']) {
    const stats = { ...input.stats }; delete stats[key];
    const result = await adapter.upload({ ...input, stats }, { dryRun: false });
    assert.equal(result.ok, false); assert.match(result.error, /точное количество/);
  }
  for (const value of [-1, 0.5, 1701, Infinity]) {
    const result = await adapter.upload({ ...input, stats: { ...input.stats, emoteCount: value } }, { dryRun: false });
    assert.equal(result.ok, false); assert.match(result.error, /целым числом/);
  }
  const payload = adapter.buildPayload({ ...input, stats: { emoteCount: 0, outfitCount: 0, pickaxeCount: 0, vbucks: 0 } });
  assert.equal(payload.augmentedGame.offerAttributes.filter(a => a.type === 'Numeric' && a.value === 0).length, 4);
}));

test('401 refreshes once; persistent refusal stops after one retry', () => scenario(async (adapter) => {
  let tokens = 0, requests = 0;
  globalThis.fetch = async (url, init) => {
    if (url === tokenUrl) return Response.json({ accessToken: `token-${++tokens}`, expiresIn: 900 });
    requests++;
    assert.equal(init.headers.authorization, `Bearer token-${tokens}`);
    return new Response(null, { status: 401 });
  };
  await assert.rejects(adapter.remove('old-offer'), /401/);
  assert.equal(tokens, 2); assert.equal(requests, 2);
}));

test('concurrent requests share one token and expiry refreshes it', () => scenario(async (adapter) => {
  let tokens = 0;
  const now = Date.now;
  let clock = now(); Date.now = () => clock;
  globalThis.fetch = async url => url === tokenUrl
    ? Response.json({ accessToken: `token-${++tokens}`, expiresIn: 900 })
    : new Response(null, { status: 204 });
  try {
    await Promise.all([adapter.remove('one'), adapter.remove('two')]);
    assert.equal(tokens, 1);
    clock += 841_000;
    await adapter.remove('three');
    assert.equal(tokens, 2);
  } finally { Date.now = now; }
}));

test('token or image failure never creates an offer or exposes raw secret responses', () => scenario(async (adapter, input) => {
  const calls = [];
  globalThis.fetch = async url => {
    calls.push(url);
    if (url === tokenUrl) return Response.json({ messages: ['new-secret'] }, { status: 403 });
    throw new Error('must not continue after token failure');
  };
  let result = await adapter.upload(input, { dryRun: false });
  assert.equal(result.ok, false); assert.ok(!JSON.stringify(result).includes('new-secret'));
  assert.deepEqual(calls, [tokenUrl]);
  globalThis.fetch = async url => {
    if (url === tokenUrl) return Response.json({ accessToken: 'token-one', expiresIn: 900 });
    assert.equal(url, imageUrl);
    return new Response('mail-password', { status: 500 });
  };
  result = await adapter.upload(input, { dryRun: false });
  assert.equal(result.ok, false); assert.ok(!JSON.stringify(result).includes('mail-password'));
}));

test('unknown old offer is not reported as successfully removed', () => scenario(async (adapter) => {
  globalThis.fetch = async url => url === tokenUrl
    ? Response.json({ accessToken: 'token-one', expiresIn: 900 })
    : new Response(null, { status: 404 });
  await assert.rejects(adapter.remove('old-offer'), /старом аккаунте/);
}));

test('Eldorado page route and offer route publish without Blob and without uploading images twice', () => scenario(async (_adapter, input) => {
  delete process.env.BLOB_READ_WRITE_TOKEN;
  delete process.env.BLOB_READ_WRITE_TOKEN_STORE_ID;
  delete process.env.BLOB_STORE_ID;
  delete process.env.BOT_NOTIFY_URL;
  const { POST: publishPage } = await import('../src/app/api/collage-image/route.ts');
  const { POST: publishOffer } = await import('../src/app/api/upload/route.ts');
  const calls = [];
  let images = 0;
  globalThis.fetch = async (url, init) => {
    calls.push(url);
    if (url === tokenUrl) return Response.json({ accessToken: 'direct-token', expiresIn: 900 });
    if (url === imageUrl) {
      images++;
      assert.equal(init.body.get('image').type, 'image/jpeg');
      return Response.json({ localPaths: [`/offerimages/${images}-s.jpg`, `/offerimages/${images}-l.jpg`, `/offerimages/${images}-o.jpg`] });
    }
    assert.equal(url, createUrl, 'no Blob, image downloads or other remote requests');
    const payload = JSON.parse(init.body);
    assert.equal(payload.details.mainOfferImage.originalSizeImage, '1-o.jpg');
    assert.equal(payload.details.offerImages[0].originalSizeImage, '2-o.jpg');
    return Response.json({ id: 'direct-offer' }, { status: 201 });
  };
  const refs = [];
  for (let i = 0; i < 2; i++) {
    const response = await publishPage(new Request('https://seller.example/api/collage-image', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...input.images[0], accountId: input.account.accountId, marketplace: 'eldorado' }),
    }));
    assert.equal(response.status, 200);
    refs.push((await response.json()).eldoradoImage);
  }
  const response = await publishOffer(new Request('https://seller.example/api/upload', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      ...input, ...input.account, images: [], imageUrls: [], eldoradoImages: refs,
      marketplaces: ['eldorado'], dryRun: false,
    }),
  }));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.results[0].ok, true);
  assert.equal(body.results[0].offerId, 'direct-offer');
  assert.deepEqual(calls, [tokenUrl, imageUrl, imageUrl, createUrl]);
  const fallback = await publishPage(new Request('https://seller.example/api/collage-image', {
    method: 'POST', body: JSON.stringify({ ...input.images[0], accountId: 'epic-id', marketplace: 'gameboost' }),
  }));
  assert.equal(fallback.status, 503, 'GameBoost still explicitly requires public image hosting');
  const combined = await publishOffer(new Request('https://seller.example/api/upload', {
    method: 'POST', body: JSON.stringify({
      ...input, ...input.account, eldoradoImages: refs, marketplaces: ['gameboost', 'eldorado'], dryRun: false,
    }),
  }));
  assert.equal(combined.status, 200);
  const combinedResults = (await combined.json()).results;
  assert.equal(combinedResults.find(r => r.marketplace === 'gameboost').ok, false);
  assert.equal(combinedResults.find(r => r.marketplace === 'eldorado').ok, true);
}));

for (const failing of ['gameboost', 'eldorado', null]) {
  test(`browser prepares both marketplaces independently when ${failing ?? 'neither'} fails`, async () => {
    const original = globalThis.fetch, calls = [];
    const pages = [1, 2].map(n => ({ filename: `page-${n}.webp`, contentType: 'image/webp', dataUrl: 'data:image/webp;base64,AAAA', itemCount: 1 }));
    try {
      globalThis.fetch = async (_url, init) => {
        const { marketplace, filename } = JSON.parse(init.body);
        calls.push([marketplace, filename]);
        if (marketplace === failing && filename === 'page-2.webp') {
          return Response.json({ error: 'storage refused' }, { status: 502 });
        }
        return Response.json(marketplace === 'eldorado'
          ? { eldoradoImage: { smallImage: filename, largeImage: filename, originalSizeImage: filename } }
          : { url: `https://images.example/${filename}` });
      };
      const result = await prepareMarketplaceImages(['gameboost', 'eldorado'], pages, 'epic-id', () => {});
      assert.deepEqual(result.ready, ['gameboost', 'eldorado'].filter(id => id !== failing));
      assert.equal(result.failures.length, failing ? 1 : 0);
      if (failing) assert.equal(result.failures[0].marketplace, failing);
      assert.equal(result.eldoradoImages.length, failing === 'eldorado' ? 0 : 2, 'never publish a partially uploaded collage');
      assert.equal(result.imageUrls.length, failing === 'gameboost' ? 0 : 2);
      assert.equal(calls.length, 4, 'failure must not skip the other marketplace');
    } finally { globalThis.fetch = original; }
  });
}
