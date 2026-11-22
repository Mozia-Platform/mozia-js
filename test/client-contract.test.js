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

