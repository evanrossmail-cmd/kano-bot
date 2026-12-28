import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { paths } from './config.js';

fs.mkdirSync(path.dirname(paths.db), { recursive: true, mode: 0o700 });
export const db = new Database(paths.db);
db.pragma('journal_mode = WAL');
db.pragma('synchronous = NORMAL');
db.pragma('foreign_keys = ON');
db.pragma('busy_timeout = 5000');
db.pragma('temp_store = MEMORY');
db.pragma('cache_size = -32000');
db.pragma('mmap_size = 268435456');

// better-sqlite3 parses the SQL again on every prepare(), and the server prepares inline at hundreds of
// call sites, so statements are reused by their text: about 15x faster for a simple lookup. This is safe
// because no caller changes a statement's mode (pluck/raw/expand/safeIntegers) or iterates one, either of
// which would carry over to the next user of the same SQL. Built-up SQL with varying text is bounded.
const prepareUncached = db.prepare.bind(db);
const statements = new Map<string, Database.Statement>();
(db as { prepare: (sql: string) => Database.Statement }).prepare = (sql: string) => {
  let stmt = statements.get(sql);
  if (!stmt) {
    stmt = prepareUncached(sql);
    if (statements.size >= 2000) statements.clear();
    statements.set(sql, stmt);
  }
  return stmt;
};

/**
 * Before this version changes the shape of the owner's account (sign-in methods,
 * a stable account id), an existing database is copied aside, untouched, into the
 * backups folder. SQLite writes the copy itself (VACUUM INTO); it is a complete,
 * consistent database that can simply be put back.
 */
function snapshotBeforeAccountChange() {
  const hasOwner = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='owner'").get();
  if (!hasOwner) return; // a brand new install: nothing to protect
  const cols = (db.prepare('PRAGMA table_info(owner)').all() as { name: string }[]).map((c) => c.name);
  if (cols.includes('uid') || !db.prepare('SELECT 1 FROM owner WHERE id=1').get()) return;
  fs.mkdirSync(paths.backups, { recursive: true, mode: 0o700 });
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '').replace('T', '-');
  const file = path.join(paths.backups, `kano-db-before-signin-${stamp}.db`);
  db.prepare('VACUUM INTO ?').run(file);
  fs.chmodSync(file, 0o600);
  upgradedAccount = file;
}
/** Set when this start-up upgraded an existing account: the path of the copy made first. */
export let upgradedAccount: string | null = null;
snapshotBeforeAccountChange();

/**
 * Kanto's own database holds presentation and product data. It does NOT hold the
 * model's conversation context (Hermes state.db per profile) or any secret value
 * (macOS Keychain). See docs/ARCHITECTURE.md "Who owns what".
 */
