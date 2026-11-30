// LIVE: record ACL enforcement through the SDK against a running Mozia Core 1.0 RC1.
// Real HTTP, real database, nothing mocked. Every denial is checked twice: the status the
// server answers, and — for writes — that the stored record and ACL are what they were,
// read back by the owner (the one session the server shows the ACL to).
//
// Skipped unless MOZIA_LIVE_URL is set. Run against a DISPOSABLE server only: it registers
// a developer, creates two apps, and signs up app users.
//   MOZIA_LIVE_URL=http://127.0.0.1:8133 npm run test:live
// It signs up four app users. Core allows 10 app signups a minute per IP, so a second full
// live run inside the same minute is refused with RATE_LIMIT; wait a minute between runs.
//
// The expected outcomes are Core RC1's, not this SDK's:
// - RecordService::create gives an app user's record with no ACL an owner-only ACL.
// - Record::canPrincipalRead: no `read` half reads as open; `read.public` admits every
//   principal that passed the collection gate; otherwise the creator or `read.app_users`.
// - Record::canPrincipalWrite: the creator or `write.app_users`. The legacy bare `users`
//   key grants nobody on either side.
// - RecordAuthorizationService: the collection gate (app_user_permissions) runs first, so
//   a record grant cannot open a closed collection. canKeyRead: a key reads a record only
//   if the collection is open to public keys AND the record has no `read` half at all —
//   so `read.public` does not open a record to a public key.
// - RecordController: a denied record read, update or delete is 404; a non-owner changing
//   the ACL is 403; filtering on a field hidden from the caller is 422.
// - RecordService::update merges `data`, strips the caller's readonly fields without
//   error, and replaces the whole `acl` when one is sent.
// - field_access: an ambiguous `users` key restricts both id spaces (over-redaction).
import test from 'node:test';
import assert from 'node:assert/strict';
import { Mozia, MoziaError, isReadable } from '../../dist/index.js';
import { provision } from './provision.js';

const BASE = process.env.MOZIA_LIVE_URL;

const is = (status) => (e) => e instanceof MoziaError && e.status === status;

