// Server-only entry point for `@mozia/js/server`.
//
// This module is NOT re-exported from the client entry (`@mozia/js`), so it never enters a browser
// or React Native bundle by default. It holds the privileged `MoziaServer`, which authenticates
// with a SERVER key (`X-Mozia-Api-Key`) and must run only on your own backend. Keeping it on a
// separate entry is a packaging boundary, not a security guarantee: it does not prevent a developer
// from deliberately importing it into a mobile app, so never ship a server key in a client.
import {
  appPath,
  errorFromResponse,
  idSegment,
  MoziaError,
  send,
} from './client.js';
import type { AppId, PaginatedResponse } from './types.js';
import type {
  CancelResult,
  InstallationRegistration,
  InstallationUpdate,
  NotificationDetail,
  NotificationSendResult,
  NotificationSummary,
  NotificationTarget,
  PushInstallation,
  RetryResult,
  SendNotificationParams,
} from './push-types.js';

/**
 * Configuration for the server-side Mozia client.
 *
 * This client performs PRIVILEGED operations — registering any device, sending notifications,
 * reading delivery history — that Core authorizes only with a server key. It must run on a server
 * you control and MUST NEVER be bundled in a browser, mobile or desktop app: a server key carries
 * broad write access and can be read straight out of shipped code. Client apps use the regular
 * `Mozia` client with a public key and never need a server key for push.
 */
export interface MoziaServerConfig {
  /** Base URL of the Mozia API (e.g. https://your-mozia-server.com). */
  serverURL: string;
  /**
   * A SERVER key: `rest_api_key` or `master_key` (whichever holds the needed capabilities —
   * `installations.*` and `push.send`). Never a public key (`javascript_key`, `client_key`,
   * `dotnet_key`), which Core does not authorize for installations or push and which would be
   * rejected with 403 `FORBIDDEN`.
   */
  apiKey: string;
  /** Abort a request that has not answered within this many milliseconds (`TIMEOUT`). */
  timeoutMs?: number;
}

interface Envelope<T> {
  success: boolean;
  data: T;
  message?: string;
}

/** Sends one server request with `X-Mozia-Api-Key`. Mirrors the client transport's error handling. */
async function serverRequest<T>(
  config: MoziaServerConfig,
  path: string,
  options: { method?: 'GET' | 'POST' | 'PUT' | 'DELETE'; body?: string } = {},
): Promise<T> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    // Core authenticates server operations with X-Mozia-Api-Key (AuthenticateWithMoziaKey).
    'X-Mozia-Api-Key': config.apiKey,
  };
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  const url = `${config.serverURL.replace(/\/$/, '')}${path}`;
  const res = await send(
    { serverURL: config.serverURL, appKey: config.apiKey, timeoutMs: config.timeoutMs },
    url,
    { method: options.method ?? 'GET', headers, body: options.body },
  );

  if (!res.ok) {
    throw await errorFromResponse(res);
  }
  if (res.status === 204) {
    return undefined as T;
  }
  try {
    return (await res.json()) as T;
  } catch (error) {
    throw new MoziaError(
      `Expected a JSON response, got something else (status ${res.status}).`,
      res.status,
      'INVALID_RESPONSE',
      undefined,
      undefined,
      error,
    );
  }
}

function positiveIntList(value: unknown, name: string): number[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new MoziaError(`${name} must be a non-empty array of ids.`, 0, 'INVALID_ARGUMENT');
  }
  // idSegment validates each is a positive integer id; map back to numbers for the JSON body.
  return value.map((v) => Number(idSegment(v, `${name}[]`)));
}

/**
 * Maps an explicit target to Core's targeting fields. Empty, missing or invalid targeting is
 * refused locally — it is NEVER silently turned into an all-devices broadcast. A broadcast must be
 * stated with `{ all: true }`, which sends no targeting fields (Core then addresses all devices).
 */
