import test from 'node:test';
import assert from 'node:assert/strict';
import { Mozia, MoziaError } from '../dist/index.js';
import { MoziaServer } from '../dist/server.js';

/**
 * Phase B2 — server-side push + installation contract.
 *
 * WRITTEN, NOT EXECUTED (no build/test run in this task). These assert what goes on the wire
 * (method, path, headers, body) against the ACTUAL Core 1.3.0 contract, and the client/server
 * authentication boundary. fetch is mocked; nothing talks to a server.
 */

function captureFetch(response) {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init, body: init?.body ? JSON.parse(init.body) : undefined });
    return {
      ok: response?.ok ?? true,
      status: response?.status ?? 200,
      headers: { get: () => null },
      json: async () => response?.json ?? { success: true, data: {} },
    };
  };
  return calls;
}

function server() {
  return new MoziaServer({ serverURL: 'https://mozia.test', apiKey: 'mz_rest_server_key' });
}

// --- Installation registration / token updates -------------------------------------------

test('installations.register POSTs to /installations with the server key and exact fields', async () => {
  const calls = captureFetch({ status: 201, json: { success: true, data: { id: 7, device_token_suffix: '123456' } } });

  await server().installations.register(1, {
    deviceToken: 'raw-fcm-token-123456',
    deviceType: 'android',
    pushType: 'fcm',
    appUserId: 42,
    appVersion: '2.1.0',
    locale: 'en',
  });

  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /\/api\/apps\/1\/installations$/);
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.headers['X-Mozia-Api-Key'], 'mz_rest_server_key');
  assert.equal(calls[0].init.headers['X-Mozia-App-Key'], undefined); // never a public-key header
  assert.deepEqual(calls[0].body, {
    device_token: 'raw-fcm-token-123456',
    device_type: 'android',
    push_type: 'fcm',
    app_user_id: 42,
    app_version: '2.1.0',
    locale: 'en',
  });
});

test('installations.update is a re-registration of the same token', async () => {
  const calls = captureFetch({ status: 201, json: { success: true, data: { id: 7 } } });
  await server().installations.update(1, { deviceToken: 'same-token', deviceType: 'ios', pushType: 'apns' });
  assert.equal(calls[0].init.method, 'POST');
  assert.deepEqual(calls[0].body, { device_token: 'same-token', device_type: 'ios', push_type: 'apns' });
});

test('installations.register rejects a missing device token locally (no request)', async () => {
  const calls = captureFetch();
  await assert.rejects(
    () => server().installations.register(1, { deviceToken: '', deviceType: 'ios' }),
    (e) => e instanceof MoziaError && e.code === 'INVALID_ARGUMENT',
  );
  assert.equal(calls.length, 0);
});

test('installations.list GETs with limit/skip and installations.remove DELETEs by id', async () => {
  const calls = captureFetch({ json: { success: true, data: [], meta: { limit: 10, skip: 0, total: 0 } } });
  await server().installations.list(1, { limit: 10, skip: 0 });
  assert.match(calls[0].url, /\/api\/apps\/1\/installations\?limit=10&skip=0$/);
  assert.equal(calls[0].init.method, 'GET');

  const del = captureFetch({ json: { success: true, message: 'Installation removed successfully.' } });
  await server().installations.remove(1, 7);
  assert.match(del[0].url, /\/api\/apps\/1\/installations\/7$/);
  assert.equal(del[0].init.method, 'DELETE');
});

// --- Sending / targeting / idempotency ---------------------------------------------------

test('push.send POSTs explicit targeting and an idempotency key', async () => {
  const calls = captureFetch({ json: { success: true, data: { notification_id: 9, status: 'queued', scheduled_at: null, deliveries: 3 } } });

  const res = await server().push.send(1, {
    title: 'Order shipped',
    body: 'On its way',
    data: { orderId: 5571 },
    target: { appUserIds: [42, 43] },
    idempotencyKey: 'order-5571',
  });

  assert.match(calls[0].url, /\/api\/apps\/1\/push\/send$/);
  assert.equal(calls[0].init.method, 'POST');
  assert.deepEqual(calls[0].body, {
    title: 'Order shipped',
    body: 'On its way',
    app_user_ids: [42, 43],
    data: { orderId: 5571 },
    idempotency_key: 'order-5571',
  });
  assert.equal(res.data.status, 'queued');
});