db.exec(`
CREATE TABLE IF NOT EXISTS owner (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  name TEXT NOT NULL,
  pass_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS auth_sessions (
  token_hash TEXT PRIMARY KEY,
  label TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS agents (
  id TEXT PRIMARY KEY,
  profile TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  avatar_shape TEXT NOT NULL DEFAULT 'orb',
  avatar_color TEXT NOT NULL DEFAULT 'ink',
  is_main INTEGER NOT NULL DEFAULT 0,
  pinned INTEGER NOT NULL DEFAULT 0,
  sort INTEGER NOT NULL DEFAULT 0,
  provider TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  effort TEXT NOT NULL DEFAULT 'medium',
  exec_target TEXT NOT NULL DEFAULT 'remote',
  toolsets TEXT NOT NULL DEFAULT '[]',
  voice TEXT NOT NULL DEFAULT 'eve',
  voice_speed REAL NOT NULL DEFAULT 1,
  voice_language TEXT NOT NULL DEFAULT 'auto',
  status TEXT NOT NULL DEFAULT 'provisioning',
  status_detail TEXT,
  active_chat_id TEXT,
  bridge_token_hash TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS chats (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'chat',
  title TEXT NOT NULL,
  peer_agent_id TEXT,
  member_ids TEXT NOT NULL DEFAULT '[]',
  hermes_session_id TEXT UNIQUE NOT NULL,
  archived INTEGER NOT NULL DEFAULT 0,
  unread INTEGER NOT NULL DEFAULT 0,
  next_seq INTEGER NOT NULL DEFAULT 1,
  rev INTEGER NOT NULL DEFAULT 0,
  model_override TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS chats_agent ON chats(agent_id, archived, updated_at);

CREATE TABLE IF NOT EXISTS rows (
  chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  updated_seq INTEGER NOT NULL,
  kind TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (chat_id, seq)
);
CREATE INDEX IF NOT EXISTS rows_rev ON rows(chat_id, updated_seq);

CREATE TABLE IF NOT EXISTS attachments (
  id TEXT PRIMARY KEY,
  chat_id TEXT REFERENCES chats(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  path TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY,
  hermes_run_id TEXT,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL,
  origin TEXT NOT NULL,
  status TEXT NOT NULL,
  input TEXT NOT NULL,
  input_parts TEXT,
  instructions TEXT,
  from_json TEXT,
  parent_run_id TEXT,
  root_run_id TEXT NOT NULL,
  depth INTEGER NOT NULL DEFAULT 0,
  task_id TEXT,
  queued_at INTEGER NOT NULL,
  started_at INTEGER,
  ended_at INTEGER,
  error TEXT,
  output TEXT,
  provider TEXT,
  model TEXT,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cache_read_tokens INTEGER NOT NULL DEFAULT 0,
  cache_write_tokens INTEGER NOT NULL DEFAULT 0,
  tool_calls INTEGER NOT NULL DEFAULT 0,
  last_event_seq INTEGER NOT NULL DEFAULT -1,
  message_seq INTEGER
);
CREATE INDEX IF NOT EXISTS runs_chat ON runs(chat_id, queued_at);
CREATE INDEX IF NOT EXISTS runs_status ON runs(status);
CREATE INDEX IF NOT EXISTS runs_root ON runs(root_run_id);
CREATE INDEX IF NOT EXISTS runs_session ON runs(session_id, status);

CREATE TABLE IF NOT EXISTS approvals (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  chat_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  row_seq INTEGER,
  tool TEXT NOT NULL,
  title TEXT NOT NULL,
  detail TEXT NOT NULL,
  payload TEXT NOT NULL DEFAULT 'null',
  payload_hash TEXT,
  facets TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  hermes_prompt_id TEXT,
  hermes_generation INTEGER,
  consumed INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  resolved_at INTEGER
);
CREATE INDEX IF NOT EXISTS approvals_status ON approvals(status);

CREATE TABLE IF NOT EXISTS rules (
  id TEXT PRIMARY KEY,
  agent_id TEXT,
  tool TEXT NOT NULL,
  match TEXT,
  effect TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'owner',
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS facts (
  id TEXT PRIMARY KEY,
  text TEXT NOT NULL,
  scope TEXT NOT NULL,
  agent_id TEXT,
  project_id TEXT,
  basis TEXT NOT NULL,
  source TEXT NOT NULL,
  honcho_id TEXT,
  honcho_state TEXT NOT NULL DEFAULT 'off',
  files_state TEXT NOT NULL DEFAULT 'pending',
  sync_error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);
CREATE INDEX IF NOT EXISTS facts_scope ON facts(scope, agent_id);

CREATE TABLE IF NOT EXISTS connection_grants (
  toolkit TEXT NOT NULL,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  PRIMARY KEY (toolkit, agent_id)
);

CREATE TABLE IF NOT EXISTS secrets (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  service TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL DEFAULT 'password',
  username TEXT,
  keychain_account TEXT UNIQUE NOT NULL,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER
);
CREATE TABLE IF NOT EXISTS secret_grants (
  secret_id TEXT NOT NULL REFERENCES secrets(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  tool TEXT NOT NULL DEFAULT '*',
  PRIMARY KEY (secret_id, agent_id, tool)
);

CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  chat_id TEXT,
  goal_id TEXT,
  title TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  state TEXT NOT NULL DEFAULT 'working',
  progress REAL,
  run_id TEXT,
  rev INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS routine_scripts (
  agent_id TEXT NOT NULL, routine_id TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1,
  code TEXT, prompt_hash TEXT, saved_at INTEGER,
  runs INTEGER NOT NULL DEFAULT 0, last_run_at INTEGER, last_ok INTEGER, last_error TEXT, last_calls INTEGER,
  PRIMARY KEY (agent_id, routine_id)
);
CREATE TABLE IF NOT EXISTS routine_runs_seen (
  agent_id TEXT NOT NULL,
  job_id TEXT NOT NULL,
  run_key TEXT NOT NULL,
  seen_at INTEGER NOT NULL,
  PRIMARY KEY (agent_id, job_id, run_key)
);

CREATE TABLE IF NOT EXISTS goals (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL DEFAULT 'personal',
  status TEXT NOT NULL DEFAULT 'active',
  agent_id TEXT,
  next_steps TEXT NOT NULL DEFAULT '[]',
  rev INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS feed_topics (
  id TEXT PRIMARY KEY,
  topic TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  frequency TEXT NOT NULL DEFAULT 'daily',
  muted INTEGER NOT NULL DEFAULT 0,
  routine_id TEXT,
  last_run_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS feed_items (
  id TEXT PRIMARY KEY,
  topic_id TEXT,
  agent_id TEXT,
  kind TEXT NOT NULL DEFAULT 'finding',
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  url TEXT,
  source TEXT,
  published_at INTEGER,
  fetched_at INTEGER NOT NULL,
  read INTEGER NOT NULL DEFAULT 0,
  saved INTEGER NOT NULL DEFAULT 0,
  dedupe_key TEXT UNIQUE
);

CREATE TABLE IF NOT EXISTS documents (
  id TEXT PRIMARY KEY,
  agent_id TEXT,
  title TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'page',
  mime TEXT NOT NULL DEFAULT 'text/markdown',
  version INTEGER NOT NULL DEFAULT 1,
  size INTEGER NOT NULL DEFAULT 0,
  updated_by TEXT NOT NULL DEFAULT 'owner',
  deleted_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS document_versions (
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  content TEXT NOT NULL,
  actor TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  run_id TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (document_id, version)
);

CREATE TABLE IF NOT EXISTS changes (
  id TEXT PRIMARY KEY,
  at INTEGER NOT NULL,
  actor_kind TEXT NOT NULL,
  actor_id TEXT,
  actor_name TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  target_label TEXT NOT NULL,
  action TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  run_id TEXT,
  chat_id TEXT,
  before TEXT,
  after TEXT,
  rev_before INTEGER,
  rev_after INTEGER,
  restorable INTEGER NOT NULL DEFAULT 0,
  restore_note TEXT,
  undone_at INTEGER
);
CREATE INDEX IF NOT EXISTS changes_at ON changes(at);
CREATE INDEX IF NOT EXISTS changes_target ON changes(target_type, target_id);

CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  repo_path TEXT,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS decisions (
  id TEXT PRIMARY KEY,
  project_id TEXT,
  title TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  chat_id TEXT,
  decided_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS links (
  id TEXT PRIMARY KEY,
  from_type TEXT NOT NULL,
  from_id TEXT NOT NULL,
  to_type TEXT NOT NULL,
  to_id TEXT NOT NULL,
  relation TEXT NOT NULL DEFAULT 'related',
  reason TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'confirmed',
  created_at INTEGER NOT NULL,
  UNIQUE (from_type, from_id, to_type, to_id, relation)
);

CREATE TABLE IF NOT EXISTS experiments (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  title TEXT NOT NULL,
  goal TEXT NOT NULL,
  check_command TEXT,
  status TEXT NOT NULL DEFAULT 'draft',
  limits TEXT NOT NULL,
  variants TEXT NOT NULL DEFAULT '[]',
  chosen_variant_id TEXT,
  merged_at INTEGER,
  merge_note TEXT,
  base_branch TEXT,
  base_commit TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS usage_events (
  id TEXT PRIMARY KEY,
  at INTEGER NOT NULL,
  kind TEXT NOT NULL,
  agent_id TEXT,
  chat_id TEXT,
  run_id TEXT,
  task_label TEXT,
  provider TEXT,
  model TEXT,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cache_read_tokens INTEGER NOT NULL DEFAULT 0,
  cache_write_tokens INTEGER NOT NULL DEFAULT 0,
  seconds REAL NOT NULL DEFAULT 0,
  cost_usd REAL,
  cost_basis TEXT NOT NULL DEFAULT 'unavailable',
  meta TEXT
);
CREATE INDEX IF NOT EXISTS usage_at ON usage_events(at);

CREATE TABLE IF NOT EXISTS budgets (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL DEFAULT 'all',
  agent_id TEXT,
  period TEXT NOT NULL DEFAULT 'month',
  limit_usd REAL NOT NULL,
  warn_at REAL NOT NULL DEFAULT 0.8,
  action TEXT NOT NULL DEFAULT 'warn',
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS computer (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  orgo_id TEXT,
  status TEXT NOT NULL DEFAULT 'absent',
  error TEXT,
  running_since INTEGER,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS screens (
  agent_id TEXT PRIMARY KEY,
  screen_id TEXT NOT NULL,
  last_used_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS takeovers (
  screen_id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL,
  since INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  text TEXT NOT NULL,
  agent_id TEXT,
  chat_id TEXT,
  read INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS email_drafts (
  id TEXT PRIMARY KEY,
  chat_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  row_seq INTEGER,
  run_id TEXT,
  connection TEXT,
  draft TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  payload_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft',
  approved_hash TEXT,
  send_key TEXT UNIQUE,
  provider_message_id TEXT,
  error TEXT,
  sent_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS agent_requests (
  id TEXT PRIMARY KEY,
  from_agent_id TEXT NOT NULL,
  to_agent_id TEXT NOT NULL,
  team_chat_id TEXT NOT NULL,
  from_run_id TEXT,
  to_run_id TEXT,
  root_run_id TEXT NOT NULL,
  depth INTEGER NOT NULL,
  request TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'running',
  answer TEXT,
  created_at INTEGER NOT NULL,
  ended_at INTEGER
);

CREATE TABLE IF NOT EXISTS identities (
  provider TEXT NOT NULL,
  subject TEXT NOT NULL,
  email TEXT,
  name TEXT,
  linked_at INTEGER NOT NULL,
  last_used_at INTEGER,
  PRIMARY KEY (provider, subject)
);

CREATE TABLE IF NOT EXISTS connect_attempts (
  id TEXT PRIMARY KEY,
  toolkit TEXT NOT NULL,
  connected_account_id TEXT,
  owner_uid TEXT NOT NULL,
  session_hash TEXT NOT NULL,
  agent_id TEXT,
  chat_id TEXT,
  seq INTEGER,
  status TEXT NOT NULL DEFAULT 'pending',
  detail TEXT,
  created_at INTEGER NOT NULL,
  settled_at INTEGER
);

CREATE VIRTUAL TABLE IF NOT EXISTS rows_fts USING fts5(text, chat_id UNINDEXED, seq UNINDEXED, tokenize = 'porter unicode61');

CREATE TABLE IF NOT EXISTS brain_entities (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '[]',
  aliases TEXT NOT NULL DEFAULT '[]',
  vault_path TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS brain_entities_kind ON brain_entities(kind, updated_at);

CREATE TABLE IF NOT EXISTS mcp_tokens (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  token_hash TEXT UNIQUE NOT NULL,
  token_prefix TEXT NOT NULL,
  scope TEXT NOT NULL DEFAULT 'read_write',
  last_used_at INTEGER,
  request_count INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  revoked_at INTEGER
);

CREATE VIRTUAL TABLE IF NOT EXISTS brain_fts USING fts5(
  title,
  body,
  tags,
  node_id UNINDEXED,
  node_type UNINDEXED,
  tokenize = 'porter unicode61'
);

CREATE INDEX IF NOT EXISTS auth_sessions_expires ON auth_sessions(expires_at);
CREATE INDEX IF NOT EXISTS chats_peer ON chats(peer_agent_id);
CREATE INDEX IF NOT EXISTS runs_agent_status ON runs(agent_id, status);
CREATE INDEX IF NOT EXISTS runs_agent_queued ON runs(agent_id, queued_at);
CREATE INDEX IF NOT EXISTS approvals_prompt ON approvals(hermes_prompt_id);
CREATE INDEX IF NOT EXISTS approvals_run_status ON approvals(run_id, status);
CREATE INDEX IF NOT EXISTS approvals_agent_tool ON approvals(agent_id, tool, payload_hash, status);
CREATE INDEX IF NOT EXISTS facts_active_updated ON facts(deleted_at, updated_at);
CREATE INDEX IF NOT EXISTS facts_honcho_state ON facts(honcho_state);
CREATE INDEX IF NOT EXISTS tasks_goal ON tasks(goal_id);
CREATE INDEX IF NOT EXISTS tasks_agent_updated ON tasks(agent_id, updated_at);
CREATE INDEX IF NOT EXISTS feed_items_topic_fetched ON feed_items(topic_id, fetched_at);
CREATE INDEX IF NOT EXISTS feed_items_fetched ON feed_items(fetched_at);
CREATE INDEX IF NOT EXISTS links_from ON links(from_type, from_id);
CREATE INDEX IF NOT EXISTS links_to ON links(to_type, to_id);
CREATE INDEX IF NOT EXISTS experiments_status ON experiments(status);
CREATE INDEX IF NOT EXISTS usage_at_agent ON usage_events(at, agent_id);
CREATE INDEX IF NOT EXISTS notifications_chat_read ON notifications(chat_id, read);
CREATE INDEX IF NOT EXISTS notifications_created ON notifications(created_at);
CREATE INDEX IF NOT EXISTS email_drafts_status ON email_drafts(status);
CREATE INDEX IF NOT EXISTS agent_requests_root ON agent_requests(root_run_id);
CREATE INDEX IF NOT EXISTS agent_requests_from ON agent_requests(from_agent_id);
CREATE INDEX IF NOT EXISTS agent_requests_to ON agent_requests(to_agent_id);
CREATE INDEX IF NOT EXISTS connect_attempts_lookup ON connect_attempts(toolkit, status, created_at);

CREATE TABLE IF NOT EXISTS schema_migrations (
  id TEXT PRIMARY KEY,
  applied_at INTEGER NOT NULL
);

-- Multi-layered memory catalog & governance metadata (paired with Hindsight banks)
CREATE TABLE IF NOT EXISTS memory_records (
  id TEXT PRIMARY KEY,
  provider_id TEXT,
  document_id TEXT,
  bank_id TEXT NOT NULL,
  scope TEXT NOT NULL,          -- 'global' | 'agent' | 'project' | 'conversation' | 'core'
  agent_id TEXT,
  project_id TEXT,
  chat_id TEXT,
  run_id TEXT,
  content TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'fact',
  epistemic_type TEXT NOT NULL DEFAULT 'agent_observed', -- 'user_explicit' | 'verified_external' | 'agent_observed' | 'inferred' | 'unconfirmed'
  importance INTEGER NOT NULL DEFAULT 2,                 -- 1..3
  confidence REAL NOT NULL DEFAULT 0.8,
  pinned_core INTEGER NOT NULL DEFAULT 0,
  tags TEXT NOT NULL DEFAULT '[]',
  entities TEXT NOT NULL DEFAULT '[]',
  source_json TEXT NOT NULL DEFAULT '{}',
  source_vault_path TEXT,
  superseded_by TEXT,
  status TEXT NOT NULL DEFAULT 'active',                 -- 'active' | 'superseded' | 'conflicted' | 'stale' | 'deleted'
  sync_state TEXT NOT NULL DEFAULT 'pending',            -- 'synced' | 'pending' | 'fallback' | 'error'
  sync_error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);
CREATE INDEX IF NOT EXISTS memory_records_scope ON memory_records(scope, status, deleted_at, updated_at);
CREATE INDEX IF NOT EXISTS memory_records_bank ON memory_records(bank_id, deleted_at);
CREATE INDEX IF NOT EXISTS memory_records_agent ON memory_records(agent_id, deleted_at);
CREATE INDEX IF NOT EXISTS memory_records_project ON memory_records(project_id, deleted_at);
CREATE INDEX IF NOT EXISTS memory_records_doc ON memory_records(document_id);

CREATE VIRTUAL TABLE IF NOT EXISTS memory_records_fts USING fts5(
  content,
  tags,
  entities,
  record_id UNINDEXED,
  bank_id UNINDEXED,
  tokenize = 'porter unicode61'
);

-- Backend-enforced per-agent & per-project memory permissions
CREATE TABLE IF NOT EXISTS memory_policies (
  entity_type TEXT NOT NULL,    -- 'agent' | 'project'
  entity_id TEXT NOT NULL,
  read_global INTEGER NOT NULL DEFAULT 1,
  write_global INTEGER NOT NULL DEFAULT 1,
  read_agent INTEGER NOT NULL DEFAULT 1,
  write_agent INTEGER NOT NULL DEFAULT 1,
  auto_retain INTEGER NOT NULL DEFAULT 1,
  auto_recall INTEGER NOT NULL DEFAULT 1,
  vault_read INTEGER NOT NULL DEFAULT 1,
  vault_write INTEGER NOT NULL DEFAULT 1,
  core_write INTEGER NOT NULL DEFAULT 0,
  token_budget INTEGER NOT NULL DEFAULT 1600,
  retention_days INTEGER NOT NULL DEFAULT 0, -- 0 = indefinite
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (entity_type, entity_id)
);

CREATE TABLE IF NOT EXISTS project_agent_access (
  project_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'write', -- 'read' | 'write' | 'none'
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (project_id, agent_id)
);
CREATE INDEX IF NOT EXISTS project_agent_access_agent ON project_agent_access(agent_id, project_id);

-- Per-response memory transparency & citation log
CREATE TABLE IF NOT EXISTS memory_attributions (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  chat_id TEXT NOT NULL,
  row_seq INTEGER,
  agent_id TEXT NOT NULL,
  memory_id TEXT,
  provider_memory_id TEXT,
  vault_path TEXT,
  scope TEXT NOT NULL,
  source_label TEXT NOT NULL DEFAULT '',
  snippet TEXT NOT NULL,
  score REAL NOT NULL DEFAULT 0,
  epistemic_type TEXT NOT NULL DEFAULT 'agent_observed',
  flagged INTEGER NOT NULL DEFAULT 0,
  flagged_reason TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS memory_attributions_chat ON memory_attributions(chat_id, row_seq);
CREATE INDEX IF NOT EXISTS memory_attributions_run ON memory_attributions(run_id);

-- Durable async retain/delete/reindex outbox
CREATE TABLE IF NOT EXISTS memory_queue (
  id TEXT PRIMARY KEY,
  op TEXT NOT NULL,             -- 'retain' | 'delete' | 'delete_document' | 'vault_index'
  bank_id TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  next_attempt_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS memory_queue_next ON memory_queue(next_attempt_at, attempts);

-- Incremental Obsidian-compatible knowledge vault index
CREATE TABLE IF NOT EXISTS vault_index (
  path TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  folder TEXT NOT NULL,
  note_type TEXT NOT NULL DEFAULT 'note',
  scope TEXT NOT NULL DEFAULT 'global',
  project_id TEXT,
  agent_id TEXT,
  epistemic_type TEXT NOT NULL DEFAULT 'user_explicit',
  tags_json TEXT NOT NULL DEFAULT '[]',
  aliases_json TEXT NOT NULL DEFAULT '[]',
  links_json TEXT NOT NULL DEFAULT '[]',
  frontmatter_json TEXT NOT NULL DEFAULT '{}',
  excerpt TEXT NOT NULL DEFAULT '',
  word_count INTEGER NOT NULL DEFAULT 0,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  mtime_ms INTEGER NOT NULL DEFAULT 0,
  content_sha256 TEXT NOT NULL,
  hindsight_doc_id TEXT,
  hindsight_bank TEXT,
  last_indexed_sha256 TEXT,
  last_written_by_kano_sha256 TEXT,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS vault_index_folder ON vault_index(folder, updated_at);
CREATE INDEX IF NOT EXISTS vault_index_project ON vault_index(project_id);

CREATE TABLE IF NOT EXISTS vault_links (
  from_path TEXT NOT NULL,
  to_target TEXT NOT NULL,
  resolved_path TEXT,
  kind TEXT NOT NULL DEFAULT 'wikilink', -- 'wikilink' | 'embed' | 'markdown'
  PRIMARY KEY (from_path, to_target, kind)
);
CREATE INDEX IF NOT EXISTS vault_links_resolved ON vault_links(resolved_path);

CREATE TABLE IF NOT EXISTS vault_versions (
  id TEXT PRIMARY KEY,
  path TEXT NOT NULL,
  content TEXT NOT NULL,
  content_sha256 TEXT NOT NULL,
  actor TEXT NOT NULL DEFAULT 'owner',
  summary TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS vault_versions_path ON vault_versions(path, created_at);

CREATE VIRTUAL TABLE IF NOT EXISTS vault_fts USING fts5(
  title,
  body,
  tags,
  path UNINDEXED,
  folder UNINDEXED,
  tokenize = 'porter unicode61'
);

-- Librarian maintenance proposals & activity audit stream
CREATE TABLE IF NOT EXISTS librarian_proposals (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,           -- 'contradiction' | 'duplicate_merge' | 'stale_review' | 'vault_update' | 'project_summary' | 'lesson' | 'unresolved_question' | 'link_suggestion'
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'info', -- 'info' | 'warn' | 'action'
  status TEXT NOT NULL DEFAULT 'pending', -- 'pending' | 'approved' | 'rejected' | 'applied'
  scope TEXT NOT NULL DEFAULT 'global',
  agent_id TEXT,
  project_id TEXT,
  target_memory_ids TEXT NOT NULL DEFAULT '[]',
  target_vault_path TEXT,
  payload_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  resolved_at INTEGER
);
CREATE INDEX IF NOT EXISTS librarian_proposals_status ON librarian_proposals(status, created_at);

CREATE TABLE IF NOT EXISTS memory_activity (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,           -- 'retain' | 'recall' | 'reflect' | 'correct' | 'forget' | 'vault_write' | 'vault_index' | 'librarian' | 'migrate' | 'sync'
  actor TEXT NOT NULL,
  scope TEXT,
  agent_id TEXT,
  project_id TEXT,
  chat_id TEXT,
  summary TEXT NOT NULL,
  detail_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS memory_activity_created ON memory_activity(created_at);
CREATE INDEX IF NOT EXISTS memory_activity_kind ON memory_activity(kind, created_at);
`);

