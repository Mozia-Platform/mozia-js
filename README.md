<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/mozia-wordmark-panel.png">
    <img src=".github/assets/mozia-wordmark.png" alt="Mozia" width="320">
  </picture>
</p>

<h1 align="center">Mozia JavaScript SDK</h1>

<p align="center">
  The JavaScript and TypeScript client for Mozia Core: app-user auth, records, files and realtime.<br>
  <strong>Your Backend. Your Database. Your Hosting.</strong>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@mozia/js"><img src="https://img.shields.io/npm/v/@mozia/js?color=0157FB&label=npm" alt="npm version"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-051A47" alt="License: Apache-2.0"></a>
</p>

`@mozia/js` is a thin, typed wrapper around the Mozia Core HTTP API for browser, Node and
React Native apps. It signs app users in, reads and writes records under the collection
permissions you grant, uploads files, and subscribes to record changes. It runs with a
**public** app key only; server-side work stays on your server.

| | |
|---|---|
| **Version** | `0.4.0` |
| **Mozia Core** | 1.0.0 or later (Core 1.1.0 adds no client-facing changes) |
| **Runtimes** | Browsers, React Native, Node 18+ (ESM only) |
| **Realtime** | Beta: needs a Laravel Reverb server next to Core |

## Quick start

**1. Install**

```bash
npm install @mozia/js@^0.4.0
```

Use 0.4.0 or later: 0.1.0 and 0.2.0 predate the Core 1.0 contract (their signup is refused
with 422).

