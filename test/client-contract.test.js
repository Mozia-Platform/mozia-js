// Deterministic tests for the client-side guarantees fixed in MOZIA-SDK-REMEDIATION-01:
// server-key features fail locally (D1), error normalisation never crashes (D3), network
// failures and timeouts are typed, path segments are encoded, file downloads ask for a JSON
// error body, and uploads can carry a file ACL. fetch is replaced; nothing talks to a server.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Mozia, MoziaError } from '../dist/index.js';

const APP = 7;
let seen;
let fetchCalls;

function respond({ status = 200, body = {}, headers = {}, json, onFetch } = {}) {
  fetchCalls = 0;
  globalThis.fetch = async (url, init) => {
    fetchCalls += 1;
    seen = { url: String(url), init, headers: init?.headers ?? {} };
    if (onFetch) return onFetch(url, init);
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: { get: (k) => headers[k] ?? headers[k.toLowerCase()] ?? null },
      json: json ?? (async () => body),
      blob: async () => new Blob(['x']),
    };
  };
}

const client = (over = {}) => new Mozia({ serverURL: 'https://mozia.test', appKey: 'mz_js_key', ...over });

// --- D1: push, installations and Cloud Functions are server-key features ----------------

const unsupported = (feature) => (e) =>
  e instanceof MoziaError
  && e.code === 'CLIENT_UNSUPPORTED'
  && e.status === 0
  && e.message === `${feature} requires a server key and is not available to client SDKs in Mozia Core 1.0.`;

test('push.send fails locally with CLIENT_UNSUPPORTED and sends no request', async () => {
  respond();
  await assert.rejects(
    () => client().withSession('tok').push.send(APP, { title: 't', body: 'b' }),
    unsupported('Push notifications'),
  );
  assert.equal(fetchCalls, 0);
});

test('push.register fails locally with CLIENT_UNSUPPORTED and sends no request', async () => {
  respond();
  await assert.rejects(
    () => client().push.register(APP, { device_token: 'd', device_type: 'web' }),
    unsupported('Push installations'),
  );
  assert.equal(fetchCalls, 0);
});

test('functions.invoke fails locally with CLIENT_UNSUPPORTED and sends no request', async () => {
  respond();
  await assert.rejects(
    () => client().withSession('tok').functions.invoke(APP, 'hello', { a: 1 }),
    unsupported('Cloud Functions'),
  );
  assert.equal(fetchCalls, 0);
});

test('the shipped bundle never names the server-key header', () => {
  const bundle = readFileSync(new URL('../dist/index.js', import.meta.url), 'utf8');
  assert.doesNotMatch(bundle, /X-Mozia-Api-Key/i);
});

// --- D3: error normalisation never crashes ----------------------------------------------

test('a JSON null body is an error with a fallback message, not a TypeError', async () => {
  respond({ status: 500, json: async () => null });
  await assert.rejects(
    () => client().records.query(APP, 3),
    (e) => e instanceof MoziaError && e.status === 500 && e.code === 'SERVER_ERROR'
      && e.message === 'Request failed: 500',
  );
});

test('a null message and a non-string code fall back instead of leaking through', async () => {
  respond({ status: 422, body: { success: false, message: null, code: 42, errors: 'nope' } });
  await assert.rejects(
    () => client().records.query(APP, 3),
    (e) => e instanceof MoziaError && e.message === 'Request failed: 422'
      && e.code === 'VALIDATION_ERROR' && e.errors === undefined,
  );
});

test('a JSON array or string body is tolerated', async () => {
  respond({ status: 502, body: ['bad gateway'] });
  await assert.rejects(() => client().records.query(APP, 3), (e) => e.status === 502 && e.message === 'Request failed: 502');
  respond({ status: 404, body: 'Not Found' });
  await assert.rejects(() => client().records.query(APP, 3), (e) => e.code === 'NOT_FOUND');
});

test('Retry-After in HTTP-date form becomes seconds; an empty header is ignored', async () => {
  const at = new Date(Date.now() + 30_000).toUTCString();
  respond({ status: 429, headers: { 'Retry-After': at }, body: { message: 'Rate limit exceeded', code: 'RATE_LIMIT' } });
  await assert.rejects(
    () => client().records.query(APP, 3),
    (e) => e.retryAfter >= 28 && e.retryAfter <= 30,
  );
  respond({ status: 429, headers: { 'Retry-After': '' }, body: { code: 'RATE_LIMIT' } });
  await assert.rejects(() => client().records.query(APP, 3), (e) => e.retryAfter === undefined);
});

