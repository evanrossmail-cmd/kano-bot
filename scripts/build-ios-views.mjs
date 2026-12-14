// Package the same interactive rooms, settings, agent editors and workspace
// as the web client. No credentials, server address or remote scripts in here.
import { build } from 'esbuild';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('..', import.meta.url));
const out = resolve(process.argv[2]);
const result = await build({
  absWorkingDir: root, entryPoints: ['web/src/Phone.tsx'], tsconfig: 'web/tsconfig.json',
  bundle: true, write: false, minify: true, format: 'esm', target: 'safari17', outdir: 'dist/phone',
  define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env.DEV': 'false' },
  loader: { '.woff2': 'dataurl', '.woff': 'empty', '.ttf': 'empty', '.svg': 'dataurl' },
});
const code = result.outputFiles.find(f => f.path.endsWith('.js')).text;
const style = result.outputFiles.find(f => f.path.endsWith('.css')).text;
mkdirSync(out, { recursive: true });
writeFileSync(resolve(out, 'KanoViews.js'), code.replace(/<\/script/gi, '<\\/script'));
writeFileSync(resolve(out, 'KanoViews.css'), style.replace(/<\/style/gi, '<\\/style'));
