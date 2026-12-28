import type { Context } from 'hono';
import { getAgent } from '../agents.js';
import { getChat } from '../chats.js';
import type { Agent, Chat } from '../types.js';

/** Request body as an object; malformed or missing JSON becomes {} so handlers validate fields themselves. */
export async function body(c: Context): Promise<Record<string, any>> {
  try {
    const j = await c.req.json();
    return j && typeof j === 'object' && !Array.isArray(j) ? j : {};
  } catch { return {}; }
}

export const str = (v: unknown, max = 4000): string => (typeof v === 'string' ? v.slice(0, max) : '');
export const strList = (v: unknown, max = 100): string[] => (Array.isArray(v) ? v.filter((x) => typeof x === 'string').slice(0, max) : []);

/**
 * The name the owner gave the device a request came from. Headers arrive as single bytes, so a name with an accent, an
 * emoji or a curly apostrophe has to be read as UTF-8 again.
 */
export function deviceName(c: Context, fallback?: unknown): string {
  const raw = c.req.header('x-kano-device-name');
  if (raw === undefined) return str(fallback, 100).trim();
  let name = raw;
  if (/[\x80-\xff]/.test(raw) && !/[^\x00-\xff]/.test(raw)) {
    try { name = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(raw, 'latin1')); } catch { /* it really was Latin-1 */ }
  }
  return name.trim().slice(0, 100);
}

export const notFound = (c: Context, what = 'not found') => c.json({ error: what }, 404);
export const bad = (c: Context, error: string, status: 400 | 403 | 409 | 422 | 502 | 503 = 400) => c.json({ error }, status);

export function agentOf(c: Context, param = 'id'): Agent | null { return getAgent(c.req.param(param) ?? ''); }
export function chatOf(c: Context, param = 'id'): Chat | null { return getChat(c.req.param(param) ?? ''); }

/** Turns a thrown error into a JSON answer the UI can show. */
export const fail = (c: Context, e: any, status: 400 | 409 | 500 | 502 | 503 = 500) =>
  c.json({ error: String(e?.message ?? e).slice(0, 500), ...(e?.need ? { need: e.need } : {}) }, e?.httpStatus ?? status);
