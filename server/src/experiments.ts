import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { clip } from './activity.js';
import { getAgent } from './agents.js';
import { createChat } from './chats.js';
import { db, now } from './db.js';
import { workspaceDir } from './hermes/profiles.js';
import { OWNER, recordChange } from './history.js';
import { hub } from './lib/hub.js';
import { newId } from './lib/ids.js';
import { log } from './lib/log.js';
import { getProject, listProjects } from './links.js';
import { notify } from './notifications.js';
import { getRunRow, onRunFinished, startRun, stopRun } from './runs.js';
import type { Experiment, ExperimentVariant } from './types.js';

/**
 * Experiments: try a few approaches to a code or UI change, each in its own git
 * worktree and branch, then compare them on things that were actually measured.
 *
 *   - Nothing touches the project's own working tree until you pick a winner.
 *   - Evidence is limited to what Kanto itself observed: the diff size from git,
 *     the exit code, duration and output of the check command, and the tokens
 *     the run used. There are no invented scores and no "usability" claims.
 *   - Merging is your decision, and is refused if the project moved on since the
 *     experiment started or has uncommitted changes.
 *   - Bounded by a variant count, a time limit and a token limit; cancellable.
 */
const changed = () => hub.emit({ type: 'changed', what: 'experiments' });
const toExp = (r: any): Experiment => ({
  id: r.id, projectId: r.project_id, agentId: r.agent_id, title: r.title, goal: r.goal, checkCommand: r.check_command, status: r.status, limits: JSON.parse(r.limits),
  variants: JSON.parse(r.variants), chosenVariantId: r.chosen_variant_id, mergedAt: r.merged_at, mergeNote: r.merge_note, baseBranch: r.base_branch, baseCommit: r.base_commit, createdAt: r.created_at, updatedAt: r.updated_at,
});
export const listExperiments = (): Experiment[] => (db.prepare('SELECT * FROM experiments ORDER BY created_at DESC LIMIT 100').all() as any[]).map(toExp);
export const getExperiment = (id: string): Experiment | null => { const r = db.prepare('SELECT * FROM experiments WHERE id=?').get(id) as any; return r ? toExp(r) : null; };

function save(e: Experiment) {
  db.prepare('UPDATE experiments SET status=?, variants=?, chosen_variant_id=?, merged_at=?, merge_note=?, base_branch=?, base_commit=?, check_command=?, limits=?, updated_at=? WHERE id=?')
    .run(e.status, JSON.stringify(e.variants), e.chosenVariantId, e.mergedAt, e.mergeNote, e.baseBranch, e.baseCommit, e.checkCommand, JSON.stringify(e.limits), now(), e.id);
  changed();
}

const run = (cmd: string, args: string[], cwd: string, timeoutMs = 60_000) =>
  new Promise<{ code: number; out: string; err: string; ms: number }>((resolve) => {
    const t0 = Date.now();
    execFile(cmd, args, { cwd, timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024, env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: process.env.HOME ?? '', LANG: 'en_GB.UTF-8', GIT_TERMINAL_PROMPT: '0', CI: '1' } }, (err, stdout, stderr) =>
      resolve({ code: err ? (typeof (err as any).code === 'number' ? (err as any).code : (err as any).killed ? 124 : 1) : 0, out: String(stdout), err: String(stderr), ms: Date.now() - t0 }));
  });
const git = (cwd: string, ...args: string[]) => run('git', args, cwd);

