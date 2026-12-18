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
import type {
  LifecycleHook,
  LifecycleHookCreated,
  LifecycleHookCreateParams,
  LifecycleHookExecution,
  LifecycleHookSecretReveal,
  LifecycleHookTestResult,
  LifecycleHookUpdateParams,
} from './lifecycle-hook-types.js';
import type {
  FunctionCreateParams,
  FunctionDeployRevisionParams,
  FunctionInvocation,
  FunctionInvokeAuth,
  FunctionInvokeOptions,
  FunctionRevision,
  FunctionSecretReveal,
  FunctionUpdateParams,
  MoziaFunction,
} from './function-types.js';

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

/** A plain integer value (priority), or a local INVALID_ARGUMENT. Unlike an id, 0 and negatives are allowed. */
function integerValue(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw new MoziaError(`${name} must be an integer.`, 0, 'INVALID_ARGUMENT');
  }
  return value;
}

/** A boolean value, or a local INVALID_ARGUMENT. */
function booleanValue(value: unknown, name: string): boolean {
  if (typeof value !== 'boolean') {
    throw new MoziaError(`${name} must be a boolean.`, 0, 'INVALID_ARGUMENT');
  }
  return value;
}

/**
 * A nullable timeout in milliseconds. `null` is a deliberate value (use the Core config default)
 * and is sent through; a provided non-null value must be a positive integer.
 */
function nullableTimeoutMs(value: number | null): number | null {
  if (value === null) return null;
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
    throw new MoziaError('timeoutMs must be a positive integer or null.', 0, 'INVALID_ARGUMENT');
  }
  return value;
}

function lifecycleHookCreateBody(params: LifecycleHookCreateParams): string {
  if (!params || typeof params.event !== 'string' || params.event.length === 0) {
    throw new MoziaError('event is required.', 0, 'INVALID_ARGUMENT');
  }
  const isFunction = params.targetKind === 'function';
  const body: Record<string, unknown> = { event: params.event };
  if (isFunction) {
    // A function target (M4) needs no URL; it invokes the named function (after-events only).
    body.target_kind = 'function';
    body.target_function_id = positiveIntValue(params.targetFunctionId, 'targetFunctionId');
  } else {
    if (typeof params.url !== 'string' || params.url === '') {
      throw new MoziaError('url is required for a url target.', 0, 'INVALID_ARGUMENT');
    }
    body.url = params.url;
  }
  withCollectionId(body, params.collectionId);
  if (params.priority !== undefined) body.priority = integerValue(params.priority, 'priority');
  if (params.timeoutMs !== undefined) body.timeout_ms = nullableTimeoutMs(params.timeoutMs);
  if (params.transformAllowed !== undefined) {
    body.transform_allowed = booleanValue(params.transformAllowed, 'transformAllowed');
  }
  // description is nullable: send it through when the caller named the key at all (including null).
  if ('description' in params && params.description !== undefined) body.description = params.description;
  return JSON.stringify(body);
}

function lifecycleHookUpdateBody(params: LifecycleHookUpdateParams): string {
  if (!params || typeof params !== 'object') {
    throw new MoziaError('update params are required.', 0, 'INVALID_ARGUMENT');
  }
  const body: Record<string, unknown> = {};
  // PATCH is partial; §7 fixes the mutable set to url/active/priority/timeout_ms/transform_allowed/
  // description — event and collection scope are set at creation and never changed here.
  if (params.url !== undefined) {
    if (typeof params.url !== 'string' || params.url === '') {
      throw new MoziaError('url must be a non-empty string when present.', 0, 'INVALID_ARGUMENT');
    }
    body.url = params.url;
  }
  if (params.active !== undefined) body.active = booleanValue(params.active, 'active');
  if (params.priority !== undefined) body.priority = integerValue(params.priority, 'priority');
  if (params.timeoutMs !== undefined) body.timeout_ms = nullableTimeoutMs(params.timeoutMs);
  if (params.transformAllowed !== undefined) {
    body.transform_allowed = booleanValue(params.transformAllowed, 'transformAllowed');
  }
  if ('description' in params && params.description !== undefined) body.description = params.description;
  if (Object.keys(body).length === 0) {
    throw new MoziaError('update requires at least one field to change.', 0, 'INVALID_ARGUMENT');
  }
  return JSON.stringify(body);
}