function targetBody(target: NotificationTarget): Record<string, unknown> {
  if (target && typeof target === 'object') {
    if ('installationIds' in target) {
      return { installation_ids: positiveIntList(target.installationIds, 'target.installationIds') };
    }
    if ('appUserIds' in target) {
      return { app_user_ids: positiveIntList(target.appUserIds, 'target.appUserIds') };
    }
    if ('channels' in target) {
      const channels = target.channels;
      if (!Array.isArray(channels) || channels.length === 0 || channels.some((c) => typeof c !== 'string' || c === '')) {
        throw new MoziaError('target.channels must be a non-empty array of channel names.', 0, 'INVALID_ARGUMENT');
      }
      return { channels };
    }
    if ('all' in target && target.all === true) {
      // Explicit broadcast: Core requires the broadcast flag (it no longer treats a missing target
      // as "everyone"). Sending no targeting fields would now be rejected.
      return { broadcast: true };
    }
  }
  throw new MoziaError(
    'target must be { installationIds }, { appUserIds }, { channels } or { all: true }.',
    0,
    'INVALID_ARGUMENT',
  );
}

function sendBody(params: SendNotificationParams): string {
  if (!params || typeof params.title !== 'string' || params.title === '') {
    throw new MoziaError('title is required.', 0, 'INVALID_ARGUMENT');
  }
  if (typeof params.body !== 'string' || params.body === '') {
    throw new MoziaError('body is required.', 0, 'INVALID_ARGUMENT');
  }

  const body: Record<string, unknown> = {
    title: params.title,
    body: params.body,
    ...targetBody(params.target),
  };
  if (params.data !== undefined) body.data = params.data;
  if (params.scheduledAt !== undefined) {
    body.scheduled_at =
      params.scheduledAt instanceof Date ? params.scheduledAt.toISOString() : params.scheduledAt;
  }
  if (params.idempotencyKey !== undefined) body.idempotency_key = params.idempotencyKey;

  return JSON.stringify(body);
}

/** Server-side installation management (requires `installations.*` capabilities). */
function createServerInstallations(config: MoziaServerConfig) {
  return {
    /**
     * Register (or re-register) a device installation. Core upserts by `deviceToken`, so calling
     * this again with the same token updates that installation — this is also how a token or
     * metadata update is done. `POST /api/apps/{app}/installations`.
     */
    register: (appId: AppId, params: InstallationRegistration) => {
      if (!params || typeof params.deviceToken !== 'string' || params.deviceToken === '') {
        return Promise.reject(new MoziaError('deviceToken is required.', 0, 'INVALID_ARGUMENT'));
      }
      const body: Record<string, unknown> = {
        device_token: params.deviceToken,
        device_type: params.deviceType,
      };
      if (params.pushType !== undefined) body.push_type = params.pushType;
      if (params.appUserId !== undefined) body.app_user_id = params.appUserId;
      if (params.appVersion !== undefined) body.app_version = params.appVersion;
      if (params.locale !== undefined) body.locale = params.locale;

      return serverRequest<Envelope<PushInstallation>>(config, appPath(appId, '/installations'), {
        method: 'POST',
        body: JSON.stringify(body),
      });
    },

    /** Alias for `register`: updating a token or metadata is a re-registration of the same device. */
    update: (appId: AppId, params: InstallationUpdate) =>
      createServerInstallations(config).register(appId, params),

    /**
     * List installations (authorized, masked tokens). `GET /api/apps/{app}/installations`.
     * Core has no single-installation GET; read one by listing and filtering.
     */
    list: (appId: AppId, options: { limit?: number; skip?: number } = {}) => {
      // append(), never set(): React Native's URLSearchParams implements only the constructor,
      // append() and toString(); set() throws. Each key is added at most once.
      const query = new URLSearchParams();
      if (options.limit !== undefined) query.append('limit', String(options.limit));
      if (options.skip !== undefined) query.append('skip', String(options.skip));
      const qs = query.toString();
      return serverRequest<PaginatedResponse<PushInstallation>>(
        config,
        appPath(appId, `/installations${qs ? `?${qs}` : ''}`),
      );
    },

    /** Remove an installation. `DELETE /api/apps/{app}/installations/{id}`. */
    remove: (appId: AppId, installationId: number) =>
      serverRequest<{ success: boolean; message: string }>(
        config,
        appPath(appId, `/installations/${idSegment(installationId, 'installationId')}`),
        { method: 'DELETE' },
      ),
  };
}

