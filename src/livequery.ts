import { request, appPath, MoziaError } from './client.js';
import type { MoziaConfig } from './client.js';
import { asObject } from './record-shape.js';
import type { AppId, MoziaRecord } from './types.js';

/** Realtime event types. */
export type LiveQueryEventType =
  | 'record.created'
  | 'record.updated'
  | 'record.deleted'
  | 'record.removed';

/** Payload for a realtime record event. */
export interface LiveQueryEventPayload {
  type: LiveQueryEventType;
  collection_id: number;
  record: {
    id: number;
    /** As sent: a list when the map's keys are `0..n-1` or every field is hidden. Callbacks get an object. */
    data?: Record<string, unknown> | unknown[];
    created_at?: string;
    updated_at?: string;
  };
  timestamp: string;
}

/** Callbacks for LiveQuery subscription. */
export interface LiveQueryCallbacks {
  onEnter?: (record: MoziaRecord) => void;
  onUpdate?: (record: MoziaRecord) => void;
  onLeave?: (record: MoziaRecord) => void;
  onError?: (error: MoziaError) => void;
  /**
   * Called when the channel is joined and events can arrive — and again each time it is
   * re-joined after the WebSocket recovers from an outage. Until the first call, the
   * subscription is registered with the server but not yet receiving events.
   */
  onReady?: () => void;
}

/**
 * Extended config for LiveQuery (WebSocket).
 *
 * The four `reverb*` options are optional for the HTTP-only client but REQUIRED by
 * `livequery.subscribe`: there is no default Reverb key, host, port or scheme that matches
 * a Core deployment, so a guess would only produce a socket that silently never connects.
 * Take them from the server's operator (the Reverb app key is public).
 */
export interface LiveQueryConfig extends MoziaConfig {
  /** Reverb/Pusher app key (Core's `REVERB_APP_KEY`; public). */
  reverbKey?: string;
  /** WebSocket host clients connect to (e.g. `reverb.your-server.com`). */
  reverbHost?: string;
  /** WebSocket port clients connect to (e.g. 443 behind a TLS proxy, or Reverb's own port). */
  reverbPort?: number;
  /** `true` for wss://, `false` for ws://. */
  reverbSecure?: boolean;
}

const REVERB_OPTIONS = ['reverbKey', 'reverbHost', 'reverbPort', 'reverbSecure'] as const;

function getReverbConfig(config: LiveQueryConfig): {
  key: string;
  host: string;
  port: number;
  secure: boolean;
} {
  const missing = REVERB_OPTIONS.filter((name) => {
    const value = config[name];
    if (name === 'reverbSecure') return typeof value !== 'boolean';
    if (name === 'reverbPort') return typeof value !== 'number' || !Number.isFinite(value);
    return typeof value !== 'string' || value === '';
  });
  if (missing.length > 0) {
    throw new MoziaError(
      `Realtime needs explicit Reverb connection options; missing: ${missing.join(', ')}.`,
      0,
      'REALTIME_NOT_CONFIGURED',
    );
  }
  return {
    key: config.reverbKey as string,
    host: config.reverbHost as string,
    port: config.reverbPort as number,
    secure: config.reverbSecure as boolean,
  };
}

type PusherConstructor = typeof import('pusher-js').default;

/**
 * The pusher-js constructor, whatever shape `import('pusher-js')` resolves to: the default
 * export itself (Node's ESM import of the CommonJS build, browser bundlers), a default export
 * of `{ Pusher }` (the React Native build since pusher-js 8.5.0, through Metro's interop), a
 * named `Pusher` export, or a default of `{ default: Pusher }` (CommonJS `__esModule`
 * interop). Undefined if none of them is a function.
 */
function pusherConstructor(mod: unknown): PusherConstructor | undefined {
  const m = mod as { default?: unknown; Pusher?: unknown } | null | undefined;
  const d = m?.default as { Pusher?: unknown; default?: unknown } | null | undefined;
  const found = [d, d?.Pusher, m?.Pusher, d?.default].find((c) => typeof c === 'function');
  return found as PusherConstructor | undefined;
}

