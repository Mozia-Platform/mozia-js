import test from 'node:test';
import assert from 'node:assert/strict';
import { Mozia, MoziaError } from '../dist/index.js';

/**
 * The server validates signup with `name`, `email`, `password` and `confirmed`, so the
 * exact body matters: a missing `password_confirmation` is a 422, not a soft warning.
 * These assert what actually goes on the wire.
 */
function captureFetch() {
  const calls = [];

  globalThis.fetch = async (url, init) => {
    calls.push({ url, init, body: init?.body ? JSON.parse(init.body) : undefined });

    return {
      ok: true,
      status: 201,
      json: async () => ({
        success: true,
        data: {
          user: { id: 1, name: 'Ada', email: 'ada@example.test', email_verified_at: null },
          session_token: 'mz_session_test',
          session: { id: 9, expires_at: '2026-12-01T00:00:00.000Z' },
        },
        message: 'Account created successfully.',
      }),
    };
  };

  return calls;
}

function client() {
  return new Mozia({ serverURL: 'https://mozia.test', appKey: 'mz_js_test' });
}

test('signup sends exactly the fields the server validates', async () => {
  const calls = captureFetch();

  await client().auth.signup(1, {
    name: 'Ada Lovelace',
    email: 'ada@example.test',
    password: 'correct-horse',
    passwordConfirmation: 'correct-horse',
  });

  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /\/api\/apps\/1\/auth\/signup$/);
  assert.equal(calls[0].init.method, 'POST');

  assert.deepEqual(calls[0].body, {
    name: 'Ada Lovelace',
    email: 'ada@example.test',
    password: 'correct-horse',
    password_confirmation: 'correct-horse',
  });
});

test('passwordConfirmation is sent as password_confirmation, not dropped', async () => {
  const calls = captureFetch();

  await client().auth.signup(1, {
    name: 'Ada',
    email: 'ada@example.test',
    password: 'correct-horse',
    passwordConfirmation: 'correct-horse',
  });

  // The whole defect was that this key never reached the server.
  assert.ok('password_confirmation' in calls[0].body);
  assert.equal(calls[0].body.password_confirmation, 'correct-horse');
  assert.ok(!('passwordConfirmation' in calls[0].body));
});

test('a mismatched confirmation is sent as given, for the server to reject', async () => {
  const calls = captureFetch();

  await client().auth.signup(1, {
    name: 'Ada',
    email: 'ada@example.test',
    password: 'correct-horse',
    passwordConfirmation: 'something-else',
  });

  // The SDK must not "helpfully" paper over a mismatch by copying password across.
  assert.equal(calls[0].body.password, 'correct-horse');
  assert.equal(calls[0].body.password_confirmation, 'something-else');
});

test('device info is converted to the snake_case the server accepts', async () => {
  const calls = captureFetch();

  await client().auth.signup(1, {
    name: 'Ada',
    email: 'ada@example.test',
    password: 'correct-horse',
    passwordConfirmation: 'correct-horse',
    deviceInfo: { deviceName: 'Pixel 8', os: 'Android 14', browser: 'Chrome' },
  });

  assert.deepEqual(calls[0].body.device_info, {
    device_name: 'Pixel 8',
    os: 'Android 14',
    browser: 'Chrome',
  });
});

test('device info is omitted entirely when not given', async () => {
  const calls = captureFetch();

  await client().auth.signup(1, {
    name: 'Ada',
    email: 'ada@example.test',
    password: 'correct-horse',
    passwordConfirmation: 'correct-horse',
  });

  assert.ok(!('device_info' in calls[0].body));
});

test('login sends email and password, and no username field', async () => {
  const calls = captureFetch();

  await client().auth.login(1, { email: 'ada@example.test', password: 'correct-horse' });

  assert.deepEqual(calls[0].body, {
    email: 'ada@example.test',
    password: 'correct-horse',
  });
});

test('a 422 surfaces the field errors the server returned', async () => {
  globalThis.fetch = async () => ({
    ok: false,
    status: 422,
    json: async () => ({
      success: false,
      message: 'Validation failed.',
      code: 'VALIDATION_ERROR',
      errors: {
        password: ['The password field confirmation does not match.'],
        name: ['The name field is required.'],
      },
    }),
  });

  await assert.rejects(
    () => client().auth.signup(1, {
      name: '',
      email: 'ada@example.test',
      password: 'correct-horse',
      passwordConfirmation: 'nope',
    }),
    (error) => {
      assert.ok(error instanceof MoziaError);
      assert.equal(error.status, 422);
      assert.equal(error.code, 'VALIDATION_ERROR');
      assert.deepEqual(error.errors.password, ['The password field confirmation does not match.']);
      assert.deepEqual(error.errors.name, ['The name field is required.']);
      return true;
    },
  );
});

test('a duplicate email surfaces as a 422 on the email field', async () => {
  globalThis.fetch = async () => ({
    ok: false,
    status: 422,
    json: async () => ({
      success: false,
      message: 'Validation failed.',
      errors: { email: ['This email is already registered for this app.'] },
    }),
  });

  await assert.rejects(
    () => client().auth.signup(1, {
      name: 'Ada',
      email: 'taken@example.test',
      password: 'correct-horse',
      passwordConfirmation: 'correct-horse',
    }),
    (error) => {
      assert.equal(error.status, 422);
      assert.deepEqual(error.errors.email, ['This email is already registered for this app.']);
      return true;
    },
  );
});

test('the session token from signup is usable for an authenticated client', async () => {
  const calls = captureFetch();
  const mozia = client();

  const { data } = await mozia.auth.signup(1, {
    name: 'Ada',
    email: 'ada@example.test',
    password: 'correct-horse',
    passwordConfirmation: 'correct-horse',
  });

  assert.equal(data.session_token, 'mz_session_test');

  const session = mozia.withSession(data.session_token);
  await session.records.query(1, 1, { limit: 5 });

  const headers = calls.at(-1).init.headers;
  assert.equal(headers['X-Mozia-Session-Token'], 'mz_session_test');
  assert.equal(headers['X-Mozia-App-Key'], 'mz_js_test');
});
