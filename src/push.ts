import { request, appPath } from './client.js';
import type { MoziaConfig } from './client.js';
import type { AppId, PushPayload, Installation } from './types.js';

export function createPush(config: MoziaConfig) {
  return {
    send: (appId: AppId, payload: PushPayload) =>
      request<{ data: { queued: number; message: string } }>(
        config,
        appPath(appId, '/push/send'),
        { method: 'POST', body: JSON.stringify(payload) },
      ),
    register: (
      appId: AppId,
      params: {
        device_token: string;
        device_type: 'ios' | 'android' | 'web' | 'desktop';
        app_user_id?: number;
        app_version?: string;
        locale?: string;
        push_type?: 'fcm' | 'apns';
      },
    ) =>
      request<{ data: Installation }>(config, appPath(appId, '/installations'), {
        method: 'POST',
        body: JSON.stringify(params),
      }),
  };
}
