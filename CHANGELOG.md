# Changelog

## Unreleased

For **Mozia Core 1.7.0** record `access_policy` (**BETA**, opt-in). Additive and type-only — no
runtime behavior changed, and a collection with no `access_policy` is unaffected.

### Added

- **`author` on a record.** When a record's collection sets an `access_policy` with
  `author.expose = true`, Core returns a top-level, server-assigned `author` (`{ id, name }`,
  `name` nullable). `MoziaRecord` now carries the optional `author?: RecordAuthor | null`;
  `null` for key/dashboard-written records or a deleted author account, absent when the collection
  exposes no author. The value already passed through the decode boundary; this adds its type.
- **`AccessPolicy` type.** The collection-config shape callers build when they create/update a
  collection through the REST collections API (the JS SDK manages records, not collections). Documents
  `parent` (parent-derived read inheritance), `author` (server-assigned author), and `manage`, with
  the create/update errors `422 ACL_INHERITED` / `422 FIELD_SERVER_ASSIGNED` / `403 PARENT_FORBIDDEN`
  / `422 PARENT_IMMUTABLE`.

## 0.8.1

Maintenance release for **Mozia Core 1.6.1**. Type-only corrections to the Functions Runtime
response types; the SDK's runtime behavior is unchanged.

### Fixed

- **Removed response fields Core never returns.** `MoziaFunction` dropped `app_id`,
  `active_revision_digest`, and `env`; `FunctionInvocation` dropped `app_id` and `updated_at`. Core's
  API responses never carried these, so at runtime they were always `undefined` — the SDK only ever
  *wrote* `env` (on create/update), never read it back. Reading any of them was a latent bug that the
  old types hid. **This is a type-only change**: no runtime behavior changed, and no working call
  breaks. Code that type-accessed one of these perpetually-undefined fields now gets a (correct)
  compile error pointing at the bug. `env` is write-only; use `allow_env` to see the exposed names,
  and the invocation's `id` + route to identify it.

### Release tooling

- Added `npm run preflight` (`scripts/release-preflight.sh`): a permanent pre-publish check covering
  readable pack-file permissions, the client/server boundary on the built artifacts
  (`scripts/check-boundaries.mjs` — the client entry must carry no server-key code), tarball contents
  (both entry points + types present; no source/test/deps), and a clean throwaway-consumer install
  with a strict `tsc` check and a production audit. The boundary check also runs in `prepack`.

## 0.8.0

For **Mozia Core 1.6.0** OSS Functions Runtime (**BETA**). Additive and backward compatible — no
existing API changes.

### Added (M2/M3/M4 integration)

- **M3 — per-function app-user access policy.** `functions.create`/`functions.update` accept
  `appUserAccess` (`{ appUserIds: number[] } | null`), mapped to `app_user_access`. `null` (or omitted)
  means any authenticated app user of the app may invoke a function that opts into `app_user`; a list
  restricts to those app users. Reflected on the `MoziaFunction` result as `app_user_access`.
- **M4 — lifecycle→function target.** `lifecycleHooks.create` accepts `targetKind: 'function'` +
  `targetFunctionId` (after-events only; no `url` required), so an after-hook can invoke a function.
  `LifecycleHook` gains `target_kind` / `target_function_id`, and `url` is now `string | null`.
- **Execution identity.** `functions.create`/`functions.update` accept `executionIdentity`
  (`'caller'` default | `'service'`) and `serviceGrants` (subset of `records.read`/`records.write`),
  reflected on the `MoziaFunction` result. Caller-scoped runs the Core broker as the invoker (an app
  user is bound to their own ACLs); service-scoped is an explicit, manage-authorized identity.
- **`MoziaFunctionContext` / `MoziaFunctionRecord` types** for function authors: the runtime `context`
  a handler receives, including `context.mozia.records.{list,get,create,update,delete}` — the scoped
  Core broker (over stdio, no network), present only when the function has Core access.

### Added (0.7.x — Functions-runtime management)

