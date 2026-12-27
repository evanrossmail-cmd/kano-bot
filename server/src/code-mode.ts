import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';

/**
 * Code Mode: an agent writes one short script that calls its tools, instead of asking the model what to do after
 * every single call. Only what the script returns goes back to the model.
 *
 * The script itself can do nothing but compute and call tools. It runs in its own Node process with no environment,
 * files or child processes (Node's permission model) and, on a Mac, no network (the system sandbox). Every tool call
 * comes back here over the process's pipes and goes through the same permission checks as a call the model makes.
 */
export interface ScriptCall { tool: string; ok: boolean; ms: number }
export interface ScriptOutcome { ok: boolean; result: unknown; logs: string; calls: ScriptCall[]; durationMs: number; error?: string }

/** Time a script may spend on its own. Waiting for tools, or for the owner to approve one, does not count. */
const THINK_MS = 30_000;
/** Everything together. Shorter than the plugin waits for a tool (930 s), so the agent always gets an answer. */
const TOTAL_MS = 14 * 60_000;
const MAX_CALLS = 100;
const MAX_LINE = 8 * 1024 * 1024;
const MAX_LOG = 4_000;

// Runs in the child. Values cross into the script's own context as JSON text, never as objects of the outer one.
const RUNNER = String.raw`
const vm = require('node:vm');
const waiting = new Map();
let n = 0;
const send = (m, done) => process.stdout.write(JSON.stringify(m) + '\n', done);
const context = vm.createContext({ URL, URLSearchParams, atob, btoa, TextEncoder, TextDecoder }, { codeGeneration: { strings: false, wasm: false } });
const boot = vm.runInContext(${JSON.stringify(String.raw`(call, log, wait, inputText) => {
  const text = (v) => typeof v === 'string' ? v : v instanceof Error ? String(v.stack || v) : (JSON.stringify(v) ?? String(v));
  const run = (tool, args) => new Promise((resolve, reject) => call(String(tool), JSON.stringify(args ?? {}), (ok, value) => ok ? resolve(JSON.parse(value)) : reject(new Error(value))));
  globalThis.kano = new Proxy({}, { get: (_, name) => typeof name !== 'string' || name === 'then' ? undefined : (args) => run(name, args) });
  globalThis.console = Object.fromEntries(['log', 'info', 'warn', 'error', 'debug'].map((k) => [k, (...a) => log(a.map(text).join(' '))]));
  globalThis.sleep = (ms) => new Promise((resolve) => wait(resolve, Math.max(0, Number(ms) || 0)));
  globalThis.input = JSON.parse(inputText);
}`)}, context);
require('node:readline').createInterface({ input: process.stdin }).on('line', async (line) => {
  const m = JSON.parse(line);
  if (m.id !== undefined) { const reply = waiting.get(m.id); waiting.delete(m.id); reply?.(m.ok, m.value); return; }
  boot((tool, args, reply) => { waiting.set(++n, reply); send({ call: n, tool, args }); }, (t) => send({ log: t }), (f, ms) => { setTimeout(f, ms); }, m.input);
  let end;
  try {
    const value = await vm.runInContext('(async () => {\n' + m.code + '\n})()', context, { filename: 'script.js', lineOffset: -1 });
    end = { done: true, ok: true, value: JSON.stringify(value) ?? 'null' };
  } catch (e) {
    const at = /script\.js:(\d+)/.exec(String(e?.stack ?? ''))?.[1];
    end = { done: true, ok: false, error: String(e?.message ?? e) + (at ? ' (line ' + at + ')' : '') };
  }
  send(end, () => process.exit(0));
});
`;

const quote = (s: string) => `"${s.replace(/[\\"]/g, '\\$&')}"`;
const SANDBOX_EXEC = '/usr/bin/sandbox-exec';

function command(): { bin: string; args: string[] } {
  const node = fs.realpathSync(process.execPath);
  const args = ['--permission', '--no-warnings', '--max-old-space-size=256', '-e', RUNNER];
  if (process.platform !== 'darwin' || !fs.existsSync(SANDBOX_EXEC)) return { bin: node, args };
  const profile = [
    '(version 1)', '(allow default)', '(deny network*)', '(deny file-write*)', '(deny process-fork)', '(deny signal)',
    '(deny file-read-data (subpath "/Users") (subpath "/Volumes"))',
    `(allow file-read-data (subpath ${quote(path.dirname(path.dirname(node)))}))`,
  ].join('');
  return { bin: SANDBOX_EXEC, args: ['-p', profile, node, ...args] };
}

