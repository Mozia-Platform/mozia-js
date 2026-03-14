import { request, appPath } from './client.js';
import type { MoziaConfig } from './client.js';
import type { AppId, File as MoziaFile } from './types.js';

interface FileListResponse {
  data: MoziaFile[];
  meta?: { total?: number; limit?: number; skip?: number };
}

interface FileResponse {
  data: MoziaFile;
}

/** Create files API module. */
export function createFiles(config: MoziaConfig) {
  return {
    /** List files for an app. */
    list: (appId: AppId, limit = 20, offset = 0) =>
      request<FileListResponse>(
        config,
        appPath(appId, `/files?limit=${limit}&offset=${offset}`),
      ),

    /** Upload a file. */
    upload: (appId: AppId, file: Blob | File, filename?: string) => {
      const form = new FormData();
      form.append('file', file, filename ?? (file instanceof File ? file.name : 'file'));
      return request<FileResponse>(config, appPath(appId, '/files'), {
        method: 'POST',
        body: form,
        headers: {}, // Let fetch set Content-Type for FormData
      });
    },

    /** Get file download URL (append X-Mozia-App-Key and X-Mozia-Session-Token when fetching). */
    getUrl: (appId: AppId, fileId: number) => {
      const base = config.serverURL.replace(/\/$/, '');
      return `${base}${appPath(appId, `/files/${fileId}`)}`;
    },

    /** Delete a file. */
    delete: (appId: AppId, fileId: number) =>
      request<void>(config, appPath(appId, `/files/${fileId}`), {
        method: 'DELETE',
      }),
  };
}
