// Deterministic contract tests for the record shapes of Mozia Core 1.1.2, as fixed by the
// shared SDK response contract (launch/sdk/SDK_RESPONSE_CONTRACT.md, SDK-0). fetch is
// replaced; nothing here talks to a server. Fixture numbers (T1..T16) are the contract's.
//
// Core sources (RC2 c4609c8):
//   receipt       Modules/Records/app/Transformers/RecordWriteReceiptResource.php
//   when          Modules/Records/app/Http/Controllers/RecordController.php writeResponseResource()
//   list data     RecordResource::asStored(), Record::withoutFields()
//   includes      app/Support/Schema/RecordRelationResolver.php
//   409           app/Exceptions/RelationDeleteRestrictedException.php, bootstrap/app.php
import test from 'node:test';
import assert from 'node:assert/strict';
import { Mozia, MoziaError, isReadable } from '../dist/index.js';

const APP = 7;
const T = '2026-11-29T10:00:00.000000Z';

function respond({ status = 200, body = {}, headers = {} } = {}) {
  globalThis.fetch = async () => ({
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (k) => headers[k] ?? headers[k.toLowerCase()] ?? null },
    json: async () => body,
  });
}

const client = () => new Mozia({ serverURL: 'https://mozia.test', appKey: 'mz_js_key' }).withSession('tok');
const receipt = () => ({ id: 42, app_id: APP, collection_id: 3, readable: false, created_at: T, updated_at: T });
const record = (data, extra = {}) => ({ id: 42, app_id: APP, collection_id: 3, data, created_at: T, updated_at: T, ...extra });

const writes = [
  ['create', 201, (c) => c.records.create(APP, 3, { body: 'hi' })],
  ['update', 200, (c) => c.records.update(APP, 3, 42, { body: 'hi' })],
  ['patch', 200, (c) => c.records.patch(APP, 3, 42, { body: 'hi' })],
];

// --- T1, T2: the A.3 write receipt ------------------------------------------------------

for (const [name, status, call] of writes) {
  test(`${name}: a receipt is returned exactly as sent and is not readable`, async () => {
    respond({ status, body: { success: true, data: receipt() } });
    const res = await call(client());
    assert.deepEqual(res.data, receipt(), 'nothing is invented for a receipt, not even an empty data');
    assert.equal('data' in res.data, false);
    assert.equal(isReadable(res.data), false);
    assert.equal(res.data.id, 42);
  });
}

// --- T3, T4: only the boolean false marks a receipt -------------------------------------

for (const [name, status, call] of writes) {
  test(`${name}: a readable body has no readable key and keeps its data`, async () => {
    respond({ status, body: { success: true, data: record({ body: 'hi' }) } });
    const res = await call(client());
    assert.equal(isReadable(res.data), true);
    assert.deepEqual(res.data.data, { body: 'hi' });
  });
}

test('readable: true or a non-boolean is not a receipt', () => {
  assert.equal(isReadable(record({}, { readable: true })), true);
  assert.equal(isReadable(record({}, { readable: 'false' })), true);
  assert.equal(isReadable(record({}, { readable: 0 })), true);
  assert.equal(isReadable(receipt()), false);
});

// --- T5..T9: list-shaped data -----------------------------------------------------------

test('get: data [] (every field hidden) becomes an empty object', async () => {
  respond({ body: { success: true, data: record([]) } });
  const res = await client().records.get(APP, 3, 42);
  assert.deepEqual(res.data.data, {});
  assert.equal(Array.isArray(res.data.data), false);
});

test('get: a non-empty list is keyed by index, no value lost', async () => {
  respond({ body: { success: true, data: record(['a', 'b']) } });
  const res = await client().records.get(APP, 3, 42);
  assert.deepEqual(res.data.data, { 0: 'a', 1: 'b' });
  assert.deepEqual(Object.keys(res.data.data), ['0', '1']);
});