// The specialists (presets.ts) an agent is set up as: preset ids with commas between, main one first; 'none' when the owner removed them; '' to go by its role.
if (!(db.prepare('PRAGMA table_info(agents)').all() as { name: string }[]).some((c) => c.name === 'specialists')) db.exec("ALTER TABLE agents ADD COLUMN specialists TEXT NOT NULL DEFAULT ''");
if (!(db.prepare('PRAGMA table_info(owner)').all() as { name: string }[]).some((c) => c.name === 'uid')) db.exec('ALTER TABLE owner ADD COLUMN uid TEXT');
const factCols = new Set((db.prepare('PRAGMA table_info(facts)').all() as { name: string }[]).map((c) => c.name));
if (!factCols.has('category')) db.exec("ALTER TABLE facts ADD COLUMN category TEXT NOT NULL DEFAULT 'fact'");
if (!factCols.has('entities')) db.exec("ALTER TABLE facts ADD COLUMN entities TEXT NOT NULL DEFAULT '[]'");
if (!factCols.has('importance')) db.exec('ALTER TABLE facts ADD COLUMN importance INTEGER NOT NULL DEFAULT 1');

const chatCols = new Set((db.prepare('PRAGMA table_info(chats)').all() as { name: string }[]).map((c) => c.name));
if (!chatCols.has('is_private')) db.exec('ALTER TABLE chats ADD COLUMN is_private INTEGER NOT NULL DEFAULT 0');
if (!chatCols.has('project_id')) db.exec('ALTER TABLE chats ADD COLUMN project_id TEXT');

