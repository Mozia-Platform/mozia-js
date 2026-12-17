import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/**
 * Package boundary (§8): lifecycle-hook MANAGEMENT lives only on the privileged `@mozia/js/server`
 * entry, the SAME boundary as webhook management. It must NOT appear in the public `@mozia/js` client
 * entry — which is also the React Native entry, since RN consumes the default `import` condition of
 * `.`. These assertions walk the built client chunk graph and inspect the public runtime surface;
 * nothing talks to a server.
 */

const distDir = new URL('../dist/', import.meta.url);

test('the client entry and every chunk it imports contain no lifecycle-hook route or secret symbols', () => {
  const seen = new Set();
  const queue = ['index.js'];
  while (queue.length > 0) {
    const name = queue.shift();
    if (seen.has(name)) continue;
    seen.add(name);
    const text = readFileSync(new URL(name, distDir), 'utf8');
    // Lifecycle-hook management routes / secret handling must never reach a client chunk.
    assert.doesNotMatch(text, /\/lifecycle-hooks/i, `lifecycle-hook route leaked into client file ${name}`);
    assert.doesNotMatch(text, /createServerLifecycleHooks/i, `lifecycle-hook factory leaked into client file ${name}`);
    assert.doesNotMatch(text, /transform_allowed/i, `lifecycle-hook field leaked into client file ${name}`);
    for (const m of text.matchAll(/from\s*['"]\.\/([\w.-]+\.js)['"]/g)) queue.push(m[1]);
  }
  assert.ok(!seen.has('server.js'), 'client entry (index.js) must not import server.js');
});

test('the public client export surface exposes no lifecycle-hook symbols', async () => {
  const client = await import('@mozia/js');
  const names = Object.keys(client).filter((k) => /lifecycle/i.test(k));
  assert.deepEqual(names, [], `client entry exported lifecycle-hook symbols: ${names.join(', ')}`);
  // Sanity: the client still exports its own public API.
  assert.equal(typeof client.Mozia, 'function');
});

test('the server entry exposes lifecycle-hook management and its event constant', async () => {
  const srv = await import('@mozia/js/server');
  assert.equal(typeof srv.MoziaServer, 'function');
  assert.deepEqual(srv.LIFECYCLE_HOOK_EVENTS, [
    'beforeCreate', 'afterCreate', 'beforeUpdate', 'afterUpdate',
    'beforeDelete', 'afterDelete', 'beforeSave', 'afterSave',
  ]);
  assert.equal(srv.LifecycleHookErrorCode.HooksUnavailable, 'LIFECYCLE_HOOKS_UNAVAILABLE');

  // MoziaServer instances carry a lifecycleHooks resource with all 10 operations.
  const server = new srv.MoziaServer({ serverURL: 'https://mozia.test', apiKey: 'mz_rest_server_key' });
  for (const op of [
    'list', 'create', 'get', 'update', 'delete',
    'activate', 'deactivate', 'rotateSecret', 'executions', 'test',
  ]) {
    assert.equal(typeof server.lifecycleHooks[op], 'function', `lifecycleHooks.${op} must be a function`);
  }
});

test('MoziaError identity is shared across the client and server chunks (lifecycle hooks)', async () => {
  const { MoziaError } = await import('@mozia/js');
  const srv = await import('@mozia/js/server');
  const server = new srv.MoziaServer({ serverURL: 'https://mozia.test', apiKey: 'k' });
  await assert.rejects(
    () => server.lifecycleHooks.create(1, { url: '', event: 'beforeCreate' }),
    (e) => e instanceof MoziaError && e.code === 'INVALID_ARGUMENT',
  );
});
