/**
 * Canonical webhook management types, aligned with the FROZEN Mozia Core 1.4.0 webhooks contract
 * (routes, WebhookSubscription `safeMetadata()`, WebhookDelivery `safeFields()`, the signing
 * protocol and the event envelope). Extracted from the contract, not inferred from Push.
 *
 * Webhook MANAGEMENT is a privileged, server-key-only surface (see `server.ts`): it is never part
 * of the public `@mozia/js` client or the React Native bundle. These are plain data types with no
 * runtime dependency.
 *
 * Secret handling: the signing secret is NEVER a field of {@link WebhookSubscription} — Core marks
 * it `$hidden` and never returns it on read/update/enable/disable/list. It is revealed exactly once,
 * only in the dedicated {@link WebhookCreated} / {@link WebhookSecretReveal} responses of create and
 * rotate-secret. Do not log or persist a revealed secret.
 */

/**
 * The event types Core 1.4.0 emits — the ONLY supported types (record-mutation funnel). No
 * auth/file/collection events exist in 1.4.0. A subscription must name at least one.
 */
export type WebhookEventType = 'record.created' | 'record.updated' | 'record.deleted';

/**
 * The supported event types as a runtime array, for building selectors/UI. Immutable; it mirrors
 * {@link WebhookEventType} exactly and the SDK does not invent additional types.
 */
export const WEBHOOK_EVENT_TYPES: readonly WebhookEventType[] = [
  'record.created',
  'record.updated',
  'record.deleted',
] as const;

/**
 * A webhook subscription as Core returns it (`WebhookSubscription::safeMetadata()`), used by
 * show/update/enable/disable and each item of the list.
 *
 * The signing secret is deliberately ABSENT here (Core `$hidden`): it is never present on a read.
 * `secret_version` is a non-sensitive counter that increments on each rotate-secret.
 */
export interface WebhookSubscription {
  id: number;
  name: string | null;
  url: string;
  events: WebhookEventType[];
  /** The collection this subscription is scoped to, or null for app-wide. */
  collection_id: number | null;
  enabled: boolean;
  /** Increments by 1 on every rotate-secret. Not a secret. */
  secret_version: number;
  /** ISO-8601, or null when Core has none. */
  created_at: string | null;
  /** ISO-8601, or null when Core has none. */
  updated_at: string | null;
}

/**
 * The one-time secret revealed when a subscription is created.
 *
 * `signing_secret` (64 lowercase hex chars) is returned EXACTLY ONCE, at creation. It cannot be
 * read back afterwards — store it now (e.g. in your receiver's secret store) or rotate to get a new
 * one. Never log it.
 */
export interface WebhookCreated {
  subscription: WebhookSubscription;
  /** 64 lowercase hex chars. Revealed once; never present on any later read. SENSITIVE. */
  signing_secret: string;
}

/**
 * The one-time secret revealed by rotate-secret.
 *
 * Like create, `signing_secret` is shown EXACTLY ONCE. `secret_version` is the new (incremented)
 * version. Rotating invalidates the previous secret for new deliveries.
 */
export interface WebhookSecretReveal {
  /** 64 lowercase hex chars. Revealed once. SENSITIVE — do not log or persist in cleartext. */
  signing_secret: string;
  secret_version: number;
}

/** Terminal/in-flight states of a single delivery attempt record (`WebhookDelivery::safeFields()`). */
export type WebhookDeliveryStatus =
  | 'queued'
  | 'processing'
  | 'delivered'
  | 'retry_pending'
  | 'failed'
  | 'cancelled';

/**
 * A delivery record as Core returns it (`WebhookDelivery::safeFields()`), used by the deliveries
 * list/show, retry and test.
 *
 * `event_id` is the envelope's stable ULID (the receiver idempotency key). The raw request body,
 * headers and signature are not part of this record.
 */
export interface WebhookDelivery {
  id: number;
  /** The event envelope's ULID — the receiver-side idempotency key. */
  event_id: string;
  subscription_id: number;
  status: WebhookDeliveryStatus;
  attempts: number;
  last_status_code: number | null;
  last_error_code: string | null;
  response_summary: string | null;
  next_attempt_at: string | null;
  last_attempt_at: string | null;
  delivered_at: string | null;
  created_at: string | null;
}

/**
 * Body for creating a subscription (`POST /apps/{app}/webhooks`).
 *
 * Core enforces: `url` required, ≤2048, valid URL, must start with `https://`, and must pass the
 * SSRF destination policy (else 422). `events` required, ≥1, each a supported {@link WebhookEventType}.
 * `name` and `collectionId` are optional.
 */
export interface WebhookCreateParams {
  /** Destination URL. Must be HTTPS and an allowed (non-private) destination. */
  url: string;
  /** At least one supported event type. */
  events: WebhookEventType[];
  /** Optional label, ≤255 chars. */
  name?: string | null;
  /** Optional: scope the subscription to one collection of this app. Must belong to `{app}`. */
  collectionId?: number | null;
}

/**
 * Body for updating a subscription (`PATCH /apps/{app}/webhooks/{webhook}`). All fields are partial
 * (`sometimes`). There is deliberately NO `signingSecret` field — the secret is never set here; use
 * rotate-secret. Changing `url` keeps the same secret.
 */
export interface WebhookUpdateParams {
  url?: string;
  events?: WebhookEventType[];
  name?: string | null;
  collectionId?: number | null;
  /** Enable/disable inline (dedicated enable/disable routes exist too). */
  enabled?: boolean;
}

/**
 * Error codes the webhook operations can surface through `MoziaError.code`. Verified against the
 * Core 1.4.0 contract; the SDK does not invent codes.
 *
 * - `FORBIDDEN`         — 403; the key lacks `webhooks.read`/`webhooks.manage` (e.g. a public/app key),
 *                         or a dashboard principal lacks viewWebhooks/manageWebhooks.
 * - `NOT_FOUND`         — 404; unknown id, or a subscription/delivery from another app (isolation —
 *                         Core never leaks existence across apps).
 * - `VALIDATION_ERROR`  — 422; failed server validation (e.g. non-HTTPS URL, disallowed destination,
 *                         empty/invalid events, a collection_id not in this app).
 * - `CONFLICT`          — 409; a delivery that is not retryable was asked to retry.
 * - `UNAUTHENTICATED`   — 401; missing/invalid credentials.
 */
export const WebhookErrorCode = {
  Forbidden: 'FORBIDDEN',
  NotFound: 'NOT_FOUND',
  ValidationError: 'VALIDATION_ERROR',
  Conflict: 'CONFLICT',
  Unauthenticated: 'UNAUTHENTICATED',
} as const;

export type WebhookErrorCode = (typeof WebhookErrorCode)[keyof typeof WebhookErrorCode];
