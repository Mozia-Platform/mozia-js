// Deterministic. No network: fetch is replaced, and every assertion is about the
// request this SDK builds or the error it raises from a given response.
//
// Live behaviour against a running server is NOT tested here -- see test/live/.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Mozia, MoziaError } from '../dist/index.js';

const APP = 7;
let seen;

function respond({ status = 200, body = {}, ok } = {}) {
  globalThis.fetch = async (url, init) => {
    seen = { url: String(url), init, headers: init?.headers ?? {} };
    return {
      ok: ok ?? (status >= 200 && status < 300),
      status,
      headers: { get: (k) => (k.toLowerCase() === 'content-type' ? 'application/json' : null) },
      json: async () => body,
      text: async () => JSON.stringify(body),
      blob: async () => new Blob([JSON.stringify(body)]),
    };
  };
}

const client = (over = {}) => new Mozia({ serverURL: 'https://mozia.test', appKey: 'mz_key', ...over });

test('the app key travels on every request', async () => {
  respond({ body: { success: true, data: [] } });
  await client().records.query(APP, 1).catch(() => {});
  assert.equal(seen.headers['X-Mozia-App-Key'], 'mz_key');
});

test('no session token header is sent when there is no session', async () => {
  respond({ body: { success: true, data: [] } });
  await client().records.query(APP, 1).catch(() => {});
  assert.equal('X-Mozia-Session-Token' in seen.headers, false);
});

test('withSession attaches the session token and does not mutate the original client', async () => {
  const base = client();
  const withSession = base.withSession('tok_abc');
  respond({ body: { success: true, data: [] } });
  await withSession.records.query(APP, 1).catch(() => {});
  assert.equal(seen.headers['X-Mozia-Session-Token'], 'tok_abc');

  respond({ body: { success: true, data: [] } });
  await base.records.query(APP, 1).catch(() => {});
  assert.equal('X-Mozia-Session-Token' in seen.headers, false, 'the original client must stay anonymous');
});

test('a 401 is raised as MoziaError carrying the status', async () => {
  respond({ status: 401, body: { message: 'Unauthenticated.' } });
  await assert.rejects(
    () => client().records.query(APP, 1),
    (e) => e instanceof MoziaError && e.status === 401,
  );
});

test('a 403 is raised as MoziaError carrying the status', async () => {
  respond({ status: 403, body: { message: 'Forbidden.' } });
  await assert.rejects(() => client().records.query(APP, 1), (e) => e.status === 403);
});

test('a 404 is raised as MoziaError carrying the status', async () => {
  respond({ status: 404, body: { message: 'Resource not found.' } });
  await assert.rejects(() => client().records.get(APP, 1, 999), (e) => e.status === 404);
});

test('a 422 surfaces the per-field errors the server returned', async () => {
  respond({ status: 422, body: { message: 'Validation failed.', errors: { email: ['taken'] } } });
  await assert.rejects(
    () => client().auth.signup(APP, { name: 'A', email: 'a@b.c', password: 'x', passwordConfirmation: 'x' }),
    (e) => e.status === 422 && e.errors?.email?.[0] === 'taken',
  );
});

test('a 503 is raised as MoziaError carrying the status', async () => {
  respond({ status: 503, body: { message: 'Realtime unavailable.', code: 'REALTIME_UNAVAILABLE' } });
  await assert.rejects(() => client().records.query(APP, 1), (e) => e.status === 503);
});

test('records.create sends the data as the JSON body', async () => {
  respond({ status: 201, body: { success: true, data: { id: 1 } } });
  await client().records.create(APP, 3, { title: 'x', count: 2 });
  assert.equal(seen.init.method, 'POST');
  assert.deepEqual(JSON.parse(seen.init.body).data ?? JSON.parse(seen.init.body), { title: 'x', count: 2 });
});

test('records.delete issues DELETE on the record path', async () => {
  respond({ status: 204, body: {} });
  await client().records.delete(APP, 3, 11);
  assert.equal(seen.init.method, 'DELETE');
  assert.match(seen.url, /\/3\/records\/11$/);
});

test('a typed JSON where clause is transmitted without being stringified into a label', async () => {
  respond({ body: { success: true, data: [] } });
  await client().records.query(APP, 3, { where: { flag: true, count: 9, title: 'true' } });
  const sent = decodeURIComponent(seen.url);
  assert.match(sent, /"flag":true/, 'boolean must stay a JSON boolean');
  assert.match(sent, /"count":9/, 'number must stay a JSON number');
  assert.match(sent, /"title":"true"/, 'the string "true" must stay a string');
});

test('an explicit JSON null operand is preserved rather than dropped', async () => {
  respond({ body: { success: true, data: [] } });
  await client().records.query(APP, 3, { where: { v: null } });
  assert.match(decodeURIComponent(seen.url), /"v":null/);
});

test('files.getUrl builds a path without performing a request', async () => {
  let called = false;
  globalThis.fetch = async () => { called = true; throw new Error('must not be called'); };
  const url = client().files.getUrl(APP, 42);
  assert.equal(called, false);
  assert.match(url, /42/);
});
