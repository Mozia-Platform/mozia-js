// Browser smoke test: the built dist/index.js, loaded as a native ES module by a real
// headless browser, against a small in-process stand-in for the Mozia Core API.
//
//   node test/browser/run.mjs <path to a Chromium-family browser binary>
//
// What it proves: the shipped ESM loads in a browser engine without a bundler, and the
// browser's own fetch, Headers, FormData, Blob, AbortController and CORS behave the way the
// SDK relies on (request headers and bodies, multipart upload with an ACL, Blob download,
// error mapping, timeout, network failure, local refusals that send nothing).
// What it does not prove: anything about Core itself (the stand-in answers like Core's
// documented contract, see test/live for the real server), realtime over a WebSocket, or a
// bundler build. The page and the API are on different origins, and the API answers CORS the
// way Core's config/cors.php does (any origin, any header, no exposed headers, no cookies).
//
// Output is TAP, so CI can count it like the node:test suites. Exit 0 only if every check ran
// and passed.
import http from 'node:http';
import { spawn } from 'node:child_process';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const browserBin = process.argv[2];
if (!browserBin) {
  console.error('usage: node test/browser/run.mjs <browser binary>');
  process.exit(2);
}
const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const TIMEOUT_MS = Number(process.env.BROWSER_SMOKE_TIMEOUT_MS ?? 60_000);

// ---- the API stand-in (a different origin from the page) ---------------------------------
const APP = '7';
const KEY = 'mz_client_browser_smoke';
const SESSION = 'session-browser-smoke';
const seen = []; // every non-preflight request the API received: "METHOD path"

function cors(req, res) {
  // Core (config/cors.php): allowed_origins *, allowed_methods *, allowed_headers *,
  // exposed_headers [], supports_credentials false.
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (req.method === 'OPTIONS') {
    res.setHeader('Access-Control-Allow-Methods', req.headers['access-control-request-method'] ?? 'GET');
    res.setHeader('Access-Control-Allow-Headers', req.headers['access-control-request-headers'] ?? '');
    res.setHeader('Access-Control-Max-Age', '600');
    res.writeHead(204).end();
    return true;
  }
  return false;
}

function json(res, status, body, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json', ...headers }).end(JSON.stringify(body));
}

async function body(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  return Buffer.concat(chunks);
}

// Minimal multipart/form-data reader: enough for one file part and a few text fields.
function multipart(buf, contentType) {
  const m = /boundary=(?:"([^"]+)"|([^;]+))/.exec(contentType ?? '');
  if (!m) return null;
  const boundary = Buffer.from(`--${m[1] ?? m[2]}`);
  const parts = {};
  let start = buf.indexOf(boundary);
  while (start !== -1) {
    const next = buf.indexOf(boundary, start + boundary.length);
    if (next === -1) break;
    const part = buf.subarray(start + boundary.length + 2, next - 2); // strip CRLFs
    const split = part.indexOf('\r\n\r\n');
    const head = part.subarray(0, split).toString('utf8');
    const name = /name="([^"]*)"/.exec(head)?.[1];
    const filename = /filename="([^"]*)"/.exec(head)?.[1];
    const type = /content-type:\s*([^\r\n]+)/i.exec(head)?.[1];
    if (name) parts[name] = { filename, type, data: part.subarray(split + 4) };
    start = next;
  }
  return parts;
}

const FILE_BYTES = Buffer.from('bytes from the stand-in ✓ \u0000ÿ', 'utf8');

// A client whose serverURL is `<api>/mode/<name>` gets that canned answer for any request.
function modeAnswer(mode, res) {
  switch (mode) {
    case 'slow':
      setTimeout(() => json(res, 200, { data: 'late' }), 3_000);
      return true;
    case 'html502':
      res.writeHead(502, { 'Content-Type': 'text/html' }).end('<html><body>Bad gateway</body></html>');
      return true;
    case '429':
      json(res, 429, { message: 'Too Many Attempts.' }, { 'Retry-After': '7' });
      return true;
    case 'not-json-200':
      res.writeHead(200, { 'Content-Type': 'text/html' }).end('<html>captive portal</html>');
      return true;
    case 'null-body-500':
      json(res, 500, null);
      return true;
    default:
      return false;
  }
}

