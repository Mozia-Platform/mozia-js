import { request, appPath, idSegment } from './client.js';
import type { MoziaConfig } from './client.js';
import type {
  AppId,
  DeleteResponse,
  MoziaRecord,
  PaginatedResponse,
  QueryParams,
  RecordWriteOptions,
} from './types.js';

export function createRecords(config: MoziaConfig) {
  return {
    query: async (appId: AppId, collectionId: number, params: QueryParams = {}) => {
      const qs = new URLSearchParams();
      if (params.where) qs.set('where', JSON.stringify(params.where));
      if (params.order) qs.set('order', params.order);
      if (params.limit != null) qs.set('limit', String(params.limit));
      if (params.skip != null) qs.set('skip', String(params.skip));
      if (params.cursor) qs.set('cursor', params.cursor);
      const cursorDirection = params.cursorDirection ?? params.cursor_direction;
      if (cursorDirection) qs.set('cursorDirection', cursorDirection);
      const includeTotal = params.includeTotal ?? params.include_total;
      if (includeTotal === false) qs.set('includeTotal', 'false');
      const query = qs.toString();
      return request<PaginatedResponse<MoziaRecord>>(
        config,
        appPath(appId, `/collections/${idSegment(collectionId, 'collectionId')}/records${query ? `?${query}` : ''}`),
      );
    },
    get: async (appId: AppId, collectionId: number, recordId: number) =>
      request<{ data: MoziaRecord }>(
        config,
        appPath(appId, `/collections/${idSegment(collectionId, 'collectionId')}/records/${idSegment(recordId, 'recordId')}`),
      ),
    /**
     * Create a record. Requires an app-user session token — a public app key alone is
     * not authorized to write. Without `options.acl` the record is owner-scoped.
     */
    create: async (
      appId: AppId,
      collectionId: number,
      data: { [key: string]: unknown },
      options: RecordWriteOptions = {},
    ) =>
      request<{ data: MoziaRecord }>(
        config,
        appPath(appId, `/collections/${idSegment(collectionId, 'collectionId')}/records`),
        {
          method: 'POST',
          body: JSON.stringify(
            options.acl ? { data, acl: options.acl } : { data },
          ),
        },
      ),
    /** Update a record. Only the record's creator may pass `options.acl`. */
    update: async (
      appId: AppId,
      collectionId: number,
      recordId: number,
      data: { [key: string]: unknown },
      options: RecordWriteOptions = {},
    ) =>
      request<{ data: MoziaRecord }>(
        config,
        appPath(appId, `/collections/${idSegment(collectionId, 'collectionId')}/records/${idSegment(recordId, 'recordId')}`),
        {
          method: 'PUT',
          body: JSON.stringify(
            options.acl ? { data, acl: options.acl } : { data },
          ),
        },
      ),
    /**
     * Partial update (PATCH) — merge only the provided fields.
     * Resolves to the same server-side handler as `update`, so only the record's
     * creator may pass `options.acl`.
     */
    patch: async (
      appId: AppId,
      collectionId: number,
      recordId: number,
      data: { [key: string]: unknown },
      options: RecordWriteOptions = {},
    ) =>
      request<{ data: MoziaRecord }>(
        config,
        appPath(appId, `/collections/${idSegment(collectionId, 'collectionId')}/records/${idSegment(recordId, 'recordId')}`),
        {
          method: 'PATCH',
          body: JSON.stringify(
            options.acl ? { data, acl: options.acl } : { data },
          ),
        },
      ),
    delete: async (appId: AppId, collectionId: number, recordId: number) =>
      request<DeleteResponse>(
        config,
        appPath(appId, `/collections/${idSegment(collectionId, 'collectionId')}/records/${idSegment(recordId, 'recordId')}`),
        { method: 'DELETE' },
      ),
  };
}