export function proposeExperiment(p: { projectName: string; agentId: string; title: string; goal: string; approaches: { label: string; approach: string }[]; checkCommand: string | null }): { ok: true; experiment: Experiment } | { ok: false; error: string } {
  const want = p.projectName.trim().toLowerCase();
  const project = listProjects().find((x) => x.id === p.projectName || x.name.toLowerCase() === want) ?? listProjects().find((x) => x.name.toLowerCase().includes(want));
  if (!project) return { ok: false, error: `There is no project called "${p.projectName}". The owner adds projects (and the folder of their git repository) under Related → Projects.` };
  if (!project.repoPath) return { ok: false, error: `The project "${project.name}" has no local git repository registered, so there is nothing to branch from. The owner can set it under Related → Projects.` };
  const id = newId('exp');
  const variants: ExperimentVariant[] = p.approaches.slice(0, 4).map((a, i) => ({
    id: newId('var'), label: a.label.trim().slice(0, 40) || `Option ${i + 1}`, approach: a.approach, branch: null, workdir: null, status: 'pending', runId: null, chatId: null,
    measurements: [], diffStat: null, checkExitCode: null, checkOutputTail: null, error: null, tokens: 0, startedAt: null, endedAt: null,
  }));
  db.prepare('INSERT INTO experiments(id,project_id,agent_id,title,goal,check_command,status,limits,variants,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
    .run(id, project.id, p.agentId, p.title.trim().slice(0, 120), p.goal.slice(0, 1000), p.checkCommand?.trim() || null, 'draft', JSON.stringify({ maxVariants: 4, maxMinutes: 20, maxTokens: 400_000 }), JSON.stringify(variants), now(), now());
  changed();
  return { ok: true, experiment: getExperiment(id)! };
}

export function updateExperiment(id: string, p: { checkCommand?: string | null; limits?: Partial<Experiment['limits']> }): Experiment | null {
  const e = getExperiment(id);
  if (!e || e.status !== 'draft') return e;
  if (p.checkCommand !== undefined) e.checkCommand = p.checkCommand?.trim() || null;
  if (p.limits) e.limits = { maxVariants: Math.min(4, Math.max(2, p.limits.maxVariants ?? e.limits.maxVariants)), maxMinutes: Math.min(120, Math.max(2, p.limits.maxMinutes ?? e.limits.maxMinutes)), maxTokens: Math.min(5_000_000, Math.max(10_000, p.limits.maxTokens ?? e.limits.maxTokens)) };
  save(e);
  return e;
}

const timers = new Map<string, NodeJS.Timeout>();
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 24) || 'v';

/** The owner starts a proposed experiment. Creates one isolated worktree per variant and runs the agent in each. */
export async function startExperiment(id: string): Promise<{ ok: true; experiment: Experiment } | { ok: false; error: string }> {
  // It stays a draft until every copy exists, which takes a while: a second press must not start it twice.
  if (starting.has(id)) return { ok: false, error: 'This experiment is already starting.' };
  starting.add(id);
  try { return await prepareExperiment(id); } finally { starting.delete(id); }
}
const starting = new Set<string>();

async function prepareExperiment(id: string): ReturnType<typeof startExperiment> {
  const e = getExperiment(id);
  if (!e) return { ok: false, error: 'Experiment not found.' };
  if (e.status !== 'draft') return { ok: false, error: `This experiment is already ${e.status}.` };
  const agent = getAgent(e.agentId);
  const project = getProject(e.projectId);
  if (!agent || !project?.repoPath) return { ok: false, error: 'The agent or project for this experiment no longer exists.' };
  if (agent.execTarget !== 'local' && agent.execTarget !== 'host') return { ok: false, error: `${agent.name} does not have local execution, which code experiments need. Grant it in the agent's settings (it is limited to the agent's workspace folder), or run the experiment with another agent.` };
  const repo = project.repoPath;
  if (!fs.existsSync(path.join(repo, '.git'))) return { ok: false, error: `${repo} is not a git repository.` };
  const head = await git(repo, 'rev-parse', 'HEAD');
  if (head.code !== 0) return { ok: false, error: `Could not read the repository: ${clip(head.err, 200)}` };
  e.baseCommit = head.out.trim();
  e.baseBranch = (await git(repo, 'rev-parse', '--abbrev-ref', 'HEAD')).out.trim() || null;
  e.variants = e.variants.slice(0, e.limits.maxVariants);
  const root = path.join(workspaceDir(agent.profile), 'experiments', e.id);
  fs.mkdirSync(root, { recursive: true });
  // Create all worktrees first so no run can finish before the experiment row and all runIds are persisted.
  for (let i = 0; i < e.variants.length; i++) {
    const v = e.variants[i];
    const tag = `${slug(v.label)}-${i + 1}`;
    v.branch = `kano/exp-${e.id.slice(4, 12)}-${tag}`;
    v.workdir = path.join(root, tag);
    const wt = await git(repo, 'worktree', 'add', '-b', v.branch, v.workdir, e.baseCommit);
    if (wt.code !== 0) { v.status = 'failed'; v.error = `Could not create an isolated copy: ${clip(wt.err.trim(), 300)}`; }
  }
  for (const v of e.variants) {
    if (v.status === 'failed' || !v.workdir) continue;
    const chat = createChat(agent.id, 'experiment', `${e.title} · ${v.label}`);
    v.chatId = chat.id;
    const r = startRun({
      agentId: agent.id, chatId: chat.id, origin: 'experiment', from: { kind: 'system', id: e.id, name: 'Experiment' },
      display: `Variant "${v.label}": ${v.approach}`,
      input: [
        `You are implementing ONE variant of an experiment. Other variants are being built separately; do not try to cover them.`,
        `Goal: ${e.goal}`, `Your approach ("${v.label}"): ${v.approach}`,
        `Work only inside this folder, which is an isolated git worktree on its own branch: ${v.workdir}`,
        'Do not change anything outside it, do not push, and do not merge. When the change is complete, commit it there with a clear message (git add -A && git commit).',
        e.checkCommand ? `It will be measured afterwards by running: ${e.checkCommand}` : 'There is no automated check; keep the change small and coherent.',
        'Finish with two or three sentences on what you changed and anything that is not done.',
      ].join('\n'),
    });
    v.runId = r.id; v.status = 'running'; v.startedAt = now();
  }
  e.status = e.variants.some((v) => v.status === 'running') ? 'running' : 'failed';
  save(e);
  if (e.status === 'running') armExperimentTimer(e.id, e.limits.maxMinutes * 60_000, e.limits.maxMinutes);
  return { ok: true, experiment: e };
}

