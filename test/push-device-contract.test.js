import test from 'node:test';
import assert from 'node:assert/strict';
import { Mozia, MoziaError } from '../dist/index.js';
import { MoziaServer } from '../dist/server.js';

/**
 * Phase B2 — client-side device lifecycle + authentication boundaries.
 *
 * WRITTEN, NOT EXECUTED. The client never holds a server key; its device registration runs through
 * auth (deviceInfo), and the deprecated unsupported push methods stay local rejections.
 */

function captureFetch() {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init, body: init?.body ? JSON.parse(init.body) : undefined });
    return {
      ok: true,
      status: 200,
      headers: { get: () => null },
      json: async () => ({ success: true, data: { user: { id: 1 }, session_token: 'st', installation: { id: 5, device_type: 'ios' } } }),
    };
  };
  return calls;
}

function client() {
  return new Mozia({ serverURL: 'https://mozia.test', appKey: 'mz_js_public_key' });
}

// --- CLIENT_UNSUPPORTED stays a local rejection (no network) -----------------------------

test('push.send and push.register reject with CLIENT_UNSUPPORTED and send no request', async () => {
  const calls = captureFetch();
  await assert.rejects(
    () => client().push.send(1, { title: 't', body: 'b' }),
    (e) => e instanceof MoziaError && e.status === 0 && e.code === 'CLIENT_UNSUPPORTED',
  );
  await assert.rejects(
    () => client().push.register(1, { device_token: 'x', device_type: 'ios' }),
    (e) => e instanceof MoziaError && e.status === 0 && e.code === 'CLIENT_UNSUPPORTED',
  );
  assert.equal(calls.length, 0);
});

// --- Client device registration via auth deviceInfo (additive) ---------------------------

test('login forwards additive push device fields under device_info', async () => {
  const calls = captureFetch();
  await client().auth.login(1, {
    email: 'ada@example.test',
    password: 'pw',
    deviceInfo: { deviceName: 'Ada iPhone', os: 'iOS', pushType: 'apns', appVersion: '2.1.0', locale: 'en' },
  });
  assert.deepEqual(calls[0].body.device_info, {
    device_name: 'Ada iPhone',
    os: 'iOS',
    push_type: 'apns',
    app_version: '2.1.0',
    locale: 'en',
  });
});

test('old clients sending only the original device fields are unchanged', async () => {
  const calls = captureFetch();
  await client().auth.login(1, { email: 'a@b.c', password: 'pw', deviceInfo: { deviceName: 'X', os: 'iOS', browser: 'Safari' } });
  assert.deepEqual(calls[0].body.device_info, { device_name: 'X', os: 'iOS', browser: 'Safari' });
});

test('logout(true) requests installation deletion (current-device logout)', async () => {
  const calls = captureFetch();
  await client().withSession('st').auth.logout(1, true);
  assert.match(calls[0].url, /\/api\/apps\/1\/auth\/logout$/);
  assert.deepEqual(calls[0].body, { delete_installation: true });
});

test('account switch: a new login re-registers the device for the new user', async () => {
  const calls = captureFetch();
  // Device logs out (optionally dropping its installation) then logs in as another user; Core
  // upserts the installation by device token and reassigns the owner — the SDK just sends both.
  await client().withSession('old').auth.logout(1, false);
  await client().auth.login(1, { email: 'bob@example.test', password: 'pw', deviceInfo: { deviceName: 'Shared iPad', pushType: 'apns' } });
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].body.device_info, { device_name: 'Shared iPad', push_type: 'apns' });
});

// --- Client/server separation ------------------------------------------------------------

test('the client Mozia exposes self device management but no privileged send', () => {
  const c = client();
  assert.equal(typeof c.push.send, 'function'); // present but CLIENT_UNSUPPORTED
  // Self-service device management IS on the client (session-scoped, no server key)...
  assert.equal(typeof c.installations.register, 'function');
  assert.equal(typeof c.installations.updateToken, 'function');
  // ...but privileged sending is only on MoziaServer.
  const s = new MoziaServer({ serverURL: 'https://mozia.test', apiKey: 'mz_server' });
  assert.equal(typeof s.push.send, 'function');
  assert.equal(typeof s.installations.register, 'function');
});

test('the client never sends a server-key header', async () => {
  const calls = captureFetch();
  await client().auth.login(1, { email: 'a@b.c', password: 'pw' });
  assert.equal(calls[0].init.headers['X-Mozia-App-Key'], 'mz_js_public_key');
  assert.equal(calls[0].init.headers['X-Mozia-Api-Key'], undefined);
});
