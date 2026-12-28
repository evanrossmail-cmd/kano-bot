import { z } from 'zod';
import { clip } from '../activity.js';
import {
  createCustomTool,
  deleteCustomTool,
  getCustomTool,
  listCustomTools,
  runCustomTool,
} from '../custom-tools.js';
import { defineTool } from './registry.js';

defineTool({
  name: 'forge_list_tools',
  description: 'List reusable custom tools created in Kanto Tool Forge that this agent can run.',
  schema: z.object({}),
  activity: () => ({ kind: 'researching', text: 'Listing forged custom tools' }),
  handler(_a, ctx) {
    const tools = listCustomTools(ctx.agent.id).map((t) => ({
      id: t.id,
      name: t.name,
      description: t.description,
      runtime: t.runtime,
      risk: t.risk,
      inputSchema: t.inputSchema,
      secretNames: t.secretNames,
      runCount: t.runCount,
      lastStatus: t.lastStatus,
    }));
    return { result: { count: tools.length, tools } };
  },
});

defineTool({
  name: 'forge_create_tool',
  description:
    'Author and register a reusable custom Node.js (ESM) or Python 3 tool in Kanto Tool Forge. The script reads JSON args from stdin (or env KANO_TOOL_ARGS) and prints JSON or plain text to stdout. Declared vault secret names are injected as KANO_SECRET_<NAME> and automatically scrubbed from output.',
  schema: z.object({
    name: z.string().min(2).max(49).describe('snake_case tool name (e.g. fetch_stripe_mrr)'),
    description: z.string().min(3).max(500),
    runtime: z.enum(['node', 'python']),
    code: z.string().min(10).max(64_000).describe('Full ESM JavaScript (node) or Python 3 script source'),
    input_schema: z.record(z.string(), z.unknown()).optional().describe('JSON Schema object describing expected input args'),
    risk: z.enum(['read', 'internal', 'external-send']).optional(),
    secret_names: z.array(z.string()).optional().describe('Optional Vault secret names to inject as KANO_SECRET_<NAME>'),
  }),
  policy: (a) => ({
    risk: 'access',
    facets: { runtime: a.runtime, tool: a.name },
    title: `Register custom ${a.runtime} tool "${clip(a.name, 40)}"`,
    detail: `${a.description}\n\nCode preview:\n${clip(a.code, 400)}`,
    payload: { name: a.name, runtime: a.runtime, risk: a.risk ?? 'internal', secret_names: a.secret_names ?? [] },
  }),
  activity: (a) => ({ kind: 'working', text: `Forging tool ${clip(a.name, 32)}` }),
  handler(a) {
    const created = createCustomTool({
      name: a.name,
      description: a.description,
      runtime: a.runtime,
      code: a.code,
      inputSchema: a.input_schema,
      risk: a.risk,
      secretNames: a.secret_names,
    });
    return {
      result: {
        created: true,
        tool: { id: created.id, name: created.name, runtime: created.runtime, risk: created.risk },
      },
    };
  },
});

defineTool({
  name: 'forge_run_tool',
  description: 'Run a registered custom tool from Kanto Tool Forge by name or ID with JSON arguments.',
  schema: z.object({
    name: z.string().min(1).describe('Name or ID of the forged custom tool'),
    args: z.record(z.string(), z.unknown()).optional().describe('JSON arguments object passed to the tool'),
  }),
  policy: (a) => {
    const tool = getCustomTool(a.name);
    const risk = tool?.risk ?? 'internal';
    return {
      risk,
      facets: { tool: tool?.name ?? a.name },
      title: `Run custom tool "${clip(tool?.name ?? a.name, 40)}"`,
      detail: tool?.description || 'Custom Tool Forge script',
      payload: { name: tool?.name ?? a.name, args: a.args ?? {} },
    };
  },
  activity: (a) => ({ kind: 'working', text: `Running forged tool ${clip(a.name, 32)}` }),
  async handler(a, ctx) {
    const res = await runCustomTool(a.name, a.args ?? {}, ctx.agent);
    return { result: res };
  },
});

defineTool({
  name: 'forge_delete_tool',
  description: 'Delete a custom tool from Kanto Tool Forge by name or ID.',
  schema: z.object({
    name: z.string().min(1),
  }),
  policy: (a) => ({
    risk: 'internal',
    title: `Delete custom tool "${clip(a.name, 40)}"`,
    detail: `Permanently remove forged tool ${a.name}`,
    payload: a,
  }),
  activity: (a) => ({ kind: 'working', text: `Deleting forged tool ${clip(a.name, 32)}` }),
  handler(a) {
    deleteCustomTool(a.name);
    return { result: { deleted: true, name: a.name } };
  },
});
