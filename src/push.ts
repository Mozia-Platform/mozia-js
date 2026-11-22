import { request, appPath } from './client.js';
import type { MoziaConfig } from './client.js';
import type { AppId, PushPayload, Installation } from './types.js';

/**
 * Not usable from a client application against Mozia Core 1.0.
 *
 * Both routes are privileged server-side operations: the server authenticates them only
 * with a secret key in `X-Mozia-Api-Key` (or a dashboard session), and this SDK sends the
 * public `X-Mozia-App-Key`, so they are refused with 401. A secret key must never be
 * shipped in a client to get around that. Core 1.0 also has no push provider, so
 * `push/send` answers 501 `PUSH_UNAVAILABLE` even when properly authenticated.
 *
 * There is no client-side push registration in Core 1.0. Passing `deviceInfo` to
 * `auth.signup` or `auth.login` records an installation for the session, keyed by the
 * device name — it does not carry a push token.
 */
export function createPush(config: MoziaConfig) {
  return {
    /** @deprecated Server-side only, and unavailable in Core 1.0 (501). See `createPush`. */
    send: (appId: AppId, payload: PushPayload) =>
      request<{ data: { queued: number; message: string } }>(
        config,
        appPath(appId, '/push/send'),
        { method: 'POST', body: JSON.stringify(payload) },
      ),
    /**
     * @deprecated Server-side only (`X-Mozia-Api-Key`); refused with 401 from this SDK.
     * See `createPush`.
     */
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
