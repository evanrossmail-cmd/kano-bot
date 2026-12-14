import type { AvatarShape } from '@shared/types';
import { CELL, GRID, faces, sprites } from './pixels';

/**
 * Avatars as real solids.
 *
 * Every avatar is a closed 3D object: the orb is a sphere, the tile a cube, the peak a four-sided pyramid, the
 * gem an eight-sided crystal, the drop and pebble solids of revolution, and the star, cloud, flower, moon, leaf
 * and shield their outlines inflated into rounded solids. Each is described by a signed distance function and
 * drawn by casting a ray through every pixel, so what you see is the object itself: turning it is a rigid
 * rotation about its centre (no stretching, no swelling, the sphere's outline never changes), nearer parts hide
 * farther ones.
 *
 * The picture is a grid of square pixels (half a sprite pixel on larger avatars, a whole one on small ones) in
 * a few terraced tones over the agent's colour, so at rest it is crisp pixel art, with a small shine where the
 * light catches the surface. The light comes from the top left and swings three quarters of the way round with
 * the solid, so the shading and the shine glide across a turning sphere (whose outline never changes) while flat
 * faces still brighten and darken as they turn. The eyes are points on the surface, turned with it and drawn on
 * top.
 *
 * The Mac app renders from the same data (`exportSolidsForNative`, written to Characters/models.json).
 */

export const MAX_YAW = 0.58; // ~33°
export const MAX_PITCH = 0.40; // ~23°
/** Extra gaze travel (in frame units) so eyes lead the turning 3D body. */
export const EYE_LEAD_X = 2.8;
export const EYE_LEAD_Y = 1.8;
/** Corner notch size (in frame units) for pixel-rounded eyes. */
export const EYE_NOTCH = 1;

const LIGHT_LEN = Math.hypot(-0.45, -0.6, 0.66);
/** The light at rest: from the top left and in front. */
export const LIGHT = [-0.45 / LIGHT_LEN, -0.6 / LIGHT_LEN, 0.66 / LIGHT_LEN] as const;
/** How far the light swings round with a turning solid (0: fixed, 1: turns with it). */
export const FOLLOW = 0.75;

/**
 * Tones over the body colour (+ white, - black): the shine's bright centre, the glow around it, then the six light
 * levels from brightest to darkest.
 */
export const TONES = [0.5, 0.3, 0.18, 0.08, 0, -0.1, -0.2, -0.32] as const;
/** Light levels separating levels 1..6. */
const STEPS = [0.8, 0.55, 0.25, -0.05, -0.35] as const;
/** Surfaces turning away towards the outline darken by this much (times (1 - facing)³). */
const RIM = 0.3;
/** How squarely a curved surface must face the light to catch the shine (its centre, then the glow around it). */
const SHINE = [0.985, 0.93] as const;
/** The darker detail (the leaf's vein): black at this opacity. */
export const DARK_OPACITY = 0.42;
/** Tone index used for the darker detail. */
export const DARK = TONES.length;

/** The drawn area in frame units: 8 beyond the 48-unit frame on every side, so a turning solid is never cut. */
export const RASTER_LO = -8;
export const RASTER_SPAN = 64;

/** The distance grids: 0.5 units, 8 units of margin around the frame. */
const STEP = 0.5;
const PAD = 8;
const N = (48 + 2 * PAD) / STEP; // 128
/**
 * Grid values are stored as whole 1/256 units, fine enough that a flat face shades evenly, and so the web and the
 * Mac sample exactly the same numbers.
 */
const QUANT = 256;

export type SolidOp = 'sphere' | 'box' | 'revolve' | 'square' | 'octagon' | 'inflate';

export interface SolidModel {
  shape: AvatarShape;
  op: SolidOp;
  /** The turning centre in frame units. */
  cx: number;
  cy: number;
  /** sphere: radius. box: half size. inflate: rounding radius (half the thickness). */
  a: number;
  /** box: edge rounding. inflate: depth squash (1 = round). */
  b: number;
  /** No part of the solid is farther than this from its centre. */
  bound: number;
  /** The outline's signed distance (units × 32, negative inside) on an N × N grid, or null for sphere and box. */
  field: Int16Array | null;
  /** Darker lines painted on the front and back (the leaf's vein): [x1, y1, x2, y2, half width] in frame units. */
  veins: number[][];
  /** Deterministic 32-bit seed for surface-locked variable-size 3D pixel blocks. */
  seed: number;
  /** Each eye's pixel-notched outline on the surface: 20 points (x, y, z), clockwise from the top-left notch, about the centre. */
  eyes: [Float64Array, Float64Array];
}

// ---------- the outlines ----------

