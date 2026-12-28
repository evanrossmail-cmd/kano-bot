/**
 * Whether the name of an outside tool says that it only reads. Nothing else is known about these tools, and one that
 * changes something must be asked about first, so a name counts as reading only when nothing in it says otherwise.
 */
const READ = new Set(['get', 'list', 'read', 'search', 'find', 'query', 'describe', 'show', 'fetch', 'inspect', 'count', 'check', 'lookup', 'view', 'retrieve']);
const CHANGE = new Set([
  'accept', 'add', 'append', 'apply', 'approve', 'archive', 'assign', 'attach', 'ban', 'block', 'book', 'buy', 'call', 'cancel', 'change', 'charge', 'checkout', 'clear', 'close',
  'comment', 'commit', 'complete', 'convert', 'copy', 'create', 'decline', 'delete', 'deploy', 'detach', 'disable', 'dismiss', 'drop', 'duplicate', 'edit', 'empty', 'enable', 'execute',
  'follow', 'fork', 'forward', 'generate', 'grant', 'import', 'insert', 'install', 'invite', 'join', 'kick', 'kill', 'leave', 'link', 'lock', 'log', 'mark', 'merge', 'modify', 'move', 'mute',
  'order', 'patch', 'pay', 'pin', 'post', 'publish', 'purchase', 'purge', 'push', 'record', 'refund', 'register', 'reject', 'remove', 'rename', 'reopen', 'replace', 'reply', 'reset', 'resolve',
  'restart', 'restore', 'revoke', 'rotate', 'run', 'save', 'schedule', 'send', 'set', 'share', 'star', 'start', 'stop', 'submit', 'subscribe', 'sync', 'tag', 'toggle', 'transfer', 'trash',
  'trigger', 'unblock', 'unfollow', 'uninstall', 'unlink', 'unlock', 'unpin', 'unstar', 'unsubscribe', 'update', 'upload', 'upsert', 'write',
]);
/** Words above that also name a thing. After a reading verb they are what is read: "get_order", "list post comments". */
const THING = new Set([
  'block', 'book', 'call', 'charge', 'checkout', 'comment', 'commit', 'copy', 'fork', 'import', 'invite', 'link', 'log', 'merge', 'order', 'patch', 'post', 'push', 'record', 'refund', 'register',
  'reply', 'run', 'schedule', 'set', 'share', 'star', 'start', 'sync', 'tag', 'transfer', 'trash', 'trigger',
]);
/** Reading verbs that are seldom anything else, so they count wherever they stand; "view", "count" and "check" only come first ("switch_view"). */
const PLAIN = new Set(['get', 'list', 'read', 'search', 'find', 'fetch', 'retrieve']);
const JOINS = new Set(['and', 'or', 'then']);

const wordsOf = (name: string) => name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

/**
 * "delete_view", "create_list", "search_and_replace", "get_or_create_user" and "checkout_cart" do not read.
 * `verbAnywhere` is for names that put the reading verb in the middle ("GOOGLECALENDAR_EVENTS_LIST_ALL").
 */
export function nameOnlyReads(name: string, opts: { verbAnywhere?: boolean; skip?: number } = {}): boolean {
  const words = wordsOf(name).slice(opts.skip ?? 0);
  const at = words.findIndex((w) => READ.has(w) || CHANGE.has(w));
  if (at < 0 || !READ.has(words[at])) return false;
  if (at !== 0 && !(PLAIN.has(words[at]) && (opts.verbAnywhere || at === words.length - 1))) return false;
  if (words[at] === 'check' && ['in', 'out'].includes(words[at + 1])) return false;
  return !words.slice(at + 1).some((w, i) => CHANGE.has(w) && (!THING.has(w) || JOINS.has(words[at + i])));
}
