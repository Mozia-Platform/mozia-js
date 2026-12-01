import test from 'node:test';
import assert from 'node:assert/strict';
import { Mozia, MoziaError } from '../dist/index.js';

/**
 * B2.1 — authenticated client device self-management (/me/installation).
 *
 * WRITTEN, NOT EXECUTED. These assert the wire contract (method, path, body, auth headers) and the
 * local guard that these operations require an app-user session. fetch is mocked.
 */

function captureFetch(response) {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init, body: init?.body ? JSON.parse(init.body) : undefined });
    return {
      ok: response?.ok ?? true,
      status: response?.status ?? 200,
      headers: { get: () => null },
      json: async () => response?.json ?? { success: true, data: { id: 5, device_token_suffix: '123456' } },
    };
  };
  return calls;
}

function authed() {
  // A client with a public app key AND an app-user session token.
  return new Mozia({ serverURL: 'https://mozia.test', appKey: 'mz_js_public', sessionToken: 'sess-123' });
}

test('register POSTs to /me/installation with the app key + session token and exact fields', async () => {
  const calls = captureFetch({ status: 201 });
  await authed().installations.register(1, {
    deviceToken: 'fcm-real-token-123456',
    deviceType: 'android',
    pushType: 'fcm',
    appVersion: '2.1.0',
    locale: 'en',
  });

  assert.match(calls[0].url, /\/api\/apps\/1\/me\/installation$/);
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.headers['X-Mozia-App-Key'], 'mz_js_public');
  assert.equal(calls[0].init.headers['X-Mozia-Session-Token'], 'sess-123');
  assert.equal(calls[0].init.headers['X-Mozia-Api-Key'], undefined); // never a server key
  assert.deepEqual(calls[0].body, {
    device_token: 'fcm-real-token-123456',
    device_type: 'android',
    push_type: 'fcm',
    app_version: '2.1.0',
    locale: 'en',
  });
});

test('updateToken PATCHes just the new device token (token refresh after login)', async () => {
  const calls = captureFetch();
  await authed().installations.updateToken(1, 'rotated-token-xyz');
  assert.match(calls[0].url, /\/api\/apps\/1\/me\/installation$/);
  assert.equal(calls[0].init.method, 'PATCH');
  assert.deepEqual(calls[0].body, { device_token: 'rotated-token-xyz' });
});

test('updateMetadata PATCHes only the permitted metadata fields', async () => {
  const calls = captureFetch();
  await authed().installations.updateMetadata(1, { appVersion: '3.0.0', locale: 'fr' });
  assert.equal(calls[0].init.method, 'PATCH');
  assert.deepEqual(calls[0].body, { app_version: '3.0.0', locale: 'fr' });
});

test('remove DELETEs the caller\'s own installation', async () => {
  const calls = captureFetch({ json: { success: true, message: 'Installation removed.' } });
  await authed().installations.remove(1);
  assert.match(calls[0].url, /\/api\/apps\/1\/me\/installation$/);
  assert.equal(calls[0].init.method, 'DELETE');
});

test('self-management requires a session: without one it rejects locally and sends nothing', async () => {
  const calls = captureFetch();
  const noSession = new Mozia({ serverURL: 'https://mozia.test', appKey: 'mz_js_public' });
  await assert.rejects(
    () => noSession.installations.register(1, { deviceToken: 't', deviceType: 'ios' }),
    (e) => e instanceof MoziaError && e.status === 0 && e.code === 'UNAUTHENTICATED',
  );
  await assert.rejects(
    () => noSession.installations.updateToken(1, 't'),
    (e) => e instanceof MoziaError && e.code === 'UNAUTHENTICATED',
  );
  await assert.rejects(
    () => noSession.installations.remove(1),
    (e) => e instanceof MoziaError && e.code === 'UNAUTHENTICATED',
  );
  assert.equal(calls.length, 0);
});

test('withSession attaches the session so installations become usable', async () => {
  const calls = captureFetch({ status: 201 });
  const base = new Mozia({ serverURL: 'https://mozia.test', appKey: 'mz_js_public' });
  await base.withSession('sess-xyz').installations.register(1, { deviceToken: 't', deviceType: 'ios' });
  assert.equal(calls[0].init.headers['X-Mozia-Session-Token'], 'sess-xyz');
});

test('account switch: after the prior user logs out, re-register binds the device to the new user', async () => {
  // Account switching works through logout (which detaches/removes the installation) then a fresh
  // register under the new session. The SDK just sends the token + the new session — never
  // app_user_id, and never a claim of ownership. Core decides whether the token is claimable.
  const calls = captureFetch({ status: 201 });
  const mozia = new Mozia({ serverURL: 'https://mozia.test', appKey: 'mz_js_public' });
  await mozia.withSession('session-user-b').installations.register(1, { deviceToken: 'shared', deviceType: 'ios' });
  assert.equal(calls[0].init.headers['X-Mozia-Session-Token'], 'session-user-b');
  assert.equal(calls[0].body.app_user_id, undefined); // ownership never asserted by the client
});

test('a token owned by another live user surfaces Core 409 INSTALLATION_OWNERSHIP_CONFLICT', async () => {
  // Possession is not ownership: if the token still belongs to a different, logged-in user, Core
  // refuses the transfer and the SDK surfaces that typed conflict (it never silently "succeeds").
  captureFetch({
    ok: false,
    status: 409,
    json: { success: false, message: 'already registered to another user', code: 'INSTALLATION_OWNERSHIP_CONFLICT' },
  });
  await assert.rejects(
    () => authed().installations.register(1, { deviceToken: 'someone-elses-token', deviceType: 'ios' }),
    (e) => e instanceof MoziaError && e.status === 409 && e.code === 'INSTALLATION_OWNERSHIP_CONFLICT',
  );
});