/** A 2D signed distance in frame units (negative inside). */
type Outline = (x: number, y: number) => number;

const circle = (cx: number, cy: number, r: number): Outline => (x, y) => Math.hypot(x - cx, y - cy) - r;

function roundBox(cx: number, cy: number, hw: number, hh: number, r: number): Outline {
  return (x, y) => {
    const qx = Math.abs(x - cx) - hw + r, qy = Math.abs(y - cy) - hh + r;
    return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
  };
}

function polygon(v: number[][]): Outline {
  return (px, py) => {
    let d = (px - v[0][0]) ** 2 + (py - v[0][1]) ** 2, s = 1;
    for (let i = 0, j = v.length - 1; i < v.length; j = i, i++) {
      const ex = v[j][0] - v[i][0], ey = v[j][1] - v[i][1], wx = px - v[i][0], wy = py - v[i][1];
      const t = Math.max(0, Math.min(1, (wx * ex + wy * ey) / (ex * ex + ey * ey)));
      d = Math.min(d, (wx - ex * t) ** 2 + (wy - ey * t) ** 2);
      const c1 = py >= v[i][1], c2 = py < v[j][1], c3 = ex * wy > ey * wx;
      if ((c1 && c2 && c3) || (!c1 && !c2 && !c3)) s = -s;
    }
    return s * Math.sqrt(d);
  };
}

/** Union with the seams filled in over a width of k. */
function blend(k: number, ...parts: Outline[]): Outline {
  return (x, y) => parts.reduce((d, f) => {
    const e = f(x, y), h = Math.max(k - Math.abs(d - e), 0) / k;
    return Math.min(d, e) - (h * h * k) / 4;
  }, Infinity);
}

/** A regular five-pointed star, one point up, with slightly rounded points. */
function star(cx: number, cy: number, outer: number, inner: number, round: number): Outline {
  const v = Array.from({ length: 10 }, (_, k) => {
    const a = -Math.PI / 2 + (k * Math.PI) / 5, r = k % 2 ? inner : outer - round;
    return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
  });
  const p = polygon(v);
  return (x, y) => p(x, y) - round;
}

/** A round body with straight sides running up into a point (a circle and a smaller one, joined by tangents). */
function teardrop(cx: number, bodyY: number, body: number, tip: number, height: number): Outline {
  const b = (body - tip) / height, a = Math.sqrt(1 - b * b);
  return (x, y) => {
    const px = Math.abs(x - cx), py = bodyY - y, k = -b * px + a * py;
    if (k < 0) return Math.hypot(px, py) - body;
    if (k > a * height) return Math.hypot(px, py - height) - tip;
    return a * px + b * py - body;
  };
}

/** A heater shield: a square top whose sides curve in to meet in a point at the bottom, corners slightly rounded. */
function shieldOutline(): Outline {
  const round = 1.5, side: number[][] = [];
  // Each side leaves the square top straight down, then bends (a cubic curve) into the point.
  const p0 = [46.5, 19], p1 = [46.5, 29], p2 = [35, 38], p3 = [24, 46.4];
  for (let k = 0; k <= 16; k++) {
    const t = k / 16, u = 1 - t;
    side.push([0, 1].map((i) => u * u * u * p0[i] + 3 * u * u * t * p1[i] + 3 * u * t * t * p2[i] + t * t * t * p3[i]));
  }
  const right = [[46.5, round], ...side], left = right.slice(0, -1).reverse().map(([x, y]) => [48 - x, y]);
  const p = polygon([...right, ...left]);
  return (x, y) => p(x, y) - round;
}

/** A pointed oval along the diagonal: two circles' overlap. */
function leafOutline(): Outline {
  const half = Math.hypot(23, 23), width = 17, r = (half * half + width * width) / (2 * width), off = (r - width) / Math.SQRT2;
  const a = circle(24 + off, 24 + off, r), b = circle(24 - off, 24 - off, r);
  return (x, y) => Math.max(a(x, y), b(x, y));
}

/** A crescent: a disc with a smaller disc bitten from its top right, horns slightly rounded. */
function moonOutline(): Outline {
  const outer = circle(24, 24, 23), bite = circle(38, 9, 15);
  return (x, y) => Math.max(outer(x, y), -bite(x, y)) - 1;
}

/**
 * The outlines the solids are made from, drawn geometrically so they are smooth and regular. The 24 × 24 sprites in
 * pixels.ts are these outlines sampled at each sprite pixel's centre.
 */
