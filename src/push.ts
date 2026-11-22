import { clientUnsupported } from './unsupported.js';
import type { MoziaConfig } from './client.js';
import type { AppId, PushPayload, Installation } from './types.js';

/**
 * Not available to client SDKs.
 *
 * In Mozia Core 1.0 sending pushes and registering installations are server-side
 * operations, authenticated only with a server key (or a dashboard session); `push/send`
 * answers 501 `PUSH_UNAVAILABLE` even then. A server key must never be shipped in a
 * client, so both methods reject locally with a `MoziaError` coded `CLIENT_UNSUPPORTED`
 * (status 0) and send no request. They are kept for source compatibility.
 *
 * There is no client-side push registration in Core 1.0. Passing `deviceInfo` to
 * `auth.signup` or `auth.login` records an installation for the session, keyed by the
 * device name — it does not carry a push token.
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
