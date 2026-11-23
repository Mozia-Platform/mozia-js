// LIVE, opt-in: a real 429 from Core's per-IP failed-login limiter, surfaced as MoziaError.
//
// It spends the caller IP's failed-login budget (15/min) for a minute, so it runs only with
// MOZIA_LIVE_RATE_LIMIT=1, last, against a DISPOSABLE server.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Mozia, MoziaError } from '../../dist/index.js';
import { provision } from './provision.js';

const BASE = process.env.MOZIA_LIVE_URL;

if (!BASE || process.env.MOZIA_LIVE_RATE_LIMIT !== '1') {
  test('live rate limit', { skip: 'MOZIA_LIVE_URL and MOZIA_LIVE_RATE_LIMIT=1 are not both set' }, () => {});
} else {
  test('repeated failed logins end in 429 RATE_LIMIT, typed, with retryAfter when the server sends it', async (t) => {
    const env = await provision(BASE, {});
    const anon = new Mozia({ serverURL: BASE, appKey: env.clientKey });
    let limited;
    for (let i = 0; i < 30 && !limited; i += 1) {
      try {
        await anon.auth.login(env.appId, { email: `nobody${i}@example.com`, password: 'wrong-password' });
      } catch (e) {
        assert.ok(e instanceof MoziaError, String(e));
        if (e.status === 429) limited = e;
        else assert.equal(e.status, 422);
      }
    }
    assert.ok(limited, 'no 429 within 30 failed logins');
    assert.equal(limited.code, 'RATE_LIMIT');
    t.diagnostic(`429 message=${JSON.stringify(limited.message)} retryAfter=${limited.retryAfter}`);
    const raw = await fetch(`${BASE}/api/apps/${env.appId}/auth/login`, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'X-Mozia-App-Key': env.clientKey },
      body: JSON.stringify({ email: 'nobody@example.com', password: 'wrong-password' }),
    });
    t.diagnostic(`raw 429 Retry-After header=${raw.headers.get('retry-after')} X-RateLimit-Limit=${raw.headers.get('x-ratelimit-limit')}`);
    assert.equal(raw.status, 429);
    if (raw.headers.get('retry-after') !== null) {
      assert.equal(typeof limited.retryAfter, 'number');
    }
  });
}