function armExperimentTimer(expId: string, delayMs: number, maxMinutes: number) {
  const prev = timers.get(expId);
  if (prev) clearTimeout(prev);
  const t = setTimeout(() => {
    timers.delete(expId);
    void cancelExperiment(expId, `Time limit of ${maxMinutes} minutes reached`);
  }, Math.max(1000, delayMs));
  t.unref?.();
  timers.set(expId, t);
}

function saveVariant(expId: string, v: ExperimentVariant): Experiment | null {
  const fresh = getExperiment(expId);
  if (!fresh || fresh.status !== 'running') return null;
  fresh.variants = fresh.variants.map((x) => (x.id === v.id ? v : x));
  save(fresh);
  return fresh;
}

async function measure(e: Experiment, v: ExperimentVariant) {
  if (!v.workdir || !e.baseCommit) return;
  v.status = 'measuring';
  if (!saveVariant(e.id, v)) return;
  // Anything left uncommitted is still part of the variant: commit it so the branch holds the whole result.
  const dirty = await git(v.workdir, 'status', '--porcelain');
  if (dirty.out.trim()) {
    await git(v.workdir, 'add', '-A');
    await git(v.workdir, '-c', 'user.name=Kanto Bot', '-c', 'user.email=kanobot@localhost', 'commit', '-m', `Experiment variant "${v.label}": uncommitted work`);
  }
  const stat = await git(v.workdir, 'diff', '--shortstat', `${e.baseCommit}..HEAD`);
  const m = stat.out.match(/(\d+) files? changed(?:, (\d+) insertions?\(\+\))?(?:, (\d+) deletions?\(-\))?/);
  v.diffStat = m ? { files: +m[1], insertions: +(m[2] ?? 0), deletions: +(m[3] ?? 0) } : { files: 0, insertions: 0, deletions: 0 };
  v.measurements = [
    { name: 'Files changed', value: v.diffStat.files, unit: 'files', how: 'git diff --shortstat against the starting commit' },
    { name: 'Lines added', value: v.diffStat.insertions, unit: 'lines', how: 'git diff --shortstat against the starting commit' },
    { name: 'Lines removed', value: v.diffStat.deletions, unit: 'lines', how: 'git diff --shortstat against the starting commit' },
    { name: 'Tokens used', value: v.tokens, unit: 'tokens', how: 'input + output tokens Hermes recorded for this variant\'s run' },
  ];
  if (v.startedAt && v.endedAt) v.measurements.push({ name: 'Agent working time', value: Math.round((v.endedAt - v.startedAt) / 1000), unit: 's', how: 'wall-clock time of the run' });
  if (e.checkCommand) {
    const c = await run('/bin/sh', ['-c', e.checkCommand], v.workdir, 10 * 60_000);
    v.checkExitCode = c.code;
    v.checkOutputTail = clip((c.out + (c.err ? `\n${c.err}` : '')).trim().slice(-1500), 1500);
    v.measurements.push({ name: 'Check result', value: c.code === 0 ? 'passed' : c.code === 124 ? 'timed out' : `failed (exit ${c.code})`, unit: '', how: `exit code of \`${e.checkCommand}\` run in the variant's folder` });
    v.measurements.push({ name: 'Check duration', value: Math.round(c.ms / 100) / 10, unit: 's', how: `wall-clock time of \`${e.checkCommand}\` (one run; not a benchmark)` });
  }
  v.status = 'done';
}

