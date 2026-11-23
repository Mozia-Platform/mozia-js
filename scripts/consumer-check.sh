#!/usr/bin/env bash
# Installs a packed @mozia/js tarball into a brand-new consumer project and proves it is
# usable the way a consumer uses it: ESM import, require() where the Node version supports
# require(esm), a strict TypeScript type check against the shipped .d.ts, and a production
# dependency audit. Nothing is published; the consumer lives in a throwaway directory.
#
#   scripts/consumer-check.sh <path/to/mozia-js-x.y.z.tgz> [consumer-dir]
set -euo pipefail
tarball=$(cd "$(dirname "${1:?tarball}")" && pwd)/$(basename "$1")
sdk=$(cd "$(dirname "$0")/.." && pwd)
consumer=${2:-$(mktemp -d)}
mkdir -p "$consumer"
cd "$consumer"

# The type check uses the TypeScript version the SDK itself is built with, read from the
# lockfile so the check also runs where only the production dependencies are installed.
tsv=$(node -p "require('$sdk/package-lock.json').packages['node_modules/typescript'].version")

npm init -y > /dev/null
npm pkg set type=module private=true > /dev/null
npm install --no-audit --no-fund "$tarball"
npm install --no-audit --no-fund --save-dev "typescript@$tsv"

node --input-type=module -e '
  const m = await import("@mozia/js");
  for (const k of ["Mozia", "MoziaError", "appPath"]) if (typeof m[k] !== "function") throw new Error("missing export " + k);
  console.log("ESM import ok:", Object.keys(m).sort().join(","));'

node -e '
  const [maj, min] = process.versions.node.split(".").map(Number);
  const supported = maj > 22 || (maj === 22 && min >= 12) || (maj === 20 && min >= 19);
  if (!supported) { console.log("require(): skipped, Node " + process.versions.node + " has no require(esm)"); process.exit(0); }
  const m = require("@mozia/js");
  if (typeof m.Mozia !== "function") throw new Error("require() returned no Mozia");
  console.log("require() ok");'

cat > consumer.ts <<'TS'
import { Mozia, MoziaError } from '@mozia/js';
import type { FileAcl, LiveQueryCallbacks, PaginatedResponse, Record as MoziaRecord } from '@mozia/js';

const mozia = new Mozia({
  serverURL: 'https://your-mozia-server.com',
  appKey: 'public-client-key',
  timeoutMs: 10_000,
  reverbKey: 'reverb-key',
  reverbHost: 'reverb.your-mozia-server.com',
  reverbPort: 443,
  reverbSecure: true,
});
const user = mozia.withSession('session-token');

async function run(): Promise<void> {
  const page: PaginatedResponse<MoziaRecord> = await user.records.query(1, 2, {
    where: { title: 'مرحبا' }, order: '-created_at', limit: 10, includeTotal: false,
  });
  const owner: boolean | undefined = page.data[0]?.is_owner;
  const acl: FileAcl = { read: { app_users: [3] } };
  await user.files.upload(1, new Blob(['x']), 'a.txt', { acl });
  const callbacks: LiveQueryCallbacks = { onReady: () => {}, onError: (e: MoziaError) => void e.code };
  const stop = await user.livequery.subscribe(1, 'posts', {}, callbacks);
  await stop();
  void owner;
  try {
    await user.push.send(1, { title: 't', body: 'b' });
  } catch (e) {
    if (e instanceof MoziaError && e.code === 'CLIENT_UNSUPPORTED' && e.status === 0) return;
    throw e;
  }
}
void run;
TS
cat > tsconfig.json <<'JSON'
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "lib": ["ES2022", "DOM"],
    "strict": true,
    "noEmit": true,
    "skipLibCheck": false,
    "types": []
  },
  "files": ["consumer.ts"]
}
JSON
npx tsc -p tsconfig.json
echo "tsc type check ok (typescript $tsv, NodeNext, strict, skipLibCheck=false)"

npm audit --omit=dev --audit-level=low
echo "consumer: $consumer"
