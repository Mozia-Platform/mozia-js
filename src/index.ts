/**
 * @mozia/js — Mozia JavaScript/TypeScript SDK
 *
 * A thin wrapper around the Mozia API for authentication, records, files,
 * push notifications, and cloud functions.
 *
 * @example
 * ```ts
 * import { Mozia, isReadable } from '@mozia/js';
 *
 * const mozia = new Mozia({
 *   serverURL: 'https://your-mozia-server.com',
 *   appKey: 'your-app-key',
 * });
 *
 * // Auth
 * const { data } = await mozia.auth.login(appId, { email: 'user@example.com', password: 'secret' });
 * const client = mozia.withSession(data.session_token);
 *
 * // Records
 * const records = await client.records.query(appId, collectionId, { limit: 10 });
 *
 * // Create record (a caller that may not read it back gets a receipt with no data)
 * const { data: created } = await client.records.create(appId, collectionId, { title: 'Hello' });
 * if (isReadable(created)) console.log(created.data.title);
 * ```
 */

import { createAuth } from "./auth.js";
import { createFiles } from "./files.js";
import { createFunctions } from "./functions.js";
import { createInstallations } from "./installations.js";
import { createPush } from "./push.js";
import { createRecords } from "./records.js";
import * as livequery from "./livequery.js";
import type { LiveQueryConfig } from "./livequery.js";

export { MoziaError, appPath } from "./client.js";
export { isReadable } from "./record-shape.js";
// MoziaServer is privileged, server-only code. It is NOT exported from the client entry point so it
// never enters a browser/React Native bundle; import it from `@mozia/js/server` instead. (An entry
// point is a boundary, not a safety net — it does not stop a developer from putting a server key in
// a mobile app; it just keeps server code out of the client bundle by default.)
export { PushErrorCode } from "./push-types.js";
export type { AuthResponse, AuthUser, MeResponse } from "./auth.js";
export type { MoziaConfig } from "./client.js";
export type {
  SelfInstallationMetadata,
  SelfInstallationParams,
} from "./installations.js";
export type {
  CancelResult,
  DeliveryStatusCounts,
  DeviceType,
  InstallationRegistration,
  InstallationUpdate,
  NotificationDetail,
  NotificationSendResult,
  NotificationSummary,
  NotificationTarget,
  PushDeliveryStatus,
  PushInstallation,
  PushProvider,
  RetryResult,
  SendNotificationParams,
} from "./push-types.js";
export type {
  LiveQueryCallbacks,
  LiveQueryConfig,
  LiveQueryEventPayload,
  LiveQueryEventType,
} from "./livequery.js";
export type {
  AccessPolicy,
  AppId,
  AppUser,
  DeleteResponse,
  DeviceInfo,
  File,
  FileAcl,
  FileUploadOptions,
  Installation,
  LoginParams,
  MoziaRecord as Record,
  MoziaRecordReceipt,
  RecordAuthor,
  PaginatedResponse,
  PushPayload,
  QueryParams,
  SearchParams,
  RecordAcl,
  RecordFieldAccess,
  RecordWriteOptions,
  RecordWriteResult,
  SignupParams,
} from "./types.js";

/**
 * Main Mozia SDK client.
 *
 * Accepts the realtime connection options (`reverbKey`, `reverbHost`, `reverbPort`,
 * `reverbSecure`) alongside the HTTP ones; they are used only by `livequery`.
 */
export class Mozia {
  readonly config: LiveQueryConfig;
  readonly auth: ReturnType<typeof createAuth>;
  readonly records: ReturnType<typeof createRecords>;
  readonly files: ReturnType<typeof createFiles>;
  readonly push: ReturnType<typeof createPush>;
  /** Authenticated app-user device self-management (requires a session via `withSession`). */
  readonly installations: ReturnType<typeof createInstallations>;
  readonly functions: ReturnType<typeof createFunctions>;
  readonly livequery: {
    subscribe: (
      appId: import("./types.js").AppId,
      collection: string,
      query?: { where?: Record<string, unknown>; order?: string },
      callbacks?: import("./livequery.js").LiveQueryCallbacks,
    ) => ReturnType<typeof livequery.subscribe>;
  };

  constructor(config: LiveQueryConfig) {
    this.config = config;
    this.auth = createAuth(config);
    this.records = createRecords(config);
    this.files = createFiles(config);
    this.push = createPush(config);
    this.installations = createInstallations(config);
    this.functions = createFunctions(config);
    this.livequery = {
      subscribe: (appId, collection, query, callbacks) =>
        livequery.subscribe(
          config,
          appId,
          collection,
          query ?? {},
          callbacks ?? {},
        ),
    };
  }

  /** Create a new client with the given session token. */
  withSession(sessionToken: string): Mozia {
    return new Mozia({ ...this.config, sessionToken });
  }
}