/**
 * Server-side lifecycle-hook management (Mozia Core 1.5.0), requiring the `lifecycle_hooks.read`
 * capability for reads and `lifecycle_hooks.manage` for writes. A public app key or app-user session
 * holds neither and is refused by Core with 403 before any method runs — so these operations live
 * ONLY on the server entry point, the same boundary as webhook management.
 *
 * Secret discipline: the hook object never carries the signing secret. A generated or rotated secret
 * is returned exactly once, through {@link LifecycleHooksApi.create}/{@link LifecycleHooksApi.rotateSecret},
 * and is not available on any later read. Do not log or persist it in cleartext.
 */
function createServerLifecycleHooks(config: MoziaServerConfig) {
  const base = (appId: AppId) => appPath(appId, '/lifecycle-hooks');
  const one = (appId: AppId, hookId: number) =>
    appPath(appId, `/lifecycle-hooks/${idSegment(hookId, 'hookId')}`);

  return {
    /** List hooks (paginated; secret never included). `GET /api/apps/{app}/lifecycle-hooks`. */
    list: (appId: AppId, options: { limit?: number; skip?: number } = {}) =>
      serverRequest<PaginatedResponse<LifecycleHook>>(config, `${base(appId)}${pageQuery(options)}`),

    /**
     * Create a hook. `POST /api/apps/{app}/lifecycle-hooks` → 201.
     *
     * Returns `data = { hook, secret }`: the signing secret is revealed EXACTLY ONCE here and can
     * never be read back. Capture it now (rotate to get a fresh one).
     */
    create: async (appId: AppId, params: LifecycleHookCreateParams) =>
      serverRequest<Envelope<LifecycleHookCreated>>(config, base(appId), {
        method: 'POST',
        body: lifecycleHookCreateBody(params),
      }),

    /** Inspect one hook. `GET /api/apps/{app}/lifecycle-hooks/{hook}`. */
    get: (appId: AppId, hookId: number) =>
      serverRequest<Envelope<LifecycleHook>>(config, one(appId, hookId)),

    /**
     * Partially update a hook. `PATCH /api/apps/{app}/lifecycle-hooks/{hook}`.
     * Mutable fields only (url/active/priority/timeout_ms/transform_allowed/description); the event,
     * collection scope and secret are never changed here (use rotate-secret for the secret).
     */
    update: async (appId: AppId, hookId: number, params: LifecycleHookUpdateParams) =>
      serverRequest<Envelope<LifecycleHook>>(config, one(appId, hookId), {
        method: 'PATCH',
        body: lifecycleHookUpdateBody(params),
      }),

    /** Delete a hook. `DELETE /api/apps/{app}/lifecycle-hooks/{hook}`. */
    delete: (appId: AppId, hookId: number) =>
      serverRequest<{ success: boolean; message: string }>(config, one(appId, hookId), {
        method: 'DELETE',
      }),

    /** Activate a hook. `POST /api/apps/{app}/lifecycle-hooks/{hook}/activate` (no body). */
    activate: (appId: AppId, hookId: number) =>
      serverRequest<Envelope<LifecycleHook>>(config, `${one(appId, hookId)}/activate`, {
        method: 'POST',
      }),

    /** Deactivate a hook. `POST /api/apps/{app}/lifecycle-hooks/{hook}/deactivate` (no body). */
    deactivate: (appId: AppId, hookId: number) =>
      serverRequest<Envelope<LifecycleHook>>(config, `${one(appId, hookId)}/deactivate`, {
        method: 'POST',
      }),

    /**
     * Rotate the signing secret. `POST /api/apps/{app}/lifecycle-hooks/{hook}/rotate-secret` (no body).
     * Returns `data = { secret }`: the new secret is revealed EXACTLY ONCE and the previous secret
     * stops signing new requests.
     */
    rotateSecret: (appId: AppId, hookId: number) =>
      serverRequest<Envelope<LifecycleHookSecretReveal>>(config, `${one(appId, hookId)}/rotate-secret`, {
        method: 'POST',
      }),

    /** List a hook's execution history/diagnostics (paginated). `GET .../{hook}/executions`. */
    executions: (appId: AppId, hookId: number, options: { limit?: number; skip?: number } = {}) =>
      serverRequest<PaginatedResponse<LifecycleHookExecution>>(
        config,
        `${one(appId, hookId)}/executions${pageQuery(options)}`,
      ),

    /**
     * Send a synthetic, SSRF-checked, signed test request to the hook and record an execution; no
     * record is written. `POST .../{hook}/test` (no body) → 202. Returns `data = { result }` (the
     * recorded execution's id is `result.execution_id`).
     */
    test: (appId: AppId, hookId: number) =>
      serverRequest<Envelope<{ result: LifecycleHookTestResult }>>(
        config,
        `${one(appId, hookId)}/test`,
        { method: 'POST' },
      ),
  };
}

