import test from 'node:test';
import assert from 'node:assert/strict';
import { MoziaError } from '../dist/index.js';
import { MoziaServer } from '../dist/server.js';

/**
 * Mozia Core 1.4.0 — server-side webhook management contract.
 *
 * Asserts what goes on the wire (method, path, headers, body) against the FROZEN Core 1.4.0 webhooks
 * contract, plus response decoding, pagination, the one-time-secret shape, secret redaction and the
 * server-key authentication boundary. fetch is mocked; nothing talks to a server.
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

const SUBSCRIPTION = {
  id: 5,
  name: 'orders',
  url: 'https://hooks.example.com/mozia',
  events: ['record.created', 'record.updated'],
  collection_id: 3,
  enabled: true,
  secret_version: 1,
  created_at: '2026-12-10T00:00:00.000000Z',
  updated_at: '2026-12-10T00:00:00.000000Z',
};

const DELIVERY = {
  id: 90,
  event_id: '01JF8Z0K0000000000000000AB',
  subscription_id: 5,
  status: 'failed',
  attempts: 3,
  last_status_code: 500,
  last_error_code: 'HTTP_5XX',
  response_summary: 'Internal Server Error',
  next_attempt_at: null,
  last_attempt_at: '2026-12-10T00:01:00.000000Z',
  delivered_at: null,
  created_at: '2026-12-10T00:00:00.000000Z',
};

// --- Every operation → exact route + method ----------------------------------------------

test('list GETs /webhooks with the server key, decodes paginated meta', async () => {
  const calls = captureFetch({
    json: { success: true, data: [SUBSCRIPTION], meta: { limit: 25, skip: 0, total: 1 } },
  });
  const res = await server().webhooks.list(1, { limit: 25, skip: 0 });

  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /\/api\/apps\/1\/webhooks\?limit=25&skip=0$/);
  assert.equal(calls[0].init.method, 'GET');
  assert.equal(calls[0].init.headers['X-Mozia-Api-Key'], 'mz_rest_server_key');
  assert.equal(calls[0].init.headers['X-Mozia-App-Key'], undefined); // never a public-key header
  assert.equal(res.meta.total, 1);
  assert.equal(res.data[0].id, 5);
});

test('list without options sends no query string', async () => {
  const calls = captureFetch({ json: { success: true, data: [], meta: { limit: 25, skip: 0, total: 0 } } });
  await server().webhooks.list(1);
  assert.match(calls[0].url, /\/api\/apps\/1\/webhooks$/);
});

test('create POSTs url/events/name/collection_id and reveals the signing secret once', async () => {
  const calls = captureFetch({
    status: 201,
    json: { success: true, data: { subscription: SUBSCRIPTION, signing_secret: 'a'.repeat(64) } },
  });

  const res = await server().webhooks.create(1, {
    url: 'https://hooks.example.com/mozia',
    events: ['record.created', 'record.updated'],
    name: 'orders',
    collectionId: 3,
  });

  assert.match(calls[0].url, /\/api\/apps\/1\/webhooks$/);
  assert.equal(calls[0].init.method, 'POST');
  assert.deepEqual(calls[0].body, {
    url: 'https://hooks.example.com/mozia',
    events: ['record.created', 'record.updated'],
    name: 'orders',
    collection_id: 3,
  });
  // One-time secret lives on the envelope, never inside the subscription object.
  assert.equal(res.data.signing_secret, 'a'.repeat(64));
  assert.equal(res.data.subscription.signing_secret, undefined);
});

test('create omits name/collection_id when not provided', async () => {
  const calls = captureFetch({
    status: 201,
    json: { success: true, data: { subscription: SUBSCRIPTION, signing_secret: 'b'.repeat(64) } },
  });
  await server().webhooks.create(1, { url: 'https://h.example.com', events: ['record.deleted'] });
  assert.deepEqual(calls[0].body, { url: 'https://h.example.com', events: ['record.deleted'] });
});

test('create sends collection_id:null when explicitly null (app-wide)', async () => {
  const calls = captureFetch({
    status: 201,
    json: { success: true, data: { subscription: SUBSCRIPTION, signing_secret: 'c'.repeat(64) } },
  });
  await server().webhooks.create(1, {
    url: 'https://h.example.com',
    events: ['record.created'],
    name: null,
    collectionId: null,
  });
  assert.deepEqual(calls[0].body, {
    url: 'https://h.example.com',
    events: ['record.created'],
    name: null,
    collection_id: null,
  });
});

test('get GETs one subscription and never carries a signing secret (redaction)', async () => {
  const calls = captureFetch({ json: { success: true, data: SUBSCRIPTION } });
  const res = await server().webhooks.get(1, 5);
  assert.match(calls[0].url, /\/api\/apps\/1\/webhooks\/5$/);
  assert.equal(calls[0].init.method, 'GET');
  assert.equal(res.data.signing_secret, undefined);
  assert.equal('signing_secret' in res.data, false);
});

test('update PATCHes a partial body and never includes a signing secret', async () => {
  const calls = captureFetch({ json: { success: true, data: { ...SUBSCRIPTION, enabled: false } } });
  await server().webhooks.update(1, 5, { url: 'https://new.example.com/hook', enabled: false });
  assert.match(calls[0].url, /\/api\/apps\/1\/webhooks\/5$/);
  assert.equal(calls[0].init.method, 'PATCH');
  assert.deepEqual(calls[0].body, { url: 'https://new.example.com/hook', enabled: false });
  // The update path has no secret field — the secret is only ever set via rotate-secret.
  assert.equal(Object.prototype.hasOwnProperty.call(calls[0].body, 'signing_secret'), false);
});

test('enable and disable POST to their dedicated routes with no body', async () => {
  const en = captureFetch({ json: { success: true, data: { ...SUBSCRIPTION, enabled: true } } });
  await server().webhooks.enable(1, 5);
  assert.match(en[0].url, /\/api\/apps\/1\/webhooks\/5\/enable$/);
  assert.equal(en[0].init.method, 'POST');
  assert.equal(en[0].init.body, undefined);

  const dis = captureFetch({ json: { success: true, data: { ...SUBSCRIPTION, enabled: false } } });
  await server().webhooks.disable(1, 5);
  assert.match(dis[0].url, /\/api\/apps\/1\/webhooks\/5\/disable$/);
  assert.equal(dis[0].init.method, 'POST');
  assert.equal(dis[0].init.body, undefined);
});

test('rotateSecret POSTs and reveals the new secret + incremented version once', async () => {
  const calls = captureFetch({ json: { success: true, data: { signing_secret: 'd'.repeat(64), secret_version: 2 } } });
  const res = await server().webhooks.rotateSecret(1, 5);
  assert.match(calls[0].url, /\/api\/apps\/1\/webhooks\/5\/rotate-secret$/);
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.body, undefined);
  assert.equal(res.data.signing_secret, 'd'.repeat(64));
  assert.equal(res.data.secret_version, 2);
});

test('remove DELETEs and decodes the message', async () => {
  const calls = captureFetch({ json: { success: true, message: 'Webhook subscription deleted.' } });
  const res = await server().webhooks.remove(1, 5);
  assert.match(calls[0].url, /\/api\/apps\/1\/webhooks\/5$/);
  assert.equal(calls[0].init.method, 'DELETE');
  assert.equal(res.message, 'Webhook subscription deleted.');
});

test('listDeliveries GETs the deliveries collection with pagination', async () => {
  const calls = captureFetch({ json: { success: true, data: [DELIVERY], meta: { limit: 10, skip: 20, total: 1 } } });
  const res = await server().webhooks.listDeliveries(1, 5, { limit: 10, skip: 20 });
  assert.match(calls[0].url, /\/api\/apps\/1\/webhooks\/5\/deliveries\?limit=10&skip=20$/);
  assert.equal(calls[0].init.method, 'GET');
  assert.equal(res.data[0].event_id, DELIVERY.event_id);
  assert.equal(res.meta.skip, 20);
});

test('getDelivery GETs one delivery', async () => {
  const calls = captureFetch({ json: { success: true, data: DELIVERY } });
  const res = await server().webhooks.getDelivery(1, 5, 90);
  assert.match(calls[0].url, /\/api\/apps\/1\/webhooks\/5\/deliveries\/90$/);
  assert.equal(calls[0].init.method, 'GET');
  assert.equal(res.data.status, 'failed');
});

test('retryDelivery POSTs to the retry route and decodes the delivery', async () => {
  const calls = captureFetch({ json: { success: true, data: { ...DELIVERY, status: 'queued', attempts: 3 } } });
  const res = await server().webhooks.retryDelivery(1, 5, 90);
  assert.match(calls[0].url, /\/api\/apps\/1\/webhooks\/5\/deliveries\/90\/retry$/);
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.body, undefined);
  assert.equal(res.data.status, 'queued');
});

test('retryDelivery surfaces 409 CONFLICT for a non-retryable delivery', async () => {
  captureFetch({
    ok: false,
    status: 409,
    json: {
      success: false,
      code: 'CONFLICT',
      message: 'Only a failed delivery can be retried; a delivered or in-flight delivery cannot.',
    },
  });
  await assert.rejects(
    () => server().webhooks.retryDelivery(1, 5, 90),
    (e) => e instanceof MoziaError && e.status === 409 && e.code === 'CONFLICT',
  );
});

test('test POSTs to the test route and decodes the 202 synthetic delivery', async () => {
  const calls = captureFetch({ status: 202, json: { success: true, data: { delivery: { ...DELIVERY, status: 'queued' } } } });
  const res = await server().webhooks.test(1, 5);
  assert.match(calls[0].url, /\/api\/apps\/1\/webhooks\/5\/test$/);
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.body, undefined);
  assert.equal(res.data.delivery.status, 'queued');
});

// --- Local validation (no request) -------------------------------------------------------

test('create rejects a missing url and empty events locally (no request)', async () => {
  const calls = captureFetch();
  await assert.rejects(
    () => server().webhooks.create(1, { url: '', events: ['record.created'] }),
    (e) => e instanceof MoziaError && e.code === 'INVALID_ARGUMENT',
  );
  await assert.rejects(
    () => server().webhooks.create(1, { url: 'https://h.example.com', events: [] }),
    (e) => e instanceof MoziaError && e.code === 'INVALID_ARGUMENT',
  );
  assert.equal(calls.length, 0);
});

test('create rejects a non-integer collectionId locally (no request)', async () => {
  const calls = captureFetch();
  await assert.rejects(
    () => server().webhooks.create(1, { url: 'https://h.example.com', events: ['record.created'], collectionId: 0 }),
    (e) => e instanceof MoziaError && e.code === 'INVALID_ARGUMENT',
  );
  assert.equal(calls.length, 0);
});

test('update rejects an empty change set locally (no request)', async () => {
  const calls = captureFetch();
  await assert.rejects(
    () => server().webhooks.update(1, 5, {}),
    (e) => e instanceof MoziaError && e.code === 'INVALID_ARGUMENT',
  );
  assert.equal(calls.length, 0);
});

test('a non-positive webhook id is refused locally and never addresses another route', () => {
  // The id is validated while the path is built (idSegment), so a bad id throws synchronously —
  // the same convention as the existing installations.remove/push history routes. No request is sent.
  const calls = captureFetch();
  assert.throws(
    () => server().webhooks.get(1, -1),
    (e) => e instanceof MoziaError && e.code === 'INVALID_ARGUMENT',
  );
  assert.throws(
    () => server().webhooks.getDelivery(1, 5, 0),
    (e) => e instanceof MoziaError && e.code === 'INVALID_ARGUMENT',
  );
  assert.equal(calls.length, 0);
});

// --- Typed Core error surfaces -----------------------------------------------------------

test('capability denial surfaces 403 FORBIDDEN', async () => {
  captureFetch({ ok: false, status: 403, json: { success: false, message: 'forbidden', code: 'FORBIDDEN' } });
  await assert.rejects(
    () => server().webhooks.list(1),
    (e) => e instanceof MoziaError && e.status === 403 && e.code === 'FORBIDDEN',
  );
});

test('a cross-app subscription id surfaces 404 NOT_FOUND (never leaks existence)', async () => {
  captureFetch({ ok: false, status: 404, json: { success: false, message: 'not found', code: 'NOT_FOUND' } });
  await assert.rejects(
    () => server().webhooks.get(1, 5),
    (e) => e instanceof MoziaError && e.status === 404 && e.code === 'NOT_FOUND',
  );
});

test('a disallowed destination surfaces 422 VALIDATION_ERROR with field errors', async () => {
  captureFetch({
    ok: false,
    status: 422,
    json: {
      success: false,
      code: 'VALIDATION_ERROR',
      message: 'The given data was invalid.',
      errors: { url: ['The webhook URL is not an allowed destination.'] },
    },
  });
  await assert.rejects(
    () => server().webhooks.create(1, { url: 'https://169.254.169.254/latest', events: ['record.created'] }),
    (e) =>
      e instanceof MoziaError &&
      e.status === 422 &&
      e.code === 'VALIDATION_ERROR' &&
      Array.isArray(e.errors.url),
  );
});