async function loadPusher(): Promise<PusherConstructor> {
  let mod: unknown;
  try {
    mod = await import('pusher-js');
  } catch (cause) {
    throw new MoziaError('Realtime needs pusher-js, which could not be loaded.', 0, 'REALTIME_CLIENT_UNAVAILABLE', undefined, undefined, cause);
  }
  const Pusher = pusherConstructor(mod);
  if (!Pusher) {
    throw new MoziaError(
      'Realtime needs pusher-js, but the loaded module exports no Pusher constructor.',
      0,
      'REALTIME_CLIENT_UNAVAILABLE',
    );
  }
  return Pusher;
}

/**
 * Subscribe to realtime record changes for a collection with optional query.
 * Uses REST subscribe API + WebSocket (Pusher/Reverb protocol).
 *
 * Realtime is **Beta** in Mozia Core 1.0: delivery is best effort and at most once, and
 * there is no replay. The returned promise resolves once the server has registered the
 * subscription; channel authorization and the WebSocket connection complete afterwards.
 * `callbacks.onReady` reports when events can arrive (and again after each recovery), and
 * every later failure is reported through `callbacks.onError`:
 *
 * - `UNAUTHENTICATED` / `FORBIDDEN`: the channel or heartbeat was refused. Permanent.
 * - `REALTIME_TRANSPORT_UNAVAILABLE`: the WebSocket server cannot be reached. The
 *   connection keeps retrying; events published meanwhile are lost.
 * - `REALTIME_SUBSCRIPTION_EXPIRED`: the server no longer holds the subscription.
 *   Permanent — subscribe again to resume.
 *
 * The returned promise rejects with `REALTIME_NOT_CONFIGURED` (status 0, before any
 * request) when a `reverb*` option is missing, and with the server's error — for example
 * 503 `REALTIME_UNAVAILABLE` when the deployment has no realtime transport, or 404 when the
 * collection is not open to this caller — when the REST registration is refused.
 *
 * @example
 * ```ts
 * const unsubscribe = await mozia.livequery.subscribe(
 *   appId,
 *   'posts',
 *   { where: { status: 'published' }, order: '-created_at' },
 *   {
 *     onEnter: (r) => console.log('created', r),
 *     onUpdate: (r) => console.log('updated', r),
 *     onLeave: (r) => console.log('deleted', r),
 *   }
 * );
 * // later: unsubscribe();
 * ```
 */
