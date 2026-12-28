import catalogue from '../../../assets/Brands/marks.json';

interface Entry { aliases?: string[]; hosts?: string[]; template?: boolean }
interface Mark { name: string; template: boolean }
export type MarkKind = 'service' | 'provider' | 'site' | 'server' | 'webhook' | 'computer' | 'key';
export type ToolCategory = 'terminal' | 'code' | 'browser' | 'search' | 'mail' | 'calendar' | 'memory' | 'mac' | 'file' | 'task' | 'schedule' | 'delegate' | 'mcp' | 'approval' | 'tool';
export type FileKind = 'image' | 'audio' | 'video' | 'pdf' | 'spreadsheet' | 'code' | 'markdown' | 'archive' | 'web' | 'file';

export const serviceKey = (id: string) => (id || '').toLowerCase().replace(/[\s_-]/g, '');
const services = new Map<string, Mark>();
const hosts = new Map<string, Mark>();
for (const [name, entry] of Object.entries<Entry>(catalogue)) {
  const mark = { name, template: !!entry.template };
  services.set(name, mark);
  for (const alias of entry.aliases ?? []) services.set(serviceKey(alias), mark);
  for (const host of entry.hosts ?? []) hosts.set(host, mark);
}

/** Match named services and exact, known hosts separately. Never send a saved domain to an icon service. */
export function serviceMark(id: string, kind: MarkKind = 'service'): Mark | undefined {
  if (!id) return undefined;
  if (kind === 'site') return hosts.get(id.toLowerCase().replace(/^\.?(?:www\.)?/, ''));
  if (kind === 'key') return /_API_KEY$/i.test(id) ? serviceMark(id.slice(0, -8), 'provider') : undefined;
  const key = serviceKey(id);
  return services.get(kind === 'provider' && key === 'google' ? 'gemini' : key);
}

/** Extract a recognized host locally from a watched URL without any network lookup. */
export function watcherSiteHost(kind: string, target: string): string | undefined {
  if (kind !== 'web' || !target) return undefined;
  try {
    const host = new URL(/^https?:\/\//i.test(target) ? target : `https://${target}`).hostname;
    return serviceMark(host, 'site') ? host : undefined;
  } catch {
    return undefined;
  }
}

/** Pick the best service logo id for an event routine row (e.g. GitHub webhook or Gmail Composio trigger). */
export function eventTriggerService(triggerType: string, webhookProvider?: string, filter?: Record<string, string>): string | undefined {
  if (triggerType === 'webhook') {
    return webhookProvider && webhookProvider !== 'generic' && serviceMark(webhookProvider, 'webhook') ? webhookProvider : undefined;
  }
  if (triggerType === 'composio_event') {
    for (const val of Object.values(filter ?? {})) {
      const tokens = val.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
      if (tokens.length >= 2) {
        const pair = tokens[0] + tokens[1];
        if (pair.length >= 4 && serviceMark(pair)) return pair;
      }
      if (tokens[0] && tokens[0].length >= 3 && serviceMark(tokens[0])) return tokens[0];
    }
    return 'composio';
  }
  return undefined;
}

/** Resolve a chat tool call or approval payload to a bundled service logo or a neutral tool category. */
export function toolMarkTarget(name: string, payload?: unknown, fallback: ToolCategory = 'tool'): { kind: 'service'; id: string } | { kind: 'category'; category: ToolCategory } {
  if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
    const rec = payload as Record<string, unknown>;
    for (const field of ['toolkit', 'toolkitSlug', 'server', 'serverName', 'app', 'provider']) {
      const raw = rec[field];
      if (typeof raw === 'string' && raw.trim() && serviceMark(raw)) {
        return { kind: 'service', id: raw };
      }
    }
    const action = typeof rec.action === 'string' ? rec.action : typeof rec.tool === 'string' ? rec.tool : '';
    if (action) {
      const matched = matchServicePrefix(action);
      if (matched) return { kind: 'service', id: matched };
    }
  }
  const raw = (name || '').trim();
  if (raw) {
    const lower = raw.toLowerCase();
    const mcpMatch = lower.match(/^mcp[_:./]+([a-z0-9-]+)(?:[_:./]+|$)/);
    if (mcpMatch) {
      if (mcpMatch[1].length >= 2 && serviceMark(mcpMatch[1])) return { kind: 'service', id: mcpMatch[1] };
      return { kind: 'category', category: 'mcp' };
    }
    const prefix = matchServicePrefix(raw);
    if (prefix) return { kind: 'service', id: prefix };
    if (/(?:^|_)(?:terminal|shell|bash|exec|command|process|ssh)s?(?:$|_)/.test(lower)) return { kind: 'category', category: 'terminal' };
    if (/(?:^|_)(?:code|code_mode|execute_code|sandbox|python|script|eval|forge|custom_tool)s?(?:$|_)/.test(lower)) return { kind: 'category', category: 'code' };
    if (/^computer_/.test(lower)) return { kind: 'category', category: 'mac' };
    if (/(?:^|_)(?:browser|navigate|cdp|screenshot|webpage|web_extract|fetch|url|http)s?(?:$|_)/.test(lower)) return { kind: 'category', category: 'browser' };
    if (/(?:^|_)(?:search|research|news|feed|briefing|find)s?(?:$|_)/.test(lower)) return { kind: 'category', category: 'search' };
    if (/(?:^|_)(?:mail|email|inbox|draft_email|send_email)s?(?:$|_)/.test(lower)) return { kind: 'category', category: 'mail' };
    if (/(?:^|_)(?:calendar|meeting|reminder|event)s?(?:$|_)/.test(lower)) return { kind: 'category', category: 'calendar' };
    if (/(?:^|_)(?:memory|brain|recall|retain|reflect|vault|knowledge|fact|soul|instructions)s?(?:$|_)/.test(lower)) return { kind: 'category', category: 'memory' };
    if (/(?:^|_)(?:mac|macos|your_mac|device|shortcut|desktop|finder|clipboard|computer|screen|click|type_text|key|app_window)s?(?:$|_)/.test(lower)) return { kind: 'category', category: 'mac' };
    if (/(?:^|_)(?:file|document|doc|read|write|patch|edit|pdf|csv|xlsx|docx|extract|artifact|attachment|create_file)s?(?:$|_)/.test(lower)) return { kind: 'category', category: 'file' };
    if (/(?:^|_)(?:task|goal|todo|milestone|experiment)s?(?:$|_)/.test(lower)) return { kind: 'category', category: 'task' };
    if (/(?:^|_)(?:routine|automation|schedule|cron|cronjob|watcher|loop|playbook|trigger|webhook|followup)s?(?:$|_)/.test(lower)) return { kind: 'category', category: 'schedule' };
    if (/(?:^|_)(?:delegate|ask_agent|agent|team|swarm|subagent)s?(?:$|_)/.test(lower)) return { kind: 'category', category: 'delegate' };
    if (/(?:^|_)(?:mcp|app|app_action|connection|connect|composio|integration)s?(?:$|_)/.test(lower)) return { kind: 'category', category: 'mcp' };
  }
  return { kind: 'category', category: fallback };
}