export const OUTLINES: Partial<Record<AvatarShape, Outline>> = {
  spark: star(24, 25.5, 25, 13.75, 1),
  drop: teardrop(24, 28.5, 19, 1, 26.5),
  gem: (() => { const p = polygon([[24, 0.6], [47.4, 20], [47.4, 28], [24, 47.4], [0.6, 28], [0.6, 20]]); return (x: number, y: number) => p(x, y) - 0.5; })(),
  shield: shieldOutline(),
  moon: moonOutline(),
  cloud: blend(4, roundBox(24, 29.5, 24, 10.5, 9), circle(19, 17.5, 13.5), circle(37.5, 21.5, 10)),
  bloom: blend(3, circle(13, 13, 13), circle(35, 13, 13), circle(13, 35, 13), circle(35, 35, 13), circle(24, 24, 13)),
  leaf: leafOutline(),
};

// ---------- building the solids ----------

interface Recipe {
  op: SolidOp;
  a?: number;
  b?: number;
  /** Where the outline comes from: a geometric outline above, or the sprite's half-width profile smoothed. */
  outline?: 'geometric' | 'profile';
  /** Smoothing of the sprite profile's stair steps (units). */
  sigma?: number;
  /** Narrows a profile (a pyramid's square sections grow wider as it turns). */
  widthScale?: number;
  /** Eyes on a flat plane fitted to the surface, so they don't fold over facet edges. */
  flatEyes?: boolean;
}

const RECIPES: Record<AvatarShape, Recipe> = {
  orb: { op: 'sphere', a: 24 },
  tile: { op: 'box', a: 20, b: 1.5 },
  pebble: { op: 'revolve', outline: 'profile', sigma: 1.6 },
  peak: { op: 'square', outline: 'profile', sigma: 3.4, widthScale: 0.84 },
  drop: { op: 'revolve', outline: 'geometric' },
  gem: { op: 'octagon', outline: 'geometric', flatEyes: true },
  spark: { op: 'inflate', a: 9, outline: 'geometric', flatEyes: true },
  cloud: { op: 'inflate', a: 13, outline: 'geometric' },
  bloom: { op: 'inflate', a: 11, outline: 'geometric', flatEyes: true },
  moon: { op: 'inflate', a: 12, outline: 'geometric' },
  leaf: { op: 'inflate', a: 11, outline: 'geometric' },
  shield: { op: 'inflate', a: 12, outline: 'geometric' },
};

/** Frame position of grid sample i. */
const sampleAt = (i: number) => (i + 0.5) * STEP - PAD;

function fieldOf(outline: Outline): Int16Array {
  const out = new Int16Array(N * N);
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) out[j * N + i] = Math.max(-32000, Math.min(32000, Math.round(outline(sampleAt(i), sampleAt(j)) * QUANT)));
  return out;
}

/**
 * A symmetric sprite's half-width at each height, smoothed: the profile a solid of revolution (or a pyramid) is
 * turned from. Its distance is measured from the smooth curve itself, so the surface has no steps.
 */
function profileField(rows: string[], sigma: number, widthScale: number): Int16Array {
  let top = -1, bottom = -1;
  const width = rows.map((r) => [...r].filter((c) => c !== '.').length);
  width.forEach((w, j) => { if (w) { if (top < 0) top = j; bottom = j; } });
  const y0 = top * CELL, y1 = (bottom + 1) * CELL;
  const halfAt = (y: number) => width[Math.floor(Math.min(y1 - 0.01, Math.max(y0, y)) / CELL)] * (CELL / 2);
  const per = 8, table = new Float64Array(Math.ceil((y1 - y0) * per) + 1);
  for (let k = 0; k < table.length; k++) {
    let s = 0, ws = 0;
    for (let t = -3 * sigma; t <= 3 * sigma; t += 0.125) { const w = Math.exp(-(t * t) / (2 * sigma * sigma)); s += halfAt(y0 + k / per + t) * w; ws += w; }
    table[k] = (s / ws) * widthScale;
  }
  const at = (k: number) => table[Math.max(0, Math.min(table.length - 1, k))];
  const out = new Int16Array(N * N);
  for (let j = 0; j < N; j++) {
    const y = sampleAt(j), k = Math.round((Math.max(y0, Math.min(y1, y)) - y0) * per);
    const w = at(k), slope = (at(k + 1) - at(k - 1)) * (per / 2);
    for (let i = 0; i < N; i++) {
      const side = (Math.abs(sampleAt(i) - 24) - w) / Math.sqrt(1 + slope * slope);
      const d = Math.max(side, y0 - y, y - y1);
      out[j * N + i] = Math.max(-32000, Math.min(32000, Math.round(d * QUANT)));
    }
  }
  return out;
}

