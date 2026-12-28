import { z } from 'zod';
import { clip } from '../activity.js';
import type { ToolPolicy } from '../policy.js';
import {
  classifyMacAction,
  requestMac,
  resolveMac,
  yourMacEverEnabled,
  type MacTarget,
  type YourMacListing,
  type YourMacReply,
} from '../your-mac.js';
import { defineTool, type ToolCtx, type ToolOutput } from './registry.js';

/**
 * Your Mac tools: the owner's own Macs, reached through the Kanto app running on each one
 * (your-mac.ts). Offered once any Mac has been switched on.
 */
const available = () => yourMacEverEnabled();

const macArg = z.string().max(80).optional().describe('Which Mac, by name. Leave out to use the Mac the owner is talking from, or the only one open to you.');

function macFor(ctx: ToolCtx, mac?: string): YourMacListing {
  return resolveMac(mac, ctx.run?.origin_device ?? null);
}

const meta = (ctx: ToolCtx, label: string | null) => ({
  agent: { id: ctx.agent.id, name: ctx.agent.name, avatarShape: ctx.agent.avatarShape, avatarColor: ctx.agent.avatarColor },
  chatId: ctx.chat.id,
  runId: ctx.run?.id ?? null,
  label,
});

function output(mac: YourMacListing, r: YourMacReply, text?: string): ToolOutput {
  if (!r.ok) return { result: { mac: mac.name, error: r.error } };
  const result = { mac: mac.name, ...(r.result ?? {}) };
  if (!r.image) return { result };
  const w = Number((r.result as any)?.width) || 0;
  const h = Number((r.result as any)?.height) || 0;
  const front = (r.result as any)?.app ? ` ${String((r.result as any).app)} is in front.` : '';
  return {
    result,
    image: { data_url: r.image },
    text: text ?? `Screenshot of ${mac.name}, ${w}x${h} pixels.${front} Coordinates for your_mac_act and your_mac_point are pixels in this image.`,
  };
}

const fail = (e: any): ToolOutput => ({ result: { error: clip(String(e?.message ?? e), 500) } });

defineTool({
  name: 'your_mac_look',
  description: 'See the owner\'s Mac: a screenshot of its main display, which app is in front, and (with elements) the buttons and fields of the front window with ids. Do this before acting. This is the owner\'s real Mac, not the agents\' computer.',
  schema: z.object({
    mac: macArg,
    elements: z.boolean().optional().describe('Also list the front window\'s buttons, fields and links with element ids (default false).'),
  }),
  available,
  activity: () => ({ kind: 'computer', text: 'Looking at your Mac' }),
  async handler(a, ctx) {
    try {
      const mac = macFor(ctx, a.mac);
      return output(mac, await requestMac(mac.deviceId, 'look', { elements: a.elements === true }, meta(ctx, 'Looking')));
    } catch (e) { return fail(e); }
  },
});

defineTool({
  name: 'your_mac_find',
  description: 'Find buttons, fields, links and other controls on the owner\'s Mac through macOS Accessibility, by words in their name. Returns element ids with their box in screenshot pixels. Acting on an element id is more reliable than raw coordinates.',
  schema: z.object({
    mac: macArg,
    query: z.string().max(120).optional().describe('Words to look for in a control\'s name, value or description, e.g. "Send", "search", "To:". Leave out to list the front window\'s controls.'),
    app: z.string().max(80).optional().describe('An app to search instead of the one in front, e.g. "Safari".'),
  }),
  available,
  activity: (a) => ({ kind: 'computer', text: a.query ? `Finding "${clip(a.query, 28)}" on your Mac` : 'Reading your Mac\'s window' }),
  async handler(a, ctx) {
    try {
      const mac = macFor(ctx, a.mac);
      return output(mac, await requestMac(mac.deviceId, 'find', { query: a.query ?? '', app: a.app ?? '' }, meta(ctx, a.query ? `Finding ${a.query}` : 'Reading')));
    } catch (e) { return fail(e); }
  },
});

