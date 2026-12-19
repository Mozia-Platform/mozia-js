/**
 * Canonical Functions-runtime management types, aligned with the FROZEN Mozia Core 1.6.0 OSS
 * Functions Runtime contract (`docs/design/functions-runtime-1.6.0-contract.md`: §3 data model,
 * §4 control-plane API, §5 authorization). Extracted from the contract, not inferred.
 *
 * Function MANAGEMENT + invocation is a privileged, server-key-only surface (see `server.ts`),
 * mirroring the 1.4.0 webhooks and 1.5.0 lifecycle-hooks precedents: it is never part of the public
 * `@mozia/js` client or the React Native bundle. (The client keeps only the deprecated
 * `client.functions.invoke` stub, which never sends a request.) These are plain data types with no
 * runtime dependency.
 *
 * Secret handling: a function's secrets are WRITE-ONLY. Core encrypts them and never returns a
 * secret value on any read — `setSecret` answers with only `{ name, secret_version }`. Source bytes
 * are likewise never returned on reads; a revision carries its `digest`, not its `source`.
 *
 * Maturity: BETA. Local-only; these types describe the control plane, which runs function code
 * OUT-OF-PROCESS in a sandbox and fails closed when no hardened isolation provider is available.
 */

/**
 * The function runtime. Core 1.6.0 ships exactly one — `javascript` (JavaScript/TypeScript on Deno)
 * — and defaults to it. Typed as a widenable string so a future runtime does not break decoding.
 */
export type FunctionRuntime = 'javascript' | (string & {});

/**
 * Who may invoke a function (§5 per-function invocation authz). Stored as a set on each function:
 * - `server`    — a server key holding the `functions.invoke` scope.
 * - `dashboard` — a dashboard session holding the `functions.invoke` permission.
 * - `app_user`  — an AUTHENTICATED app-user session, and only when the function opts in. Never an
 *                 unauthenticated/public caller.
 */
export type FunctionInvokeAuth = 'server' | 'dashboard' | 'app_user';

/**
 * The invoke-auth values as a runtime array, for building selectors/UI. Immutable; it mirrors
 * {@link FunctionInvokeAuth} exactly and the SDK does not invent additional values.
 */
export const FUNCTION_INVOKE_AUTH: readonly FunctionInvokeAuth[] = ['server', 'dashboard', 'app_user'] as const;

/** How an invocation runs (§6). `sync` waits for a bounded result; `async` enqueues and returns 202. */
export type FunctionInvokeMode = 'sync' | 'async';

/**
 * What triggered an invocation (§3 `function_invocations.trigger`). `api`/`dashboard`/`cli` are
 * direct callers; `lifecycle_hook` is an after-hook enqueue; `schedule` is the reconciler.
 */
export type FunctionInvocationTrigger = 'api' | 'dashboard' | 'lifecycle_hook' | 'cli' | 'schedule';

/**
 * The lifecycle of one invocation (§3 `function_invocations.status`). `queued`/`processing` are
 * in-flight; `succeeded`/`failed`/`timeout`/`oom`/`cancelled`/`rejected` are terminal. `rejected`
 * covers a fail-closed isolation refusal (§2.3) or a recursion-depth block (§5).
 */
export type FunctionInvocationStatus =
  | 'queued'
  | 'processing'
  | 'succeeded'
  | 'failed'
  | 'timeout'
  | 'oom'
  | 'cancelled'
  | 'rejected';

/**
 * A function as Core returns it on a read (§3 `functions`; §4 index/show). Source bytes and secret
 * values are deliberately ABSENT — a read carries metadata plus the active revision's digest only.
 */