test('a successful response whose body is not JSON is a typed error, not a SyntaxError', async () => {
  respond({ status: 200, json: async () => { throw new SyntaxError('Unexpected token <'); } });
  await assert.rejects(
    () => client().records.query(APP, 3),
    (e) => e instanceof MoziaError && e.status === 200 && e.code === 'INVALID_RESPONSE',
  );
});

// --- network failures and timeouts -----------------------------------------------------

test('a network failure is a MoziaError NETWORK_ERROR with status 0 and the cause kept', async () => {
  const cause = new TypeError('fetch failed');
  respond({ onFetch: async () => { throw cause; } });
  await assert.rejects(
    () => client().records.query(APP, 3),
    (e) => e instanceof MoziaError && e.status === 0 && e.code === 'NETWORK_ERROR' && e.cause === cause,
  );
});

test('timeoutMs aborts a request that does not answer and reports TIMEOUT', async () => {
  respond({
    onFetch: (_url, init) => new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
    }),
  });
  const started = Date.now();
  await assert.rejects(
    () => client({ timeoutMs: 50 }).records.query(APP, 3),
    (e) => e instanceof MoziaError && e.status === 0 && e.code === 'TIMEOUT',
  );
  assert.ok(Date.now() - started < 2000);
});

test('without timeoutMs no abort signal is attached (fetch keeps its own behaviour)', async () => {
  respond({ body: { success: true, data: [] } });
  await client().records.query(APP, 3);
  assert.equal(seen.init.signal, undefined);
});

test('the SDK never retries on its own: one failed call is one request', async () => {
  respond({ status: 503, body: { message: 'down', code: 'SERVICE_UNAVAILABLE' } });
  await assert.rejects(() => client().records.query(APP, 3));
  assert.equal(fetchCalls, 1);
});

// --- path segments are encoded ----------------------------------------------------------

test('ids from untyped callers cannot escape their path segment', async () => {
  respond({ body: { success: true, data: {} } });
  await client().records.get('1/../../apps/9', '3?x=1', '11#frag');
  const url = new URL(seen.url);
  assert.equal(url.pathname, '/api/apps/1%2F..%2F..%2Fapps%2F9/collections/3%3Fx%3D1/records/11%23frag');
  assert.equal(url.search, '');
});

test('query values with Arabic, emoji and reserved characters are sent intact', async () => {
  const title = 'مرحبا بالعالم 👋 a&b=c+d #1 50% ?/';
  respond({ body: { success: true, data: [] } });
  await client().records.query(APP, 3, { where: { title }, order: '-created_at' });
  const where = JSON.parse(new URL(seen.url).searchParams.get('where'));
  assert.equal(where.title, title);
  assert.equal(new URL(seen.url).searchParams.get('order'), '-created_at');
});

// --- files ------------------------------------------------------------------------------

test('files.download prefers a JSON error body, so the server message survives', async () => {
  respond({ status: 404, body: { success: false, message: 'Resource not found.', code: 'NOT_FOUND' } });
  await assert.rejects(
    () => client().withSession('tok').files.download(APP, 5),
    (e) => e.status === 404 && e.message === 'Resource not found.',
  );
  assert.match(seen.headers.Accept, /^application\/json\b/);
  assert.match(seen.headers.Accept, /application\/octet-stream/);
});

test('files.upload sends an optional file ACL as a JSON multipart field', async () => {
  respond({ status: 201, body: { success: true, data: { id: 9 } } });
  const acl = { read: { public: false, app_users: [3] }, write: { app_users: [3] } };
  await client().withSession('tok').files.upload(APP, new Blob(['x']), 'a.txt', { acl });
  assert.deepEqual(JSON.parse(seen.init.body.get('acl')), acl);
  assert.ok(seen.init.body.get('file'));
});

test('files.upload without an ACL sends no acl field', async () => {
  respond({ status: 201, body: { success: true, data: { id: 9 } } });
  await client().withSession('tok').files.upload(APP, new Blob(['x']), 'a.txt');
  assert.equal(seen.init.body.has('acl'), false);
});
