// Deterministic HTTP contract tests against the Mozia Core 1.0 RC1 source (v1.0.0-rc1).
// fetch is replaced; nothing here talks to a server. Each block names the Core file it
// mirrors, so a contract change on either side has one place to look.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Mozia, MoziaError } from '../dist/index.js';

const APP = 7;
let seen;

function respond({ status = 200, body = {}, headers = {}, html = false } = {}) {
  globalThis.fetch = async (url, init) => {
    seen = { url: String(url), init, headers: init?.headers ?? {} };
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: { get: (k) => headers[k] ?? headers[k.toLowerCase()] ?? null },
      json: async () => {
        if (html) throw new SyntaxError('Unexpected token < in JSON');
        return body;
      },
      blob: async () => new Blob(['x']),
    };
  };
}

const client = () => new Mozia({ serverURL: 'https://mozia.test', appKey: 'mz_js_key' });
const query = () => new URL(seen.url).searchParams;

// --- RecordQueryParser: pagination parameters ---------------------------------------

test('cursor pagination sends cursor and cursorDirection by the names the server reads', async () => {
  respond({ body: { success: true, data: [], meta: { limit: 5, skip: 0 } } });
  await client().records.query(APP, 3, { cursor: 'abc', cursorDirection: 'before', limit: 5 });
  assert.equal(query().get('cursor'), 'abc');
  assert.equal(query().get('cursorDirection'), 'before');
  assert.equal(query().get('limit'), '5');
});

test('the snake_case cursor_direction alias is sent as cursorDirection', async () => {
  respond({ body: { success: true, data: [] } });
  await client().records.query(APP, 3, { cursor: 'abc', cursor_direction: 'after' });
  assert.equal(query().get('cursorDirection'), 'after');
  assert.equal(query().has('cursor_direction'), false);
});

test('an opaque cursor is URL-encoded and arrives intact', async () => {
  const cursor = 'eyJ2IjoiYStiLz0ifQ==&x=1';
  respond({ body: { success: true, data: [] } });
  await client().records.query(APP, 3, { cursor });
  assert.equal(query().get('cursor'), cursor);
  assert.equal(query().has('x'), false, 'the cursor must not leak into a second parameter');
});

test('no direction is sent when none is given, so the server default (after) applies', async () => {
  respond({ body: { success: true, data: [] } });
  await client().records.query(APP, 3, { cursor: 'abc' });
  assert.equal(query().has('cursorDirection'), false);
});

test('order, skip and includeTotal=false are sent; includeTotal=true is left to the default', async () => {
  respond({ body: { success: true, data: [] } });
  await client().records.query(APP, 3, { order: '-created_at', skip: 40, includeTotal: false });
  assert.equal(query().get('order'), '-created_at');
  assert.equal(query().get('skip'), '40');
  assert.equal(query().get('includeTotal'), 'false');

  respond({ body: { success: true, data: [] } });
  await client().records.query(APP, 3, { includeTotal: true, include_total: false });
  assert.equal(query().has('includeTotal'), false, 'the camelCase option wins over its alias');
});

test('a query with no parameters sends no query string', async () => {
  respond({ body: { success: true, data: [] } });
  await client().records.query(APP, 3);
  assert.equal(new URL(seen.url).search, '');
});

test('an invalid direction is refused by the server as a 422 on cursorDirection', async () => {
  respond({
    status: 422,
    body: {
      success: false,
      message: 'Validation failed.',
      code: 'VALIDATION_ERROR',
      errors: { cursorDirection: ['cursorDirection must be "after" or "before".'] },
    },
  });
  // Plain JS can still pass the old value; the server is the authority.
  await assert.rejects(
    () => client().records.query(APP, 3, { cursor: 'abc', cursorDirection: 'next' }),
    (e) => e instanceof MoziaError && e.status === 422 && e.errors.cursorDirection.length === 1,
  );
  assert.equal(query().get('cursorDirection'), 'next', 'the SDK does not rewrite the value');
});

test('cursor pagination metadata is passed through as the server returns it', async () => {
  const meta = { limit: 2, skip: 0, next_cursor: 'n1', prev_cursor: null };
  respond({ body: { success: true, data: [{ id: 1 }, { id: 2 }], meta } });
  const res = await client().records.query(APP, 3, { cursor: 'c', limit: 2 });
  assert.deepEqual(res.meta, meta);
  assert.equal('total' in res.meta, false, 'total is omitted when the server skips the count');
});

// --- ApiResponse::deletedResponse: deletes answer 200 with a message ------------------

test('records.delete resolves to the success message the server sends', async () => {
  respond({ body: { success: true, message: 'Record deleted successfully.' } });
  const res = await client().records.delete(APP, 3, 11);
  assert.deepEqual(res, { success: true, message: 'Record deleted successfully.' });
});

test('files.delete resolves to the success message and uses DELETE', async () => {
  respond({ body: { success: true, message: 'File deleted successfully.' } });
  const res = await client().withSession('tok').files.delete(APP, 5);
  assert.equal(seen.init.method, 'DELETE');
  assert.match(seen.url, /\/api\/apps\/7\/files\/5$/);
  assert.equal(res.message, 'File deleted successfully.');
});

test('a 204 still resolves to undefined', async () => {
  respond({ status: 204 });
  assert.equal(await client().records.delete(APP, 3, 11), undefined);
});

// --- FileResource -------------------------------------------------------------------