/** The centre of the outline's bounding box, to the nearest half unit. */
function centreOf(field: Int16Array) {
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    if (field[j * N + i] > 0) continue;
    x0 = Math.min(x0, sampleAt(i)); x1 = Math.max(x1, sampleAt(i)); y0 = Math.min(y0, sampleAt(j)); y1 = Math.max(y1, sampleAt(j));
  }
  return { cx: Math.round(x0 + x1) / 2, cy: Math.round(y0 + y1) / 2 };
}

type Sdf = (x: number, y: number, z: number) => number;

/** Bilinear sample of a stored grid at frame units; beyond the grid, the distance to it is added. */
function sampler(g: Int16Array) {
  const k = 1 / QUANT;
  return (x: number, y: number) => {
    const X = (x + PAD) / STEP - 0.5, Y = (y + PAD) / STEP - 0.5;
    const gx = X < 0 ? 0 : X > N - 1.0001 ? N - 1.0001 : X, gy = Y < 0 ? 0 : Y > N - 1.0001 ? N - 1.0001 : Y;
    const ix = gx | 0, iy = gy | 0, fx = gx - ix, fy = gy - iy, o = iy * N + ix;
    const v = ((g[o] * (1 - fx) + g[o + 1] * fx) * (1 - fy) + (g[o + N] * (1 - fx) + g[o + N + 1] * fx) * fy) * k;
    return gx === X && gy === Y ? v : v + Math.hypot(X - gx, Y - gy) * STEP;
  };
}

const OCT = 1 / Math.cos(Math.PI / 8);

/** The solid's signed distance at a point about its centre (an estimate that never overshoots). */
export function solidSdf(m: SolidModel): Sdf {
  const { a, b, cx, cy } = m;
  switch (m.op) {
    case 'sphere':
      return (x, y, z) => Math.sqrt(x * x + y * y + z * z) - a;
    case 'box':
      return (x, y, z) => {
        const qx = Math.abs(x) - a + b, qy = Math.abs(y) - a + b, qz = Math.abs(z) - a + b;
        const mx = qx > 0 ? qx : 0, my = qy > 0 ? qy : 0, mz = qz > 0 ? qz : 0;
        return Math.sqrt(mx * mx + my * my + mz * mz) + Math.min(Math.max(qx, qy, qz), 0) - b;
      };
  }
  const f = sampler(m.field!);
  switch (m.op) {
    case 'revolve':
      return (x, y, z) => f(cx + Math.sqrt(x * x + z * z), cy + y);
    case 'square':
      return (x, y, z) => f(cx + Math.max(Math.abs(x), Math.abs(z)), cy + y);
    case 'octagon':
      return (x, y, z) => {
        const ax = Math.abs(x), az = Math.abs(z);
        return f(cx + Math.max(ax, az, (ax + az) * Math.SQRT1_2), cy + y);
      };
    default: {
      // A rounded slab: the outline shrunk by `a`, then every point within `a` of it (depth squashed by `b`).
      const q = b || 1, k = q < 1 ? q : 1;
      return (x, y, z) => {
        const p = f(cx + x, cy + y) + a, zz = Math.abs(z) / q, mp = p > 0 ? p : 0;
        return (Math.sqrt(mp * mp + zz * zz) + Math.min(Math.max(p, zz), 0) - a) * k;
      };
    }
  }
}

function boundOf(m: SolidModel): number {
  if (m.op === 'sphere') return m.a + 1;
  if (m.op === 'box') return m.a * Math.sqrt(3) + 1;
  let r = 0;
  const g = m.field!;
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    if (g[j * N + i] > QUANT / 2) continue;
    const x = Math.abs(sampleAt(i) - m.cx), y = sampleAt(j) - m.cy;
    const across = m.op === 'square' ? x * Math.SQRT2 : m.op === 'octagon' ? x * OCT : x;
    r = Math.max(r, m.op === 'inflate' ? Math.hypot(x, y, m.a * (m.b || 1)) : Math.hypot(across, y));
  }
  return r + 1.5;
}

/**
 * Each eye's pixel-rounded outline relative to its top-left corner: a rectangle with crisp 1-unit square corner
 * notches, plus edge mid/quarter samples so it wraps cleanly over curved 3D solids (20 points clockwise).
 */
function eyeRing(w: number, h: number, notch = EYE_NOTCH): [number, number][] {
  const n = Math.min(notch, w / 3, h / 3);
  const mx = w / 2;
  const q1 = n + (h - 2 * n) * 0.25;
  const q2 = h / 2;
  const q3 = n + (h - 2 * n) * 0.75;
  return [
    [n, 0], [mx, 0], [w - n, 0],
    [w - n, n], [w, n],
    [w, q1], [w, q2], [w, q3],
    [w, h - n], [w - n, h - n],
    [w - n, h], [mx, h], [n, h],
    [n, h - n], [0, h - n],
    [0, q3], [0, q2], [0, q1],
    [0, n], [n, n],
  ];
}

