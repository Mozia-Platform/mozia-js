import { request, appPath, errorFromResponse, segment } from './client.js';
import type { MoziaConfig } from './client.js';
import type { AppId, DeleteResponse, File as MoziaFile } from './types.js';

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
    /** List files. An app-user session sees only its own uploads; a public key alone is refused. */
    list: (appId: AppId, limit = 20, skip = 0) =>
      request<FileListResponse>(
        config,
        appPath(appId, `/files?limit=${limit}&skip=${skip}`),
      ),

    /**
     * Upload a file. Requires an app-user session: a public key alone is refused (403).
     * A file over 50 MiB is refused with 422; a body over the web server's limit is
     * refused with 413 before it reaches Mozia.
     */
    upload: (appId: AppId, file: Blob | File, filename?: string) => {
      const form = new FormData();
      form.append('file', file, filename ?? (file instanceof File ? file.name : 'file'));
      return request<FileResponse>(config, appPath(appId, '/files'), {
        method: 'POST',
        body: form,
        headers: {}, // Let fetch set Content-Type for FormData
      });
    },

    /** Download a file using the configured app key and optional app-user session. */
    download: async (appId: AppId, fileId: number): Promise<Blob> => {
      const base = config.serverURL.replace(/\/$/, '');
      const headers: Record<string, string> = {
        Accept: 'application/octet-stream',
        'X-Mozia-App-Key': config.appKey,
      };
      if (config.sessionToken) {
        headers['X-Mozia-Session-Token'] = config.sessionToken;
      }

      const response = await fetch(`${base}${appPath(appId, `/files/${segment(fileId)}`)}`, {
        headers,
      });
      if (!response.ok) {
        throw await errorFromResponse(response);
      }

      return response.blob();
    },

    /** @deprecated A bare URL is not authenticated. Use download instead. */
    getUrl: (appId: AppId, fileId: number) => {
      const base = config.serverURL.replace(/\/$/, '');
      return `${base}${appPath(appId, `/files/${segment(fileId)}`)}`;
    },

    /** Delete a file. An app user may delete only files they can write. */
    delete: (appId: AppId, fileId: number) =>
      request<DeleteResponse>(config, appPath(appId, `/files/${segment(fileId)}`), {
        method: 'DELETE',
      }),
  };
}