if (!BASE) {
  test('live record ACL enforcement', { skip: 'MOZIA_LIVE_URL is not set' }, () => {});
} else {
  const crud = { create: true, read: true, update: true, delete: true };
  let env, other, server, publicKey;
  let A, B, C, D; // app users: A owns, B and C are other users of the same app, D is in another app
  let idA, idB, idC;

  async function signUp(e, name) {
    const anon = new Mozia({ serverURL: BASE, appKey: e.clientKey });
    const res = await anon.auth.signup(e.appId, {
      name, email: `${name.toLowerCase()}${Date.now()}${Math.random().toString(16).slice(2, 6)}@example.com`,
      password: 'Password123!', passwordConfirmation: 'Password123!',
    });
    return { client: anon.withSession(res.data.session_token), id: res.data.user.id };
  }

  // The owner's view of a record: the stored data and the stored ACL.
  async function stored(col, id) {
    const res = await A.records.get(env.appId, col, id);
    return { data: res.data.data, acl: res.data.acl };
  }

  test('setup: two apps, three app users in one and one in the other', async () => {
    env = await provision(BASE, {
      notes: { app_user_permissions: crud },
      // App users may create and update here, but never read: the collection gate.
      dropbox: { app_user_permissions: { create: true, update: true } },
      board: { app_user_permissions: { create: true, read: true }, public_key_permissions: { read: true } },
    });
    other = await provision(BASE, { notes: { app_user_permissions: crud } });
    server = new Mozia({ serverURL: BASE, appKey: env.restKey });
    publicKey = new Mozia({ serverURL: BASE, appKey: env.clientKey });
    ({ client: A, id: idA } = await signUp(env, 'Owner'));
    ({ client: B, id: idB } = await signUp(env, 'Bea'));
    ({ client: C, id: idC } = await signUp(env, 'Cal'));
    ({ client: D } = await signUp(other, 'Dee'));
    assert.ok(idA && idB && idC && new Set([idA, idB, idC]).size === 3);
  });

  test('a record created with no ACL is owner-only, and the owner is told so', async () => {
    const r = await A.records.create(env.appId, env.collections.notes, { title: 'mine' });
    const mine = await A.records.get(env.appId, env.collections.notes, r.data.id);
    assert.deepEqual(mine.data.acl, { read: { app_users: [idA] }, write: { app_users: [idA] } });
    assert.equal(mine.data.created_by, idA);

    await assert.rejects(() => B.records.get(env.appId, env.collections.notes, r.data.id), is(404));
    const listed = await B.records.query(env.appId, env.collections.notes);
    assert.ok(!listed.data.some((x) => x.id === r.data.id), 'hidden from another user\'s listing');

    await assert.rejects(() => B.records.update(env.appId, env.collections.notes, r.data.id, { title: 'taken' }), is(404));
    await assert.rejects(() => B.records.patch(env.appId, env.collections.notes, r.data.id, { title: 'taken' }), is(404));
    await assert.rejects(() => B.records.delete(env.appId, env.collections.notes, r.data.id), is(404));
    assert.deepEqual(await stored(env.collections.notes, r.data.id), {
      data: { title: 'mine' }, acl: { read: { app_users: [idA] }, write: { app_users: [idA] } },
    });
  });

  test('a read grant lets the named user read, and only read; the reader learns neither ACL nor owner', async () => {
    const acl = { read: { app_users: [idA, idB] }, write: { app_users: [idA] } };
    const r = await A.records.create(env.appId, env.collections.notes, { title: 'shared' }, { acl });

    const seen = await B.records.get(env.appId, env.collections.notes, r.data.id);
    assert.equal(seen.data.data.title, 'shared');
    assert.equal('acl' in seen.data, false);
    assert.equal('created_by' in seen.data, false);
    assert.ok((await B.records.query(env.appId, env.collections.notes)).data.some((x) => x.id === r.data.id));

    await assert.rejects(() => C.records.get(env.appId, env.collections.notes, r.data.id), is(404));
    await assert.rejects(() => B.records.update(env.appId, env.collections.notes, r.data.id, { title: 'edited' }), is(404));
    await assert.rejects(() => B.records.delete(env.appId, env.collections.notes, r.data.id), is(404));
    assert.deepEqual(await stored(env.collections.notes, r.data.id), { data: { title: 'shared' }, acl });
  });

  test('a write grant lets the named user write; others still cannot', async () => {
    const acl = { read: { app_users: [idA, idB, idC] }, write: { app_users: [idA, idB] } };
    const r = await A.records.create(env.appId, env.collections.notes, { title: 'draft', n: 1 }, { acl });

    await B.records.patch(env.appId, env.collections.notes, r.data.id, { title: 'by B' });
    // An update merges data: `n` survives an update that did not mention it.
    assert.deepEqual((await stored(env.collections.notes, r.data.id)).data, { title: 'by B', n: 1 });

    await assert.rejects(() => C.records.update(env.appId, env.collections.notes, r.data.id, { title: 'by C' }), is(404));
    await assert.rejects(() => C.records.delete(env.appId, env.collections.notes, r.data.id), is(404));
    assert.deepEqual(await stored(env.collections.notes, r.data.id), { data: { title: 'by B', n: 1 }, acl });
  });

  test('only the owner may change an ACL: a write-granted user is refused with 403 and nothing is stored', async () => {
    const acl = { read: { app_users: [idA, idB] }, write: { app_users: [idA, idB] } };
    const r = await A.records.create(env.appId, env.collections.notes, { title: 'v1' }, { acl });
    const grab = { read: { app_users: [idB] }, write: { app_users: [idB] } };

    await assert.rejects(() => B.records.update(env.appId, env.collections.notes, r.data.id, { title: 'v2' }, { acl: grab }), is(403));
    await assert.rejects(() => B.records.patch(env.appId, env.collections.notes, r.data.id, { title: 'v2' }, { acl: grab }), is(403));
    // The data change in the same request was refused with it.
    assert.deepEqual(await stored(env.collections.notes, r.data.id), { data: { title: 'v1' }, acl });
  });

  test('an ACL sent on update or patch replaces the whole ACL; it does not merge', async () => {
    const r = await A.records.create(env.appId, env.collections.notes, { title: 'x' }, {
      acl: { read: { app_users: [idA, idB] }, write: { app_users: [idA, idB] } },
    });

    await A.records.patch(env.appId, env.collections.notes, r.data.id, { title: 'x' }, { acl: { read: { app_users: [idA, idC] } } });
    assert.deepEqual((await stored(env.collections.notes, r.data.id)).acl, { read: { app_users: [idA, idC] } });
    await assert.rejects(() => B.records.get(env.appId, env.collections.notes, r.data.id), is(404));
    await assert.rejects(() => B.records.patch(env.appId, env.collections.notes, r.data.id, { title: 'y' }), is(404));
    assert.equal((await C.records.get(env.appId, env.collections.notes, r.data.id)).data.data.title, 'x');

    await A.records.update(env.appId, env.collections.notes, r.data.id, { title: 'x2' }, { acl: { read: { app_users: [idA] }, write: { app_users: [idA, idB] } } });
    assert.deepEqual(await stored(env.collections.notes, r.data.id), {
      data: { title: 'x2' }, acl: { read: { app_users: [idA] }, write: { app_users: [idA, idB] } },
    });
    await assert.rejects(() => C.records.get(env.appId, env.collections.notes, r.data.id), is(404));
  });

  test('the legacy bare `users` key grants nobody', async () => {
    const acl = { read: { users: [idB] }, write: { users: [idB] } };
    const r = await A.records.create(env.appId, env.collections.notes, { title: 'legacy' }, { acl });

    await assert.rejects(() => B.records.get(env.appId, env.collections.notes, r.data.id), is(404));
    await assert.rejects(() => B.records.update(env.appId, env.collections.notes, r.data.id, { title: 'B' }), is(404));
    assert.equal((await A.records.get(env.appId, env.collections.notes, r.data.id)).data.data.title, 'legacy', 'the owner is unaffected');
  });

  test('read.public opens a record to every app user who passes the collection gate', async () => {
    const acl = { read: { public: true }, write: { app_users: [idA] } };
    const r = await A.records.create(env.appId, env.collections.notes, { title: 'notice' }, { acl });
    assert.equal((await B.records.get(env.appId, env.collections.notes, r.data.id)).data.data.title, 'notice');
    assert.equal((await C.records.get(env.appId, env.collections.notes, r.data.id)).data.data.title, 'notice');
    await assert.rejects(() => C.records.update(env.appId, env.collections.notes, r.data.id, { title: 'C' }), is(404));
    // `notes` is not open to public keys at all.
    await assert.rejects(() => publicKey.records.get(env.appId, env.collections.notes, r.data.id), is(404));
    await assert.rejects(() => publicKey.records.query(env.appId, env.collections.notes), is(404));
  });

  test('a record grant cannot open a collection that is closed to reading', async () => {
    const acl = { read: { app_users: [idA, idB] }, write: { app_users: [idA, idB] } };
    const r = await A.records.create(env.appId, env.collections.dropbox, { title: 'in the box' }, { acl });
    // Not even the owner reads here: the collection gate runs before the record ACL.
    await assert.rejects(() => A.records.get(env.appId, env.collections.dropbox, r.data.id), is(404));
    await assert.rejects(() => B.records.get(env.appId, env.collections.dropbox, r.data.id), is(404));
    await assert.rejects(() => B.records.query(env.appId, env.collections.dropbox), is(404));
    const row = await server.records.query(env.appId, env.collections.dropbox);
    assert.equal(row.data.some((x) => x.id === r.data.id), false, 'a secret key does not read an ACL-restricted record either');
  });

  test('a protected write returns a receipt: the creator is not shown what they wrote', async () => {
    // dropbox lets app users create but never read, so Core 1.1.2 answers the write with a
    // receipt (readable:false, no data) instead of a record the caller may not see. The SDK
    // passes it through unchanged; isReadable tells a receipt from a readable record.
    const r = await A.records.create(env.appId, env.collections.dropbox, { title: 'sealed' },
      { acl: { read: { app_users: [idA] }, write: { app_users: [idA] } } });
    assert.equal(isReadable(r.data), false, 'a write the caller cannot read is a receipt');
    assert.equal(typeof r.data.id, 'number');
    assert.ok(r.data.id > 0, 'the receipt still carries the new id');
    assert.equal(r.data.data, undefined, 'a receipt carries no data');
    // The server key still sees the stored row, so the write really happened.
    const seen = await server.records.query(env.appId, env.collections.dropbox);
    assert.ok(seen.data.some((x) => x.id === r.data.id), 'the record was stored despite the receipt');
  });

  test('a public key reads only when the collection is open to it AND the record has no read ACL', async () => {
    const col = env.collections.board;
    const open = await server.records.create(env.appId, col, { title: 'server notice' }); // no ACL: created_by null
    const viaPublicFlag = await A.records.create(env.appId, col, { title: 'flagged' }, { acl: { read: { public: true }, write: { app_users: [idA] } } });
    const ownerOnly = await A.records.create(env.appId, col, { title: 'private' });

    assert.equal((await publicKey.records.get(env.appId, col, open.data.id)).data.data.title, 'server notice');
    // read.public does not reach a key: canKeyRead requires the `read` half to be absent.
    await assert.rejects(() => publicKey.records.get(env.appId, col, viaPublicFlag.data.id), is(404));
    await assert.rejects(() => publicKey.records.get(env.appId, col, ownerOnly.data.id), is(404));
    const listed = (await publicKey.records.query(env.appId, col)).data.map((x) => x.id);
    assert.ok(listed.includes(open.data.id));
    assert.ok(!listed.includes(viaPublicFlag.data.id) && !listed.includes(ownerOnly.data.id));
    // ...while every app user reads the flagged one.
    assert.equal((await B.records.get(env.appId, col, viaPublicFlag.data.id)).data.data.title, 'flagged');
  });

  test('a public key cannot write, and nothing is created', async () => {
    const col = env.collections.board;
    const before = (await server.records.query(env.appId, col, { includeTotal: true })).meta.total;
    await assert.rejects(() => publicKey.records.create(env.appId, col, { title: 'spam' }), is(403));
    assert.equal((await server.records.query(env.appId, col, { includeTotal: true })).meta.total, before);
  });

  test('hidden fields are removed for the named user, in reads and listings, and cannot be filtered on', async () => {
    const acl = {
      read: { app_users: [idA, idB, idC] },
      write: { app_users: [idA, idB] },
      field_access: {
        hidden_fields: { app_users: { [idB]: ['secret'] }, users: { [idC]: ['title'] } },
        readonly_fields: { app_users: { [idB]: ['status'] } },
      },
    };
    const r = await A.records.create(env.appId, env.collections.notes, { title: 'plan', secret: 's3', status: 'open' }, { acl });

    const forB = (await B.records.get(env.appId, env.collections.notes, r.data.id)).data.data;
    assert.deepEqual(forB, { title: 'plan', status: 'open' });
    const listedB = (await B.records.query(env.appId, env.collections.notes)).data.find((x) => x.id === r.data.id);
    assert.equal('secret' in listedB.data, false);
    await assert.rejects(() => B.records.query(env.appId, env.collections.notes, { where: { secret: 's3' } }), is(422));

    // The ambiguous `users` key restricts both id spaces, so C loses `title`.
    assert.deepEqual((await C.records.get(env.appId, env.collections.notes, r.data.id)).data.data, { secret: 's3', status: 'open' });
    assert.deepEqual((await A.records.get(env.appId, env.collections.notes, r.data.id)).data.data, { title: 'plan', secret: 's3', status: 'open' });
  });

  test('readonly fields are silently dropped from the named user\'s update; the rest lands', async () => {
    const acl = {
      read: { app_users: [idA, idB] },
      write: { app_users: [idA, idB] },
      field_access: { readonly_fields: { app_users: { [idB]: ['status'] } } },
    };
    const r = await A.records.create(env.appId, env.collections.notes, { title: 't1', status: 'open' }, { acl });

    await B.records.update(env.appId, env.collections.notes, r.data.id, { title: 't2', status: 'closed' });
    assert.deepEqual((await stored(env.collections.notes, r.data.id)).data, { title: 't2', status: 'open' });
    await A.records.patch(env.appId, env.collections.notes, r.data.id, { status: 'closed' });
    assert.deepEqual((await stored(env.collections.notes, r.data.id)).data, { title: 't2', status: 'closed' });
  });

  test('another app\'s session, key and record ids do not cross over', async () => {
    const r = await A.records.create(env.appId, env.collections.notes, { title: 'app one' }, { acl: { read: { public: true } } });
    // D's session belongs to the other app: the server does not accept it here at all.
    await assert.rejects(() => D.records.get(env.appId, env.collections.notes, r.data.id), is(401));
    await assert.rejects(() => D.records.update(env.appId, env.collections.notes, r.data.id, { title: 'D' }), is(401));
    // This app's record id under the other app's path is not found there.
    await assert.rejects(() => D.records.get(other.appId, env.collections.notes, r.data.id), is(404));
    // This app's public key is refused by the other app.
    await assert.rejects(() => publicKey.records.query(other.appId, other.collections.notes), is(403));
    assert.deepEqual((await stored(env.collections.notes, r.data.id)).data, { title: 'app one' });
  });
}
