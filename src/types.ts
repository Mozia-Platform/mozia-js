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
  cursorDirection?: 'after' | 'before';
  /** Backward-compatible snake_case alias. */
  cursor_direction?: 'after' | 'before';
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
export interface SignupParams {
  email?: string;
  username?: string;
  password: string;
  data?: Record<string, unknown>;
}

/** Auth login payload. */
export interface LoginParams {
  email?: string;
  username?: string;
  password: string;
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
