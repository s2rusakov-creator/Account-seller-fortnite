import test from 'node:test';
import assert from 'node:assert/strict';
import { POST as resolve } from '../src/app/api/email-provider/route.ts';
import { POST as publish } from '../src/app/api/upload/route.ts';
import { eldorado } from '../src/lib/marketplaces/eldorado.ts';

test('publication verifies an unfamiliar mailbox provider while preview tolerates lookup failures', async () => {
  const previous = { ...process.env }, originalFetch = globalThis.fetch, originalUpload = eldorado.upload;
  Object.assign(process.env, { BOT_NOTIFY_URL: 'https://bot.example/api/notify', BOT_NOTIFY_KEY: 'server-secret' });
  const headers = { 'content-type': 'application/json', 'x-caller': 'tg:123' };
  let knownProvider = 'firstmail';
  let captured;
  globalThis.fetch = async (url, init) => {
    assert.equal(url.pathname, '/api/mailbox-provider');
    const body = JSON.parse(init.body);
    assert.equal(body.chatId, 123);
    assert.equal(body.email, 'box@future-domain.example');
    assert.equal(init.headers['x-api-key'], 'server-secret');
    return Response.json({ found: true, provider: knownProvider });
  };
  eldorado.upload = async input => { captured = input; return { marketplace: 'eldorado', label: 'Eldorado', ok: true, dryRun: true }; };
  const input = {
    tag: '#Y0GLLV2YY', accountId: 'epic-example', title: 'Example', description: 'Example account', price: 10,
    marketplaces: ['eldorado'], dryRun: true,
    credentials: { email: 'box@future-domain.example', emailPassword: 'mail-secret', emailProvider: 'auto' },
  };
  try {
    const result = await resolve(new Request('https://seller.example/api/email-provider', { method: 'POST', headers, body: JSON.stringify({ email: input.credentials.email }) }));
    assert.equal((await result.json()).provider, 'firstmail');
    assert.equal((await publish(new Request('https://seller.example/api/upload', { method: 'POST', headers, body: JSON.stringify(input) }))).status, 200);
    assert.equal(captured.credentials.emailProvider, 'firstmail');
    assert.equal(eldorado.buildPayload(captured).accountDeliveryDetails[0].emailDetails.emailProviderUrl, 'https://firstmail.ltd');
    knownProvider = 'cloudflare';
    input.credentials.emailProvider = 'firstmail';
    await publish(new Request('https://seller.example/api/upload', { method: 'POST', headers, body: JSON.stringify(input) }));
    assert.equal(captured.credentials.emailProvider, 'auto');
    assert.equal(eldorado.buildPayload(captured).accountDeliveryDetails[0].emailDetails.emailProviderUrl, 'https://future-domain.example');
    globalThis.fetch = async () => new Response(null, { status: 502 });
    const preview = await publish(new Request('https://seller.example/api/upload', { method: 'POST', headers, body: JSON.stringify(input) }));
    assert.equal(preview.status, 200);
    assert.match((await preview.json()).mailboxWarning, /Не удалось проверить провайдера почты/);

    captured = null;
    const liveInput = { ...input, dryRun: false, credentials: { ...input.credentials, login: 'epic-login', password: 'epic-password' } };
    assert.equal((await publish(new Request('https://seller.example/api/upload', { method: 'POST', headers, body: JSON.stringify(liveInput) }))).status, 503);
    assert.equal(captured, null);

    input.credentials.email = 'box@outlook.com';
    const knownDomain = await publish(new Request('https://seller.example/api/upload', { method: 'POST', headers, body: JSON.stringify(input) }));
    assert.equal(knownDomain.status, 200);
    assert.equal((await knownDomain.json()).mailboxWarning, undefined);
    assert.equal(captured.credentials.emailProvider, 'auto');
    assert.equal(eldorado.buildPayload(captured).accountDeliveryDetails[0].emailDetails.emailProviderUrl, 'https://outlook.live.com');

    let lookupCalls = 0;
    globalThis.fetch = async () => { lookupCalls++; return new Response(null, { status: 500 }); };
    input.credentials.email = 'incomplete-address';
    const invalidPreview = await publish(new Request('https://seller.example/api/upload', { method: 'POST', headers, body: JSON.stringify(input) }));
    assert.equal(invalidPreview.status, 200);
    assert.match((await invalidPreview.json()).mailboxWarning, /Укажите полный адрес почты/);
    assert.equal(captured.credentials.email, undefined);
    assert.equal(captured.credentials.emailPassword, undefined);
    assert.equal(lookupCalls, 0);

    captured = null;
    liveInput.credentials.email = input.credentials.email;
    const invalidLive = await publish(new Request('https://seller.example/api/upload', { method: 'POST', headers, body: JSON.stringify(liveInput) }));
    assert.equal(invalidLive.status, 400);
    assert.match((await invalidLive.json()).error, /Укажите полный адрес почты/);
    assert.equal(captured, null);
    assert.equal(lookupCalls, 0);
  } finally {
    globalThis.fetch = originalFetch; eldorado.upload = originalUpload;
    for (const key of Object.keys(process.env)) if (!(key in previous)) delete process.env[key];
    Object.assign(process.env, previous);
  }
});
