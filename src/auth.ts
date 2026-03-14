import { request, appPath } from './client.js';
import type { MoziaConfig } from './client.js';
import type { AppId, SignupParams, LoginParams } from './types.js';

/** Auth response with user and session. */
export interface AuthResponse {
  success: boolean;
  data: {
    user: { id: number; name?: string; email?: string };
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
    user: { id: number; name?: string; email?: string };
  };
}

/** Create auth API module. */
export function createAuth(config: MoziaConfig) {
  return {
    /** Sign up a new app user. */
    signup: (appId: AppId, params: SignupParams) =>
      request<AuthResponse>(config, appPath(appId, '/auth/signup'), {
        method: 'POST',
        body: JSON.stringify(params),
      }),

    /** Log in an app user. */
    login: (appId: AppId, params: LoginParams) =>
      request<AuthResponse>(config, appPath(appId, '/auth/login'), {
        method: 'POST',
        body: JSON.stringify(params),
      }),

    /** Log out the current app user (requires session token). */
    logout: (appId: AppId, deleteInstallation = false) =>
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
    me: (appId: AppId) =>
      request<MeResponse>(config, appPath(appId, '/auth/me')),
  };
}
