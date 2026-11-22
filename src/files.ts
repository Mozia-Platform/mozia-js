import { request, appPath, errorFromResponse, idSegment, send } from './client.js';
import type { MoziaConfig } from './client.js';
import type { AppId, DeleteResponse, File as MoziaFile, FileUploadOptions } from './types.js';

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
    list: async (appId: AppId, limit = 20, skip = 0) => {
      const qs = new URLSearchParams({ limit: String(limit), skip: String(skip) });
      return request<FileListResponse>(config, appPath(appId, `/files?${qs.toString()}`));
    },

    /**
     * Upload a file. Requires an app-user session: a public key alone is refused (403).
     * A file over 50 MiB is refused with 422; a body over the web server's limit is
     * refused with 413 before it reaches Mozia.
     *
     * Without `options.acl` the file is readable and writable by its uploader only. The
     * ACL is sent as a JSON multipart field, the form Core decodes.
     */
    upload: async (appId: AppId, file: Blob | File, filename?: string, options: FileUploadOptions = {}) => {
      const form = new FormData();
      form.append('file', file, filename ?? (file instanceof File ? file.name : 'file'));
      if (options.acl) {
        form.append('acl', JSON.stringify(options.acl));
      }
      return request<FileResponse>(config, appPath(appId, '/files'), {
        method: 'POST',
        body: form,
        headers: {}, // Let fetch set Content-Type for FormData
      });
    },

    /**
     * Download a file using the configured app key and optional app-user session.
     *
     * Asks for JSON first: Core renders its error envelope (and so the server's message
     * and code) only to a client that prefers JSON, while a successful download is the
     * file's bytes whatever the Accept header says.
     */
    download: async (appId: AppId, fileId: number): Promise<Blob> => {
      const base = config.serverURL.replace(/\/$/, '');
      const headers: Record<string, string> = {
        Accept: 'application/json, application/octet-stream;q=0.9, */*;q=0.8',
        'X-Mozia-App-Key': config.appKey,
      };
      if (config.sessionToken) {
        headers['X-Mozia-Session-Token'] = config.sessionToken;
      }

      const response = await send(config, `${base}${appPath(appId, `/files/${idSegment(fileId, 'fileId')}`)}`, {
        headers,
      });
      if (!response.ok) {
        throw await errorFromResponse(response);
      }

      return response.blob();
    },

    /**
     * @deprecated A bare URL is not authenticated. Use download instead. Throws (it is
     * synchronous) a `MoziaError` coded `INVALID_ARGUMENT` for an invalid id.
     */
    getUrl: (appId: AppId, fileId: number) => {
      const base = config.serverURL.replace(/\/$/, '');
      return `${base}${appPath(appId, `/files/${idSegment(fileId, 'fileId')}`)}`;
    },

    /** Delete a file. An app user may delete only files they can write. */
    delete: async (appId: AppId, fileId: number) =>
      request<DeleteResponse>(config, appPath(appId, `/files/${idSegment(fileId, 'fileId')}`), {
        method: 'DELETE',
      }),
  };
}
