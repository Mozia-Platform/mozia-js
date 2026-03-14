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

// Auth
const { data } = await mozia.auth.login(appId, {
  email: 'user@example.com',
  password: 'secret',
});
const client = mozia.withSession(data.session_token);

// Records
const { data: records } = await client.records.query(appId, collectionId, {
  where: { status: 'active' },
  limit: 10,
});
await client.records.create(appId, collectionId, { title: 'Hello' });

// Files
await client.files.upload(appId, fileBlob, 'photo.jpg');

// Push
await client.push.send(appId, { title: 'Hi', body: 'Hello!' });
await client.push.register(appId, {
  device_token: 'fcm-token',
  device_type: 'android',
});

// Cloud Functions
await client.functions.invoke(appId, 'myFunction', { foo: 'bar' });
```

## API

- **Auth**: `signup`, `login`, `logout`, `me`, `withSession`
- **Records**: `query`, `get`, `create`, `update`, `delete`
- **Files**: `list`, `upload`, `getUrl`, `delete`
- **Push**: `send`, `register`
- **Functions**: `invoke`
