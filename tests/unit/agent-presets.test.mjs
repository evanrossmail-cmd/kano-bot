import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

// Its own home, so installing a handbook never touches the real profiles.
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'kano-specialists-'));
process.env.KANO_HOME = home;
process.env.KANO_TEST_MODE = '1';
test.after(() => fs.rmSync(home, { recursive: true, force: true }));

const { AGENT_PRESETS, PRESET_GROUPS, combinedDescription, combinedRole, combinedStarters, handbookSkill, presetById, presetForRole, presetsByIds } = await import('../../server/src/presets.ts');
const { BASE_TOOLSETS, LOCAL_TOOLSETS, OPTIONAL_TOOLSETS } = await import('../../server/src/agents.ts');
const { defaultSoul, presetSoulSection, readSoul, writeSoul } = await import('../../server/src/hermes/profiles.ts');
const { folderHash, forgetSpecialists, handbookText, presetsOf, syncSpecialists } = await import('../../server/src/specialists.ts');
const { profileDir } = await import('../../server/src/hermes/client.ts');
const { getSetting, setSetting } = await import('../../server/src/db.ts');
const { AGENT_COLORS, AVATAR_SHAPES } = await import('../../server/src/types.ts');

const REPO = path.resolve(import.meta.dirname, '..', '..');
const source = (id, ...rest) => path.join(REPO, 'specialists', id, ...rest);

test('presets have unique ids and roles, and only known toolsets, characters and groups', () => {
  assert.equal(new Set(AGENT_PRESETS.map((p) => p.id)).size, AGENT_PRESETS.length);
  assert.equal(new Set(AGENT_PRESETS.map((p) => p.role.toLowerCase())).size, AGENT_PRESETS.length);
  assert.equal(new Set(AGENT_PRESETS.map((p) => `${p.avatarShape} ${p.avatarColor}`)).size, AGENT_PRESETS.length, 'every specialist has its own character');
  const known = new Set([...BASE_TOOLSETS, ...OPTIONAL_TOOLSETS]);
  for (const p of AGENT_PRESETS) {
    for (const t of p.extraToolsets) assert.ok(known.has(t), `${p.id}: unknown toolset ${t}`);
    // Local shell/file tools follow the execution scope, never the preset's own list.
    for (const t of LOCAL_TOOLSETS) assert.ok(!p.extraToolsets.includes(t), `${p.id}: ${t} must come from execTarget`);
    assert.ok(AVATAR_SHAPES.includes(p.avatarShape), `${p.id}: shape ${p.avatarShape}`);
    assert.ok(AGENT_COLORS.includes(p.avatarColor), `${p.id}: colour ${p.avatarColor}`);
    assert.ok(p.role.length <= 80 && p.description.length <= 600, `${p.id}: too long for the form`);
    assert.equal(p.goodAt.length, 3, p.id);
    if (p.id !== 'assistant') assert.equal(p.starters.length, 4, p.id);
    for (const s of p.starters) assert.ok(s.length <= 48, `${p.id}: "${s}" is too long for a button`);
  }
  // The pickers draw one block per group, so a preset must never fall between them.
  assert.deepEqual([...new Set(AGENT_PRESETS.map((p) => p.group))], [...PRESET_GROUPS]);
});

