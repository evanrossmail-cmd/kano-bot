import { z } from 'zod';
import { clip } from '../activity.js';
import {
  browserClick,
  browserClose,
  browserExtract,
  browserFill,
  browserFillSecret,
  browserOpen,
  browserPressKey,
  browserScreenshot,
  browserSnapshot,
  browserStatus,
} from '../browser.js';
import { defineTool } from './registry.js';

const available = () => browserStatus().available;

defineTool({
  name: 'browser_open',
  description: 'Open a URL in Kanto\'s fast structured headless browser (persistent profile with cookies). Returns the page title, text excerpt, and numbered interactive element refs (e1, e2, ...) you can click or fill.',
  schema: z.object({
    url: z.string().min(1).describe('Full http:// or https:// URL to open'),
  }),
  available,
  activity: (a) => ({ kind: 'researching', text: `Opening ${clip(a.url, 48)}` }),
  async handler(a, ctx) {
    const snap = await browserOpen(ctx.agent.id, a.url);
    return { result: snap };
  },
});

defineTool({
  name: 'browser_snapshot',
  description: 'Inspect the current page in your structured browser session, returning its URL, title, text excerpt, and fresh interactive element refs (e1, e2, ...).',
  schema: z.object({}),
  available,
  activity: () => ({ kind: 'researching', text: 'Reading browser page snapshot' }),
  async handler(_a, ctx) {
    return { result: await browserSnapshot(ctx.agent.id) };
  },
});

defineTool({
  name: 'browser_click',
  description: 'Click an interactive element in your structured browser by ref (e.g. "e4" from browser_snapshot) or CSS selector, then return the updated page snapshot.',
  schema: z.object({
    ref: z.string().optional().describe('Element ref from browser_snapshot, e.g. "e4"'),
    selector: z.string().optional().describe('Fallback CSS selector if ref is not used'),
  }),
  available,
  activity: (a) => ({ kind: 'working', text: `Clicking ${a.ref ?? clip(a.selector ?? 'element', 32)}` }),
  async handler(a, ctx) {
    return { result: await browserClick(ctx.agent.id, { ref: a.ref, selector: a.selector }) };
  },
});

defineTool({
  name: 'browser_fill',
  description: 'Type a value into an input/textarea in your structured browser by ref or CSS selector. Never put Vault passwords here — use browser_fill_secret for credentials.',
  schema: z.object({
    ref: z.string().optional().describe('Element ref from browser_snapshot, e.g. "e2"'),
    selector: z.string().optional().describe('Fallback CSS selector'),
    value: z.string().describe('Text to enter into the field'),
    submit: z.boolean().optional().describe('Set true to submit the enclosing form after filling'),
  }),
  available,
  activity: (a) => ({ kind: 'working', text: `Filling ${a.ref ?? clip(a.selector ?? 'field', 28)}` }),
  async handler(a, ctx) {
    return { result: await browserFill(ctx.agent.id, a) };
  },
});

defineTool({
  name: 'browser_fill_secret',
  description: 'Blindly fill a granted Vault credential (username or password) into the current browser page without ever seeing the raw secret. Enforces the secret\'s allowed login domains.',
  schema: z.object({
    secret_name: z.string().min(1).describe('Name of the granted Vault secret'),
    field: z.enum(['password', 'username']).optional().describe('Which part of the secret to fill (defaults to password)'),
    ref: z.string().optional().describe('Element ref from browser_snapshot'),
    selector: z.string().optional().describe('Fallback CSS selector'),
    submit: z.boolean().optional().describe('Submit form after filling'),
  }),
  available,
  policy: (a) => ({
    risk: 'secret',
    facets: { secret: a.secret_name, field: a.field ?? 'password' },
    title: `Autofill Vault ${a.field ?? 'password'} "${a.secret_name}"`,
    detail: `Fill ${a.field ?? 'password'} from Vault secret "${a.secret_name}" into the active browser page.`,
    payload: { secret_name: a.secret_name, field: a.field ?? 'password', ref: a.ref ?? null, submit: !!a.submit },
  }),
  activity: (a) => ({ kind: 'working', text: `Filling Vault secret "${clip(a.secret_name, 30)}"` }),
  async handler(a, ctx) {
    return {
      result: await browserFillSecret(ctx.agent, {
        secretName: a.secret_name,
        field: a.field,
        ref: a.ref,
        selector: a.selector,
        submit: a.submit,
      }),
    };
  },
});

defineTool({
  name: 'browser_press_key',
  description: 'Press a keyboard key (e.g. Enter, Escape, Tab, ArrowDown) in the active structured browser tab.',
  schema: z.object({
    key: z.string().min(1).describe('Key name, e.g. Enter, Escape, Tab'),
  }),
  available,
  activity: (a) => ({ kind: 'working', text: `Pressing ${a.key}` }),
  async handler(a, ctx) {
    return { result: await browserPressKey(ctx.agent.id, a.key) };
  },
});

defineTool({
  name: 'browser_extract',
  description: 'Extract clean readable text from the current browser page (or a specific CSS selector) without DOM noise.',
  schema: z.object({
    selector: z.string().optional().describe('Optional CSS selector to scope extraction'),
    max_chars: z.number().int().min(500).max(32_000).optional(),
  }),
  available,
  activity: () => ({ kind: 'researching', text: 'Extracting browser page text' }),
  async handler(a, ctx) {
    return { result: await browserExtract(ctx.agent.id, a.selector, a.max_chars) };
  },
});

defineTool({
  name: 'browser_screenshot',
  description: 'Capture a screenshot of the current structured browser page and inspect it visually.',
  schema: z.object({
    full_page: z.boolean().optional().describe('Capture full scrollable page'),
  }),
  available,
  activity: () => ({ kind: 'working', text: 'Capturing browser screenshot' }),
  async handler(a, ctx) {
    const shot = await browserScreenshot(ctx.agent.id, !!a.full_page);
    return {
      result: { url: shot.url, title: shot.title, captured: true },
      image: { data_url: shot.dataUrl },
    };
  },
});

defineTool({
  name: 'browser_close',
  description: 'Close your active structured browser tab to free memory.',
  schema: z.object({}),
  available,
  activity: () => ({ kind: 'working', text: 'Closing browser tab' }),
  async handler(_a, ctx) {
    return { result: await browserClose(ctx.agent.id) };
  },
});