const api = http.createServer(async (req, res) => {
  if (cors(req, res)) return;
  const url = new URL(req.url, 'http://x');
  const path = url.pathname;
  seen.push(`${req.method} ${path}`);
  const raw = await body(req);

  const mode = /^\/mode\/([^/]+)\//.exec(path);
  if (mode && modeAnswer(mode[1], res)) return;
  if (!path.startsWith(`/api/apps/${APP}/`)) return json(res, 404, { message: 'Resource not found.', code: 'NOT_FOUND' });
  if (req.headers['x-mozia-app-key'] !== KEY) return json(res, 401, { message: 'Invalid app key.', code: 'UNAUTHENTICATED' });
  const sub = path.slice(`/api/apps/${APP}`.length);
  const session = req.headers['x-mozia-session-token'];
  const echo = { method: req.method, accept: req.headers.accept, contentType: req.headers['content-type'] ?? null, session: session ?? null };

  if (sub === '/auth/login' && req.method === 'POST') {
    const b = JSON.parse(raw.toString('utf8'));
    if (b.email === 'browser@example.com' && b.password === 'Password123!') {
      return json(res, 200, { data: { user: { id: 3, email: b.email, name: 'Browser' }, session_token: SESSION }, echo });
    }
    return json(res, 422, { message: 'The provided credentials are incorrect.', code: 'VALIDATION_ERROR', errors: { email: ['The provided credentials are incorrect.'] } });
  }
  if (sub === '/auth/me') {
    if (session !== SESSION) return json(res, 401, { message: 'Unauthenticated.', code: 'UNAUTHENTICATED' });
    return json(res, 200, { data: { user: { id: 3, email: 'browser@example.com' } }, echo });
  }
  if (sub === '/collections/11/records' && req.method === 'GET') {
    return json(res, 200, { data: [], meta: { query: Object.fromEntries(url.searchParams), echo } });
  }
  if (sub === '/collections/11/records' && req.method === 'POST') {
    return json(res, 201, { data: { id: 21, data: JSON.parse(raw.toString('utf8')).data ?? null }, echo });
  }
  if (sub === '/files' && req.method === 'POST') {
    const parts = multipart(raw, req.headers['content-type']);
    const file = parts?.file;
    return json(res, 201, {
      data: { id: 31, original_name: file?.filename ?? null },
      received: {
        contentType: req.headers['content-type'] ?? null,
        fileType: file?.type ?? null,
        fileBytesHex: file ? file.data.toString('hex') : null,
        acl: parts?.acl ? parts.acl.data.toString('utf8') : null,
      },
      echo,
    });
  }
  if (sub === '/files/31' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/octet-stream' }).end(FILE_BYTES);
    return;
  }
  if (sub === '/files/404' && req.method === 'GET') {
    // Core renders its JSON error envelope only to a client that prefers JSON.
    if ((req.headers.accept ?? '').startsWith('application/json')) return json(res, 404, { message: 'Resource not found.', code: 'NOT_FOUND' });
    res.writeHead(404, { 'Content-Type': 'text/html' }).end('<html>Not Found</html>');
    return;
  }
  return json(res, 404, { message: 'Resource not found.', code: 'NOT_FOUND' });
});

// ---- the page origin: the HTML, the test module and the package's dist/ -----------------
let results = null;
let resolveResults;
const gotResults = new Promise((r) => { resolveResults = r; });