export async function subscribe(
  config: LiveQueryConfig,
  appId: AppId,
  collection: string,
  query: { where?: Record<string, unknown>; order?: string } = {},
  callbacks: LiveQueryCallbacks = {},
): Promise<() => Promise<void>> {
  // Validated first: a missing option must not leave a server-side subscription behind.
  const reverb = getReverbConfig(config);
  // Loaded before the REST subscription, so a missing client leaves nothing on the server.
  const Pusher = await loadPusher();
  const connectionId = createConnectionId();
  const res = await request<{
    data: { subscription_id: string; channel: string; collection: string };
  }>(config, appPath(appId, '/realtime/subscribe'), {
    method: 'POST',
    headers: { 'X-Connection-Id': connectionId },
    body: JSON.stringify({
      collection,
      where: query.where,
      order: query.order,
    }),
  });

  const { subscription_id: subscriptionId, channel } = res.data;

  const pusher = new Pusher(reverb.key, {
    cluster: 'mt1',
    wsHost: reverb.host,
    wsPort: reverb.port,
    wssPort: reverb.port,
    forceTLS: reverb.secure,
    enabledTransports: ['ws', 'wss'],
    disableStats: true,
    authEndpoint: `${config.serverURL.replace(/\/$/, '')}${appPath(appId, '/broadcasting/auth')}`,
    auth: {
      headers: {
        'X-Mozia-App-Key': config.appKey,
        'X-Connection-Id': connectionId,
        ...(config.sessionToken
          ? { 'X-Mozia-Session-Token': config.sessionToken }
          : {}),
      },
    },
  });

  const channelInstance = pusher.subscribe(channel);

  const toRecord = (p: LiveQueryEventPayload['record'], cid: number): MoziaRecord => ({
    id: p.id,
    collection_id: cid,
    data: asObject(p.data),
    created_at: p.created_at ?? '',
    updated_at: p.updated_at ?? '',
  });

  // pusher-js re-subscribes every channel on each `connected`, so this fires on the first
  // join and again after every recovery.
  channelInstance.bind('pusher:subscription_succeeded', () => {
    callbacks.onReady?.();
  });

  channelInstance.bind('record.created', (data: LiveQueryEventPayload) => {
    callbacks.onEnter?.(toRecord(data.record, data.collection_id));
  });

  channelInstance.bind('record.updated', (data: LiveQueryEventPayload) => {
    callbacks.onUpdate?.(toRecord(data.record, data.collection_id));
  });

  channelInstance.bind('record.deleted', (data: LiveQueryEventPayload) => {
    callbacks.onLeave?.(toRecord(data.record, data.collection_id));
  });

  channelInstance.bind('record.removed', (data: LiveQueryEventPayload) => {
    callbacks.onLeave?.(toRecord(data.record, data.collection_id));
  });

  let permanentlyUnauthorized = false;

  // Without this a WebSocket server that is down or misconfigured is silent: the REST
  // subscription succeeds, no event ever arrives, and the caller cannot tell that from
  // a collection nobody writes to. Reported once per outage; pusher-js keeps retrying.
  pusher.connection.bind(
    'state_change',
    (states: { previous: string; current: string }) => {
      if (
        (states.current === 'unavailable' || states.current === 'failed') &&
        states.previous !== 'unavailable' &&
        states.previous !== 'failed'
      ) {
        callbacks.onError?.(
          new MoziaError(
            'Realtime transport is unreachable; events are not being delivered.',
            0,
            'REALTIME_TRANSPORT_UNAVAILABLE',
          ),
        );
      }
    },
  );

  channelInstance.bind('pusher:subscription_error', (error: { status?: number }) => {
    const status = error.status ?? 403;
    const authError = new MoziaError(
      'Realtime subscription authorization failed.',
      status,
      status === 401 ? 'UNAUTHENTICATED' : 'FORBIDDEN',
    );
    callbacks.onError?.(authError);

    if (status === 401 || status === 403) {
      permanentlyUnauthorized = true;
      pusher.disconnect();
    }
  });

  const heartbeat = setInterval(() => {
    if (permanentlyUnauthorized) return;

    void request<{ data: { active: boolean } }>(
      config,
      appPath(appId, '/realtime/heartbeat'),
      {
        method: 'POST',
        headers: { 'X-Connection-Id': connectionId },
      },
    ).then((res) => {
      // The server answers 200 with `active: false` once it has dropped the connection
      // (for example after missed heartbeats). Its subscriptions are gone, so no event
      // will arrive again on this channel.
      if (res?.data?.active === false) {
        permanentlyUnauthorized = true;
        clearInterval(heartbeat);
        pusher.disconnect();
        callbacks.onError?.(
          new MoziaError(
            'Realtime subscription expired on the server; subscribe again to resume.',
            0,
            'REALTIME_SUBSCRIPTION_EXPIRED',
          ),
        );
      }
    }).catch((error: unknown) => {
      if (error instanceof MoziaError) {
        callbacks.onError?.(error);
        if (error.status === 401 || error.status === 403) {
          permanentlyUnauthorized = true;
          pusher.disconnect();
        }
      }
    });
  }, 60_000);

  return async () => {
    clearInterval(heartbeat);
    channelInstance.unbind_all();
    pusher.unsubscribe(channel);
    pusher.disconnect();
    await request<void>(config, appPath(appId, '/realtime/unsubscribe'), {
      method: 'POST',
      headers: { 'X-Connection-Id': connectionId },
      body: JSON.stringify({
        collection,
        subscription_id: subscriptionId,
      }),
    });
  };
}

function createConnectionId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return `js-${globalThis.crypto.randomUUID()}`;
  }

  const random = Math.random().toString(36).slice(2);
  return `js-${Date.now()}-${random}`;
}
