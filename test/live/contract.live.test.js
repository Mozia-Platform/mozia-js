// LIVE: the client contract against a running Mozia Core 1.0.0 over real HTTP -- encoding,
// record fields, file ACLs, error bodies, payload limits, timeouts and network failures.
// Nothing is mocked.
//
// Skipped unless MOZIA_LIVE_URL is set. Run against a DISPOSABLE server only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Mozia, MoziaError } from '../../dist/index.js';
import { provision, signupWithLimiterWait } from './provision.js';

const BASE = process.env.MOZIA_LIVE_URL;

if (!BASE) {
  test('live client contract', { skip: 'MOZIA_LIVE_URL is not set' }, () => {});
} else {
  let env, anon, owner, reader, outsider;
  const open = { app_user_permissions: { create: true, read: true, update: true, delete: true } };
  const signup = async (name) => {
    const res = await signupWithLimiterWait(anon, env.appId, {
      name, email: `${name.toLowerCase()}${Date.now()}${Math.random().toString(16).slice(2, 6)}@example.com`,
      password: 'Password123!', passwordConfirmation: 'Password123!',
    });
    return { id: res.data.user.id, client: anon.withSession(res.data.session_token) };
  };

  test('setup', async () => {
    env = await provision(BASE, {
      texts: { ...open, schema: { fields: [{ name: 'title', type: 'string' }, { name: 'n', type: 'number' }] } },
    });
    anon = new Mozia({ serverURL: BASE, appKey: env.clientKey });
    owner = await signup('Owner');
    reader = await signup('Reader');
    outsider = await signup('Outsider');
  });

  const TITLES = [
    'مرحبا بالعالم',
    'emoji 👋🏽 and ñ',
    'a&b=c+d #1 50% ?/\\"quoted"',
    "it's [x] {y} <z>",
  ];

  test('Arabic, emoji and reserved characters round-trip through create and an equality where', async () => {
    const ids = [];
    for (const title of TITLES) {
      const made = await owner.client.records.create(env.appId, env.collections.texts, { title, n: ids.length }, {
        acl: { read: { public: true } },
      });
      assert.equal(made.data.data.title, title);
      ids.push(made.data.id);
    }
    for (const [i, title] of TITLES.entries()) {
      const res = await reader.client.records.query(env.appId, env.collections.texts, { where: { title } });
      assert.deepEqual(res.data.map((r) => r.id), [ids[i]], `exactly one match for ${JSON.stringify(title)}`);
      assert.equal(res.data[0].data.title, title);
    }
  });

  test('operators, sort, includeTotal and cursor pagination behave over the wire', async () => {
    const all = await owner.client.records.query(env.appId, env.collections.texts, {
      where: { n: { $gte: 1, $lte: 3 } }, order: '-n',
    });
    assert.deepEqual(all.data.map((r) => r.data.n), [3, 2, 1]);
    assert.equal(all.meta.total, 3, 'total is counted by default');

    const inList = await owner.client.records.query(env.appId, env.collections.texts, {
      where: { title: { $in: [TITLES[0], TITLES[2]] } }, order: 'n', includeTotal: false,
    });
    assert.deepEqual(inList.data.map((r) => r.data.n), [0, 2]);
    assert.equal('total' in inList.meta, false);
  });

  test('record fields: the owner sees acl, created_by and is_owner=true; a reader sees is_owner=false and no acl', async () => {
    const made = await owner.client.records.create(env.appId, env.collections.texts, { title: 'fields' }, {
      acl: { read: { public: true } },
    });
    const mine = (await owner.client.records.get(env.appId, env.collections.texts, made.data.id)).data;
    assert.equal(mine.app_id, Number(env.appId));
    assert.equal(mine.is_owner, true);
    assert.equal(mine.created_by, owner.id);
    assert.equal(mine.acl.read.public, true);

    const theirs = (await reader.client.records.get(env.appId, env.collections.texts, made.data.id)).data;
    assert.equal(theirs.is_owner, false);
    assert.equal('acl' in theirs, false);
    assert.equal('created_by' in theirs, false);
  });

  test('a record that fails the collection schema is a 422 with field errors', async () => {
    await assert.rejects(
      () => owner.client.records.create(env.appId, env.collections.texts, { n: 'not a number' }),
      (e) => e instanceof MoziaError && e.status === 422 && e.code === 'VALIDATION_ERROR' && e.errors && Object.keys(e.errors).length > 0,
    );
  });

  test('a file uploaded with an ACL is readable by the named user only', async () => {
    const up = await owner.client.files.upload(env.appId, new Blob(['shared bytes']), 'shared.txt', {
      acl: { read: { app_users: [reader.id] } },
    });
    const blob = await reader.client.files.download(env.appId, up.data.id);
    assert.equal(await blob.text(), 'shared bytes');
    await assert.rejects(
      () => outsider.client.files.download(env.appId, up.data.id),
      (e) => e instanceof MoziaError && e.status === 404,
    );
  });

  // Core 1.1.2 (R4/A4, UploadFileRequest::aclToStore): an app-user uploader gets no existence
  // oracle. An ACL id that is not a user of this app is dropped and the upload answers 201,
  // exactly as for a real user; only server keys still get 422 for it.
  test('an app user naming a user of another app in a file ACL gets 201, not an existence answer', async () => {
    const up = await owner.client.files.upload(env.appId, new Blob(['x']), 'x.txt', { acl: { read: { app_users: [999999999] } } });
    assert.equal(typeof up.data.id, 'number');
    assert.equal('acl' in up.data, false, 'the file resource never carries the ACL');
    await owner.client.files.delete(env.appId, up.data.id);
  });

  test('a server key naming a user of another app in a file ACL is refused with 422', async () => {
    const server = new Mozia({ serverURL: BASE, appKey: env.restKey });
    await assert.rejects(
      () => server.files.upload(env.appId, new Blob(['x']), 'x.txt', { acl: { read: { app_users: [999999999] } } }),
      (e) => e instanceof MoziaError && e.status === 422 && e.code === 'VALIDATION_ERROR',
    );
  });

  test('a refused download keeps the server message (it used to arrive as HTML)', async (t) => {
    // The old Accept header, sent by hand, to show what the SDK used to get.
    const raw = await fetch(`${BASE}/api/apps/${env.appId}/files/999999999`, {
      headers: { Accept: 'application/octet-stream', 'X-Mozia-App-Key': env.clientKey,
        'X-Mozia-Session-Token': owner.client.config.sessionToken },
    });
    const rawType = raw.headers.get('content-type') ?? '';
    await raw.arrayBuffer();
    await assert.rejects(
      () => owner.client.files.download(env.appId, 999999999),
      (e) => e instanceof MoziaError && e.status === 404 && e.code === 'NOT_FOUND' && e.message === 'Resource not found.',
    );
    t.diagnostic(`old Accept header got content-type: ${rawType}`);
    assert.equal(raw.status, 404);
  });

  test('an upload body over the server limit is a 413 PAYLOAD_TOO_LARGE', async () => {
    // 70 MiB: above both the PHP post_max_size of any supported setup and the image's
    // nginx client_max_body_size (64m), so the answer does not depend on the host.
    const big = new Blob([new Uint8Array(70 * 1024 * 1024)]);
    await assert.rejects(
      () => owner.client.files.upload(env.appId, big, 'big.bin'),
      (e) => e instanceof MoziaError && e.status === 413 && e.code === 'PAYLOAD_TOO_LARGE',
    );
  });

  test('unknown collection and record are 404; an invalid session is 401', async () => {
    await assert.rejects(() => owner.client.records.get(env.appId, env.collections.texts, 999999999), (e) => e.status === 404);
    await assert.rejects(() => owner.client.records.query(env.appId, 999999999), (e) => e.status === 404 || e.status === 403);
    const bogus = anon.withSession('mz_session_not_a_real_token');
    await assert.rejects(() => bogus.auth.me(env.appId), (e) => e.status === 401 && e.code === 'UNAUTHENTICATED');
  });

  test('a timeout and an unreachable server are typed errors with status 0', async () => {
    const slow = new Mozia({ serverURL: BASE, appKey: env.clientKey, timeoutMs: 1 });
    await assert.rejects(() => slow.records.query(env.appId, env.collections.texts), (e) => e.code === 'TIMEOUT' && e.status === 0);
    const gone = new Mozia({ serverURL: 'http://127.0.0.1:1', appKey: env.clientKey });
    await assert.rejects(() => gone.records.query(env.appId, env.collections.texts), (e) => e.code === 'NETWORK_ERROR' && e.status === 0);
  });

  // Core 1.0.0 final (fef7f96, N2) constrains model-bound ids to digits, so a non-numeric
  // segment matches no route and gets the same 404 envelope as a missing id. Earlier Core
  // answered a code-less 500 here.
  test('a non-numeric id is refused locally; sent by hand, Core answers 404 NOT_FOUND', async () => {
    await assert.rejects(
      () => owner.client.records.query(env.appId, 'texts'),
      (e) => e instanceof MoziaError && e.status === 0 && e.code === 'INVALID_ARGUMENT',
    );
    const raw = await fetch(`${BASE}/api/apps/${env.appId}/collections/texts/records`, {
      headers: { Accept: 'application/json', 'X-Mozia-App-Key': env.clientKey,
        'X-Mozia-Session-Token': owner.client.config.sessionToken },
    });
    const body = await raw.json().catch(() => null);
    assert.equal(raw.status, 404);
    assert.deepEqual(body, { success: false, message: 'Resource not found.', code: 'NOT_FOUND' });
  });

  test('realtime without explicit Reverb options fails locally and registers nothing', async () => {
    await assert.rejects(
      () => owner.client.livequery.subscribe(env.appId, 'texts'),
      (e) => e.code === 'REALTIME_NOT_CONFIGURED' && e.status === 0,
    );
  });
}