test('numeric-string keys of an object are kept as sent', async () => {
  respond({ body: { success: true, data: record({ 10: 'a', 1: 'b' }) } });
  const res = await client().records.get(APP, 3, 42);
  assert.deepEqual(res.data.data, { 10: 'a', 1: 'b' });
});

test('values nested inside data are not converted', async () => {
  respond({ body: { success: true, data: record({ tags: [], m: ['x'], o: { k: [] } }) } });
  const res = await client().records.get(APP, 3, 42);
  assert.deepEqual(res.data.data.tags, []);
  assert.deepEqual(res.data.data.m, ['x']);
  assert.deepEqual(res.data.data.o, { k: [] });
});

test('query: one list-shaped row does not fail the page, and the page stays a list', async () => {
  const meta = { limit: 3, skip: 0, total: 3 };
  respond({
    body: {
      success: true,
      data: [
        { ...record({ title: 'a' }), id: 1 },
        { ...record([]), id: 2 },
        { ...record(['x', 'y']), id: 3 },
      ],
      meta,
    },
  });
  const res = await client().records.query(APP, 3);
  assert.ok(Array.isArray(res.data));
  assert.deepEqual(res.data.map((r) => r.id), [1, 2, 3]);
  assert.deepEqual(res.data.map((r) => r.data), [{ title: 'a' }, {}, { 0: 'x', 1: 'y' }]);
  assert.deepEqual(res.meta, meta);
});

test('an empty page is still an empty list', async () => {
  respond({ body: { success: true, data: [], meta: { limit: 20, skip: 0 } } });
  const res = await client().records.query(APP, 3);
  assert.deepEqual(res.data, []);
});

test('a write that returns a readable record with list data is normalised too', async () => {
  respond({ status: 201, body: { success: true, data: record(['a']) } });
  const res = await client().records.create(APP, 3, { 0: 'a' });
  assert.equal(isReadable(res.data), true);
  assert.deepEqual(res.data.data, { 0: 'a' });
});

// --- T18: a null timestamp (row imported or restored outside the API) -------------------

test('null timestamps decode as the empty string on show and on a list page', async () => {
  respond({ body: { success: true, data: record({ a: 1 }, { created_at: null, updated_at: null }) } });
  const one = (await client().records.get(APP, 3, 42)).data;
  assert.equal(one.created_at, '');
  assert.equal(one.updated_at, '');
  assert.deepEqual(one.data, { a: 1 });

  respond({ body: { success: true, data: [record({}, { created_at: null }), { ...record({}), id: 43 }], meta: { limit: 2, skip: 0 } } });
  const page = (await client().records.query(APP, 3)).data;
  assert.deepEqual(page.map((r) => [r.id, r.created_at, r.updated_at]), [[42, '', T], [43, T, T]]);
});

// --- T10: acl -----------------------------------------------------------------------------

test('acl [] becomes {}, acl null stays null, an absent acl stays absent', async () => {
  respond({ body: { success: true, data: record({}, { acl: [] }) } });
  assert.deepEqual((await client().records.get(APP, 3, 42)).data.acl, {});

  respond({ body: { success: true, data: record({}, { acl: null }) } });
  assert.equal((await client().records.get(APP, 3, 42)).data.acl, null);

  respond({ body: { success: true, data: record({}) } });
  assert.equal('acl' in (await client().records.get(APP, 3, 42)).data, false);
});

test('the ACL maps are converted and its id and field lists are not', async () => {
  respond({
    body: {
      success: true,
      data: record({}, {
        acl: {
          read: { public: false, app_users: [3, 4] },
          write: [],
          field_access: { hidden_fields: { app_users: { 4: ['salary'] }, roles: [] }, readonly_fields: [] },
        },
      }),
    },
  });
  const { acl } = (await client().records.get(APP, 3, 42)).data;
  assert.deepEqual(acl.read, { public: false, app_users: [3, 4] });
  assert.deepEqual(acl.write, {});
  assert.deepEqual(acl.field_access.hidden_fields.app_users, { 4: ['salary'] });
  assert.deepEqual(acl.field_access.hidden_fields.roles, {});
  assert.deepEqual(acl.field_access.readonly_fields, {});
});