const projCols = new Set((db.prepare('PRAGMA table_info(projects)').all() as { name: string }[]).map((c) => c.name));
if (!projCols.has('status')) db.exec("ALTER TABLE projects ADD COLUMN status TEXT NOT NULL DEFAULT 'active'");
if (!projCols.has('slug')) db.exec('ALTER TABLE projects ADD COLUMN slug TEXT');
if (!projCols.has('summary')) db.exec("ALTER TABLE projects ADD COLUMN summary TEXT NOT NULL DEFAULT ''");
if (!projCols.has('vault_folder')) db.exec('ALTER TABLE projects ADD COLUMN vault_folder TEXT');
if (!projCols.has('updated_at')) db.exec('ALTER TABLE projects ADD COLUMN updated_at INTEGER');

const secretCols = new Set((db.prepare('PRAGMA table_info(secrets)').all() as { name: string }[]).map((c) => c.name));
if (!secretCols.has('allowed_hosts')) db.exec("ALTER TABLE secrets ADD COLUMN allowed_hosts TEXT NOT NULL DEFAULT '[]'");
if (!secretCols.has('login_hosts')) db.exec("ALTER TABLE secrets ADD COLUMN login_hosts TEXT NOT NULL DEFAULT '[]'");

db.prepare("INSERT OR IGNORE INTO schema_migrations(id, applied_at) VALUES ('002_second_brain_v2', ?)").run(Date.now());

