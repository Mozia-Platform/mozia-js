<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/mozia-wordmark-panel.png">
    <img src=".github/assets/mozia-wordmark.png" alt="Mozia" width="320">
  </picture>
</p>

<p align="center">
  <strong>Your Backend. Your Database. Your Hosting.</strong>
</p>

<p align="center">The JavaScript and TypeScript client for Mozia — auth, records, files, push, functions and live queries.</p>

---

> **Availability.** On npm at **0.2.0**. This branch declares **0.1.0**; the newer work lives on the stabilization branch. Check which version you have before relying on anything here.

Mozia JavaScript/TypeScript SDK for MBaaS — a thin wrapper around the Mozia API.

## Installation

**`0.3.0` is not published.** npm has `0.2.0`, which predates the Mozia Core 1.0 contract
(its signup is refused with 422 on every call), so install this version from source:

```bash
git clone https://github.com/Mozia-Platform/mozia-js.git
cd mozia-js && npm ci && npm run build && npm pack   # then: npm install ./mozia-js-0.3.0.tgz
```

Requires Mozia Core 1.0 (`v1.0.0-rc1`) and a runtime with `fetch`, `FormData` and `Blob`
(browsers, React Native, Node 18+).

The package is **ESM only**. Use `import`. `require('@mozia/js')` works only where Node loads
ES modules synchronously (Node 20.19+ or 22.12+). Under Jest, let it be transformed:
`transformIgnorePatterns: ['/node_modules/(?!@mozia/js)']`; the default Jest configuration does
not transform `node_modules` and cannot load it.

## Quick Start

```ts
import { Mozia } from '@mozia/js';

const mozia = new Mozia({
  serverURL: 'https://your-mozia-server.com',
  appKey: 'your-public-client-key', // a public key type; see Key safety
});

// Auth — the signup field is `name`, not `username`, and the
// confirmation is sent as `password_confirmation` for you.
await mozia.auth.signup(appId, {
  name: 'Ada Lovelace',
  email: 'user@example.com',
  password: 'secret',
  passwordConfirmation: 'secret',
});

const { data } = await mozia.auth.login(appId, {
  email: 'user@example.com',
  password: 'secret',
});
const client = mozia.withSession(data.session_token);

// Records
const { data: records } = await client.records.query(appId, collectionId, {
  where: { status: 'active' },
  limit: 10,
  includeTotal: false,
});
await client.records.create(appId, collectionId, { title: 'Hello' });
await client.records.patch(appId, collectionId, recordId, { status: 'archived' });

// Files
await client.files.upload(appId, fileBlob, 'photo.jpg');
const downloaded = await client.files.download(appId, fileId);

// LiveQuery (realtime, Beta)
const unsubscribe = await client.livequery.subscribe(
  appId,
  'posts',
  { where: { status: 'published' }, order: '-createdAt' },
  {
    onEnter: (r) => console.log('created', r),
    onUpdate: (r) => console.log('updated', r),
    onLeave: (r) => console.log('deleted', r),
    onError: (e) => console.warn(e.code, e.message),
  }
);
// later: await unsubscribe();
```

## Key safety

`appKey` in a client application must be a **public** key type — `javascript_key`,
`client_key` or `dotnet_key`. Never ship a secret key (`rest_api_key`, `master_key`,
`webhook_key`, `file_key`): a key compiled into an app or served in a bundle can be read
from it, and secret keys carry write access to every record in the app.

A public key authorizes reads and realtime subscriptions **only on collections that have been
opened to public keys**. It can also list the collections it
is allowed to see. Nothing is open by default: a collection that has not been
granted `public_key_permissions.read` answers 404, the same answer it gives for a collection that
does not exist.

**Record writes and file uploads require an app-user session token** — sign the user in, then use
the session client — and those collections need `app_user_permissions` too. The server applies the
record ACL on top of both.

Grant access with `mozia collections permissions --app <id> --collection <id> --public-read`
(or `--app-user create,read`), or a `PUT /api/apps/{app}/collections/{id}` using a server-side key.

