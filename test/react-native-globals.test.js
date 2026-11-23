// The SDK under React Native's own globals. React Native replaces URLSearchParams with a
// partial class (react-native/Libraries/Blob/URLSearchParams.js, installed by
// Libraries/Core/setUpXHR.js; Hermes has none of its own): the constructor, append() and
// toString() work, and set/get/has/getAll/delete/sort throw "not implemented". The class
// below reproduces React Native 0.77.3's behaviour; the RN package's CI runs the same calls
// against the real file. fetch is replaced; nothing here talks to a server.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Mozia } from '../dist/index.js';

class ReactNativeURLSearchParams {
  constructor(params) {
    this._searchParams = [];
    if (typeof params === 'object') {
      Object.keys(params).forEach((key) => this.append(key, params[key]));
    }
  }

  append(key, value) {
    this._searchParams.push([key, value]);
  }

  toString() {
    return this._searchParams.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&');
  }
}
for (const name of ['delete', 'get', 'getAll', 'has', 'set', 'sort']) {
  ReactNativeURLSearchParams.prototype[name] = () => {
    throw new Error(`URLSearchParams.${name} is not implemented`);
  };
}

const WhatwgURLSearchParams = globalThis.URLSearchParams;
let urls;

async function withReactNativeGlobals(fn) {
  const fetch = globalThis.fetch;
  urls = [];
  globalThis.URLSearchParams = ReactNativeURLSearchParams;
  globalThis.fetch = async (url) => {
    urls.push(String(url));
    return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ data: [], meta: {} }) };
  };
  try {
    await fn(new Mozia({ serverURL: 'https://mozia.test', appKey: 'mz_js_key', sessionToken: 'st' }));
  } finally {
    globalThis.URLSearchParams = WhatwgURLSearchParams;
    globalThis.fetch = fetch;
  }
}

const sent = () => new WhatwgURLSearchParams(urls.at(-1).split('?')[1] ?? '');

test('records.query builds its query with React Native URLSearchParams (no set())', async () => {
  const where = { title: 'مرحبا & a+b = c?#/% ✓', n: { $gte: 2 } };
  await withReactNativeGlobals((mozia) =>
    mozia.records.query(7, 3, { where, order: '-created_at', limit: 5, skip: 10, includeTotal: false }));
  const q = sent();
  assert.equal(q.get('where'), JSON.stringify(where));
  assert.equal(q.get('order'), '-created_at');
  assert.equal(q.get('limit'), '5');
  assert.equal(q.get('skip'), '10');
  assert.equal(q.get('includeTotal'), 'false');
  assert.deepEqual([...q.keys()], ['where', 'order', 'limit', 'skip', 'includeTotal']);
});

test('records.query cursor paging works with React Native URLSearchParams', async () => {
  await withReactNativeGlobals((mozia) => mozia.records.query(7, 3, { cursor: 'eyJ2IjoxfQ==&x=1', cursorDirection: 'before' }));
  const q = sent();
  assert.equal(q.get('cursor'), 'eyJ2IjoxfQ==&x=1');
  assert.equal(q.get('cursorDirection'), 'before');
  assert.equal(q.has('x'), false);
});

test('files.list builds its query with React Native URLSearchParams', async () => {
  await withReactNativeGlobals((mozia) => mozia.files.list(7, 20, 40));
  const q = sent();
  assert.equal(q.get('limit'), '20');
  assert.equal(q.get('skip'), '40');
});
