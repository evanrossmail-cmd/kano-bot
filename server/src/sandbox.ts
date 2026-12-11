import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { getAttachment, guessMime, saveAttachmentBuffer } from './attachments.js';
import { paths } from './config.js';
import type { Attachment } from './types.js';

const execFileAsync = promisify(execFile);

const MAX_OUTPUT_FILES = 6;
const MAX_OUTPUT_BYTES = 18 * 1024 * 1024;

function safeId(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80);
  if (!cleaned) throw new Error('Invalid sandbox chat ID.');
  return cleaned;
}

export function sandboxDirFor(chatId: string): {
  root: string;
  filesDir: string;
  outputsDir: string;
  stateFile: string;
} {
  const root = path.join(paths.data, 'sandboxes', safeId(chatId));
  const filesDir = path.join(root, 'files');
  const outputsDir = path.join(root, 'outputs');
  const stateFile = path.join(root, 'state.json');
  fs.mkdirSync(filesDir, { recursive: true, mode: 0o700 });
  fs.mkdirSync(outputsDir, { recursive: true, mode: 0o700 });
  if (!fs.existsSync(stateFile)) {
    fs.writeFileSync(stateFile, '{}\n', { mode: 0o600 });
  }
  return { root, filesDir, outputsDir, stateFile };
}

export function stageAttachmentsInSandbox(chatId: string, attachmentIds: string[]): { name: string; path: string; size: number }[] {
  const { filesDir } = sandboxDirFor(chatId);
  const staged: { name: string; path: string; size: number }[] = [];
  for (const rawId of attachmentIds.slice(0, 12)) {
    const id = rawId.replace(/^attachment:/, '').trim();
    const att = getAttachment(id);
    if (!att || !fs.existsSync(att.path)) continue;
    const safeName = path.basename(att.name).replace(/[\\/\0]/g, '_') || `${att.id}.bin`;
    const dest = path.join(filesDir, safeName);
    fs.copyFileSync(att.path, dest);
    staged.push({ name: safeName, path: `files/${safeName}`, size: att.size });
  }
  return staged;
}

export function listSandboxFiles(chatId: string): {
  root: string;
  files: { name: string; relPath: string; size: number; modifiedAt: number }[];
  outputs: { name: string; relPath: string; size: number; modifiedAt: number }[];
  hasState: boolean;
} {
  const { root, filesDir, outputsDir, stateFile } = sandboxDirFor(chatId);
  const scan = (dir: string, prefix: string) => {
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir)
      .filter((n) => !n.startsWith('.'))
      .map((name) => {
        const full = path.join(dir, name);
        try {
          const st = fs.statSync(full);
          if (!st.isFile()) return null;
          return { name, relPath: `${prefix}/${name}`, size: st.size, modifiedAt: st.mtimeMs };
        } catch {
          return null;
        }
      })
      .filter((x): x is NonNullable<typeof x> => !!x)
      .sort((a, b) => b.modifiedAt - a.modifiedAt);
  };
  let hasState = false;
  try {
    const raw = fs.readFileSync(stateFile, 'utf8').trim();
    hasState = raw.length > 2 && raw !== '{}';
  } catch { /* ignore */ }
  return {
    root,
    files: scan(filesDir, 'files'),
    outputs: scan(outputsDir, 'outputs'),
    hasState,
  };
}

export function resetSandbox(chatId: string): { cleared: boolean } {
  const root = path.join(paths.data, 'sandboxes', safeId(chatId));
  if (fs.existsSync(root)) {
    fs.rmSync(root, { recursive: true, force: true });
  }
  sandboxDirFor(chatId);
  return { cleared: true };
}

function snapshotOutputs(outputsDir: string): Map<string, number> {
  const map = new Map<string, number>();
  if (!fs.existsSync(outputsDir)) return map;
  for (const name of fs.readdirSync(outputsDir)) {
    if (name.startsWith('.')) continue;
    try {
      const st = fs.statSync(path.join(outputsDir, name));
      if (st.isFile()) map.set(name, st.mtimeMs);
    } catch { /* ignore */ }
  }
  return map;
}

