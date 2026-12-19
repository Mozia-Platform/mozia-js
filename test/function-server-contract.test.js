import test from 'node:test';
import assert from 'node:assert/strict';
import { MoziaError } from '../dist/index.js';
import { MoziaServer } from '../dist/server.js';

/**
 * Mozia Core 1.6.0 — server-side Functions-runtime management + invocation contract.
 *
 * Asserts what goes on the wire (method, path, headers, body) against the FROZEN Core 1.6.0 OSS
 * Functions Runtime contract (§4 routes, §5 authz), plus response decoding, pagination, the
 * write-only-secret shape, name-or-id addressing and the server-key authentication boundary. fetch
 * is mocked; nothing talks to a server.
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

const FUNCTION = {
  id: 4,
  app_id: 1,
  name: 'resize-image',
  runtime: 'javascript',
  description: 'resize uploads',
  active_revision_id: 11,
  active_revision_digest: 'f'.repeat(64),
  env: { BUCKET: 'uploads' },
  timeout_ms: 5000,
  memory_mb: 128,
  max_concurrency: 5,
  invoke_auth: ['server'],
  allow_net: false,
  allow_env: ['BUCKET'],
  active: true,
  created_at: '2026-12-18T00:00:00.000000Z',
  updated_at: '2026-12-18T00:00:00.000000Z',
};

const REVISION = {
  id: 11,
  function_id: 4,
  app_id: 1,
  revision: 3,
  digest: 'f'.repeat(64),
  entrypoint: 'main.js',
  size_bytes: 2048,
  created_at: '2026-12-18T00:01:00.000000Z',
};

const INVOCATION = {
  id: 77,
  function_id: 4,
  revision_id: 11,
  app_id: 1,
  correlation_id: '11111111-2222-3333-4444-555555555555',
  mode: 'sync',
  trigger: 'api',
  depth: 0,
  status: 'succeeded',
  attempts: 1,
  started_at: '2026-12-18T00:02:00.000000Z',
  finished_at: '2026-12-18T00:02:01.000000Z',
  duration_ms: 120,
  exit_code: 0,
  result: { ok: true },
  error_code: null,
  error_message: null,
  logs: 'done',
  truncated: false,
  created_at: '2026-12-18T00:02:00.000000Z',
  updated_at: '2026-12-18T00:02:01.000000Z',
};

// --- Every operation → exact route + method ----------------------------------------------

test('list GETs /functions with the server key, decodes paginated meta', async () => {
  const calls = captureFetch({ json: { success: true, data: [FUNCTION], meta: { limit: 25, skip: 0, total: 1 } } });
  const res = await server().functions.list(1, { limit: 25, skip: 0 });

  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /\/api\/apps\/1\/functions\?limit=25&skip=0$/);
  assert.equal(calls[0].init.method, 'GET');
  assert.equal(calls[0].init.headers['X-Mozia-Api-Key'], 'mz_rest_server_key');
  assert.equal(calls[0].init.headers['X-Mozia-App-Key'], undefined); // never a public-key header
  assert.equal(res.meta.total, 1);
  assert.equal(res.data[0].name, 'resize-image');
});

test('list without options sends no query string', async () => {
  const calls = captureFetch({ json: { success: true, data: [], meta: { limit: 25, skip: 0, total: 0 } } });
  await server().functions.list(1);
  assert.match(calls[0].url, /\/api\/apps\/1\/functions$/);
});

test('create POSTs name/config, maps camelCase→snake_case, decodes the function (no source/secret)', async () => {
  const calls = captureFetch({ status: 201, json: { success: true, data: FUNCTION } });
  const res = await server().functions.create(1, {
    name: 'resize-image',
    description: 'resize uploads',
    timeoutMs: 8000,
    memoryMb: 256,
    maxConcurrency: 10,
    invokeAuth: ['server', 'app_user'],
    allowNet: true,
    allowEnv: ['BUCKET', 'REGION'],
    env: { BUCKET: 'uploads' },
  });

  assert.match(calls[0].url, /\/api\/apps\/1\/functions$/);
  assert.equal(calls[0].init.method, 'POST');
  assert.deepEqual(calls[0].body, {
    name: 'resize-image',
    description: 'resize uploads',
    timeout_ms: 8000,
    memory_mb: 256,
    max_concurrency: 10,
    invoke_auth: ['server', 'app_user'],
    allow_net: true,
    allow_env: ['BUCKET', 'REGION'],
    env: { BUCKET: 'uploads' },
  });
  assert.equal('source' in res.data, false);
  assert.equal(res.data.name, 'resize-image');
});

test('create omits optional fields when not provided', async () => {
  const calls = captureFetch({ status: 201, json: { success: true, data: FUNCTION } });
  await server().functions.create(1, { name: 'notify' });
  assert.deepEqual(calls[0].body, { name: 'notify' });
});

test('create sends description:null when explicitly null', async () => {
  const calls = captureFetch({ status: 201, json: { success: true, data: FUNCTION } });
  await server().functions.create(1, { name: 'notify', description: null });
  assert.deepEqual(calls[0].body, { name: 'notify', description: null });
});

test('get addresses a function by NAME and never carries a secret or source', async () => {
  const calls = captureFetch({ json: { success: true, data: FUNCTION } });
  const res = await server().functions.get(1, 'resize-image');
  assert.match(calls[0].url, /\/api\/apps\/1\/functions\/resize-image$/);
  assert.equal(calls[0].init.method, 'GET');
  assert.equal('secret' in res.data, false);
  assert.equal('source' in res.data, false);
});

test('get addresses a function by numeric id too', async () => {
  const calls = captureFetch({ json: { success: true, data: FUNCTION } });
  await server().functions.get(1, 4);
  assert.match(calls[0].url, /\/api\/apps\/1\/functions\/4$/);
});

test('update PATCHes a partial config body and never includes name/runtime', async () => {
  const calls = captureFetch({ json: { success: true, data: { ...FUNCTION, timeout_ms: 9000 } } });
  await server().functions.update(1, 'resize-image', {
    timeoutMs: 9000,
    maxConcurrency: 2,
    invokeAuth: ['server'],
    allowNet: false,
    env: { BUCKET: 'tmp' },
    description: 'updated',
  });
  assert.match(calls[0].url, /\/api\/apps\/1\/functions\/resize-image$/);
  assert.equal(calls[0].init.method, 'PATCH');
  assert.deepEqual(calls[0].body, {
    timeout_ms: 9000,
    max_concurrency: 2,
    invoke_auth: ['server'],
    allow_net: false,
    env: { BUCKET: 'tmp' },
    description: 'updated',
  });
  assert.equal(Object.prototype.hasOwnProperty.call(calls[0].body, 'name'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(calls[0].body, 'runtime'), false);
});

test('delete DELETEs and decodes the message', async () => {
  const calls = captureFetch({ json: { success: true, message: 'Function deleted.' } });
  const res = await server().functions.delete(1, 'resize-image');
  assert.match(calls[0].url, /\/api\/apps\/1\/functions\/resize-image$/);
  assert.equal(calls[0].init.method, 'DELETE');
  assert.equal(res.message, 'Function deleted.');
});

test('deployRevision POSTs source/entrypoint and returns the revision digest', async () => {
  const calls = captureFetch({ status: 201, json: { success: true, data: REVISION } });
  const res = await server().functions.deployRevision(1, 'resize-image', {
    source: 'export default () => 1;',
    entrypoint: 'main.js',
  });
  assert.match(calls[0].url, /\/api\/apps\/1\/functions\/resize-image\/revisions$/);
  assert.equal(calls[0].init.method, 'POST');
  assert.deepEqual(calls[0].body, { source: 'export default () => 1;', entrypoint: 'main.js' });
  assert.equal(res.data.digest, 'f'.repeat(64));
  assert.equal(res.data.revision, 3);
});

test('deployRevision omits entrypoint when not provided', async () => {
  const calls = captureFetch({ status: 201, json: { success: true, data: REVISION } });
  await server().functions.deployRevision(1, 4, { source: 'x' });
  assert.deepEqual(calls[0].body, { source: 'x' });
});

test('revisions GETs the revisions collection with pagination', async () => {
  const calls = captureFetch({ json: { success: true, data: [REVISION], meta: { limit: 10, skip: 0, total: 1 } } });
  const res = await server().functions.revisions(1, 'resize-image', { limit: 10 });
  assert.match(calls[0].url, /\/api\/apps\/1\/functions\/resize-image\/revisions\?limit=10$/);
  assert.equal(calls[0].init.method, 'GET');
  assert.equal(res.data[0].revision, 3);
});

test('activate POSTs revision_id when a revision is given', async () => {
  const calls = captureFetch({ json: { success: true, data: FUNCTION } });
  await server().functions.activate(1, 'resize-image', 11);
  assert.match(calls[0].url, /\/api\/apps\/1\/functions\/resize-image\/activate$/);
  assert.equal(calls[0].init.method, 'POST');
  assert.deepEqual(calls[0].body, { revision_id: 11 });
});

test('activate POSTs with no body when no revision is given', async () => {
  const calls = captureFetch({ json: { success: true, data: FUNCTION } });
  await server().functions.activate(1, 'resize-image');
  assert.match(calls[0].url, /\/api\/apps\/1\/functions\/resize-image\/activate$/);
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.body, undefined);
});

test('deactivate POSTs to its route with no body', async () => {
  const calls = captureFetch({ json: { success: true, data: { ...FUNCTION, active: false } } });
  await server().functions.deactivate(1, 'resize-image');
  assert.match(calls[0].url, /\/api\/apps\/1\/functions\/resize-image\/deactivate$/);
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.body, undefined);
});

test('setSecret PUTs the value and returns only { name, secret_version } (write-only)', async () => {
  const calls = captureFetch({ json: { success: true, data: { name: 'API_TOKEN', secret_version: 2 } } });
  const res = await server().functions.setSecret(1, 'resize-image', 'API_TOKEN', 's3cr3t');
  assert.match(calls[0].url, /\/api\/apps\/1\/functions\/resize-image\/secrets\/API_TOKEN$/);
  assert.equal(calls[0].init.method, 'PUT');
  assert.deepEqual(calls[0].body, { value: 's3cr3t' });
  assert.equal(res.data.name, 'API_TOKEN');
  assert.equal(res.data.secret_version, 2);
  assert.equal('value' in res.data, false); // the value is never echoed back
});

test('deleteSecret DELETEs the secret route', async () => {
  const calls = captureFetch({ json: { success: true, message: 'Secret deleted.' } });
  await server().functions.deleteSecret(1, 'resize-image', 'API_TOKEN');
  assert.match(calls[0].url, /\/api\/apps\/1\/functions\/resize-image\/secrets\/API_TOKEN$/);
  assert.equal(calls[0].init.method, 'DELETE');
});

test('invoke POSTs input + mode and decodes a sync invocation', async () => {
  const calls = captureFetch({ json: { success: true, data: INVOCATION } });
  const res = await server().functions.invoke(1, 'resize-image', { width: 100 }, { mode: 'sync' });
  assert.match(calls[0].url, /\/api\/apps\/1\/functions\/resize-image\/invoke$/);
  assert.equal(calls[0].init.method, 'POST');
  assert.deepEqual(calls[0].body, { input: { width: 100 }, mode: 'sync' });
  assert.equal(res.data.status, 'succeeded');
  assert.deepEqual(res.data.result, { ok: true });
});

test('invoke async decodes the 202 queued invocation', async () => {
  const calls = captureFetch({ status: 202, json: { success: true, data: { ...INVOCATION, status: 'queued', mode: 'async' } } });
  const res = await server().functions.invoke(1, 'resize-image', undefined, { mode: 'async' });
  assert.deepEqual(calls[0].body, { mode: 'async' });
  assert.equal(res.data.status, 'queued');
});

test('invoke with no input and no options sends an empty body object', async () => {
  const calls = captureFetch({ json: { success: true, data: INVOCATION } });
  await server().functions.invoke(1, 'resize-image');
  assert.deepEqual(calls[0].body, {});
});

test('invocations GETs the invocations collection with pagination', async () => {
  const calls = captureFetch({ json: { success: true, data: [INVOCATION], meta: { limit: 10, skip: 20, total: 1 } } });
  const res = await server().functions.invocations(1, 'resize-image', { limit: 10, skip: 20 });
  assert.match(calls[0].url, /\/api\/apps\/1\/functions\/resize-image\/invocations\?limit=10&skip=20$/);
  assert.equal(calls[0].init.method, 'GET');
  assert.equal(res.data[0].correlation_id, INVOCATION.correlation_id);
  assert.equal(res.meta.skip, 20);
});

test('invocation GETs one invocation (status + logs + result)', async () => {
  const calls = captureFetch({ json: { success: true, data: INVOCATION } });
  const res = await server().functions.invocation(1, 'resize-image', 77);
  assert.match(calls[0].url, /\/api\/apps\/1\/functions\/resize-image\/invocations\/77$/);
  assert.equal(calls[0].init.method, 'GET');
  assert.equal(res.data.logs, 'done');
});

// --- Local validation (no request) -------------------------------------------------------

test('create rejects a missing name locally (no request)', async () => {
  const calls = captureFetch();
  await assert.rejects(
    () => server().functions.create(1, { name: '' }),
    (e) => e instanceof MoziaError && e.code === 'INVALID_ARGUMENT',
  );
  assert.equal(calls.length, 0);
});

test('create rejects bad config: non-positive timeout, bad invokeAuth, non-boolean allowNet, non-object env', async () => {
  const calls = captureFetch();
  await assert.rejects(
    () => server().functions.create(1, { name: 'f', timeoutMs: 0 }),
    (e) => e instanceof MoziaError && e.code === 'INVALID_ARGUMENT',
  );
  await assert.rejects(
    () => server().functions.create(1, { name: 'f', invokeAuth: ['root'] }),
    (e) => e instanceof MoziaError && e.code === 'INVALID_ARGUMENT',
  );
  await assert.rejects(
    () => server().functions.create(1, { name: 'f', invokeAuth: [] }),
    (e) => e instanceof MoziaError && e.code === 'INVALID_ARGUMENT',
  );
  await assert.rejects(
    () => server().functions.create(1, { name: 'f', allowNet: 'yes' }),
    (e) => e instanceof MoziaError && e.code === 'INVALID_ARGUMENT',
  );
  await assert.rejects(
    () => server().functions.create(1, { name: 'f', env: [1, 2] }),
    (e) => e instanceof MoziaError && e.code === 'INVALID_ARGUMENT',
  );
  assert.equal(calls.length, 0);
});

test('update rejects an empty change set locally (no request)', async () => {
  const calls = captureFetch();
  await assert.rejects(
    () => server().functions.update(1, 'f', {}),
    (e) => e instanceof MoziaError && e.code === 'INVALID_ARGUMENT',
  );
  assert.equal(calls.length, 0);
});

test('deployRevision rejects a missing source locally; invoke rejects a bad mode', async () => {
  const calls = captureFetch();
  await assert.rejects(
    () => server().functions.deployRevision(1, 'f', { source: '' }),
    (e) => e instanceof MoziaError && e.code === 'INVALID_ARGUMENT',
  );
  await assert.rejects(
    () => server().functions.invoke(1, 'f', {}, { mode: 'fire-and-forget' }),
    (e) => e instanceof MoziaError && e.code === 'INVALID_ARGUMENT',
  );
  assert.equal(calls.length, 0);
});

test('setSecret rejects an empty value and a path-separator secret name locally', async () => {
  const calls = captureFetch();
  await assert.rejects(
    () => server().functions.setSecret(1, 'f', 'TOKEN', ''),
    (e) => e instanceof MoziaError && e.code === 'INVALID_ARGUMENT',
  );
  await assert.rejects(
    () => server().functions.setSecret(1, 'f', 'bad/name', 'v'),
    (e) => e instanceof MoziaError && e.code === 'INVALID_ARGUMENT',
  );
  assert.equal(calls.length, 0);
});

test('a path-traversal function segment and a non-positive invocation id are refused locally', () => {
  const calls = captureFetch();
  assert.throws(
    () => server().functions.get(1, '../2/functions'),
    (e) => e instanceof MoziaError && e.code === 'INVALID_ARGUMENT',
  );
  assert.throws(
    () => server().functions.invocation(1, 'f', 0),
    (e) => e instanceof MoziaError && e.code === 'INVALID_ARGUMENT',
  );
  assert.equal(calls.length, 0);
});

// --- Typed Core error surfaces -----------------------------------------------------------

test('capability denial surfaces 403 FORBIDDEN', async () => {
  captureFetch({ ok: false, status: 403, json: { success: false, message: 'forbidden', code: 'FORBIDDEN' } });
  await assert.rejects(
    () => server().functions.list(1),
    (e) => e instanceof MoziaError && e.status === 403 && e.code === 'FORBIDDEN',
  );
});

test('a cross-app function surfaces 404 NOT_FOUND (never leaks existence)', async () => {
  captureFetch({ ok: false, status: 404, json: { success: false, message: 'not found', code: 'NOT_FOUND' } });
  await assert.rejects(
    () => server().functions.get(1, 'resize-image'),
    (e) => e instanceof MoziaError && e.status === 404 && e.code === 'NOT_FOUND',
  );
});

test('a duplicate name surfaces 409 CONFLICT', async () => {
  captureFetch({ ok: false, status: 409, json: { success: false, message: 'exists', code: 'CONFLICT' } });
  await assert.rejects(
    () => server().functions.create(1, { name: 'resize-image' }),
    (e) => e instanceof MoziaError && e.status === 409 && e.code === 'CONFLICT',
  );
});

test('activation without hardened isolation surfaces the fail-closed FUNCTIONS_ISOLATION_UNAVAILABLE', async () => {
  captureFetch({
    ok: false,
    status: 409,
    json: { success: false, message: 'No hostile-code-safe isolation provider is available.', code: 'FUNCTIONS_ISOLATION_UNAVAILABLE' },
  });
  await assert.rejects(
    () => server().functions.activate(1, 'resize-image', 11),
    (e) => e instanceof MoziaError && e.code === 'FUNCTIONS_ISOLATION_UNAVAILABLE',
  );
});

test('a manage call when the feature is off surfaces 503 FUNCTIONS_UNAVAILABLE', async () => {
  captureFetch({
    ok: false,
    status: 503,
    json: { success: false, message: 'Functions are not available on this server.', code: 'FUNCTIONS_UNAVAILABLE' },
  });
  await assert.rejects(
    () => server().functions.create(1, { name: 'resize-image' }),
    (e) => e instanceof MoziaError && e.status === 503 && e.code === 'FUNCTIONS_UNAVAILABLE',
  );
});

test('create maps appUserAccess → app_user_access (M3)', async () => {
  const calls = captureFetch({ status: 201, json: { success: true, data: FUNCTION } });
  await server().functions.create(1, { name: 'notify', invokeAuth: ['app_user'], appUserAccess: { appUserIds: [5, 9] } });
  assert.deepEqual(calls[0].body, { name: 'notify', invoke_auth: ['app_user'], app_user_access: { app_user_ids: [5, 9] } });
});

test('create maps appUserAccess: null → null (clears the allow-list)', async () => {
  const calls = captureFetch({ status: 201, json: { success: true, data: FUNCTION } });
  await server().functions.create(1, { name: 'notify', invokeAuth: ['app_user'], appUserAccess: null });
  assert.deepEqual(calls[0].body, { name: 'notify', invoke_auth: ['app_user'], app_user_access: null });
});

test('create maps executionIdentity + serviceGrants (service identity)', async () => {
  const calls = captureFetch({ status: 201, json: { success: true, data: FUNCTION } });
  await server().functions.create(1, { name: 'svc', executionIdentity: 'service', serviceGrants: ['records.write'] });
  assert.deepEqual(calls[0].body, { name: 'svc', execution_identity: 'service', service_grants: ['records.write'] });
});
