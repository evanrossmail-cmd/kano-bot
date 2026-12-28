import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { eventTriggerService, fileKind, serviceKey, serviceMark, toolMarkTarget, watcherSiteHost } from '../../web/src/lib/serviceMarks.ts';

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

test('tool calls, approvals, watchers, triggers and attachments resolve cleanly without false positives', () => {
  assert.deepEqual(toolMarkTarget('gmail_send_email'), { kind: 'service', id: 'gmail' });
  assert.deepEqual(toolMarkTarget('mcp_linear_create_issue'), { kind: 'service', id: 'linear' });
  assert.deepEqual(toolMarkTarget('app_action', { toolkit: 'slack', action: 'post_message' }), { kind: 'service', id: 'slack' });
  assert.deepEqual(toolMarkTarget('mcp_unknown_ping'), { kind: 'category', category: 'mcp' });
  assert.deepEqual(toolMarkTarget('terminal'), { kind: 'category', category: 'terminal' });
  assert.deepEqual(toolMarkTarget('web_search'), { kind: 'category', category: 'search' });
  for (const [name, category] of [['list_tasks', 'task'], ['task_update', 'task'], ['mac_reminders_list', 'calendar'], ['list_routines', 'schedule'], ['run_code', 'code'],
    ['computer_screenshot', 'mac'], ['browser_screenshot', 'browser'], ['computer_shell', 'terminal'], ['list_agents', 'delegate'], ['apps_run', 'mcp'], ['process', 'terminal'], ['feed_post', 'search']]) {
    assert.deepEqual(toolMarkTarget(name), { kind: 'category', category }, name);
  }
  assert.deepEqual(toolMarkTarget('your_mac_click'), { kind: 'category', category: 'mac' });
  assert.deepEqual(toolMarkTarget('x_position', undefined, 'approval'), { kind: 'category', category: 'approval' });

  assert.equal(watcherSiteHost('web', 'https://github.com/owner/repo/releases'), 'github.com');
  assert.equal(watcherSiteHost('web', 'https://intranet.example/status'), undefined);
  assert.equal(watcherSiteHost('folder', '~/Downloads'), undefined);

  assert.equal(eventTriggerService('webhook', 'github', {}), 'github');
  assert.equal(eventTriggerService('webhook', 'generic', {}), undefined);
  assert.equal(eventTriggerService('composio_event', undefined, { source: 'gmail_new_email' }), 'gmail');
  assert.equal(eventTriggerService('composio_event', undefined, {}), 'composio');
  assert.equal(eventTriggerService('vault_change', undefined, {}), undefined);

  assert.equal(fileKind('report.pdf'), 'pdf');
  assert.equal(fileKind('budget.xlsx'), 'spreadsheet');
  assert.equal(fileKind('main.swift'), 'code');
  assert.equal(fileKind('notes.md'), 'markdown');
  assert.equal(fileKind('archive.tar.gz'), 'archive');
  assert.equal(fileKind('Landing', 'text/html', 'page'), 'web');
  assert.equal(fileKind('clip.m4a', 'audio/mp4'), 'audio');
});
