import fs from 'node:fs';
import path from 'node:path';
import { paths } from './config.js';
import { deleteSetting, getSetting, setSetting } from './db.js';
import { profileDir } from './hermes/client.js';
import { readSoul, soulSections, writeSoul } from './hermes/profiles.js';
import { sha256 } from './lib/ids.js';
import { log } from './lib/log.js';
import { handbookSkill, presetById, presetForRole, presetsByIds, type AgentPreset } from './presets.js';

/**
 * An agent can be set up as one or more specialists (presets.ts). Each puts two things in its Hermes profile:
 *
 *   - a short "As a <role>" section in SOUL.md: the habits, which are in every conversation
 *   - its handbook, a skill folder copied from /specialists/<id>: the depth, loaded only when needed
 *
 * With several, one more section tells the agent to follow only the one a request needs.
 *
 * Both belong to the agent once they are there: the owner can edit them, and an agent may improve its own
 * skills. So Kanto remembers exactly what it wrote and only updates or removes what is still unchanged.
 */
interface Installed { id: string; section: string; handbook: string | null }

const SOURCE = path.join(paths.repo, 'specialists');
const settingKey = (agentId: string) => `specialists:${agentId}`;
const sourceDir = (p: AgentPreset) => path.join(SOURCE, p.id);
const installedDir = (profile: string, p: AgentPreset) => path.join(profileDir(profile), 'skills', 'specialist', handbookSkill(p));

/** Before handbooks existed, these three presets wrote this section and recorded only the preset id. */
const FIRST_SECTIONS: Record<string, string> = {
  coder: [
    '## As a coder',
    '- Read the code before changing it, and keep changes in the project you were asked to work on.',
    '- Run what you build: execute it, run the tests, and report the real output. Do not stop at a plan or a stub.',
    '- When a command fails, read the error and try a fix or a different approach before reporting a blocker.',
    '- Use git in the workspace: small commits with clear messages, so any change can be undone.',
  ].join('\n'),
  researcher: [
    '## As a researcher',
    '- Check several sources before concluding, and link the ones you relied on.',
    '- Separate what a source says from your own inference, and say when sources disagree.',
  ].join('\n'),
  creative: ['## As a creative', '- Offer a first draft quickly, then refine from feedback rather than asking questions up front.'].join('\n'),
};

/** What an agent row is set up as, main one first. An agent from before this was stored goes by its role, such as "Coder". */
export function presetsOf(r: { specialists?: string | null; role: string }): AgentPreset[] {
  if (r.specialists) return presetsByIds(r.specialists.split(','));
  const named = presetForRole(r.role);
  return named ? [named] : [];
}

/** Files that make up a skill. Python writes __pycache__ beside a script it runs, which is not a change to the skill. */
const isSkillFile = (name: string) => !name.startsWith('.') && name !== '__pycache__';
function listFiles(dir: string, rel = ''): string[] {
  return fs.readdirSync(path.join(dir, rel)).filter(isSkillFile).sort().flatMap((name) => {
    const at = path.join(rel, name);
    return fs.statSync(path.join(dir, at)).isDirectory() ? listFiles(dir, at) : [at];
  });
}
export const folderHash = (dir: string): string => sha256(listFiles(dir).map((f) => `${f}\0${sha256(fs.readFileSync(path.join(dir, f), 'base64'))}`).join('\n'));

function copyHandbook(from: string, to: string) {
  const tmp = path.join(path.dirname(to), `.${path.basename(to)}.kano-tmp`);
  fs.rmSync(tmp, { recursive: true, force: true });
  // Follows links, so a template two specialists share is a real file in each profile.
  for (const f of listFiles(from)) {
    fs.mkdirSync(path.dirname(path.join(tmp, f)), { recursive: true, mode: 0o700 });
    fs.copyFileSync(path.join(from, f), path.join(tmp, f));
  }
  fs.rmSync(to, { recursive: true, force: true });
  fs.renameSync(tmp, to);
}

function removeHandbook(profile: string, was: Installed) {
  const preset = presetById(was.id);
  if (!preset || !was.handbook) return;
  const dir = installedDir(profile, preset);
  if (fs.existsSync(dir) && folderHash(dir) === was.handbook) fs.rmSync(dir, { recursive: true, force: true });
}