/** A tool that answers `{ error: "..." }` failed, so the script should stop there rather than carry on with nothing. */
const failureIn = (v: unknown): string | null => {
  const e = v && typeof v === 'object' && !Array.isArray(v) ? (v as { error?: unknown }).error : null;
  return typeof e === 'string' && e ? e : null;
};

export function runScript(opts: {
  code: string;
  input?: unknown;
  call: (tool: string, args: Record<string, unknown>) => Promise<unknown>;
  signal?: AbortSignal;
  thinkMs?: number;
}): Promise<ScriptOutcome> {
  const started = Date.now();
  const calls: ScriptCall[] = [];
  let logs = '';
  return new Promise((resolve) => {
    const { bin, args } = command();
    const child = spawn(bin, args, { env: { TZ: config.timezone }, cwd: '/', stdio: ['pipe', 'pipe', 'pipe'] });
    let ended = false, buffer = '', stderr = '', open = 0;
    let think: NodeJS.Timeout | undefined;
    const finish = (ok: boolean, result: unknown, error?: string) => {
      if (ended) return;
      ended = true;
      clearTimeout(think); clearTimeout(total);
      opts.signal?.removeEventListener('abort', stop);
      child.kill('SIGKILL');
      resolve({ ok, result, logs: logs.trim(), calls, durationMs: Date.now() - started, ...(error ? { error } : {}) });
    };
    const stop = () => finish(false, null, 'Stopped.');
    const thinking = () => {
      clearTimeout(think);
      const ms = opts.thinkMs ?? THINK_MS;
      if (!open && !ended) think = setTimeout(() => finish(false, null, `The script ran for ${Math.round(ms / 1000)} seconds without calling a tool or finishing.`), ms);
    };
    const total = setTimeout(() => finish(false, null, 'The script took longer than 14 minutes.'), TOTAL_MS);
    const send = (m: unknown) => { if (!ended) child.stdin.write(`${JSON.stringify(m)}\n`); };

    const onCall = async (id: number, tool: string, argsText: string) => {
      open++; clearTimeout(think);
      const at = Date.now();
      const entry: ScriptCall = { tool, ok: false, ms: 0 };
      let value: string;
      try {
        if (calls.length >= MAX_CALLS) throw new Error(`A script may make at most ${MAX_CALLS} tool calls.`);
        calls.push(entry);
        const toolArgs = JSON.parse(argsText);
        if (!toolArgs || typeof toolArgs !== 'object' || Array.isArray(toolArgs)) throw new Error(`${tool} takes one object of arguments.`);
        const out = await opts.call(tool, toolArgs);
        const failure = failureIn(out);
        if (failure) throw new Error(failure);
        value = JSON.stringify(out) ?? 'null';
        entry.ok = true;
      } catch (e: any) { value = `${tool}: ${e?.message ?? e}`; }
      entry.ms = Date.now() - at;
      open--;
      send({ id, ok: entry.ok, value });
      thinking();
    };

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      if (ended) return;
      buffer += chunk;
      let nl: number;
      while (!ended && (nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 1);
        try {
          const m = JSON.parse(line);
          if (m.done) finish(!!m.ok, m.ok ? JSON.parse(m.value) : null, m.ok ? undefined : String(m.error));
          else if (typeof m.log === 'string') { if (logs.length < MAX_LOG) logs = `${logs}${m.log}\n`.slice(0, MAX_LOG); }
          else if (typeof m.call === 'number') void onCall(m.call, String(m.tool), String(m.args));
        } catch { finish(false, null, 'The script process sent something unreadable.'); }
      }
      if (buffer.length > MAX_LINE) finish(false, null, 'The script returned too much at once.');
    });
    child.stderr.on('data', (d) => { stderr = `${stderr}${d}`.slice(-600); });
    child.stdin.on('error', () => { /* it ended first; 'close' reports why */ });
    child.on('error', (e) => finish(false, null, `The script could not start: ${e.message}`));
    child.on('close', () => finish(false, null, `The script stopped unexpectedly.${stderr ? ` ${stderr.trim()}` : ''}`));
    if (opts.signal?.aborted) return stop();
    opts.signal?.addEventListener('abort', stop, { once: true });
    send({ code: opts.code, input: JSON.stringify(opts.input ?? {}) });
    thinking();
  });
}