export interface MoziaFunction {
  id: number;
  /** The app this function belongs to. */
  app_id: number;
  /** Unique per app (`(app_id, name)`); fixed at creation and never updated. */
  name: string;
  /** The execution runtime (default `javascript`); fixed at creation. */
  runtime: FunctionRuntime;
  description: string | null;
  /** The currently-active immutable revision, or null when none is active. */
  active_revision_id: number | null;
  /** The sha256 digest of the active revision's artifact, or null when none is active (§4 show). */
  active_revision_digest?: string | null;
  /** Non-secret config map injected as env (secrets live in `function_secrets`, never returned). */
  env: Record<string, string> | null;
  /** Wall-clock budget per invocation, in ms (default 5000; capped by Core config). */
  timeout_ms: number;
  /** Memory ceiling per invocation, in MB (default 128; capped by Core config). */
  memory_mb: number;
  /** Max concurrent invocations (default 5). */
  max_concurrency: number;
  /** Who may invoke this function (§5). A set; a server-key caller always needs the `functions.invoke` scope. */
  invoke_auth: FunctionInvokeAuth[];
  /** Per-function app-user invoke policy (Core 1.6.0 M3). null = any app user of the app may invoke
   *  (when `app_user` is in `invoke_auth`); otherwise only the listed app-user ids. */
  app_user_access: { app_user_ids: number[] } | null;
  /** The Core-broker execution identity (Core 1.6.0): `caller` (default) acts as the invoker;
   *  `service` acts as an explicit, manage-authorized identity narrowed to `service_grants`. */
  execution_identity: 'caller' | 'service';
  /** Granted capabilities for a `service` identity (subset of `records.read` / `records.write`). */
  service_grants: string[];
  /** Whether the sandbox may reach the Core API host (default false → net default-deny). */
  allow_net: boolean;
  /** The declared env-var names the sandbox is allowed to read (`--allow-env` names only). */
  allow_env: string[];
  /** Whether a revision is active AND the fail-closed isolation gate permits execution (§2.3). */
  active: boolean;
  /** ISO-8601, or null when Core has none. */
  created_at: string | null;
  /** ISO-8601, or null when Core has none. */
  updated_at: string | null;
}

/**
 * An immutable function revision (§3 `function_revisions`; insert-only). Returned by `deployRevision`
 * and `revisions`. The artifact `source` is deliberately ABSENT on reads — a revision carries its
 * `digest` (sha256 of the artifact) and `size_bytes`, never the bytes.
 */
export interface FunctionRevision {
  id: number;
  /** The function this revision belongs to. */
  function_id: number;
  /** The app this revision belongs to. */
  app_id: number;
  /** Per-function incrementing revision number. */
  revision: number;
  /** sha256 hex digest of the artifact. Unique per `(function_id, digest)`. */
  digest: string;
  /** The module Core runs inside the artifact (default `main.js`). */
  entrypoint: string;
  /** Size of the stored artifact in bytes. */
  size_bytes: number;
  /** ISO-8601, or null when Core has none. Revisions are insert-only, so there is no `updated_at`. */
  created_at: string | null;
}

/**
 * An invocation record (§3 `function_invocations`) — the outbox/audit row returned by `invoke`,
 * `invocations` and `invocation`. A sync invoke returns a terminal row carrying `result` + `logs`;
 * an async invoke returns a `queued` row (HTTP 202). Output/logs are bounded and secret-redacted by
 * Core before persist.
 */
export interface FunctionInvocation {
  id: number;
  /** The function this invocation ran. */
  function_id: number;
  /** The revision that ran, or null once the revision has been removed (history is retained). */
  revision_id: number | null;
  /** The app this invocation belongs to. */
  app_id: number;
  /** UUID carried into the sandbox; use it to deduplicate (delivery is at-least-once, not exactly-once). */
  correlation_id: string;
  mode: FunctionInvokeMode;
  trigger: FunctionInvocationTrigger;
  /** Recursion depth; an invocation at `depth >= functions.max_depth` is `rejected` (§5). */
  depth: number;
  status: FunctionInvocationStatus;
  /** Worker attempts so far (at-least-once; retried only for a transient `isolation_error`). */
  attempts: number;
  /** ISO-8601, or null while still queued. */
  started_at: string | null;
  /** ISO-8601, or null until terminal. */
  finished_at: string | null;
  /** Execution wall-clock in ms, or null until terminal. */
  duration_ms: number | null;
  /** Sandbox process exit code, or null when not applicable. */
  exit_code: number | null;
  /** Bounded JSON result (sync success), or null. */
  result: unknown;
  /** Terminal error code (e.g. `FUNCTIONS_ISOLATION_UNAVAILABLE`), or null on success. */
  error_code: string | null;
  /** Redacted error detail; never secrets/tokens. Null when there was no error. */
  error_message: string | null;
  /** Bounded, secret-redacted captured logs, or null. */
  logs: string | null;
  /** Whether output or logs were truncated to their byte caps. */
  truncated: boolean;
  /** ISO-8601, or null when Core has none. */
  created_at: string | null;
  /** ISO-8601, or null when Core has none. */
  updated_at: string | null;
}

