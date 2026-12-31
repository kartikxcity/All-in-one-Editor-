import type {
  AuthState,
  CompressResult,
  ExportPdfResult,
  Folder,
  SignedLink,
  StoredFile,
  ToolResult,
  WorkspaceStats,
} from './types';

export class ApiError extends Error {
  status: number;
  data: unknown;

  constructor(message: string, status: number, data?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.data = data;
  }
}

export function getCookie(name: string): string | null {
  const match = document.cookie.match(new RegExp(`(?:^|; )${name}=([^;]*)`));
  return match ? decodeURIComponent(match[1]) : null;
}

function extractDetail(data: unknown, fallback: string): string {
  if (!data) return fallback;
  if (typeof data === 'string') return data;
  if (typeof data === 'object') {
    const record = data as Record<string, unknown>;
    if (typeof record.detail === 'string') return record.detail;
    for (const value of Object.values(record)) {
      if (typeof value === 'string') return value;
      if (Array.isArray(value) && typeof value[0] === 'string') return value[0];
      if (value && typeof value === 'object') {
        const nested = extractDetail(value, '');
        if (nested) return nested;
      }
    }
  }
  return fallback;
}

interface RequestOptions extends Omit<RequestInit, 'body'> {
  body?: unknown;
  rawBody?: BodyInit;
  skipAuthEvent?: boolean;
}

export async function apiFetch<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const { body, rawBody, skipAuthEvent, headers, ...rest } = options;
  const method = (rest.method || 'GET').toUpperCase();
  const finalHeaders = new Headers(headers);
  const isForm = typeof FormData !== 'undefined' && body instanceof FormData;

  if (rawBody !== undefined) {
    finalHeaders.set('Content-Type', 'application/json');
  } else if (body !== undefined && !isForm) {
    finalHeaders.set('Content-Type', 'application/json');
  }

  if (!['GET', 'HEAD', 'OPTIONS', 'TRACE'].includes(method)) {
    const token = getCookie('csrftoken');
    if (token) finalHeaders.set('X-CSRFToken', token);
  }

  let response: Response;
  try {
    response = await fetch(path, {
      ...rest,
      method,
      credentials: 'same-origin',
      headers: finalHeaders,
      body: rawBody ?? (body !== undefined ? (isForm ? (body as FormData) : JSON.stringify(body)) : undefined),
    });
  } catch {
    throw new ApiError('Cannot reach the server. Check that Django is running and try again.', 0);
  }

  if (response.status === 204) return undefined as T;

  const contentType = response.headers.get('content-type') || '';
  const data = contentType.includes('application/json') ? await response.json() : await response.text();

  if (!response.ok) {
    if (!skipAuthEvent && (response.status === 401 || (response.status === 403 && data?.detail === 'Authentication credentials were not provided.'))) {
      window.dispatchEvent(new CustomEvent('aio:unauthorized'));
    }
    throw new ApiError(extractDetail(data, `Request failed (${response.status}).`), response.status, data);
  }
  return data as T;
}

export const api = {
  get: <T>(path: string) => apiFetch<T>(path, { method: 'GET' }),
  post: <T>(path: string, body?: unknown) => apiFetch<T>(path, { method: 'POST', body }),
  patch: <T>(path: string, body?: unknown) => apiFetch<T>(path, { method: 'PATCH', body }),
  put: <T>(path: string, body?: unknown) => apiFetch<T>(path, { method: 'PUT', body }),
  delete: <T>(path: string) => apiFetch<T>(path, { method: 'DELETE' }),
};

// ---------------------------------------------------------------------------
// Auth
// ---------------------------------------------------------------------------
export async function fetchMe(): Promise<AuthState> {
  return apiFetch<AuthState>('/api/auth/me/', { skipAuthEvent: true });
}

export function loginWithGoogle(credential: string) {
  return apiFetch<AuthState>('/api/auth/google/', {
    method: 'POST', body: { credential }, skipAuthEvent: true,
  });
}