onRunFinished.push((r) => {
  if (r.origin !== 'experiment') return;
  const row = db.prepare("SELECT * FROM experiments WHERE status='running' AND variants LIKE ?").get(`%${r.id}%`) as any;
  if (!row) return;
  void (async () => {
    const e = toExp(row);
    const v = e.variants.find((x) => x.runId === r.id);
    if (!v) return;
    v.endedAt = now();
    v.tokens = (r.input_tokens ?? 0) + (r.output_tokens ?? 0);
    if (r.status === 'completed') { try { await measure(e, v); } catch (err: any) { v.status = 'failed'; v.error = String(err?.message ?? err); } }
    else { v.status = r.status === 'cancelled' ? 'cancelled' : 'failed'; v.error = r.error ?? `Run ${r.status}`; }
    // Re-read: other variants may have finished while this one was being measured.
    const fresh = getExperiment(e.id);
    if (!fresh || fresh.status !== 'running') return;
    fresh.variants = fresh.variants.map((x) => (x.id === v.id ? v : x));
    const spent = fresh.variants.reduce((n, x) => n + x.tokens, 0);
    if (spent > fresh.limits.maxTokens && fresh.variants.some((x) => x.status === 'running')) { save(fresh); await cancelExperiment(fresh.id, `Token limit of ${fresh.limits.maxTokens.toLocaleString('en-GB')} reached`); return; }
    if (!fresh.variants.some((x) => ['running', 'measuring', 'pending'].includes(x.status))) {
      fresh.status = fresh.variants.some((x) => x.status === 'done') ? 'ready' : 'failed';
      const t = timers.get(fresh.id); if (t) { clearTimeout(t); timers.delete(fresh.id); }
      notify({ kind: 'done', text: fresh.status === 'ready' ? `Experiment "${fresh.title}" is ready to compare.` : `Experiment "${fresh.title}" produced no usable variant.`, agentId: fresh.agentId });
    }
    save(fresh);
  })().catch((err) => log.warn('experiments', String(err)));
});

export async function cancelExperiment(id: string, reason = 'Cancelled by you'): Promise<Experiment | null> {
  const e = getExperiment(id);
  if (!e || !['running', 'draft'].includes(e.status)) return e;
  const t = timers.get(id); if (t) { clearTimeout(t); timers.delete(id); }
  e.status = 'cancelled';
  e.mergeNote = reason;
  for (const v of e.variants) if (v.status === 'running' || v.status === 'pending' || v.status === 'measuring') { v.status = 'cancelled'; v.error = reason; }
  save(e);
  for (const v of e.variants) if (v.runId && ['queued', 'running', 'waiting'].includes(getRunRow(v.runId)?.status)) await stopRun(v.runId, reason);
  return getExperiment(id);
}

/** The unified diff of one variant against the starting commit, for review before choosing. */
export async function variantDiff(id: string, variantId: string): Promise<string | null> {
  const e = getExperiment(id);
  const v = e?.variants.find((x) => x.id === variantId);
  if (!e?.baseCommit || !v?.workdir || !fs.existsSync(v.workdir)) return null;
  return clip((await git(v.workdir, 'diff', `${e.baseCommit}..HEAD`)).out, 200_000);
}

