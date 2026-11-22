import type { AppId } from './types.js';

/**
 * Every failure the SDK reports.
 *
 * `status` is the HTTP status, or `0` when no HTTP answer was involved: a network failure
 * (`NETWORK_ERROR`), a timeout (`TIMEOUT`), a feature a client may not use
 * (`CLIENT_UNSUPPORTED`), or a realtime condition detected on the client.
 */
export class MoziaError extends Error {
  constructor(
    message: string,
    public status: number,
    public code?: string,
    public errors?: Record<string, string[]>,
    /** Seconds to wait before retrying, from a `Retry-After` header (429 responses). */
    public retryAfter?: number,
    /** The underlying error, for `NETWORK_ERROR` and `TIMEOUT`. */
    public cause?: unknown,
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

/** `Retry-After` is either delta-seconds or an HTTP date (RFC 9110 §10.2.3). */
function parseRetryAfter(value: string | null | undefined): number | undefined {
  const raw = value?.trim();
  if (!raw) return undefined;
  if (/^\d+$/.test(raw)) return Number(raw);
  const at = Date.parse(raw);
  if (Number.isNaN(at)) return undefined;
  return Math.max(0, Math.round((at - Date.now()) / 1000));
}

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Builds a MoziaError from a failed response, whatever its body is: Core's envelope
 * `{success:false, message, code, errors?}`, a proxy's HTML page, an empty body, or JSON
 * that is not an object. A missing or non-string field falls back instead of leaking
 * through, so this never throws.
 */
export async function errorFromResponse(res: Response): Promise<MoziaError> {
  const parsed: unknown = await res.json().catch(() => undefined);
  const body = isPlainObject(parsed) ? parsed : {};
  const message = typeof body.message === 'string' && body.message !== '' ? body.message : undefined;
  const code = typeof body.code === 'string' && body.code !== '' ? body.code : undefined;
  const errors = isPlainObject(body.errors) ? (body.errors as Record<string, string[]>) : undefined;

  return new MoziaError(
    message ?? `Request failed: ${res.status}`,
    res.status,
    code ?? STATUS_CODES[res.status],
    errors,
    parseRetryAfter(res.headers?.get?.('Retry-After')),
  );
}

/**
 * Sends one request with the client's timeout. A failure to get any HTTP answer becomes a
 * `MoziaError` with status 0: `TIMEOUT` when `timeoutMs` elapsed, otherwise
 * `NETWORK_ERROR`. Never retries — whether a write may be repeated is the caller's call.
 */
export async function send(config: MoziaConfig, url: string, init: RequestInit): Promise<Response> {
  const timeoutMs = config.timeoutMs;
  if (timeoutMs === undefined || timeoutMs <= 0) {
    try {
      return await fetch(url, init);
    } catch (error) {
      throw networkError(error);
    }
  }

  // AbortController + setTimeout rather than AbortSignal.timeout: React Native and older
  // browsers ship the former without the latter.
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (error) {
    if (timedOut) {
      throw new MoziaError(`Request timed out after ${timeoutMs} ms.`, 0, 'TIMEOUT', undefined, undefined, error);
    }
    throw networkError(error);
  } finally {
    clearTimeout(timer);
  }
}

function networkError(error: unknown): MoziaError {
  const detail = error instanceof Error && error.message ? `: ${error.message}` : '';
  return new MoziaError(`Network request failed${detail}`, 0, 'NETWORK_ERROR', undefined, undefined, error);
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
  /**
   * Abort any request that has not answered within this many milliseconds, with a
   * `MoziaError` coded `TIMEOUT`. Unset (the default) leaves the platform's fetch
   * behaviour unchanged, which has no timeout of its own.
   */
  timeoutMs?: number;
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
  const res = await send(config, url, {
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

  try {
    return (await res.json()) as T;
  } catch (error) {
    // A 2xx whose body is not JSON comes from something in front of Mozia (a captive
    // portal, a misrouted proxy), never from Core itself.
    throw new MoziaError(
      `Expected a JSON response, got something else (status ${res.status}).`,
      res.status,
      'INVALID_RESPONSE',
      undefined,
      undefined,
      error,
    );
  }
}

/**
 * Validates an id that becomes one path segment and returns it as a string.
 *
 * Core binds apps, collections, records and files by numeric id, and answers a non-numeric
 * one with a code-less 500. Ids are typed as numbers, but an untyped caller can pass any
 * value, so anything but a positive safe integer (or its plain decimal string) is refused
 * locally with `INVALID_ARGUMENT` — which also means `1/../9` can never address another
 * app's routes.
 */
export function idSegment(value: unknown, name: string): string {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) {
    return String(value);
  }
  if (typeof value === 'string' && /^[1-9][0-9]*$/.test(value) && Number.isSafeInteger(Number(value))) {
    return value;
  }
  let shown: string;
  try {
    shown = typeof value === 'number' ? String(value) : (JSON.stringify(value) ?? String(value));
  } catch {
    shown = typeof value;
  }
  throw new MoziaError(`${name} must be a positive integer id; got ${shown}.`, 0, 'INVALID_ARGUMENT');
}

/**
 * Builds an app-scoped API path. Throws a `MoziaError` coded `INVALID_ARGUMENT` when `appId`
 * is not a positive integer id (Core has no slug routes).
 */
export function appPath(appId: AppId, path: string): string {
  return `/api/apps/${idSegment(appId, 'appId')}${path}`;
}
