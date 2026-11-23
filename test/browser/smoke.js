// Runs in the browser page served by test/browser/run.mjs. Each check is recorded, never
// thrown, and the whole list is POSTed back to the page origin at the end.
const cfg = JSON.parse(decodeURIComponent(location.hash.slice(1)));
const checks = [];
const expectedRequests = [];
const ok = (name, pass, info = '') => checks.push({ name, pass: !!pass, info: String(info).slice(0, 300) });
const expect = (method, path) => expectedRequests.push(`${method} ${path}`);
const app = `/api/apps/${cfg.app}`;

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
  const { Mozia, MoziaError, appPath } = sdk;
  ok('dist/index.js loads as a native ES module', typeof Mozia === 'function' && typeof MoziaError === 'function' && typeof appPath === 'function');

  const anon = new Mozia({ serverURL: cfg.apiBase, appKey: cfg.key });

  // JSON request with the app key header, cross-origin (preflighted).
  expect('POST', `${app}/auth/login`);
  const login = await anon.auth.login(cfg.app, { email: 'browser@example.com', password: 'Password123!' });
  ok('auth.login: JSON body and app key accepted cross-origin', login?.data?.session_token === 'session-browser-smoke',
    JSON.stringify(login?.echo));
  ok('auth.login sent Content-Type application/json and Accept application/json',
    login?.echo?.contentType === 'application/json' && login?.echo?.accept === 'application/json', JSON.stringify(login?.echo));

  expect('POST', `${app}/auth/login`);
  const bad = await rejection(anon.auth.login(cfg.app, { email: 'browser@example.com', password: 'wrong' }));
  ok('a 422 becomes MoziaError VALIDATION_ERROR with field errors',
    bad instanceof MoziaError && bad.status === 422 && bad.code === 'VALIDATION_ERROR' && Array.isArray(bad.errors?.email),
    `${bad?.status} ${bad?.code}`);

  const user = anon.withSession(login.data.session_token);
  expect('GET', `${app}/auth/me`);
  const me = await user.auth.me(cfg.app);
  ok('withSession sends X-Mozia-Session-Token', me?.echo?.session === 'session-browser-smoke', JSON.stringify(me?.echo));

  // Query string: where (JSON) with Arabic and URL-reserved characters survives the browser's URL handling.
  const title = 'مرحبا & a+b = c?#/% ✓';
  expect('GET', `${app}/collections/11/records`);
  const page = await user.records.query(cfg.app, 11, { where: { title }, order: '-created_at', limit: 5, includeTotal: false });
  const q = page?.meta?.query ?? {};
  ok('records.query: where/order/limit/includeTotal arrive intact',
    q.where === JSON.stringify({ title }) && q.order === '-created_at' && q.limit === '5' && q.includeTotal === 'false',
    JSON.stringify(q));

  expect('POST', `${app}/collections/11/records`);
  const created = await user.records.create(cfg.app, 11, { title, n: 3 }, { acl: { read: { public: true } } });
  ok('records.create: 201 with JSON body', created?.data?.id === 21 && created?.data?.data?.title === title, JSON.stringify(created?.data));

  // Multipart upload: a Blob plus the ACL as a JSON field; fetch must set the boundary itself.
  const bytes = new Uint8Array([0x68, 0x69, 0x20, 0xe2, 0x9c, 0x93, 0x00, 0xff]);
  const acl = { read: { app_users: [3] } };
  expect('POST', `${app}/files`);
  const up = await user.files.upload(cfg.app, new Blob([bytes], { type: 'application/octet-stream' }), 'browser note.txt', { acl });
  const rec = up?.received ?? {};
  ok('files.upload: multipart with a browser-generated boundary', /^multipart\/form-data; boundary=/.test(rec.contentType ?? ''), rec.contentType);
  ok('files.upload: the Blob bytes arrive unchanged', rec.fileBytesHex === Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join(''), rec.fileBytesHex);
  ok('files.upload: filename and ACL field arrive', up?.data?.original_name === 'browser note.txt' && rec.acl === JSON.stringify(acl), `${up?.data?.original_name} ${rec.acl}`);

  expect('GET', `${app}/files/31`);
  const blob = await user.files.download(cfg.app, 31);
  const text = blob instanceof Blob ? await blob.text() : null;
  ok('files.download returns a Blob with the server bytes', text === 'bytes from the stand-in ✓ \u0000ÿ', `${blob?.constructor?.name} ${blob?.size}`);

  expect('GET', `${app}/files/404`);
  const missing = await rejection(user.files.download(cfg.app, 404));
  ok('files.download error keeps the server message (asks for JSON first)',
    missing instanceof MoziaError && missing.status === 404 && missing.code === 'NOT_FOUND' && missing.message === 'Resource not found.',
    `${missing?.status} ${missing?.code} ${missing?.message}`);

  const via = (mode, extra = {}) => new Mozia({ serverURL: `${cfg.apiBase}/mode/${mode}`, appKey: cfg.key, ...extra });

  expect('GET', `/mode/html502${app}/auth/me`);
  const e502 = await rejection(via('html502').auth.me(cfg.app));
  ok('an HTML 502 becomes MoziaError with the fallback message', e502 instanceof MoziaError && e502.status === 502 && e502.message === 'Request failed: 502',
    `${e502?.status} ${e502?.code} ${e502?.message}`);

  expect('GET', `/mode/null-body-500${app}/auth/me`);
  const e500 = await rejection(via('null-body-500').auth.me(cfg.app));
  ok('a JSON null error body becomes SERVER_ERROR, not a TypeError', e500 instanceof MoziaError && e500.status === 500 && e500.code === 'SERVER_ERROR',
    `${e500?.name} ${e500?.status} ${e500?.code}`);

  // Retry-After is not a CORS-safelisted response header and Core exposes none, so a browser
  // page on another origin cannot read it: retryAfter stays undefined. Same-origin it can.
  expect('GET', `/mode/429${app}/auth/me`);
  const e429 = await rejection(via('429').auth.me(cfg.app));
  ok('cross-origin 429: RATE_LIMIT, Retry-After hidden by CORS (retryAfter undefined)',
    e429 instanceof MoziaError && e429.code === 'RATE_LIMIT' && e429.retryAfter === undefined, `${e429?.code} ${e429?.retryAfter}`);
  const same429 = await rejection(new Mozia({ serverURL: `${location.origin}/mode/429`, appKey: cfg.key }).auth.me(cfg.app));
  ok('same-origin 429: retryAfter read from Retry-After (7 s)', same429 instanceof MoziaError && same429.code === 'RATE_LIMIT' && same429.retryAfter === 7,
    `${same429?.code} ${same429?.retryAfter}`);

  expect('GET', `/mode/not-json-200${app}/auth/me`);
  const notJson = await rejection(via('not-json-200').auth.me(cfg.app));
  ok('a 2xx that is not JSON becomes INVALID_RESPONSE', notJson instanceof MoziaError && notJson.code === 'INVALID_RESPONSE', `${notJson?.code}`);

  expect('GET', `/mode/slow${app}/auth/me`);
  const started = performance.now();
  const late = await rejection(via('slow', { timeoutMs: 300 }).auth.me(cfg.app));
  const took = Math.round(performance.now() - started);
  ok('timeoutMs aborts through the browser AbortController (TIMEOUT, status 0)',
    late instanceof MoziaError && late.code === 'TIMEOUT' && late.status === 0 && took < 2_500, `${late?.code} after ${took} ms`);

  const down = await rejection(new Mozia({ serverURL: cfg.deadBase, appKey: cfg.key }).auth.me(cfg.app));
  ok('a refused connection becomes NETWORK_ERROR (status 0) with the browser error as cause',
    down instanceof MoziaError && down.code === 'NETWORK_ERROR' && down.status === 0 && down.cause instanceof TypeError,
    `${down?.code}: ${down?.message}`);

  // Local refusals: no request may reach the API for any of these.
  for (const [name, call, code] of [
    ['push.send', () => user.push.send(cfg.app, { title: 't', body: 'b' }), 'CLIENT_UNSUPPORTED'],
    ['functions.invoke', () => user.functions.invoke(cfg.app, 'fn', {}), 'CLIENT_UNSUPPORTED'],
    ['records.query with a slug app id', () => user.records.query('my-app', 11), 'INVALID_ARGUMENT'],
    ['records.get with a path-like id', () => user.records.get(cfg.app, 11, '1/../9'), 'INVALID_ARGUMENT'],
    ['livequery.subscribe without Reverb options', () => user.livequery.subscribe(cfg.app, 'notes', {}, {}), 'REALTIME_NOT_CONFIGURED'],
  ]) {
    const e = await rejection(call());
    ok(`${name} rejects locally with ${code}`, e instanceof MoziaError && e.code === code && e.status === 0, `${e?.code} ${e?.status}`);
  }
}

try {
  await run();
} catch (e) {
  ok('no uncaught error', false, `${e?.name} ${e?.status ?? ''} ${e?.code ?? ''} ${e?.message}`);
}
await fetch('/__results', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ userAgent: navigator.userAgent, checks, expectedRequests }),
});
document.body.textContent = 'done';