db.exec(`
-- Slash command autonomous /goal loops
CREATE TABLE IF NOT EXISTS goal_runs (
  id TEXT PRIMARY KEY,
  chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  goal_id TEXT,
  objective TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'running', -- 'running' | 'completed' | 'stopped' | 'failed'
  iteration INTEGER NOT NULL DEFAULT 0,
  max_iterations INTEGER NOT NULL DEFAULT 10,
  last_run_id TEXT,
  summary TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS goal_runs_chat ON goal_runs(chat_id, status, updated_at);

-- Slash command repeating /loop jobs
CREATE TABLE IF NOT EXISTS loop_runs (
  id TEXT PRIMARY KEY,
  chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  prompt TEXT NOT NULL,
  interval_sec INTEGER NOT NULL DEFAULT 300,
  max_iterations INTEGER NOT NULL DEFAULT 0,
  iteration INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'running', -- 'running' | 'completed' | 'stopped' | 'failed'
  last_run_id TEXT,
  next_run_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS loop_runs_chat ON loop_runs(chat_id, status, updated_at);

-- Slash command parallel /swarm runs
CREATE TABLE IF NOT EXISTS swarm_runs (
  id TEXT PRIMARY KEY,
  chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  coordinator_agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  objective TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'planning', -- 'planning' | 'running' | 'verifying' | 'completed' | 'stopped' | 'failed'
  workers_json TEXT NOT NULL DEFAULT '[]',
  synthesis TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS swarm_runs_chat ON swarm_runs(chat_id, status, updated_at);

-- Event-driven routines (webhooks, vault changes, feed matches, lifecycle hooks, connected app events)
CREATE TABLE IF NOT EXISTS event_routines (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  prompt TEXT NOT NULL,
  trigger_type TEXT NOT NULL, -- 'webhook' | 'vault_change' | 'feed_match' | 'run_completed' | 'task_completed' | 'librarian_proposal' | 'composio_event'
  filter_json TEXT NOT NULL DEFAULT '{}',
  webhook_token TEXT UNIQUE,
  cooldown_sec INTEGER NOT NULL DEFAULT 60,
  enabled INTEGER NOT NULL DEFAULT 1,
  last_fired_at INTEGER,
  fire_count INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS event_routines_trigger ON event_routines(trigger_type, enabled);

CREATE TABLE IF NOT EXISTS event_routine_runs (
  id TEXT PRIMARY KEY,
  routine_id TEXT NOT NULL REFERENCES event_routines(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL,
  run_id TEXT,
  trigger_type TEXT NOT NULL,
  event_summary TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'triggered',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS event_routine_runs_routine ON event_routine_runs(routine_id, created_at);
`);

