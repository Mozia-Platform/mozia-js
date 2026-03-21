import { request, appPath } from './client.js';
import type { MoziaConfig } from './client.js';
import type { AppId, MoziaRecord, PaginatedResponse, QueryParams } from './types.js';

export function createRecords(config: MoziaConfig) {
  return {
    query: (appId: AppId, collectionId: number, params: QueryParams = {}) => {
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
        appPath(appId, `/collections/${collectionId}/records${query ? `?${query}` : ''}`),
      );
    },
    get: (appId: AppId, collectionId: number, recordId: number) =>
      request<{ data: MoziaRecord }>(
        config,
        appPath(appId, `/collections/${collectionId}/records/${recordId}`),
      ),
    create: (appId: AppId, collectionId: number, data: { [key: string]: unknown }) =>
      request<{ data: MoziaRecord }>(
        config,
        appPath(appId, `/collections/${collectionId}/records`),
        { method: 'POST', body: JSON.stringify({ data }) },
      ),
    update: (
      appId: AppId,
      collectionId: number,
      recordId: number,
      data: { [key: string]: unknown },
    ) =>
      request<{ data: MoziaRecord }>(
        config,
        appPath(appId, `/collections/${collectionId}/records/${recordId}`),
        { method: 'PUT', body: JSON.stringify({ data }) },
      ),
    /** Partial update (PATCH) — merge only the provided fields. */
    patch: (
      appId: AppId,
      collectionId: number,
      recordId: number,
      data: { [key: string]: unknown },
    ) =>
      request<{ data: MoziaRecord }>(
        config,
        appPath(appId, `/collections/${collectionId}/records/${recordId}`),
        { method: 'PATCH', body: JSON.stringify({ data }) },
      ),
    delete: (appId: AppId, collectionId: number, recordId: number) =>
      request<void>(
        config,
        appPath(appId, `/collections/${collectionId}/records/${recordId}`),
        { method: 'DELETE' },
      ),
  };
}
