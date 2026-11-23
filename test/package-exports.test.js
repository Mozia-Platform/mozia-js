// The package resolves by name for both module systems a consumer may use. Node resolves
// `@mozia/js` here through the package's own `exports` (self-reference), exactly as it
// would from node_modules.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

test('import resolves the public API', async () => {
  const mod = await import('@mozia/js');
  assert.equal(typeof mod.Mozia, 'function');
  assert.equal(typeof mod.MoziaError, 'function');
});

// The package is ESM-only. The "default" condition makes it RESOLVABLE from CommonJS (without
// it: ERR_PACKAGE_PATH_NOT_EXPORTED); whether require() can then LOAD it depends on the Node
// version's require(esm) support, so assert exactly that rather than a blanket "works".
const [major, minor] = process.versions.node.split('.').map(Number);
const requireEsm = major > 22 || (major === 22 && minor >= 12) || (major === 20 && minor >= 19);

test(`require() ${requireEsm ? 'loads' : 'is refused as ESM, not unresolvable,'} on Node ${process.versions.node}`, () => {
  const req = createRequire(import.meta.url);
  if (requireEsm) {
    assert.equal(typeof req('@mozia/js').Mozia, 'function');
  } else {
    assert.throws(() => req('@mozia/js'), { code: 'ERR_REQUIRE_ESM' });
  }
});

test('every exported path exists after a build, and types come first', () => {
  const entry = pkg.exports['.'];
  assert.equal(Object.keys(entry)[0], 'types');
  for (const target of Object.values(entry)) {
    assert.ok(existsSync(new URL(`../${target}`, import.meta.url)), target);
  }
});

// Tooling reads a dependency's manifest by name -- React Native's CLI and autolinking,
// bundler plugins, `require('@mozia/js/package.json').version` in an app. Without the
// subpath in `exports` that is ERR_PACKAGE_PATH_NOT_EXPORTED.
test('the package manifest is reachable through exports', async () => {
  const req = createRequire(import.meta.url);
  assert.equal(req('@mozia/js/package.json').name, '@mozia/js');
  const viaImport = await import('@mozia/js/package.json', { with: { type: 'json' } });
  assert.equal(viaImport.default.version, pkg.version);
});
