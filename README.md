# @mozia/js

Mozia JavaScript/TypeScript SDK for MBaaS — a thin wrapper around the Mozia API.

## Installation

```bash
npm install @mozia/js
```

## Quick Start

```ts
import { Mozia } from '@mozia/js';

const mozia = new Mozia({
  serverURL: 'https://your-mozia-server.com',
  appKey: 'your-app-key',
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

// Push
await client.push.send(appId, { title: 'Hi', body: 'Hello!' });
await client.push.register(appId, {
  device_token: 'fcm-token',
  device_type: 'android',
});

// Cloud Functions
await client.functions.invoke(appId, 'myFunction', { foo: 'bar' });

// LiveQuery (realtime)
const unsubscribe = await mozia.livequery.subscribe(
  appId,
  'posts',
  { where: { status: 'published' }, order: '-createdAt' },
  {
    onEnter: (r) => console.log('created', r),
    onUpdate: (r) => console.log('updated', r),
    onLeave: (r) => console.log('deleted', r),
  }
);
// later: await unsubscribe();
```

## Key safety

`appKey` in a client application must be a **public** key type — `javascript_key`,
`client_key` or `dotnet_key`. Never ship a secret key (`rest_api_key`, `master_key`,
`webhook_key`, `file_key`): a key compiled into an app or served in a bundle can be read
from it, and secret keys carry write access to every record in the app.

A public key authorizes analytics and payment intents, and reads plus realtime subscriptions
**only on collections that have been opened to public keys**. It can also list the collections it
is allowed to see. Nothing is open by default: a collection that has not been
granted `public_key_permissions.read` answers 404, the same answer it gives for a collection that
does not exist.

**Record writes and file uploads require an app-user session token** — sign the user in, then use
the session client — and those collections need `app_user_permissions` too. The server applies the
record ACL on top of both.

Grant access with `mozia collections permissions --app <id> --collection <id> --public-read`
(or `--app-user create,read`), or a `PUT /api/apps/{app}/collections/{id}` using a server-side key.

## API

- **Auth**: `signup`, `login`, `logout`, `me`, `withSession`
- **Records**: `query`, `get`, `create`, `update`, `patch`, `delete`
- **Files**: `list`, `upload`, `download`, `getUrl` (deprecated), `delete`

Browser and mobile file operations require an authenticated app-user client created with `withSession(...)`. Public client/JavaScript keys alone cannot list or access files. Trusted server-side REST, file, admin, and master keys retain capability-scoped app-wide access.
- **Push**: `send`, `register`
- **Functions**: `invoke`
- **LiveQuery**: `subscribe` (realtime record events)

### LiveQuery config

For WebSocket connection, pass compatible broadcaster options. The OSS core does not bundle a websocket server, so install and operate Laravel Reverb or another compatible transport separately:

Realtime subscriptions use server-returned opaque private channels. The SDK never constructs collection channels, binds authorization to its connection ID, and stops reconnecting after a permanent `401` or `403` authorization failure.

```ts
const mozia = new Mozia({
  serverURL: 'https://your-mozia-server.com',
  appKey: 'your-app-key',
  reverbKey: 'your-reverb-key',
  reverbHost: 'reverb.your-server.com',
  reverbPort: 443,
  reverbSecure: true,
});
```