// --- T11, T12: included -------------------------------------------------------------------

test('included [] becomes {}; a null one-relation stays null; a many-relation stays a list', async () => {
  respond({ body: { success: true, data: record({}, { included: [] }) } });
  assert.deepEqual((await client().records.get(APP, 3, 42)).data.included, {});

  respond({ body: { success: true, data: record({}, { included: { author: null, tags: [] } }) } });
  const { included } = (await client().records.get(APP, 3, 42)).data;
  assert.equal(included.author, null);
  assert.deepEqual(included.tags, []);
  assert.ok(Array.isArray(included.tags));
});

test('included entries: record data is normalised; app-user entries decode without collection_id', async () => {
  const withheld = { id: 9, app_id: APP, data: {}, created_at: null, updated_at: null };
  const self = { id: 5, app_id: APP, data: { name: 'Me' }, created_at: T, updated_at: T };
  respond({
    body: {
      success: true,
      data: record({}, {
        included: {
          owner: withheld,
          me: self,
          parent: { id: 8, app_id: APP, collection_id: 2, data: [], created_at: T, updated_at: T },
          related: [{ id: 6, app_id: APP, collection_id: 2, data: ['z'], created_at: T, updated_at: T }],
        },
      }),
    },
  });
  const { included } = (await client().records.get(APP, 3, 42)).data;
  assert.deepEqual(included.owner, withheld);
  assert.deepEqual(included.me, self);
  assert.deepEqual(included.parent.data, {});
  assert.deepEqual(included.related[0].data, { 0: 'z' });
});

// --- T14..T16: errors ---------------------------------------------------------------------

test('409 RELATION_DELETE_RESTRICTED keeps its code', async () => {
  respond({
    status: 409,
    body: { success: false, message: 'This record is still referenced …', code: 'RELATION_DELETE_RESTRICTED' },
  });
  await assert.rejects(
    () => client().records.delete(APP, 3, 42),
    (e) => e instanceof MoziaError && e.status === 409 && e.code === 'RELATION_DELETE_RESTRICTED' && e.errors === undefined,
  );
});

test('a 409 with no code in the body falls back to CONFLICT', async () => {
  respond({ status: 409, body: {} });
  await assert.rejects(
    () => client().records.delete(APP, 3, 42),
    (e) => e instanceof MoziaError && e.status === 409 && e.code === 'CONFLICT',
  );
});

test('422 on a relation to an app user the caller may not name exposes the field error', async () => {
  respond({
    status: 422,
    body: {
      success: false,
      message: 'Validation failed.',
      code: 'VALIDATION_ERROR',
      errors: { 'data.user_ref': ['The user_ref relation references missing app users.'] },
    },
  });
  await assert.rejects(
    () => client().records.create(APP, 3, { user_ref: 99 }),
    (e) => e instanceof MoziaError && e.status === 422 && e.code === 'VALIDATION_ERROR'
      && e.errors['data.user_ref'].length === 1,
  );
});

// --- Core 1.7.0 access_policy: the reader-visible, server-assigned author ---------------

test('a reader-visible author {id,name} passes through unchanged (author.expose)', async () => {
  respond({ body: { success: true, data: record({ body: 'hi' }, { author: { id: 5, name: 'Mo' } }) } });
  const { data } = await client().records.get(APP, 3, 42);
  assert.deepEqual(data.author, { id: 5, name: 'Mo' });
});

test('a key/dashboard-written or deleted author is null and is kept', async () => {
  respond({ body: { success: true, data: record({ body: 'hi' }, { author: null }) } });
  const { data } = await client().records.get(APP, 3, 42);
  assert.equal(data.author, null);
});

test('a collection with no author policy sends no author field', async () => {
  respond({ body: { success: true, data: record({ body: 'hi' }) } });
  const { data } = await client().records.get(APP, 3, 42);
  assert.equal('author' in data, false);
});
