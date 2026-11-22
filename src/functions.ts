import { request, appPath } from './client.js';
import type { MoziaConfig } from './client.js';
import type { AppId } from './types.js';

export function createFunctions(config: MoziaConfig) {
  return {
    /**
     * @deprecated Not available in Mozia Core 1.0. Cloud Code is disabled and answers
     * 503 `CLOUD_CODE_DISABLED`; the route is also server-side only (`X-Mozia-Api-Key`),
     * so this SDK's public app key is refused with 401 before that.
     */
    invoke: (appId: AppId, name: string, params: Record<string, unknown> = {}) =>
      request<{ data: { result: unknown } }>(
        config,
        appPath(appId, `/functions/${name}`),
        { method: 'POST', body: JSON.stringify({ params }) },
      ),
  };
}