const ACTIONS = ['click', 'double_click', 'right_click', 'type', 'key', 'scroll', 'drag', 'open_app', 'open_url'] as const;
const actSchema = z.object({
  mac: macArg,
  action: z.enum(ACTIONS),
  element_id: z.string().max(20).optional().describe('An element id from your_mac_find or your_mac_look. For click it presses the element; for type it types into it.'),
  x: z.number().int().min(0).max(20000).optional().describe('Screenshot pixel x (click, scroll, drag start), when there is no element id.'),
  y: z.number().int().min(0).max(20000).optional(),
  to_x: z.number().int().min(0).max(20000).optional().describe('Drag end x.'),
  to_y: z.number().int().min(0).max(20000).optional(),
  text: z.string().max(4000).optional().describe('Text to type (type).'),
  key: z.string().max(40).optional().describe('Key or combination (key), e.g. "enter", "tab", "esc", "cmd+t", "cmd+shift+n", "down".'),
  direction: z.enum(['up', 'down', 'left', 'right']).optional(),
  amount: z.number().int().min(1).max(20).optional().describe('Scroll steps (default 3).'),
  app: z.string().max(80).optional().describe('App to open (open_app), e.g. "Notes".'),
  url: z.string().max(2000).optional().describe('http or https address to open in the default browser (open_url).'),
  look_after: z.boolean().optional().describe('Return a fresh screenshot after acting (default true).'),
});
type ActArgs = z.infer<typeof actSchema>;

/** Returns what is wrong with an action's arguments, or null. */
export function actProblem(a: ActArgs): string | null {
  const point = a.element_id || (a.x !== undefined && a.y !== undefined);
  switch (a.action) {
    case 'click': case 'double_click': case 'right_click':
      return point ? null : `${a.action} needs element_id, or x and y.`;
    case 'type': return a.text ? null : 'type needs text.';
    case 'key': return a.key ? null : 'key needs key, e.g. "enter" or "cmd+t".';
    case 'scroll': return a.direction ? null : 'scroll needs direction.';
    case 'drag': return (a.x !== undefined && a.y !== undefined && a.to_x !== undefined && a.to_y !== undefined) ? null : 'drag needs x, y, to_x and to_y.';
    case 'open_app': return a.app ? null : 'open_app needs app.';
    case 'open_url': return /^https?:\/\//i.test(a.url ?? '') ? null : 'open_url needs an http or https url.';
    default: return 'Unknown action.';
  }
}

/** The agent's arguments, minus what does not change the action (so an approval matches its action exactly). */
const payloadOf = (deviceId: string, a: ActArgs) => {
  const { look_after: _skip, mac: _name, ...rest } = a;
  return { mac: deviceId, ...rest };
};

const described = new Map<string, { target: MacTarget | null; at: number }>();
async function describeTarget(mac: YourMacListing, a: ActArgs, ctx: ToolCtx): Promise<MacTarget | null> {
  const key = `${mac.deviceId}:${JSON.stringify(payloadOf(mac.deviceId, a))}`;
  const hit = described.get(key);
  if (hit && Date.now() - hit.at < 8_000) return hit.target;
  const r = await requestMac(mac.deviceId, 'describe', payloadOf(mac.deviceId, a), { ...meta(ctx, null), runId: null }, 4_000);
  const target = r.ok && r.result ? (r.result as MacTarget) : null;
  described.set(key, { target, at: Date.now() });
  if (described.size > 64) described.delete(described.keys().next().value!);
  return target;
}

function verb(a: ActArgs, target: MacTarget | null): string {
  const name = target?.name ? `"${clip(target.name, 40)}"` : a.element_id ? `element ${a.element_id}` : a.x !== undefined ? `(${a.x}, ${a.y})` : '';
  switch (a.action) {
    case 'click': return `Click ${name}`;
    case 'double_click': return `Double-click ${name}`;
    case 'right_click': return `Right-click ${name}`;
    case 'type': return `Type "${clip((a.text ?? '').replace(/\s+/g, ' '), 48)}"${target?.field ? ` into ${clip(target.field, 30)}` : ''}`;
    case 'key': return `Press ${a.key}`;
    case 'scroll': return `Scroll ${a.direction}`;
    case 'drag': return `Drag from (${a.x}, ${a.y}) to (${a.to_x}, ${a.to_y})`;
    case 'open_app': return `Open ${a.app}`;
    case 'open_url': return `Open ${clip(a.url ?? '', 80)}`;
  }
}