db.prepare("INSERT OR IGNORE INTO schema_migrations(id, applied_at) VALUES ('003_next_features', ?)").run(Date.now());

// Cross-device registry + per-chat prompt queue
db.exec(`
CREATE TABLE IF NOT EXISTS prompt_queue (
  id TEXT PRIMARY KEY,
  chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  agent_id TEXT,
  text TEXT NOT NULL,
  attachment_ids TEXT NOT NULL DEFAULT '[]',
  auto_send INTEGER NOT NULL DEFAULT 1,
  origin_device TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS prompt_queue_chat ON prompt_queue(chat_id, created_at);

CREATE TABLE IF NOT EXISTS remote_devices (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'mac',
  host TEXT NOT NULL,
  port INTEGER NOT NULL DEFAULT 22,
  username TEXT NOT NULL DEFAULT '',
  ssh_key_path TEXT NOT NULL DEFAULT '',
  workspace_path TEXT NOT NULL DEFAULT '',
  os TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '[]',
  notes TEXT NOT NULL DEFAULT '',
  allow_shell INTEGER NOT NULL DEFAULT 1,
  allow_files INTEGER NOT NULL DEFAULT 1,
  last_seen_at INTEGER,
  last_status TEXT NOT NULL DEFAULT 'unknown',
  last_error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS remote_devices_name ON remote_devices(name);
`);
try { db.exec('ALTER TABLE runs ADD COLUMN origin_device TEXT'); } catch { /* already exists */ }
// How the run's model was chosen (Route in orchestrator.ts), as JSON.
try { db.exec('ALTER TABLE runs ADD COLUMN route TEXT'); } catch { /* already exists */ }
// What was asked, kept when Kanto puts notes or earlier turns in front of it in `input`.
try { db.exec('ALTER TABLE runs ADD COLUMN request TEXT'); } catch { /* already exists */ }
db.prepare("INSERT OR IGNORE INTO schema_migrations(id, applied_at) VALUES ('004_cross_device_and_queue', ?)").run(Date.now());

const evRoutineCols = new Set((db.prepare('PRAGMA table_info(event_routines)').all() as { name: string }[]).map((c) => c.name));
if (!evRoutineCols.has('webhook_provider')) db.exec("ALTER TABLE event_routines ADD COLUMN webhook_provider TEXT NOT NULL DEFAULT 'generic'");
if (!evRoutineCols.has('has_webhook_secret')) db.exec('ALTER TABLE event_routines ADD COLUMN has_webhook_secret INTEGER NOT NULL DEFAULT 0');
db.prepare("INSERT OR IGNORE INTO schema_migrations(id, applied_at) VALUES ('005_event_providers_and_vault_autofill', ?)").run(Date.now());

// Migration 006: Client-side MCP Hub, Multi-step Playbooks, and rich notifications
db.exec(`
CREATE TABLE IF NOT EXISTS mcp_servers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  transport TEXT NOT NULL DEFAULT 'stdio', -- 'stdio' | 'http'
  command TEXT NOT NULL DEFAULT '',
  args_json TEXT NOT NULL DEFAULT '[]',
  url TEXT NOT NULL DEFAULT '',
  headers_json TEXT NOT NULL DEFAULT '{}',
  env_json TEXT NOT NULL DEFAULT '{}',
  enabled INTEGER NOT NULL DEFAULT 1,
  agent_ids_json TEXT NOT NULL DEFAULT '[]',
  cached_tools_json TEXT NOT NULL DEFAULT '[]',
  last_status TEXT NOT NULL DEFAULT 'untested',
  last_error TEXT,
  last_checked_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS playbooks (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  enabled INTEGER NOT NULL DEFAULT 1,
  steps_json TEXT NOT NULL DEFAULT '[]',
  last_run_at INTEGER,
  last_status TEXT,
  run_count INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS playbook_runs (
  id TEXT PRIMARY KEY,
  playbook_id TEXT NOT NULL REFERENCES playbooks(id) ON DELETE CASCADE,
  playbook_name TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  chat_id TEXT,
  status TEXT NOT NULL DEFAULT 'running', -- 'running' | 'awaiting_approval' | 'completed' | 'failed' | 'cancelled'
  input TEXT NOT NULL DEFAULT '',
  current_step_index INTEGER NOT NULL DEFAULT 0,
  step_results_json TEXT NOT NULL DEFAULT '[]',
  error TEXT,
  started_at INTEGER NOT NULL,
  ended_at INTEGER
);
CREATE INDEX IF NOT EXISTS playbook_runs_playbook ON playbook_runs(playbook_id, started_at);
CREATE INDEX IF NOT EXISTS playbook_runs_status ON playbook_runs(status);
`);
const notifCols = new Set((db.prepare('PRAGMA table_info(notifications)').all() as { name: string }[]).map((c) => c.name));
if (!notifCols.has('title')) db.exec("ALTER TABLE notifications ADD COLUMN title TEXT NOT NULL DEFAULT ''");
if (!notifCols.has('priority')) db.exec("ALTER TABLE notifications ADD COLUMN priority TEXT NOT NULL DEFAULT 'normal'");
db.prepare("INSERT OR IGNORE INTO schema_migrations(id, applied_at) VALUES ('006_versatility_and_notifications', ?)").run(Date.now());

