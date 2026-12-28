import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { paths } from './config.js';
import { db, now } from './db.js';
import { hub } from './lib/hub.js';
import { newId } from './lib/ids.js';
import type { Agent, CustomToolRecord, CustomToolRisk, CustomToolRuntime } from './types.js';
import { resolveOwnerSecretRef, useSecret } from './vault.js';

const execFileAsync = promisify(execFile);

const NAME_RE = /^[a-z][a-z0-9_]{1,48}$/;
const RUNTIMES: CustomToolRuntime[] = ['node', 'python'];
const RISKS: CustomToolRisk[] = ['read', 'internal', 'external-send'];

function toolsDir(): string {
  const dir = path.join(paths.data, 'custom-tools');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

function scriptPathFor(id: string, runtime: CustomToolRuntime): string {
  return path.join(toolsDir(), `${id}.${runtime === 'python' ? 'py' : 'mjs'}`);
}

const toRecord = (r: any): CustomToolRecord => ({
  id: r.id,
  name: r.name,
  description: r.description ?? '',
  runtime: (RUNTIMES.includes(r.runtime) ? r.runtime : 'node') as CustomToolRuntime,
  code: r.code ?? '',
  inputSchema: (() => { try { return JSON.parse(r.input_schema_json || '{"type":"object","properties":{}}'); } catch { return { type: 'object', properties: {} }; } })(),
  risk: (RISKS.includes(r.risk) ? r.risk : 'internal') as CustomToolRisk,
  secretNames: (() => { try { return JSON.parse(r.secret_names_json || '[]'); } catch { return []; } })(),
  enabled: Boolean(r.enabled),
  agentIds: (() => { try { return JSON.parse(r.agent_ids_json || '[]'); } catch { return []; } })(),
  runCount: Number(r.run_count ?? 0),
  lastStatus: (['untested', 'ok', 'error'].includes(r.last_status) ? r.last_status : 'untested') as CustomToolRecord['lastStatus'],
  lastError: r.last_error ?? null,
  lastRunAt: r.last_run_at ?? null,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

const emitForge = () => hub.emit({ type: 'changed', what: 'custom_tools' });

export function listCustomTools(agentId?: string): CustomToolRecord[] {
  const all = (db.prepare('SELECT * FROM custom_tools ORDER BY updated_at DESC').all() as any[]).map(toRecord);
  if (!agentId) return all;
  return all.filter((t) => t.enabled && (t.agentIds.length === 0 || t.agentIds.includes(agentId)));
}

export function getCustomTool(idOrName: string): CustomToolRecord | null {
  const row = db.prepare('SELECT * FROM custom_tools WHERE id=? OR name=?').get(idOrName, idOrName);
  return row ? toRecord(row) : null;
}

export function createCustomTool(input: {
  name: string;
  description: string;
  runtime?: CustomToolRuntime;
  code: string;
  inputSchema?: Record<string, unknown>;
  risk?: CustomToolRisk;
  secretNames?: string[];
  enabled?: boolean;
  agentIds?: string[];
}): CustomToolRecord {
  const name = input.name.trim().toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '');
  if (!NAME_RE.test(name)) {
    throw new Error('Tool name must be snake_case (2-49 lowercase letters, digits, or underscores, starting with a letter).');
  }
  const code = String(input.code ?? '').trim();
  if (!code) throw new Error('Tool source code is required.');
  if (code.length > 64_000) throw new Error('Tool source code cannot exceed 64 KB.');

  const runtime: CustomToolRuntime = input.runtime === 'python' ? 'python' : 'node';
  const risk: CustomToolRisk = RISKS.includes(input.risk as any) ? (input.risk as CustomToolRisk) : 'internal';
  const inputSchema = input.inputSchema && typeof input.inputSchema === 'object'
    ? input.inputSchema
    : { type: 'object', properties: {} };
  const secretNames = (input.secretNames ?? []).map((s) => String(s).trim()).filter(Boolean).slice(0, 12);
  const agentIds = (input.agentIds ?? []).map((s) => String(s).trim()).filter(Boolean);

  const existing = db.prepare('SELECT id FROM custom_tools WHERE name=?').get(name) as { id: string } | undefined;
  if (existing) throw new Error(`A custom tool named "${name}" already exists.`);

  const id = newId('ct');
  const ts = now();
  db.prepare(
    `INSERT INTO custom_tools(id,name,description,runtime,code,input_schema_json,risk,secret_names_json,enabled,agent_ids_json,created_at,updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    id,
    name,
    (input.description ?? '').trim().slice(0, 500),
    runtime,
    code,
    JSON.stringify(inputSchema),
    risk,
    JSON.stringify(secretNames),
    input.enabled === false ? 0 : 1,
    JSON.stringify(agentIds),
    ts,
    ts,
  );

  fs.writeFileSync(scriptPathFor(id, runtime), code + '\n', { mode: 0o600 });
  emitForge();
  return getCustomTool(id)!;
}

export function updateCustomTool(id: string, patch: Partial<{
  description: string;
  runtime: CustomToolRuntime;
  code: string;
  inputSchema: Record<string, unknown>;
  risk: CustomToolRisk;
  secretNames: string[];
  enabled: boolean;
  agentIds: string[];
}>): CustomToolRecord | null {
  const cur = getCustomTool(id);
  if (!cur) return null;

  const runtime: CustomToolRuntime = patch.runtime && RUNTIMES.includes(patch.runtime) ? patch.runtime : cur.runtime;
  const code = patch.code !== undefined ? String(patch.code).trim() : cur.code;
  if (!code) throw new Error('Tool source code cannot be empty.');
  const risk: CustomToolRisk = patch.risk && RISKS.includes(patch.risk) ? patch.risk : cur.risk;
  const next = {
    description: patch.description !== undefined ? patch.description.trim().slice(0, 500) : cur.description,
    runtime,
    code,
    inputSchema: patch.inputSchema !== undefined ? patch.inputSchema : cur.inputSchema,
    risk,
    secretNames: patch.secretNames !== undefined ? patch.secretNames.map((s) => s.trim()).filter(Boolean).slice(0, 12) : cur.secretNames,
    enabled: patch.enabled !== undefined ? patch.enabled : cur.enabled,
    agentIds: patch.agentIds !== undefined ? patch.agentIds.map((s) => s.trim()).filter(Boolean) : cur.agentIds,
  };

  db.prepare(
    `UPDATE custom_tools SET description=?, runtime=?, code=?, input_schema_json=?, risk=?, secret_names_json=?, enabled=?, agent_ids_json=?, updated_at=? WHERE id=?`,
  ).run(
    next.description,
    next.runtime,
    next.code,
    JSON.stringify(next.inputSchema),
    next.risk,
    JSON.stringify(next.secretNames),
    next.enabled ? 1 : 0,
    JSON.stringify(next.agentIds),
    now(),
    cur.id,
  );

  if (runtime !== cur.runtime) {
    try { fs.unlinkSync(scriptPathFor(cur.id, cur.runtime)); } catch { /* ignore */ }
  }
  fs.writeFileSync(scriptPathFor(cur.id, next.runtime), next.code + '\n', { mode: 0o600 });
  emitForge();
  return getCustomTool(cur.id);
}

export function deleteCustomTool(idOrName: string) {
  const cur = getCustomTool(idOrName);
  if (!cur) return;
  db.prepare('DELETE FROM custom_tools WHERE id=?').run(cur.id);
  try { fs.unlinkSync(scriptPathFor(cur.id, cur.runtime)); } catch { /* ignore */ }
  emitForge();
}

function scrubSecrets(text: string, secretValues: string[]): string {
  let out = text;
  for (const v of secretValues) {
    if (v && v.length >= 4) out = out.split(v).join('[REDACTED]');
  }
  return out;
}

export async function runCustomTool(
  idOrName: string,
  args: Record<string, unknown> = {},
  agent?: Pick<Agent, 'id'>,
  timeoutMs = 30_000,
): Promise<{ ok: boolean; output: unknown; stdout: string; stderr: string; durationMs: number; error?: string }> {
  const tool = getCustomTool(idOrName);
  if (!tool) throw new Error(`Custom tool "${idOrName}" not found.`);
  if (!tool.enabled && agent) throw new Error(`Custom tool "${tool.name}" is disabled.`);
  if (agent && tool.agentIds.length > 0 && !tool.agentIds.includes(agent.id)) {
    throw new Error(`Custom tool "${tool.name}" is not granted to this agent.`);
  }

  const file = scriptPathFor(tool.id, tool.runtime);
  if (!fs.existsSync(file)) {
    fs.writeFileSync(file, tool.code + '\n', { mode: 0o600 });
  }

  // Resolve requested Vault secrets safely
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin:/opt/homebrew/bin',
    HOME: process.env.HOME ?? '',
    TMPDIR: process.env.TMPDIR ?? '/tmp',
    KANO_TOOL_NAME: tool.name,
    KANO_TOOL_ARGS: JSON.stringify(args ?? {}),
  };
  const secretValues: string[] = [];
  for (const secName of tool.secretNames) {
    const envKey = 'KANO_SECRET_' + secName.toUpperCase().replace(/[^A-Z0-9]+/g, '_');
    if (agent) {
      const resolved = await useSecret(agent, secName);
      if (!resolved.ok) throw new Error(resolved.error);
      env[envKey] = resolved.value;
      secretValues.push(resolved.value);
    } else {
      const resolved = await resolveOwnerSecretRef(`vault:${secName}`);
      if (resolved.ok) {
        env[envKey] = resolved.value;
        secretValues.push(resolved.value);
      }
    }
  }

  const bin = tool.runtime === 'python' ? (process.env.KANO_PYTHON_BIN || 'python3') : process.execPath;
  const started = Date.now();
  try {
    const child = execFileAsync(bin, [file], {
      env,
      timeout: Math.max(1000, Math.min(60_000, timeoutMs)),
      maxBuffer: 2 * 1024 * 1024,
      cwd: toolsDir(),
    });
    if (child.child.stdin) {
      child.child.stdin.on('error', () => { /* the tool ended without reading its input */ });
      child.child.stdin.write(JSON.stringify(args ?? {}));
      child.child.stdin.end();
    }
    const { stdout, stderr } = await child;
    const cleanOut = scrubSecrets(String(stdout ?? '').trim(), secretValues).slice(0, 24_000);
    const cleanErr = scrubSecrets(String(stderr ?? '').trim(), secretValues).slice(0, 6_000);
    let parsed: unknown = cleanOut;
    if (cleanOut) {
      try { parsed = JSON.parse(cleanOut); } catch { /* keep raw string */ }
    }
    const ts = now();
    db.prepare('UPDATE custom_tools SET run_count=run_count+1, last_status=?, last_error=NULL, last_run_at=?, updated_at=? WHERE id=?')
      .run('ok', ts, ts, tool.id);
    emitForge();
    return { ok: true, output: parsed, stdout: cleanOut, stderr: cleanErr, durationMs: Date.now() - started };
  } catch (e: any) {
    const cleanOut = scrubSecrets(String(e?.stdout ?? '').trim(), secretValues).slice(0, 8_000);
    const cleanErr = scrubSecrets(String(e?.stderr ?? e?.message ?? e).trim(), secretValues).slice(0, 4_000);
    const ts = now();
    db.prepare('UPDATE custom_tools SET run_count=run_count+1, last_status=?, last_error=?, last_run_at=?, updated_at=? WHERE id=?')
      .run('error', cleanErr.slice(0, 400), ts, ts, tool.id);
    emitForge();
    return { ok: false, output: null, stdout: cleanOut, stderr: cleanErr, durationMs: Date.now() - started, error: cleanErr };
  }
}
