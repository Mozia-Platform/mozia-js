import { request, appPath } from './client.js';
import type { MoziaConfig } from './client.js';
import type { AppId } from './types.js';

export function createFunctions(config: MoziaConfig) {
  return {
    invoke: (appId: AppId, name: string, params: Record<string, unknown> = {}) =>
      request<{ data: { result: unknown } }>(
        config,
        appPath(appId, `/functions/${name}`),
        { method: 'POST', body: JSON.stringify({ params }) },
      ),
  };
}
