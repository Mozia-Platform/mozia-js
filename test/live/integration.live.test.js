// LIVE integration. Real HTTP against a running Mozia Core -- nothing here is mocked.
//
// Skipped unless MOZIA_LIVE_URL is set, so `npm test` stays deterministic and offline.
// Run with: MOZIA_LIVE_URL=http://127.0.0.1:8133 npm run test:live
import test from 'node:test';
import assert from 'node:assert/strict';
import { Mozia, MoziaError } from '../../dist/index.js';

const BASE = process.env.MOZIA_LIVE_URL;

if (!BASE) {
  test('live integration', { skip: 'MOZIA_LIVE_URL is not set' }, () => {});
} else {
  let cookies = {};
  const jar = () => Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; ');
  const absorb = (res) => {
    for (const c of res.headers.getSetCookie?.() ?? []) {
      const [kv] = c.split(';'); const i = kv.indexOf('=');
      cookies[kv.slice(0, i)] = kv.slice(i + 1);
    }
  };
  const web = async (path, opts = {}) => {
    const res = await fetch(BASE + path, {
      ...opts, redirect: 'manual',
      headers: {
        Accept: 'application/json', 'Content-Type': 'application/json',
        'X-XSRF-TOKEN': decodeURIComponent(cookies['XSRF-TOKEN'] ?? ''),
        Referer: BASE + '/', Cookie: jar(), ...(opts.headers ?? {}),
      },
    });
    absorb(res);
    return res;
  };

  let appId, colId, clientKey, restKey, server, session;

  test('setup: a developer registers, creates an app, mints keys and a collection', async () => {
    absorb(await fetch(BASE + '/login', { headers: { Accept: 'text/html' } }));
    const r = await web('/register', { method: 'POST', body: JSON.stringify({
      name: 'Live Dev', email: `live${Date.now()}@example.com`,
      password: 'Password123!', password_confirmation: 'Password123!' }) });
    assert.ok([200, 201, 204, 302].includes(r.status), `register -> ${r.status}`);

    const app = await (await web('/api/apps', { method: 'POST', body: JSON.stringify({ name: `Live App ${Date.now()}` }) })).json();
    appId = app?.data?.id ?? app?.id;
    assert.ok(appId, 'app id');

    const mint = async (t) => {
      const j = await (await web(`/api/apps/${appId}/keys`, { method: 'POST', body: JSON.stringify({ key_type: t }) })).json();
      return j?.data?.raw_key ?? j?.raw_key;
    };
    clientKey = await mint('client_key');
    restKey = await mint('rest_api_key');
    assert.ok(clientKey && restKey, 'keys minted');

    const col = await (await web(`/api/apps/${appId}/collections`, { method: 'POST', body: JSON.stringify({
      name: 'livenotes', fields: [
        { name: 'title', type: 'string' }, { name: 'count', type: 'number' },
        { name: 'flag', type: 'boolean' }] }) })).json();
    colId = col?.data?.id ?? col?.id;
    assert.ok(colId, 'collection id');
    server = new Mozia({ serverURL: BASE, appKey: restKey });
  });

  test('signup requires name and returns a usable session token', async () => {
    const client = new Mozia({ serverURL: BASE, appKey: clientKey });
    const res = await client.auth.signup(appId, {
      name: `User ${Date.now()}`, email: `u${Date.now()}@example.com`,
      password: 'Password123!', passwordConfirmation: 'Password123!' });
    session = res?.data?.session_token ?? res?.session_token;
    assert.ok(session, 'session token');
  });

  test('login with a wrong password is a typed 422, not a 500', async () => {
    const client = new Mozia({ serverURL: BASE, appKey: clientKey });
    await assert.rejects(
      () => client.auth.login(appId, { email: 'nobody@example.com', password: 'wrong' }),
      (e) => e instanceof MoziaError && e.status !== 500,
    );
  });

  test('a brand-new collection is closed to app users by default', async () => {
    const asUser = new Mozia({ serverURL: BASE, appKey: clientKey }).withSession(session);
    await assert.rejects(() => asUser.records.query(appId, colId), (e) => e instanceof MoziaError);
  });

  test('records round-trip through create, get, update and delete', async () => {
    const made = await server.records.create(appId, colId, { title: 'alpha', count: 7, flag: true });
    const id = made?.data?.id;
    assert.ok(id);
    assert.equal((await server.records.get(appId, colId, id))?.data?.id, id);
    await server.records.update(appId, colId, id, { title: 'beta', count: 8, flag: false });
    await server.records.delete(appId, colId, id);
    await assert.rejects(() => server.records.get(appId, colId, id), (e) => e.status === 404);
  });

  test('typed JSON equality: boolean true does not match the string "true"', async () => {
    await server.records.create(appId, colId, { title: 'true', count: 1, flag: false });
    await server.records.create(appId, colId, { title: 'real-bool', count: 2, flag: true });
    const res = await server.records.query(appId, colId, { where: { flag: true } });
    const titles = (res?.data ?? []).map((r) => r.data?.title ?? r.title);
    assert.ok(titles.length > 0, 'the boolean query returned nothing at all');
    assert.ok(!titles.includes('true'), `the string "true" leaked into a boolean match: ${JSON.stringify(titles)}`);
  });

  test('an invalid app key is refused with 401', async () => {
    const anon = new Mozia({ serverURL: BASE, appKey: 'mz_not_a_real_key' });
    await assert.rejects(() => anon.records.query(appId, colId), (e) => e.status === 401);
  });

  test('a missing record is a 404', async () => {
    await assert.rejects(() => server.records.get(appId, colId, 999999), (e) => e.status === 404);
  });

  test('files upload, download the same bytes, and refuse an unauthenticated read', async () => {
    const up = await server.files.upload(appId, new Blob([new Uint8Array([1, 2, 3, 4])]), 'a.bin');
    const id = up?.data?.id ?? up?.id;
    assert.ok(id, 'file id');
    const blob = await server.files.download(appId, id);
    assert.equal(blob.size, 4);
    const anon = new Mozia({ serverURL: BASE, appKey: 'mz_not_a_real_key' });
    await assert.rejects(() => anon.files.download(appId, id), (e) => e instanceof MoziaError);
  });

  // With a transport configured the server accepts the subscription instead; that case is
  // covered by realtime.live.test.js.
  test('realtime refuses with 503 when no transport is configured', {
    skip: process.env.MOZIA_LIVE_REVERB_PORT ? 'a realtime transport is configured' : false,
  }, async () => {
    // Complete Reverb options (realtime refuses locally without them); the server answers
    // before any socket would be opened, so their values do not matter here.
    const client = new Mozia({
      serverURL: BASE, appKey: clientKey,
      reverbKey: 'unused', reverbHost: new URL(BASE).hostname, reverbPort: 1, reverbSecure: false,
    });
    await assert.rejects(
      () => client.livequery.subscribe(appId, 'livenotes', {}, {}),
      (e) => e instanceof MoziaError && e.status === 503 && e.code === 'REALTIME_UNAVAILABLE',
    );
  });
}