test('push.send never turns empty/invalid targeting into a broadcast', async () => {
  const calls = captureFetch();
  // Empty installation list -> local INVALID_ARGUMENT, no request.
  await assert.rejects(
    () => server().push.send(1, { title: 'x', body: 'y', target: { installationIds: [] } }),
    (e) => e instanceof MoziaError && e.code === 'INVALID_ARGUMENT',
  );
  // Missing target entirely (bad caller) -> local INVALID_ARGUMENT, no request.
  await assert.rejects(
    () => server().push.send(1, { title: 'x', body: 'y', target: {} }),
    (e) => e instanceof MoziaError && e.code === 'INVALID_ARGUMENT',
  );
  assert.equal(calls.length, 0);
});

test('an explicit { all: true } broadcast sends broadcast:true (never a missing target)', async () => {
  const calls = captureFetch({ json: { success: true, data: { notification_id: 1, status: 'queued', scheduled_at: null, deliveries: 10 } } });
  await server().push.send(1, { title: 'Maintenance', body: 'Tonight', target: { all: true } });
  assert.deepEqual(calls[0].body, { title: 'Maintenance', body: 'Tonight', broadcast: true });
});

test('push.schedule serializes a Date to an absolute ISO instant and requires scheduledAt', async () => {
  const calls = captureFetch({ json: { success: true, data: { notification_id: 2, status: 'scheduled', scheduled_at: '2027-01-01T00:00:00.000Z', deliveries: 1 } } });
  const when = new Date('2027-01-01T00:00:00.000Z');
  await server().push.schedule(1, { title: 't', body: 'b', target: { channels: ['ios'] }, scheduledAt: when });
  assert.equal(calls[0].body.scheduled_at, '2027-01-01T00:00:00.000Z');
  assert.deepEqual(calls[0].body.channels, ['ios']);

  const none = captureFetch();
  await assert.rejects(
    () => server().push.schedule(1, { title: 't', body: 'b', target: { all: true } }),
    (e) => e instanceof MoziaError && e.code === 'INVALID_ARGUMENT',
  );
  assert.equal(none.length, 0);
});

// --- History / status / cancel / retry ---------------------------------------------------

test('push history, status, cancel and retry map to the right endpoints', async () => {
  const list = captureFetch({ json: { success: true, data: [{ id: 1, title: 't', status: 'provider_accepted', scheduled_at: null, created_at: '2026-12-01T00:00:00Z' }] } });
  await server().push.listNotifications(1, { limit: 5 });
  assert.match(list[0].url, /\/api\/apps\/1\/push\/notifications\?limit=5$/);

  const show = captureFetch({ json: { success: true, data: { id: 1, title: 't', status: 'provider_accepted', scheduled_at: null, created_at: null, delivery_status_counts: { provider_accepted: 2, failed: 1 } } } });
  const detail = await server().push.getNotification(1, 1);
  assert.equal(detail.data.delivery_status_counts.provider_accepted, 2);

  const cancel = captureFetch({ json: { success: true, data: { cancelled_deliveries: 2 } } });
  await server().push.cancel(1, 1);
  assert.equal(cancel[0].init.method, 'DELETE');

  const retry = captureFetch({ json: { success: true, data: { requeued_deliveries: 1 } } });
  await server().push.retry(1, 1);
  assert.match(retry[0].url, /\/api\/apps\/1\/push\/notifications\/1\/retry$/);
  assert.equal(retry[0].init.method, 'POST');
});

// --- Typed Core error surfaces -----------------------------------------------------------

test('PUSH_UNAVAILABLE (501) and PUSH_IDEMPOTENCY_CONFLICT (409) surface as MoziaError codes', async () => {
  captureFetch({ ok: false, status: 501, json: { success: false, message: 'unavailable', code: 'PUSH_UNAVAILABLE' } });
  await assert.rejects(
    () => server().push.send(1, { title: 't', body: 'b', target: { all: true } }),
    (e) => e instanceof MoziaError && e.status === 501 && e.code === 'PUSH_UNAVAILABLE',
  );

  captureFetch({ ok: false, status: 409, json: { success: false, message: 'conflict', code: 'PUSH_IDEMPOTENCY_CONFLICT' } });
  await assert.rejects(
    () => server().push.send(1, { title: 't', body: 'b', target: { all: true }, idempotencyKey: 'k' }),
    (e) => e instanceof MoziaError && e.status === 409 && e.code === 'PUSH_IDEMPOTENCY_CONFLICT',
  );
});

test('a public key used as a server key surfaces Core 403 FORBIDDEN (never authorized)', async () => {
  captureFetch({ ok: false, status: 403, json: { success: false, message: 'forbidden', code: 'FORBIDDEN' } });
  await assert.rejects(
    () => server().push.send(1, { title: 't', body: 'b', target: { all: true } }),
    (e) => e instanceof MoziaError && e.status === 403 && e.code === 'FORBIDDEN',
  );
});
