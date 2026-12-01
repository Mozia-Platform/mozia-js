import { request, appPath } from './client.js';
import type { MoziaConfig } from './client.js';
import type { AppId, DeviceInfo, SignupParams, LoginParams } from './types.js';

/** An app user as the auth endpoints return it. */
export interface AuthUser {
  id: number;
  name?: string;
  email?: string;
  email_verified_at?: string | null;
}

/** Auth response with user and session. */
export interface AuthResponse {
  success: boolean;
  data: {
    user: AuthUser;
    session_token: string;
    session?: { id: number; expires_at?: string };
    installation?: { id: number; device_type?: string };
  };
  message?: string;
}

/** Me response. */
export interface MeResponse {
  success: boolean;
  data: {
    user: AuthUser;
  };
}

/** The wire shape is snake_case; the SDK surface is camelCase. */
function deviceInfoBody(deviceInfo?: DeviceInfo): Record<string, unknown> | undefined {
  if (!deviceInfo) return undefined;

  const body: Record<string, unknown> = {};
  if (deviceInfo.deviceName !== undefined) body.device_name = deviceInfo.deviceName;
  if (deviceInfo.os !== undefined) body.os = deviceInfo.os;
  if (deviceInfo.browser !== undefined) body.browser = deviceInfo.browser;
  // Additive push-related fields recorded on the session's installation (Core 1.3.0).
  if (deviceInfo.pushType !== undefined) body.push_type = deviceInfo.pushType;
  if (deviceInfo.appVersion !== undefined) body.app_version = deviceInfo.appVersion;
  if (deviceInfo.locale !== undefined) body.locale = deviceInfo.locale;

  return Object.keys(body).length > 0 ? body : undefined;
}

/** Create auth API module. */
export function createAuth(config: MoziaConfig) {
  return {
    /**
     * Sign up a new app user.
     *
     * The body is built field by field rather than serialising the params object:
     * the server validates the exact contract and an unexpected key is dropped
     * silently, so sending the object as-is hides mistakes instead of surfacing them.
     */
    signup: async (appId: AppId, params: SignupParams) => {
      const device = deviceInfoBody(params.deviceInfo);

      return request<AuthResponse>(config, appPath(appId, '/auth/signup'), {
        method: 'POST',
        body: JSON.stringify({
          name: params.name,
          email: params.email,
          password: params.password,
          password_confirmation: params.passwordConfirmation,
          ...(device ? { device_info: device } : {}),
        }),
      });
    },

    /** Log in an app user. */
    login: async (appId: AppId, params: LoginParams) => {
      const device = deviceInfoBody(params.deviceInfo);

      return request<AuthResponse>(config, appPath(appId, '/auth/login'), {
        method: 'POST',
        body: JSON.stringify({
          email: params.email,
          password: params.password,
          ...(device ? { device_info: device } : {}),
        }),
      });
    },

    /** Log out the current app user (requires session token). */
    logout: async (appId: AppId, deleteInstallation = false) =>
      request<{ success: boolean; message?: string }>(
        config,
        appPath(appId, '/auth/logout'),
        {
          method: 'POST',
          body: JSON.stringify({ delete_installation: deleteInstallation }),
        },
      ),

    /** Get a new client with session token (for chaining after login). */
    withSession: (sessionToken: string): MoziaConfig => ({
      ...config,
      sessionToken,
    }),

    /** Get current app user (requires session token). */
    me: async (appId: AppId) =>
      request<MeResponse>(config, appPath(appId, '/auth/me')),
  };
}
