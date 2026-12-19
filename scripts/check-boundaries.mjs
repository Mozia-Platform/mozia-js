// Release preflight: prove the client/server boundary survives the build.
//
// `@mozia/js` (client entry) is safe to bundle into a browser: it must never carry the privileged
// server transport (the `X-Mozia-Api-Key` header) or the `MoziaServer` class, which authenticate with a
// server key. `@mozia/js/server` is the only place that code may appear. tsup code-splits into shared
// chunks, so a careless refactor could pull server code into a chunk the client entry imports — a source
// comment cannot catch that. This inspects the BUILT artifacts: it walks the client entry's chunk graph
// and fails if any server marker leaks in, and also asserts the server entry still carries them.
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const dist = join(dirname(fileURLToPath(import.meta.url)), '..', 'dist');

// Markers that must live only in the server bundle.
const SERVER_MARKERS = ['X-Mozia-Api-Key', 'class MoziaServer'];

/** The transitive set of built JS files an entry imports (entry + ./chunk-*.js it references). */
function clientGraph(entry) {
  const seen = new Set();
  const stack = [entry];
  while (stack.length) {
    const file = stack.pop();
    if (seen.has(file) || !existsSync(join(dist, file))) continue;
    seen.add(file);
    const src = readFileSync(join(dist, file), 'utf8');
    for (const m of src.matchAll(/chunk-[A-Z0-9]+\.js/g)) stack.push(m[0]);
  }
  return [...seen];
}

const problems = [];

// 1. The client JS graph must contain no server marker.
for (const file of clientGraph('index.js')) {
  const src = readFileSync(join(dist, file), 'utf8');
  for (const marker of SERVER_MARKERS) {
    if (src.includes(marker)) problems.push(`client graph leaks a server marker: "${marker}" found in dist/${file}`);
  }
}

// 2. The client type surface must not EXPORT MoziaServer (doc-comment mentions are fine).
const indexDts = readFileSync(join(dist, 'index.d.ts'), 'utf8');
if (/export\b[^\n;]*\bMoziaServer\b/.test(indexDts)) {
  problems.push('client types (dist/index.d.ts) export MoziaServer: it must come only from @mozia/js/server');
}

// 3. The server entry must still carry the privileged surface (guards against a build that drops it).
const serverJs = readFileSync(join(dist, 'server.js'), 'utf8');
const serverDts = readFileSync(join(dist, 'server.d.ts'), 'utf8');
if (!serverJs.includes('X-Mozia-Api-Key')) problems.push('server bundle (dist/server.js) is missing the server transport (X-Mozia-Api-Key)');
if (!/\bMoziaServer\b/.test(serverDts)) problems.push('server types (dist/server.d.ts) are missing MoziaServer');

if (problems.length) {
  for (const p of problems) console.error(`boundary: ${p}`);
  process.exit(1);
}
console.log('client/server boundary ok: the client entry carries no server-key code; the server entry does');
