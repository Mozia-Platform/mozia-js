import { MoziaError } from './client.js';

/**
 * A feature Mozia Core 1.0 serves only to a server key, which a client must never hold.
 * Rejects locally — no request is built or sent — so a client can neither leak a key nor
 * collect a misleading 401 from the server.
 */
export function clientUnsupported<T>(feature: string): Promise<T> {
  return Promise.reject(
    new MoziaError(
      `${feature} requires a server key and is not available to client SDKs in Mozia Core 1.0.`,
      0,
      'CLIENT_UNSUPPORTED',
    ),
  );
}
