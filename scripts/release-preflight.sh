#!/usr/bin/env bash
# Permanent @mozia/js release preflight. Run it before any publish; it needs no network beyond the
# production-dependency audit and publishes nothing. It fails on the first problem.
#
# Covers, in order:
#   1. A clean build.
#   2. Readable file permissions in the pack set (scripts/check-pack-modes.mjs) — a strict umask (077)
#      otherwise ships a tarball root cannot read for other users.
#   3. The client/server boundary on the built artifacts (scripts/check-boundaries.mjs) — the client
#      entry must carry no server-key code.
#   4. Tarball contents (npm pack --json): both entry points and their types are present, and no source,
#      test, or dependency files leak in.
#   5. A clean install into a throwaway consumer: ESM + require() usability, a strict tsc type check
#      against the shipped .d.ts, and a production dependency audit (scripts/consumer-check.sh).
#
#   scripts/release-preflight.sh
set -euo pipefail
sdk=$(cd "$(dirname "$0")/.." && pwd)
cd "$sdk"

step() { printf '\n=== %s ===\n' "$1"; }

step "1/5 build"
npm run build

step "2/5 pack file permissions"
node scripts/check-pack-modes.mjs

step "3/5 client/server boundary"
node scripts/check-boundaries.mjs

step "4/5 tarball contents"
# --ignore-scripts: the build + pack-mode + boundary guards already ran as steps 1-3 above; without it
# prepack rebuilds and prints to stdout, corrupting the --json document.
pack_json=$(npm pack --json --ignore-scripts)
tarball=$(node -e 'const a=JSON.parse(process.argv[1]); process.stdout.write(a[0].filename)' "$pack_json")
node - "$pack_json" <<'NODE'
const pkg = JSON.parse(require('node:fs').readFileSync('package.json', 'utf8'));
const entry = JSON.parse(process.argv[2])[0];
const files = entry.files.map((f) => f.path);
const required = ['dist/index.js', 'dist/index.d.ts', 'dist/server.js', 'dist/server.d.ts', 'package.json', 'README.md', 'LICENSE'];
const forbidden = files.filter((f) => /^src\/|^test\/|^scripts\/|(^|\/)tsconfig|(^|\/)node_modules\//.test(f));
const missing = required.filter((r) => !files.includes(r));
const problems = [];
for (const m of missing) problems.push(`tarball is missing ${m}`);
for (const f of forbidden) problems.push(`tarball ships a non-distributable file: ${f}`);
// The published name/version the tarball is cut for, for the log.
if (problems.length) { for (const p of problems) console.error(`tarball: ${p}`); process.exit(1); }
console.log(`tarball ok: ${pkg.name}@${pkg.version}, ${files.length} file(s), both entry points + types present, no source/test/deps`);
NODE

step "5/5 clean consumer install + strict tsc + prod audit"
bash scripts/consumer-check.sh "$sdk/$tarball"
rm -f "$sdk/$tarball"

printf '\nrelease preflight: all checks passed\n'
