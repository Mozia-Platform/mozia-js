import { appPath, MoziaError, request } from './client.js';
import type { MoziaConfig } from './client.js';
import type { AppId } from './types.js';
import type { DeviceType, PushInstallation, PushProvider } from './push-types.js';

/**
 * Client-side device installation management for an AUTHENTICATED APP USER (B2.1).
 *
 * These call Core's self-service routes (`/api/apps/{app}/me/installation`) with the client's
 * public app key PLUS the app-user session token — no server key is ever needed in a mobile app.
 * Every operation is scoped by Core to the caller's own session-bound installation: the owner is
 * the session's app user (never a client-supplied `app_user_id`), and a caller can only act on its
 * own device, so knowing another device's token or id grants nothing.
 *
 * Privileged, cross-user operations (registering arbitrary devices, sending notifications) stay on
 * `MoziaServer` and require a server key.
 */

/** Body for registering the caller's own device after authentication. */
export interface SelfInstallationParams {
  /** The real FCM/APNs token from the device. Sensitive. */
  deviceToken: string;
  deviceType: DeviceType;
  pushType?: PushProvider;
  appVersion?: string;
  locale?: string;
}

/** Permitted metadata updates for the caller's own installation (never ownership or the session). */
export interface SelfInstallationMetadata {
  deviceType?: DeviceType;
  pushType?: PushProvider;
  appVersion?: string;
  locale?: string;
}

function sessionError(): MoziaError {
  return new MoziaError(
    'Device management requires an app-user session. Authenticate and use withSession(token) first.',
    0,
    'UNAUTHENTICATED',
  );
}

export function createInstallations(config: MoziaConfig) {
  const path = (appId: AppId) => appPath(appId, '/me/installation');

  return {
    /**
     * Register (or re-register) the authenticated user's current device. Re-registering a token the
     * caller already owns refreshes it in place. A token is proof of possession of a device, NOT
     * ownership of someone else's installation: if the token still belongs to a DIFFERENT, logged-in
     * user, Core answers 409 `INSTALLATION_OWNERSHIP_CONFLICT` and the device is not transferred.
     * Account switching on a shared device therefore works by the prior user logging out (which
     * detaches/removes the installation) first, then the new user registering. `POST /me/installation`.
     */
    register: (appId: AppId, params: SelfInstallationParams) => {
      if (!config.sessionToken) return Promise.reject(sessionError());
      if (!params || typeof params.deviceToken !== 'string' || params.deviceToken === '') {
        return Promise.reject(new MoziaError('deviceToken is required.', 0, 'INVALID_ARGUMENT'));
      }
      const body: Record<string, unknown> = {
        device_token: params.deviceToken,
        device_type: params.deviceType,
      };
      if (params.pushType !== undefined) body.push_type = params.pushType;
      if (params.appVersion !== undefined) body.app_version = params.appVersion;
      if (params.locale !== undefined) body.locale = params.locale;

      return request<{ success: boolean; data: PushInstallation }>(config, path(appId), {
        method: 'POST',
        body: JSON.stringify(body),
      });
    },

    /**
     * Update (rotate) the caller's device token after the push provider issues a new one. Rotates
     * the caller's OWN installation in place; it never adopts a token already bound to another
     * device. `PATCH /me/installation`.
     */
    updateToken: (appId: AppId, deviceToken: string) => {
      if (!config.sessionToken) return Promise.reject(sessionError());
      if (typeof deviceToken !== 'string' || deviceToken === '') {
        return Promise.reject(new MoziaError('deviceToken is required.', 0, 'INVALID_ARGUMENT'));
      }
      return request<{ success: boolean; data: PushInstallation }>(config, path(appId), {
        method: 'PATCH',
        body: JSON.stringify({ device_token: deviceToken }),
      });
    },

    /** Update permitted metadata on the caller's own installation. `PATCH /me/installation`. */
    updateMetadata: (appId: AppId, metadata: SelfInstallationMetadata) => {
      if (!config.sessionToken) return Promise.reject(sessionError());
      const body: Record<string, unknown> = {};
      if (metadata.deviceType !== undefined) body.device_type = metadata.deviceType;
      if (metadata.pushType !== undefined) body.push_type = metadata.pushType;
      if (metadata.appVersion !== undefined) body.app_version = metadata.appVersion;
      if (metadata.locale !== undefined) body.locale = metadata.locale;
      if (Object.keys(body).length === 0) {
        return Promise.reject(new MoziaError('No metadata fields to update.', 0, 'INVALID_ARGUMENT'));
      }
      return request<{ success: boolean; data: PushInstallation }>(config, path(appId), {
        method: 'PATCH',
        body: JSON.stringify(body),
      });
    },

    /** Remove the caller's own installation (e.g. on sign-out). `DELETE /me/installation`. */
    remove: (appId: AppId) => {
      if (!config.sessionToken) return Promise.reject(sessionError());
      return request<{ success: boolean; message: string }>(config, path(appId), {
        method: 'DELETE',
      });
    },
  };
}
