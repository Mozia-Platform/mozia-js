/** App identifier (numeric ID or slug). */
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

/** Record from the API. */
export interface MoziaRecord {
  id: number;
  collection_id: number;
  data: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

/** File from the API. */
export interface File {
  id: number;
  app_id: number;
  filename: string;
  /** Storage paths are private and omitted by the API. */
  path?: string;
  mime_type: string;
  size: number;
  created_at: string;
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
 * Optional device metadata recorded against the session, and used to create or update
 * a push installation. Only these three fields are accepted by the server.
 */
export interface DeviceInfo {
  deviceName?: string;
  os?: string;
  browser?: string;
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