export function restEyeRects(shape: AvatarShape) {
  const f = faces[shape];
  return [f.x, f.x + f.w + f.gap].map((x) => ({ x: x * CELL, y: f.y * CELL, w: f.w * CELL, h: f.h * CELL }));
}

function shapeSeed(shape: string): number {
  let h = 7;
  for (let i = 0; i < shape.length; i++) h = (Math.imul(h, 31) + shape.charCodeAt(i)) | 0;
  return h;
}

function placeEyes(m: SolidModel, sdf: Sdf, flat: boolean): [Float64Array, Float64Array] {
  return restEyeRects(m.shape).map((r) => {
    const ring = eyeRing(r.w, r.h);
    const pts = new Float64Array(ring.length * 3);
    ring.forEach(([dx, dy], k) => {
      const x = r.x + dx - m.cx, y = r.y + dy - m.cy;
      // Edge points are moved a hair inwards to find the surface, then put back on the outline.
      const xi = x + (dx <= 0.01 ? 0.3 : dx >= r.w - 0.01 ? -0.3 : 0);
      const yi = y + (dy <= 0.01 ? 0.3 : dy >= r.h - 0.01 ? -0.3 : 0);
      let z = m.bound;
      for (let s = 0; s < 400; s++) { const d = sdf(xi, yi, z); if (d < 0.005) break; z -= Math.max(d, 0.005); }
      pts[k * 3] = x; pts[k * 3 + 1] = y; pts[k * 3 + 2] = z;
    });
    if (flat) {
      // Least-squares plane z = p + q x + r y through the samples.
      let sx = 0, sy = 0, sz = 0, sxx = 0, sxy = 0, syy = 0, sxz = 0, syz = 0;
      const n = ring.length;
      for (let k = 0; k < n; k++) {
        const x = pts[k * 3], y = pts[k * 3 + 1], z = pts[k * 3 + 2];
        sx += x; sy += y; sz += z; sxx += x * x; sxy += x * y; syy += y * y; sxz += x * z; syz += y * z;
      }
      const A = [[n, sx, sy], [sx, sxx, sxy], [sy, sxy, syy]], B = [sz, sxz, syz];
      const det = (M: number[][]) => M[0][0] * (M[1][1] * M[2][2] - M[1][2] * M[2][1]) - M[0][1] * (M[1][0] * M[2][2] - M[1][2] * M[2][0]) + M[0][2] * (M[1][0] * M[2][1] - M[1][1] * M[2][0]);
      const D = det(A);
      const solve = (c: number) => det(A.map((row, i) => row.map((v, j) => (j === c ? B[i] : v)))) / D;
      const p = solve(0), q = solve(1), s = solve(2);
      for (let k = 0; k < n; k++) pts[k * 3 + 2] = p + q * pts[k * 3] + s * pts[k * 3 + 1];
    }
    return pts;
  }) as [Float64Array, Float64Array];
}

function buildSolid(shape: AvatarShape): SolidModel {
  const recipe = RECIPES[shape];
  const field = recipe.outline === 'profile' ? profileField(sprites[shape], recipe.sigma ?? 1.6, recipe.widthScale ?? 1)
    : recipe.outline === 'geometric' ? fieldOf(OUTLINES[shape]!)
    : null;
  const { cx, cy } = field ? centreOf(field) : { cx: 24, cy: 24 };
  const m: SolidModel = {
    shape, op: recipe.op, cx: recipe.op === 'revolve' ? 24 : cx, cy, a: recipe.a ?? 0, b: recipe.b ?? 0, bound: 0, field,
    veins: [], seed: shapeSeed(shape), eyes: [new Float64Array(0), new Float64Array(0)],
  };
  m.bound = boundOf(m);
  m.eyes = placeEyes(m, solidSdf(m), !!recipe.flatEyes);
  return m;
}

const models = new Map<AvatarShape, { model: SolidModel; sdf: Sdf }>();

/** The solid for a shape, built the first time it is needed. */
export function solidFor(shape: AvatarShape) {
  let s = models.get(shape);
  if (!s) {
    const model = buildSolid(shape in RECIPES ? shape : 'orb');
    s = { model, sdf: solidSdf(model) };
    models.set(shape, s);
  }
  return s;
}

// ---------- drawing ----------

/**
 * Tone for a surface (an index into TONES): the shine where it faces the light squarely (curved solids only; on
 * a cube it would be a stray pixel at a corner), otherwise one of six light levels, darkened towards the outline.
 */