/** Server-side push sending + history (requires the `push.send` capability). */
function createServerPush(config: MoziaServerConfig) {
  return {
    /**
     * Send a notification immediately (or at `scheduledAt`, if set). `POST /push/send`.
     *
     * `async` so that local argument validation (title/body/targeting via {@link sendBody}) surfaces
     * as a REJECTED promise rather than a synchronous throw — the method always returns a promise,
     * matching the rest of the SDK, so callers can rely on `.catch`/`await`.
     */
    send: async (appId: AppId, params: SendNotificationParams) =>
      serverRequest<Envelope<NotificationSendResult>>(config, appPath(appId, '/push/send'), {
        method: 'POST',
        body: sendBody(params),
      }),

    /** Schedule a notification for a future time. Requires `scheduledAt`. `POST /push/send`. */
    schedule: async (
      appId: AppId,
      params: SendNotificationParams & { scheduledAt: string | Date },
    ) => {
      if (params?.scheduledAt === undefined) {
        return Promise.reject(
          new MoziaError('schedule requires scheduledAt.', 0, 'INVALID_ARGUMENT'),
        );
      }
      return serverRequest<Envelope<NotificationSendResult>>(config, appPath(appId, '/push/send'), {
        method: 'POST',
        body: sendBody(params),
      });
    },

    /** List recent notifications (history). `GET /push/notifications`. */
    listNotifications: (appId: AppId, options: { limit?: number } = {}) => {
      const qs = options.limit !== undefined ? `?limit=${idSegment(options.limit, 'limit')}` : '';
      return serverRequest<{ success: boolean; data: NotificationSummary[] }>(
        config,
        appPath(appId, `/push/notifications${qs}`),
      );
    },

    /** Get one notification with its per-status delivery counts. `GET /push/notifications/{id}`. */
    getNotification: (appId: AppId, notificationId: number) =>
      serverRequest<Envelope<NotificationDetail>>(
        config,
        appPath(appId, `/push/notifications/${idSegment(notificationId, 'notificationId')}`),
      ),

    /** Cancel a notification's pending deliveries. `DELETE /push/notifications/{id}`. */
    cancel: (appId: AppId, notificationId: number) =>
      serverRequest<Envelope<CancelResult>>(
        config,
        appPath(appId, `/push/notifications/${idSegment(notificationId, 'notificationId')}`),
        { method: 'DELETE' },
      ),

    /** Requeue a notification's failed / outcome-unknown deliveries. `POST /push/notifications/{id}/retry`. */
    retry: (appId: AppId, notificationId: number) =>
      serverRequest<Envelope<RetryResult>>(
        config,
        appPath(appId, `/push/notifications/${idSegment(notificationId, 'notificationId')}/retry`),
        { method: 'POST' },
      ),
  };
}

/**
 * Server-side Mozia client for privileged push + installation operations.
 *
 * Separate from the client `Mozia` on purpose: these operations require a server key, which a
 * client application must never hold. Provider credential configuration stays out of the SDK
 * entirely — it is a dashboard/administrative function and credentials are never returned.
 *
 * @example
 * ```ts
 * import { MoziaServer } from '@mozia/js';
 *
 * const server = new MoziaServer({ serverURL: process.env.MOZIA_URL!, apiKey: process.env.MOZIA_SERVER_KEY! });
 *
 * await server.push.send(appId, {
 *   title: 'Order shipped',
 *   body: 'Your order is on its way.',
 *   target: { appUserIds: [42] },
 *   idempotencyKey: 'order-5571-shipped',
 * });
 * ```
 */
export class MoziaServer {
  readonly config: MoziaServerConfig;
  readonly installations: ReturnType<typeof createServerInstallations>;
  readonly push: ReturnType<typeof createServerPush>;

  constructor(config: MoziaServerConfig) {
    this.config = config;
    this.installations = createServerInstallations(config);
    this.push = createServerPush(config);
  }
}