- **`MoziaServer.functions`** — server-only Functions-runtime management + invocation on the
  privileged server-key transport (`X-Mozia-Api-Key`), requiring the `functions.read` capability for
  reads, `functions.manage` for writes (create/update/delete/deploy/activate/secrets) and
  `functions.invoke` for invocation. Exposed **only** from `@mozia/js/server`; it is NOT exported
  from `@mozia/js` and never enters a client / React Native bundle (verified by the server/client
  boundary test — the client keeps only the pre-existing deprecated `client.functions.invoke` stub).
  Operations mirror `client.lifecycleHooks.*` / `client.webhooks.*`:
  `list`, `create`, `get`, `update`, `delete`, `deployRevision`, `revisions`, `activate`,
  `deactivate`, `setSecret`, `deleteSecret`, `invoke`, `invocations`, `invocation`
  (`/api/apps/{app}/functions` …). A function is addressed by **name or numeric id**.
  - Secrets are **write-only**: `setSecret` answers with only `{ name, secret_version }` and a value
    is never returned on any read. Revision source bytes are never returned either — a revision
    carries its sha256 `digest`, not its `source`.
  - Functions carry per-function config (`timeout_ms`, `memory_mb`, `max_concurrency`,
    `invoke_auth` as a set of `server` / `dashboard` / `app_user`, `allow_net`, `allow_env`, non-secret
    `env`). `deployRevision` adds an immutable revision; `activate` switches the active revision;
    `invoke` runs `sync` (bounded result) or `async` (HTTP 202 queued). `invocations` / `invocation`
    return bounded, secret-redacted status + logs + result.
- **Functions-runtime types** exported from the server entry: `MoziaFunction`, `FunctionRevision`,
  `FunctionInvocation`, the invoke-auth / mode / status / trigger unions, the create/update/deploy
  params and `FunctionSecretReveal`, plus the `FUNCTION_INVOKE_AUTH` constant and `FunctionErrorCode`
  — the shared `MoziaError` identity is preserved across entries.

> **Functions are a server-side (privileged) surface and ship as BETA.** Core runs function code
> OUT-OF-PROCESS in a sandbox and **fails closed** without a healthy, hostile-code-safe isolation
> provider: activation is blocked and invocations short-circuit to status `rejected` with
> `error_code` `FUNCTIONS_ISOLATION_UNAVAILABLE`. Invocation delivery is at-least-once with no
> exactly-once guarantee — deduplicate on `correlation_id`. Unreleased: these APIs qualify against
> Core 1.6.0 in CI at publish.

## 0.7.0

For the upcoming **Mozia Core 1.5.0** (unreleased). Additive and backward compatible — no existing
API changes; `^0.6.0` does **not** match `0.7.0`.

### Added

- **`MoziaServer.lifecycleHooks`** — server-only lifecycle-hook management on the privileged
  server-key transport (`X-Mozia-Api-Key`), requiring the `lifecycle_hooks.read` capability for reads
  and `lifecycle_hooks.manage` for writes. Exposed **only** from `@mozia/js/server`; it is NOT
  exported from `@mozia/js` and never enters a client / React Native bundle (verified by the server/
  client boundary test). Operations mirror `client.webhooks.*`:
  `list`, `create`, `get`, `update`, `delete`, `activate`, `deactivate`, `rotateSecret`,
  `executions`, `test` (`/api/apps/{app}/lifecycle-hooks` …).
  - The signing secret is returned **exactly once**, by `create` and `rotateSecret`; it is never
    present in `list` / `get` / `update` responses. `update` has no secret field — changing the URL
    keeps the same secret.
  - Hooks carry an `event` (one of the eight lifecycle events), an optional `collection_id` scope
    (null = all collections in the app), `priority`, `timeout_ms`, `transform_allowed` (before-only),
    and `active` state. `executions` returns paginated execution history; `test` records a synthetic
    signed request without writing a record.
- **Lifecycle-hook types** exported from the server entry: the hook, execution, create/rotate results,
  and the lifecycle-event union — shared `MoziaError` identity is preserved across entries.

> **Lifecycle Hooks are a server-side (privileged) surface and ship as BETA.** An active before-hook is
> fail-closed (an unavailable or rejecting hook fails the write); after-delivery is at-least-once with
> no ordering or exactly-once guarantee. Unreleased: these APIs qualify against Core 1.5.0 in CI at
> publish.

## 0.6.0

For the upcoming **Mozia Core 1.4.0** (unreleased). Additive and backward compatible — no existing
API changes; `^0.5.0` does **not** match `0.6.0`.

### Added

