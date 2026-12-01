import { clientUnsupported } from './unsupported.js';
import type { MoziaConfig } from './client.js';
import type { AppId, PushPayload, Installation } from './types.js';

/**
 * Not available to client SDKs.
 *
 * Sending push notifications and registering installations (with a real push token) are
 * server-side operations: Core authorizes them only for a server key (`rest_api_key` /
 * `master_key`) or a dashboard session, never for a public/client key. A server key must
 * never be shipped in a client, so both methods here keep rejecting locally with a
 * `MoziaError` coded `CLIENT_UNSUPPORTED` (status 0) and send no request. This behavior is
 * unchanged for source compatibility — they are deliberately NOT turned into privileged
 * network calls.
 *
 * Use these from a server instead:
 * - Sending + history: `MoziaServer` (see `server.ts`), with a server key.
 * - Registering a real push token: `MoziaServer.installations.register`.
 *
 * Client-safe device registration still happens through auth: passing `deviceInfo` to
 * `auth.signup` / `auth.login` records an installation for the session (keyed by the device
 * name, carrying `pushType` / `appVersion` / `locale`) — it does not carry a real push token.
 */
export function createPush(_config: MoziaConfig) {
  return {
    /** @deprecated Not available to client SDKs; rejects with `CLIENT_UNSUPPORTED`. See `createPush`. */
    send: (_appId: AppId, _payload: PushPayload) =>
      clientUnsupported<{ data: { queued: number; message: string } }>('Push notifications'),
    /** @deprecated Not available to client SDKs; rejects with `CLIENT_UNSUPPORTED`. See `createPush`. */
    register: (
      _appId: AppId,
      _params: {
        device_token: string;
        device_type: 'ios' | 'android' | 'web' | 'desktop';
        app_user_id?: number;
        app_version?: string;
        locale?: string;
        push_type?: 'fcm' | 'apns';
      },
    ) => clientUnsupported<{ data: Installation }>('Push installations'),
  };
}
