/**
 * Compile-time assertions for the public types against Core RC1. `npm run typecheck`
 * fails if any of them stops holding. Not runtime tests: these guard types.
 */
import { Mozia } from '../../src/index';
import type { DeleteResponse, File, FileAcl, QueryParams } from '../../src/index';

// --- the client accepts the realtime options livequery uses ---------------------------
const realtime = new Mozia({
  serverURL: 'https://mozia.test',
  appKey: 'mz_js_key',
  reverbKey: 'rk',
  reverbHost: 'ws.mozia.test',
  reverbPort: 443,
  reverbSecure: true,
});
void realtime;

// withSession keeps the realtime options
const port: number | undefined = realtime.withSession('tok').config.reverbPort;
void port;

// --- cursor directions are the server's ------------------------------------------------
const after: QueryParams = { cursor: 'c', cursorDirection: 'after' };
const before: QueryParams = { cursor: 'c', cursor_direction: 'before' };
void after;
void before;

// @ts-expect-error RecordQueryParser accepts only "after" and "before"
const next: QueryParams = { cursorDirection: 'next' };
void next;

// @ts-expect-error the old snake_case "prev" is refused with 422 too
const prev: QueryParams = { cursor_direction: 'prev' };
void prev;

// --- FileResource ------------------------------------------------------------------------
const file: File = {
  id: 1,
  app_id: 1,
  app_user_id: null,
  filename: 'a.png',
  mime_type: 'image/png',
  size: 4,
  created_at: '2026-11-01T00:00:00.000000Z',
  updated_at: '2026-11-01T00:00:00.000000Z',
};
void file;

// @ts-expect-error the storage path is private and never returned
const path = file.path;
void path;

// --- deletes resolve to the server's message, not void ---------------------------------
async function deletes(m: Mozia): Promise<string> {
  const record: DeleteResponse = await m.records.delete(1, 1, 1);
  const stored: DeleteResponse = await m.files.delete(1, 1);
  return record.message + stored.message;
}
void deletes;
// --- timeoutMs is an optional client option ------------------------------------------
const timed = new Mozia({ serverURL: 'https://mozia.test', appKey: 'k', timeoutMs: 10_000 });
void timed;

// --- file upload ACL (UploadFileRequest: read{public,app_users}, write{app_users}) ------
const fileAcl: FileAcl = { read: { public: false, app_users: [1] }, write: { app_users: [1] } };
async function upload(m: Mozia): Promise<number> {
  return (await m.files.upload(1, new Blob(['x']), 'a.txt', { acl: fileAcl })).data.id;
}
void upload;
// @ts-expect-error a file ACL has no roles (UploadFileRequest refuses them)
const badFileAcl: FileAcl = { read: { roles: ['admin'] } };
void badFileAcl;
