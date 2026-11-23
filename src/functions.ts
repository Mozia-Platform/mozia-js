import { clientUnsupported } from './unsupported.js';
import type { MoziaConfig } from './client.js';
import type { AppId } from './types.js';

export function createFunctions(_config: MoziaConfig) {
  return {
    /**
     * @deprecated Not available to client SDKs. In Mozia Core 1.0 Cloud Functions are
     * served only to a server key (and answer 503 `CLOUD_CODE_DISABLED` even then). Always
     * rejects locally with a `MoziaError` coded `CLIENT_UNSUPPORTED` (status 0); no request
     * is sent. Kept for source compatibility.
     */
    invoke: (_appId: AppId, _name: string, _params: Record<string, unknown> = {}) =>
      clientUnsupported<{ data: { result: unknown } }>('Cloud Functions'),
  };
}
