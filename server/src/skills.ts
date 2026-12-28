import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { hermes } from './hermes/cli.js';
import { hermesClient, profileDir } from './hermes/client.js';
import { readProfileConfig, refreshPrompts } from './hermes/profiles.js';
import { hub } from './lib/hub.js';
import type { Agent, SkillInfo } from './types.js';

/**
 * Skills are Hermes skills, unchanged: SKILL.md folders in the agent's profile.
 * Kanto reads their own metadata (what tools and credentials they need) and
 * switches them on or off per agent through Hermes's `skills.disabled` setting.
 */
function findSkillFiles(root: string, depth = 0, out: string[] = []): string[] {
  if (depth > 4) return out;
  let entries: fs.Dirent[] = [];
  try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (e.name.startsWith('.')) continue;
    const p = path.join(root, e.name);
    if (e.isDirectory()) findSkillFiles(p, depth + 1, out);
    else if (e.name === 'SKILL.md') out.push(p);
  }
  return out;
}

function frontmatter(file: string): Record<string, any> {
  try {
    const m = fs.readFileSync(file, 'utf8').match(/^---\s*\n([\s\S]*?)\n---/);
    const doc = m ? YAML.parse(m[1]) : null;
    return doc && typeof doc === 'object' ? doc : {};
  } catch { return {}; }
}
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.map((x) => (typeof x === 'string' ? x : x?.name ?? '')).filter(Boolean) : typeof v === 'string' ? [v] : []);

export async function listSkills(agent: Agent): Promise<SkillInfo[]> {
  const root = path.join(profileDir(agent.profile), 'skills');
  const disabled = new Set<string>(strs(readProfileConfig(agent.profile).skills?.disabled));
  const manifest = (() => { try { return fs.readFileSync(path.join(root, '.bundled_manifest'), 'utf8'); } catch { return ''; } })();
  const out: SkillInfo[] = [];
  for (const file of findSkillFiles(root)) {
    const fm = frontmatter(file);
    const name = String(fm.name ?? path.basename(path.dirname(file)));
    const h = fm.metadata?.hermes ?? {};
    const rel = path.relative(root, path.dirname(file));
    out.push({
      name, description: String(fm.description ?? '').slice(0, 300), category: String(h.category ?? rel.split(path.sep)[0] ?? ''), enabled: !disabled.has(name),
      source: manifest.includes(name) ? 'bundled' : rel.startsWith('.') ? 'installed' : fm.author === agent.name ? 'agent' : 'installed',
      requiresTools: strs(h.requires_tools), requiresToolsets: strs(h.requires_toolsets), requiresEnv: [...strs(fm.required_environment_variables), ...strs(fm.prerequisites?.env_vars)],
      platforms: strs(fm.platforms), version: fm.version ? String(fm.version) : null, path: rel,
    });
  }
  return out.sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name));
}

export function readSkill(agent: Agent, rel: string): string | null {
  const root = path.join(profileDir(agent.profile), 'skills');
  const file = path.resolve(root, rel, 'SKILL.md');
  if (!file.startsWith(root + path.sep)) return null;
  try { return fs.readFileSync(file, 'utf8'); } catch { return null; }
}

export async function setSkillEnabled(agent: Agent, name: string, enabled: boolean): Promise<void> {
  if (!/^[A-Za-z0-9._-]{1,80}$/.test(name)) throw new Error('invalid skill name');
  const disabled = new Set<string>(strs(readProfileConfig(agent.profile).skills?.disabled));
  if (enabled) disabled.delete(name); else disabled.add(name);
  const r = await hermes(['config', 'set', 'skills.disabled', JSON.stringify([...disabled].sort())], { profile: agent.profile, timeoutMs: 30_000 });
  if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim().slice(-300) || 'Hermes refused the change.');
  await refreshPrompts(agent.profile); // open chats list the skills they started with
  hub.emit({ type: 'changed', what: 'skills', agentId: agent.id });
}

/** Search Hermes's skills hub. Output is Hermes's own listing. */
export async function searchHub(agent: Agent, query: string): Promise<string> {
  const r = await hermes(['skills', 'search', query.slice(0, 80)], { profile: agent.profile, timeoutMs: 45_000 });
  return (r.stdout || r.stderr).replace(/\x1b\[[0-9;]*m/g, '').trim().slice(0, 8000);
}
/** Install a skill from the hub into one agent's profile. Runs third-party instructions: the UI asks the owner to confirm. */
export async function installSkill(agent: Agent, ref: string): Promise<{ ok: boolean; output: string }> {
  if (!/^[A-Za-z0-9._/@:-]{1,160}$/.test(ref)) return { ok: false, output: 'That does not look like a skill reference.' };
  const r = await hermes(['skills', 'install', ref, '--yes'], { profile: agent.profile, timeoutMs: 180_000 });
  if (r.code === 0) await refreshPrompts(agent.profile);
  hub.emit({ type: 'changed', what: 'skills', agentId: agent.id });
  return { ok: r.code === 0, output: (r.stdout || r.stderr).replace(/\x1b\[[0-9;]*m/g, '').trim().slice(-3000) };
}

/** Tool groups Hermes offers this agent, with whether each is switched on. */
export const listToolsets = (agent: Agent) => hermesClient(agent.profile).toolsets();