/** A positive integer config value (timeout/memory/concurrency), or a local INVALID_ARGUMENT. */
function positiveIntValue(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
    throw new MoziaError(`${name} must be a positive integer.`, 0, 'INVALID_ARGUMENT');
  }
  return value;
}

/** A non-empty array of non-empty strings (e.g. declared env-var names), or a local INVALID_ARGUMENT. */
function stringList(value: unknown, name: string): string[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new MoziaError(`${name} must be a non-empty array of strings.`, 0, 'INVALID_ARGUMENT');
  }
  if (value.some((v) => typeof v !== 'string' || v === '')) {
    throw new MoziaError(`each entry of ${name} must be a non-empty string.`, 0, 'INVALID_ARGUMENT');
  }
  return value as string[];
}

/** Map an app-user access policy to the Core body shape, or null. (M3) */
function appUserAccessBody(value: unknown): { app_user_ids: number[] } | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new MoziaError('appUserAccess must be an object { appUserIds: number[] } or null.', 0, 'INVALID_ARGUMENT');
  }
  const ids = (value as { appUserIds?: unknown }).appUserIds;
  return { app_user_ids: positiveIntList(ids, 'appUserAccess.appUserIds') };
}

/** The permitted per-function invoke-auth values; the exact set the SDK guards locally (§5). */
const INVOKE_AUTH_VALUES: readonly FunctionInvokeAuth[] = ['server', 'dashboard', 'app_user'];

/** A non-empty set of valid invoke-auth values (§5), or a local INVALID_ARGUMENT. */
function invokeAuthList(value: unknown): FunctionInvokeAuth[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new MoziaError(
      "invokeAuth must be a non-empty array of 'server' | 'dashboard' | 'app_user'.",
      0,
      'INVALID_ARGUMENT',
    );
  }
  if (value.some((v) => !INVOKE_AUTH_VALUES.includes(v as FunctionInvokeAuth))) {
    throw new MoziaError(
      "each invokeAuth entry must be one of 'server' | 'dashboard' | 'app_user'.",
      0,
      'INVALID_ARGUMENT',
    );
  }
  return value as FunctionInvokeAuth[];
}

/** A plain string→string config map (the non-secret `env`), or a local INVALID_ARGUMENT. */
function envMap(value: unknown): Record<string, string> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new MoziaError('env must be an object mapping names to string values.', 0, 'INVALID_ARGUMENT');
  }
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.some(([, v]) => typeof v !== 'string')) {
    throw new MoziaError('each env value must be a string.', 0, 'INVALID_ARGUMENT');
  }
  return value as Record<string, string>;
}

/**
 * Validates the `{function}` route segment, which Core binds by NAME or numeric id. A number (or a
 * plain decimal string) is an id, validated like any other id; any other string is a function name,
 * refused if empty, `.`/`..`, or carrying a path separator / control character / whitespace (so a
 * name can never traverse into another route), then percent-encoded. Mirrors {@link idSegment}'s
 * local-INVALID_ARGUMENT discipline.
 */