**2. Create a client** with your server URL and a **public** client key from the Mozia
Dashboard (an app's ID is shown there too).

```ts
import { Mozia } from '@mozia/js';

const appId = 1;
const mozia = new Mozia({
  serverURL: 'https://mozia.example.com',
  appKey: 'mz_client_…', // a public key; never a secret one
});
```

**3. Sign a user in and read records**

```ts
const { data } = await mozia.auth.login(appId, {
  email: 'ada@example.com',
  password: 'correct horse battery staple',
});

const client = mozia.withSession(data.session_token);

const postsCollectionId = 3;
const { data: posts, meta } = await client.records.query(appId, postsCollectionId, {
  where: { status: 'published' },
  order: '-createdAt',
  limit: 10,
});
```

Nothing is readable until a collection is opened to public keys or app users; see
[Keys and permissions](#keys-and-permissions).

## Keys and permissions

Ship only a **public** key type in a client: `client_key`, `javascript_key` or `dotnet_key`.
Never put a secret key (`rest_api_key`, `master_key`, `webhook_key`, `file_key`) in a browser
bundle or a mobile app: anyone can extract it, and it can write every record in the app.

- A public key can read, and subscribe to, **only collections opened to public keys**. A
  collection that isn't open answers 404, the same as one that doesn't exist.
- **Record writes and file uploads need an app-user session**, and the collection must grant
  `app_user_permissions`. The record ACL applies on top.
- Open a collection with the Mozia CLI, for example
  `mozia collections permissions --app 1 --collection 3 --public-read` (or
  `--app-user create,read`), or with `PUT /api/apps/{app}/collections/{id}` from your server.

Collections themselves are created in the Dashboard, with the CLI, or by your server; the SDK
addresses them by numeric ID.

## Authentication and sessions

| Method | What it does |
|---|---|
| `auth.signup(appId, { name, email, password, passwordConfirmation })` | Creates an app user; returns `data.session_token` |
| `auth.login(appId, { email, password })` | Signs in; returns `data.session_token` |
| `withSession(token)` | Returns a new client that sends `X-Mozia-Session-Token`; the original is unchanged |
| `auth.me(appId)` | The signed-in user |
| `auth.logout(appId)` | Revokes the session on the server |

The SDK keeps no session state of its own: store the token where your app keeps credentials and
create a session client from it.

When a session is revoked (logout, expiry, or an admin's **Sign out everywhere**), the next
request rejects with status 401 and code `UNAUTHENTICATED`, and live subscriptions on that
session stop with `UNAUTHENTICATED` or `FORBIDDEN` on `onError`. Sign the user in again.

## Records

```ts
const { data: created } = await client.records.create(appId, postsCollectionId, {
  title: 'Hello Mozia',
  status: 'draft',
});

await client.records.patch(appId, postsCollectionId, created.id, { status: 'published' });
const { data: one } = await client.records.get(appId, postsCollectionId, created.id);
await client.records.delete(appId, postsCollectionId, created.id);
```

## Search

Full-text search across the records the caller may read (`GET /search`). It returns a
paginated page in the same shape as `query`; hidden fields never contribute a match.

```ts
const { data: hits, meta } = await client.records.search(appId, {
  q: 'launch',
  limit: 20,            // 1–100, default 20
  skip: 0,
  collectionId: postsCollectionId, // optional: restrict to one collection
});
```

`records.query` accepts:

- `where`, with `$or`, `$and` and nested fields such as `author.name`;
- `order`, using `-field` for descending;
- `limit` (default 20) and `skip`;
- `cursor` and `cursorDirection` (`'after'` or `'before'`);
- `includeTotal`.

`meta` carries `limit`, `skip`, `total` (unless `includeTotal: false`) and, with a cursor,
`next_cursor` / `prev_cursor`. A cursor can't be combined with `skip` and supports one `order`
field; the server answers 422 otherwise.

`update` replaces a record's data; `patch` merges fields. Only a record's creator may change its
ACL (`{ acl }` as the last argument).

### A write can return a receipt instead of the record

Since Mozia Core 1.1.2, a create or update returns the record only to a caller that may read it.
A caller that may write but not read (a collaborator named only in `acl.write`, a write-only
"inbox" collection, a key without `records.read`) gets a receipt:
`{ id, app_id, collection_id, readable: false, created_at, updated_at }`, with no `data`, `acl`
or owner. The write still happened.

```ts
import { isReadable } from '@mozia/js';

const { data: written } = await client.records.create(appId, inboxId, { body: 'hi' });
if (isReadable(written)) {
  console.log(written.data.body);
} else {
  // Withheld, not empty: keep what you sent, or read it with a principal that may.
  console.log('stored as', written.id);
}
```

`create`, `update` and `patch` resolve to `Record | MoziaRecordReceipt`, so TypeScript asks you
to narrow before reading `.data`. `get` and `query` always return records.

### `data` is always an object

Core stores a map whose keys are exactly `"0"`, `"1"`, … `"n-1"` (and `{}`) as a JSON list, and a
record whose fields are all hidden from you arrives with `data: []`. The SDK turns `[]` into `{}`
and a non-empty list into a map keyed by index, on REST responses and realtime events alike, so
no value is lost. Values nested inside `data` are passed through as stored: a nested `{}` comes
back as `[]`. Use keys that are not the sequence `0..n-1` (for example `"k0"`), or a list.

## Files

Files need a session client: a public key alone can't list, upload or read them, and an app user
lists only their own uploads.

```ts
const { data: file } = await client.files.upload(appId, blob, 'photo.jpg');
const content = await client.files.download(appId, file.id);
```

- **Default access:** an upload is readable and writable by its uploader only. Pass
  `{ acl: { read: { app_users: [42] } } }` to share it. A file ACL has `read.public`,
  `read.app_users` and `write.app_users`.
- **Size limits:** a file over 50 MiB is refused with 422, and a body over the server's limit
  with 413.
- **Metadata:** never includes the storage path.
- **Methods:** `list`, `upload`, `download`, `delete`. `getUrl` is deprecated.

## Realtime (Beta)

Live record events need a Pusher-protocol WebSocket server (Laravel Reverb) run by the operator
next to Core. Pass its connection options; **all four are required** by `subscribe`:

```ts
const live = new Mozia({
  serverURL: 'https://mozia.example.com',
  appKey: 'mz_client_…',
  reverbKey: 'your-reverb-app-key', // public
  reverbHost: 'reverb.example.com',
  reverbPort: 443,
  reverbSecure: true,
}).withSession(data.session_token);

const unsubscribe = await live.livequery.subscribe(
  appId,
  'posts',
  { where: { status: 'published' } },
  {
    onReady: () => console.log('listening'),
    onEnter: (record) => console.log('created', record),
    onUpdate: (record) => console.log('updated', record),
    onLeave: (record) => console.log('deleted', record),
    onError: (error) => console.warn(error.code, error.message),
  },
);

// later
await unsubscribe();
```

- **Delivery is best effort, at most once, with no replay.** Load current rows with
  `records.query`, then apply events.
- **Readiness:** `subscribe` resolves once the server registered the subscription. `onReady`
  fires when events can arrive, and again after each reconnection.
- **Errors on `onError`:**
  - `UNAUTHENTICATED` / `FORBIDDEN`: permanent, for example a revoked session;
  - `REALTIME_TRANSPORT_UNAVAILABLE`: the socket keeps retrying;
  - `REALTIME_SUBSCRIPTION_EXPIRED`: subscribe again.
- **Without a transport:** if the server has no realtime transport, `subscribe` rejects with 503
  `REALTIME_UNAVAILABLE`; without the four options it rejects with `REALTIME_NOT_CONFIGURED`
  before sending anything.
- **Channels:** opaque private channels issued by the server, bound to the connection that
  subscribed.

`pusher-js` is a dependency, loaded on the first `subscribe`. Bundlers and Node resolve it. It has
no ES module build, so a page that loads the SDK as native modules without a bundler must map it
to its browser build:

```html
<script src="/vendor/pusher-js/dist/web/pusher.js"></script>
<script type="importmap">
  { "imports": { "@mozia/js": "/vendor/mozia-js/dist/index.js", "pusher-js": "/pusher-js-shim.js" } }
</script>
<!-- /pusher-js-shim.js contains: export default globalThis.Pusher; -->
```

## Errors

Every failure rejects with `MoziaError`:

| Property | Meaning |
|---|---|
| `status` | The HTTP status |
| `code` | The server's code, e.g. `UNAUTHENTICATED`, `FORBIDDEN`, `NOT_FOUND`, `VALIDATION_ERROR`, `RATE_LIMIT` |
| `message` | A readable message |
| `errors` | Per-field messages on a 422 |
| `retryAfter` | Seconds, on a 429 that sends `Retry-After` |

```ts
import { MoziaError } from '@mozia/js';

try {
  await client.records.create(appId, postsCollectionId, { title: '' });
} catch (error) {
  if (error instanceof MoziaError && error.code === 'VALIDATION_ERROR') {
    console.log(error.errors);
  }
}
```

`status` is `0` when no HTTP answer was involved:

| `code` | Meaning |
|---|---|
| `NETWORK_ERROR` | No answer (DNS, refused connection, CORS, offline); `cause` holds the platform error |
| `TIMEOUT` | No answer within the `timeoutMs` client option (unset: no SDK timeout) |
| `INVALID_ARGUMENT` | An ID that isn't a positive integer; no request was sent |
| `CLIENT_UNSUPPORTED` | A server-only feature called from a client; no request was sent |
| `REALTIME_NOT_CONFIGURED` / `REALTIME_CLIENT_UNAVAILABLE` | Realtime options missing, or `pusher-js` couldn't be loaded |

A 2xx answer that isn't JSON rejects with `INVALID_RESPONSE`. **The SDK never retries a request
itself**; whether a write may be repeated is your call.

## Not available from a client

Push, device installations and Cloud Functions need a server key, which a client application must
never hold. On the client `Mozia`, `push.send`, `push.register` and `functions.invoke` remain for
source compatibility but are **deprecated**: they reject at once with `CLIENT_UNSUPPORTED` and send
nothing. Call those routes from your own server, never by shipping a server key.

## Server-side push (upcoming Core 1.3.0 — not yet released)

> Preview of the integration for the upcoming **Core 1.3.0**. Push is **not available** in the
> currently published Core or in `@mozia/js` 0.4.0; against an older Core these calls fail clearly
> (`PUSH_UNAVAILABLE`, or `FORBIDDEN`/404 where the route or capability is absent). Documented here
> so server code can be written ahead of the release.

Push sending and installation management are server-side: Core authorizes them only for a **server
key** (`rest_api_key` / `master_key`), never a public key. Use `MoziaServer` from your own backend —
never in a browser, mobile or desktop bundle.

`MoziaServer` is imported from the dedicated server-only entry point, so it never ends up in a
browser or React Native bundle. Keeping it out of the client bundle is a packaging boundary, not a
safety net — it does not stop you from putting a server key in a mobile app, so never do that.

```ts
import { MoziaServer } from '@mozia/js/server'; // server-only; never import this in a client/mobile app

const server = new MoziaServer({
  serverURL: process.env.MOZIA_URL,
  apiKey: process.env.MOZIA_SERVER_KEY, // a server key; keep it off the client
});

// Register a device's real push token (upserts by token; call again to update it).
await server.installations.register(appId, {
  deviceToken: fcmOrApnsToken,
  deviceType: 'android',
  pushType: 'fcm',
  appUserId: 42,
});

// Send to an explicit target. There is no implicit broadcast — state { all: true } for one.
const { data } = await server.push.send(appId, {
  title: 'Order shipped',
  body: 'Your order is on its way.',
  target: { appUserIds: [42] },
  idempotencyKey: 'order-5571-shipped', // a safe replay; a changed request reuses → 409
});

// data.status is 'queued' (or 'scheduled'). Track delivery in history:
const detail = await server.push.getNotification(appId, data.notification_id);
// detail.data.delivery_status_counts, e.g. { provider_accepted: 2, failed: 1 }
```

`provider_accepted` means the **provider** accepted the message, not that the device received it —
there is deliberately no `delivered` status, and `outcome_unknown` may mean a duplicate was
possible. Provider credential configuration stays a dashboard/administrative function and is not
exposed through the SDK.

### Client device self-management (authenticated app user)

An authenticated app user can manage **their own** device installation directly — no server key,
no separate backend. These run with the public app key plus the user's session token
(`withSession`), and Core scopes every call to the caller's own session-bound installation (the
owner is the session's user; a client can never set `app_user_id` or touch another device):

```ts
const session = mozia.withSession(sessionToken); // from auth.login / auth.signup

await session.installations.register(appId, {
  deviceToken: fcmOrApnsToken, // the real token from the device
  deviceType: 'ios',
  pushType: 'apns',
});

await session.installations.updateToken(appId, rotatedToken); // on provider token refresh
await session.installations.updateMetadata(appId, { appVersion: '3.0.0', locale: 'fr' });
await session.installations.remove(appId); // e.g. on sign-out
```

Account switching on a shared device: the new user logs in, gets a session, and re-registers the
device token; Core reassigns the installation to the authenticated new user. Logout also detaches
the device — `auth.logout(appId, true)` removes its installation.

The lighter `deviceInfo` path on `auth.login` / `auth.signup` (`deviceName`, `pushType`,
`appVersion`, `locale`) still records a session installation without a real push token; use the
`installations` API above to attach and rotate the real token.

## Requirements

- **Mozia Core** 1.0.0 or later.
- **Runtime APIs:** `fetch`, `FormData`, `Blob` and `AbortController` (browsers, React Native,
  Node 18+).
- **ESM only.** `require('@mozia/js')` works only where Node loads ES modules synchronously
  (Node 20.19+ or 22.12+).
- **Jest:** transform the package with
  `transformIgnorePatterns: ['/node_modules/(?!@mozia/js)']`.

## Documentation

The Mozia Core docs cover the server side of everything above:

- [JavaScript SDK guide](https://mozia.zossia.com/docs/sdks/javascript)
- [Authentication](https://mozia.zossia.com/docs/guide/authentication)
- [Security and keys](https://mozia.zossia.com/docs/guide/security)
- [Realtime](https://mozia.zossia.com/docs/guide/realtime)
- [API errors](https://mozia.zossia.com/docs/api/errors)

## Development

Building and testing the SDK needs Node 22.18+ or 24.11+ (see `.nvmrc`).

```bash
npm ci
npm run typecheck
npm test            # builds, then runs the contract tests
MOZIA_LIVE_URL=http://127.0.0.1:8133 npm run test:live   # live suite; a DISPOSABLE Core only
```

Changes are listed in [CHANGELOG.md](CHANGELOG.md).

## License

Apache-2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).

Maintained by Mokhlas Hussein ([@iMokhles](https://github.com/iMokhles)) ·
[contact@imokhles.com](mailto:contact@imokhles.com)
