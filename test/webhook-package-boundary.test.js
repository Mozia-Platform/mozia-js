import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/**
 * Package boundary (§6): webhook MANAGEMENT lives only on the privileged `@mozia/js/server` entry.
 * It must NOT appear in the public `@mozia/js` client entry — which is also the React Native entry,
 * since RN consumes the default `import` condition of `.`. These assertions walk the built client
 * chunk graph and inspect the public runtime surface; nothing talks to a server.
 */

const distDir = new URL('../dist/', import.meta.url);

test('the client entry and every chunk it imports contain no webhook route or secret symbols', () => {
  const seen = new Set();
  const queue = ['index.js'];
  while (queue.length > 0) {
    const name = queue.shift();
    if (seen.has(name)) continue;
    seen.add(name);
    const text = readFileSync(new URL(name, distDir), 'utf8');
    // Webhook management routes / signing-secret handling must never reach a client chunk.
    assert.doesNotMatch(text, /\/webhooks/i, `webhook route leaked into client file ${name}`);
    assert.doesNotMatch(text, /rotate-secret/i, `rotate-secret leaked into client file ${name}`);
    assert.doesNotMatch(text, /signing_secret/i, `signing_secret leaked into client file ${name}`);
    assert.doesNotMatch(text, /createServerWebhooks/i, `webhook factory leaked into client file ${name}`);
    for (const m of text.matchAll(/from\s*['"]\.\/([\w.-]+\.js)['"]/g)) queue.push(m[1]);
  }
  assert.ok(!seen.has('server.js'), 'client entry (index.js) must not import server.js');
});

test('the public client export surface exposes no webhook symbols', async () => {
  const client = await import('@mozia/js');
  const webhookNames = Object.keys(client).filter((k) => /webhook/i.test(k));
  assert.deepEqual(webhookNames, [], `client entry exported webhook symbols: ${webhookNames.join(', ')}`);
  // Sanity: the client still exports its own public API.
  assert.equal(typeof client.Mozia, 'function');
});

test('the server entry exposes webhook management and its event-type constant', async () => {
  const srv = await import('@mozia/js/server');
  assert.equal(typeof srv.MoziaServer, 'function');
  assert.deepEqual(srv.WEBHOOK_EVENT_TYPES, ['record.created', 'record.updated', 'record.deleted']);
  assert.equal(srv.WebhookErrorCode.Conflict, 'CONFLICT');

  // MoziaServer instances carry a webhooks resource with all 12 operations.
  const server = new srv.MoziaServer({ serverURL: 'https://mozia.test', apiKey: 'mz_rest_server_key' });
  for (const op of [
    'list', 'create', 'get', 'update', 'enable', 'disable',
    'rotateSecret', 'remove', 'listDeliveries', 'getDelivery', 'retryDelivery', 'test',
  ]) {
    assert.equal(typeof server.webhooks[op], 'function', `webhooks.${op} must be a function`);
  }
});

test('MoziaError identity is shared across the client and server chunks', async () => {
  const { MoziaError } = await import('@mozia/js');
  const srv = await import('@mozia/js/server');
  // A webhook validation error must be the SAME MoziaError class the client exports (shared chunk).
  const server = new srv.MoziaServer({ serverURL: 'https://mozia.test', apiKey: 'k' });
  await assert.rejects(
    () => server.webhooks.create(1, { url: '', events: [] }),
    (e) => e instanceof MoziaError && e.code === 'INVALID_ARGUMENT',
  );
});