test('the coder preset runs locally and its habits land in the soul', () => {
  const coder = presetById('coder');
  assert.equal(coder?.execTarget, 'local');
  assert.equal(presetForRole('  coder '), coder);
  assert.equal(presetForRole('Main assistant'), null);
  const soul = defaultSoul('Bob', 'Coder', '', 'Alex');
  assert.match(soul, /## As a coder/);
  for (const h of coder.habits) assert.ok(soul.includes(`- ${h}`));
  assert.match(soul, /`kano-coder` skill/);
  assert.equal(presetSoulSection(presetForRole('Travel agent')), '');
  assert.doesNotMatch(defaultSoul('Ann', 'Travel agent', '', 'Alex'), /## As a/);
  assert.match(presetSoulSection(presetById('3d-printing')), /^## As a 3D printing expert\n/);
  assert.match(presetSoulSection(presetById('electronics')), /^## As an electronics and drones expert\n/);
});

test('every handbook is a valid skill, and only points to files and tools that exist', () => {
  const registry = ['tools-browser', 'tools-computer', 'tools-context', 'tools-core', 'tools-devices', 'tools-files', 'tools-forge', 'tools-macos', 'tools-mcp', 'tools-playbooks', 'tools-present', 'tools-proactive', 'tools-research', 'tools-routines', 'tools-sandbox', 'tools-secrets', 'tools-settings', 'tools-watchers', 'tools-your-mac']
    .map((f) => fs.readFileSync(path.join(REPO, 'server/src/bridge', `${f}.ts`), 'utf8')).join('\n');
  const kano = new Set([...registry.matchAll(/^\s*name:\s*'([a-z_]+)'/gm)].map((m) => m[1]));
  const hermes = new Set(['skill_view', 'web_search', 'web_extract']);
  const notTools = new Set(['skill_dir', 'attachment_ids', 'price_below', 'media_report']);
  for (const p of AGENT_PRESETS) {
    if (!p.handbook) { assert.ok(!fs.existsSync(source(p.id)), `${p.id} has a folder but no handbook flag`); continue; }
    const text = fs.readFileSync(source(p.id, 'SKILL.md'), 'utf8');
    assert.equal(text.match(/^name: (.+)$/m)?.[1], handbookSkill(p));
    const description = text.match(/^description: "(.+)"$/m)?.[1] ?? '';
    assert.ok(description && description.length <= 60, `${p.id}: Hermes cuts a description over 60 characters (${description.length})`);
    const all = [text, ...['references'].flatMap((d) => (fs.existsSync(source(p.id, d)) ? fs.readdirSync(source(p.id, d)).map((f) => fs.readFileSync(source(p.id, d, f), 'utf8')) : []))].join('\n');
    for (const [, file] of all.matchAll(/((?:references|templates|scripts)\/[\w.-]+\.\w+)/g)) assert.ok(fs.existsSync(source(p.id, file)), `${p.id} points to ${file}`);
    for (const [, name] of all.matchAll(/`([a-z]+(?:_[a-z]+)+)[`(]/g)) assert.ok(kano.has(name) || hermes.has(name) || notTools.has(name), `${p.id} names a tool that does not exist: ${name}`);
  }
  const folders = fs.readdirSync(path.join(REPO, 'specialists')).filter((f) => !f.startsWith('.'));
  assert.deepEqual(folders.sort(), AGENT_PRESETS.filter((p) => p.handbook).map((p) => p.id).sort());
});

/** An agent row with a profile on disk, as provisioning leaves it. */
let n = 0;
function agent(role, specialists = '') {
  const r = { id: `agt_${++n}`, profile: `kanotest${n}`, role, specialists };
  fs.mkdirSync(path.join(profileDir(r.profile), 'skills'), { recursive: true });
  writeSoul(r.profile, defaultSoul('Test', role, '', 'Alex', presetsOf(r)));
  return r;
}
const skill = (r, id, ...rest) => path.join(profileDir(r.profile), 'skills', 'specialist', `kano-${id}`, ...rest);

test('a specialist gets its handbook with shared templates as real files', () => {
  const r = agent('Language tutor');
  syncSpecialists(r);
  assert.ok(fs.lstatSync(skill(r, 'language-tutor', 'templates/flashcards.html')).isFile());
  assert.equal(folderHash(skill(r, 'language-tutor')), folderHash(source('language-tutor')));
  assert.match(handbookText({ ...r, specialists: ['language-tutor'] }), /# Language tutor/);
  assert.doesNotMatch(handbookText({ ...r, specialists: ['language-tutor'] }), /^---/m);
  assert.equal(handbookText({ ...r, specialists: [] }), '');
});

test('a newer handbook replaces an untouched one, and never one that was edited', () => {
  const r = agent('Coder');
  syncSpecialists(r);
  // Pretend an older version was installed: what is on disk is exactly what Kanto last wrote.
  const file = skill(r, 'coder', 'SKILL.md');
  fs.writeFileSync(file, 'old version');
  const [state] = getSetting(`specialists:${r.id}`, []);
  setSetting(`specialists:${r.id}`, [{ ...state, handbook: folderHash(skill(r, 'coder')) }]);
  fs.mkdirSync(skill(r, 'coder', '__pycache__')); // left by running a script; not an edit
  syncSpecialists(r);
  assert.match(fs.readFileSync(file, 'utf8'), /# Coder/);
  fs.appendFileSync(file, '\nThe agent learned this.');
  syncSpecialists(r);
  syncSpecialists(r, { restore: true });
  assert.match(fs.readFileSync(file, 'utf8'), /The agent learned this\./);
});

test('a handbook or habits the owner deleted stay deleted until the specialist is applied again', () => {
  const r = agent('Chef');
  syncSpecialists(r);
  fs.rmSync(skill(r, 'chef'), { recursive: true });
  writeSoul(r.profile, '# Test\n\nJust be nice.');
  syncSpecialists(r);
  assert.ok(!fs.existsSync(skill(r, 'chef')));
  assert.doesNotMatch(readSoul(r.profile), /## As a chef/);
  syncSpecialists(r, { restore: true });
  assert.ok(fs.existsSync(skill(r, 'chef', 'SKILL.md')));
  assert.match(readSoul(r.profile), /Just be nice\.\n\n## As a chef\n/);
});

test('changing specialist swaps the habits and handbook and keeps what the owner wrote', () => {
  const r = agent('My helper', 'teacher');
  writeSoul(r.profile, `${readSoul(r.profile)}\n## My notes\n- Call me Boss, it costs $1.\n`);
  syncSpecialists(r);
  r.specialists = 'video-editor';
  syncSpecialists(r, { restore: true });
  let soul = readSoul(r.profile);
  assert.doesNotMatch(soul, /As a teacher/);
  assert.match(soul, /## As a video editor/);
  assert.match(soul, /Call me Boss, it costs \$1\./);
  assert.ok(!fs.existsSync(skill(r, 'teacher')) && fs.existsSync(skill(r, 'video-editor', 'scripts/tighten.py')));
  r.specialists = 'none';
  syncSpecialists(r);
  soul = readSoul(r.profile);
  assert.doesNotMatch(soul, /## As a/);
  assert.match(soul, /## My notes/);
  assert.ok(!fs.existsSync(skill(r, 'video-editor')));
  assert.equal(getSetting(`specialists:${r.id}`, null), null);
});

test('an agent with the first version of the coder habits is upgraded in place, once', () => {
  const r = agent('Coder', 'none');
  r.specialists = '';
  const first = '## As a coder\n- Read the code before changing it, and keep changes in the project you were asked to work on.\n- Run what you build: execute it, run the tests, and report the real output. Do not stop at a plan or a stub.\n- When a command fails, read the error and try a fix or a different approach before reporting a blocker.\n- Use git in the workspace: small commits with clear messages, so any change can be undone.';
  writeSoul(r.profile, `# Bob\n\nMine.\n\n${first}\n\n## After\nKept.\n`);
  setSetting(`presetHabits:${r.id}`, 'coder');
  syncSpecialists(r);
  const soul = readSoul(r.profile);
  assert.equal(soul.match(/## As a coder/g).length, 1);
  assert.match(soul, /kano-coder/);
  assert.match(soul, /## After\nKept\./);
  assert.equal(getSetting(`presetHabits:${r.id}`, ''), '');
  forgetSpecialists(r.id);
  assert.equal(getSetting(`specialists:${r.id}`, null), null);
});

test('the specialists are the stored ones, then the role, and "none" beats the role', () => {
  const ids = (r) => presetsOf(r).map((p) => p.id);
  assert.deepEqual(ids({ specialists: 'teacher', role: 'homework helper' }), ['teacher']);
  assert.deepEqual(ids({ specialists: 'video-editor,teacher', role: 'Coder' }), ['video-editor', 'teacher']);
  assert.deepEqual(ids({ specialists: '', role: 'Coder' }), ['coder']);
  assert.deepEqual(ids({ specialists: 'none', role: 'Coder' }), []);
  assert.deepEqual(ids({ specialists: '', role: 'good listener' }), []);
  assert.deepEqual(presetsByIds(['chef', 'wizard', 'coder', 'chef']).map((p) => p.id), ['chef', 'coder']);
  assert.deepEqual(presetsByIds('chef'), []);
});

test('several specialists share one role, purpose and set of first questions, within what the fields hold', () => {
  const some = presetsByIds(['coder', 'teacher', 'video-editor']);
  assert.equal(combinedRole(some), 'Coder, Teacher, Video editor');
  const [a, b, c] = some.map((p) => p.starters);
  assert.deepEqual(combinedStarters(some), [a[0], b[0], c[0], a[1]]);
  assert.deepEqual(combinedStarters(presetsByIds(['coder'])), a);
  assert.deepEqual(combinedStarters(presetsByIds(['assistant', 'coder'])), a);
  assert.deepEqual([combinedRole([]), combinedDescription([]), combinedStarters([])], ['', '', []]);
  assert.ok(combinedRole(AGENT_PRESETS).length <= 80 && combinedDescription(AGENT_PRESETS).length <= 600);
  for (const r of combinedRole(AGENT_PRESETS).split(', ')) assert.ok(presetForRole(r), `"${r}" was cut short`);
  // Hermes cuts a persona at 20,000 characters, so even an agent with every specialist has to fit, with room to spare.
  const soul = defaultSoul('Everything', combinedRole(AGENT_PRESETS), combinedDescription(AGENT_PRESETS), 'Alex', AGENT_PRESETS);
  assert.ok(soul.length < 16_000, `${soul.length} characters`);
});

test('one agent can hold several specialists, and adding or removing one leaves the others alone', () => {
  const r = agent('Coder');
  syncSpecialists(r);
  assert.doesNotMatch(readSoul(r.profile), /## Your specialisms/);
  writeSoul(r.profile, `${readSoul(r.profile)}\n## My notes\nKept.\n`);
  fs.appendFileSync(skill(r, 'coder', 'SKILL.md'), '\nThe agent learned this.');

  r.specialists = 'coder,teacher,3d-printing';
  assert.equal(syncSpecialists(r, { restore: true }), true);
  let soul = readSoul(r.profile);
  for (const h of ['## As a coder', '## As a teacher', '## As a 3D printing expert', '## Your specialisms', '## My notes']) assert.equal(soul.split('\n').filter((l) => l === h).length, 1, h);
  assert.match(fs.readFileSync(skill(r, 'coder', 'SKILL.md'), 'utf8'), /The agent learned this\./);
  assert.ok(fs.existsSync(skill(r, 'teacher', 'SKILL.md')) && fs.existsSync(skill(r, '3d-printing', 'scripts/mesh_check.py')));
  const books = handbookText({ ...r, specialists: ['coder', 'teacher'] });
  assert.match(books, /# Coder[\s\S]*The agent learned this\.[\s\S]*# Teacher/);
  assert.doesNotMatch(books, /# 3D printing/);
  assert.equal(syncSpecialists(r), false, 'nothing changes on the next start');

  r.specialists = 'teacher,coder';
  syncSpecialists(r);
  assert.ok(!fs.existsSync(skill(r, '3d-printing')));
  assert.doesNotMatch(readSoul(r.profile), /3D printing/);

  r.specialists = 'teacher';
  syncSpecialists(r, { restore: true });
  soul = readSoul(r.profile);
  assert.match(soul, /## As a teacher/);
  assert.doesNotMatch(soul, /## As a coder|## Your specialisms/);
  assert.match(soul, /## My notes\nKept\./);
  assert.ok(fs.existsSync(skill(r, 'coder', 'SKILL.md')), 'a handbook the agent improved is not thrown away');
});

test('a new agent with several specialists starts with all of them, once each', () => {
  const r = agent('Coder, Teacher', 'coder,teacher');
  const made = readSoul(r.profile);
  syncSpecialists(r, { restore: true });
  assert.equal(readSoul(r.profile), made);
  assert.equal(made.match(/^## As a /gm).length, 2);
  assert.equal(made.match(/^## Your specialisms$/gm).length, 1);
  r.specialists = 'none';
  syncSpecialists(r);
  assert.doesNotMatch(readSoul(r.profile), /## As a |## Your specialisms/);
});

const python = spawnSync('python3', ['-c', 'pass']).status === 0;
const run = (args, opts = {}) => spawnSync('python3', args, { encoding: 'utf8', env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' }, ...opts });

test('the mesh checker measures a closed cube, and reports a hole and a part that is too big', { skip: !python }, () => {
  // A 20 mm cube as ASCII STL.
  const v = (i) => [(i & 1) * 20, ((i >> 1) & 1) * 20, ((i >> 2) & 1) * 20];
  const faces = [[0, 2, 1], [1, 2, 3], [4, 5, 6], [5, 7, 6], [0, 1, 4], [1, 5, 4], [2, 6, 3], [3, 6, 7], [0, 4, 2], [2, 4, 6], [1, 3, 5], [3, 7, 5]];
  const stl = (list) => `solid cube\n${list.map((f) => `facet normal 0 0 0\nouter loop\n${f.map((i) => `vertex ${v(i).join(' ')}`).join('\n')}\nendloop\nendfacet`).join('\n')}\nendsolid`;
  const whole = path.join(home, 'cube.stl'), broken = path.join(home, 'open.stl');
  fs.writeFileSync(whole, stl(faces));
  fs.writeFileSync(broken, stl(faces.slice(1)));
  const r = run([source('3d-printing', 'scripts/mesh_check.py'), whole, broken, '--bed', '180x180x10', '--json']);
  assert.equal(r.status, 0, r.stderr);
  const [a, b] = JSON.parse(r.stdout);
  assert.deepEqual([a.size_mm, a.volume_cm3, a.closed_mesh, a.bed_contact_mm2, a.overhang_percent], [[20, 20, 20], 8, true, 400, 0]);
  assert.equal(a.fits_bed, false);
  assert.equal(b.closed_mesh, false);
  assert.equal(b.open_edges, 3);
});

test('the silence trimmer keeps speech, a little breath and the whole length', { skip: !python }, () => {
  const r = run(['-c', `
import sys; sys.path.insert(0, ${JSON.stringify(source('video-editor', 'scripts'))})
from tighten import keep_list, timecode
from media_report import exact
print([(round(a, 2), round(b, 2)) for a, b in keep_list([2, 6], [4, 9], 10, 0.1)])
print(keep_list([], [], 10, 0.1), keep_list([0], [10], 10, 0.1), [(round(a, 2), round(b, 2)) for a, b in keep_list([0, 8], [1], 10, 0.1)])
print(exact(29.97), exact(25.0), exact(23.976), timecode(3601.5, 30000 / 1001))
`]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.stdout.trim().split('\n'), ['[(0.0, 2.1), (3.9, 6.1), (8.9, 10)]', '[(0.0, 10)] [] [(0.9, 8.1)]', '30000/1001 25/1 24000/1001 00:59:57:27']);
});

test('the MIDI writer makes a file with the right notes, tempo and length', { skip: !python }, () => {
  const out = path.join(home, 'idea.mid');
  const r = run(['-c', `
import sys; sys.path.insert(0, ${JSON.stringify(source('music-producer', 'scripts'))})
from midi import *
assert [pitch(n) for n in ("C4", "Bb3", "F#3")] == [60, 58, 54]
assert chord_notes("Am7") == [57, 60, 64, 67] and chord_notes("C/E", 4)[0] == 52
s = Song(120); s.track("Chords"); s.chord("Am7", 0, 4); s.drums(); s.hit("kick", 0); s.save(${JSON.stringify(out)})
`]);
  assert.equal(r.status, 0, r.stderr);
  const b = fs.readFileSync(out);
  assert.equal(b.toString('latin1', 0, 4), 'MThd');
  assert.equal(b.readUInt16BE(10), 3); // tempo, chords, drums
  assert.ok(b.includes(Buffer.from([0xff, 0x51, 0x03, 0x07, 0xa1, 0x20])), '120 beats a minute');
});
