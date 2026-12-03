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

export const notFound = (c: Context, what = 'not found') => c.json({ error: what }, 404);
export const bad = (c: Context, error: string, status: 400 | 403 | 409 | 422 | 502 | 503 = 400) => c.json({ error }, status);

export function agentOf(c: Context, param = 'id'): Agent | null { return getAgent(c.req.param(param) ?? ''); }
export function chatOf(c: Context, param = 'id'): Chat | null { return getChat(c.req.param(param) ?? ''); }

/** Turns a thrown error into a JSON answer the UI can show. */
export const fail = (c: Context, e: any, status: 400 | 409 | 500 | 502 | 503 = 500) =>
  c.json({ error: String(e?.message ?? e).slice(0, 500), ...(e?.need ? { need: e.need } : {}) }, e?.httpStatus ?? status);