// Migration 007: Stateful Watchers, Tool Forge (custom tools), and Deep Research runs
db.exec(`
CREATE TABLE IF NOT EXISTS watchers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'web', -- 'web' | 'folder'
  target TEXT NOT NULL, -- URL for 'web', directory path for 'folder'
  selector TEXT NOT NULL DEFAULT '', -- CSS selector for 'web' or file glob/extensions for 'folder'
  condition_type TEXT NOT NULL DEFAULT 'any_change', -- 'any_change' | 'contains' | 'not_contains' | 'regex' | 'price_below'
  condition_value TEXT NOT NULL DEFAULT '',
  interval_sec INTEGER NOT NULL DEFAULT 900,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  playbook_id TEXT,
  prompt TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1,
  last_hash TEXT NOT NULL DEFAULT '',
  last_snapshot TEXT NOT NULL DEFAULT '',
  last_checked_at INTEGER,
  last_changed_at INTEGER,
  last_status TEXT NOT NULL DEFAULT 'idle',
  last_error TEXT,
  change_count INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS watchers_enabled ON watchers(enabled, kind);

CREATE TABLE IF NOT EXISTS watcher_events (
  id TEXT PRIMARY KEY,
  watcher_id TEXT NOT NULL REFERENCES watchers(id) ON DELETE CASCADE,
  summary TEXT NOT NULL,
  diff_text TEXT NOT NULL DEFAULT '',
  payload_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS watcher_events_watcher ON watcher_events(watcher_id, created_at);

CREATE TABLE IF NOT EXISTS custom_tools (
  id TEXT PRIMARY KEY,
  name TEXT UNIQUE NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  runtime TEXT NOT NULL DEFAULT 'node', -- 'node' | 'python'
  code TEXT NOT NULL,
  input_schema_json TEXT NOT NULL DEFAULT '{"type":"object","properties":{}}',
  risk TEXT NOT NULL DEFAULT 'internal', -- 'read' | 'internal' | 'external-send'
  secret_names_json TEXT NOT NULL DEFAULT '[]',
  enabled INTEGER NOT NULL DEFAULT 1,
  agent_ids_json TEXT NOT NULL DEFAULT '[]',
  run_count INTEGER NOT NULL DEFAULT 0,
  last_status TEXT NOT NULL DEFAULT 'untested',
  last_error TEXT,
  last_run_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS research_runs (
  id TEXT PRIMARY KEY,
  chat_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  topic TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'running', -- 'running' | 'completed' | 'stopped' | 'failed'
  phase TEXT NOT NULL DEFAULT 'planning',
  sub_questions_json TEXT NOT NULL DEFAULT '[]',
  sources_json TEXT NOT NULL DEFAULT '[]',
  vault_path TEXT,
  pdf_attachment_id TEXT,
  summary TEXT NOT NULL DEFAULT '',
  error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS research_runs_chat ON research_runs(chat_id, updated_at);
`);
db.prepare("INSERT OR IGNORE INTO schema_migrations(id, applied_at) VALUES ('007_power_features', ?)").run(Date.now());

// Migration 008: Performance indexes for high-frequency lookups, FK joins, and run-row streaming queries
db.exec(`
CREATE INDEX IF NOT EXISTS rows_chat_run ON rows(chat_id, json_extract(body, '$.runId')) WHERE json_extract(body, '$.runId') IS NOT NULL;
CREATE INDEX IF NOT EXISTS memory_records_provider ON memory_records(provider_id);
CREATE INDEX IF NOT EXISTS attachments_chat ON attachments(chat_id);
CREATE INDEX IF NOT EXISTS memory_attributions_memory ON memory_attributions(memory_id);
CREATE INDEX IF NOT EXISTS memory_attributions_chat ON memory_attributions(chat_id, created_at);
CREATE INDEX IF NOT EXISTS decisions_project ON decisions(project_id);
CREATE INDEX IF NOT EXISTS chats_project ON chats(project_id, archived);
CREATE INDEX IF NOT EXISTS feed_items_pub ON feed_items(published_at, fetched_at);
CREATE INDEX IF NOT EXISTS email_drafts_chat ON email_drafts(chat_id);
CREATE INDEX IF NOT EXISTS approvals_chat ON approvals(chat_id);
CREATE INDEX IF NOT EXISTS approvals_agent ON approvals(agent_id);
CREATE INDEX IF NOT EXISTS librarian_proposals_kind_status ON librarian_proposals(kind, status);
`);
db.prepare("INSERT OR IGNORE INTO schema_migrations(id, applied_at) VALUES ('008_perf_indexes', ?)").run(Date.now());

// Migration 009: Invisible proactive infrastructure (open loops, proactive signals & taste, workflow pattern mining)
db.exec(`
CREATE TABLE IF NOT EXISTS open_loops (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL DEFAULT 'commitment', -- 'commitment' | 'waiting_on' | 'follow_up' | 'deadline' | 'question'
  title TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  counterparty TEXT NOT NULL DEFAULT '',
  source_kind TEXT NOT NULL DEFAULT 'chat', -- 'chat' | 'mail' | 'calendar' | 'reminder' | 'task' | 'manual'
  source_ref TEXT NOT NULL DEFAULT '',
  agent_id TEXT,
  chat_id TEXT,
  project_id TEXT,
  due_at INTEGER,
  status TEXT NOT NULL DEFAULT 'open', -- 'open' | 'snoozed' | 'done' | 'dismissed'
  snoozed_until INTEGER,
  nudge_count INTEGER NOT NULL DEFAULT 0,
  last_nudged_at INTEGER,
  dedupe_key TEXT UNIQUE,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS open_loops_status_due ON open_loops(status, due_at);
CREATE INDEX IF NOT EXISTS open_loops_status_updated ON open_loops(status, updated_at);

CREATE TABLE IF NOT EXISTS proactive_signals (
  id TEXT PRIMARY KEY,
  category TEXT NOT NULL, -- 'meeting_prep' | 'open_loop' | 'morning_brief' | 'workflow_pattern' | 'goal_nudge' | 'mail_triage' | 'ready_digest'
  dedupe_key TEXT UNIQUE NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  chat_id TEXT,
  row_seq INTEGER,
  notification_id TEXT,
  vault_path TEXT,
  delivered_via TEXT NOT NULL DEFAULT 'silent', -- 'silent' | 'chat' | 'notification' | 'vault'
  outcome TEXT NOT NULL DEFAULT 'pending', -- 'pending' | 'engaged' | 'approved' | 'dismissed' | 'ignored' | 'suppressed'
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  resolved_at INTEGER
);
CREATE INDEX IF NOT EXISTS proactive_signals_cat_created ON proactive_signals(category, created_at);
CREATE INDEX IF NOT EXISTS proactive_signals_outcome ON proactive_signals(outcome, created_at);
CREATE INDEX IF NOT EXISTS proactive_signals_chat ON proactive_signals(chat_id, created_at);

CREATE TABLE IF NOT EXISTS workflow_patterns (
  id TEXT PRIMARY KEY,
  signature TEXT UNIQUE NOT NULL,
  sample_prompt TEXT NOT NULL,
  suggested_kind TEXT NOT NULL DEFAULT 'routine', -- 'routine' | 'playbook' | 'watcher'
  suggested_schedule TEXT,
  occurrences INTEGER NOT NULL DEFAULT 1,
  chat_ids_json TEXT NOT NULL DEFAULT '[]',
  days_seen_json TEXT NOT NULL DEFAULT '[]',
  hours_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'observing', -- 'observing' | 'ready' | 'proposed' | 'accepted' | 'dismissed'
  last_seen_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS workflow_patterns_status ON workflow_patterns(status, last_seen_at);
`);
db.prepare("INSERT OR IGNORE INTO schema_migrations(id, applied_at) VALUES ('009_proactive_infrastructure', ?)").run(Date.now());

