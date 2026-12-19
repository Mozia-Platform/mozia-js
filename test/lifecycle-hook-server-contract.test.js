import test from 'node:test';
import assert from 'node:assert/strict';
import { MoziaError } from '../dist/index.js';
import { MoziaServer } from '../dist/server.js';

/**
 * Mozia Core 1.5.0 — server-side lifecycle-hook management contract.
 *
 * Asserts what goes on the wire (method, path, headers, body) against the FROZEN Core 1.5.0
 * Lifecycle Hooks contract (§7 routes), plus response decoding, pagination, the one-time-secret
 * shape, secret redaction and the server-key authentication boundary. fetch is mocked; nothing
 * talks to a server.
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

const HOOK = {
  id: 7,
  app_id: 1,
  collection_id: 3,
  event: 'beforeCreate',
  phase: 'before',
  url: 'https://hooks.example.com/mozia',
  active: true,
  priority: 0,
  timeout_ms: null,
  transform_allowed: false,
  description: 'guard orders',
  secret_version: 1,
  created_at: '2026-12-17T00:00:00.000000Z',
  updated_at: '2026-12-17T00:00:00.000000Z',
};

const EXECUTION = {
  id: 90,
  hook_id: 7,
  app_id: 1,
  event: 'beforeCreate',
  phase: 'before',
  url: 'https://hooks.example.com/mozia',
  record_id: null,
  outcome: 'allowed',
  status_code: 200,
  duration_ms: 42,
  attempt: 1,
  error_reason: null,
  correlation_id: '11111111-2222-3333-4444-555555555555',
  created_at: '2026-12-17T00:01:00.000000Z',
};

// --- Every operation → exact route + method ----------------------------------------------

test('list GETs /lifecycle-hooks with the server key, decodes paginated meta', async () => {
  const calls = captureFetch({
    json: { success: true, data: [HOOK], meta: { limit: 25, skip: 0, total: 1 } },
  });
  const res = await server().lifecycleHooks.list(1, { limit: 25, skip: 0 });

  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /\/api\/apps\/1\/lifecycle-hooks\?limit=25&skip=0$/);
  assert.equal(calls[0].init.method, 'GET');
  assert.equal(calls[0].init.headers['X-Mozia-Api-Key'], 'mz_rest_server_key');
  assert.equal(calls[0].init.headers['X-Mozia-App-Key'], undefined); // never a public-key header
  assert.equal(res.meta.total, 1);
  assert.equal(res.data[0].id, 7);
});

test('list without options sends no query string', async () => {
  const calls = captureFetch({ json: { success: true, data: [], meta: { limit: 25, skip: 0, total: 0 } } });
  await server().lifecycleHooks.list(1);
  assert.match(calls[0].url, /\/api\/apps\/1\/lifecycle-hooks$/);
});

test('create POSTs event/url/collection_id/priority/timeout_ms/transform_allowed and reveals the secret once', async () => {
  const calls = captureFetch({
    status: 201,
    json: { success: true, data: { hook: HOOK, secret: 'a'.repeat(64) } },
  });

  const res = await server().lifecycleHooks.create(1, {
    url: 'https://hooks.example.com/mozia',
    event: 'beforeCreate',
    collectionId: 3,
    priority: 5,
    timeoutMs: 2000,
    transformAllowed: true,
    description: 'guard orders',
  });

  assert.match(calls[0].url, /\/api\/apps\/1\/lifecycle-hooks$/);
  assert.equal(calls[0].init.method, 'POST');
  assert.deepEqual(calls[0].body, {
    url: 'https://hooks.example.com/mozia',
    event: 'beforeCreate',
    collection_id: 3,
    priority: 5,
    timeout_ms: 2000,
    transform_allowed: true,
    description: 'guard orders',
  });
  // One-time secret lives on the envelope, never inside the hook object.
  assert.equal(res.data.secret, 'a'.repeat(64));
  assert.equal(res.data.hook.secret, undefined);
});

test('create omits optional fields when not provided', async () => {
  const calls = captureFetch({
    status: 201,
    json: { success: true, data: { hook: HOOK, secret: 'b'.repeat(64) } },
  });
  await server().lifecycleHooks.create(1, { url: 'https://h.example.com', event: 'afterSave' });
  assert.deepEqual(calls[0].body, { url: 'https://h.example.com', event: 'afterSave' });
});

test('create sends collection_id:null and timeout_ms:null when explicitly null', async () => {
  const calls = captureFetch({
    status: 201,
    json: { success: true, data: { hook: HOOK, secret: 'c'.repeat(64) } },
  });
  await server().lifecycleHooks.create(1, {
    url: 'https://h.example.com',
    event: 'beforeDelete',
    collectionId: null,
    timeoutMs: null,
    description: null,
  });
  assert.deepEqual(calls[0].body, {
    url: 'https://h.example.com',
    event: 'beforeDelete',
    collection_id: null,
    timeout_ms: null,
    description: null,
  });
});

test('get GETs one hook and never carries a secret (redaction)', async () => {
  const calls = captureFetch({ json: { success: true, data: HOOK } });
  const res = await server().lifecycleHooks.get(1, 7);
  assert.match(calls[0].url, /\/api\/apps\/1\/lifecycle-hooks\/7$/);
  assert.equal(calls[0].init.method, 'GET');
  assert.equal('secret' in res.data, false);
  assert.equal('signing_secret' in res.data, false);
});

test('update PATCHes a partial body (mutable fields only) and never includes event/collection/secret', async () => {
  const calls = captureFetch({ json: { success: true, data: { ...HOOK, active: false, priority: 9 } } });
  await server().lifecycleHooks.update(1, 7, {
    url: 'https://new.example.com/hook',
    active: false,
    priority: 9,
    timeoutMs: 1500,
    transformAllowed: true,
    description: 'updated',
  });
  assert.match(calls[0].url, /\/api\/apps\/1\/lifecycle-hooks\/7$/);
  assert.equal(calls[0].init.method, 'PATCH');
  assert.deepEqual(calls[0].body, {
    url: 'https://new.example.com/hook',
    active: false,
    priority: 9,
    timeout_ms: 1500,
    transform_allowed: true,
    description: 'updated',
  });
  // The update path has no event/collection/secret field — event and scope are fixed at creation.
  assert.equal(Object.prototype.hasOwnProperty.call(calls[0].body, 'event'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(calls[0].body, 'collection_id'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(calls[0].body, 'secret'), false);
});

test('activate and deactivate POST to their dedicated routes with no body', async () => {
  const act = captureFetch({ json: { success: true, data: { ...HOOK, active: true } } });
  await server().lifecycleHooks.activate(1, 7);
  assert.match(act[0].url, /\/api\/apps\/1\/lifecycle-hooks\/7\/activate$/);
  assert.equal(act[0].init.method, 'POST');
  assert.equal(act[0].init.body, undefined);

  const deact = captureFetch({ json: { success: true, data: { ...HOOK, active: false } } });
  await server().lifecycleHooks.deactivate(1, 7);
  assert.match(deact[0].url, /\/api\/apps\/1\/lifecycle-hooks\/7\/deactivate$/);
  assert.equal(deact[0].init.method, 'POST');
  assert.equal(deact[0].init.body, undefined);
});

test('rotateSecret POSTs and reveals the new secret + incremented version once', async () => {
  const calls = captureFetch({ json: { success: true, data: { secret: 'd'.repeat(64), secret_version: 2 } } });
  const res = await server().lifecycleHooks.rotateSecret(1, 7);
  assert.match(calls[0].url, /\/api\/apps\/1\/lifecycle-hooks\/7\/rotate-secret$/);
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.body, undefined);
  assert.equal(res.data.secret, 'd'.repeat(64));
  assert.equal(res.data.secret_version, 2);
});

test('delete DELETEs and decodes the message', async () => {
  const calls = captureFetch({ json: { success: true, message: 'Lifecycle hook deleted.' } });
  const res = await server().lifecycleHooks.delete(1, 7);
  assert.match(calls[0].url, /\/api\/apps\/1\/lifecycle-hooks\/7$/);
  assert.equal(calls[0].init.method, 'DELETE');
  assert.equal(res.message, 'Lifecycle hook deleted.');
});

test('executions GETs the executions collection with pagination', async () => {
  const calls = captureFetch({ json: { success: true, data: [EXECUTION], meta: { limit: 10, skip: 20, total: 1 } } });
  const res = await server().lifecycleHooks.executions(1, 7, { limit: 10, skip: 20 });
  assert.match(calls[0].url, /\/api\/apps\/1\/lifecycle-hooks\/7\/executions\?limit=10&skip=20$/);
  assert.equal(calls[0].init.method, 'GET');
  assert.equal(res.data[0].correlation_id, EXECUTION.correlation_id);
  assert.equal(res.meta.skip, 20);
});

test('test POSTs to the test route and decodes the 202 synthetic result', async () => {
  const calls = captureFetch({
    status: 202,
    json: {
      success: true,
      data: {
        result: {
          outcome: 'allowed',
          status_code: 200,
          duration_ms: 42,
          correlation_id: '11111111-2222-3333-4444-555555555555',
          error_reason: null,
          execution_id: 90,
        },
      },
    },
  });
  const res = await server().lifecycleHooks.test(1, 7);
  assert.match(calls[0].url, /\/api\/apps\/1\/lifecycle-hooks\/7\/test$/);
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.body, undefined);
  assert.equal(res.data.result.outcome, 'allowed');
  assert.equal(res.data.result.execution_id, 90);
});

// --- Local validation (no request) -------------------------------------------------------

test('create rejects a missing url and empty event locally (no request)', async () => {
  const calls = captureFetch();
  await assert.rejects(
    () => server().lifecycleHooks.create(1, { url: '', event: 'beforeCreate' }),
    (e) => e instanceof MoziaError && e.code === 'INVALID_ARGUMENT',
  );
  await assert.rejects(
    () => server().lifecycleHooks.create(1, { url: 'https://h.example.com', event: '' }),
    (e) => e instanceof MoziaError && e.code === 'INVALID_ARGUMENT',
  );
  assert.equal(calls.length, 0);
});

test('create rejects a non-integer collectionId / non-positive timeoutMs / non-boolean transformAllowed locally', async () => {
  const calls = captureFetch();
  await assert.rejects(
    () => server().lifecycleHooks.create(1, { url: 'https://h.example.com', event: 'afterSave', collectionId: 0 }),
    (e) => e instanceof MoziaError && e.code === 'INVALID_ARGUMENT',
  );
  await assert.rejects(
    () => server().lifecycleHooks.create(1, { url: 'https://h.example.com', event: 'afterSave', timeoutMs: 0 }),
    (e) => e instanceof MoziaError && e.code === 'INVALID_ARGUMENT',
  );
  await assert.rejects(
    () => server().lifecycleHooks.create(1, { url: 'https://h.example.com', event: 'afterSave', transformAllowed: 'yes' }),
    (e) => e instanceof MoziaError && e.code === 'INVALID_ARGUMENT',
  );
  assert.equal(calls.length, 0);
});

test('update rejects an empty change set locally (no request)', async () => {
  const calls = captureFetch();
  await assert.rejects(
    () => server().lifecycleHooks.update(1, 7, {}),
    (e) => e instanceof MoziaError && e.code === 'INVALID_ARGUMENT',
  );
  assert.equal(calls.length, 0);
});

test('a non-positive hook id is refused locally and never addresses another route', () => {
  const calls = captureFetch();
  assert.throws(
    () => server().lifecycleHooks.get(1, -1),
    (e) => e instanceof MoziaError && e.code === 'INVALID_ARGUMENT',
  );
  assert.throws(
    () => server().lifecycleHooks.executions(1, 0),
    (e) => e instanceof MoziaError && e.code === 'INVALID_ARGUMENT',
  );
  assert.equal(calls.length, 0);
});

// --- Typed Core error surfaces -----------------------------------------------------------

test('capability denial surfaces 403 FORBIDDEN', async () => {
  captureFetch({ ok: false, status: 403, json: { success: false, message: 'forbidden', code: 'FORBIDDEN' } });
  await assert.rejects(
    () => server().lifecycleHooks.list(1),
    (e) => e instanceof MoziaError && e.status === 403 && e.code === 'FORBIDDEN',
  );
});

test('a cross-app hook id surfaces 404 NOT_FOUND (never leaks existence)', async () => {
  captureFetch({ ok: false, status: 404, json: { success: false, message: 'not found', code: 'NOT_FOUND' } });
  await assert.rejects(
    () => server().lifecycleHooks.get(1, 7),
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
      errors: { url: ['The lifecycle hook URL is not an allowed destination.'] },
    },
  });
  await assert.rejects(
    () => server().lifecycleHooks.create(1, { url: 'https://169.254.169.254/latest', event: 'beforeCreate' }),
    (e) =>
      e instanceof MoziaError &&
      e.status === 422 &&
      e.code === 'VALIDATION_ERROR' &&
      Array.isArray(e.errors.url),
  );
});

test('a manage call when the feature is off surfaces 503 LIFECYCLE_HOOKS_UNAVAILABLE', async () => {
  captureFetch({
    ok: false,
    status: 503,
    json: { success: false, message: 'Lifecycle hooks are not available on this server.', code: 'LIFECYCLE_HOOKS_UNAVAILABLE' },
  });
  await assert.rejects(
    () => server().lifecycleHooks.create(1, { url: 'https://h.example.com', event: 'beforeCreate' }),
    (e) => e instanceof MoziaError && e.status === 503 && e.code === 'LIFECYCLE_HOOKS_UNAVAILABLE',
  );
});

test('create maps a function target (M4) with no url', async () => {
  const calls = captureFetch({ status: 201, json: { success: true, data: { ...HOOK, target_kind: 'function', target_function_id: 7, url: null }, secret: 's' } });
  await server().lifecycleHooks.create(1, { event: 'afterCreate', targetKind: 'function', targetFunctionId: 7, collectionId: 3 });
  assert.equal(calls[0].body.target_kind, 'function');
  assert.equal(calls[0].body.target_function_id, 7);
  assert.equal(calls[0].body.url, undefined);
  assert.equal(calls[0].body.event, 'afterCreate');
});