## Sessions

`auth.signup` and `auth.login` return `data.session_token`. `withSession(token)` returns a new
client that sends it as `X-Mozia-Session-Token` on every request, alongside the app key; the
original client is not changed. `auth.logout` revokes the session server-side.

## Pagination

`records.query` takes `where`, `order` (`-field` for descending), `limit` (default 20),
`skip`, `cursor`, `cursorDirection` (`'after'`, the default, or `'before'`) and
`includeTotal`. `meta` carries `limit` and `skip`, `total` unless `includeTotal: false`, and
`next_cursor` / `prev_cursor` when a cursor was sent. A cursor cannot be combined with
`skip`, and supports at most one `order` field; the server answers 422 otherwise.

## Errors

Every failed request rejects with `MoziaError`: `status`, `code`, `errors` (per-field
messages on a 422) and `retryAfter` (seconds, on a 429 that sends `Retry-After`). `code` is
the server's — `UNAUTHENTICATED`, `FORBIDDEN`, `NOT_FOUND`, `VALIDATION_ERROR`,
`PAYLOAD_TOO_LARGE`, `RATE_LIMIT`, `SERVICE_UNAVAILABLE`, `REALTIME_UNAVAILABLE` and so on — or,
when a proxy answered without Mozia's JSON body, the same code derived from the status.

A collection the caller may not read answers **404**, the same as one that does not exist.
Deletes resolve to `{ success, message }`.

## API

- **Auth**: `signup`, `login`, `logout`, `me`, `withSession`
- **Records**: `query`, `get`, `create`, `update`, `patch`, `delete`
- **Files**: `list`, `upload`, `download`, `getUrl` (deprecated), `delete`
- **LiveQuery**: `subscribe` (realtime record events, Beta)

Browser and mobile file operations require an authenticated app-user client created with
`withSession(...)`: a public key alone cannot list, upload or read files, and an app user lists
only their own uploads. File metadata never includes the storage path. A file over 50 MiB is
refused with 422.

### Not available from a client in Core 1.0

`push.send`, `push.register` and `functions.invoke` remain for compatibility but are
**deprecated**. Their routes are privileged and accept only a secret key in
`X-Mozia-Api-Key`, which this SDK never sends, so they are refused with 401. Core 1.0 also
has no push provider (`push/send` answers 501) and Cloud Code is disabled (503). Do not
ship a secret key to work around this.

### LiveQuery (Beta)

Realtime needs a Pusher-protocol WebSocket server (Laravel Reverb) that the operator runs
alongside Core; without one, `subscribe` rejects with 503 `REALTIME_UNAVAILABLE`. Pass its
connection options to the client:

```ts
const mozia = new Mozia({
  serverURL: 'https://your-mozia-server.com',
  appKey: 'your-public-client-key',
  reverbKey: 'your-reverb-app-key', // the Reverb app key, which is public
  reverbHost: 'reverb.your-server.com',
  reverbPort: 443,
  reverbSecure: true,
});
```

Subscriptions use opaque private channels returned by the server; the SDK never constructs a
channel name, and channel authorization is bound to the connection that subscribed.

Limitations in Core 1.0:

- Delivery is **best effort and at most once**. There is no replay: events published while the
  socket is down are lost. Load the current rows with `records.query`, then apply events.
- `subscribe` resolves when the server has registered the subscription. The WebSocket and
  channel authorization complete afterwards: `onReady` fires once the channel is joined — no
  event can arrive before it — and again whenever it is re-joined after an outage. Failures
  arrive on `onError` with code
  `FORBIDDEN` / `UNAUTHENTICATED` (permanent), `REALTIME_TRANSPORT_UNAVAILABLE` (the socket
  keeps retrying) or `REALTIME_SUBSCRIPTION_EXPIRED` (permanent; subscribe again).
- There is no automatic renewal after an expiry or an authorization failure.
