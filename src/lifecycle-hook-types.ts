/**
 * Canonical lifecycle-hook management types, aligned with the FROZEN Mozia Core 1.5.0 Lifecycle
 * Hooks contract (`docs/design/lifecycle-hooks-1.5.0-contract.md`: §1 event taxonomy, §2 persisted
 * columns, §4 signed request/response, §7 REST shapes). Extracted from the contract, not inferred.
 *
 * Lifecycle-hook MANAGEMENT is a privileged, server-key-only surface (see `server.ts`), mirroring the
 * 1.4.0 webhooks precedent: it is never part of the public `@mozia/js` client or the React Native
 * bundle. These are plain data types with no runtime dependency.
 *
 * Secret handling: the signing secret is NEVER a field of {@link LifecycleHook} — Core marks it
 * encrypted/`$hidden` and never returns it on list/show/update/activate/deactivate. It is revealed
 * exactly once, only in the dedicated {@link LifecycleHookCreated} / {@link LifecycleHookSecretReveal}
 * responses of create and rotate-secret. Do not log or persist a revealed secret.
 */

/**
 * The eight deterministic lifecycle events Core 1.5.0 fires (§1). A hook subscribes to exactly one.
 * A write funnels specific-before-generic: create → [beforeCreate, beforeSave] / [afterCreate,
 * afterSave]; update → [beforeUpdate, beforeSave] / [afterUpdate, afterSave]; delete →
 * [beforeDelete] / [afterDelete]. (save = create|update only.)
 */
export type LifecycleHookEvent =
  | 'beforeCreate'
  | 'afterCreate'
  | 'beforeUpdate'
  | 'afterUpdate'
  | 'beforeDelete'
  | 'afterDelete'
  | 'beforeSave'
  | 'afterSave';

/**
 * The supported events as a runtime array, for building selectors/UI. Immutable; it mirrors
 * {@link LifecycleHookEvent} exactly and the SDK does not invent additional events.
 */
export const LIFECYCLE_HOOK_EVENTS: readonly LifecycleHookEvent[] = [
  'beforeCreate',
  'afterCreate',
  'beforeUpdate',
  'afterUpdate',
  'beforeDelete',
  'afterDelete',
  'beforeSave',
  'afterSave',
] as const;

/** The phase a hook runs in (§2 `phase`), derived from the event but stored for indexing. */
export type LifecycleHookPhase = 'before' | 'after';

/**
 * A lifecycle hook as Core returns it (secret excluded), used by list/show/update/activate/
 * deactivate. The signing secret is deliberately ABSENT here (Core encrypts it and never returns
 * it on a read); it is revealed only by create and rotate-secret.
 */
export interface LifecycleHook {
  id: number;
  /** The app this hook belongs to. */
  app_id: number;
  /** The collection this hook is scoped to, or null for all collections in the app (§2). */
  collection_id: number | null;
  event: LifecycleHookEvent;
  /** Derived from `event`; `before` hooks are synchronous/fail-closed, `after` hooks async. */
  phase: LifecycleHookPhase;
  /** The hook target kind (Core 1.6.0 M4). A `function` target invokes a function instead of a URL. */
  target_kind: 'url' | 'function';
  /** The target function id when `target_kind` is `function`; otherwise null. */
  target_function_id: number | null;
  /** The destination URL for a `url` target; null for a `function` target. */
  url: string | null;
  active: boolean;
  /** Deterministic ordering within one event: lower runs first (`priority ASC, id ASC`). */
  priority: number;
  /** Per-hook timeout override in milliseconds, or null to use the Core config default. */
  timeout_ms: number | null;
  /** Before only: whether an `allow` response may rewrite the write payload (`data`). */
  transform_allowed: boolean;
  description: string | null;
  /** Increments by 1 on every rotate-secret (default 1). Not a secret. */
  secret_version: number;
  /** ISO-8601, or null when Core has none. */
  created_at: string | null;
  /** ISO-8601, or null when Core has none. */
  updated_at: string | null;
}

