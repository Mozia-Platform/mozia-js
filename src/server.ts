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
import type {
  WebhookCreated,
  WebhookCreateParams,
  WebhookDelivery,
  WebhookSecretReveal,
  WebhookSubscription,
  WebhookUpdateParams,
} from './webhook-types.js';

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
  options: { method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'; body?: string } = {},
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

/** Builds the `?limit=&skip=` query for a list endpoint using append() only (React Native safe). */
function pageQuery(options: { limit?: number; skip?: number }): string {
  const query = new URLSearchParams();
  if (options.limit !== undefined) query.append('limit', String(options.limit));
  if (options.skip !== undefined) query.append('skip', String(options.skip));
  const qs = query.toString();
  return qs ? `?${qs}` : '';
}

/**
 * Validates a webhook `events` array locally before it goes on the wire. Core also validates (422),
 * but an empty/ill-typed array is a caller mistake we refuse without a round-trip. The set of valid
 * values is still Core's to enforce — we only guarantee a non-empty array of non-empty strings.
 */
function eventsBody(events: unknown): string[] {
  if (!Array.isArray(events) || events.length === 0) {
    throw new MoziaError('events must be a non-empty array of event types.', 0, 'INVALID_ARGUMENT');
  }
  if (events.some((e) => typeof e !== 'string' || e === '')) {
    throw new MoziaError('each event type must be a non-empty string.', 0, 'INVALID_ARGUMENT');
  }
  return events as string[];
}

/**
 * Serializes an optional `collectionId` to Core's `collection_id`. `null` is a deliberate value
 * (app-wide / clear scope) and is sent through; a provided non-null value must be a positive integer.
 */
function withCollectionId(body: Record<string, unknown>, collectionId: number | null | undefined): void {
  if (collectionId === undefined) return;
  body.collection_id = collectionId === null ? null : Number(idSegment(collectionId, 'collectionId'));
}

function webhookCreateBody(params: WebhookCreateParams): string {
  if (!params || typeof params.url !== 'string' || params.url === '') {
    throw new MoziaError('url is required.', 0, 'INVALID_ARGUMENT');
  }
  const body: Record<string, unknown> = {
    url: params.url,
    events: eventsBody(params.events),
  };
  // name is nullable: send it through when the caller named the key at all (including null).
  if ('name' in params && params.name !== undefined) body.name = params.name;
  withCollectionId(body, params.collectionId);
  return JSON.stringify(body);
}

function webhookUpdateBody(params: WebhookUpdateParams): string {
  if (!params || typeof params !== 'object') {
    throw new MoziaError('update params are required.', 0, 'INVALID_ARGUMENT');
  }
  const body: Record<string, unknown> = {};
  // PATCH is partial: only serialize the fields the caller actually set.
  if (params.url !== undefined) {
    if (typeof params.url !== 'string' || params.url === '') {
      throw new MoziaError('url must be a non-empty string when present.', 0, 'INVALID_ARGUMENT');
    }
    body.url = params.url;
  }
  if (params.events !== undefined) body.events = eventsBody(params.events);
  if ('name' in params && params.name !== undefined) body.name = params.name;
  withCollectionId(body, params.collectionId);
  if (params.enabled !== undefined) {
    if (typeof params.enabled !== 'boolean') {
      throw new MoziaError('enabled must be a boolean when present.', 0, 'INVALID_ARGUMENT');
    }
    body.enabled = params.enabled;
  }
  if (Object.keys(body).length === 0) {
    throw new MoziaError('update requires at least one field to change.', 0, 'INVALID_ARGUMENT');
  }
  return JSON.stringify(body);
}

/**
 * Server-side webhook management (requires the `webhooks.read` capability for reads and
 * `webhooks.manage` for writes). A public app key or app-user session holds neither and is refused
 * by Core with 403 before any method runs — so these operations live ONLY on the server entry point.
 *
 * Signing-secret discipline: the subscription object never carries the secret. A generated or
 * rotated secret is returned exactly once, through {@link WebhooksApi.create}/{@link WebhooksApi.rotateSecret},
 * and is not available on any later read. Do not log or persist it in cleartext.
 */
function createServerWebhooks(config: MoziaServerConfig) {
  const base = (appId: AppId) => appPath(appId, '/webhooks');
  const one = (appId: AppId, webhookId: number) =>
    appPath(appId, `/webhooks/${idSegment(webhookId, 'webhookId')}`);

  return {
    /** List subscriptions (paginated). `GET /api/apps/{app}/webhooks`. */
    list: (appId: AppId, options: { limit?: number; skip?: number } = {}) =>
      serverRequest<PaginatedResponse<WebhookSubscription>>(config, `${base(appId)}${pageQuery(options)}`),

    /**
     * Create a subscription. `POST /api/apps/{app}/webhooks`.
     *
     * Returns `data = { subscription, signing_secret }`: the 64-hex signing secret is revealed
     * EXACTLY ONCE here and can never be read back. Capture it now (rotate to get a fresh one).
     */
    create: async (appId: AppId, params: WebhookCreateParams) =>
      serverRequest<Envelope<WebhookCreated>>(config, base(appId), {
        method: 'POST',
        body: webhookCreateBody(params),
      }),

    /** Inspect one subscription. `GET /api/apps/{app}/webhooks/{webhook}`. */
    get: (appId: AppId, webhookId: number) =>
      serverRequest<Envelope<WebhookSubscription>>(config, one(appId, webhookId)),

    /**
     * Partially update a subscription. `PATCH /api/apps/{app}/webhooks/{webhook}`.
     * There is no secret field here — changing the URL keeps the same secret; use rotateSecret.
     */
    update: async (appId: AppId, webhookId: number, params: WebhookUpdateParams) =>
      serverRequest<Envelope<WebhookSubscription>>(config, one(appId, webhookId), {
        method: 'PATCH',
        body: webhookUpdateBody(params),
      }),

    /** Enable a subscription. `POST /api/apps/{app}/webhooks/{webhook}/enable` (no body). */
    enable: (appId: AppId, webhookId: number) =>
      serverRequest<Envelope<WebhookSubscription>>(config, `${one(appId, webhookId)}/enable`, {
        method: 'POST',
      }),

    /** Disable a subscription. `POST /api/apps/{app}/webhooks/{webhook}/disable` (no body). */
    disable: (appId: AppId, webhookId: number) =>
      serverRequest<Envelope<WebhookSubscription>>(config, `${one(appId, webhookId)}/disable`, {
        method: 'POST',
      }),

    /**
     * Rotate the signing secret. `POST /api/apps/{app}/webhooks/{webhook}/rotate-secret` (no body).
     *
     * Returns `data = { signing_secret, secret_version }`: the new 64-hex secret is revealed EXACTLY
     * ONCE and `secret_version` increments by 1. The previous secret stops signing new deliveries.
     */
    rotateSecret: (appId: AppId, webhookId: number) =>
      serverRequest<Envelope<WebhookSecretReveal>>(config, `${one(appId, webhookId)}/rotate-secret`, {
        method: 'POST',
      }),

    /** Delete (soft) a subscription. `DELETE /api/apps/{app}/webhooks/{webhook}`. */
    remove: (appId: AppId, webhookId: number) =>
      serverRequest<{ success: boolean; message: string }>(config, one(appId, webhookId), {
        method: 'DELETE',
      }),

    /** List a subscription's deliveries (paginated). `GET .../webhooks/{webhook}/deliveries`. */
    listDeliveries: (appId: AppId, webhookId: number, options: { limit?: number; skip?: number } = {}) =>
      serverRequest<PaginatedResponse<WebhookDelivery>>(
        config,
        `${one(appId, webhookId)}/deliveries${pageQuery(options)}`,
      ),

    /** Inspect one delivery. `GET .../webhooks/{webhook}/deliveries/{delivery}`. */
    getDelivery: (appId: AppId, webhookId: number, deliveryId: number) =>
      serverRequest<Envelope<WebhookDelivery>>(
        config,
        `${one(appId, webhookId)}/deliveries/${idSegment(deliveryId, 'deliveryId')}`,
      ),

    /**
     * Manually retry a delivery. `POST .../deliveries/{delivery}/retry` (no body).
     * Only a terminal, non-delivered delivery (failed/cancelled) is retryable; anything else is a
     * 409 `CONFLICT`.
     */
    retryDelivery: (appId: AppId, webhookId: number, deliveryId: number) =>
      serverRequest<Envelope<WebhookDelivery>>(
        config,
        `${one(appId, webhookId)}/deliveries/${idSegment(deliveryId, 'deliveryId')}/retry`,
        { method: 'POST' },
      ),

    /**
     * Enqueue a synthetic, SSRF-checked, signed test delivery. `POST .../webhooks/{webhook}/test`
     * (no body). Returns 202 with `data = { delivery }`.
     */
    test: (appId: AppId, webhookId: number) =>
      serverRequest<Envelope<{ delivery: WebhookDelivery }>>(
        config,
        `${one(appId, webhookId)}/test`,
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
  /** Privileged webhook management (requires `webhooks.read` / `webhooks.manage`). */
  readonly webhooks: ReturnType<typeof createServerWebhooks>;

  constructor(config: MoziaServerConfig) {
    this.config = config;
    this.installations = createServerInstallations(config);
    this.push = createServerPush(config);
    this.webhooks = createServerWebhooks(config);
  }
}

// Webhook types are re-exported from the SERVER entry only. They are never surfaced from the public
// `@mozia/js` client entry (`index.ts`), keeping webhook management off the browser/React Native API.
export { WEBHOOK_EVENT_TYPES, WebhookErrorCode } from './webhook-types.js';
export type {
  WebhookCreated,
  WebhookCreateParams,
  WebhookDelivery,
  WebhookDeliveryStatus,
  WebhookEventType,
  WebhookSecretReveal,
  WebhookSubscription,
  WebhookUpdateParams,
} from './webhook-types.js';
