// Record ACL on write, against StoreRecordRequest / UpdateRecordRequest in Mozia Core 1.0
// RC1 (v1.0.0-rc1). fetch is replaced; nothing here talks to a server. What the server does
// with the ACL is covered live in test/live/acl.live.test.js; this pins what the SDK sends.
//
// The server reads `acl` only when the key is present: absent on create means the
// owner-only default, absent on update means "leave the ACL alone". So an ACL the caller
// did not give must never be sent, not even as null or {}.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Mozia } from '../dist/index.js';

const APP = 7;
let seen;

function respond(status = 200) {
  globalThis.fetch = async (url, init) => {
    seen = { url: String(url), init };
    return {
      ok: true,
      status,
      headers: { get: () => null },
      json: async () => ({ success: true, data: { id: 11 } }),
    };
  };
}

const client = () => new Mozia({ serverURL: 'https://mozia.test', appKey: 'mz_js_key' });
const body = () => JSON.parse(seen.init.body);

const ACL = {
  read: { app_users: [3, 4], public: false },
  write: { app_users: [3] },
  field_access: {
    hidden_fields: { app_users: { 4: ['secret'] } },
    readonly_fields: { app_users: { 4: ['status'] } },
  },
};

for (const [name, method, call] of [
  ['create', 'POST', (c, opts) => c.records.create(APP, 5, { title: 't' }, opts)],
  ['update', 'PUT', (c, opts) => c.records.update(APP, 5, 11, { title: 't' }, opts)],
  ['patch', 'PATCH', (c, opts) => c.records.patch(APP, 5, 11, { title: 't' }, opts)],
]) {
  test(`records.${name} sends the ACL verbatim beside the data`, async () => {
    respond(name === 'create' ? 201 : 200);
    await call(client(), { acl: ACL });
    assert.equal(seen.init.method, method);
    assert.deepEqual(body(), { data: { title: 't' }, acl: ACL });
  });

  test(`records.${name} sends no acl key at all when none is given`, async () => {
    respond(name === 'create' ? 201 : 200);
    await call(client());
    assert.deepEqual(body(), { data: { title: 't' } });
    assert.equal('acl' in body(), false);
  });
}