export function toneFor(light: number, facing: number, shiny: boolean): number {
  if (shiny && light > SHINE[0]) return 0;
  if (shiny && light > SHINE[1]) return 1;
  const away = 1 - (facing > 0 ? facing : 0);
  const v = light - RIM * away * away * away;
  return v > STEPS[0] ? 2 : v > STEPS[1] ? 3 : v > STEPS[2] ? 4 : v > STEPS[3] ? 5 : v > STEPS[4] ? 6 : 7;
}

function onVein(veins: number[][], x: number, y: number): boolean {
  for (const [x1, y1, x2, y2, w] of veins) {
    const ex = x2 - x1, ey = y2 - y1, t = Math.max(0, Math.min(1, ((x - x1) * ex + (y - y1) * ey) / (ex * ex + ey * ey)));
    if (Math.hypot(x - x1 - ex * t, y - y1 - ey * t) < w) return true;
  }
  return false;
}

/** The light in view space for a pose: LIGHT swung FOLLOW of the way round with the solid. */
export function lightFor(yaw: number, pitch: number): [number, number, number] {
  const cyw = Math.cos(yaw), syw = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch), k = FOLLOW;
  const [x, y, z] = LIGHT;
  const rx = x * cyw + z * syw, zz = -x * syw + z * cyw;
  const ry = y * cp + zz * sp, rz = -y * sp + zz * cp;
  const ox = x + (rx - x) * k, oy = y + (ry - y) * k, oz = z + (rz - z) * k, l = Math.hypot(ox, oy, oz);
  return [ox / l, oy / l, oz / l];
}

export interface SolidFrame {
  /** Pixel size in frame units (1 or 2) and pixels per side. */
  px: number;
  n: number;
  /** Tone index per pixel (row by row from RASTER_LO), -1 for none. */
  tone: Int8Array;
}

