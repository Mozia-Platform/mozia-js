// Runs in the browser page served by test/browser/live.mjs, against a real, disposable Mozia
// Core on another origin. Each check is recorded, never thrown, and the whole list is POSTed
// back to the page origin at the end.
const cfg = JSON.parse(decodeURIComponent(location.hash.slice(1)));
const checks = [];
const ok = (name, pass, info = '') => checks.push({ name, pass: !!pass, info: String(info).slice(0, 300) });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 10_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (f()) return true;
    await wait(50);
  }
  return f();
};

async function rejection(promise) {
  try {
    await promise;
    return null;
  } catch (e) {
    return e;
  }
}

async function run() {
  ok('runs in a browser, not Node', typeof window === 'object' && typeof process === 'undefined', navigator.userAgent);

  let sdk;
  try {
    sdk = await import('@mozia/js');
  } catch (e) {
    ok('dist/index.js loads as a native ES module', false, `${e?.name}: ${e?.message}`);
    return;
  }
  const { Mozia, MoziaError } = sdk;
  ok('dist/index.js loads as a native ES module', typeof Mozia === 'function' && typeof MoziaError === 'function');

  const realtime = { reverbKey: cfg.reverbKey, reverbHost: cfg.reverbHost, reverbPort: cfg.reverbPort, reverbSecure: false };
  const anon = new Mozia({ serverURL: cfg.base, appKey: cfg.clientKey, ...realtime });

  // Core allows 10 app signups a minute per IP and the live suites may have used them: wait
  // out the window once on a 429 (Core sends no Retry-After), as test/live/provision.js does.
  const email = `browser${Date.now()}@example.com`;
  const params = { name: 'Browser User', email, password: 'Password123!', passwordConfirmation: 'Password123!' };
  const attempt = () => anon.auth.signup(cfg.appId, params).then((value) => ({ value }), (error) => ({ error }));
  let signup = await attempt();
  if (signup.error instanceof MoziaError && signup.error.status === 429) {
    await wait(61_000);
    signup = await attempt();
  }
  const su = signup.value;
  const se = signup.error;
  ok('auth.signup cross-origin (preflighted JSON) returns a session', su?.data?.session_token,
    se ? `${se.status} ${se.code} ${se.message}` : '');
  if (!su?.data?.session_token) return;

  const li = await anon.auth.login(cfg.appId, { email, password: 'Password123!' });
  ok('auth.login returns a session', li?.data?.session_token);
  const user = anon.withSession(li.data.session_token);

  const me = await user.auth.me(cfg.appId);
  const meEmail = me?.data?.user?.email ?? me?.data?.email;
  ok('auth.me with the session header', meEmail === email, meEmail);

  const bad = await rejection(anon.auth.login(cfg.appId, { email, password: 'wrong-password' }));
  ok('a wrong password is MoziaError 422 VALIDATION_ERROR', bad instanceof MoziaError && bad.status === 422 && bad.code === 'VALIDATION_ERROR',
    `${bad?.status} ${bad?.code}`);

  const badKey = await rejection(new Mozia({ serverURL: cfg.base, appKey: 'mz_not_a_real_key' }).records.query(cfg.appId, cfg.coll, {}));
  ok('an unknown app key is 401 UNAUTHENTICATED', badKey instanceof MoziaError && badKey.status === 401 && badKey.code === 'UNAUTHENTICATED',
    `${badKey?.status} ${badKey?.code}`);

  const events = [];
  const errors = [];
  let ready = 0;
  const unsubscribe = await user.livequery.subscribe(cfg.appId, cfg.collName, {}, {
    onEnter: (r) => events.push(['enter', r.id]),
    onUpdate: (r) => events.push(['update', r.id, r.data?.n]),
    onLeave: (r) => events.push(['leave', r.id]),
    onError: (e) => errors.push(e?.code),
    onReady: () => { ready += 1; },
  });
  ok('livequery joins its channel over a cross-origin browser WebSocket (onReady)', await until(() => ready >= 1, 15_000),
    `ready=${ready} errors=${errors}`);

  const title = `عربي & a+b = c?#/% ${Date.now()}`;
  const made = await user.records.create(cfg.appId, cfg.coll, { title, n: 3 }, { acl: { read: { public: true } } });
  const rid = made?.data?.id;
  ok('records.create', rid, JSON.stringify(made?.data)?.slice(0, 120));
  ok('record.created arrives over the socket as onEnter', await until(() => events.some(([k, id]) => k === 'enter' && id === rid)),
    JSON.stringify(events));

  const q = await user.records.query(cfg.appId, cfg.coll, { where: { title }, limit: 5, includeTotal: true });
  ok('records.query by an Arabic value with & + = ? # / % finds exactly that record',
    q?.data?.length === 1 && q.data[0].id === rid && q.meta?.total === 1, `len=${q?.data?.length} total=${q?.meta?.total}`);

  await user.records.patch(cfg.appId, cfg.coll, rid, { n: 4 });
  ok('record.updated arrives over the socket as onUpdate', await until(() => events.some(([k, id, n]) => k === 'update' && id === rid && n === 4)),
    JSON.stringify(events));

  const text = `hello from a browser ✓ ${Date.now()}`;
  const up = await user.files.upload(cfg.appId, new Blob([text], { type: 'text/plain' }), 'browser note.txt');
  const fid = up?.data?.id;
  ok('files.upload of a Blob (browser FormData, multipart)', fid, JSON.stringify(up?.data)?.slice(0, 120));
  const dl = await user.files.download(cfg.appId, fid);
  const got = dl instanceof Blob ? await dl.text() : null;
  ok('files.download returns a Blob with the same bytes', got === text, `${dl?.constructor?.name} ${got?.length}`);
  const missing = await rejection(user.files.download(cfg.appId, 999_999_999));
  ok('a missing file is 404 NOT_FOUND with the server message',
    missing instanceof MoziaError && missing.status === 404 && missing.code === 'NOT_FOUND' && !!missing.message,
    `${missing?.status} ${missing?.code} ${missing?.message}`);

  await user.records.delete(cfg.appId, cfg.coll, rid);
  ok('record.deleted arrives over the socket as onLeave', await until(() => events.some(([k, id]) => k === 'leave' && id === rid)),
    JSON.stringify(events));
  ok('no realtime errors were reported', errors.length === 0, JSON.stringify(errors));

  await unsubscribe();
  const before = events.length;
  await user.records.create(cfg.appId, cfg.coll, { title: 'after unsubscribe', n: 0 }, { acl: { read: { public: true } } });
  await wait(1_500);
  ok('no events after unsubscribe', events.length === before, `${before} -> ${events.length}`);

  // Local refusals: count fetches to prove nothing is sent.
  let sent = 0;
  const realFetch = window.fetch;
  window.fetch = (...a) => { sent += 1; return realFetch(...a); };
  try {
    for (const [name, call, code] of [
      ['push.send', () => user.push.send(cfg.appId, { title: 't', body: 'b' }), 'CLIENT_UNSUPPORTED'],
      ['functions.invoke', () => user.functions.invoke(cfg.appId, 'fn', {}), 'CLIENT_UNSUPPORTED'],
      ['records.query with a slug app id', () => user.records.query('my-app', cfg.coll, {}), 'INVALID_ARGUMENT'],
    ]) {
      const e = await rejection(call());
      ok(`${name} rejects locally with ${code}`, e instanceof MoziaError && e.code === code && e.status === 0, `${e?.code} ${e?.status}`);
    }
  } finally {
    window.fetch = realFetch;
  }
  ok('the local refusals sent no request', sent === 0, sent);

  await user.auth.logout(cfg.appId);
  const gone = await rejection(user.auth.me(cfg.appId));
  ok('logout revokes the session (401)', gone instanceof MoziaError && gone.status === 401, `${gone?.status} ${gone?.code}`);
}

try {
  await run();
} catch (e) {
  ok('no uncaught error', false, `${e?.name} ${e?.status ?? ''} ${e?.code ?? ''} ${e?.message}`);
}
await fetch('/__results', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ userAgent: navigator.userAgent, checks }),
});
document.body.textContent = 'done';