function functionSegment(value: unknown, name: string): string {
  if (typeof value === 'number') {
    return idSegment(value, name);
  }
  if (typeof value === 'string') {
    if (/^[1-9][0-9]*$/.test(value) && Number.isSafeInteger(Number(value))) {
      return value; // a numeric-id string: address it as an id
    }
    if (value !== '' && value !== '.' && value !== '..' && !/[/\\\s\u0000-\u001f\u007f]/.test(value)) {
      return encodeURIComponent(value);
    }
  }
  let shown: string;
  try {
    shown = typeof value === 'number' ? String(value) : (JSON.stringify(value) ?? String(value));
  } catch {
    shown = typeof value;
  }
  throw new MoziaError(`${name} must be a function name or a positive integer id; got ${shown}.`, 0, 'INVALID_ARGUMENT');
}

/** Validates a secret name path segment (same rules as a function name), percent-encoded. */
function secretNameSegment(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value === '' ||
    value === '.' ||
    value === '..' ||
    /[/\\\s\u0000-\u001f\u007f]/.test(value)
  ) {
    throw new MoziaError('secret name must be a non-empty name without a path separator.', 0, 'INVALID_ARGUMENT');
  }
  return encodeURIComponent(value);
}

function functionCreateBody(params: FunctionCreateParams): string {
  if (!params || typeof params.name !== 'string' || params.name === '') {
    throw new MoziaError('name is required.', 0, 'INVALID_ARGUMENT');
  }
  const body: Record<string, unknown> = { name: params.name };
  if (params.runtime !== undefined) {
    if (typeof params.runtime !== 'string' || params.runtime === '') {
      throw new MoziaError('runtime must be a non-empty string when present.', 0, 'INVALID_ARGUMENT');
    }
    body.runtime = params.runtime;
  }
  // description is nullable: send it through when the caller named the key at all (including null).
  if ('description' in params && params.description !== undefined) body.description = params.description;
  if (params.timeoutMs !== undefined) body.timeout_ms = positiveIntValue(params.timeoutMs, 'timeoutMs');
  if (params.memoryMb !== undefined) body.memory_mb = positiveIntValue(params.memoryMb, 'memoryMb');
  if (params.maxConcurrency !== undefined) {
    body.max_concurrency = positiveIntValue(params.maxConcurrency, 'maxConcurrency');
  }
  if (params.invokeAuth !== undefined) body.invoke_auth = invokeAuthList(params.invokeAuth);
  if ('appUserAccess' in params && params.appUserAccess !== undefined) body.app_user_access = appUserAccessBody(params.appUserAccess);
  if (params.executionIdentity !== undefined) body.execution_identity = params.executionIdentity;
  if (params.serviceGrants !== undefined) body.service_grants = params.serviceGrants;
  if (params.allowNet !== undefined) body.allow_net = booleanValue(params.allowNet, 'allowNet');
  if (params.allowEnv !== undefined) body.allow_env = stringList(params.allowEnv, 'allowEnv');
  if (params.env !== undefined) body.env = envMap(params.env);
  return JSON.stringify(body);
}

function functionUpdateBody(params: FunctionUpdateParams): string {
  if (!params || typeof params !== 'object') {
    throw new MoziaError('update params are required.', 0, 'INVALID_ARGUMENT');
  }
  const body: Record<string, unknown> = {};
  // PATCH is partial; §4 fixes the mutable set to config only — name and runtime are set at creation
  // and never change here, and secrets move only through setSecret/deleteSecret.
  if ('description' in params && params.description !== undefined) body.description = params.description;
  if (params.timeoutMs !== undefined) body.timeout_ms = positiveIntValue(params.timeoutMs, 'timeoutMs');
  if (params.memoryMb !== undefined) body.memory_mb = positiveIntValue(params.memoryMb, 'memoryMb');
  if (params.maxConcurrency !== undefined) {
    body.max_concurrency = positiveIntValue(params.maxConcurrency, 'maxConcurrency');
  }
  if (params.invokeAuth !== undefined) body.invoke_auth = invokeAuthList(params.invokeAuth);
  if ('appUserAccess' in params && params.appUserAccess !== undefined) body.app_user_access = appUserAccessBody(params.appUserAccess);
  if (params.executionIdentity !== undefined) body.execution_identity = params.executionIdentity;
  if (params.serviceGrants !== undefined) body.service_grants = params.serviceGrants;
  if (params.allowNet !== undefined) body.allow_net = booleanValue(params.allowNet, 'allowNet');
  if (params.allowEnv !== undefined) body.allow_env = stringList(params.allowEnv, 'allowEnv');
  if (params.env !== undefined) body.env = envMap(params.env);
  if (Object.keys(body).length === 0) {
    throw new MoziaError('update requires at least one field to change.', 0, 'INVALID_ARGUMENT');
  }
  return JSON.stringify(body);
}

