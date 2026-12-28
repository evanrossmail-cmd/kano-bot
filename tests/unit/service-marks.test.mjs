import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { serviceKey, serviceMark } from '../../web/src/lib/serviceMarks.ts';

const folder = new URL('../../assets/Brands/', import.meta.url);
const catalogue = JSON.parse(readFileSync(new URL('marks.json', folder), 'utf8'));

test('the shared logo catalogue has unique names and hosts and a square PNG for every service', () => {
  const names = new Set(), hosts = new Set();
  const files = readdirSync(folder).filter((name) => name.endsWith('.png')).sort();
  assert.deepEqual(files, Object.keys(catalogue).map((id) => id + '.png').sort());
  for (const [id, entry] of Object.entries(catalogue)) {
    assert.match(id, /^[a-z0-9]+$/);
    for (const alias of [id, ...entry.aliases ?? []]) {
      const key = serviceKey(alias);
      assert.ok(!names.has(key), 'ambiguous alias ' + alias);
      names.add(key);
      assert.deepEqual(serviceMark(alias), { name: id, template: !!entry.template });
    }
    for (const host of entry.hosts ?? []) {
      assert.ok(!hosts.has(host), 'ambiguous site ' + host);
      hosts.add(host);
      assert.equal(serviceMark(host, 'site')?.name, id);
    }
    const png = readFileSync(new URL(id + '.png', folder));
    assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', id);
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [96, 96], id);
  }
});

test('provider choices, platform services, featured connectors and named MCP presets have artwork', () => {
  for (const id of ['antigravity', 'anthropic', 'openai', 'openai-codex', 'google', 'gemini', 'openrouter', 'xai', 'xai-oauth',
    'nous', 'deepseek', 'groq', 'mistral', 'together', 'fireworks', 'perplexity', 'minimax-oauth', 'qwen-oauth']) {
    assert.ok(serviceMark(id, 'provider'), id);
  }
  for (const id of ['orgo', 'composio', 'honcho', 'agentmail', 'openai', 'xai', 'gmail', 'googlecalendar', 'googledrive',
    'notion', 'slack', 'github', 'googlesheets', 'outlook', 'PostgreSQL', 'Linear', 'Brave Search']) {
    assert.ok(serviceMark(id), id);
  }
  assert.equal(serviceMark('Google Calendar')?.name, 'googlecalendar');
  assert.equal(serviceMark('OPENAI_API', 'provider')?.name, 'openai');
  assert.equal(serviceMark('Google', 'provider')?.name, 'gemini');
  assert.equal(serviceMark('Google')?.name, 'google');
  assert.equal(serviceMark('GOOGLE_API_KEY', 'key')?.name, 'gemini');
  assert.equal(serviceMark('OPENAI_API_KEY', 'key')?.name, 'openai');
  assert.equal(serviceMark('OPENAI_API_KEY_BACKUP', 'key'), undefined);
});

test('only recognized hostnames match a saved site, and unrecognized services keep a neutral icon', () => {
  assert.equal(serviceMark('.WWW.GITHUB.COM', 'site')?.name, 'github');
  assert.equal(serviceMark('mail.google.com', 'site')?.name, 'gmail');
  for (const host of ['github', 'github.com.example.org', 'notgithub.com', 'intranet.example', 'github.com/login', 'github.com@host']) {
    assert.equal(serviceMark(host, 'site'), undefined);
  }
  for (const id of ['custom', 'auto', 'unknown', 'github.com', '__proto__', '', undefined]) {
    assert.equal(serviceMark(id, 'provider'), undefined);
  }
});
