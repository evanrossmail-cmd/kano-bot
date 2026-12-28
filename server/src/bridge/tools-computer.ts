import { z } from 'zod';
import { clip } from '../activity.js';
import { SetupRequired, acquireInput, provider, type InputGrant } from '../computer.js';
import { appendRow } from '../chats.js';
import { recordChange } from '../history.js';
import { registerRedaction } from '../lib/log.js';
import { DESTRUCTIVE_COMMAND, type ToolPolicy } from '../policy.js';
import { OWNER_PROFILE_FIELD_KEYS, ownerProfileForAgent, secretsFor, useSecretForLoginSite } from '../vault.js';
import { defineTool, type ToolCtx, type ToolOutput } from './registry.js';

/**
 * The agent's computer: the Linux machine on this Mac, or Orgo's cloud computer,
 * whichever backend the owner chose (computers/). Every action first acquires
 * input ownership of the agent's own desktop (computer.ts): it waits while the
 * owner has control or another session is mid-task, and it never provisions anything.
 */
const remote = (a: { execTarget: string }) => a.execTarget === 'remote' || a.execTarget === 'host';

async function withScreen(ctx: ToolCtx, fn: (c: string, s: string, g: InputGrant) => Promise<ToolOutput>): Promise<ToolOutput> {
  try {
    const g = await acquireInput(ctx.agent.id, ctx.run);
    const out = await fn(g.computerId, g.screenId, g);
    if (g.note && out.result && typeof out.result === 'object') (out.result as Record<string, unknown>).notice = g.note;
    if (g.note && out.text) out.text = `${g.note}\n${out.text}`;
    return out;
  } catch (e: any) {
    if (e instanceof SetupRequired) {
      appendRow(ctx.chat.id, 'card', { type: 'card', card: 'setup', need: 'computer', title: e.title, detail: e.detail }, { unread: true });
      return { result: { error: `${e.title}. The owner has been shown how to set it up. Carry on without the computer, or stop and say what is needed.` } };
    }
    return { result: { error: clip(String(e?.message ?? e), 500) } };
  }
}

const point = { x: z.number().int().min(0), y: z.number().int().min(0) };

