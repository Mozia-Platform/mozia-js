import { request, appPath, MoziaError } from './client.js';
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
    list: (appId: AppId, limit = 20, skip = 0) =>
      request<FileListResponse>(
        config,
        appPath(appId, `/files?limit=${limit}&skip=${skip}`),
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

      const response = await fetch(`${base}${appPath(appId, `/files/${fileId}`)}`, {
        headers,
      });
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new MoziaError(
          (body as { message?: string }).message ?? `Request failed: ${response.status}`,
          response.status,
          (body as { code?: string }).code,
        );
      }

      return response.blob();
    },

    /** @deprecated A bare URL is not authenticated. Use download instead. */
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
