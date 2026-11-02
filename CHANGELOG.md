# Changelog

All notable changes to `@mozia/js` are documented here. This project uses
[semantic versioning](https://semver.org/), with the pre-1.0 convention that a breaking change
bumps the **minor** version.

## [0.3.0] — unreleased

**Not published.** `0.2.0` is already on npm with different contents, so this work cannot ship
under that number; `0.3.0` is the next version and the bump is mandatory rather than optional.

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
  entry name nobody would have *removed* a redaction and exposed a field. An ambiguous
  restriction therefore applies to both principal types — over-redaction, never over-exposure.

  Nothing to change in your code, and no field becomes visible. A principal may be missing a
  field that the entry was not written for; migrating it to `app_users` restores the exact set.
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
- **`File.path` is now optional.** The server no longer returns the storage path; it was internal
  layout and nothing a client can act on.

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
- `files.download(appId, fileId)`, which fetches with the configured credentials instead of
  returning a URL the caller must decorate itself.
- Optional `acl` on `records.create`, `records.update` and `records.patch`, with the `RecordAcl`
  and `RecordWriteOptions` types. Without it a session-created record is owner-scoped and invisible
  to everyone else.

### Changed

- Realtime subscriptions are authorized per connection and per app: `subscribe` sends
  `X-Connection-Id` and the Pusher auth endpoint is app-scoped.
- `MoziaConfig` documentation no longer describes `appKey` as the REST API key. A client ships a
  public key type; writes need an app-user session; reads reach only the collections explicitly
  opened to the caller.

### Server requirement

Needs a server with the collection permission model (FIX-02B / FIX-02B.1). Against an older server
the realtime auth endpoint and `X-Connection-Id` are not understood.
