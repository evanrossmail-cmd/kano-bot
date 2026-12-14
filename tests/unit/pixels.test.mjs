import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CELL, GRID, faces, pixelScale, sprites } from '../../web/src/avatar/pixels.ts';
import {
  EYE_LEAD_X,
  EYE_LEAD_Y,
  EYE_NOTCH,
  MAX_PITCH,
  MAX_YAW,
  RASTER_LO,
  exportSolidsForNative,
  framePaths,
  OUTLINES,
  rasterPixel,
  renderSolid,
  solidFor,
  solidEyes,
  solidPaths,
} from '../../web/src/avatar/solid.ts';

/** The sprite's drawn cells as "x,y" micro-cell keys. */
const spriteCells = (rows) => {
  const filled = new Set();
  rows.forEach((row, y) => [...row].forEach((ch, x) => { if (ch !== '.') filled.add(`${x},${y}`); }));
  return filled;
};

/** A rendered frame's body pixels as "x,y" keys in frame units (top-left corner of each pixel). */
const bodyPixels = (f) => {
  const on = new Set();
  for (let j = 0; j < f.n; j++) for (let i = 0; i < f.n; i++) if (f.tone[j * f.n + i] >= 0) on.add(`${RASTER_LO + i * f.px},${RASTER_LO + j * f.px}`);
  return on;
};
const extent = (f) => {
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const key of bodyPixels(f)) { const [x, y] = key.split(',').map(Number); x0 = Math.min(x0, x); x1 = Math.max(x1, x + f.px); y0 = Math.min(y0, y); y1 = Math.max(y1, y + f.px); }
  return { x0, x1, y0, y1, w: x1 - x0, h: y1 - y0 };
};
const shapes = Object.keys(sprites);
const poses = [];
for (let yi = -2; yi <= 2; yi++) for (let pi = -2; pi <= 2; pi++) poses.push([(yi / 2) * MAX_YAW, (pi / 2) * MAX_PITCH]);

