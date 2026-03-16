import { request, appPath } from './client.js';
import type { MoziaConfig } from './client.js';
import type { AppId, MoziaRecord } from './types.js';

/** Realtime event types. */
export type LiveQueryEventType = 'record.created' | 'record.updated' | 'record.deleted';

/** Payload for a realtime record event. */
export interface LiveQueryEventPayload {
  type: LiveQueryEventType;
  collection_id: number;
  record: {
    id: number;
    data: Record<string, unknown>;
    acl?: Record<string, unknown>;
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
}

/** Extended config for LiveQuery (WebSocket). */
export interface LiveQueryConfig extends MoziaConfig {
  /** Reverb/Pusher app key (defaults to 'mozia' for local dev). */
  reverbKey?: string;
  /** WebSocket host (e.g. reverb.your-server.com or localhost). */
  reverbHost?: string;
  /** WebSocket port (default 6001). */
  reverbPort?: number;
  /** Use wss (true) or ws (false). */
  reverbSecure?: boolean;
}

function getReverbConfig(config: LiveQueryConfig): {
  key: string;
  host: string;
  port: number;
  secure: boolean;
} {
  const base = config.serverURL.replace(/\/$/, '');
  const url = new URL(base);
  return {
    key: config.reverbKey ?? 'mozia',
    host: config.reverbHost ?? url.hostname,
    port: config.reverbPort ?? (url.protocol === 'https:' ? 443 : 6001),
    secure: config.reverbSecure ?? url.protocol === 'https:',
  };
}

/**
 * Subscribe to realtime record changes for a collection with optional query.
 * Uses REST subscribe API + WebSocket (Pusher/Reverb protocol).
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
  const res = await request<{
    data: { subscription_id: string; channel: string; collection: string };
  }>(config, appPath(appId, '/realtime/subscribe'), {
    method: 'POST',
    body: JSON.stringify({
      collection,
      where: query.where,
      order: query.order,
    }),
  });

  const { subscription_id, channel } = res.data;

  const Pusher = await import('pusher-js').then((m) => m.default);
  const reverb = getReverbConfig(config);

  const pusher = new Pusher(reverb.key, {
    cluster: 'mt1',
    wsHost: reverb.host,
    wsPort: reverb.port,
    wssPort: reverb.port,
    forceTLS: reverb.secure,
    enabledTransports: ['ws', 'wss'],
    disableStats: true,
    authEndpoint: `${config.serverURL.replace(/\/$/, '')}/api/broadcasting/auth`,
    auth: {
      headers: {
        'X-Mozia-App-Key': config.appKey,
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
    data: p.data ?? {},
    created_at: p.created_at ?? '',
    updated_at: p.updated_at ?? '',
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

  return async () => {
    channelInstance.unbind_all();
    pusher.unsubscribe(channel);
    pusher.disconnect();
    await request<void>(config, appPath(appId, '/realtime/unsubscribe'), {
      method: 'POST',
      body: JSON.stringify({
        collection,
        subscription_id: subscription_id,
      }),
    });
  };
}
