/** App identifier: the app's numeric id (a numeric string is accepted too). */
export type AppId = number | string;

/** Paginated API response. */
export interface PaginatedResponse<T> {
  data: T[];
  meta?: {
    total?: number;
    limit?: number;
    skip?: number;
    next_cursor?: string | null;
    prev_cursor?: string | null;
  };
}

/** Query parameters for record listing. */
export interface QueryParams {
  /** Filter conditions. Supports $or, $and, nested fields (e.g. author.name). */
  where?: Record<string, unknown>;
  order?: string;
  limit?: number;
  skip?: number;
  cursor?: string;
  /** Preferred camelCase alias. */
  cursorDirection?: "after" | "before";
  /** Backward-compatible snake_case alias. */
  cursor_direction?: "after" | "before";
  /** When false, skips count query for faster responses (e.g. infinite scroll). */
  includeTotal?: boolean;
  /** Backward-compatible snake_case alias. */
  include_total?: boolean;
}

/** Parameters for full-text search (`GET /apps/{app}/search`). */
export interface SearchParams {
  /** The search term (1–200 characters). */
  q: string;
  /** Page size, 1–100. Defaults to 20 server-side. */
  limit?: number;
  /** Rows to skip for paging. */
  skip?: number;
  /** Restrict the search to one collection. */
  collectionId?: number;
  /** Backward-compatible snake_case alias. */
  collection_id?: number;
}

/** Record from the API (Core `RecordResource`). */
export interface MoziaRecord {
  id: number;
  /** Always present on REST responses; absent on records built from realtime events. */
  app_id?: number;
  collection_id: number;
  /**
   * The record's fields, minus any `field_access.hidden_fields` hidden from the caller.
   *
   * Always an object. Core sends a map whose keys are exactly `0..n-1` -- or one left empty
   * because every field is hidden -- as a JSON list; the SDK turns `[]` into `{}` and a
   * non-empty list into a map keyed `"0"`, `"1"`, … so no value is lost. Values nested
   * inside are passed through as sent, so a nested `{}` arrives as `[]`.
   */
  data: Record<string, unknown>;
  /** Present when the request asked for relations with `?include=`. */
  included?: Record<string, unknown>;
  /** Never sent on a readable record; see `MoziaRecordReceipt` and `isReadable`. */
  readable?: undefined;
  /**
   * The record's ACL. Returned only to principals that may change it — for an app user,
   * the record's creator — and omitted for everyone else.
   */
  acl?: RecordAcl | null;
  /** For an app-user session: whether this user created the record (and so may change its ACL). */
  is_owner?: boolean;
  /** The creating app user's id; returned only where `acl` is. */
  created_by?: number | null;
  /** ISO-8601. `''` when Core has none: a row imported or restored outside the API, or a realtime event without it. */
  created_at: string;
  /** ISO-8601. `''` when Core has none, as for `created_at`. */
  updated_at: string;
  /**
   * The server-assigned author, present only on records whose collection sets an
   * `access_policy` with `author.expose = true` (Core 1.7.0+). It is the record's creator
   * ({@link RecordAuthor}), not a client-supplied field, so it cannot be forged. `null` for
   * records written by a server key or the dashboard, or whose author account was deleted;
   * absent entirely when the collection does not expose an author. See {@link AccessPolicy}.
   */
  author?: RecordAuthor | null;
}

/**
 * The server-assigned, reader-visible author of a record (Core 1.7.0 `access_policy`,
 * `author.expose = true`). Set from the record's creator at create time; a forged value in the
 * author relation field is refused `422 FIELD_SERVER_ASSIGNED`.
 */
export interface RecordAuthor {
  /** The creating app user's id. */
  id: number;
  /** The author's display name; `null` when the account has no name. */
  name: string | null;
}