/**
 * The one-time secret revealed when a hook is created.
 *
 * `secret` is returned EXACTLY ONCE, at creation. It cannot be read back afterwards — store it now
 * (e.g. in your receiver's secret store) or rotate to get a new one. Your receiver verifies the
 * `Mozia-Hook-Signature: v1=<hmac_sha256 hex over "{timestamp}.{rawBody}">` header with it. Never
 * log it.
 */
export interface LifecycleHookCreated {
  hook: LifecycleHook;
  /** Revealed once; never present on any later read. SENSITIVE — do not log or persist in cleartext. */
  secret: string;
}

/**
 * The one-time secret revealed by rotate-secret. Like create, `secret` is shown EXACTLY ONCE.
 * Rotating invalidates the previous secret for new signatures.
 */
export interface LifecycleHookSecretReveal {
  /** Revealed once. SENSITIVE — do not log or persist in cleartext. */
  secret: string;
  /** The new (incremented) secret version. Not a secret. */
  secret_version: number;
}

/**
 * The outcome of a single hook execution (§2 `lifecycle_hook_executions.outcome`). `allowed` /
 * `transformed` / `rejected` are before-hook decisions; `delivered` / `failed` / `timeout` are
 * after-hook delivery results; `blocked` is a recursion-depth block; `skipped` is a no-op.
 */
export type LifecycleHookExecutionOutcome =
  | 'allowed'
  | 'transformed'
  | 'rejected'
  | 'delivered'
  | 'failed'
  | 'timeout'
  | 'blocked'
  | 'skipped';

/**
 * A hook execution record as Core returns it (§2 `lifecycle_hook_executions`), used by the
 * executions history list and the test endpoint. History survives hook deletion, so `hook_id`
 * may be null. `error_reason` is redacted by Core and never carries secrets or tokens.
 */
export interface LifecycleHookExecution {
  id: number;
  /** Null once the originating hook has been deleted (history is retained). */
  hook_id: number | null;
  /** The app this execution belongs to. */
  app_id: number;
  event: LifecycleHookEvent;
  phase: LifecycleHookPhase;
  /** Snapshot of the destination URL at execution time. */
  url: string;
  /** The record acted on, or null (e.g. a synthetic test). */
  record_id: string | null;
  outcome: LifecycleHookExecutionOutcome;
  status_code: number | null;
  duration_ms: number | null;
  attempt: number;
  /** Redacted; never secrets/tokens. Null when there was no error. */
  error_reason: string | null;
  /** UUID tying the before/after of one write together. */
  correlation_id: string;
  /** ISO-8601, or null when Core has none. */
  created_at: string | null;
}

/**
 * The result of a synthetic test request (`POST /apps/{app}/lifecycle-hooks/{hook}/test`, HTTP 202).
 * Core records one {@link LifecycleHookExecution} (its id is returned as `execution_id`) but writes
 * no record row. For a before hook the outcome is one of allowed/transformed/rejected/failed/timeout;
 * for an after hook delivered/failed/timeout.
 */
export interface LifecycleHookTestResult {
  outcome: LifecycleHookExecutionOutcome;
  status_code: number | null;
  duration_ms: number | null;
  /** UUID of the recorded execution's correlation. */
  correlation_id: string;
  /** Redacted; never secrets/tokens. Null when there was no error. */
  error_reason: string | null;
  /** The id of the recorded {@link LifecycleHookExecution} row. */
  execution_id: number;
}

/**
 * Body for creating a hook (`POST /apps/{app}/lifecycle-hooks`).
 *
 * Core enforces: `url` required, HTTPS only, SSRF-validated (shared with webhooks); `event` required
 * and one of {@link LifecycleHookEvent}; the tuple (`app`,`collection_id`,`event`,`url`) is unique.
 * `event` and `collectionId` are fixed at creation — they are NOT updatable (§7); recreate to change
 * scope. All other fields are optional and default per §2.
 */