- **`MoziaServer.webhooks`** — server-only webhook subscription management on the privileged
  server-key transport (`X-Mozia-Api-Key`), requiring the `webhooks.read` capability for reads and
  `webhooks.manage` for writes. Exposed **only** from `@mozia/js/server`; it is NOT exported from
  `@mozia/js` and never enters a client / React Native bundle. All twelve operations:
  `list`, `create`, `get`, `update`, `enable`, `disable`, `rotateSecret`, `remove`,
  `listDeliveries`, `getDelivery`, `retryDelivery`, `test`
  (`/api/apps/{app}/webhooks` …).
  - The 64-hex signing secret is returned **exactly once**, by `create` and `rotateSecret`; it is
    never present in `list` / `get` / `update` responses (`secret_version` is the non-sensitive
    counter). `update` has no secret field — changing the URL keeps the same secret.
  - Subscriptions carry `events` drawn from `record.created` / `record.updated` / `record.deleted`
    (the only emitted event types in 1.4.0), an optional `collection_id` scope, and `enabled` state.
  - Delivery inspection/retry surfaces Core's delivery states
    (`queued`/`processing`/`delivered`/`retry_pending`/`failed`/`cancelled`); only a terminal,
    non-delivered delivery (`failed`/`cancelled`) is retryable.
- **Webhook types** exported from the server entry: subscription, delivery, create/rotate results,
  and the supported event-type union — shared `MoziaError` identity is preserved across entries.

> **Webhooks are a server-side (privileged) surface.** Delivery is at-least-once with no ordering or
> exactly-once guarantee; receivers must verify the HMAC signature over the **raw** request body and
> deduplicate on the event id. Unreleased: these APIs qualify against Core 1.4.0 in CI at publish.

## 0.5.0

- Push notifications: session-scoped installation self-management (`me/installation` register/updateToken/updateMetadata/remove), masked token suffixes, and the `@mozia/js/server` server-key send path. Qualified against Core 1.3.0 (863299b).

> **Push notifications ship as BETA / experimental.** Real-device APNs/FCM delivery has not been
> independently verified. `provider_accepted` means the provider accepted the request, not that the
> device received the notification; duplicate delivery is possible and there is no exactly-once
> guarantee. Push is not production-stable in this release.