const pages = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  // Same-origin copy of the 429, to show what the SDK reads when the header is visible.
  if (url.pathname.startsWith('/mode/429/')) {
    return json(res, 429, { message: 'Too Many Attempts.' }, { 'Retry-After': '7' });
  }
  if (url.pathname === '/__results' && req.method === 'POST') {
    results = JSON.parse((await body(req)).toString('utf8'));
    res.writeHead(204).end();
    resolveResults();
    return;
  }
  // The published package is code-split: dist/index.js imports a shared chunk. Serve any
  // dist/*.js the client entry pulls in (basename only — no path traversal), as a real host would.
  if (url.pathname.startsWith('/sdk/') && url.pathname.endsWith('.js')) {
    const name = url.pathname.slice('/sdk/'.length);
    if (/^[\w.-]+\.js$/.test(name)) {
      try {
        const body = await readFile(join(root, 'dist', name));
        return res.writeHead(200, { 'Content-Type': 'text/javascript', 'Cache-Control': 'no-store' }).end(body);
      } catch {
        return res.writeHead(404).end();
      }
    }
    return res.writeHead(404).end();
  }
  const files = {
    '/': [join(here, 'index.html'), 'text/html; charset=utf-8'],
    '/smoke.js': [join(here, 'smoke.js'), 'text/javascript'],
  };
  const f = files[url.pathname];
  if (!f) return res.writeHead(404).end();
  res.writeHead(200, { 'Content-Type': f[1], 'Cache-Control': 'no-store' }).end(await readFile(f[0]));
});

// A port that nothing listens on, for the network-failure check.
const closed = http.createServer();
await new Promise((r) => closed.listen(0, '127.0.0.1', r));
const deadPort = closed.address().port;
await new Promise((r) => closed.close(r));

await new Promise((r) => api.listen(0, '127.0.0.1', r));
await new Promise((r) => pages.listen(0, '127.0.0.1', r));
const apiBase = `http://127.0.0.1:${api.address().port}`;
// `localhost` vs `127.0.0.1`: a different origin from the API even with one host.
const pageUrl = `http://localhost:${pages.address().port}/#` +
  encodeURIComponent(JSON.stringify({ apiBase, deadBase: `http://127.0.0.1:${deadPort}`, app: Number(APP), key: KEY }));

const profile = await mkdtemp(join(tmpdir(), 'mozia-browser-'));
const browser = spawn(browserBin, [
  '--headless', '--no-sandbox', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
  `--user-data-dir=${profile}`, pageUrl,
], { stdio: ['ignore', 'ignore', 'pipe'] });
let stderr = '';
browser.stderr.on('data', (d) => { stderr += d; });
let exited = null;
browser.on('exit', (code, signal) => { exited = { code, signal }; });

const timer = setTimeout(() => resolveResults(), TIMEOUT_MS);
await gotResults;
clearTimeout(timer);
browser.kill('SIGKILL');
api.close();
pages.close();
await rm(profile, { recursive: true, force: true }).catch(() => {});

if (!results) {
  console.log('not ok 1 - the page reported results');
  console.log(`# no results within ${TIMEOUT_MS} ms; browser exit ${JSON.stringify(exited)}`);
  console.log(stderr.split('\n').slice(-20).map((l) => `# ${l}`).join('\n'));
  console.log('1..1\n# tests 1\n# pass 0\n# fail 1\n# cancelled 0\n# skipped 0\n# todo 0');
  process.exit(1);
}

const checks = results.checks;
console.log('TAP version 13');
console.log(`# user agent: ${results.userAgent}`);
console.log(`# api requests seen: ${seen.length}`);
// The API must have received exactly the requests the page meant to send, and nothing for
// the calls the SDK refuses locally.
const expected = results.expectedRequests;
checks.push({
  name: 'the API received exactly the expected requests (none for local refusals)',
  pass: JSON.stringify(seen) === JSON.stringify(expected),
  info: JSON.stringify(seen) === JSON.stringify(expected) ? `${seen.length} requests` : `seen ${JSON.stringify(seen)} expected ${JSON.stringify(expected)}`,
});
let n = 0;
let failed = 0;
for (const c of checks) {
  n += 1;
  if (!c.pass) failed += 1;
  console.log(`${c.pass ? 'ok' : 'not ok'} ${n} - ${c.name}${c.info ? ` # ${String(c.info).replace(/\n/g, ' ')}` : ''}`);
}
console.log(`1..${n}`);
console.log(`# tests ${n}\n# pass ${n - failed}\n# fail ${failed}\n# cancelled 0\n# skipped 0\n# todo 0`);
process.exit(failed === 0 ? 0 : 1);
