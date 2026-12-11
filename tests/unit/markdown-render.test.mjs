import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import YAML from 'yaml';

const home = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'kano-md-unit-'));
process.env.KANO_HOME = home;
after(() => fs.rmSync(home, { recursive: true, force: true }));

const { normalizeMathDelimiters } = await import('../../web/src/lib/math-delimiters.ts');
const { withNaturalSize } = await import('../../web/src/components/Diagram.tsx');
const { hardenRootConfig, KANO_API_SERVER_PLATFORM_HINT } = await import('../../server/src/hermes/profiles.ts');

test('a line that is only $$…$$ becomes block maths; inline and code stay as written', () => {
  assert.equal(normalizeMathDelimiters('Area:\n$$\\pi r^2$$\nDone'), 'Area:\n$$\n\\pi r^2\n$$\nDone');
  assert.equal(normalizeMathDelimiters('  $$x$$  '), '  $$\n  x\n  $$');
  assert.equal(normalizeMathDelimiters('Both $$a$$ and $$b$$ inline'), 'Both $$a$$ and $$b$$ inline', 'not a whole line');
  assert.equal(normalizeMathDelimiters('$$a$$ and $$b$$'), '$$a$$ and $$b$$', 'two expressions on one line stay inline');
  assert.equal(normalizeMathDelimiters('```\n$$x$$\n```'), '```\n$$x$$\n```', 'code fences untouched');
  assert.equal(normalizeMathDelimiters('$$\nx\n$$'), '$$\nx\n$$', 'already a block');
  assert.equal(normalizeMathDelimiters('\\[x\\] and \\(y\\)'), '\n$$\nx\n$$\n and $y$');
  assert.equal(normalizeMathDelimiters('costs $5 and $6'), 'costs $5 and $6', 'prices are not maths');
});

test('diagrams get their drawing size so a content-sized bubble does not collapse them', () => {
  const svg = '<svg id="d" width="100%" xmlns="http://www.w3.org/2000/svg" style="max-width: 486.5px;" viewBox="-8 -8 486.5 174.25"><g/></svg>';
  const out = withNaturalSize(svg);
  assert.match(out, /^<svg id="d" xmlns="http:\/\/www.w3.org\/2000\/svg" style="max-width: 486.5px;" viewBox="-8 -8 486.5 174.25" width="487" height="175">/);
  assert.equal((out.match(/width="/g) || []).length, 1);
  assert.equal(withNaturalSize('<svg width="100%"><g/></svg>'), '<svg width="100%"><g/></svg>', 'no viewBox: unchanged');
});

test('Hermes api_server platform hint is overridden so agents emit Markdown code blocks with Copy buttons', () => {
  assert.equal(hardenRootConfig(), true);
  const cfgPath = path.join(home, 'hermes', 'config.yaml');
  const doc = YAML.parse(fs.readFileSync(cfgPath, 'utf8'));
  const hint = doc?.platform_hints?.api_server?.replace;
  assert.equal(hint, KANO_API_SERVER_PLATFORM_HINT);
  assert.match(hint, /fenced code blocks/i);
  assert.match(hint, /Copy button/i);
  assert.doesNotMatch(hint, /assume plain text|no markdown/i);
  assert.equal(hardenRootConfig(), false, 'idempotent on second call');
});
