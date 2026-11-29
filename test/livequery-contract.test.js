// Deterministic tests of livequery's REST and channel handling against Core RC1's
// RealtimeController and BroadcastAuthController. pusher-js is replaced by an in-process
// fake (node --experimental-test-module-mocks) and fetch is replaced; no socket is opened.
//
// These prove what the SDK sends and how it reacts to each server answer. They do NOT
// prove that events are delivered by a real WebSocket server -- see test/live/.
import test, { beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';

class FakeChannel {
  handlers = {};
  bind(event, fn) { (this.handlers[event] ??= []).push(fn); }
  unbind_all() { this.handlers = {}; }
  emit(event, data) { for (const fn of this.handlers[event] ?? []) fn(data); }
}

class FakePusher {
  static last;
  constructor(key, options) {
    this.key = key;
    this.options = options;
    this.channels = {};
    this.disconnected = false;
    this.connection = new FakeChannel();
    FakePusher.last = this;
  }
  subscribe(name) { return (this.channels[name] ??= new FakeChannel()); }
  unsubscribe(name) { delete this.channels[name]; }
  disconnect() { this.disconnected = true; }
}

let pusherModule = mock.module('pusher-js', { defaultExport: FakePusher });
const { Mozia, MoziaError } = await import('../dist/index.js');

const APP = 7;
const CHANNEL = 'private-mozia.rt.0123456789abcdef';
let calls;

function server({ heartbeat = { status: 200, body: { success: true, data: { active: true } } } } = {}) {
  calls = [];
  globalThis.fetch = async (url, init) => {
    const path = new URL(String(url)).pathname;
    calls.push({ path, init, body: init?.body ? JSON.parse(init.body) : undefined });
    const reply = (status, body) => ({
      ok: status >= 200 && status < 300, status, headers: { get: () => null }, json: async () => body,
    });
    if (path.endsWith('/realtime/subscribe')) {
      return reply(201, { success: true, data: { subscription_id: 'sub_1', channel: CHANNEL, collection: 'notes' } });
    }
    if (path.endsWith('/realtime/heartbeat')) return reply(heartbeat.status, heartbeat.body);
    if (path.endsWith('/realtime/unsubscribe')) return reply(200, { success: true, data: { message: 'Unsubscribed successfully.' } });
    return reply(404, { success: false, message: 'Not found.' });
  };
}

// Every test runs on mocked timers: a real 60-second heartbeat left behind by a failing
// assertion would otherwise keep the test process alive indefinitely.
beforeEach((t) => t.mock.timers.enable({ apis: ['setInterval'] }));

// Realtime takes its Reverb options explicitly (no invented key or port), so every client
// here carries a complete set; the tests that need otherwise override it.
const REVERB = { reverbKey: 'rk-test', reverbHost: 'ws.mozia.test', reverbPort: 8080, reverbSecure: false };
const client = (over = {}) => new Mozia({ serverURL: 'https://mozia.test', appKey: 'mz_js_key', ...REVERB, ...over }).withSession('tok');

test('livequery is exposed on the client', () => {
  assert.equal(typeof client().livequery.subscribe, 'function');
});

test('subscribe registers over REST with the connection id, then joins the returned channel', async () => {
  server();
  const unsubscribe = await client().livequery.subscribe(APP, 'notes', { where: { done: false }, order: '-created_at' });
  const sub = calls[0];
  assert.equal(sub.path, '/api/apps/7/realtime/subscribe');
  assert.deepEqual(sub.body, { collection: 'notes', where: { done: false }, order: '-created_at' });
  const connectionId = sub.init.headers['X-Connection-Id'];
  assert.ok(connectionId);
  assert.equal(sub.init.headers['X-Mozia-Session-Token'], 'tok');

  const pusher = FakePusher.last;
  assert.ok(pusher.channels[CHANNEL], 'the SDK must join the opaque channel the server returned');
  assert.equal(pusher.options.authEndpoint, 'https://mozia.test/api/apps/7/broadcasting/auth');
  assert.equal(pusher.options.auth.headers['X-Connection-Id'], connectionId,
    'channel auth is bound to the same connection that subscribed');
  assert.equal(pusher.options.auth.headers['X-Mozia-Session-Token'], 'tok');
  await unsubscribe();
});

test('realtime options passed to the client reach the WebSocket connection', async () => {
  server();
  const unsubscribe = await client({ reverbKey: 'rk', reverbHost: 'ws.mozia.test', reverbPort: 8443, reverbSecure: true })
    .livequery.subscribe(APP, 'notes');
  const o = FakePusher.last.options;
  assert.equal(FakePusher.last.key, 'rk');
  assert.equal(o.wsHost, 'ws.mozia.test');
  assert.equal(o.wsPort, 8443);
  assert.equal(o.forceTLS, true);
  await unsubscribe();
});

test('server events map to onEnter, onUpdate and onLeave', async () => {
  server();
  const seen = [];
  const unsubscribe = await client().livequery.subscribe(APP, 'notes', {}, {
    onEnter: (r) => seen.push(['enter', r.id, r.data.label]),
    onUpdate: (r) => seen.push(['update', r.id, r.data.label]),
    onLeave: (r) => seen.push(['leave', r.id]),
  });
  const ch = FakePusher.last.channels[CHANNEL];
  const record = (label) => ({ id: 4, data: { label }, created_at: 't', updated_at: 't' });
  ch.emit('record.created', { subscription_id: 'sub_1', type: 'record.created', collection_id: 2, record: record('a'), timestamp: 't' });
  ch.emit('record.updated', { subscription_id: 'sub_1', type: 'record.updated', collection_id: 2, record: record('b'), timestamp: 't' });
  ch.emit('record.removed', { subscription_id: 'sub_1', type: 'record.removed', collection_id: 2, record: { id: 4 }, timestamp: 't' });
  ch.emit('record.deleted', { subscription_id: 'sub_1', type: 'record.deleted', collection_id: 2, record: { id: 5 }, timestamp: 't' });
  assert.deepEqual(seen, [['enter', 4, 'a'], ['update', 4, 'b'], ['leave', 4], ['leave', 5]]);
  await unsubscribe();
});

// Core 1.1.2 (SDK-0 contract T13): realtime carries the read-filtered stored shape, so a
// record whose fields are all hidden, or whose keys are 0..n-1, arrives with list data.
test('list-shaped realtime data reaches the callbacks as an object', async () => {
  server();
  const seen = [];
  const unsubscribe = await client().livequery.subscribe(APP, 'notes', {}, {
    onEnter: (r) => seen.push(['enter', r.id, r.data]),
    onUpdate: (r) => seen.push(['update', r.id, r.data]),
    onLeave: (r) => seen.push(['leave', r.id, r.data]),
  });
  const ch = FakePusher.last.channels[CHANNEL];
  const event = (type, record) => ({ subscription_id: 'sub_1', type, collection_id: 2, record, timestamp: 't' });
  ch.emit('record.created', event('record.created', { id: 4, data: [], created_at: 't', updated_at: 't' }));
  ch.emit('record.updated', event('record.updated', { id: 4, data: ['a', 'b'], created_at: 't', updated_at: 't' }));
  ch.emit('record.updated', event('record.updated', { id: 4, data: { tags: [] }, created_at: 't', updated_at: 't' }));
  ch.emit('record.removed', event('record.removed', { id: 4 }));
  assert.deepEqual(seen, [
    ['enter', 4, {}],
    ['update', 4, { 0: 'a', 1: 'b' }],
    ['update', 4, { tags: [] }],
    ['leave', 4, {}],
  ]);
  await unsubscribe();
});

// SDK-0 contract T18: Core's timestamp columns are nullable (rows imported outside the API).
test('null realtime timestamps reach the callbacks as the empty string', async () => {
  server();
  const seen = [];
  const unsubscribe = await client().livequery.subscribe(APP, 'notes', {}, {
    onEnter: (r) => seen.push([r.id, r.created_at, r.updated_at]),
  });
  FakePusher.last.channels[CHANNEL].emit('record.created', {
    subscription_id: 'sub_1', type: 'record.created', collection_id: 2,
    record: { id: 4, data: { label: 'a' }, created_at: null, updated_at: null }, timestamp: 't',
  });
  assert.deepEqual(seen, [[4, '', '']]);
  await unsubscribe();
});

test('onReady fires when the channel is joined, and again when it is re-joined after an outage', async () => {
  server();
  let ready = 0;
  const errors = [];
  const unsubscribe = await client().livequery.subscribe(APP, 'notes', {}, {
    onReady: () => { ready += 1; },
    onError: (e) => errors.push(e.code),
  });
  assert.equal(ready, 0, 'REST registration alone is not readiness');
  const ch = FakePusher.last.channels[CHANNEL];
  ch.emit('pusher:subscription_succeeded', {});
  assert.equal(ready, 1);

  // pusher-js re-subscribes on every `connected`, so a recovery re-emits the success event.
  FakePusher.last.connection.emit('state_change', { previous: 'connected', current: 'unavailable' });
  FakePusher.last.connection.emit('state_change', { previous: 'unavailable', current: 'connected' });
  ch.emit('pusher:subscription_succeeded', {});
  assert.equal(ready, 2);
  assert.deepEqual(errors, ['REALTIME_TRANSPORT_UNAVAILABLE']);
  await unsubscribe();
});

test('a refused subscribe rejects with the server status, and opens no socket', async () => {
  FakePusher.last = undefined;
  globalThis.fetch = async () => ({
    ok: false, status: 503, headers: { get: () => null },
    json: async () => ({ success: false, message: 'Realtime is not available on this deployment.', code: 'REALTIME_UNAVAILABLE' }),
  });
  await assert.rejects(
    () => client().livequery.subscribe(APP, 'notes'),
    (e) => e instanceof MoziaError && e.status === 503 && e.code === 'REALTIME_UNAVAILABLE',
  );
  assert.equal(FakePusher.last, undefined);
});

test('a channel authorization failure is reported and stops the connection', async () => {
  server();
  const errors = [];
  const unsubscribe = await client().livequery.subscribe(APP, 'notes', {}, { onError: (e) => errors.push(e) });
  FakePusher.last.channels[CHANNEL].emit('pusher:subscription_error', { type: 'AuthError', status: 403 });
  assert.equal(errors[0].code, 'FORBIDDEN');
  assert.equal(FakePusher.last.disconnected, true);
  await unsubscribe();
});

test('an unreachable WebSocket server is reported once, not silently ignored', async () => {
  server();
  const errors = [];
  const unsubscribe = await client().livequery.subscribe(APP, 'notes', {}, { onError: (e) => errors.push(e) });
  const conn = FakePusher.last.connection;
  conn.emit('state_change', { previous: 'connecting', current: 'unavailable' });
  conn.emit('state_change', { previous: 'unavailable', current: 'connecting' });
  conn.emit('state_change', { previous: 'connecting', current: 'unavailable' });
  conn.emit('state_change', { previous: 'unavailable', current: 'unavailable' });
  assert.equal(errors.length, 2, 'one report per outage, none while still unavailable');
  assert.equal(errors[0].code, 'REALTIME_TRANSPORT_UNAVAILABLE');
  conn.emit('state_change', { previous: 'connecting', current: 'connected' });
  assert.equal(errors.length, 2);
  await unsubscribe();
});

test('a heartbeat answering active=false reports the expiry and stops', async (t) => {
  server({ heartbeat: { status: 200, body: { success: true, data: { message: 'Connection not found or expired.', active: false } } } });
  const errors = [];
  const unsubscribe = await client().livequery.subscribe(APP, 'notes', {}, { onError: (e) => errors.push(e) });
  t.mock.timers.tick(60_000);
  await new Promise((r) => setImmediate(r));
  assert.equal(calls.filter((c) => c.path.endsWith('/heartbeat')).length, 1);
  assert.equal(errors.length, 1);
  assert.equal(errors[0].code, 'REALTIME_SUBSCRIPTION_EXPIRED');
  assert.equal(FakePusher.last.disconnected, true);

  t.mock.timers.tick(60_000);
  await new Promise((r) => setImmediate(r));
  assert.equal(calls.filter((c) => c.path.endsWith('/heartbeat')).length, 1, 'no heartbeat after expiry');
  await unsubscribe();
});

test('a healthy heartbeat is silent and keeps beating with the same connection id', async (t) => {
  server();
  const errors = [];
  const unsubscribe = await client().livequery.subscribe(APP, 'notes', {}, { onError: (e) => errors.push(e) });
  const connectionId = calls[0].init.headers['X-Connection-Id'];
  t.mock.timers.tick(120_000);
  await new Promise((r) => setImmediate(r));
  const beats = calls.filter((c) => c.path.endsWith('/heartbeat'));
  assert.equal(beats.length, 2);
  assert.ok(beats.every((b) => b.init.headers['X-Connection-Id'] === connectionId));
  assert.equal(errors.length, 0);
  await unsubscribe();
});

test('a 401 heartbeat is reported and no further heartbeats are sent', async (t) => {
  server({ heartbeat: { status: 401, body: { success: false, message: 'Unauthenticated.', code: 'UNAUTHENTICATED' } } });
  const errors = [];
  const unsubscribe = await client().livequery.subscribe(APP, 'notes', {}, { onError: (e) => errors.push(e) });
  t.mock.timers.tick(60_000);
  await new Promise((r) => setImmediate(r));
  t.mock.timers.tick(60_000);
  await new Promise((r) => setImmediate(r));
  assert.equal(errors.length, 1);
  assert.equal(errors[0].status, 401);
  assert.equal(calls.filter((c) => c.path.endsWith('/heartbeat')).length, 1);
  await unsubscribe();
});

test('unsubscribe leaves the channel, disconnects, and releases the subscription over REST', async (t) => {
  server();
  const unsubscribe = await client().livequery.subscribe(APP, 'notes');
  const pusher = FakePusher.last;
  const connectionId = calls[0].init.headers['X-Connection-Id'];
  await unsubscribe();
  assert.equal(pusher.channels[CHANNEL], undefined);
  assert.equal(pusher.disconnected, true);
  const release = calls.at(-1);
  assert.equal(release.path, '/api/apps/7/realtime/unsubscribe');
  assert.deepEqual(release.body, { collection: 'notes', subscription_id: 'sub_1' });
  assert.equal(release.init.headers['X-Connection-Id'], connectionId);

  t.mock.timers.tick(180_000);
  await new Promise((r) => setImmediate(r));
  assert.equal(calls.filter((c) => c.path.endsWith('/heartbeat')).length, 0, 'no heartbeat after unsubscribe');
});

test('subscribe without explicit Reverb options fails locally, before any request or socket', async () => {
  for (const missing of ['reverbKey', 'reverbHost', 'reverbPort', 'reverbSecure']) {
    server();
    FakePusher.last = undefined;
    await assert.rejects(
      () => client({ [missing]: undefined }).livequery.subscribe(APP, 'notes'),
      (e) => e instanceof MoziaError && e.status === 0 && e.code === 'REALTIME_NOT_CONFIGURED'
        && e.message.includes(missing),
    );
    assert.equal(calls.length, 0, `no REST subscribe when ${missing} is missing`);
    assert.equal(FakePusher.last, undefined, `no socket when ${missing} is missing`);
  }
});

test('no key or port is invented: the socket uses exactly the options given', async () => {
  server();
  const unsubscribe = await client({ serverURL: 'https://api.mozia.test', reverbKey: 'k2', reverbHost: 'rt.mozia.test', reverbPort: 6002, reverbSecure: false })
    .livequery.subscribe(APP, 'notes');
  const o = FakePusher.last.options;
  assert.equal(FakePusher.last.key, 'k2');
  assert.equal(o.wsHost, 'rt.mozia.test');
  assert.equal(o.wsPort, 6002);
  assert.equal(o.forceTLS, false);
  await unsubscribe();
});

test('a non-integer app id is refused locally, before any request or socket', async () => {
  server();
  FakePusher.last = undefined;
  await assert.rejects(
    () => client().livequery.subscribe('my-app', 'notes'),
    (e) => e instanceof MoziaError && e.status === 0 && e.code === 'INVALID_ARGUMENT',
  );
  assert.equal(calls.length, 0);
  assert.equal(FakePusher.last, undefined);
});

// How `import('pusher-js')` resolves depends on the runtime and the bundler. The SDK must
// find the constructor in each shape that ships:
// - default export is the constructor: Node's ESM import of the CommonJS build, browser
//   bundlers;
// - default export is `{ Pusher }`: the React Native build since pusher-js 8.5.0
//   (`module.exports.Pusher = …`) through Metro's interop. `^8.4.0` installs 8.6.0, and
//   taking `.default` there made every React Native subscribe throw
//   "constructor is not callable";
// - only a named `Pusher` export;
// - default export is `{ default: Pusher }` (CommonJS `__esModule` interop).
const SHAPES = {
  'default export is the constructor': { defaultExport: FakePusher },
  'default export is { Pusher } (React Native build, pusher-js 8.5+)': { defaultExport: { Pusher: FakePusher } },
  'only a named Pusher export': { namedExports: { Pusher: FakePusher } },
  'default export is { default: Pusher } (CommonJS __esModule interop)': { defaultExport: { __esModule: true, default: FakePusher } },
};

async function withPusherModule(shape, fn) {
  pusherModule.restore();
  pusherModule = mock.module('pusher-js', shape);
  try {
    await fn();
  } finally {
    pusherModule.restore();
    pusherModule = mock.module('pusher-js', { defaultExport: FakePusher });
  }
}

for (const [name, shape] of Object.entries(SHAPES)) {
  test(`pusher-js module shape: ${name}`, async () => {
    await withPusherModule(shape, async () => {
      server();
      FakePusher.last = undefined;
      const unsubscribe = await client().livequery.subscribe(APP, 'notes');
      assert.ok(FakePusher.last instanceof FakePusher, 'the socket must be created with the pusher-js constructor');
      assert.equal(FakePusher.last.key, 'rk-test');
      assert.ok(FakePusher.last.channels[CHANNEL]);
      await unsubscribe();
    });
  });
}

test('pusher-js without a usable constructor is a typed error, before any request or socket', async () => {
  await withPusherModule({ defaultExport: { notPusher: true }, namedExports: { version: '0' } }, async () => {
    server();
    FakePusher.last = undefined;
    await assert.rejects(
      () => client().livequery.subscribe(APP, 'notes'),
      (e) => e instanceof MoziaError && e.status === 0 && e.code === 'REALTIME_CLIENT_UNAVAILABLE'
        && /pusher-js/.test(e.message),
    );
    assert.equal(calls.length, 0, 'no REST subscription may be left behind');
    assert.equal(FakePusher.last, undefined);
  });
});