/**
 * A collection's optional, opt-in access policy (Core 1.7.0+, BETA). Set on a collection at
 * create/update time via the REST collections API (the JS SDK manages records, not
 * collections; this type documents the shape for callers that build that body). When
 * `access_policy` is null a collection behaves exactly as in Core 1.6.2 (fully backward
 * compatible).
 *
 * Effect: a child record's read is the parent's CURRENT read rule AND the child's own
 * narrowing. On create the server assigns the `author.field`; a client-supplied value is
 * refused `422 FIELD_SERVER_ASSIGNED`. Under a `reject` policy a client must NOT send
 * `acl.read` on a child (`422 ACL_INHERITED`). Lacking the parent's `create_child` grant is
 * `403 PARENT_FORBIDDEN`; the parent field is immutable after create (`422 PARENT_IMMUTABLE`).
 */
export interface AccessPolicy {
  /** Policy schema version. Always `1`. */
  version: 1;
  /** Parent-derived authorization. Clients send `parent.field` (a required `mode: 'one'` relation on this collection); Core resolves the parent collection id server-side. */
  parent?: {
    /** Name of a required relation field with `mode: 'one'` on this collection, targeting the parent record collection. */
    field: string;
    /** Which parent grant lets a principal create a child: `read` (parent-readers), `write` (parent-writers), or `acl` (parent ACL managers). */
    create_child?: "read" | "write" | "acl";
    /** `reject`: children carry no own `acl.read`; `narrow`: a child may further narrow, never widen, the inherited read. */
    child_read_acl?: "reject" | "narrow";
  };
  /** Server-assigned author exposure. */
  author?: {
    /** When true, reader-visible records carry a top-level `author` ({@link RecordAuthor}). */
    expose: boolean;
    /** A relation field to `app_users` the server assigns on create. */
    field?: string;
  };
  /**
   * Who may manage the collection's records. Only `"creator"` is accepted at save time;
   * `creator_and_acl` delegated membership management is not yet supported and is refused 422.
   */
  manage?: "creator";
}

/**
 * What a create or update returns when the caller may write the record but not read the
 * result (Core 1.1.2): a write-only collaborator, a write-only inbox collection, or a key
 * without `records.read`. The write landed; its fields, ACL and owner are withheld. Keep
 * what you sent, or read the record with a principal that may.
 */
export interface MoziaRecordReceipt {
  id: number;
  app_id: number;
  collection_id: number;
  readable: false;
  created_at: string;
  updated_at: string;
}

/** The body of `records.create`, `update` and `patch`. Narrow it with `isReadable`. */
export type RecordWriteResult = MoziaRecord | MoziaRecordReceipt;

/**
 * File metadata as the API returns it.
 *
 * The storage path is private and never returned, so there is no `path`. Fetch the bytes
 * with `files.download`, which sends the credentials a bare URL cannot.
 */
export interface File {
  id: number;
  app_id: number;
  /** The app user who uploaded the file; null when a server-side key uploaded it. */
  app_user_id: number | null;
  filename: string;
  mime_type: string;
  size: number;
  /** Present only when the server loaded the uploader. */
  app_user?: { id: number; name: string };
  created_at: string;
  updated_at: string;
}

/** Body of a successful delete. The server answers 200 with a message, not 204. */
export interface DeleteResponse {
  success: boolean;
  message: string;
}

/** App user session. */
export interface AppUser {
  id: number;
  email?: string;
  username?: string;
  data?: Record<string, unknown>;
}

/** Auth signup payload. */
/**
 * Optional device metadata recorded against the session at login/signup.
 *
 * Core also records an installation for the session, keyed by `deviceName` (the installation's
 * device identity — NOT a real FCM/APNs push token). It additionally stores `pushType`,
 * `appVersion` and `locale` on that installation when provided, so a client can associate its
 * platform with the session without ever holding a server key.
 *
 * Registering a REAL push token is a privileged server-side operation (see `MoziaServer`): Core's
 * installation write endpoint is not authorized for public/client keys. This path is only the
 * client-safe device-identity registration.
 *
 * All fields are optional and additive; older clients that send only the original three
 * (`deviceName`, `os`, `browser`) are unaffected.
 */