function functionRevisionBody(params: FunctionDeployRevisionParams): string {
  if (!params || typeof params.source !== 'string' || params.source === '') {
    throw new MoziaError('source is required.', 0, 'INVALID_ARGUMENT');
  }
  const body: Record<string, unknown> = { source: params.source };
  if (params.entrypoint !== undefined) {
    if (typeof params.entrypoint !== 'string' || params.entrypoint === '') {
      throw new MoziaError('entrypoint must be a non-empty string when present.', 0, 'INVALID_ARGUMENT');
    }
    body.entrypoint = params.entrypoint;
  }
  return JSON.stringify(body);
}

function functionInvokeBody(input: unknown, options: FunctionInvokeOptions): string {
  const body: Record<string, unknown> = {};
  if (input !== undefined) body.input = input;
  if (options?.mode !== undefined) {
    if (options.mode !== 'sync' && options.mode !== 'async') {
      throw new MoziaError("mode must be 'sync' or 'async'.", 0, 'INVALID_ARGUMENT');
    }
    body.mode = options.mode;
  }
  return JSON.stringify(body);
}

function functionSecretBody(value: unknown): string {
  if (typeof value !== 'string' || value === '') {
    throw new MoziaError('secret value must be a non-empty string.', 0, 'INVALID_ARGUMENT');
  }
  return JSON.stringify({ value });
}

/**
 * Server-side Functions-runtime management + invocation (Mozia Core 1.6.0), requiring the
 * `functions.read` capability for reads, `functions.manage` for writes (create/update/delete/deploy/
 * activate/secrets) and `functions.invoke` for invocation. A public app key or app-user session holds
 * none of these and is refused by Core with 403 before any method runs — so these operations live
 * ONLY on the server entry point, the same boundary as webhook and lifecycle-hook management.
 *
 * Secret + source discipline: secrets are WRITE-ONLY — `setSecret` answers with only
 * `{ name, secret_version }` and a value is never returned on any read. Source bytes are never
 * returned either; a revision carries its `digest`, not its `source`. Do not log a secret value.
 *
 * Maturity: BETA. Core runs function code OUT-OF-PROCESS in a sandbox and FAILS CLOSED when no
 * healthy, hostile-code-safe isolation provider is configured: activation is blocked and invocations
 * short-circuit to status `rejected` with `error_code` `FUNCTIONS_ISOLATION_UNAVAILABLE` (§2.3).
 */
