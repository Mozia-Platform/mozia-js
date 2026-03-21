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
  /** App Key (REST API Key) for authentication */
  appKey: string;
  /** Optional session token for app user authentication */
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
