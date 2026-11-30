// Deterministic. No network: fetch is replaced, and every assertion is about the
// GET /search request this SDK builds. Live behaviour is in test/live/.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Mozia } from '../dist/index.js';

const APP = 7;
let seen;

function respond(body = { success: true, data: [], meta: { total: 0, limit: 20, skip: 0 } }) {
  globalThis.fetch = async (url) => {
    seen = { url: String(url) };
    return {
      ok: true,
      status: 200,
      headers: { get: (k) => (k.toLowerCase() === 'content-type' ? 'application/json' : null) },
      json: async () => body,
      text: async () => JSON.stringify(body),
    };
  };
}

const client = () => new Mozia({ serverURL: 'https://mozia.test', appKey: 'mz_key' });

test('records.search builds GET /search with q, limit, skip and collection_id', async () => {
  respond();
  await client().records.search(APP, { q: 'hello', limit: 5, skip: 10, collectionId: 3 });
  const u = new URL(seen.url);
  assert.ok(u.pathname.endsWith(`/api/apps/${APP}/search`));
  assert.equal(u.searchParams.get('q'), 'hello');
  assert.equal(u.searchParams.get('limit'), '5');
  assert.equal(u.searchParams.get('skip'), '10');
  assert.equal(u.searchParams.get('collection_id'), '3');
});

test('records.search sends only q when no options are given', async () => {
  respond();
  await client().records.search(APP, { q: 'x' });
  const u = new URL(seen.url);
  assert.equal(u.searchParams.get('q'), 'x');
  assert.equal(u.searchParams.has('limit'), false);
  assert.equal(u.searchParams.has('collection_id'), false);
});

test('records.search accepts the collection_id snake_case alias', async () => {
  respond();
  await client().records.search(APP, { q: 'x', collection_id: 9 });
  assert.equal(new URL(seen.url).searchParams.get('collection_id'), '9');
});
