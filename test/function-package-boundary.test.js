import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/**
 * Package boundary (Core 1.6.0 §4/§5): Functions-runtime MANAGEMENT + invocation lives only on the
 * privileged `@mozia/js/server` entry, the SAME boundary as webhook and lifecycle-hook management. It
 * must NOT appear in the public `@mozia/js` client entry — which is also the React Native entry, since
 * RN consumes the default `import` condition of `.`. The client keeps ONLY the deprecated
 * `client.functions.invoke` stub (which never sends a request); the privileged surface
 * (create/deploy/activate/secrets/invoke-against-Core) is server-only. These assertions walk the
 * built client chunk graph and inspect the public runtime surface; nothing talks to a server.
 */

const distDir = new URL('../dist/', import.meta.url);

test('the client entry and every chunk it imports contain no function-management route or factory symbols', () => {
  const seen = new Set();
  const queue = ['index.js'];
  while (queue.length > 0) {
    const name = queue.shift();
    if (seen.has(name)) continue;
    seen.add(name);
    const text = readFileSync(new URL(name, distDir), 'utf8');
    // Function management routes / factory / secret-write symbols must never reach a client chunk.
    assert.doesNotMatch(text, /createServerFunctions/i, `function factory leaked into client file ${name}`);
    assert.doesNotMatch(text, /\/revisions/i, `function revision route leaked into client file ${name}`);
    assert.doesNotMatch(text, /\/invocations/i, `function invocations route leaked into client file ${name}`);
    assert.doesNotMatch(text, /\/secrets\//i, `function secret route leaked into client file ${name}`);
    assert.doesNotMatch(text, /invoke_auth/i, `function invoke_auth field leaked into client file ${name}`);
    for (const m of text.matchAll(/from\s*['"]\.\/([\w.-]+\.js)['"]/g)) queue.push(m[1]);
  }
  assert.ok(!seen.has('server.js'), 'client entry (index.js) must not import server.js');
});

test('the public client export surface exposes no function-management symbols', async () => {
  const client = await import('@mozia/js');
  // No function-runtime constants/types leak as named exports (FUNCTION_INVOKE_AUTH / FunctionErrorCode).
  const names = Object.keys(client).filter((k) => /^FUNCTION_|^FunctionError/i.test(k));
  assert.deepEqual(names, [], `client entry exported function-management symbols: ${names.join(', ')}`);
  // Sanity: the client still exports its own public API.
  assert.equal(typeof client.Mozia, 'function');
});

test('the client Mozia.functions carries only the deprecated invoke stub, not the management surface', async () => {
  const { Mozia } = await import('@mozia/js');
  const client = new Mozia({ serverURL: 'https://mozia.test', appKey: 'mz_javascript_key' });
  // The deprecated client stub exposes invoke only.
  assert.equal(typeof client.functions.invoke, 'function');
  // None of the privileged management/invocation operations exist on the client resource.
  for (const op of ['create', 'get', 'update', 'delete', 'deployRevision', 'revisions',
    'activate', 'deactivate', 'setSecret', 'deleteSecret', 'invocations', 'invocation', 'list']) {
    assert.equal(client.functions[op], undefined, `client.functions.${op} must not exist`);
  }
});

test('the server entry exposes function management and its invoke-auth constant', async () => {
  const srv = await import('@mozia/js/server');
  assert.equal(typeof srv.MoziaServer, 'function');
  assert.deepEqual(srv.FUNCTION_INVOKE_AUTH, ['server', 'dashboard', 'app_user']);
  assert.equal(srv.FunctionErrorCode.IsolationUnavailable, 'FUNCTIONS_ISOLATION_UNAVAILABLE');

  // MoziaServer instances carry a functions resource with all 14 operations.
  const server = new srv.MoziaServer({ serverURL: 'https://mozia.test', apiKey: 'mz_rest_server_key' });
  for (const op of [
    'list', 'create', 'get', 'update', 'delete',
    'deployRevision', 'revisions', 'activate', 'deactivate',
    'setSecret', 'deleteSecret', 'invoke', 'invocations', 'invocation',
  ]) {
    assert.equal(typeof server.functions[op], 'function', `functions.${op} must be a function`);
  }
});

test('MoziaError identity is shared across the client and server chunks (functions)', async () => {
  const { MoziaError } = await import('@mozia/js');
  const srv = await import('@mozia/js/server');
  const server = new srv.MoziaServer({ serverURL: 'https://mozia.test', apiKey: 'k' });
  await assert.rejects(
    () => server.functions.create(1, { name: '' }),
    (e) => e instanceof MoziaError && e.code === 'INVALID_ARGUMENT',
  );
});