defineTool({
  name: 'your_mac_act',
  description: 'Do one step on the owner\'s Mac: click, double_click, right_click, type, key, scroll, drag, open_app or open_url. Your character flies to the spot first so the owner sees it coming. Returns a fresh screenshot. Sending, deleting, paying and anything to do with passwords waits for the owner\'s approval.',
  schema: actSchema,
  available,
  activity: (a) => ({ kind: 'computer', text: `${a.action === 'type' ? 'Typing' : a.action === 'key' ? `Pressing ${clip(a.key ?? '', 16)}` : a.action === 'scroll' ? 'Scrolling' : a.action.startsWith('open') ? 'Opening' : 'Clicking'} on your Mac` }),
  async policy(a, ctx): Promise<ToolPolicy> {
    const fallback: ToolPolicy = { risk: 'internal', title: `Use your Mac: ${a.action}`, detail: '', payload: a };
    if (actProblem(a)) return fallback;
    let mac: YourMacListing;
    try { mac = macFor(ctx, a.mac); } catch { return fallback; }
    const needsTarget = ['click', 'double_click', 'right_click', 'type', 'key'].includes(a.action);
    const target = needsTarget ? await describeTarget(mac, a, ctx) : null;
    const { risk, reason } = needsTarget && !target && a.action !== 'key'
      ? { risk: 'external-send' as const, reason: 'Kanto could not check what is there' }
      : classifyMacAction(a, target ?? { app: mac.frontApp });
    const app = target?.app ?? mac.frontApp ?? '';
    return {
      risk,
      facets: { mac: mac.name, app, action: a.action },
      title: `${verb(a, target)}${app ? ` in ${app}` : ''} on ${mac.name}`,
      detail: reason ? `Asked because it ${reason}.` : `${a.action} on ${mac.name}`,
      payload: payloadOf(mac.deviceId, a),
    };
  },
  async handler(a, ctx) {
    const problem = actProblem(a);
    if (problem) return { result: { error: problem } };
    try {
      const mac = macFor(ctx, a.mac);
      if (mac.mode === 'look') return { result: { mac: mac.name, error: `${mac.name} is set to look only. You can look and point, but the owner has not allowed acting there.` } };
      const label = verb(a, null).replace(/ \(.*\)$/, '').replace(/ element \S+$/, '');
      const r = await requestMac(mac.deviceId, 'act', { ...payloadOf(mac.deviceId, a), look_after: a.look_after !== false }, meta(ctx, label), 35_000);
      return output(mac, r, r.ok && r.image ? `Done. Screenshot of ${mac.name} after the step, ${(r.result as any)?.width}x${(r.result as any)?.height} pixels. Check it worked before the next step.` : undefined);
    } catch (e) { return fail(e); }
  },
});

defineTool({
  name: 'your_mac_point',
  description: 'Show the owner where something is on their Mac without touching anything: your character flies to the spot with a short label. Use it to guide them ("this is the Share button").',
  schema: z.object({
    mac: macArg,
    element_id: z.string().max(20).optional(),
    x: z.number().int().min(0).max(20000).optional(),
    y: z.number().int().min(0).max(20000).optional(),
    label: z.string().min(1).max(80),
  }),
  available,
  activity: (a) => ({ kind: 'computer', text: `Pointing at ${clip(a.label, 30)}` }),
  async handler(a, ctx) {
    if (!a.element_id && (a.x === undefined || a.y === undefined)) return { result: { error: 'Give element_id, or x and y.' } };
    try {
      const mac = macFor(ctx, a.mac);
      return output(mac, await requestMac(mac.deviceId, 'point', { element_id: a.element_id, x: a.x, y: a.y, label: a.label }, meta(ctx, a.label)));
    } catch (e) { return fail(e); }
  },
});