export interface DeviceInfo {
  deviceName?: string;
  os?: string;
  browser?: string;
  /** Which push provider this device would receive through, recorded on the installation. */
  pushType?: 'fcm' | 'apns';
  /** The app version, recorded on the installation (max 50 chars server-side). */
  appVersion?: string;
  /** The device locale, recorded on the installation (max 10 chars server-side). */
  locale?: string;
}

/**
 * App-user signup payload.
 *
 * Every field but `deviceInfo` is required, and `passwordConfirmation` is not a
 * formality: the server validates `password` with `confirmed`, so a signup without it
 * is rejected with 422 rather than silently accepted.
 */
export interface SignupParams {
  name: string;
  email: string;
  password: string;
  /** Must equal `password`. Sent as `password_confirmation`. */
  passwordConfirmation: string;
  deviceInfo?: DeviceInfo;
}

/** Auth login payload. */
export interface LoginParams {
  email: string;
  password: string;
  deviceInfo?: DeviceInfo;
}

/** Push notification payload. */
export interface PushPayload {
  title: string;
  body: string;
  data?: Record<string, unknown>;
  user_ids?: number[];
  channels?: string[];
}

/** Installation (push registration). */
export interface Installation {
  id: number;
  app_id: number;
  platform: string;
  token: string;
  user_id?: number;
  channels?: string[];
  created_at: string;
}

/**
 * Record access control list, enforced server-side.
 *
 * A record created through an app-user session with no ACL is readable and writable by
 * its creator only. Pass an ACL on create to widen that; only the creator may change a
 * record's ACL afterwards.
 */
export interface RecordAcl {
  read?: {
    public?: boolean;
    /**
     * @deprecated Ambiguous, and grants nobody. The server cannot tell whether a bare
     * id means an app user or a dashboard member, because the two have separate and
     * overlapping id sequences. Use `app_users`.
     */
    users?: number[];
    /** App user ids. */
    app_users?: number[];
    roles?: string[];
  };
  write?: {
    /**
     * @deprecated Ambiguous, and grants nobody. Use `app_users`.
     */
    users?: number[];
    /** App user ids. */
    app_users?: number[];
    roles?: string[];
  };
  field_access?: {
    hidden_fields?: RecordFieldAccess;
    readonly_fields?: RecordFieldAccess;
  };
}

/**
 * Field rules keyed by principal.
 *
 * There is no `dashboard_users` here on purpose: an app-user session has no way to
 * learn a dashboard member's id, and naming one is not something a client should do.
 */
export interface RecordFieldAccess {
  /**
   * @deprecated Ambiguous: a bare id cannot say whether it means an app user or a
   * dashboard member, because the two have separate, overlapping id sequences.
   *
   * Unlike the `users` key on `read`/`write` — a grant, which therefore names nobody —
   * this is a restriction, and an ambiguous restriction applies to **both** id spaces:
   * dropping it would expose a field that was being redacted. So the effect is
   * over-redaction, never over-exposure. Use `app_users` to restrict exactly one
   * principal.
   */
  users?: Record<string, string[]>;
  /** Keyed by app user id. */
  app_users?: Record<string, string[]>;
  roles?: Record<string, string[]>;
}

/** Options accepted by record writes. */
export interface RecordWriteOptions {
  acl?: RecordAcl;
}

/**
 * File access control list, enforced server-side (Core `UploadFileRequest`). Narrower than
 * a record ACL: no roles and no field access.
 */
export interface FileAcl {
  read?: {
    public?: boolean;
    /** App user ids. */
    app_users?: number[];
    /** @deprecated Legacy alias: for files, Core reads these as app user ids too. Use `app_users`. */
    users?: number[];
  };
  write?: {
    /** App user ids. */
    app_users?: number[];
    /** @deprecated Legacy alias: for files, Core reads these as app user ids too. Use `app_users`. */
    users?: number[];
  };
}

/** Options accepted by `files.upload`. */
export interface FileUploadOptions {
  acl?: FileAcl;
}
