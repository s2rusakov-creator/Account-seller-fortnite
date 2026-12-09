import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { checkImageHosting, hostCollageImages } from '../src/lib/marketplaces/image-hosting.ts';

test('GameBoost storage tries OIDC for the legacy store and only retries credentials for that store', async () => {
  const previous = { ...process.env };
  const legacyToken = 'vercel_blob_rw_legacytest_synthetic';
  const oidcToken = [
    Buffer.from('{"alg":"RS256"}').toString('base64url'),
    Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url'),
    'test-signature',
  ].join('.');
  const file = { filename: 'sample.webp', contentType: 'image/webp', base64: 'AQID' };
  const requests = [];
  let denyOidc = false;
  const server = createServer((request, response) => {
    const bearer = request.headers.authorization;
    requests.push({ bearer, store: request.headers['x-vercel-blob-store-id'], method: request.method });
    request.resume();
    const status = denyOidc && bearer === 'Bearer ' + oidcToken ? 403 : 200;
    const body = status === 403
      ? { error: { code: 'forbidden' } }
      : request.method === 'GET'
        ? { blobs: [], hasMore: false }
        : { url: 'https://test.public.blob.vercel-storage.com/sample.webp', pathname: 'sample.webp' };
    response.writeHead(status, { 'content-type': 'application/json' });
    response.end(JSON.stringify(body));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    process.env.VERCEL_BLOB_API_URL = 'http://127.0.0.1:' + server.address().port;
    process.env.BLOB_READ_WRITE_TOKEN = legacyToken;
    process.env.VERCEL_OIDC_TOKEN = oidcToken;
    delete process.env.BLOB_READ_WRITE_TOKEN_STORE_ID;
    delete process.env.BLOB_STORE_ID;

    assert.deepEqual(await checkImageHosting(), { ok: true });
    assert.deepEqual(requests.splice(0), [
      { bearer: 'Bearer ' + oidcToken, store: 'legacytest', method: 'GET' },
    ]);

    denyOidc = true;
    assert.equal((await hostCollageImages([file], 'qa-account'))[0].filename, 'sample.webp');
    assert.deepEqual(requests.splice(0).map(({ bearer, store }) => ({ bearer, store })), [
      { bearer: 'Bearer ' + oidcToken, store: 'legacytest' },
      { bearer: 'Bearer ' + legacyToken, store: 'legacytest' },
    ]);

    process.env.BLOB_READ_WRITE_TOKEN_STORE_ID = 'store_connectedtest';
    const blocked = await checkImageHosting();
    assert.equal(blocked.ok, false);
    assert.match(blocked.error, /Vercel Blob отклонил доступ/);
    assert.deepEqual(requests.splice(0), [{ bearer: 'Bearer ' + oidcToken, store: 'connectedtest', method: 'GET' }]);

    denyOidc = false;
    process.env.BLOB_STORE_ID = 'store_productiontest';
    assert.deepEqual(await checkImageHosting(), { ok: true });
    assert.deepEqual(requests.splice(0), [{ bearer: 'Bearer ' + oidcToken, store: 'productiontest', method: 'GET' }]);

    delete process.env.VERCEL_OIDC_TOKEN;
    const mismatched = await checkImageHosting();
    assert.equal(mismatched.ok, false);
    assert.match(mismatched.error, /относится к другому хранилищу/);
    assert.deepEqual(requests, []);
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in previous)) delete process.env[key];
    Object.assign(process.env, previous);
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});