function createServerFunctions(config: MoziaServerConfig) {
  const base = (appId: AppId) => appPath(appId, '/functions');
  const one = (appId: AppId, fn: string | number) =>
    appPath(appId, `/functions/${functionSegment(fn, 'function')}`);

  return {
    /** List functions (paginated; no source, no secrets). `GET /api/apps/{app}/functions`. */
    list: (appId: AppId, options: { limit?: number; skip?: number } = {}) =>
      serverRequest<PaginatedResponse<MoziaFunction>>(config, `${base(appId)}${pageQuery(options)}`),

    /**
     * Create a function. `POST /api/apps/{app}/functions`.
     *
     * `name` is required and unique per app; `name`/`runtime` are fixed at creation. Creating does
     * NOT activate — deploy a revision and `activate` (activation is gated by the fail-closed
     * isolation gate, §2.3).
     */
    create: async (appId: AppId, params: FunctionCreateParams) =>
      serverRequest<Envelope<MoziaFunction>>(config, base(appId), {
        method: 'POST',
        body: functionCreateBody(params),
      }),

    /**
     * Inspect one function by name or id. `GET /api/apps/{app}/functions/{function}`.
     * Returns metadata + the active revision's digest; never the source or secrets.
     */
    get: (appId: AppId, fn: string | number) =>
      serverRequest<Envelope<MoziaFunction>>(config, one(appId, fn)),

    /**
     * Partially update a function's config. `PATCH /api/apps/{app}/functions/{function}`.
     * Mutable config only (timeout/memory/concurrency/invoke_auth/allow_net/allow_env/env/description);
     * name and runtime are fixed at creation, and secrets change only via setSecret/deleteSecret.
     */
    update: async (appId: AppId, fn: string | number, patch: FunctionUpdateParams) =>
      serverRequest<Envelope<MoziaFunction>>(config, one(appId, fn), {
        method: 'PATCH',
        body: functionUpdateBody(patch),
      }),

    /** Delete (soft) a function. `DELETE /api/apps/{app}/functions/{function}`. */
    delete: (appId: AppId, fn: string | number) =>
      serverRequest<{ success: boolean; message: string }>(config, one(appId, fn), {
        method: 'DELETE',
      }),

    /**
     * Deploy a new immutable revision. `POST /api/apps/{app}/functions/{function}/revisions`.
     * Returns the created {@link FunctionRevision} (`revision`, `digest`, …). Deploying does NOT
     * activate — call `activate` with the returned revision.
     */
    deployRevision: async (appId: AppId, fn: string | number, params: FunctionDeployRevisionParams) =>
      serverRequest<Envelope<FunctionRevision>>(config, `${one(appId, fn)}/revisions`, {
        method: 'POST',
        body: functionRevisionBody(params),
      }),

    /** List a function's immutable revisions (paginated; no source). `GET .../{function}/revisions`. */
    revisions: (appId: AppId, fn: string | number, options: { limit?: number; skip?: number } = {}) =>
      serverRequest<PaginatedResponse<FunctionRevision>>(
        config,
        `${one(appId, fn)}/revisions${pageQuery(options)}`,
      ),

    /**
     * Activate a revision. `POST /api/apps/{app}/functions/{function}/activate`.
     * Pass a `revisionId` to activate a specific revision; omit it to activate the latest. Gated by
     * the fail-closed isolation gate — refused if no hardened provider is available (§2.3).
     */
    activate: (appId: AppId, fn: string | number, revisionId?: number) =>
      serverRequest<Envelope<MoziaFunction>>(config, `${one(appId, fn)}/activate`, {
        method: 'POST',
        body:
          revisionId !== undefined
            ? JSON.stringify({ revision_id: Number(idSegment(revisionId, 'revisionId')) })
            : undefined,
      }),

    /** Deactivate a function. `POST /api/apps/{app}/functions/{function}/deactivate` (no body). */
    deactivate: (appId: AppId, fn: string | number) =>
      serverRequest<Envelope<MoziaFunction>>(config, `${one(appId, fn)}/deactivate`, {
        method: 'POST',
      }),

    /**
     * Set (create or overwrite) a secret. `PUT /api/apps/{app}/functions/{function}/secrets/{name}`.
     * WRITE-ONLY: the response carries only `{ name, secret_version }` — the value is never returned
     * on any read. Do not log the value.
     */
    setSecret: async (appId: AppId, fn: string | number, name: string, value: string) =>
      serverRequest<Envelope<FunctionSecretReveal>>(
        config,
        `${one(appId, fn)}/secrets/${secretNameSegment(name)}`,
        { method: 'PUT', body: functionSecretBody(value) },
      ),

    /** Delete a secret. `DELETE /api/apps/{app}/functions/{function}/secrets/{name}`. */
    deleteSecret: (appId: AppId, fn: string | number, name: string) =>
      serverRequest<{ success: boolean; message: string }>(
        config,
        `${one(appId, fn)}/secrets/${secretNameSegment(name)}`,
        { method: 'DELETE' },
      ),

    /**
     * Invoke a function. `POST /api/apps/{app}/functions/{function}/invoke`.
     *
     * `mode: 'sync'` waits for a bounded result (`{ result, logs, status, … }`); `mode: 'async'`
     * enqueues and returns the queued invocation (HTTP 202). Either way the response decodes to a
     * {@link FunctionInvocation}. Code still runs OUT-OF-PROCESS; a fail-closed isolation gate yields
     * a `rejected` invocation (§2.3). Delivery is at-least-once (dedupe on `correlation_id`).
     */
    invoke: async (
      appId: AppId,
      fn: string | number,
      input?: unknown,
      options: FunctionInvokeOptions = {},
    ) =>
      serverRequest<Envelope<FunctionInvocation>>(config, `${one(appId, fn)}/invoke`, {
        method: 'POST',
        body: functionInvokeBody(input, options),
      }),

    /** List a function's invocation history (paginated). `GET .../{function}/invocations`. */
    invocations: (appId: AppId, fn: string | number, options: { limit?: number; skip?: number } = {}) =>
      serverRequest<PaginatedResponse<FunctionInvocation>>(
        config,
        `${one(appId, fn)}/invocations${pageQuery(options)}`,
      ),

    /**
     * Inspect one invocation (status + logs + bounded result). `GET .../{function}/invocations/{id}`.
     */
    invocation: (appId: AppId, fn: string | number, invocationId: number) =>
      serverRequest<Envelope<FunctionInvocation>>(
        config,
        `${one(appId, fn)}/invocations/${idSegment(invocationId, 'invocationId')}`,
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
  /** Privileged lifecycle-hook management (requires `lifecycle_hooks.read` / `lifecycle_hooks.manage`). */
  readonly lifecycleHooks: ReturnType<typeof createServerLifecycleHooks>;
  /**
   * Privileged Functions-runtime management + invocation (requires `functions.read` /
   * `functions.manage` / `functions.invoke`). BETA; fails closed without hardened isolation (§2.3).
   */
  readonly functions: ReturnType<typeof createServerFunctions>;

  constructor(config: MoziaServerConfig) {
    this.config = config;
    this.installations = createServerInstallations(config);
    this.push = createServerPush(config);
    this.webhooks = createServerWebhooks(config);
    this.lifecycleHooks = createServerLifecycleHooks(config);
    this.functions = createServerFunctions(config);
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

// Lifecycle-hook types are re-exported from the SERVER entry only, the same boundary as webhooks:
// they are never surfaced from the public `@mozia/js` client entry (`index.ts`).
export { LIFECYCLE_HOOK_EVENTS, LifecycleHookErrorCode } from './lifecycle-hook-types.js';
export type {
  LifecycleHook,
  LifecycleHookCreated,
  LifecycleHookCreateParams,
  LifecycleHookEvent,
  LifecycleHookExecution,
  LifecycleHookExecutionOutcome,
  LifecycleHookPhase,
  LifecycleHookSecretReveal,
  LifecycleHookTestResult,
  LifecycleHookUpdateParams,
} from './lifecycle-hook-types.js';

// Functions-runtime types are re-exported from the SERVER entry only, the same boundary as webhooks
// and lifecycle hooks: they are never surfaced from the public `@mozia/js` client entry (`index.ts`).
export { FUNCTION_INVOKE_AUTH, FunctionErrorCode } from './function-types.js';
export type {
  FunctionCreateParams,
  FunctionDeployRevisionParams,
  FunctionInvocation,
  FunctionInvocationStatus,
  FunctionInvocationTrigger,
  FunctionInvokeAuth,
  FunctionInvokeMode,
  FunctionInvokeOptions,
  FunctionRevision,
  FunctionRuntime,
  FunctionSecretReveal,
  FunctionUpdateParams,
  MoziaFunction,
} from './function-types.js';