function hash3(ix: number, iy: number, iz: number, seed: number): number {
  let h = (Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(iz, 2147483647) + Math.imul(seed, 1597334677)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/**
 * Surface-locked variable-size 3D pixel blocks (8u / 6u / 4u / 2u) projected triplanarly onto the solid's own
 * coordinates, so blocks rotate rigidly with the 3D object with zero shimmer.
 */
function surfaceBlock3D(x: number, y: number, z: number, nx: number, ny: number, nz: number, seed: number) {
  const ax = Math.abs(nx), ay = Math.abs(ny), az = Math.abs(nz);
  let u: number, v: number, faceId: number;
  if (az >= ax && az >= ay) { u = x; v = y; faceId = nz >= 0 ? 1 : 2; }
  else if (ax >= ay) { u = z; v = y; faceId = nx >= 0 ? 3 : 4; }
  else { u = x; v = z; faceId = ny >= 0 ? 5 : 6; }

  const u8 = Math.floor((u + 40) / 8), v8 = Math.floor((v + 40) / 8);
  if (hash3(u8, v8, faceId, (seed + 11) | 0) < 0.28) {
    return { key: (faceId << 20) | ((u8 + 32) << 10) | (v8 + 32) | (1 << 24), nudge: (hash3(u8, v8, faceId, (seed + 91) | 0) - 0.5) * 0.24, sz: 8 };
  }
  const u6 = Math.floor((u + 40) / 6), v6 = Math.floor((v + 40) / 6);
  if (hash3(u6, v6, faceId, (seed + 22) | 0) < 0.42) {
    return { key: (faceId << 20) | ((u6 + 32) << 10) | (v6 + 32) | (2 << 24), nudge: (hash3(u6, v6, faceId, (seed + 92) | 0) - 0.5) * 0.24, sz: 6 };
  }
  const u4 = Math.floor((u + 40) / 4), v4 = Math.floor((v + 40) / 4);
  if (hash3(u4, v4, faceId, (seed + 33) | 0) < 0.62) {
    return { key: (faceId << 20) | ((u4 + 32) << 10) | (v4 + 32) | (3 << 24), nudge: (hash3(u4, v4, faceId, (seed + 93) | 0) - 0.5) * 0.22, sz: 4 };
  }
  const u2 = Math.floor((u + 40) / 2), v2 = Math.floor((v + 40) / 2);
  return { key: (faceId << 20) | ((u2 + 32) << 10) | (v2 + 32) | (4 << 24), nudge: (hash3(u2, v2, faceId, (seed + 94) | 0) - 0.5) * 0.20, sz: 2 };
}

/**
 * Draws the solid turned by yaw (positive: towards the right) and pitch (positive: looking down), seen straight on
 * with no perspective, so it turns rigidly about its centre and keeps its size.
 */
export function renderSolid(shape: AvatarShape, yaw: number, pitch: number, px: 1 | 2 = 1): SolidFrame {
  const { model: m, sdf } = solidFor(shape);
  const n = RASTER_SPAN / px;
  const tone = new Int8Array(n * n).fill(-1);
  const blockKeys = new Int32Array(n * n);
  const blockStats = new Map<number, { sumL: number; sumVz: number; cnt: number; nudge: number; sz: number }>();
  const cyw = Math.cos(yaw), syw = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
  // The view ray (0, 0, -1) in the solid's own coordinates.
  const dx = cp * syw, dy = sp, dz = -cp * cyw;
  const B = m.bound, e = 0.5, fit = m.op === 'sphere' || m.op === 'box' ? 1 : m.op === 'inflate' ? 0.95 : 0.85;
  const veins = m.veins, cx = m.cx, cy = m.cy, shiny = m.op !== 'box', seed = m.seed;
  const [lx, ly, lz] = lightFor(yaw, pitch);
  for (let j = 0; j < n; j++) {
    const v = RASTER_LO + (j + 0.5) * px - m.cy;
    for (let i = 0; i < n; i++) {
      const u = RASTER_LO + (i + 0.5) * px - m.cx;
      const rr = B * B - u * u - v * v;
      if (rr <= 0) continue;
      const half = Math.sqrt(rr);
      // Where the ray enters the bounding sphere, in the solid's coordinates.
      const z1 = v * sp + half * cp;
      const ox = u * cyw - z1 * syw, oy = v * cp - half * sp, oz = u * syw + z1 * cyw;
      let t = 0, hit = false;
      for (let k = 0; k < 96 && t < 2 * half; k++) {
        const d = sdf(ox + dx * t, oy + dy * t, oz + dz * t);
        if (d < 0.015) { hit = true; break; }
        t += d * fit;
      }
      if (!hit) continue;
      const idx = j * n + i;
      const x = ox + dx * t, y = oy + dy * t, z = oz + dz * t;
      const a = sdf(x + e, y - e, z - e), b = sdf(x - e, y - e, z + e), c = sdf(x - e, y + e, z - e), d = sdf(x + e, y + e, z + e);
      let nx = a - b - c + d, ny = -a - b + c + d, nz = -a + b - c + d;
      const len = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
      nx /= len; ny /= len; nz /= len;
      if (veins.length && (nz > 0.2 || nz < -0.2) && onVein(veins, x + cx, y + cy)) { tone[idx] = DARK; continue; }
      // The normal in view space.
      const vx = nx * cyw + nz * syw, zz = -nx * syw + nz * cyw;
      const vy = ny * cp + zz * sp, vz = -ny * sp + zz * cp;
      const lit = vx * lx + vy * ly + vz * lz;
      const blk = surfaceBlock3D(x, y, z, nx, ny, nz, seed);
      blockKeys[idx] = blk.key;
      let st = blockStats.get(blk.key);
      if (!st) {
        st = { sumL: 0, sumVz: 0, cnt: 0, nudge: blk.nudge, sz: blk.sz };
        blockStats.set(blk.key, st);
      }
      st.sumL += lit;
      st.sumVz += vz;
      st.cnt++;
    }
  }
  const blockTone = new Map<number, number>();
  for (const [key, st] of blockStats.entries()) {
    const avgL = st.sumL / st.cnt + st.nudge;
    const avgVz = st.sumVz / st.cnt;
    blockTone.set(key, toneFor(avgL, avgVz, shiny && st.sz <= 6));
  }
  for (let idx = 0; idx < n * n; idx++) {
    const k = blockKeys[idx];
    if (k !== 0) tone[idx] = blockTone.get(k)!;
  }
  return { px, n, tone };
}

/**
 * Both eyes turned with the solid, with optional extra gaze lead (eyeX, eyeY in [-1, 1]) so eyes move slightly
 * more than the turning body: 20 pixel-notched points each as [x0, y0, x1, y1, ...] in frame units.
 */
export function solidEyes(shape: AvatarShape, yaw: number, pitch: number, eyeX = 0, eyeY = 0): [number[], number[]] {
  const { model: m } = solidFor(shape);
  const cyw = Math.cos(yaw), syw = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
  const leadX = eyeX * EYE_LEAD_X;
  const leadY = eyeY * EYE_LEAD_Y;
  return m.eyes.map((p) => {
    const out: number[] = [];
    for (let k = 0; k < p.length; k += 3) {
      const x = p[k], y = p[k + 1], z = p[k + 2];
      const zz = -x * syw + z * cyw;
      out.push(m.cx + x * cyw + z * syw + leadX, m.cy + y * cp + zz * sp + leadY);
    }
    return out;
  }) as [number[], number[]];
}

/** SVG path for an eye outline, relative to an origin. */
export function eyePath(points: number[], ox = 0, oy = 0): string {
  let d = `M${(points[0] - ox).toFixed(2)} ${(points[1] - oy).toFixed(2)}`;
  for (let i = 2; i < points.length; i += 2) d += `L${(points[i] - ox).toFixed(2)} ${(points[i + 1] - oy).toFixed(2)}`;
  return `${d}Z`;
}

export interface SolidPaths {
  /** Every pixel of the body, in the body colour. */
  base: string;
  /** One path per entry of TONES. */
  tones: string[];
  /** The darker detail. */
  dark: string;
}

/** A frame as SVG paths: each row's runs of one tone joined into rectangles. */
export function framePaths(f: SolidFrame): SolidPaths {
  const base: string[] = [], tones: string[][] = Array.from({ length: DARK + 1 }, () => []);
  const { n, px, tone } = f;
  for (let j = 0; j < n; j++) {
    const y = RASTER_LO + j * px, row = j * n;
    for (let i = 0; i < n;) {
      const t = tone[row + i];
      if (t < 0) { i++; continue; }
      let k = i + 1;
      while (k < n && tone[row + k] === t) k++;
      const w = (k - i) * px;
      tones[t].push(`M${RASTER_LO + i * px} ${y}h${w}v${px}h${-w}z`);
      i = k;
    }
    for (let i = 0; i < n;) {
      if (tone[row + i] < 0) { i++; continue; }
      let k = i + 1;
      while (k < n && tone[row + k] >= 0) k++;
      const w = (k - i) * px;
      base.push(`M${RASTER_LO + i * px} ${y}h${w}v${px}h${-w}z`);
      i = k;
    }
  }
  return { base: base.join(''), tones: tones.slice(0, DARK).map((t) => t.join('')), dark: tones[DARK].join('') };
}

/** Turns are drawn at 81 × 81 steps across the full range and remembered, so a repeated pose costs nothing. */
const POSE_STEPS = 40;
const cache = new Map<string, SolidPaths>();
const CACHE_LIMIT = 900;

export function solidPaths(shape: AvatarShape, yaw: number, pitch: number, px: 1 | 2): SolidPaths {
  const qy = Math.round((Math.max(-1, Math.min(1, yaw / MAX_YAW))) * POSE_STEPS);
  const qp = Math.round((Math.max(-1, Math.min(1, pitch / MAX_PITCH))) * POSE_STEPS);
  const key = `${shape}:${px}:${qy}:${qp}`;
  let p = cache.get(key);
  if (p) {
    cache.delete(key);
    cache.set(key, p);
    return p;
  }
  p = framePaths(renderSolid(shape, (qy / POSE_STEPS) * MAX_YAW, (qp / POSE_STEPS) * MAX_PITCH, px));
  cache.set(key, p);
  if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value!);
  return p;
}

/**
 * Pixel size for an avatar drawn at `size` points: half a sprite pixel once a sprite pixel spans at least two
 * points, a whole one below that (where half pixels would no longer land on whole device pixels).
 */
export function rasterPixel(size: number, scale: number): 1 | 2 {
  return (size / GRID) * scale >= 2 ? 1 : 2;
}

// ---------- the Mac app ----------

function toBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** Everything the Mac and iOS renderers need, so they draw exactly what the web draws. */
export function exportSolidsForNative() {
  const shapes: Record<string, unknown> = {};
  for (const shape of Object.keys(sprites) as AvatarShape[]) {
    const m = solidFor(shape).model;
    shapes[shape] = {
      op: m.op, cx: m.cx, cy: m.cy, a: m.a, b: m.b, bound: m.bound, seed: m.seed,
      field: m.field ? toBase64(new Uint8Array(m.field.buffer, m.field.byteOffset, m.field.byteLength)) : null,
      veins: m.veins,
      eyes: m.eyes.map((e) => [...e].map((v) => Math.round(v * 1000) / 1000)),
    };
  }
  return {
    maxYaw: MAX_YAW, maxPitch: MAX_PITCH, eyeLeadX: EYE_LEAD_X, eyeLeadY: EYE_LEAD_Y,
    light: [...LIGHT], follow: FOLLOW, tones: [...TONES], steps: [...STEPS],
    rim: RIM, shine: [...SHINE], darkOpacity: DARK_OPACITY, rasterLo: RASTER_LO, rasterSpan: RASTER_SPAN,
    grid: { n: N, step: STEP, pad: PAD, quant: QUANT }, cell: CELL, sprite: GRID,
    shapes,
  };
}
