// LIVE realtime: SDK livequery against a running Mozia Core 1.0 and a running Reverb over a
// real WebSocket. Nothing is mocked; an event counts only if it arrived over the socket.
//
// Skipped unless MOZIA_LIVE_URL and MOZIA_LIVE_REVERB_PORT are set, with the server queue
// worker running on the `realtime` queue. Run against a DISPOSABLE server only:
//   MOZIA_LIVE_URL=http://127.0.0.1:8133 MOZIA_LIVE_REVERB_PORT=8080 \
//   MOZIA_LIVE_REVERB_KEY=<reverb app key> npm run test:live
import test from 'node:test';
import assert from 'node:assert/strict';
import { Mozia, MoziaError } from '../../dist/index.js';
import { provision, signupWithLimiterWait, waitFor } from './provision.js';

const BASE = process.env.MOZIA_LIVE_URL;
const PORT = process.env.MOZIA_LIVE_REVERB_PORT;

if (!BASE || !PORT) {
  test('live realtime', { skip: 'MOZIA_LIVE_URL and MOZIA_LIVE_REVERB_PORT are not set' }, () => {});
} else {
  const realtime = {
    reverbKey: process.env.MOZIA_LIVE_REVERB_KEY ?? 'mozia',
    reverbHost: new URL(BASE).hostname,
    reverbPort: Number(PORT),
    reverbSecure: false,
  };
  let env, server, user;

  test('setup', async () => {
    env = await provision(BASE, {
      livenotes: { app_user_permissions: { create: true, read: true, update: true, delete: true } },
      sealed: { app_user_permissions: { read: false } },
    });
    server = new Mozia({ serverURL: BASE, appKey: env.restKey });
    const anon = new Mozia({ serverURL: BASE, appKey: env.clientKey, ...realtime });
    const res = await signupWithLimiterWait(anon, env.appId, {
      name: 'RT User', email: `rt${Date.now()}@example.com`,
      password: 'Password123!', passwordConfirmation: 'Password123!',
    });
    user = anon.withSession(res.data.session_token);
  });

  test('create, update and delete arrive over the socket as onEnter, onUpdate, onLeave', async () => {
    const seen = [];
    const errors = [];
    let ready = 0;
    const unsubscribe = await user.livequery.subscribe(env.appId, 'livenotes', {}, {
      onEnter: (r) => seen.push(['enter', r.id, r.data.label]),
      onUpdate: (r) => seen.push(['update', r.id, r.data.label]),
      onLeave: (r) => seen.push(['leave', r.id]),
      onError: (e) => errors.push(e),
      onReady: () => { ready += 1; },
    });
    try {
      // REST registration is not readiness: write only once the channel is joined.
      assert.ok(await waitFor(() => ready >= 1), `channel never joined: ${errors.map((e) => e.code)}`);
      const made = await user.records.create(env.appId, env.collections.livenotes, { label: 'a' }, {
        acl: { read: { public: true } },
      });
      const id = made.data.id;
      assert.ok(await waitFor(() => seen.some((e) => e[0] === 'enter' && e[1] === id)), `no create event: ${JSON.stringify(seen)} ${errors.map((e) => e.code)}`);

      await user.records.patch(env.appId, env.collections.livenotes, id, { label: 'b' });
      assert.ok(await waitFor(() => seen.some((e) => e[0] === 'update' && e[2] === 'b')), `no update event: ${JSON.stringify(seen)}`);

      await user.records.delete(env.appId, env.collections.livenotes, id);
      assert.ok(await waitFor(() => seen.some((e) => e[0] === 'leave' && e[1] === id)), `no delete event: ${JSON.stringify(seen)}`);
      assert.deepEqual(errors, []);
    } finally {
      await unsubscribe();
    }
  });

  test('a where clause filters what is delivered', async () => {
    const seen = [];
    let ready = false;
    const unsubscribe = await user.livequery.subscribe(env.appId, 'livenotes', { where: { label: 'match' } }, {
      onEnter: (r) => seen.push(r.data.label),
      onReady: () => { ready = true; },
    });
    try {
      assert.ok(await waitFor(() => ready), 'channel never joined');
      await user.records.create(env.appId, env.collections.livenotes, { label: 'other' });
      await user.records.create(env.appId, env.collections.livenotes, { label: 'match' });
      assert.ok(await waitFor(() => seen.includes('match')), 'matching create not delivered');
      await new Promise((r) => setTimeout(r, 1000));
      assert.deepEqual(seen, ['match']);
    } finally {
      await unsubscribe();
    }
  });

  test('after unsubscribe no further events arrive', async () => {
    const seen = [];
    let ready = false;
    const unsubscribe = await user.livequery.subscribe(env.appId, 'livenotes', {}, {
      onEnter: (r) => seen.push(r.id),
      onReady: () => { ready = true; },
    });
    assert.ok(await waitFor(() => ready), 'channel never joined');
    await unsubscribe();
    await user.records.create(env.appId, env.collections.livenotes, { label: 'late' });
    await new Promise((r) => setTimeout(r, 2500));
    assert.deepEqual(seen, []);
  });

  test('a collection closed to app users is refused with 404, and opens no socket', async () => {
    await assert.rejects(
      () => user.livequery.subscribe(env.appId, 'sealed'),
      (e) => e instanceof MoziaError && e.status === 404,
    );
  });

  test('a wrong WebSocket port is reported as REALTIME_TRANSPORT_UNAVAILABLE, not silence', async () => {
    const errors = [];
    const broken = new Mozia({ serverURL: BASE, appKey: env.clientKey, ...realtime, reverbPort: 1 })
      .withSession(user.config.sessionToken);
    const unsubscribe = await broken.livequery.subscribe(env.appId, 'livenotes', {}, { onError: (e) => errors.push(e) });
    try {
      assert.ok(
        await waitFor(() => errors.some((e) => e.code === 'REALTIME_TRANSPORT_UNAVAILABLE'), 40000),
        `no transport error: ${errors.map((e) => e.code)}`,
      );
    } finally {
      await unsubscribe();
    }
  });

  test('a server-side write reaches an app-user subscriber', async () => {
    const seen = [];
    let ready = false;
    const unsubscribe = await user.livequery.subscribe(env.appId, 'livenotes', { where: { label: 'from-server' } }, {
      onEnter: (r) => seen.push(r.id),
      onReady: () => { ready = true; },
    });
    try {
      assert.ok(await waitFor(() => ready), 'channel never joined');
      const made = await server.records.create(env.appId, env.collections.livenotes, { label: 'from-server' }, {
        acl: { read: { public: true } },
      });
      assert.ok(await waitFor(() => seen.includes(made.data.id)), 'server write not delivered');
    } finally {
      await unsubscribe();
    }
  });

  // Needs the harness to stop and restart the WebSocket server, so it is opt-in:
  // MOZIA_LIVE_REVERB_STOP / MOZIA_LIVE_REVERB_START are shell commands that do that.
  const stop = process.env.MOZIA_LIVE_REVERB_STOP;
  const start = process.env.MOZIA_LIVE_REVERB_START;
  test('a WebSocket outage is reported, then readiness and delivery return on recovery', {
    skip: stop && start ? false : 'MOZIA_LIVE_REVERB_STOP / MOZIA_LIVE_REVERB_START are not set',
    timeout: 120000,
  }, async () => {
    const { execSync } = await import('node:child_process');
    const seen = [];
    const errors = [];
    let ready = 0;
    const unsubscribe = await user.livequery.subscribe(env.appId, 'livenotes', { where: { label: 'after-recovery' } }, {
      onEnter: (r) => seen.push(r.id),
      onError: (e) => errors.push(e.code),
      onReady: () => { ready += 1; },
    });
    try {
      assert.ok(await waitFor(() => ready === 1), 'first join');
      execSync(stop, { stdio: 'ignore' });
      assert.ok(await waitFor(() => errors.includes('REALTIME_TRANSPORT_UNAVAILABLE'), 45000), `outage not reported: ${errors}`);
      execSync(start, { stdio: 'ignore' });
      assert.ok(await waitFor(() => ready === 2, 60000), `no re-join after recovery (ready=${ready}, errors=${errors})`);
      const made = await user.records.create(env.appId, env.collections.livenotes, { label: 'after-recovery' }, {
        acl: { read: { public: true } },
      });
      assert.ok(await waitFor(() => seen.includes(made.data.id)), 'no delivery after recovery');
      assert.deepEqual(errors, ['REALTIME_TRANSPORT_UNAVAILABLE'], 'only the outage was reported');
    } finally {
      await unsubscribe();
    }
  });
}