/** Returns the hash of the version Kanto last wrote, whether or not the folder still matches it. */
function syncHandbook(profile: string, preset: AgentPreset, known: string | null, restore: boolean): string | null {
  if (!preset.handbook) return null;
  if (!fs.existsSync(path.join(sourceDir(preset), 'SKILL.md'))) {
    log.warn('agents', `the ${preset.id} handbook is missing from ${SOURCE}`);
    return null;
  }
  const dest = installedDir(profile, preset);
  const latest = folderHash(sourceDir(preset));
  if (!fs.existsSync(dest)) {
    if (known && !restore) return known; // the owner removed it, or the curator archived it
  } else if (folderHash(dest) !== known) {
    return known ?? latest; // changed since Kanto wrote it: theirs now
  } else if (known === latest) return latest;
  copyHandbook(sourceDir(preset), dest);
  return latest;
}

const removeSection = (soul: string, section: string): string =>
  (section && soul.includes(section) ? `${soul.replace(section, '').replace(/\n{3,}/g, '\n\n').trimEnd()}\n` : soul);

function syncSection(soul: string, section: string, was: Installed | undefined, restore: boolean): string {
  if (was?.section && soul.includes(was.section)) return section ? soul.replace(was.section, () => section) : removeSection(soul, was.section);
  // Installed before, and not as Kanto left it: the owner edited or deleted it.
  if (!section || (was && !restore) || soul.split('\n').includes(section.split('\n')[0])) return soul;
  return `${soul.trimEnd()}\n\n${section}\n`;
}

/**
 * Bring the profile in line with the agent's specialists. Runs whenever the agent is provisioned, so a newer
 * handbook reaches existing agents after an update. `restore` puts back what the owner had removed.
 * True when it changed anything the agent reads.
 */
export function syncSpecialists(r: { id: string; profile: string; role: string; specialists?: string | null }, opts: { restore?: boolean } = {}): boolean {
  const parts = soulSections(presetsOf(r));
  let before = getSetting<Installed[]>(settingKey(r.id), []);
  const first = getSetting<string>(`presetHabits:${r.id}`, '');
  if (!before.length && first) before = [{ id: first, section: FIRST_SECTIONS[first] ?? '', handbook: null }];
  if (!parts.length && !before.length) return false;
  const old = readSoul(r.profile);
  let soul = old, changed = false;
  for (const was of before) {
    if (parts.some((p) => p.id === was.id)) continue;
    soul = removeSection(soul, was.section);
    removeHandbook(r.profile, was);
    changed = true;
  }
  const after = parts.map(({ id, text }): Installed => {
    const was = before.find((b) => b.id === id);
    if (soul) soul = syncSection(soul, text, was, !!opts.restore);
    const preset = presetById(id);
    const handbook = preset ? syncHandbook(r.profile, preset, was?.handbook ?? null, !!opts.restore) : null;
    if (handbook !== (was?.handbook ?? null)) changed = true;
    return { id, section: text, handbook };
  });
  if (soul !== old) writeSoul(r.profile, soul);
  if (after.length) setSetting(settingKey(r.id), after);
  else deleteSetting(settingKey(r.id));
  deleteSetting(`presetHabits:${r.id}`);
  return changed || soul !== old;
}

export const forgetSpecialists = (agentId: string) => { deleteSetting(settingKey(agentId)); deleteSetting(`presetHabits:${agentId}`); };

/**
 * The handbooks as text, for a runtime that has no skills of its own and may not read outside its workspace
 * (Antigravity), or '' when there are none. Reads the agent's own copies, so its improvements count.
 */
export function handbookText(r: { profile: string; specialists?: string[] }): string {
  return presetsByIds(r.specialists).flatMap((preset) => {
    const dir = installedDir(r.profile, preset);
    let text = '';
    try { text = fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8'); } catch { return []; }
    const body = text.replace(/^---\n[\s\S]*?\n---\n/, '').trim();
    return [`Your ${preset.label} handbook (the ${handbookSkill(preset)} skill), already loaded. SKILL_DIR and the files it mentions are in ${dir}; read them from there instead of with skill_view.\n\n${body}`];
  }).join('\n\n---\n\n');
}