test('every avatar is one plain shape with a face, and no two are alike', () => {
  assert.deepEqual(Object.keys(sprites).sort(), Object.keys(faces).sort());
  const seen = new Set();
  for (const [shape, rows] of Object.entries(sprites)) {
    assert.ok(rows.length === GRID && rows.every((row) => row.length === GRID && /^[.#o]+$/.test(row)), `${shape} is not a ${GRID} by ${GRID} shape`);
    assert.ok(!rows.join('').includes('o'), `${shape} has no dark line details`);
    const body = spriteCells(rows);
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
    seen.add(rows.join());
  }
  assert.equal(seen.size, 12);
});

test('symmetric shapes are exactly symmetric', () => {
  for (const shape of ['orb', 'pebble', 'drop', 'bloom', 'shield', 'spark', 'gem', 'tile', 'peak']) {
    const body = spriteCells(sprites[shape]);
    for (const cell of body) {
      const [x, y] = cell.split(',').map(Number);
      assert.ok(body.has(`${GRID - 1 - x},${y}`), `${shape} is uneven at ${cell}`);
    }
  }
});

test('every shape has the same crisp 7x12 vertically elongated eyes on integer frame coordinates', () => {
  for (const [shape, f] of Object.entries(faces)) {
    assert.deepEqual([f.w, f.h, f.gap], [3.5, 6, 3], shape);
    assert.ok(f.h / f.w > 1.6, `${shape} eyes should be vertically elongated`);
    assert.equal((f.x * CELL) % 1, 0, `${shape} eye x should land on an integer frame unit`);
    assert.equal((f.y * CELL) % 1, 0, `${shape} eye y should land on an integer frame unit`);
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

test('every avatar is a solid whose resting silhouette is its sprite', () => {
  for (const shape of shapes) {
    const rest = renderSolid(shape, 0, 0, 1);
    const body = bodyPixels(rest);
    // The sprite's cells, in frame units, against the solid seen straight on: the same outline with its stair steps smoothed.
    const sprite = new Set();
    for (const key of spriteCells(sprites[shape])) {
      const [x, y] = key.split(',').map(Number);
      for (let dy = 0; dy < CELL; dy++) for (let dx = 0; dx < CELL; dx++) sprite.add(`${x * CELL + dx},${y * CELL + dy}`);
    }
    let both = 0;
    for (const k of body) if (sprite.has(k)) both++;
    const overlap = both / (body.size + sprite.size - both);
    // The pyramid is drawn a little narrower than its sprite, so its square sections still fit the frame when turned.
    assert.ok(overlap > (shape === 'peak' ? 0.8 : 0.88), `${shape} at rest should be its sprite (overlap ${overlap.toFixed(3)})`);
    const e = extent(rest);
    assert.ok(e.x0 >= 0 && e.y0 >= 0 && e.x1 <= 48 && e.y1 <= 48, `${shape} at rest leaves the frame`);
  }
});

test('turning is rigid: the sphere never changes outline, and solids of revolution keep theirs as they turn aside', () => {
  const rest = [...bodyPixels(renderSolid('orb', 0, 0, 1))].sort().join();
  for (const [yaw, pitch] of poses) assert.equal([...bodyPixels(renderSolid('orb', yaw, pitch, 1))].sort().join(), rest, `orb outline changed at ${yaw},${pitch}`);
  for (const shape of ['drop', 'pebble']) {
    const a = bodyPixels(renderSolid(shape, 0, 0, 1));
    for (const yaw of [MAX_YAW / 2, -MAX_YAW]) {
      const b = bodyPixels(renderSolid(shape, yaw, 0, 1));
      let diff = 0;
      for (const k of a) if (!b.has(k)) diff++;
      for (const k of b) if (!a.has(k)) diff++;
      assert.ok(diff / a.size < 0.01, `${shape} outline changed by ${diff} pixels turning ${yaw}`);
    }
  }
});

test('every avatar has real depth: turned all the way, none thins like a card or swells towards you', () => {
  for (const shape of shapes) {
    const rest = extent(renderSolid(shape, 0, 0, 1));
    for (const yaw of [MAX_YAW, -MAX_YAW]) {
      const turned = extent(renderSolid(shape, yaw, 0, 1));
      // A flat card would narrow to cos(33°) = 0.84 of its width; a solid shows its side instead (the star least,
      // as its arms thin towards their tips).
      assert.ok(turned.w / rest.w > (shape === 'spark' ? 0.86 : 0.9), `${shape} thins to ${(turned.w / rest.w).toFixed(2)} of its width turning ${yaw}`);
      // Turning side to side never changes a solid's height (no perspective swelling).
      assert.ok(Math.abs(turned.h - rest.h) <= 2, `${shape} height ${rest.h} -> ${turned.h} turning ${yaw}`);
    }
    for (const [yaw, pitch] of poses) {
      const e = extent(renderSolid(shape, yaw, pitch, 2));
      assert.ok(e.x0 >= -6 && e.y0 >= -6 && e.x1 <= 54 && e.y1 <= 54, `${shape} reaches ${JSON.stringify(e)} at ${yaw},${pitch}`);
    }
  }
});

test('the light comes from the top left and swings part of the way round with a turning solid', () => {
  // The sphere's lit cap (the shine, its glow and the two brightest levels).
  const litCentre = (f) => {
    let sx = 0, sy = 0, n = 0;
    for (let j = 0; j < f.n; j++) for (let i = 0; i < f.n; i++) { const t = f.tone[j * f.n + i]; if (t >= 0 && t <= 3) { sx += i; sy += j; n++; } }
    return [sx / n, sy / n];
  };
  const [rx, ry] = litCentre(renderSolid('orb', 0, 0, 1));
  assert.ok(rx < 32 && ry < 32, 'the lit cap is at the top left');
  // It glides with the turn (right, left, down, up), so a turning sphere is seen to turn, not just its eyes.
  const [ax] = litCentre(renderSolid('orb', MAX_YAW, 0, 1)), [bx] = litCentre(renderSolid('orb', -MAX_YAW, 0, 1));
  const [, cy] = litCentre(renderSolid('orb', 0, MAX_PITCH, 1)), [, dy] = litCentre(renderSolid('orb', 0, -MAX_PITCH, 1));
  assert.ok(ax > rx + 1.5 && bx < rx - 1.5 && cy > ry + 1.5 && dy < ry - 1.5, `the light glides with the sphere (${[ax, bx, cy, dy].map((v) => v.toFixed(1))})`);
  const changed = (a, b) => { let n = 0; for (let k = 0; k < a.tone.length; k++) if (a.tone[k] !== b.tone[k]) n++; return n; };
  assert.ok(changed(renderSolid('orb', 0, 0, 1), renderSolid('orb', MAX_YAW / 2, 0, 1)) > 400, 'half a turn visibly changes the sphere');
  // But not all the way: flat faces still darken as they turn away from it. On the cube, the side turned towards
  // the light (left) is lighter than the side turned away (right).
  const sideTone = (yaw, fromLeft) => {
    const f = renderSolid('tile', yaw, 0, 1);
    let sum = 0, n = 0;
    for (let j = 0; j < f.n; j++) {
      const row = [...Array(f.n).keys()].filter((i) => f.tone[j * f.n + i] >= 0);
      if (!row.length) continue;
      for (const i of fromLeft ? row.slice(0, 5) : row.slice(-5)) { sum += f.tone[j * f.n + i]; n++; }
    }
    return sum / n;
  };
  assert.ok(sideTone(-MAX_YAW, false) - sideTone(MAX_YAW, true) >= 2, 'a side facing away from the light is clearly darker');
});

test('a shine catches curved surfaces, clear of the eyes, and the surface is otherwise plain light and shade', () => {
  for (const shape of shapes) {
    const f = faces[shape];
    const eyes = [f.x, f.x + f.w + f.gap].map((x) => [x * CELL, f.y * CELL, (x + f.w) * CELL, (f.y + f.h) * CELL]);
    const rest = renderSolid(shape, 0, 0, 1);
    let shine = 0;
    for (let j = 0; j < rest.n; j++) for (let i = 0; i < rest.n; i++) {
      if (rest.tone[j * rest.n + i] < 0 || rest.tone[j * rest.n + i] > 1) continue;
      const x = RASTER_LO + i + 0.5, y = RASTER_LO + j + 0.5;
      if (!eyes.some(([a, b, c, d]) => x > a && x < c && y > b && y < d)) shine++;
    }
    // The cube has only flat faces and sharp corners, where a shine would be a stray pixel.
    if (shape === 'tile') {
      for (const [yaw, pitch] of poses) assert.ok(renderSolid('tile', yaw, pitch, 1).tone.every((t) => t !== 0 && t !== 1), 'no shine on the cube');
    } else if (['orb', 'drop', 'pebble', 'cloud', 'bloom', 'moon', 'leaf'].includes(shape)) {
      assert.ok(shine >= 20, `${shape} shows a shine at rest (${shine} pixels beside the eyes)`);
    }
  }
  // Surface-locked variable-size 3D blocks create subtle mosaic variation across flat faces too.
  const f = renderSolid('tile', 0, 0, 1);
  const front = new Set();
  for (let j = 16; j < 48; j++) for (let i = 16; i < 48; i++) front.add(f.tone[j * f.n + i]);
  assert.ok(front.size >= 2 && front.size <= 5, `the cube front shows surface-locked variable blocks (${front.size} tones)`);
});

test('the regular shapes are drawn geometrically and are exactly symmetric where they should be', () => {
  for (const shape of ['spark', 'drop', 'gem', 'shield', 'bloom']) {
    const f = renderSolid(shape, 0, 0, 1);
    for (let j = 0; j < f.n; j++) for (let i = 0; i < f.n; i++) {
      const mirror = f.n - 1 - i + Math.round((2 * (solidFor(shape).model.cx - 24)) / f.px);
      if (mirror < 0 || mirror >= f.n) continue;
      assert.equal(f.tone[j * f.n + i] >= 0, f.tone[j * f.n + mirror] >= 0, `${shape} outline is uneven at ${i},${j}`);
    }
  }
  // The star is a regular five-pointed star: its five points are equally far from its centre.
  const star = OUTLINES.spark;
  const { cx, cy } = { cx: 24, cy: 25.5 };
  const reach = [0, 1, 2, 3, 4].map((k) => {
    const a = -Math.PI / 2 + (k * 2 * Math.PI) / 5;
    let r = 0;
    while (star(cx + (r + 0.05) * Math.cos(a), cy + (r + 0.05) * Math.sin(a)) <= 0) r += 0.05;
    return r;
  });
  assert.ok(Math.max(...reach) - Math.min(...reach) < 0.2, `star points reach ${reach.map((r) => r.toFixed(2))}`);
  // The drop's sides run straight up into its point.
  const drop = OUTLINES.drop;
  const edge = (y) => { let x = 24; while (drop(x + 0.02, y) <= 0) x += 0.02; return x - 24; };
  const [a, b, c] = [6, 9, 12].map(edge);
  assert.ok(Math.abs((b - a) - (c - b)) < 0.1, `drop sides are straight near the point (${a.toFixed(2)}, ${b.toFixed(2)}, ${c.toFixed(2)})`);
});

test('the eyes ride on the surface with pixel-notched corners and lead the turning body', () => {
  for (const shape of shapes) {
    const f = faces[shape];
    const [l, r] = solidEyes(shape, 0, 0);
    const lx0 = f.x * CELL, ly0 = f.y * CELL, ew = f.w * CELL, eh = f.h * CELL;
    // 20-point notched polygon: top edge starts at (x + notch, y), bottom-right inner corner at (x + w - notch, y + h).
    assert.equal(l.length, 40, `${shape} left eye has 20 notched vertices`);
    assert.deepEqual([l[0], l[1], l[8], l[9], l[20], l[21], l[28], l[29]], [
      lx0 + EYE_NOTCH, ly0,
      lx0 + ew, ly0 + EYE_NOTCH,
      lx0 + ew - EYE_NOTCH, ly0 + eh,
      lx0, ly0 + eh - EYE_NOTCH,
    ], `${shape} left eye has 1px pixel-notched corners at rest`);
    assert.equal(r[0], (f.x + f.w + f.gap) * CELL + EYE_NOTCH, `${shape} right eye at rest`);
    for (const [yaw, pitch] of poses) {
      const body = bodyPixels(renderSolid(shape, yaw, pitch, 1));
      for (const eye of solidEyes(shape, yaw, pitch)) {
        let off = 0;
        for (let k = 0; k < eye.length; k += 2) {
          const x = Math.round(eye[k]), y = Math.round(eye[k + 1]);
          // Within a pixel of the body (outline points sit on its edge).
          if (![[0, 0], [-1, 0], [0, -1], [-1, -1]].some(([dx, dy]) => body.has(`${x + dx},${y + dy}`))) off++;
        }
        assert.ok(off <= 1, `${shape} eye leaves the surface at ${yaw.toFixed(2)},${pitch.toFixed(2)} (${off} points)`);
      }
    }
    // Turned, the eye moves with the surface, and eye-lead carries it slightly further than the body.
    const rigidRight = solidEyes(shape, MAX_YAW, 0, 0, 0)[0][0];
    const leadRight = solidEyes(shape, MAX_YAW, 0, 1, 0)[0][0];
    assert.ok(rigidRight > l[0] + 2, `${shape} eye should move with the turn`);
    assert.ok(Math.abs((leadRight - rigidRight) - EYE_LEAD_X) < 1e-6, `${shape} eye leads body by EYE_LEAD_X`);
  }
});

test('the picture is pixels: half a sprite pixel once that lands on whole half-points, a whole one below', () => {
  for (const size of [18, 20, 26, 28, 30, 34, 36, 42, 52, 56, 58, 64, 72, 80, 144]) {
    const px = rasterPixel(size, pixelScale(size));
    const halfPoints = (size / GRID) * pixelScale(size) * 2;
    assert.equal(px, halfPoints >= 4 ? 1 : 2, `${size}px`);
  }
  const p = framePaths(renderSolid('orb', 0.3, 0.1, 2));
  for (const [, x, y, w, h] of `${p.base}`.matchAll(/M(-?\d+) (-?\d+)h(\d+)v(\d+)/g)) {
    assert.ok(Number(x) % 2 === 0 && Number(y) % 2 === 0 && Number(w) % 2 === 0 && Number(h) === 2, 'whole sprite pixels');
  }
  // A pose drawn once is remembered.
  assert.equal(solidPaths('gem', 0.2, 0.1, 1), solidPaths('gem', 0.2, 0.1, 1));
});

test('the Mac and iOS apps get the same solids', () => {
  const data = exportSolidsForNative();
  assert.deepEqual(Object.keys(data.shapes).sort(), shapes.slice().sort());
  assert.equal(data.eyeLeadX, EYE_LEAD_X);
  assert.equal(data.eyeLeadY, EYE_LEAD_Y);
  for (const [shape, s] of Object.entries(data.shapes)) {
    assert.equal(s.eyes.length, 2);
    assert.ok(s.eyes.every((e) => e.length === 60), `${shape} eyes`);
    assert.equal(typeof s.seed, 'number', `${shape} seed`);
    if (s.op === 'sphere' || s.op === 'box') assert.equal(s.field, null);
    else assert.equal(Buffer.from(s.field, 'base64').length, data.grid.n * data.grid.n * 2, `${shape} field`);
  }
  assert.equal(data.shapes.leaf.veins.length, 0);
  assert.equal(data.tones.length, 8);
  assert.ok(data.follow > 0 && data.follow < 1 && data.shine.length === 2, 'the turning light and the shine');
});