export async function runSandboxCode(opts: {
  chatId: string;
  runtime: 'python' | 'node';
  code: string;
  attachmentIds?: string[];
  timeoutSec?: number;
}): Promise<{
  ok: boolean;
  stdout: string;
  stderr: string;
  durationMs: number;
  stagedFiles: { name: string; path: string; size: number }[];
  newAttachments: Attachment[];
  error?: string;
}> {
  const { root, outputsDir, stateFile } = sandboxDirFor(opts.chatId);
  const stagedFiles = opts.attachmentIds?.length ? stageAttachmentsInSandbox(opts.chatId, opts.attachmentIds) : [];
  const beforeOutputs = snapshotOutputs(outputsDir);

  const isNodeCjs = opts.runtime === 'node'
    && /\brequire\s*\(/.test(opts.code)
    && !/^\s*(?:import|export)\b/m.test(opts.code);
  const ext = opts.runtime === 'python' ? 'py' : isNodeCjs ? 'cjs' : 'mjs';
  const scriptFile = path.join(root, `_run.${ext}`);

  let wrappedCode = opts.code;
  if (opts.runtime === 'python') {
    // Provide clean headless matplotlib backend + convenient helper variables if matplotlib is used
    wrappedCode = `import os\nos.environ.setdefault('MPLBACKEND', 'Agg')\n` + opts.code + '\n';
  }
  fs.writeFileSync(scriptFile, wrappedCode, { mode: 0o600 });

  const bin = opts.runtime === 'python' ? (process.env.KANO_PYTHON_BIN || 'python3') : process.execPath;
  const timeoutMs = Math.max(2_000, Math.min(120_000, (opts.timeoutSec ?? 45) * 1000));
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin:/opt/homebrew/bin',
    HOME: root,
    TMPDIR: path.join(root, 'tmp'),
    MPLBACKEND: 'Agg',
    KANO_SANDBOX_DIR: root,
    KANO_FILES_DIR: path.join(root, 'files'),
    KANO_OUTPUTS_DIR: outputsDir,
    KANO_STATE_FILE: stateFile,
  };
  fs.mkdirSync(env.TMPDIR!, { recursive: true, mode: 0o700 });

  const started = Date.now();
  let ok = true;
  let stdout = '';
  let stderr = '';
  let error: string | undefined;

  try {
    const res = await execFileAsync(bin, [scriptFile], {
      cwd: root,
      env,
      timeout: timeoutMs,
      maxBuffer: 4 * 1024 * 1024,
    });
    stdout = String(res.stdout ?? '').slice(0, 32_000);
    stderr = String(res.stderr ?? '').slice(0, 8_000);
  } catch (e: any) {
    ok = false;
    stdout = String(e?.stdout ?? '').slice(0, 16_000);
    stderr = String(e?.stderr ?? e?.message ?? e).slice(0, 8_000);
    error = stderr.trim() || String(e?.message ?? 'Sandbox execution failed');
  }

  // Detect any newly created or modified files in outputs/ and save as chat attachments
  const afterOutputs = snapshotOutputs(outputsDir);
  const newAttachments: Attachment[] = [];
  for (const [name, mtime] of afterOutputs.entries()) {
    if (newAttachments.length >= MAX_OUTPUT_FILES) break;
    const prevMtime = beforeOutputs.get(name);
    if (prevMtime !== undefined && prevMtime === mtime) continue;
    const full = path.join(outputsDir, name);
    try {
      const st = fs.statSync(full);
      if (st.size === 0 || st.size > MAX_OUTPUT_BYTES) continue;
      const buf = fs.readFileSync(full);
      const att = saveAttachmentBuffer(opts.chatId, name, buf, guessMime(name));
      newAttachments.push(att);
    } catch { /* ignore */ }
  }

  return {
    ok,
    stdout: stdout.trim(),
    stderr: stderr.trim(),
    durationMs: Date.now() - started,
    stagedFiles,
    newAttachments,
    ...(error ? { error } : {}),
  };
}
