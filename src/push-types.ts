/**
 * Canonical push + installation types, aligned with the actual Mozia Core 1.3.0 contract
 * (push_provider_configs, notifications, notification_deliveries and InstallationResource).
 *
 * These are the types the server-side push/installation operations use (see `server.ts`). They
 * are plain data and carry no runtime dependency, so the React Native SDK can reuse them as-is.
 */

/** A provider Core can deliver through. */
export type PushProvider = 'fcm' | 'apns';

/** The device platforms Core accepts for an installation (`device_type`). */
export type DeviceType = 'ios' | 'android' | 'web' | 'desktop';

/**
 * A device installation as Core returns it (`InstallationResource`).
 *
 * The raw device token is NEVER returned — Core exposes only a short, non-reversible
 * `device_token_suffix`. Treat even the suffix as device-identifying, not as a credential.
 */
export interface PushInstallation {
  id: number;
  app_id: number;
  /** The last 6 characters of the device token, or null. The full token is never returned. */
  device_token_suffix: string | null;
  device_type: string;
  app_user_id: number | null;
  /** Present when the server loaded the owner; `email` only when the caller may read it (AUTH-04). */
  app_user?: { id: number; name: string; email?: string } | null;
  app_version: string | null;
  locale: string | null;
  push_type: PushProvider | null;
  created_at: string;
  updated_at: string;
}

/**
 * Body for registering (or re-registering) an installation from the server.
 *
 * `deviceToken` is the real FCM/APNs token and is a sensitive value: it is send-capable and must
 * never be logged or surfaced to other users. Core upserts by `deviceToken`, so re-registering the
 * same token updates that installation rather than creating a new one — this is also how a token or
 * metadata update is performed.
 */
export interface InstallationRegistration {
  /** The real push token from the device's push provider. Sensitive. */
  deviceToken: string;
  deviceType: DeviceType;
  pushType?: PushProvider;
  /**
   * The owning app user. A server key may set this to register on an app user's behalf; omit it for
   * an anonymous device. (An app-user client never sets this — ownership comes from its session.)
   */
  appUserId?: number;
  appVersion?: string;
  locale?: string;
}

/** Updating a device token or installation metadata is a re-registration of the same device. */
export type InstallationUpdate = InstallationRegistration;

/**
 * Explicit notification target. Exactly one variant; there is no implicit "send to everyone" —
 * a broadcast must be stated with `{ all: true }`.
 */
export type NotificationTarget =
  | { installationIds: number[] }
  | { appUserIds: number[] }
  | { channels: string[] }
  | { all: true };

/** Parameters for sending (or scheduling) a notification from the server. */
export interface SendNotificationParams {
  title: string;
  body: string;
  /** Arbitrary JSON delivered alongside the notification. */
  data?: Record<string, unknown>;
  /** Required and explicit — see {@link NotificationTarget}. */
  target: NotificationTarget;
  /**
   * When set to a future time, Core schedules the notification instead of sending immediately. A
   * `Date` is serialized as an absolute ISO-8601 instant.
   */
  scheduledAt?: string | Date;
  /**
   * Caller-provided idempotency key. A repeat with the SAME key and the SAME request is a safe
   * replay; the same key with a DIFFERENT request is rejected with `PUSH_IDEMPOTENCY_CONFLICT`.
   */
  idempotencyKey?: string;
}

/** The result of `send`/`schedule` (`POST /push/send`). */
export interface NotificationSendResult {
  notification_id: number;
  /** The notification's initial status: `queued` for immediate, `scheduled` for a future send. */
  status: PushDeliveryStatus;
  scheduled_at: string | null;
  /** How many per-device deliveries were created. */
  deliveries: number;
}

/** A notification as the history list returns it (`GET /push/notifications`). */
export interface NotificationSummary {
  id: number;
  title: string;
  status: PushDeliveryStatus | string;
  scheduled_at: string | null;
  created_at: string | null;
}

/** Counts of per-device deliveries keyed by status (`GET /push/notifications/{id}`). */
export type DeliveryStatusCounts = Partial<Record<PushDeliveryStatus, number>>;

/** A notification with its per-status delivery counts. */
export interface NotificationDetail extends NotificationSummary {
  delivery_status_counts: DeliveryStatusCounts;
}

/**
 * Delivery status, with Core's exact meanings. These are stable identifiers.
 *
 * - `scheduled`         — created with a future time, not yet queued.
 * - `queued`            — persisted and handed to the queue.
 * - `processing`        — a worker has claimed it; an attempt is in flight.
 * - `provider_accepted` — the PROVIDER accepted the message. NOT a confirmation that the device
 *                         received it. There is deliberately no `delivered` status.
 * - `retry_pending`     — a temporary failure; it will be retried.
 * - `outcome_unknown`   — the transport result was ambiguous. Retried within bounds; the message
 *                         may already have been delivered, so a duplicate is possible.
 * - `failed`            — a permanent failure, or retries were exhausted.
 * - `cancelled`         — cancelled before a terminal provider outcome.
 */
export type PushDeliveryStatus =
  | 'scheduled'
  | 'queued'
  | 'processing'
  | 'provider_accepted'
  | 'retry_pending'
  | 'outcome_unknown'
  | 'failed'
  | 'cancelled';

/** Result of cancelling a notification. */
export interface CancelResult {
  cancelled_deliveries: number;
}

/** Result of retrying a notification's failed/unknown deliveries. */
export interface RetryResult {
  requeued_deliveries: number;
}

/**
 * Error codes the push + installation operations can surface through `MoziaError.code`. Verified
 * against Core; the SDK does not invent codes.
 *
 * - `CLIENT_UNSUPPORTED`        — a server-only feature was called on the client; no request sent.
 * - `PUSH_UNAVAILABLE`          — 501; push is off for the deployment, or the targeted app has no
 *                                 enabled, configured provider for the targets.
 * - `PUSH_IDEMPOTENCY_CONFLICT` — 409; an idempotency key was reused with a different request.
 * - `UNAUTHENTICATED`           — 401; no/invalid credentials.
 * - `FORBIDDEN`                 — 403; the key/session lacks the capability (e.g. a public key).
 * - `NOT_FOUND`                 — 404; unknown id, or an id from another app (isolation).
 * - `VALIDATION_ERROR`          — 422; the request failed server validation.
 */
export const PushErrorCode = {
  ClientUnsupported: 'CLIENT_UNSUPPORTED',
  PushUnavailable: 'PUSH_UNAVAILABLE',
  IdempotencyConflict: 'PUSH_IDEMPOTENCY_CONFLICT',
  Unauthenticated: 'UNAUTHENTICATED',
  Forbidden: 'FORBIDDEN',
  NotFound: 'NOT_FOUND',
  ValidationError: 'VALIDATION_ERROR',
} as const;

export type PushErrorCode = (typeof PushErrorCode)[keyof typeof PushErrorCode];