export async function logout(): Promise<void> {
  await apiFetch('/api/auth/logout/', { method: 'POST' });
}

// ---------------------------------------------------------------------------
// Library helpers
// ---------------------------------------------------------------------------
export const listFiles = (params: { folder?: string; search?: string; kind?: string } = {}) => {
  const qs = new URLSearchParams();
  if (params.folder !== undefined) qs.set('folder', params.folder);
  if (params.search) qs.set('search', params.search);
  if (params.kind) qs.set('kind', params.kind);
  const tail = qs.toString();
  return api.get<StoredFile[]>(`/api/files/${tail ? `?${tail}` : ''}`);
};

export const listFolders = () => api.get<Folder[]>('/api/folders/');
export const createFolder = (name: string) => api.post<Folder>('/api/folders/', { name });
export const renameFolder = (id: number, name: string) => api.patch<Folder>(`/api/folders/${id}/`, { name });
export const deleteFolder = (id: number) => api.delete<void>(`/api/folders/${id}/`);
export const getStats = () => api.get<WorkspaceStats>('/api/stats/');
export const getFile = (id: number) => api.get<StoredFile>(`/api/files/${id}/`);
export const renameFile = (id: number, name: string) => api.patch<StoredFile>(`/api/files/${id}/`, { name });
export const moveFile = (id: number, folder: number | null) => api.patch<StoredFile>(`/api/files/${id}/`, { folder });
export const deleteFile = (id: number) => api.delete<void>(`/api/files/${id}/`);
export const reorderFiles = (orderedIds: number[]) => api.post<{ ok: boolean; count: number }>('/api/files/reorder/', { ordered_ids: orderedIds });

export const getFileLink = (id: number, disposition: 'inline' | 'attachment' = 'inline') =>
  api.get<SignedLink>(`/api/files/${id}/link/?disposition=${disposition}`);

export function uploadFiles(
  files: File[],
  folderId: number | null,
  onProgress?: (percent: number) => void,
): Promise<{ files: StoredFile[] }> {
  return new Promise((resolve, reject) => {
    const form = new FormData();
    files.forEach((file) => form.append('files', file, file.name));
    if (folderId !== null) form.append('folder', String(folderId));

    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/files/upload/');
    xhr.withCredentials = true;
    const token = getCookie('csrftoken');
    if (token) xhr.setRequestHeader('X-CSRFToken', token);

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && onProgress) {
        onProgress(Math.round((event.loaded / event.total) * 100));
      }
    };
    xhr.onerror = () => reject(new ApiError('Upload failed. Check your connection and try again.', 0));
    xhr.onload = () => {
      let data: unknown = null;
      try {
        data = JSON.parse(xhr.responseText);
      } catch {
        data = xhr.responseText;
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(data as { files: StoredFile[] });
      } else {
        if (xhr.status === 401) window.dispatchEvent(new CustomEvent('aio:unauthorized'));
        reject(new ApiError(extractDetail(data, `Upload failed (${xhr.status}).`), xhr.status, data));
      }
    };
    xhr.send(form);
  });
}

export async function uploadGeneratedFile(blob: Blob, filename: string, folderId: number | null): Promise<StoredFile> {
  const form = new FormData();
  form.append('files', blob, filename);
  if (folderId !== null) form.append('folder', String(folderId));
  const result = await apiFetch<{ files: StoredFile[] }>('/api/files/upload/', { method: 'POST', body: form });
  return result.files[0];
}

export const saveTextContent = (id: number, text: string) => api.put<StoredFile>(`/api/files/${id}/content/`, { text });
export const saveHtmlContent = (id: number, html: string) => api.put<StoredFile>(`/api/files/${id}/content/`, { html });
export const getDocumentContent = (id: number) =>
  api.get<{ kind: 'doc' | 'text'; html?: string; text?: string }>(`/api/files/${id}/content/`);

