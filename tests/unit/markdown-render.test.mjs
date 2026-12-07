import assert from 'node:assert/strict';
import { test } from 'node:test';

const { normalizeMathDelimiters } = await import('../../web/src/lib/math-delimiters.ts');
const { withNaturalSize } = await import('../../web/src/components/Diagram.tsx');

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