/** Merge the variant the owner chose. Refused unless the project is exactly where the experiment started and clean. */
export async function mergeExperiment(id: string, variantId: string): Promise<{ ok: true; experiment: Experiment } | { ok: false; error: string }> {
  const e = getExperiment(id);
  const v = e?.variants.find((x) => x.id === variantId);
  if (!e || !v) return { ok: false, error: 'Experiment or variant not found.' };
  if (e.status !== 'ready') return { ok: false, error: `This experiment is ${e.status}; only a finished, unmerged experiment can be merged.` };
  if (v.status !== 'done' || !v.branch) return { ok: false, error: 'That variant did not finish, so there is nothing to merge.' };
  const project = getProject(e.projectId);
  if (!project?.repoPath) return { ok: false, error: 'The project no longer has a repository registered.' };
  const repo = project.repoPath;
  const head = (await git(repo, 'rev-parse', 'HEAD')).out.trim();
  if (head !== e.baseCommit) return { ok: false, error: `The project has new commits since this experiment started (it was at ${e.baseCommit?.slice(0, 8)}, it is now at ${head.slice(0, 8)}). Nothing was merged. Merge the branch ${v.branch} yourself after reviewing, or rerun the experiment.` };
  if ((await git(repo, 'status', '--porcelain', '--untracked-files=no')).out.trim()) return { ok: false, error: 'The project has uncommitted changes. Commit or stash them first; nothing was merged.' };
  const merge = await git(repo, '-c', 'user.name=Kanto Bot', '-c', 'user.email=kanobot@localhost', 'merge', '--no-ff', '--no-edit', '-m', `Merge experiment "${e.title}" (${v.label})`, v.branch);
  if (merge.code !== 0) {
    await git(repo, 'merge', '--abort');
    return { ok: false, error: `Git could not merge cleanly, so the merge was abandoned and the project is unchanged: ${clip((merge.err || merge.out).trim(), 300)}` };
  }
  const merged = (await git(repo, 'rev-parse', 'HEAD')).out.trim();
  e.status = 'merged'; e.chosenVariantId = v.id; e.mergedAt = now(); e.mergeNote = `Merged ${v.branch} into ${e.baseBranch ?? 'the current branch'} as ${merged.slice(0, 8)}`;
  save(e);
  recordChange({ actor: OWNER, targetType: 'file', targetId: e.id, targetLabel: `${project.name}: merged experiment "${e.title}" (${v.label})`, action: 'update', reason: 'You chose this variant', before: e.baseCommit, after: merged, restorable: false, restoreNote: `To undo, run in ${repo}: git revert -m 1 ${merged.slice(0, 12)}` });
  return { ok: true, experiment: e };
}

/** Remove an experiment's worktrees and unmerged branches. */
export async function deleteExperiment(id: string) {
  const e = getExperiment(id);
  if (!e) return;
  if (e.status === 'running') await cancelExperiment(id);
  const repo = getProject(e.projectId)?.repoPath;
  for (const v of e.variants) {
    if (repo && v.workdir && fs.existsSync(v.workdir)) await git(repo, 'worktree', 'remove', '--force', v.workdir);
    if (repo && v.branch && v.id !== e.chosenVariantId) await git(repo, 'branch', '-D', v.branch);
  }
  db.prepare('DELETE FROM experiments WHERE id=?').run(id);
  changed();
}

/** After a restart: experiments whose runs ended while Kanto was down are settled by the run recovery; ones with no live run are closed. */
export function recoverExperiments() {
  for (const e of listExperiments().filter((x) => x.status === 'running')) {
    const going = (v: ExperimentVariant) => !!v.runId && ['queued', 'running', 'waiting'].includes(getRunRow(v.runId)?.status);
    // Those still going settle themselves when their run ends; nothing else will come of the others.
    for (const v of e.variants) if ((v.status === 'running' || v.status === 'measuring') && !going(v)) { v.status = 'failed'; v.error = 'Kanto Bot restarted before this variant was measured.'; }
    if (!e.variants.some(going)) {
      e.status = e.variants.some((v) => v.status === 'done') ? 'ready' : 'failed';
      save(e);
    } else {
      save(e);
      const started = e.variants.map((v) => v.startedAt).filter((x): x is number => x != null).sort((a, b) => a - b)[0] ?? e.createdAt;
      const remaining = e.limits.maxMinutes * 60_000 - (now() - started);
      armExperimentTimer(e.id, remaining, e.limits.maxMinutes);
    }
  }
}