export async function saveBinaryContent(id: number, blob: Blob, filename: string): Promise<StoredFile> {
  const form = new FormData();
  form.append('file', blob, filename);
  return apiFetch<StoredFile>(`/api/files/${id}/content/`, { method: 'PUT', body: form });
}

export const exportPdf = (id: number, format: 'html' | 'markdown' | 'text', content: string) =>
  api.post<ExportPdfResult>(`/api/files/${id}/export-pdf/`, { format, content });

export const createDocument = (payload: {
  name: string;
  format: 'docx' | 'md' | 'txt';
  folder?: number | null;
  html?: string;
  text?: string;
}) =>
  api.post<StoredFile>('/api/files/create/', {
    name: payload.name,
    format: payload.format,
    folder: payload.folder ?? 'root',
    ...(payload.html !== undefined ? { html: payload.html } : {}),
    ...(payload.text !== undefined ? { text: payload.text } : {}),
  });

export const convertPdfToDocx = (id: number) =>
  api.post<ExportPdfResult>(`/api/files/${id}/convert-to-docx/`, {});

// ---------------------------------------------------------------------------
// Tools
// ---------------------------------------------------------------------------
export const compressFile = (fileId: number, targetBytes: number) =>
  api.post<CompressResult>('/api/tools/compress/', { file_id: fileId, target_bytes: targetBytes });

export const imagesToPdf = (fileIds: number[], name: string, pageSize: 'fit' | 'a4', folder: number | null = null) =>
  api.post<ToolResult>('/api/tools/images-to-pdf/', { file_ids: fileIds, name, page_size: pageSize, folder: folder ?? 'root' });

export const mergePdfs = (fileIds: number[], name: string, folder: number | null = null) =>
  api.post<ToolResult>('/api/tools/merge-pdfs/', { file_ids: fileIds, name, folder: folder ?? 'root' });

// ---------------------------------------------------------------------------
// Signed blob fetching / downloading
// ---------------------------------------------------------------------------
export async function fetchBlobFromUrl(url: string): Promise<Blob> {
  let response: Response;
  try {
    response = await fetch(url, { credentials: 'same-origin' });
  } catch {
    throw new ApiError('Could not download the file. Check your connection and try again.', 0);
  }
  if (!response.ok) {
    throw new ApiError(`The signed link could not be used (${response.status}). Try reopening the file.`, response.status);
  }
  return response.blob();
}

export async function fetchFileBlob(id: number): Promise<Blob> {
  const link = await getFileLink(id, 'inline');
  return fetchBlobFromUrl(link.url);
}

export function triggerDownload(url: string, filename?: string) {
  const anchor = document.createElement('a');
  anchor.href = url;
  if (filename) anchor.download = filename;
  anchor.rel = 'noopener';
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
}

export async function downloadFileById(id: number, filename?: string): Promise<void> {
  const link = await getFileLink(id, 'attachment');
  triggerDownload(link.url, filename);
}

export async function downloadFolderArchive(
  folder: number | 'root' | 'all',
  fallbackName = 'files.zip',
): Promise<void> {
  let response: Response;
  try {
    response = await fetch(`/api/files/archive/?folder=${encodeURIComponent(String(folder))}`, {
      credentials: 'include',
    });
  } catch {
    throw new ApiError('Could not reach the server to build the download.', 0);
  }
  if (!response.ok) {
    let detail = `Download failed (${response.status}).`;
    try {
      const body = await response.json();
      if (body && typeof body.detail === 'string') detail = body.detail;
    } catch {
      /* keep generic detail */
    }
    if (response.status === 401) window.dispatchEvent(new CustomEvent('aio:unauthorized'));
    throw new ApiError(detail, response.status);
  }
  const blob = await response.blob();
  let name = fallbackName;
  const disposition = response.headers.get('content-disposition') || '';
  const match = disposition.match(/filename\*=UTF-8''([^;]+)/i);
  if (match) {
    try {
      name = decodeURIComponent(match[1]);
    } catch {
      /* keep fallback */
    }
  }
  const url = URL.createObjectURL(blob);
  triggerDownload(url, name);
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