/**
 * The response to `setSecret` (`PUT .../secrets/{name}`). Secrets are WRITE-ONLY: the value is never
 * echoed back. Only the secret's `name` and its incremented `secret_version` are returned.
 */
export interface FunctionSecretReveal {
  /** The secret's name (the one just written). Not sensitive. */
  name: string;
  /** Increments by 1 on every write of this secret (default 1). Not a secret. */
  secret_version: number;
}

/**
 * Body for creating a function (`POST /apps/{app}/functions`).
 *
 * `name` is required and unique per app; `name` and `runtime` are fixed at creation and are NOT
 * updatable. All other fields are optional and default per §3. Creation does not activate the
 * function — deploy a revision and `activate` (gated by the fail-closed isolation gate, §2.3).
 */
export interface FunctionCreateParams {
  /** Unique per app. Required. */
  name: string;
  /** Execution runtime (default `javascript`). Fixed at creation. */
  runtime?: FunctionRuntime;
  /** Optional human description. */
  description?: string | null;
  /** Per-invocation wall-clock budget in ms (default 5000; Core caps it). */
  timeoutMs?: number;
  /** Per-invocation memory ceiling in MB (default 128; Core caps it). */
  memoryMb?: number;
  /** Max concurrent invocations (default 5). */
  maxConcurrency?: number;
  /** Who may invoke (§5). A non-empty set drawn from `server` / `dashboard` / `app_user`. */
  invokeAuth?: FunctionInvokeAuth[];
  /** Per-function app-user invoke policy (M3). Omit/null = any app user of the app (when `app_user`
   *  is in `invokeAuth`); otherwise restrict to these app-user ids. */
  appUserAccess?: { appUserIds: number[] } | null;
  /** Core-broker execution identity: `caller` (default) or `service` (needs `serviceGrants`). */
  executionIdentity?: 'caller' | 'service';
  /** For a `service` identity: granted caps, a subset of `records.read` / `records.write`. */
  serviceGrants?: Array<'records.read' | 'records.write'>;
  /** Whether the sandbox may reach the Core API host (default false). */
  allowNet?: boolean;
  /** Declared env-var names the sandbox may read. */
  allowEnv?: string[];
  /** Non-secret config map injected as env. Secrets go through `setSecret`, never here. */
  env?: Record<string, string>;
}

/**
 * Body for updating a function (`PATCH /apps/{app}/functions/{function}`). All fields are partial.
 * Per §4 the mutable config is exactly timeout/memory/concurrency/invoke_auth/allow_net/allow_env/
 * env (plus description): there is deliberately NO `name` or `runtime` field — both are fixed at
 * creation. Secrets are changed only through `setSecret`/`deleteSecret`.
 */
export interface FunctionUpdateParams {
  description?: string | null;
  timeoutMs?: number;
  memoryMb?: number;
  maxConcurrency?: number;
  invokeAuth?: FunctionInvokeAuth[];
  /** Per-function app-user invoke policy (M3); null clears the allow-list. */
  appUserAccess?: { appUserIds: number[] } | null;
  executionIdentity?: 'caller' | 'service';
  serviceGrants?: Array<'records.read' | 'records.write'>;
  allowNet?: boolean;
  allowEnv?: string[];
  env?: Record<string, string>;
}

/**
 * Body for deploying a new immutable revision (`POST /apps/{app}/functions/{function}/revisions`).
 * `source` is the artifact bundle (a single entry module plus any vendored deps); Core captures it
 * into an immutable revision, computes its sha256 `digest`, and returns the {@link FunctionRevision}.
 * Deploying does NOT activate — call `activate` with the returned revision.
 */