defineTool({
  name: 'computer_screenshot',
  description: 'Take a screenshot of your desktop on your computer. Do this before clicking or typing so you act on what is really there. Coordinates in other computer tools are pixels in this image.',
  schema: z.object({}),
  available: remote,
  activity: () => ({ kind: 'computer', text: 'Looking at its screen' }),
  handler: (_a, ctx) => withScreen(ctx, async (c, s, g) => {
    const shot = await provider().screenshot(c, s, g.agent);
    const text = `Screenshot of your desktop, ${shot.width}x${shot.height} pixels.`;
    return { result: { width: shot.width, height: shot.height }, text, image: { data_url: `data:${shot.mime};base64,${shot.base64}` } };
  }),
});
defineTool({
  name: 'computer_click',
  description: 'Click at a point on your desktop.',
  schema: z.object({ ...point, button: z.enum(['left', 'right', 'middle']).optional(), double: z.boolean().optional() }),
  available: remote,
  activity: () => ({ kind: 'computer', text: 'Clicking on its screen' }),
  handler: (a, ctx) => withScreen(ctx, async (c, s, g) => { await provider().click(c, s, g.agent, { x: a.x, y: a.y, button: a.button, double: a.double }); return { result: { clicked: [a.x, a.y] } }; }),
});
defineTool({
  name: 'computer_type',
  description: 'Type text into whatever has focus on your desktop. Never type a password or key with this: use computer_fill_secret so the value stays out of the conversation.',
  schema: z.object({ text: z.string().max(4000) }),
  available: remote,
  activity: () => ({ kind: 'computer', text: 'Typing on its computer' }),
  handler: (a, ctx) => withScreen(ctx, async (c, s, g) => { await provider().type(c, s, g.agent, a.text); return { result: { typed_characters: a.text.length } }; }),
});
defineTool({
  name: 'computer_key',
  description: 'Press a key or combination on your desktop, e.g. "Enter", "Tab", "ctrl+l", "ctrl+shift+t".',
  schema: z.object({ key: z.string().max(40) }),
  available: remote,
  activity: () => ({ kind: 'computer', text: 'Using its keyboard' }),
  handler: (a, ctx) => withScreen(ctx, async (c, s, g) => { await provider().key(c, s, g.agent, a.key); return { result: { pressed: a.key } }; }),
});
defineTool({
  name: 'computer_scroll',
  description: 'Scroll at a point on your desktop.',
  schema: z.object({ ...point, direction: z.enum(['up', 'down']), amount: z.number().int().min(1).max(20).default(3) }),
  available: remote,
  activity: () => ({ kind: 'computer', text: 'Scrolling' }),
  handler: (a, ctx) => withScreen(ctx, async (c, s, g) => { await provider().scroll(c, s, g.agent, { x: a.x, y: a.y, direction: a.direction, amount: a.amount }); return { result: { scrolled: a.direction } }; }),
});
defineTool({
  name: 'computer_drag',
  description: 'Drag from one point to another on your desktop.',
  schema: z.object({ start_x: z.number().int().min(0), start_y: z.number().int().min(0), end_x: z.number().int().min(0), end_y: z.number().int().min(0) }),
  available: remote,
  activity: () => ({ kind: 'computer', text: 'Dragging on its screen' }),
  handler: (a, ctx) => withScreen(ctx, async (c, s, g) => { await provider().drag(c, s, g.agent, a); return { result: { dragged: true } }; }),
});
defineTool({
  name: 'computer_open_url',
  description: 'Open a web address in the browser on your desktop (your own browser profile). Then take a screenshot to see it.',
  schema: z.object({ url: z.string().url() }),
  available: remote,
  activity: (a) => { let host = 'a page'; try { host = new URL(a.url).hostname; } catch { /* keep default */ } return { kind: 'computer', text: `Opening ${clip(host, 40)}` }; },
  handler: (a, ctx) => withScreen(ctx, async (c, s, g) => {
    if (!/^https?:\/\//i.test(a.url)) return { result: { error: 'Only http and https addresses can be opened.' } };
    const r = await provider().openUrl(c, s, g.agent, a.url);
    return { result: r.exit_code === 0 ? { opened: a.url } : { error: clip(r.output, 300) } };
  }),
});

const DESTRUCTIVE = DESTRUCTIVE_COMMAND;
defineTool({
  name: 'computer_shell',
  description: 'Run a shell command on your computer, in your own working folder. This is a separate Linux machine set aside for agents; it is not the owner\'s Mac and has none of their files. You are an ordinary user there (no sudo). Output is returned (truncated if long).',
  schema: z.object({ command: z.string().min(1).max(8000), timeout_seconds: z.number().int().min(1).max(600).default(120) }),
  available: remote,
  activity: (a) => ({ kind: 'terminal', text: `Running ${clip(a.command.trim().split(/\s+/)[0] ?? 'a command', 24)} on its computer` }),
  policy: (a): ToolPolicy => ({ risk: DESTRUCTIVE.test(a.command) ? 'destructive' : 'internal', facets: { target: 'computer' }, title: 'Run a command that could wipe or stop the agents\' computer', detail: clip(a.command, 600), payload: { command: a.command } }),
  handler: (a, ctx) => withScreen(ctx, async (c, s, g) => {
    const r = await provider().shell(c, s, g.agent, a.command, a.timeout_seconds);
    recordChange({ actor: ctx.actor, targetType: 'external', targetId: ctx.agent.id, targetLabel: `Agents' computer: ${clip(a.command.replace(/\s+/g, ' '), 80)}`, action: 'run', reason: `Shell command on the ${provider().noun}`, runId: ctx.run?.id, chatId: ctx.chat.id, after: a.command, restorable: false, restoreNote: 'Shell commands cannot be reversed automatically.' });
    return { result: { exit_code: r.exit_code, output: clip(String(r.output ?? ''), 12_000) } };
  }),
});

defineTool({
  name: 'list_secrets',
  description: 'List the vault secrets you have been granted (names, kind, service, username, login_hosts for desktop login matching, and allowed_hosts for secret_http_request — never secret values).',
  schema: z.object({}),
  activity: () => ({ kind: 'working', text: 'Checking which logins and API tokens it may use' }),
  handler: (_a, ctx) => ({
    result: secretsFor(ctx.agent.id).map((s) => ({
      name: s.name,
      kind: s.kind,
      for: s.service,
      username: s.username,
      login_hosts: s.loginHosts,
      allowed_hosts: s.allowedHosts,
    })),
  }),
});
defineTool({
  name: 'computer_fill_secret',
  description:
    'Type a granted vault secret (or its saved username) into the field that currently has focus on your desktop without ever seeing the password. '
    + 'Click the target field first. Pass site_url whenever signing into a website so Kanto verifies it matches the secret\'s configured login_hosts.',
  schema: z.object({
    secret: z.string().describe('Name of the secret in the vault (find matching logins first with find_vault_login)'),
    field: z.enum(['password', 'username']).default('password').describe('Whether to type the secret value ("password") or its stored username ("username")'),
    site_url: z.string().max(1000).optional().describe('Current website URL or hostname on screen; verified against the secret\'s login_hosts when configured'),
    press_enter: z.boolean().optional(),
  }),
  available: remote,
  activity: (a) => ({ kind: 'computer', text: `Filling ${a.field === 'username' ? 'username for' : 'secret'} "${clip(a.secret, 30)}" from the vault` }),
  // Use is governed by the grant on the secret itself, checked in the handler; no value is in the payload.
  policy: (a): ToolPolicy => ({
    risk: 'internal',
    facets: { secret: a.secret.toLowerCase(), field: a.field },
    title: `Use the vault secret "${a.secret}" (${a.field})`,
    detail: a.site_url ? `Typed into focused field for ${clip(a.site_url, 120)}` : 'Typed into the focused field on the agents\' computer',
    payload: { secret: a.secret, field: a.field, ...(a.site_url ? { site_url: clip(a.site_url, 200) } : {}) },
  }),
  handler: (a, ctx) => withScreen(ctx, async (c, s, g) => {
    const sec = await useSecretForLoginSite(ctx.agent, a.secret, a.site_url);
    if (!sec.ok) return { result: { error: sec.error } };
    const textToType = a.field === 'username' ? (sec.username ?? '') : sec.value;
    if (!textToType) {
      return { result: { error: `The vault secret "${sec.resolvedName}" does not have a stored username.` } };
    }
    if (a.field === 'password') registerRedaction(sec.value);
    await provider().type(c, s, g.agent, textToType);
    if (a.press_enter) await provider().key(c, s, g.agent, 'Enter');
    recordChange({
      actor: ctx.actor,
      targetType: 'external',
      targetId: ctx.agent.id,
      targetLabel: `Used vault ${a.field} "${sec.resolvedName}" on the agents' computer`,
      action: 'run',
      reason: `Filled ${a.field} into focused field${a.site_url ? ` on ${clip(a.site_url, 80)}` : ''}; secret value was not shown to the agent`,
      runId: ctx.run?.id,
      chatId: ctx.chat.id,
      restorable: false,
      restoreNote: 'A value that has been typed into a site cannot be untyped. Change it at the site if needed.',
    });
    return { result: { filled: true, field: a.field, note: a.field === 'password' ? 'The value was typed for you. Do not take a screenshot of a field that reveals it.' : 'The stored username was typed into the focused field.' } };
  }),
});

const PROFILE_FILL_FIELDS = [...OWNER_PROFILE_FIELD_KEYS, 'fullAddress'] as const;
defineTool({
  name: 'computer_fill_profile_field',
  description:
    'Type a contact detail from the owner\'s Contact Profile (name, email, phone, company, street address, city, postal code, country, etc.) into the currently focused form field on your desktop.',
  schema: z.object({
    field: z.enum(PROFILE_FILL_FIELDS).describe('Which owner profile field to type into the focused input'),
    press_tab: z.boolean().optional().describe('Press Tab after typing to move to the next form field'),
    press_enter: z.boolean().optional(),
  }),
  available: remote,
  activity: (a) => ({ kind: 'computer', text: `Autofilling owner ${a.field} into form` }),
  policy: (a): ToolPolicy => ({
    risk: 'internal',
    facets: { field: a.field },
    title: `Autofill owner's ${a.field} on the agents' computer`,
    detail: 'Types the saved Owner Contact Profile field into the currently focused form input',
    payload: { field: a.field },
  }),
  handler: (a, ctx) => withScreen(ctx, async (c, s, g) => {
    const profile = ownerProfileForAgent(ctx.agent.id);
    if (!profile.allowed) {
      return { result: { error: 'You are not allowed to access the Owner Contact Profile. Ask the owner to enable it in Settings → Secrets.' } };
    }
    const val = profile.fields[a.field];
    if (!val) {
      return { result: { error: `The owner's Contact Profile does not have "${a.field}" filled in yet.` } };
    }
    await provider().type(c, s, g.agent, val);
    if (a.press_tab) await provider().key(c, s, g.agent, 'Tab');
    if (a.press_enter) await provider().key(c, s, g.agent, 'Enter');
    return { result: { filled: true, field: a.field } };
  }),
});