test('file metadata is decoded as FileResource returns it, with no storage path', async () => {
  const file = {
    id: 5, app_id: 7, app_user_id: 12, filename: 'a.png', mime_type: 'image/png', size: 4,
    created_at: '2026-11-01T00:00:00.000000Z', updated_at: '2026-11-01T00:00:00.000000Z',
  };
  respond({ body: { success: true, data: [file], meta: { limit: 20, skip: 0, total: 1 } } });
  const res = await client().withSession('tok').files.list(APP);
  assert.deepEqual(res.data[0], file);
  assert.equal(new URL(seen.url).searchParams.get('skip'), '0');
});

test('files.upload sends multipart without forcing a JSON content type', async () => {
  respond({ status: 201, body: { success: true, data: { id: 9 } } });
  await client().withSession('tok').files.upload(APP, new Blob([new Uint8Array([1, 2])]), 'b.bin');
  assert.ok(seen.init.body instanceof FormData);
  assert.equal(seen.headers['Content-Type'], undefined, 'fetch must set the multipart boundary');
  assert.equal(seen.headers['X-Mozia-Session-Token'], 'tok');
});

test('files.download sends both credentials and surfaces a refusal as MoziaError', async () => {
  respond({ status: 403, body: { success: false, message: 'Forbidden.', code: 'FORBIDDEN' } });
  await assert.rejects(
    () => client().withSession('tok').files.download(APP, 5),
    (e) => e instanceof MoziaError && e.status === 403 && e.code === 'FORBIDDEN',
  );
  assert.equal(seen.headers['X-Mozia-App-Key'], 'mz_js_key');
  assert.equal(seen.headers['X-Mozia-Session-Token'], 'tok');
});

// --- Error normalization (bootstrap/app.php renderers, ApiResponse::statusToCode) -----

test('a server-supplied code is kept', async () => {
  respond({ status: 503, body: { success: false, message: 'x', code: 'REALTIME_UNAVAILABLE' } });
  await assert.rejects(() => client().records.query(APP, 3), (e) => e.code === 'REALTIME_UNAVAILABLE');
});

test('a 413 with an HTML body from the web server still has a code', async () => {
  respond({ status: 413, html: true });
  await assert.rejects(
    () => client().withSession('tok').files.upload(APP, new Blob(['x']), 'big.bin'),
    (e) => e instanceof MoziaError && e.status === 413 && e.code === 'PAYLOAD_TOO_LARGE'
      && e.message === 'Request failed: 413',
  );
});

test('a 429 carries RATE_LIMIT and the Retry-After seconds', async () => {
  respond({ status: 429, headers: { 'Retry-After': '30' }, body: { success: false, message: 'Too Many Attempts.', code: 'RATE_LIMIT' } });
  await assert.rejects(
    () => client().auth.login(APP, { email: 'a@b.test', password: 'x' }),
    (e) => e.status === 429 && e.code === 'RATE_LIMIT' && e.retryAfter === 30,
  );
});

test('a 429 without a body or Retry-After still has a code and no retryAfter', async () => {
  respond({ status: 429, html: true });
  await assert.rejects(
    () => client().records.query(APP, 3),
    (e) => e.code === 'RATE_LIMIT' && e.retryAfter === undefined,
  );
});

test('push and functions never reach the server from a client (D1); no privileged header exists', async () => {
  // Core 1.0 serves them only to a server key (X-Mozia-Api-Key), which a client must never
  // hold; the SDK therefore refuses locally instead of collecting a 401.
  seen = undefined;
  respond({ status: 401, body: { success: false, message: 'Unauthenticated.', code: 'UNAUTHENTICATED' } });
  await assert.rejects(() => client().push.send(APP, { title: 't', body: 'b' }), (e) => e.code === 'CLIENT_UNSUPPORTED' && e.status === 0);
  await assert.rejects(() => client().functions.invoke(APP, 'f'), (e) => e.code === 'CLIENT_UNSUPPORTED' && e.status === 0);
  assert.equal(seen, undefined, 'no request was sent');
});

// --- AppAuthController: signup response ---------------------------------------------

test('a signup response with an installation decodes the session and installation', async () => {
  respond({
    status: 201,
    body: {
      success: true,
      message: 'Account created successfully.',
      data: {
        user: { id: 3, name: 'Ada', email: 'ada@example.test', email_verified_at: null },
        session_token: 'mz_session_x',
        session: { id: 4, expires_at: '2026-12-01T00:00:00.000000Z' },
        installation: { id: 8, device_type: 'android' },
      },
    },
  });
  const res = await client().auth.signup(APP, {
    name: 'Ada', email: 'ada@example.test', password: 'correct-horse', passwordConfirmation: 'correct-horse',
    deviceInfo: { deviceName: 'Pixel 8', os: 'Android 14' },
  });
  assert.equal(res.data.session_token, 'mz_session_x');
  assert.equal(res.data.installation.device_type, 'android');
  const sent = JSON.parse(seen.init.body);
  assert.deepEqual(Object.keys(sent).sort(), ['device_info', 'email', 'name', 'password', 'password_confirmation']);
});

test('signup never sends the legacy username or data fields, even from untyped callers', async () => {
  respond({ status: 201, body: { success: true, data: { user: { id: 1 }, session_token: 't' } } });
  await client().auth.signup(APP, {
    name: 'Ada', email: 'ada@example.test', password: 'p', passwordConfirmation: 'p',
    username: 'ada', data: { plan: 'free' },
  });
  const sent = JSON.parse(seen.init.body);
  assert.equal('username' in sent, false);
  assert.equal('data' in sent, false);
});
