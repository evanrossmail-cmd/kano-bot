// What the MCP server form turns typed text into.

/** Splits a command line the way a shell would, so an argument in quotes may hold spaces. */
export function splitArguments(raw: string): string[] {
  const out: string[] = [];
  let current = '', quote = '', started = false;
  for (const ch of raw.replace(/[“”]/g, '"')) {
    if (quote) { if (ch === quote) quote = ''; else current += ch; }
    else if (ch === '"' || ch === "'") { quote = ch; started = true; }
    else if (/\s/.test(ch)) { if (started) out.push(current); current = ''; started = false; }
    else { current += ch; started = true; }
  }
  if (started) out.push(current);
  return out;
}

export const joinArguments = (args: string[]): string =>
  args.map((a) => (a === '' || /[\s"']/.test(a) ? (a.includes('"') ? `'${a}'` : `"${a}"`) : a)).join(' ');

export const kvToText = (map: Record<string, string>): string => Object.entries(map).map(([k, v]) => `${k}=${v}`).join('\n');

/** One `KEY=value` or `Header: value` a line. The first separator counts: a header's value may well contain "=". */
export function textToKv(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of raw.split(/\r?\n/)) {
    const at = line.search(/[=:]/);
    const key = at > 0 ? line.slice(0, at).trim() : '';
    if (key) out[key] = line.slice(at + 1).trim();
  }
  return out;
}
