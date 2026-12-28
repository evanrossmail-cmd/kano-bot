import { authorize, evaluatePolicy, pauseState, requestInteractiveApproval, type ToolPolicy } from '../policy.js';
import { noteToolActivity } from '../runs.js';
import { getTool, type ToolCtx, type ToolDef, type ToolOutput } from './registry.js';

const preview = (v: unknown) => { try { return JSON.stringify(v, null, 1).slice(0, 700); } catch { return ''; } };
/** Tools with no special risk still carry a policy, so a standing "ask" rule binds its approval to the exact arguments. */
export const plainPolicy = (tool: string, args: unknown): ToolPolicy => ({ risk: 'read', title: `Use ${tool}`, detail: preview(args), payload: args });
export async function policyOf(def: ToolDef<any>, data: any, ctx: ToolCtx): Promise<ToolPolicy> {
  return def.policy ? await def.policy(data, ctx) : plainPolicy(def.name, data);
}

export const liveChatOf = (ctx: ToolCtx) => (ctx.isRoutine ? `cron:${ctx.agent.id}` : ctx.chat.id);

/** Whether a call may go ahead, asking the owner with a card in the chat when it needs them. Null, or why not. */
export async function permit(ctx: ToolCtx, tool: string, policy: ToolPolicy): Promise<string | null> {
  const ok = authorize(ctx.agent, tool, policy);
  if (ok.ok) return null;
  if (pauseState().paused || evaluatePolicy(ctx.agent.id, tool, policy.risk, policy.facets ?? {}).action === 'deny') return ok.message;
  const decision = await requestInteractiveApproval(ctx, tool, policy);
  if (decision === 'once' || decision === 'always' || decision === 'session') return pauseState().paused ? 'Kanto Bot is paused by the owner.' : null;
  return decision === 'expired'
    ? 'Approval request timed out before the owner responded.'
    : 'The owner denied this action. Do not retry it without asking.';
}

/** One tool call from start to finish, for callers Hermes does not check beforehand (MCP runtimes, Code Mode scripts). */
export async function invokeTool(ctx: ToolCtx, name: string, args: unknown): Promise<{ ok: true; out: ToolOutput } | { ok: false; error: string }> {
  const def = getTool(name);
  if (!def) return { ok: false, error: `Unknown Kanto tool: ${name}` };
  if (def.available && !def.available(ctx.agent)) return { ok: false, error: `${def.name} is not available to this agent.` };
  const parsed = def.schema.safeParse(args);
  if (!parsed.success) return { ok: false, error: `Invalid arguments for ${def.name}: ${parsed.error.issues.map((i: any) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; ')}` };
  const refused = await permit(ctx, def.name, await policyOf(def, parsed.data, ctx));
  if (refused) return { ok: false, error: refused };
  if (ctx.sessionId) noteToolActivity(ctx.sessionId, def.name, def.activity(parsed.data), liveChatOf(ctx), ctx.agent.id);
  return { ok: true, out: await def.handler(parsed.data, ctx) };
}