function matchServicePrefix(id: string): string | undefined {
  const parts = id.toLowerCase().split(/[_:./-]+/).filter(Boolean);
  if (!parts.length) return undefined;
  if (parts.length >= 2) {
    const pair = parts[0] + parts[1];
    if (pair.length >= 4 && serviceMark(pair)) return pair;
  }
  if (parts[0].length >= 3 && serviceMark(parts[0])) return parts[0];
  return undefined;
}

const CODE_EXTS = new Set(['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'py', 'swift', 'rs', 'go', 'rb', 'java', 'kt', 'c', 'cc', 'cpp', 'h', 'hpp', 'sh', 'zsh', 'bash', 'sql', 'json', 'yaml', 'yml', 'toml', 'xml', 'css', 'scss', 'dockerfile', 'makefile']);
const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'heic', 'heif', 'bmp', 'ico', 'avif']);
const AUDIO_EXTS = new Set(['mp3', 'wav', 'm4a', 'ogg', 'flac', 'aac', 'opus', 'aiff']);
const VIDEO_EXTS = new Set(['mp4', 'mov', 'webm', 'mkv', 'm4v', 'avi']);
const SHEET_EXTS = new Set(['csv', 'tsv', 'xlsx', 'xls', 'ods', 'numbers']);
const ARCHIVE_EXTS = new Set(['zip', 'tar', 'gz', 'tgz', 'bz2', 'xz', '7z', 'rar']);
const MD_EXTS = new Set(['md', 'markdown', 'mdx', 'txt', 'rtf', 'org']);

/** Classify a filename, MIME type, or document kind for crisp local file-type symbols. */
export function fileKind(name: string, mime?: string | null, docKind?: string | null): FileKind {
  const m = (mime || '').toLowerCase();
  const ext = (name || '').toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? '';
  if (m.startsWith('image/') || IMAGE_EXTS.has(ext)) return 'image';
  if (m.startsWith('audio/') || AUDIO_EXTS.has(ext)) return 'audio';
  if (m.startsWith('video/') || VIDEO_EXTS.has(ext)) return 'video';
  if (m === 'application/pdf' || ext === 'pdf') return 'pdf';
  if (m.includes('spreadsheet') || m.includes('excel') || m === 'text/csv' || SHEET_EXTS.has(ext)) return 'spreadsheet';
  if (m === 'text/html' || ext === 'html' || ext === 'htm' || docKind === 'page') return 'web';
  if (m.includes('zip') || m.includes('tar') || m.includes('gzip') || m.includes('compressed') || ARCHIVE_EXTS.has(ext)) return 'archive';
  if (m.includes('json') || m.includes('javascript') || m.includes('typescript') || m.includes('xml') || m.includes('yaml') || CODE_EXTS.has(ext)) return 'code';
  if (m === 'text/markdown' || m === 'text/plain' || MD_EXTS.has(ext) || docKind === 'note') return 'markdown';
  return 'file';
}
