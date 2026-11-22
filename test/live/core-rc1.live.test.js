// LIVE: the SDK against a running Mozia Core 1.0 over real HTTP. Nothing is mocked.
//
// Skipped unless MOZIA_LIVE_URL is set. Run against a DISPOSABLE server only:
//   MOZIA_LIVE_URL=http://127.0.0.1:8133 npm run test:live
import test from 'node:test';
import assert from 'node:assert/strict';
import { Mozia, MoziaError } from '../../dist/index.js';
import { provision } from './provision.js';

const BASE = process.env.MOZIA_LIVE_URL;

if (!BASE) {
  test('live Core RC1 contract', { skip: 'MOZIA_LIVE_URL is not set' }, () => {});
} else {
  let env, user;
  const open = { app_user_permissions: { create: true, read: true, update: true, delete: true } };

  test('setup', async () => {
    env = await provision(BASE, {
      pages: { ...open, fields: [{ name: 'n', type: 'number' }] },
    });
    const anon = new Mozia({ serverURL: BASE, appKey: env.clientKey });
    const res = await anon.auth.signup(env.appId, {
      name: 'Live User', email: `lu${Date.now()}@example.com`,
      password: 'Password123!', passwordConfirmation: 'Password123!',
      deviceInfo: { deviceName: 'live-device', os: 'Android 14' },
    });
    assert.ok(res.data.session_token);
    assert.equal(res.data.user.name, 'Live User');
    assert.equal(res.data.installation?.device_type, 'android');
    user = anon.withSession(res.data.session_token);
  });

  test('signup with a mismatched confirmation is refused with 422 on password', async () => {
    const anon = new Mozia({ serverURL: BASE, appKey: env.clientKey });
    await assert.rejects(
      () => anon.auth.signup(env.appId, { name: 'X', email: `x${Date.now()}@example.com`, password: 'Password123!', passwordConfirmation: 'Different123!' }),
      (e) => e instanceof MoziaError && e.status === 422 && e.code === 'VALIDATION_ERROR' && Array.isArray(e.errors.password),
    );
  });

  test('me returns the signed-in user', async () => {
    const me = await user.auth.me(env.appId);
    assert.equal(me.data.user.name, 'Live User');
  });

  test('cursor pagination: the first page starts a walk, "after" goes on, "before" comes back', async () => {
    const col = env.collections.pages;
    for (let n = 1; n <= 5; n++) await user.records.create(env.appId, col, { n });

    // A first page with no skip and one order field carries cursors (QueryDTO::usesKeyset).
    const first = await user.records.query(env.appId, col, { order: 'n', limit: 2 });
    assert.deepEqual(first.data.map((r) => r.data.n), [1, 2]);
    assert.equal(first.meta.total, 5);
    assert.ok(first.meta.next_cursor, 'next_cursor on the first page');
    assert.equal(first.meta.prev_cursor, null);

    const second = await user.records.query(env.appId, col, { order: 'n', limit: 2, cursor: first.meta.next_cursor, cursorDirection: 'after' });
    assert.deepEqual(second.data.map((r) => r.data.n), [3, 4]);

    const back = await user.records.query(env.appId, col, { order: 'n', limit: 2, cursor: second.meta.prev_cursor, cursorDirection: 'before' });
    assert.deepEqual(back.data.map((r) => r.data.n), [1, 2]);
  });

  test('skip pages carry no cursors, and a cursor with skip is a 422', async () => {
    const col = env.collections.pages;
    const skipped = await user.records.query(env.appId, col, { order: 'n', limit: 2, skip: 2 });
    assert.deepEqual(skipped.data.map((r) => r.data.n), [3, 4]);
    assert.equal('next_cursor' in skipped.meta, false);
    await assert.rejects(
      () => user.records.query(env.appId, col, { order: 'n', cursor: 'abc', skip: 2 }),
      (e) => e.status === 422 && Array.isArray(e.errors?.cursor),
    );
  });

  test('includeTotal=false omits total', async () => {
    const res = await user.records.query(env.appId, env.collections.pages, { limit: 1, includeTotal: false });
    assert.equal('total' in res.meta, false);
  });

  test('an invalid cursor direction is a 422 on cursorDirection', async () => {
    await assert.rejects(
      () => user.records.query(env.appId, env.collections.pages, { cursor: 'abc', cursorDirection: 'next' }),
      (e) => e.status === 422 && Array.isArray(e.errors?.cursorDirection),
    );
  });

  test('a record delete resolves to the server message', async () => {
    const made = await user.records.create(env.appId, env.collections.pages, { n: 99 });
    const res = await user.records.delete(env.appId, env.collections.pages, made.data.id);
    assert.equal(res.success, true);
    assert.equal(typeof res.message, 'string');
  });

  test('files: a public key alone is refused; a session uploads, lists, downloads and deletes', async () => {
    const anon = new Mozia({ serverURL: BASE, appKey: env.clientKey });
    await assert.rejects(() => anon.files.upload(env.appId, new Blob(['x']), 'a.txt'), (e) => e.status === 403);
    await assert.rejects(() => anon.files.list(env.appId), (e) => e.status === 403);

    const up = await user.files.upload(env.appId, new Blob([new Uint8Array([1, 2, 3])]), 'a.bin');
    const file = up.data;
    assert.equal(file.filename, 'a.bin');
    assert.equal(file.size, 3);
    assert.equal(typeof file.app_user_id, 'number');
    assert.ok(file.updated_at);
    assert.equal('path' in file, false, 'the storage path must not be returned');

    const list = await user.files.list(env.appId);
    assert.ok(list.data.some((f) => f.id === file.id));
    assert.ok(list.data.every((f) => !('path' in f)));
    assert.equal(list.meta.limit, 20);

    const blob = await user.files.download(env.appId, file.id);
    assert.deepEqual([...new Uint8Array(await blob.arrayBuffer())], [1, 2, 3]);

    const del = await user.files.delete(env.appId, file.id);
    assert.equal(del.success, true);
    await assert.rejects(() => user.files.download(env.appId, file.id), (e) => e instanceof MoziaError && e.status === 404);
  });

  test('push and functions are refused locally (D1), and Core would refuse a client key anyway', async () => {
    await assert.rejects(() => user.push.send(env.appId, { title: 't', body: 'b' }), (e) => e.status === 0 && e.code === 'CLIENT_UNSUPPORTED');
    await assert.rejects(() => user.functions.invoke(env.appId, 'any'), (e) => e.status === 0 && e.code === 'CLIENT_UNSUPPORTED');
    // What the server says to the same client credentials, sent by hand: 401 -- these
    // routes are served only to a server key, which is why the SDK no longer asks.
    for (const path of ['/push/send', '/functions/any']) {
      const res = await fetch(`${BASE}/api/apps/${env.appId}${path}`, {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json',
          'X-Mozia-App-Key': env.clientKey, 'X-Mozia-Session-Token': user.config.sessionToken },
        body: '{}',
      });
      assert.equal(res.status, 401, path);
    }
  });

  test('logout revokes the session', async () => {
    const anon = new Mozia({ serverURL: BASE, appKey: env.clientKey });
    const res = await anon.auth.login(env.appId, { email: (await user.auth.me(env.appId)).data.user.email, password: 'Password123!' });
    const s = anon.withSession(res.data.session_token);
    await s.auth.logout(env.appId);
    await assert.rejects(() => s.auth.me(env.appId), (e) => e.status === 401);
  });
}