export interface FunctionDeployRevisionParams {
  /** The artifact source/bundle bytes. Required. */
  source: string;
  /** The module Core runs inside the artifact (default `main.js`). */
  entrypoint?: string;
}

/** Options for `invoke` (`POST /apps/{app}/functions/{function}/invoke`). */
export interface FunctionInvokeOptions {
  /** `sync` (wait for a bounded result) or `async` (enqueue, HTTP 202). Core's default applies when omitted. */
  mode?: FunctionInvokeMode;
}

/**
 * Error codes the function operations can surface through `MoziaError.code`, from the Core 1.6.0
 * contract. The SDK does not invent codes.
 *
 * Management-surface codes:
 * - `FORBIDDEN`                       — 403; the key lacks `functions.read`/`functions.manage`/
 *                                       `functions.invoke`, or a per-function `invoke_auth` gate fails (§5).
 * - `NOT_FOUND`                       — 404; unknown name/id, or a function from another app (isolation).
 * - `VALIDATION_ERROR`                — 422; failed server validation (bad config, unknown runtime).
 * - `CONFLICT`                        — 409; a duplicate `(app, name)` on create.
 * - `UNAUTHENTICATED`                 — 401; missing/invalid credentials.
 * - `FUNCTIONS_UNAVAILABLE`           — 503; the feature is disabled on this server (`functions.available=false`).
 *
 * Execution-time codes (surfaced on an invocation row's `error_code`, not necessarily as an HTTP
 * error — included for reference):
 * - `FUNCTIONS_ISOLATION_UNAVAILABLE` — the fail-closed gate refused: no healthy, hostile-code-safe
 *                                       isolation provider (§2.3). Management activation is blocked and
 *                                       any invocation short-circuits to status `rejected`.
 * - `FUNCTIONS_MAX_DEPTH_EXCEEDED`    — the recursion-depth guard rejected the invocation (§5).
 */
export const FunctionErrorCode = {
  Forbidden: 'FORBIDDEN',
  NotFound: 'NOT_FOUND',
  ValidationError: 'VALIDATION_ERROR',
  Conflict: 'CONFLICT',
  Unauthenticated: 'UNAUTHENTICATED',
  FunctionsUnavailable: 'FUNCTIONS_UNAVAILABLE',
  IsolationUnavailable: 'FUNCTIONS_ISOLATION_UNAVAILABLE',
  MaxDepthExceeded: 'FUNCTIONS_MAX_DEPTH_EXCEEDED',
} as const;

export type FunctionErrorCode = (typeof FunctionErrorCode)[keyof typeof FunctionErrorCode];

/**
 * The runtime `context` passed to a function handler as `handler(input, context)` inside the sandbox
 * (Core 1.6.0). `mozia` is present only when the function was granted Core access (`allowNet: true`);
 * it reaches the owning app's records THROUGH THE HOST BROKER over stdio — never the network.
 */
export interface MoziaFunctionContext {
  /** Non-secret env map (the function's `env`). */
  env: Record<string, string>;
  /** Decrypted secret values, available only inside the sandbox; redacted from captured logs. */
  secrets: Record<string, string>;
  /** Correlates this invocation across logs/records. */
  correlationId: string | null;
  /** Recursion depth (0 for a top-level call); bounded by `functions.max_depth`. */
  depth: number;
  /** Scoped Core record access, or null when the function has no Core access. */
  mozia: {
    records: {
      list(collection: string, opts?: { limit?: number; skip?: number }): Promise<{ items: MoziaFunctionRecord[]; total: number }>;
      get(collection: string, id: number): Promise<MoziaFunctionRecord>;
      create(collection: string, data: Record<string, unknown>): Promise<MoziaFunctionRecord>;
      update(collection: string, id: number, data: Record<string, unknown>): Promise<MoziaFunctionRecord>;
      delete(collection: string, id: number): Promise<{ id: number; deleted: true }>;
    };
  } | null;
}

/** A record as returned to a function through the broker (field ACLs applied). */
export interface MoziaFunctionRecord {
  id: number;
  data: Record<string, unknown>;
  created_at: string | null;
  updated_at: string | null;
}

