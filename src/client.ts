import type { AppId } from './types.js';

/** API error with status code and optional validation errors. */
export class MoziaError extends Error {
  constructor(
    message: string,
    public status: number,
    public code?: string,
    public errors?: Record<string, string[]>,
    /** Seconds to wait before retrying, from a `Retry-After` header (429 responses). */
    public retryAfter?: number,
  ) {
    super(message);
    this.name = 'MoziaError';
  }
}

/**
 * The code Mozia Core assigns to a status when it builds the error itself. Used only
 * when the body carries no `code` — typically a 413 or 429 answered by a proxy in front
 * of the server, whose body is HTML rather than Mozia's JSON envelope.
 */
const STATUS_CODES: Record<number, string> = {
  400: 'BAD_REQUEST',
  401: 'UNAUTHENTICATED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  409: 'CONFLICT',
  413: 'PAYLOAD_TOO_LARGE',
  422: 'VALIDATION_ERROR',
  429: 'RATE_LIMIT',
  500: 'SERVER_ERROR',
  503: 'SERVICE_UNAVAILABLE',
};

/** Builds a MoziaError from a failed response, whether or not its body is JSON. */
export async function errorFromResponse(res: Response): Promise<MoziaError> {
  const body = (await res.json().catch(() => ({}))) as {
    message?: string;
    code?: string;
    errors?: Record<string, string[]>;
  };
  const retryAfter = Number(res.headers?.get?.('Retry-After') ?? NaN);

  return new MoziaError(
    body.message ?? `Request failed: ${res.status}`,
    res.status,
    body.code ?? STATUS_CODES[res.status],
    body.errors,
    Number.isFinite(retryAfter) ? retryAfter : undefined,
  );
}

/** Configuration for the Mozia client. */
export interface MoziaConfig {
  /** Base URL of the Mozia API (e.g. https://your-mozia-server.com) */
  serverURL: string;
  /**
   * App key for authentication.
   *
   * In a client application this must be a PUBLIC key type (`javascript_key`,
   * `client_key` or `dotnet_key`). Never ship a secret key — `rest_api_key`,
   * `master_key`, `webhook_key` or `file_key` — in a bundle or binary: it carries write
   * access to every record in the app and can be read straight out of the shipped code.
   */
  appKey: string;
  /**
   * App-user session token. REQUIRED for record writes and file uploads, which a public
   * key alone is never authorized to perform.
   *
   * It also widens reads: a public key reads only collections granted
   * `public_key_permissions.read`, while a session reads those granted
   * `app_user_permissions.read`. Neither is granted by default.
   */
  sessionToken?: string;
}

/** Low-level request options. */
export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH';
  body?: string | FormData;
  headers?: Record<string, string>;
}

/**
 * Thin fetch wrapper for Mozia API requests.
 * Handles headers, JSON, and error normalization.
 */
export async function request<T>(
  config: MoziaConfig,
  path: string,
  options: RequestOptions = {},
): Promise<T> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'X-Mozia-App-Key': config.appKey,
    ...options.headers,
  };

  if (config.sessionToken) {
    headers['X-Mozia-Session-Token'] = config.sessionToken;
  }

  if (
    options.body &&
    typeof options.body === 'string' &&
    !headers['Content-Type']
  ) {
    headers['Content-Type'] = 'application/json';
  }

  const url = `${config.serverURL.replace(/\/$/, '')}${path}`;
  const res = await fetch(url, {
    method: options.method ?? 'GET',
    headers,
    body: options.body,
  });

  if (!res.ok) {
    throw await errorFromResponse(res);
  }

  if (res.status === 204) {
    return undefined as T;
  }

  return res.json() as Promise<T>;
}

/** Builds an app-scoped API path. */
export function appPath(appId: AppId, path: string): string {
  return `/api/apps/${appId}${path}`;
}