export interface LifecycleHookCreateParams {
  /** Target kind (Core 1.6.0 M4). `url` (default) delivers to `url`; `function` invokes a function. */
  targetKind?: 'url' | 'function';
  /** Required when `targetKind` is `function`: the function to invoke (after-events only). */
  targetFunctionId?: number;
  /** Destination URL. Required for a `url` target; must be HTTPS and an allowed destination. */
  url?: string;
  /** The single event this hook fires on. A `function` target supports only after-events. */
  event: LifecycleHookEvent;
  /** Optional: scope the hook to one collection of this app. null = all collections (app-wide). */
  collectionId?: number | null;
  /** Optional deterministic ordering within an event (default 0; lower runs first). */
  priority?: number;
  /** Optional per-hook timeout in ms, or null for the config default. */
  timeoutMs?: number | null;
  /** Before only: allow an `allow` response to rewrite the write payload (default false). */
  transformAllowed?: boolean;
  /** Optional human description. */
  description?: string | null;
}

/**
 * Body for updating a hook (`PATCH /apps/{app}/lifecycle-hooks/{hook}`). All fields are partial.
 * Per §7 the mutable fields are exactly url/active/priority/timeout_ms/transform_allowed/description:
 * there is deliberately NO `event`, `collectionId` or `secret` field here — the event and collection
 * scope are fixed at creation, and the secret is only ever changed via rotate-secret.
 */
export interface LifecycleHookUpdateParams {
  url?: string;
  /** Activate/deactivate inline (dedicated activate/deactivate routes exist too). */
  active?: boolean;
  priority?: number;
  timeoutMs?: number | null;
  transformAllowed?: boolean;
  description?: string | null;
}

/**
 * Error codes the lifecycle-hook operations can surface through `MoziaError.code`, from the Core
 * 1.5.0 contract (§7). The SDK does not invent codes.
 *
 * Management-surface codes:
 * - `FORBIDDEN`                   — 403; the key lacks `lifecycle_hooks.read`/`lifecycle_hooks.manage`
 *                                   (e.g. a public/app key), or a dashboard principal lacks the ability.
 * - `NOT_FOUND`                   — 404; unknown id, or a hook/execution from another app (isolation).
 * - `VALIDATION_ERROR`            — 422; failed server validation (non-HTTPS URL, disallowed
 *                                   destination, unknown event, a collection_id not in this app).
 * - `CONFLICT`                    — 409; a conflicting unique tuple (app, collection, event, url).
 * - `UNAUTHENTICATED`             — 401; missing/invalid credentials.
 * - `LIFECYCLE_HOOKS_UNAVAILABLE` — 503; the feature is disabled on this server and a manage call
 *                                   needs it (mirrors the webhooks-unavailable behaviour).
 *
 * Execution-time codes (surfaced on a record WRITE, not on these management calls — included for
 * reference): `LIFECYCLE_HOOK_REJECTED` (422), `LIFECYCLE_HOOK_UNAVAILABLE` (422),
 * `LIFECYCLE_STALE_RECORD` (409).
 */
export const LifecycleHookErrorCode = {
  Forbidden: 'FORBIDDEN',
  NotFound: 'NOT_FOUND',
  ValidationError: 'VALIDATION_ERROR',
  Conflict: 'CONFLICT',
  Unauthenticated: 'UNAUTHENTICATED',
  HooksUnavailable: 'LIFECYCLE_HOOKS_UNAVAILABLE',
  HookRejected: 'LIFECYCLE_HOOK_REJECTED',
  HookUnavailable: 'LIFECYCLE_HOOK_UNAVAILABLE',
  StaleRecord: 'LIFECYCLE_STALE_RECORD',
} as const;

export type LifecycleHookErrorCode = (typeof LifecycleHookErrorCode)[keyof typeof LifecycleHookErrorCode];
