import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CELL, GRID, faces, pixelBodies, pixelScale, sprites } from '../../web/src/avatar/pixels.ts';

const cells = (path) => {
  const filled = new Set();
  for (const [, x, y, w, h] of path.matchAll(/M(\d+) (\d+)h(\d+)v(\d+)h-\d+Z/g)) {
    for (let dy = 0; dy < Number(h) / CELL; dy++) {
      for (let dx = 0; dx < Number(w) / CELL; dx++) {
        filled.add(`${Number(x) / CELL + dx},${Number(y) / CELL + dy}`);
      }
    }
  }
  return filled;
};

test('every avatar is one plain shape with a face, and no two are alike', () => {
  assert.deepEqual(Object.keys(pixelBodies).sort(), Object.keys(faces).sort());
  const seen = new Set();
  for (const [shape, rows] of Object.entries(sprites)) {
    assert.ok(rows.length === GRID && rows.every((row) => row.length === GRID && /^[.#o]+$/.test(row)), `${shape} is not a ${GRID} by ${GRID} shape`);
    assert.ok(shape === 'leaf' || !rows.join('').includes('o'), `${shape} has a drawn detail; only the leaf has one`);
    const body = cells(pixelBodies[shape].body);
    // Connected: a limb or prop floating beside the shape would be left out of this walk.
    const reached = new Set(), queue = [[...body][0]];
    while (queue.length) {
      const cell = queue.pop();
      if (reached.has(cell) || !body.has(cell)) continue;
      reached.add(cell);
      const [x, y] = cell.split(',').map(Number);
      queue.push(`${x + 1},${y}`, `${x - 1},${y}`, `${x},${y + 1}`, `${x},${y - 1}`);
    }
    assert.equal(reached.size, body.size, `${shape} is in more than one piece`);
    for (const layer of ['hi', 'light', 'dim', 'shade', 'dark']) {
      for (const cell of cells(pixelBodies[shape][layer])) {
        assert.ok(body.has(cell), `${shape} ${layer} leaves the body at ${cell}`);
      }
    }
    seen.add(rows.join());
  }
  assert.equal(seen.size, 12);
});

test('every avatar uses variable-size square pixels that partition its body without overlap', () => {
  for (const [shape, rows] of Object.entries(sprites)) {
    const { tiles } = pixelBodies[shape];
    const covered = new Set();
    const sizes = new Set();
    for (const t of tiles) {
      sizes.add(t.s);
      for (let dy = 0; dy < t.s; dy++) {
        for (let dx = 0; dx < t.s; dx++) {
          const key = `${t.x + dx},${t.y + dy}`;
          assert.equal(rows[t.y + dy]?.[t.x + dx], '#', `${shape} tile at ${key} covers non-body cell`);
          assert.ok(!covered.has(key), `${shape} tile overlaps at ${key}`);
          covered.add(key);
        }
      }
    }
    let expected = 0;
    for (const row of rows) for (const ch of row) if (ch === '#') expected++;
    assert.equal(covered.size, expected, `${shape} tiles do not cover every body cell`);
    assert.ok(sizes.size >= 4, `${shape} should mix at least 4 distinct pixel sizes, got ${[...sizes].join(',')}`);
  }
});

test('symmetric shapes are exactly symmetric', () => {
  for (const shape of ['orb', 'pebble', 'drop', 'bloom', 'shield', 'spark', 'gem', 'tile', 'peak']) {
    const body = cells(pixelBodies[shape].body);
    for (const cell of body) {
      const [x, y] = cell.split(',').map(Number);
      assert.ok(body.has(`${GRID - 1 - x},${y}`), `${shape} is uneven at ${cell}`);
    }
  }
});

test('every shape has the same slightly larger, vertically elongated eyes', () => {
  for (const [shape, f] of Object.entries(faces)) {
    assert.deepEqual([f.w, f.h, f.gap], [4.5, 7.5, 3], shape);
    assert.ok(f.h / f.w > 1.6, `${shape} eyes should be vertically elongated`);
  }
});

test('eyes stay inside the silhouette at rest and a full gaze step in every straight direction', () => {
  // One full gaze step is 4 SVG units (4 / CELL micro-cells).
  const step = 4 / CELL;
  for (const [shape, f] of Object.entries(faces)) {
    const body = cells(pixelBodies[shape].body);
    for (const left of [f.x, f.x + f.w + f.gap]) {
      for (const [dx, dy] of [[0, 0], [step, 0], [-step, 0], [0, step], [0, -step]]) {
        const x0 = Math.floor(left + dx), x1 = Math.ceil(left + f.w + dx);
        const y0 = Math.floor(f.y + dy), y1 = Math.ceil(f.y + f.h + dy);
        for (let x = x0; x < x1; x++) for (let y = y0; y < y1; y++) {
          assert.ok(body.has(`${x},${y}`), `${shape} eye leaves the body at ${x},${y}`);
        }
      }
    }
  }
});

test('the corner badge never covers a resting eye', () => {
  // The badge is a 14-unit square at 34,34. The sprite is scaled about 24,24, so map its corner into micro-cells.
  const k = pixelScale(56);
  const left = (24 + (34 - 24) / k) / CELL, top = (24 + (34 - 24) / k) / CELL;
  for (const [shape, f] of Object.entries(faces)) {
    const right = f.x + f.w * 2 + f.gap, bottom = f.y + f.h;
    assert.ok(right <= left || bottom <= top, `${shape}: eye ends at ${right},${bottom}; badge starts at ${left.toFixed(2)},${top.toFixed(2)}`);
  }
});

test('each micro-pixel covers a whole number of half-points at every size in use', () => {
  for (const size of [18, 20, 26, 28, 30, 34, 36, 42, 52, 56, 58, 64, 72, 80, 144]) {
    const halfPoints = (size / GRID) * pixelScale(size) * 2;
    assert.ok(Math.abs(halfPoints - Math.round(halfPoints)) < 1e-9 && halfPoints >= 2, `${size}px`);
  }
});
