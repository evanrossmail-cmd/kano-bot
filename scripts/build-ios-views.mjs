// Ship the same isolated Markdown renderer as the Mac. Mermaid is loaded only for diagrams.
// All rooms, settings, connected apps, and agent editors render natively in SwiftUI.
import { build } from 'esbuild';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('..', import.meta.url));
const out = resolve(process.argv[2]);
mkdirSync(out, { recursive: true });
const bundle = { absWorkingDir: root, bundle: true, minify: true, target: 'safari17', jsx: 'automatic' };
await build({
  ...bundle, entryPoints: ['desktop/macos/rich-message.tsx'], outfile: resolve(out, 'message.js'),
  alias: { mermaid: './desktop/macos/mermaid-shim.ts' },
  loader: { '.woff2': 'dataurl', '.woff': 'empty', '.ttf': 'empty' },
});
const msgCssPath = resolve(out, 'message.css');
writeFileSync(msgCssPath, readFileSync(msgCssPath, 'utf8').replace(/,url\(\) format\("(?:woff|truetype)"\)/g, ''));
await build({ ...bundle, entryPoints: ['desktop/macos/mermaid-entry.ts'], outfile: resolve(out, 'message-mermaid.js') });
