// LIVE browser check: the built dist/index.js, loaded as a native ES module by a real
// headless browser, against a running, DISPOSABLE Mozia Core with Reverb and a realtime
// queue worker. Nothing is mocked: every request and every WebSocket frame goes to Core.
//
//   MOZIA_LIVE_URL=http://127.0.0.1:8133 MOZIA_LIVE_REVERB_PORT=18092 \
//   MOZIA_LIVE_REVERB_KEY=<reverb app key> node test/browser/live.mjs <browser binary>
//
// The server must allow dashboard registration (MOZIA_REGISTRATION_ENABLED=true), as for
// test/live. The page is served from http://localhost:<port>, a different origin from Core,
// so every API call is a real cross-origin request under Core's CORS policy, and the
// realtime socket is a cross-origin browser WebSocket to Reverb.
//
// The SDK loads pusher-js with a dynamic import('pusher-js'). pusher-js ships no ES module
// build, so a page without a bundler loads its browser build (the locked version from
// node_modules) with a classic <script> and maps 'pusher-js' to a one-line module that
// re-exports the global. That is what a no-bundler consumer has to do; a bundler resolves
// the package's "browser" field instead.
//
// Output is TAP, so CI can count it like the node:test suites. Exit 0 only if every check ran
// and passed.
import http from 'node:http';
import { spawn } from 'node:child_process';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { provision } from '../live/provision.js';

const browserBin = process.argv[2];
const BASE = process.env.MOZIA_LIVE_URL;
const PORT = process.env.MOZIA_LIVE_REVERB_PORT;
const KEY = process.env.MOZIA_LIVE_REVERB_KEY;
if (!browserBin || !BASE || !PORT || !KEY) {
  console.error('usage: MOZIA_LIVE_URL=… MOZIA_LIVE_REVERB_PORT=… MOZIA_LIVE_REVERB_KEY=… node test/browser/live.mjs <browser binary>');
  process.exit(2);
}
const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
// Long enough for one wait on Core's app-signup limiter (10 a minute per IP).
const TIMEOUT_MS = Number(process.env.BROWSER_LIVE_TIMEOUT_MS ?? 180_000);

const pusherVersion = JSON.parse(await readFile(join(root, 'node_modules', 'pusher-js', 'package.json'), 'utf8')).version;
const env = await provision(BASE, {
  browsernotes: { app_user_permissions: { create: true, read: true, update: true, delete: true } },
});

let results = null;
let resolveResults;
const gotResults = new Promise((r) => { resolveResults = r; });

const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>@mozia/js live browser check</title>
<script src="/vendor/pusher.js"></script>
<script type="importmap">{ "imports": { "@mozia/js": "/sdk/index.js", "pusher-js": "/vendor/pusher-js.mjs" } }</script>
<script type="module" src="/live.js"></script>
</head><body>running</body></html>`;

const pages = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/__results' && req.method === 'POST') {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    results = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    res.writeHead(204).end();
    resolveResults();
    return;
  }
  if (url.pathname === '/') {
    return res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }).end(html);
  }
  if (url.pathname === '/vendor/pusher-js.mjs') {
    return res.writeHead(200, { 'Content-Type': 'text/javascript', 'Cache-Control': 'no-store' })
      .end('export default globalThis.Pusher;\n');
  }
  const files = {
    '/live.js': join(here, 'live.js'),
    '/vendor/pusher.js': join(root, 'node_modules', 'pusher-js', 'dist', 'web', 'pusher.js'),
    '/sdk/index.js': join(root, 'dist', 'index.js'),
  };
  const f = files[url.pathname];
  if (!f) return res.writeHead(404).end();
  res.writeHead(200, { 'Content-Type': 'text/javascript', 'Cache-Control': 'no-store' }).end(await readFile(f));
});
await new Promise((r) => pages.listen(0, '127.0.0.1', r));
const pageOrigin = `http://localhost:${pages.address().port}`;

const cfg = {
  base: BASE, appId: env.appId, clientKey: env.clientKey, coll: env.collections.browsernotes, collName: 'browsernotes',
  reverbHost: new URL(BASE).hostname, reverbPort: Number(PORT), reverbKey: KEY,
};
// `localhost` vs `127.0.0.1`: a different origin from Core even on one host.
const pageUrl = `${pageOrigin}/#${encodeURIComponent(JSON.stringify(cfg))}`;

const profile = await mkdtemp(join(tmpdir(), 'mozia-browser-live-'));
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
pages.close();
await rm(profile, { recursive: true, force: true }).catch(() => {});

if (!results) {
  console.log('not ok 1 - the page reported results');
  console.log(`# no results within ${TIMEOUT_MS} ms; browser exit ${JSON.stringify(exited)}`);
  console.log(stderr.split('\n').slice(-20).map((l) => `# ${l}`).join('\n'));
  console.log('1..1\n# tests 1\n# pass 0\n# fail 1\n# cancelled 0\n# skipped 0\n# todo 0');
  process.exit(1);
}

console.log('TAP version 13');
console.log(`# user agent: ${results.userAgent}`);
console.log(`# core: ${BASE}, page origin: ${pageOrigin}, app ${env.appId}, pusher-js ${pusherVersion} (web build)`);
let n = 0;
let failed = 0;
for (const c of results.checks) {
  n += 1;
  if (!c.pass) failed += 1;
  console.log(`${c.pass ? 'ok' : 'not ok'} ${n} - ${c.name}${c.info ? ` # ${String(c.info).replace(/\n/g, ' ')}` : ''}`);
}
console.log(`1..${n}`);
console.log(`# tests ${n}\n# pass ${n - failed}\n# fail ${failed}\n# cancelled 0\n# skipped 0\n# todo 0`);
process.exit(failed === 0 ? 0 : 1);
