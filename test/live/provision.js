// Shared setup for the live suites: a dashboard developer, an app, keys and collections,
// created over the real HTTP API of a disposable server. Not a test file itself.
//
// The server must allow dashboard registration (MOZIA_REGISTRATION_ENABLED=true), which is
// off by default in Core 1.0 -- acceptable only on a throwaway instance.
export async function provision(BASE, collections) {
  const cookies = {};
  const jar = () => Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; ');
  const absorb = (res) => {
    for (const c of res.headers.getSetCookie?.() ?? []) {
      const [kv] = c.split(';'); const i = kv.indexOf('=');
      cookies[kv.slice(0, i)] = kv.slice(i + 1);
    }
  };
  const web = async (path, opts = {}) => {
    const res = await fetch(BASE + path, {
      ...opts, redirect: 'manual',
      headers: {
        Accept: 'application/json', 'Content-Type': 'application/json',
        'X-XSRF-TOKEN': decodeURIComponent(cookies['XSRF-TOKEN'] ?? ''),
        Referer: BASE + '/', Cookie: jar(), ...(opts.headers ?? {}),
      },
    });
    absorb(res);
    return res;
  };

  absorb(await fetch(BASE + '/login', { headers: { Accept: 'text/html' } }));
  const r = await web('/register', { method: 'POST', body: JSON.stringify({
    name: 'Live Dev', email: `live${Date.now()}${Math.random().toString(16).slice(2, 6)}@example.com`,
    password: 'Password123!', password_confirmation: 'Password123!' }) });
  if (![200, 201, 204, 302].includes(r.status)) throw new Error(`register -> ${r.status}`);

  const appRes = await web('/api/apps', { method: 'POST', body: JSON.stringify({ name: `Live App ${Date.now()}-${Math.random().toString(16).slice(2, 6)}` }) });
  const app = await appRes.json().catch(() => null);
  const appId = app?.data?.id ?? app?.id;
  if (!appId) throw new Error(`create app -> ${appRes.status} ${JSON.stringify(app)?.slice(0, 300)}`);

  const mint = async (t) => {
    const j = await (await web(`/api/apps/${appId}/keys`, { method: 'POST', body: JSON.stringify({ key_type: t }) })).json();
    return j?.data?.raw_key ?? j?.raw_key;
  };
  const clientKey = await mint('client_key');
  const restKey = await mint('rest_api_key');
  if (!clientKey || !restKey) throw new Error('keys not minted');

  const ids = {};
  for (const [name, body] of Object.entries(collections)) {
    const res = await web(`/api/apps/${appId}/collections`, { method: 'POST', body: JSON.stringify({ name, ...body }) });
    const j = await res.json();
    ids[name] = j?.data?.id ?? j?.id;
    if (!ids[name]) throw new Error(`collection ${name} -> ${res.status} ${JSON.stringify(j)}`);
  }

  return { appId, clientKey, restKey, collections: ids };
}

export const waitFor = async (predicate, ms = 8000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (predicate()) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return predicate();
};

// Core limits app signups to 10 a minute per IP (FortifyServiceProvider `app-signup`), and a
// full live run signs up more users than that from one address. A suite's setup therefore
// waits out the window once on a 429 instead of failing; any other error, or a second 429,
// still fails. Core sends no Retry-After on that 429, so the wait is the window itself.
export async function signupWithLimiterWait(client, appId, params, waitMs = 61000) {
  try {
    return await client.auth.signup(appId, params);
  } catch (e) {
    if (e?.status !== 429) throw e;
    await new Promise((r) => setTimeout(r, (e.retryAfter ?? 0) * 1000 || waitMs));
    return client.auth.signup(appId, params);
  }
}