// Migration 010: Proactive staged actions, conditional follow-ups, and actionable notification metadata
db.exec(`
CREATE TABLE IF NOT EXISTS proactive_staged_actions (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL, -- 'calendar_event' | 'reminder_create' | 'finder_move' | 'vault_note' | 'draft_bundle'
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  payload_json TEXT NOT NULL DEFAULT '{}',
  details_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'pending', -- 'pending' | 'applying' | 'applied' | 'discarded' | 'failed'
  result_text TEXT,
  error TEXT,
  agent_id TEXT,
  chat_id TEXT,
  row_seq INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  resolved_at INTEGER
);
CREATE INDEX IF NOT EXISTS proactive_staged_status ON proactive_staged_actions(status, created_at);

CREATE TABLE IF NOT EXISTS proactive_followups (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL DEFAULT 'custom_check', -- 'mail_no_reply' | 'url_change' | 'time_check' | 'custom_check'
  title TEXT NOT NULL,
  condition_text TEXT NOT NULL DEFAULT '',
  action_text TEXT NOT NULL DEFAULT '',
  target_json TEXT NOT NULL DEFAULT '{}',
  check_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'watching', -- 'watching' | 'triggered' | 'auto_resolved' | 'cancelled' | 'expired'
  outcome_text TEXT,
  agent_id TEXT,
  chat_id TEXT,
  row_seq INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  resolved_at INTEGER
);
CREATE INDEX IF NOT EXISTS proactive_followups_status_check ON proactive_followups(status, check_at);
`);
const notifCols10 = new Set((db.prepare('PRAGMA table_info(notifications)').all() as { name: string }[]).map((c) => c.name));
if (!notifCols10.has('category')) db.exec("ALTER TABLE notifications ADD COLUMN category TEXT NOT NULL DEFAULT ''");
if (!notifCols10.has('metadata_json')) db.exec("ALTER TABLE notifications ADD COLUMN metadata_json TEXT NOT NULL DEFAULT '{}'");
db.prepare("INSERT OR IGNORE INTO schema_migrations(id, applied_at) VALUES ('010_proactive_actions_and_followups', ?)").run(Date.now());

// Migration 011: Skills over MCP, MCP tasks, and pinned artifact apps
const mcpCols11 = new Set((db.prepare('PRAGMA table_info(mcp_servers)').all() as { name: string }[]).map((c) => c.name));
if (!mcpCols11.has('cached_skills_json')) db.exec("ALTER TABLE mcp_servers ADD COLUMN cached_skills_json TEXT NOT NULL DEFAULT '[]'");
if (!mcpCols11.has('cached_prompts_json')) db.exec("ALTER TABLE mcp_servers ADD COLUMN cached_prompts_json TEXT NOT NULL DEFAULT '[]'");
if (!mcpCols11.has('skills_enabled')) db.exec('ALTER TABLE mcp_servers ADD COLUMN skills_enabled INTEGER NOT NULL DEFAULT 0');
if (!mcpCols11.has('server_caps_json')) db.exec("ALTER TABLE mcp_servers ADD COLUMN server_caps_json TEXT NOT NULL DEFAULT '{}'");
db.exec(`
CREATE TABLE IF NOT EXISTS pinned_apps (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  chat_id TEXT NOT NULL,
  artifact_id TEXT NOT NULL,
  root_artifact_id TEXT NOT NULL,
  title TEXT NOT NULL,
  kind TEXT NOT NULL,
  content TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  allow_ask INTEGER NOT NULL DEFAULT 0,
  state_json TEXT NOT NULL DEFAULT '{}',
  ask_chat_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS pinned_apps_agent ON pinned_apps(agent_id, updated_at);
CREATE TABLE IF NOT EXISTS artifact_lineage (
  artifact_id TEXT PRIMARY KEY,
  root_artifact_id TEXT NOT NULL,
  chat_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS artifact_lineage_root ON artifact_lineage(root_artifact_id);
`);
db.prepare("INSERT OR IGNORE INTO schema_migrations(id, applied_at) VALUES ('011_mcp_skills_tasks_and_apps', ?)").run(Date.now());

export const now = () => Date.now();

type SettingCacheEntry = { missing: true } | { prim: string | number | boolean | null } | { raw: string };
const settingsCache = new Map<string, SettingCacheEntry>();

function cacheRawSetting(key: string, raw: string) {
  try {
    const parsed = JSON.parse(raw);
    if (parsed === null || typeof parsed !== 'object') {
      settingsCache.set(key, { prim: parsed });
    } else {
      settingsCache.set(key, { raw });
    }
  } catch {
    settingsCache.set(key, { missing: true });
  }
}

export function getSetting<T>(key: string, fallback: T): T {
  let entry = settingsCache.get(key);
  if (!entry) {
    const r = db.prepare('SELECT value FROM settings WHERE key=?').get(key) as { value: string } | undefined;
    if (!r) {
      settingsCache.set(key, { missing: true });
      return fallback;
    }
    cacheRawSetting(key, r.value);
    entry = settingsCache.get(key)!;
  }
  if ('missing' in entry) return fallback;
  if ('prim' in entry) return entry.prim as T;
  try { return JSON.parse(entry.raw) as T; } catch { return fallback; }
}
export function setSetting(key: string, value: unknown) {
  const raw = JSON.stringify(value);
  db.prepare('INSERT INTO settings(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, raw);
  cacheRawSetting(key, raw);
}
export function deleteSetting(key: string) {
  db.prepare('DELETE FROM settings WHERE key=?').run(key);
  settingsCache.set(key, { missing: true });
}
export function deleteSettingsByPrefix(prefix: string) {
  db.prepare('DELETE FROM settings WHERE key LIKE ?').run(`${prefix}%`);
  for (const k of settingsCache.keys()) {
    if (k.startsWith(prefix)) settingsCache.delete(k);
  }
}
