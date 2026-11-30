import { request, appPath, idSegment } from './client.js';
import type { MoziaConfig } from './client.js';
import { normalizeRecordPage, normalizeRecordResponse } from './record-shape.js';
import type {
  AppId,
  DeleteResponse,
  MoziaRecord,
  PaginatedResponse,
  QueryParams,
  RecordWriteOptions,
  RecordWriteResult,
  SearchParams,
} from './types.js';

export function createRecords(config: MoziaConfig) {
  return {
    query: async (appId: AppId, collectionId: number, params: QueryParams = {}) => {
      // append(), never set(): React Native's global URLSearchParams implements only the
      // constructor, append() and toString(); its set() throws "not implemented". Each key
      // is added at most once, so append() sends exactly what set() would.
      const qs = new URLSearchParams();
      if (params.where) qs.append('where', JSON.stringify(params.where));
      if (params.order) qs.append('order', params.order);
      if (params.limit != null) qs.append('limit', String(params.limit));
      if (params.skip != null) qs.append('skip', String(params.skip));
      if (params.cursor) qs.append('cursor', params.cursor);
      const cursorDirection = params.cursorDirection ?? params.cursor_direction;
      if (cursorDirection) qs.append('cursorDirection', cursorDirection);
      const includeTotal = params.includeTotal ?? params.include_total;
      if (includeTotal === false) qs.append('includeTotal', 'false');
      const query = qs.toString();
      return normalizeRecordPage(await request<PaginatedResponse<MoziaRecord>>(
        config,
        appPath(appId, `/collections/${idSegment(collectionId, 'collectionId')}/records${query ? `?${query}` : ''}`),
      ));
    },
    /**
     * Full-text search across the caller's readable records (Core `GET /search`). Returns a
     * paginated page in the same shape as `query`. Hidden fields never contribute a match,
     * and tenancy is enforced server-side by the app scope.
     */
    search: async (appId: AppId, params: SearchParams) => {
      const qs = new URLSearchParams();
      qs.append('q', params.q);
      if (params.limit != null) qs.append('limit', String(params.limit));
      if (params.skip != null) qs.append('skip', String(params.skip));
      const collectionId = params.collectionId ?? params.collection_id;
      if (collectionId != null) qs.append('collection_id', String(collectionId));
      return normalizeRecordPage(await request<PaginatedResponse<MoziaRecord>>(
        config,
        appPath(appId, `/search?${qs.toString()}`),
      ));
    },
    get: async (appId: AppId, collectionId: number, recordId: number) =>
      normalizeRecordResponse(await request<{ data: MoziaRecord }>(
        config,
        appPath(appId, `/collections/${idSegment(collectionId, 'collectionId')}/records/${idSegment(recordId, 'recordId')}`),
      )),
    /**
     * Create a record. Requires an app-user session token — a public app key alone is
     * not authorized to write. Without `options.acl` the record is owner-scoped.
     *
     * Resolves to the record, or to a receipt with no `data` when the caller may not read
     * what it wrote (`isReadable` tells them apart). The same holds for `update` and `patch`.
     */
    create: async (
      appId: AppId,
      collectionId: number,
      data: { [key: string]: unknown },
      options: RecordWriteOptions = {},
    ) =>
      normalizeRecordResponse(await request<{ data: RecordWriteResult }>(
        config,
        appPath(appId, `/collections/${idSegment(collectionId, 'collectionId')}/records`),
        {
          method: 'POST',
          body: JSON.stringify(
            options.acl ? { data, acl: options.acl } : { data },
          ),
        },
      )),
    /** Update a record. Only the record's creator may pass `options.acl`. */
    update: async (
      appId: AppId,
      collectionId: number,
      recordId: number,
      data: { [key: string]: unknown },
      options: RecordWriteOptions = {},
    ) =>
      normalizeRecordResponse(await request<{ data: RecordWriteResult }>(
        config,
        appPath(appId, `/collections/${idSegment(collectionId, 'collectionId')}/records/${idSegment(recordId, 'recordId')}`),
        {
          method: 'PUT',
          body: JSON.stringify(
            options.acl ? { data, acl: options.acl } : { data },
          ),
        },
      )),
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
      normalizeRecordResponse(await request<{ data: RecordWriteResult }>(
        config,
        appPath(appId, `/collections/${idSegment(collectionId, 'collectionId')}/records/${idSegment(recordId, 'recordId')}`),
        {
          method: 'PATCH',
          body: JSON.stringify(
            options.acl ? { data, acl: options.acl } : { data },
          ),
        },
      )),
    delete: async (appId: AppId, collectionId: number, recordId: number) =>
      request<DeleteResponse>(
        config,
        appPath(appId, `/collections/${idSegment(collectionId, 'collectionId')}/records/${idSegment(recordId, 'recordId')}`),
        { method: 'DELETE' },
      ),
  };
}
