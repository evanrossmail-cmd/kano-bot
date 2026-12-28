// One small fetch wrapper for the Kanto server. Every call is same-origin and
// carries the owner's session cookie; nothing here talks to any other service.

import { getClientDevice } from './device';

export class ApiError extends Error {
  constructor(public status: number, message: string, public data: Record<string, any> = {}) { super(message); }
}

/** A header may only hold single bytes: fetch refuses a device name with an emoji or a curly apostrophe unless it goes as UTF-8. */
const headerText = (s: string) => String.fromCharCode(...new TextEncoder().encode(s));

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const isForm = body instanceof FormData;
  const dev = getClientDevice();
  const headers: Record<string, string> = { 'X-Kano-Device-Name': headerText(dev.name), 'X-Kano-Device-Id': dev.id };
  if (body !== undefined && !isForm) headers['Content-Type'] = 'application/json';
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method,
      credentials: 'include',
      headers,
      body: body === undefined ? undefined : isForm ? (body as FormData) : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, 'Kanto Bot cannot be reached. Check that it is running on the Mac.');
  }
  const text = await res.text();
  let data: any = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  if (!res.ok) {
    if (res.status === 401 && !path.startsWith('/auth/')) window.dispatchEvent(new Event('kano:signed-out'));
    throw new ApiError(res.status, (data && typeof data.error === 'string' && data.error) || `The request failed (${res.status}).`, data ?? {});
  }
  return data as T;
}

export const api = {
  get: <T,>(path: string) => request<T>('GET', path),
  post: <T,>(path: string, body: unknown = {}) => request<T>('POST', path, body),
  put: <T,>(path: string, body: unknown = {}) => request<T>('PUT', path, body),
  patch: <T,>(path: string, body: unknown = {}) => request<T>('PATCH', path, body),
  del: <T,>(path: string) => request<T>('DELETE', path),
};

export const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Query string from an object, skipping empty values. */
export function qs(params: Record<string, string | number | boolean | undefined | null>): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '' && v !== false) p.set(k, v === true ? '1' : String(v));
  const s = p.toString();
  return s ? `?${s}` : '';
}

/** Opens an app sign-in page (Composio) in a centred popup. Falls back to a new tab on phones. */
export function openPopup(url: string) {
  const w = 520, h = 700;
  const left = window.screenX + (window.outerWidth - w) / 2;
  const top = window.screenY + (window.outerHeight - h) / 2;
  return window.open(url, 'kano-connect', `width=${w},height=${h},left=${left},top=${top}`) ?? window.open(url, '_blank');
}
