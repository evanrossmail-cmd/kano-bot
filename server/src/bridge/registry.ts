import { z } from 'zod';
import { registerActivity, type Activity } from '../activity.js';
import type { Actor } from '../history.js';
import type { ToolPolicy } from '../policy.js';
import type { Agent, Chat } from '../types.js';

/**
 * Kanto's tools, as Hermes sees them through the kano-bridge plugin. Each tool
 * declares its argument schema (validated here on the server, never trusted
 * from the model), how risky a given call is, and what the owner should be
 * shown while it runs.
 */
export interface ToolCtx {
  agent: Agent;
  /** The chat this call belongs to (the agent's Main chat for scheduled work). */
  chat: Chat;
  /** The Kanto run, when the call comes from one (null for Hermes cron jobs). */
  run: any | null;
  sessionId: string;
  actor: Actor;
  /** True when the tool call originates from a background routine, cron job, or feed refresh. */
  isRoutine?: boolean;
  /** The scheduled routine this call belongs to. */
  routineId?: string;
  /** Hermes is on the other end and can run its own tools (web_search) for a Code Mode script. */
  host?: boolean;
  /** The caller is a Code Mode script, which picks what it needs itself, so long results are not cut. */
  inScript?: boolean;
}
export const isRoutineCtx = (ctx: ToolCtx) => Boolean(ctx.isRoutine);
export interface ToolOutput { result: unknown; image?: { data_url: string }; text?: string; hostCalls?: { id: string; calls: { id: string; tool: string; args: Record<string, unknown> }[] } }

export interface ToolDef<S extends z.ZodType = z.ZodType> {
  name: string;
  description: string;
  schema: S;
  /** Omit for read-only tools. */
  policy?: (args: z.infer<S>, ctx: ToolCtx) => ToolPolicy | Promise<ToolPolicy>;
  activity: (args: z.infer<S>) => Activity;
  /** Whether this agent should be offered the tool at all (e.g. the computer needs Orgo configured). */
  available?: (agent: Agent) => boolean;
  handler: (args: z.infer<S>, ctx: ToolCtx) => Promise<ToolOutput> | ToolOutput;
}

const tools = new Map<string, ToolDef<any>>();

export function defineTool<S extends z.ZodType>(def: ToolDef<S>) {
  if (tools.has(def.name)) throw new Error(`duplicate tool ${def.name}`);
  tools.set(def.name, def);
  registerActivity(def.name, (args) => def.activity(args as any));
}
export const getTool = (name: string) => tools.get(name);
export const allTools = () => [...tools.values()];

/** The schemas written to a profile's tools.json for the plugin to register. */
export function toolSchemasFor(agent: Agent): unknown[] {
  return allTools()
    .filter((t) => !t.available || t.available(agent))
    .map((t) => {
      const js = z.toJSONSchema(t.schema, { target: 'draft-7' }) as Record<string, unknown>;
      delete js.$schema;
      return { name: t.name, toolset: 'kano', description: t.description, parameters: js };
    });
}
