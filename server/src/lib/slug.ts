/** The start of a name, within what a file system allows: names are limited in bytes, and one letter can take four. */
export function fitName(name: string, maxBytes: number): string {
  let out = '', left = maxBytes;
  for (const ch of name) {
    left -= Buffer.byteLength(ch);
    if (left < 0) break;
    out += ch;
  }
  return out;
}

/** A short file name from a title. Letters of every script stay, so titles in Greek or Japanese do not all become the same name. */
export function fileSlug(title: string): string {
  const slug = title.normalize('NFC').replace(/[^\p{L}\p{M}\p{N}_]+/gu, '-').replace(/^-+/, '');
  return fitName([...slug].slice(0, 60).join(''), 180).replace(/-+$/, '');
}

/** A title as a note's file name: everything but what a file name or an Obsidian link cannot hold. */
export function noteFileName(title: string, fallback: string): string {
  const name = title.normalize('NFC').replace(/[\\/:*?"<>|#^[\]\x00-\x1f]+/g, ' ').replace(/\s+/g, ' ').replace(/^[\s.]+/, '');
  return fitName([...name].slice(0, 80).join(''), 180).trim() || fallback;
}
