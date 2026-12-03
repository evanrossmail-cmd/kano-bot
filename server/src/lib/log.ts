import fs from 'node:fs';
import path from 'node:path';
import { config, paths } from '../config.js';

/**
 * Size-bounded file logs: when a file passes the limit it is rotated to `.1`
 * (one generation kept), so logs can never fill the disk.
 */
export class BoundedLog {
  private size = 0;
  private stream: fs.WriteStream;
  constructor(private file: string, private maxBytes = config.logMaxBytes) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    try { this.size = fs.statSync(file).size; } catch { this.size = 0; }
    this.stream = this.openStream();
  }
  private openStream() {
    const s = fs.createWriteStream(this.file, { flags: 'a', mode: 0o600 });
    s.on('error', () => { /* ignore log stream disk errors rather than crashing the process */ });
    return s;
  }
  write(chunk: string | Buffer) {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
    if (this.size + buf.length > this.maxBytes) this.rotate();
    this.size += buf.length;
    this.stream.write(buf);
  }
  private rotate() {
    this.stream.end();
    try { fs.renameSync(this.file, `${this.file}.1`); } catch { /* nothing to rotate */ }
    this.stream = this.openStream();
    this.size = 0;
  }
  tail(maxBytes = 16_000): string {
    try {
      const st = fs.statSync(this.file);
      const fd = fs.openSync(this.file, 'r');
      const len = Math.min(maxBytes, st.size);
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, st.size - len);
      fs.closeSync(fd);
      return buf.toString('utf8');
    } catch { return ''; }
  }
}

const appLog = new BoundedLog(path.join(paths.logs, 'kano-server.log'));

/** Values registered here are scrubbed from every log line (vault secrets in use, tokens). */
const redactions = new Set<string>();
export function registerRedaction(value: string | null | undefined) {
  if (value && value.length >= 6) redactions.add(value);
}
export function redact(text: string): string {
  let out = text;
  for (const v of redactions) if (out.includes(v)) out = out.split(v).join('[redacted]');
  return out
    .replace(/\b(sk|xai|ak|am|hch|pk|rk)[-_][A-Za-z0-9_-]{16,}\b/g, '[redacted-key]')
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{12,}/gi, '$1[redacted]');
}

function line(level: string, scope: string, msg: string, extra?: unknown) {
  const tail = extra === undefined ? '' : ` ${typeof extra === 'string' ? extra : JSON.stringify(extra)}`;
  const text = redact(`${new Date().toISOString()} ${level} [${scope}] ${msg}${tail}`);
  appLog.write(text + '\n');
  if (!config.logStdout) return;
  if (level === 'ERROR' || level === 'WARN') console.error(text); else console.log(text);
}
export const log = {
  info: (scope: string, msg: string, extra?: unknown) => line('INFO', scope, msg, extra),
  warn: (scope: string, msg: string, extra?: unknown) => line('WARN', scope, msg, extra),
  error: (scope: string, msg: string, extra?: unknown) => line('ERROR', scope, msg, extra),
  tail: (n?: number) => appLog.tail(n),
};