All notable changes to `@mozia/js` are documented here. This project uses
[semantic versioning](https://semver.org/), with the pre-1.0 convention that a breaking change
bumps the **minor** version.

## [Unreleased]

Preview of the push integration for the upcoming **Core 1.3.0**. Not released; the published
`@mozia/js` 0.4.0 is unchanged, and these APIs fail clearly against a Core that predates push
(`PUSH_UNAVAILABLE`, or `FORBIDDEN`/404 where a route or capability is absent). Additive and
backward compatible — no existing API changes.

### Added

- **`Mozia.installations`** — authenticated client device self-management (B2.1): `register`,
  `updateToken`, `updateMetadata`, `remove`, against Core's `/me/installation` routes. Runs with the
  public app key + the user's session token (no server key); Core scopes every call to the caller's
  own session-bound installation, and the client never sends `app_user_id`. Without a session these
  reject locally with `UNAUTHENTICATED` and send nothing.
- **Explicit broadcast:** `MoziaServer.push.send` serializes `{ all: true }` as `broadcast: true`
  (Core no longer treats a missing target as "everyone"; missing/empty/conflicting targets are
  rejected). `SelfInstallationParams` / `SelfInstallationMetadata` types exported.
- **`MoziaServer`** — a server-side client for privileged push + installation operations, taking a
  **server key** (sent as `X-Mozia-Api-Key`). Client applications never need it. Imported from a
  dedicated server-only entry point: `import { MoziaServer } from '@mozia/js/server'` (it is NOT
  exported from `@mozia/js`, so it never enters a client/React Native bundle). Still unreleased, so
  this import path is being finalized before publication.
  - `installations.register` / `update` / `list` / `remove` (`/api/apps/{app}/installations`).
  - `push.send` / `schedule` / `listNotifications` / `getNotification` / `cancel` / `retry`
    (`/api/apps/{app}/push/send` and `/push/notifications*`).
  - Explicit targeting only: empty/invalid targeting is refused locally and never becomes a
    broadcast; a broadcast must be stated as `{ all: true }`. Caller-provided `idempotencyKey` is
    supported; a reused key with a changed request surfaces `PUSH_IDEMPOTENCY_CONFLICT` (409).
- **Canonical push types** aligned with Core: `PushInstallation`, `InstallationRegistration`,
  `NotificationTarget`, `SendNotificationParams`, `NotificationSendResult`, `NotificationSummary`,
  `NotificationDetail`, `DeliveryStatusCounts`, `PushDeliveryStatus` (with Core's exact meanings;
  `provider_accepted` is not `delivered`), and the `PushErrorCode` map.
- **`DeviceInfo`** gains optional `pushType`, `appVersion` and `locale`, recorded on the session's
  installation at `auth.login` / `auth.signup`. The original fields are unchanged.

### Unchanged

- Client `Mozia.push.send` / `push.register` still reject locally with `CLIENT_UNSUPPORTED` and send
  no request — they are **not** turned into privileged network calls. Provider credential
  configuration remains a dashboard/administrative function and is not exposed through the SDK.

## [0.4.0] — 2026-11-30

For Mozia Core 1.2.0. Minimum compatible Mozia Core: **1.1.2** (qualified against 1.2.0). Release prepared at the source
level; runtime qualification (`npm run typecheck`, `npm test` and the live suite against Core
1.2.0) runs in CI at publish. Dependents must move explicitly: `^0.3.0` does **not** match
`0.4.0`.

### Breaking

- **`records.create`, `update` and `patch` resolve to `Record | MoziaRecordReceipt`.**
  Core 1.2.0 returns the written record only to a caller that may read it; anyone else gets a
  receipt `{id, app_id, collection_id, readable: false, created_at, updated_at}` with no `data`.
  Before this release the type promised `data`, so `res.data.data.x` compiled and threw at
  runtime. Narrow with the new `isReadable()` guard (or `readable === false`) before reading
  `.data`. `id`, `app_id`, `collection_id` and the timestamps need no narrowing.
- **List-shaped `data` is converted to an object.** Core sends a map keyed exactly `0..n-1`, and a
  record whose every field is hidden, as a JSON list. `data` (records from `get`, `query`, writes
  and realtime callbacks), the top-level `included` map and each included entry's `data`, and the
  ACL's maps now arrive as objects: `[]` becomes `{}`, `["a","b"]` becomes `{"0":"a","1":"b"}`.
  Code that checked `Array.isArray(record.data)` must read the keys instead. Nested values are
  untouched.

### Added

- `isReadable(record)` type guard, and the `MoziaRecordReceipt` and `RecordWriteResult` types.
- `LiveQueryEventPayload.record.data` is typed as the wire value (`object | list`).

### Fixed

- A `null` `created_at`/`updated_at` (a row imported or restored outside the API; Core's columns
  are nullable) now arrives as `''` on REST records and receipts, matching what realtime records
  already did, instead of `null` behind a `string` type.

## [0.3.0] — 2026-11-25

Published to npm. `0.2.0` was already on npm with different contents, so this work ships as
`0.3.0`. Verified with `npm run typecheck`, `npm test`, and the live suites against a disposable
Mozia Core 1.0.0. The `0.1.0`/`0.2.0` metadata says MIT; this package is Apache-2.0 from `0.3.0`
on.

Dependents must move explicitly: `^0.2.0` does **not** match `0.3.0` under npm's caret rule for
`0.x` versions.

### Breaking

- **`RecordAcl.read.users` / `.write.users` now grant nobody.**
  Dashboard members and app users have separate, overlapping id sequences, and the server
  compared one `users` list against both — a confirmed privilege escalation. The server now
  names a principal explicitly, and the ambiguous **grant** key fails closed rather than being
  guessed.

  Use **`app_users`** instead; it is added to both ACL sides and to both `field_access` maps,
  and the `users` fields are kept only as `@deprecated` so existing code keeps compiling while
  the editor flags it. Code that passes `users` compiles and sends successfully but the grant
  has no effect, so **audit any call that sets an ACL** — this is the one change here that fails
  silently rather than loudly.

  `dashboard_users` exists on the server but is deliberately **not** exposed: an app-user session
  has no way to learn a dashboard member's id. The new `RecordFieldAccess` interface is exported.

  A record's creator is unaffected and never needed the ACL — the server admits them by
  `created_by`.

- **`field_access.*.users` goes the other way: it still applies, to both id spaces.**
  `hidden_fields` and `readonly_fields` are restrictions, not grants, so making an ambiguous
  entry name nobody would have _removed_ a redaction and exposed a field. An ambiguous
  restriction therefore applies to both principal types — over-redaction, never over-exposure.

  Nothing to change in your code, and no field becomes visible. A principal may be missing a
  field that the entry was not written for; migrating it to `app_users` restores the exact set.

- **A query that filters or orders on a field hidden from you is refused with 422.**
  `records.query` with a `where`, `order` or `cursor` naming a field that
  `field_access.hidden_fields` redacts from the caller anywhere in that collection now
  fails with `"This query filters or orders on a field that is not readable for you."`
  It previously returned 200 — and the membership, total, ordering and cursor of that
  result set were together a readout of the hidden value. The cursor was the worst of
  them: it carried the value base64-encoded in plaintext.

  **Loud**: a `MoziaError` with `status: 422`. But `QueryParams` is unchanged, so this
  is the second break in 0.3.0 with no compile-time signal — a type checker will not
  find it for you. Affects app-user sessions and dashboard principals; a request
  carrying only an app key is unaffected, as are master and secret keys. A paging loop
  stops on its first call rather than part way through.

- **An `app_users` relation pulled in through `?include=` no longer returns `email` or
  `email_verified_at` to an app-user session.** `name` is unchanged, and dashboard and
  key principals still receive both. **Silent** — the keys are simply absent. The SDK
  exposes no `include=` parameter, so this reaches only callers hand-building the URL.
- **A record pulled in through `?include=` is now filtered by its own field ACL.**
  Included records previously returned `data` raw, bypassing `hidden_fields` entirely — a field
  hidden on a direct read was visible through a relation. This affects callers who did nothing
  wrong, including those already using `app_users`, and it is **silent**: the field is simply an
  absent key. Audit any code reading a nested `included[...].data[...]` value.

  The SDK does not expose an `include=` parameter, so this only reaches callers hand-building
  the URL.

- **Signup now sends the payload the server actually validates.** `SignupParams` changes from
  `{email?, username?, password, data?}` to `{name, email, password, passwordConfirmation,
deviceInfo?}`. The old shape was rejected with 422 on every call — the server requires `name`
  and `password_confirmation`, and has never accepted `username` or `data`. `LoginParams` likewise
  becomes `{email, password, deviceInfo?}`: `username` was never read.

  `passwordConfirmation` is required and is sent verbatim. The SDK does not copy `password` into
  it, so a mismatch is refused by the server rather than silently papered over.

- **`LiveQueryEventPayload.record.acl` removed.** The realtime payload no longer carries the
  record's ACL — it told a subscriber which other app users could read and write the record, and
  which fields were hidden from whom.
- **`LiveQueryEventPayload.record.data` is now optional.** A `record.removed` event carries only
  the id.
- **`File.path` removed.** The server never returns the storage path; it was internal layout and
  nothing a client can act on. Reading `file.path` is now a compile error rather than a value that
  was always `undefined`. `File` gains the fields `FileResource` does return: `app_user_id`
  (null for key uploads), `updated_at` and, when loaded, `app_user`.
- **`push.send`, `push.register` and `functions.invoke` are deprecated and fail locally.** They
  never worked from this SDK: Core 1.0 serves those routes only to a server key (or a dashboard
  session), which a client must never hold, so every call was a 401 — and even with a server key
  push answers 501 and Cloud Code 503. The methods keep their signatures for source compatibility
  but now reject immediately with a `MoziaError` coded `CLIENT_UNSUPPORTED`, status `0`, and send
  **no request**. Code that caught the old 401 should check `code` instead.
- **`livequery.subscribe` requires `reverbKey`, `reverbHost`, `reverbPort` and `reverbSecure`.**
  The defaults it used (key `'mozia'`, port 6001 over http) match no Core deployment and produced
  a socket that could never connect. A missing option now rejects with
  `REALTIME_NOT_CONFIGURED` (status `0`) before any request, so no server-side subscription is
  left behind.
- **Failures without an HTTP answer are `MoziaError`s.** A network failure rejects with code
  `NETWORK_ERROR`, status `0` and the platform error as `cause`, instead of the platform's own
  `TypeError`; a 2xx whose body is not JSON rejects with `INVALID_RESPONSE` instead of a
  `SyntaxError`.

### Added

- `DeviceInfo` type, and optional `deviceInfo` on signup and login. The SDK surface is camelCase
  and is mapped to the `device_info.{device_name,os,browser}` the server accepts.
- `AuthUser` type, including the `email_verified_at` the auth endpoints return.
- A test suite (`npm test`): 9 cases asserting the exact request body, the snake_case mapping, and
  that a 422 surfaces the server's per-field errors. They run against the built `dist/`, which is
  what a consumer actually gets.
- `onError` on `LiveQueryCallbacks`, bound to channel authorization failures and rejected
  heartbeats. These previously failed silently — the subscription simply stopped delivering.
- `record.removed` event, emitted when a record stops matching the query or stops being visible to
  the subscriber. Distinct from a delete, and previously indistinguishable from silence.
- `Mozia` accepts the realtime options (`reverbKey`, `reverbHost`, `reverbPort`, `reverbSecure`).
  `livequery` read them, but the constructor took `MoziaConfig`, so passing them — as the README
  showed — did not compile.
- `onError` now also reports `REALTIME_TRANSPORT_UNAVAILABLE`, once per outage, when the WebSocket
  server cannot be reached. The REST subscription still succeeds in that case, so the subscriber
  previously had no way to tell a dead transport from a quiet collection.
- `onError` reports `REALTIME_SUBSCRIPTION_EXPIRED` when a heartbeat answers `active: false`, and
  heartbeats stop. The server had dropped the subscription; the SDK carried on as if subscribed.
- `onReady` on `LiveQueryCallbacks`: called when the realtime channel is joined, and again each
  time it is re-joined after the WebSocket recovers. `subscribe` resolving means the server
  registered the subscription; `onReady` means events can arrive.
- `MoziaError.retryAfter`, from the `Retry-After` header of a 429 (seconds or HTTP-date form).
- `timeoutMs` client option: a request with no answer within it rejects with `TIMEOUT`. Unset
  (the default), no timeout is added. The SDK still never retries on its own.
- Optional `{ acl }` on `files.upload`, with the `FileAcl` and `FileUploadOptions` types, sent as
  the JSON multipart field Core decodes. Without it a file stays uploader-only.
- `MoziaRecord` declares the other fields Core's `RecordResource` returns: `app_id`, `included`,
  `acl` and `created_by` (only to principals that may change the ACL) and `is_owner` (app-user
  sessions).
- `@mozia/js/package.json` is exported, so tooling that reads a dependency's manifest by name
  (React Native's CLI, bundler plugins) no longer fails with `ERR_PACKAGE_PATH_NOT_EXPORTED`.
- `NOTICE`, and `author`, `repository`, `homepage`, `bugs` and `engines` (`node >=18`) in the
  package metadata; the tarball now ships `LICENSE`, `NOTICE` and `CHANGELOG.md`. `prepack`
  builds `dist/`, so a pack from a clean checkout is never empty.
- A `default` export condition. With only `import` exported, a CommonJS resolver could not find
  the package at all (`ERR_PACKAGE_PATH_NOT_EXPORTED` in Node, `Cannot find module` in Jest 29
  and 30, even with a transform configured). It points at the same ESM build, so the package is
  still **ESM-only**; this makes it resolvable, not CommonJS. Measured:
  - Node `require()`: works on Node 20.19+ and 22.12+ (built-in `require(esm)`); fails with
    `ERR_REQUIRE_ESM` on 18.x, 20.18 and 22.11. `import()` works on all of them.
  - Jest 29.7 / 30.5: works when `transformIgnorePatterns` lets `@mozia/js` be transformed
    (babel-jest with Babel 7); the default config fails, because node_modules is not transformed.
  - Not tested: React Native's own Jest preset, Metro, Hermes.
- Contract tests against the Core RC1 source: query and cursor serialization, pagination
  metadata, file metadata, delete responses, error normalization, credential headers, package
  exports, and livequery's REST and channel handling with `pusher-js` replaced in-process.
  `npm test` now needs `--experimental-test-module-mocks` (Node 22.3+), which the script passes.
- Live suites `test/live/core-rc1.live.test.js` and `test/live/realtime.live.test.js` for a
  disposable server; the realtime one asserts events that actually arrived over a Reverb
  WebSocket.
- `DeleteResponse` type. `records.delete` and `files.delete` resolve to the `{ success, message }`
  the server sends with its 200, instead of being typed `void`.
- `files.download(appId, fileId)`, which fetches with the configured credentials instead of
  returning a URL the caller must decorate itself.
- Optional `acl` on `records.create`, `records.update` and `records.patch`, with the `RecordAcl`
  and `RecordWriteOptions` types. Without it a session-created record is owner-scoped and invisible
  to everyone else.

### Changed

- A failed response without a `code` in its body — typically a 413 or 429 from a proxy, whose
  body is HTML — now gets the code Core assigns to that status (`PAYLOAD_TOO_LARGE`,
  `RATE_LIMIT`, …) instead of none. `files.download` builds its errors the same way, so it now
  carries `errors` too.
- Realtime subscriptions are authorized per connection and per app: `subscribe` sends
  `X-Connection-Id` and the Pusher auth endpoint is app-scoped.
- `files.download` asks for JSON first (`Accept: application/json, application/octet-stream`).
  Core renders its error envelope only to a client that prefers JSON, so a refused download used
  to arrive as an HTML page and the error carried only `Request failed: 404`; it now carries the
  server's message and code. A successful download is unchanged.
- Error bodies are parsed defensively: a JSON `null`, an array, a string, a `null` message or a
  non-string code fall back to `Request failed: <status>` and the status-derived code instead of
  throwing a `TypeError` or leaking through.
- App, collection, record and file ids must be positive integers (numbers or decimal strings).
  Anything else — a slug, a collection name, `'1/../9'` — rejects locally with `INVALID_ARGUMENT`
  (status `0`) and sends nothing: Core binds these by numeric id (sent by hand, a non-numeric
  collection id gets `404 NOT_FOUND` from Core 1.0.0), and an unvalidated string could address
  another app's routes.
  `appPath` throws the same error. `AppId` no longer claims slugs. `files.list` sends `limit`
  and `skip` as encoded query parameters.
- `MoziaConfig` documentation no longer describes `appKey` as the REST API key. A client ships a
  public key type; writes need an app-user session; reads reach only the collections explicitly
  opened to the caller.
- `records.query` builds its query string with `URLSearchParams.append` instead of `set`. React
  Native replaces the global `URLSearchParams` with a partial class whose `set` throws
  `URLSearchParams.set is not implemented`, so on React Native (verified against 0.77.3's own
  class) every query with `where`, `order`, `limit`, `skip`, `cursor` or `includeTotal` threw
  before sending anything. Node and browsers send exactly the same request as before.
- `livequery.subscribe` finds the `pusher-js` constructor in every export shape it ships: the
  default export itself (Node, browser bundlers), a default of `{ Pusher }`, a named `Pusher`
  export, or a default of `{ default: Pusher }`. Since pusher-js 8.5.0 its React Native build
  exports `{ Pusher }`, and `^8.4.0` installs 8.6.0, so on React Native every subscribe threw
  `TypeError: constructor is not callable`. `pusher-js` is now loaded before the REST
  subscription; if it cannot be loaded or exports no constructor, `subscribe` rejects with
  `REALTIME_CLIENT_UNAVAILABLE` (status 0) and sends nothing. The README shows how a browser
  page without a bundler provides `pusher-js`, which has no ES module build.
- Build tooling: `tsup` 9 (esbuild 0.28.2) replaces `tsup` 8 (esbuild 0.27.x), the only release
  line with the fix for GHSA-g7r4-m6w7-qqqr (esbuild's development server on Windows; the build
  never starts it). `dist/index.js` is byte-identical; `dist/index.d.ts` now writes its type
  re-exports as one `export type { … }` instead of inline `type` modifiers. Building the SDK
  needs Node 22.18+ or 24.11+; the published package still runs on Node 18+.

### Server requirement

Verified against Mozia Core 1.0.0 (`fef7f9695f1aaa9b4a0d357ec484e96c6608a2bb`), offline and
live (PostgreSQL 16, with and without Reverb). Needs a server with the collection permission model (FIX-02B / FIX-02B.1). Against an older server
the realtime auth endpoint and `X-Connection-Id` are not understood.
