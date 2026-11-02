import type { AppId } from './types.js';

/** API error with status code and optional validation errors. */
export class MoziaError extends Error {
  constructor(
    message: string,
    public status: number,
    public code?: string,
    public errors?: Record<string, string[]>,
  ) {
    super(message);
    this.name = 'MoziaError';
  }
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
    const body = await res.json().catch(() => ({}));
    const message =
      (body as { message?: string }).message ?? `Request failed: ${res.status}`;
    const code = (body as { code?: string }).code;
    const errors = (body as { errors?: Record<string, string[]> }).errors;
    throw new MoziaError(message, res.status, code, errors);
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
