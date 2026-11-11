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

test('require resolves too, instead of ERR_PACKAGE_PATH_NOT_EXPORTED', () => {
  // CommonJS consumers -- Jest in its default mode, for one -- resolve with the
  // "require"/"default" conditions. With only "import" exported they could not load the
  // package at all.
  const mod = createRequire(import.meta.url)('@mozia/js');
  assert.equal(typeof mod.Mozia, 'function');
});

test('every exported path exists after a build, and types come first', () => {
  const entry = pkg.exports['.'];
  assert.equal(Object.keys(entry)[0], 'types');
  for (const target of Object.values(entry)) {
    assert.ok(existsSync(new URL(`../${target}`, import.meta.url)), target);
  }
});
