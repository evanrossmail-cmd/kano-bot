import { clip } from '../activity.js';
import { scrubForMemory } from '../memory/scrub.js';
import { redact } from './log.js';

// Errors and archived results can contain credentials copied from another
// service. Scrub before clipping, including secrets split by a preview boundary.
export function diagnosticText(value: string, limit = 500): string {
  const text = redact(String(value))
    .replace(/\bhook_[A-Za-z0-9_-]{12,}/g, '[redacted-hook]')
    .replace(/(\b[a-z][\w+.-]*:\/\/)[^/\s@]+@/gi, '$1[redacted]@')
    .replace(/(https?:\/\/[^\s?#]+)\?[^\s]*/gi, '$1?[redacted]')
    .replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1[redacted]')
    .replace(/\b(?:authorization|(?:set-)?cookie)["']?\s*[:=]\s*[^\r\n]+/gi, '[redacted-header]')
    .replace(/\b(?:[\w-]+[_-])?(?:token|password|passphrase|passcode|api[_-]?key|secret|signature|sessionid)["']?\s*[:=]\s*(?:"[^"\n]*"|'[^'\n]*'|[^\s,;]+)/gi, '[redacted-secret]');
  return clip(scrubForMemory(text).text, limit);
}

export function diagnosticError(e: unknown): string {
  return diagnosticText(e instanceof Error ? e.message : String(e));
}
