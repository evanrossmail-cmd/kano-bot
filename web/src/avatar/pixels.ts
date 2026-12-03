import type { AvatarShape } from '@shared/types';

// Each agent is a plain geometric shape with two tall eyes, drawn on a 24 by 24 micro-grid
// and tiled into variable-size square pixels (1x1, 2x2, 3x3, 4x4, and 6x6 micro-cells).
// # is the shape and o a darker detail (only the leaf's vein). There are no limbs, mouths or props.
// The drawing space is 48 units wide, so one micro-cell is two units.
export const GRID = 24;
export const CELL = 48 / GRID;

export const sprites: Record<AvatarShape, string[]> = {
  // circle
  orb: [
    '........########........',
    '........########........',
    '....################....',
    '...##################...',
    '..####################..',
    '..####################..',
    '.######################.',
    '.######################.',
    '########################',
    '########################',
    '########################',
    '########################',
    '########################',
    '########################',
    '########################',
    '########################',
    '.######################.',
    '.######################.',
    '..####################..',
    '..####################..',
    '...##################...',
    '....################....',
    '........########........',
    '........########........',
  ],
  // dome with a flat base
  pebble: [
    '........................',
    '........................',
    '........########........',
    '......############......',
    '....################....',
    '...##################...',
    '..####################..',
    '..####################..',
    '.######################.',
    '.######################.',
    '########################',
    '########################',
    '########################',
    '########################',
    '########################',
    '########################',
    '########################',
    '########################',
    '########################',
    '########################',
    '########################',
    '########################',
    '........................',
    '........................',
  ],
  // teardrop
  drop: [
    '...........##...........',
    '...........##...........',
    '..........####..........',
    '.........######.........',
    '.......##########.......',
    '......############......',
    '....################....',
    '...##################...',
    '..####################..',
    '..####################..',
    '.######################.',
    '.######################.',
    '.######################.',
    '.######################.',
    '.######################.',
    '.######################.',
    '.######################.',
    '.######################.',
    '.######################.',
    '..####################..',
    '..####################..',
    '...##################...',
    '.....##############.....',
    '........########........',
  ],
  // four-petal flower
  bloom: [
    '....######....######....',
    '...########..########...',
    '..####################..',
    '..####################..',
    '########################',
    '########################',
    '########################',
    '########################',
    '########################',
    '.######################.',
    '..####################..',
    '...##################...',
    '...##################...',
    '..####################..',
    '.######################.',
    '########################',
    '########################',
    '########################',
    '########################',
    '########################',
    '..####################..',
    '..####################..',
    '...########..########...',
    '....######....######....',
  ],
  // shield
  shield: [
    '########################',
    '########################',
    '########################',
    '########################',
    '########################',
    '########################',
    '########################',
    '########################',
    '########################',
    '########################',
    '########################',
    '########################',
    '.######################.',
    '.######################.',
    '..####################..',
    '..####################..',
    '....################....',
    '....################....',
    '......############......',
    '.......##########.......',
    '........########........',
    '.........######.........',
    '..........####..........',
    '...........##...........',
  ],
  // five-pointed star
  spark: [
    '...........##...........',
    '...........##...........',
    '..........####..........',
    '.........######.........',
    '........########........',
    '......############......',
    '.....##############.....',
    '....################....',
    '########################',
    '########################',
    '########################',
    '.######################.',
    '..####################..',
    '..####################..',
    '...##################...',
    '...##################...',
    '...##################...',
    '...##################...',
    '..####################..',
    '..########....########..',
    '..######........######..',
    '.####..............####.',
    '.##..................##.',
    '........................',
  ],
  // cloud with a flat base
  cloud: [
    '........................',
    '........................',
    '......########..........',
    '.....##########.........',
    '....############........',
    '....############........',
    '...#############..####..',
    '..#####################.',
    '.#######################',
    '.#######################',
    '########################',
    '########################',
    '########################',
    '########################',
    '########################',
    '########################',
    '########################',
    '########################',
    '.######################.',
    '..####################..',
    '........................',
    '........................',
    '........................',
    '........................',
  ],
  // diamond
  gem: [
    '...........##...........',
    '..........####..........',
    '........########........',
    '......############......',
    '.....##############.....',
    '....################....',
    '...##################...',
    '..####################..',
    '.######################.',
    '.######################.',
    '########################',
    '########################',
    '########################',
    '########################',
    '.######################.',
    '.######################.',
    '..####################..',
    '...##################...',
    '....################....',
    '.....##############.....',
    '......############......',
    '........########........',
    '..........####..........',
    '...........##...........',
  ],
  // pointed leaf with a vein
  leaf: [
    '............##########oo',
    '..........##########oo##',
    '........##########oo####',
    '.......#########oo######',
    '......#########o########',
    '.....###################',
    '....####################',
    '...#####################',
    '..######################',
    '..######################',
    '.#######################',
    '.#######################',
    '#######################.',
    '#######################.',
    '######################..',
    '######################..',
    '#####################...',
    '####################....',
    '###################.....',
    '########o#########......',
    '######oo#########.......',
    '####oo##########........',
    '##oo##########..........',
    'oo##########............',
  ],
  // square
  tile: [
    '........................',
    '........................',
    '..####################..',
    '..####################..',
    '..####################..',
    '..####################..',
    '..####################..',
    '..####################..',
    '..####################..',
    '..####################..',
    '..####################..',
    '..####################..',
    '..####################..',
    '..####################..',
    '..####################..',
    '..####################..',
    '..####################..',
    '..####################..',
    '..####################..',
    '..####################..',
    '..####################..',
    '..####################..',
    '........................',
    '........................',
  ],
  // crescent moon
  moon: [
    '......######............',
    '.....######.............',
    '....#######.............',
    '...########.............',
    '..########..............',
    '..#########.............',
    '.##########.............',
    '.##########............#',
    '###########...........##',
    '############.........###',
    '###############....#####',
    '########################',
    '########################',
    '########################',
    '########################',
    '########################',
    '########################',
    '########################',
    '########################',
    '########################',
    '.######################.',
    '..####################..',
    '...#################....',
    '........########........',
  ],
  // triangle
  peak: [
    '...........##...........',
    '..........####..........',
    '.........######.........',
    '........########........',
    '.......##########.......',
    '......############......',
    '.....##############.....',
    '....################....',
    '...##################...',
    '...##################...',
    '..####################..',
    '..####################..',
    '..####################..',
    '.######################.',
    '.######################.',
    '.######################.',
    '.######################.',
    '########################',
    '########################',
    '########################',
    '########################',
    '########################',
    '........................',
    '........................',
  ],
};

export interface PixelTile {
  x: number;
  y: number;
  s: number;
  tone: 'hi' | 'light' | 'base' | 'dim' | 'shade';
}

export interface PixelBody {
  body: string;
  dark: string;
  hi: string;
  light: string;
  dim: string;
  shade: string;
  tiles: PixelTile[];
}

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashShape(shape: string) {
  let h = 2166136261;
  for (let i = 0; i < shape.length; i++) {
    h ^= shape.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** The cells that pass a test, joined into one path of horizontal runs. */
function path(keep: (x: number, y: number) => boolean): string {
  const runs: string[] = [];
  for (let y = 0; y < GRID; y++) for (let x = 0; x < GRID;) {
    if (!keep(x, y)) { x++; continue; }
    const start = x++;
    while (x < GRID && keep(x, y)) x++;
    const width = (x - start) * CELL;
    runs.push(`M${start * CELL} ${y * CELL}h${width}v${CELL}h-${width}Z`);
  }
  return runs.join('');
}

const rectPath = (list: PixelTile[]) => list
  .map((t) => `M${t.x * CELL} ${t.y * CELL}h${t.s * CELL}v${t.s * CELL}h-${t.s * CELL}Z`)
  .join('');

/** Deterministically pack each shape into variable-size square pixels (6x6, 4x4, 3x3, 2x2, and 1x1 micro-cells) with top-left lighting and neighbor contrast. */
function buildPixelBody(shape: string, rows: string[]): PixelBody {
  const rng = mulberry32(hashShape(shape) ^ 0x85ebca6b);
  const at = (x: number, y: number) => rows[y]?.[x] ?? '.';
  const on = (x: number, y: number) => at(x, y) !== '.';
  const owner = Array.from({ length: GRID }, () => Array<number>(GRID).fill(-1));
  const tiles: (PixelTile & { id: number })[] = [];

  const fits = (x: number, y: number, s: number) => {
    if (x + s > GRID || y + s > GRID) return false;
    for (let dy = 0; dy < s; dy++) {
      for (let dx = 0; dx < s; dx++) {
        if (at(x + dx, y + dy) !== '#' || owner[y + dy][x + dx] !== -1) return false;
      }
    }
    return true;
  };

  const place = (x: number, y: number, s: number) => {
    const id = tiles.length;
    tiles.push({ id, x, y, s, tone: 'base' });
    for (let dy = 0; dy < s; dy++) for (let dx = 0; dx < s; dx++) owner[y + dy][x + dx] = id;
  };

  const coords: [number, number][] = [];
  for (let y = 0; y < GRID; y++) for (let x = 0; x < GRID; x++) coords.push([x, y]);
  const shuffle = <T,>(arr: T[]) => {
    const copy = arr.slice();
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  };

  // Place large 6x6 (12u) and chunky 4x4 (8u) hero pixels on even boundaries.
  let c6 = 0;
  for (const [x, y] of shuffle(coords)) {
    if (c6 >= 2) break;
    if ((x & 1) === 0 && (y & 1) === 0 && fits(x, y, 6)) { place(x, y, 6); c6++; }
  }
  let c4 = 0;
  for (const [x, y] of shuffle(coords)) {
    if (c4 >= 7) break;
    if ((x & 1) === 0 && (y & 1) === 0 && fits(x, y, 4)) { place(x, y, 4); c4++; }
  }
  // Place medium-large 3x3 (6u) pixels.
  let c3 = 0;
  for (const [x, y] of shuffle(coords)) {
    if (c3 >= 8) break;
    if (fits(x, y, 3)) { place(x, y, 3); c3++; }
  }
  // Pack remaining interior cleanly with classic 2x2 (4u) pixels, even-aligned first.
  for (const [x, y] of shuffle(coords)) {
    if ((x & 1) === 0 && (y & 1) === 0 && fits(x, y, 2)) place(x, y, 2);
  }
  for (const [x, y] of shuffle(coords)) {
    if (fits(x, y, 2)) place(x, y, 2);
  }
  // Leftover edges and fine corners become crisp 1x1 (2u) micro-pixels.
  for (let y = 0; y < GRID; y++) {
    for (let x = 0; x < GRID; x++) {
      if (at(x, y) === '#' && owner[y][x] === -1) place(x, y, 1);
    }
  }

  // Neighbor graph so adjacent variable-size pixels take distinct tones when possible.
  const neighbors = tiles.map(() => new Set<number>());
  for (let y = 0; y < GRID; y++) {
    for (let x = 0; x < GRID; x++) {
      const a = owner[y][x];
      if (a === -1) continue;
      for (const [nx, ny] of [[x + 1, y], [x, y + 1]]) {
        const b = owner[ny]?.[nx] ?? -1;
        if (b !== -1 && b !== a) {
          neighbors[a].add(b);
          neighbors[b].add(a);
        }
      }
    }
  }

  // Compute shape bounding box and distance-to-outside field so shading follows real 3D form.
  let minX = GRID, maxX = -1, minY = GRID, maxY = -1;
  const dist: number[][] = Array.from({ length: GRID }, () => Array(GRID).fill(0));
  for (let y = 0; y < GRID; y++) {
    for (let x = 0; x < GRID; x++) {
      if (on(x, y)) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        dist[y][x] = 99;
      }
    }
  }
  // Two-pass chamfer distance transform (accurate enough for 24x24 silhouettes).
  for (let y = 0; y < GRID; y++) {
    for (let x = 0; x < GRID; x++) {
      if (dist[y][x] === 0) continue;
      const up = y > 0 ? dist[y - 1][x] : 0;
      const left = x > 0 ? dist[y][x - 1] : 0;
      const ul = y > 0 && x > 0 ? dist[y - 1][x - 1] : 0;
      const ur = y > 0 && x + 1 < GRID ? dist[y - 1][x + 1] : 0;
      dist[y][x] = Math.min(dist[y][x], up + 1, left + 1, ul + 1.4, ur + 1.4);
    }
  }
  for (let y = GRID - 1; y >= 0; y--) {
    for (let x = GRID - 1; x >= 0; x--) {
      if (dist[y][x] === 0) continue;
      const dn = y + 1 < GRID ? dist[y + 1][x] : 0;
      const rt = x + 1 < GRID ? dist[y][x + 1] : 0;
      const dl = y + 1 < GRID && x > 0 ? dist[y + 1][x - 1] : 0;
      const dr = y + 1 < GRID && x + 1 < GRID ? dist[y + 1][x + 1] : 0;
      dist[y][x] = Math.min(dist[y][x], dn + 1, rt + 1, dl + 1.4, dr + 1.4);
    }
  }
  let maxDist = 1;
  for (let y = 0; y < GRID; y++) for (let x = 0; x < GRID; x++) if (dist[y][x] > maxDist) maxDist = dist[y][x];

  const spanX = Math.max(1, maxX - minX + 1);
  const spanY = Math.max(1, maxY - minY + 1);
  const midX = (minX + maxX + 1) / 2;
  const midY = (minY + maxY + 1) / 2;
  const heightAt = (x: number, y: number): number => {
    if (!on(x, y)) return 0;
    const dNorm = Math.min(1, dist[y][x] / Math.max(2.5, maxDist * 0.72));
    // Smooth rounded-dome profile: steep bevel at the silhouette rim, gentle crown inside.
    return Math.sqrt(Math.max(0, 1 - (1 - dNorm) * (1 - dNorm)));
  };

  // Top-left-front directional key light vector (normalized).
  const lx = -0.56;
  const ly = -0.72;
  const lz = 0.41;

  const TONES: PixelTile['tone'][] = ['hi', 'light', 'base', 'dim', 'shade'];
  const tileLight = new Map<number, number>();
  for (const t of tiles) {
    let touchesTop = false;
    let touchesLeft = false;
    let touchesBottom = false;
    let touchesRight = false;
    for (let d = 0; d < t.s; d++) {
      if (!on(t.x + d, t.y - 1)) touchesTop = true;
      if (!on(t.x + d, t.y + t.s)) touchesBottom = true;
      if (!on(t.x - 1, t.y + d)) touchesLeft = true;
      if (!on(t.x + t.s, t.y + d)) touchesRight = true;
    }

    // Average local height gradient (3D surface normal) across the tile's micro-cells.
    let gxSum = 0;
    let gySum = 0;
    let hSum = 0;
    const count = t.s * t.s;
    for (let dy = 0; dy < t.s; dy++) {
      for (let dx = 0; dx < t.s; dx++) {
        const px = t.x + dx;
        const py = t.y + dy;
        const hL = heightAt(px - 1, py);
        const hR = heightAt(px + 1, py);
        const hU = heightAt(px, py - 1);
        const hD = heightAt(px, py + 1);
        gxSum += (hL - hR) * 0.9;
        gySum += (hU - hD) * 0.9;
        hSum += heightAt(px, py);
      }
    }

    // Blend local bevel normal with macro spherical curvature across the whole silhouette.
    const u = ((t.x + t.s / 2) - midX) / (spanX / 2);
    const v = ((t.y + t.s / 2) - midY) / (spanY / 2);
    let nx = (gxSum / count) * 0.72 + u * 0.58;
    let ny = (gySum / count) * 0.72 + v * 0.64;
    let nz = 0.48 + (hSum / count) * 0.52;
    const len = Math.hypot(nx, ny, nz) || 1;
    nx /= len; ny /= len; nz /= len;

    // Lambertian diffuse + subtle top-left specular crest + bottom-right rim occlusion.
    let L = nx * lx + ny * ly + nz * lz;
    const specDist = Math.hypot(u + 0.36, v + 0.44);
    if (specDist < 0.55) L += (0.55 - specDist) * 0.34;
    if ((touchesTop || touchesLeft) && !(touchesBottom && touchesRight)) L += touchesTop && touchesLeft ? 0.24 : 0.14;
    if ((touchesBottom || touchesRight) && !(touchesTop && touchesLeft)) L -= touchesBottom && touchesRight ? 0.32 : 0.20;
    if (touchesBottom && !touchesTop) L -= 0.12;
    tileLight.set(t.id, L);
  }

  // Assign each tile its 3D tone, allowing only a subtle +/-1 tier nudge when two large
  // adjacent tiles fall right on a band boundary so pixel edges stay legible without breaking 3D depth.
  const assigned = new Set<number>();
  const ordered = tiles.slice().sort((a, b) => (b.s - a.s) || (a.y + a.x) - (b.y + b.x));
  const toneIndexFor = (L: number): number => {
    if (L >= 0.48) return 0; // hi
    if (L >= 0.20) return 1; // light
    if (L >= -0.06) return 2; // base
    if (L >= -0.32) return 3; // dim
    return 4; // shade
  };
  const bandCenters = [0.64, 0.34, 0.07, -0.19, -0.48];

  for (const t of ordered) {
    const L = tileLight.get(t.id) ?? 0;
    const ideal = toneIndexFor(L);
    const candidates = [ideal];
    if (ideal > 0 && L > bandCenters[ideal] + 0.03) candidates.push(ideal - 1);
    if (ideal < 4 && L < bandCenters[ideal] - 0.03) candidates.push(ideal + 1);

    const used = new Map<PixelTile['tone'], number>();
    for (const nb of neighbors[t.id]) {
      if (!assigned.has(nb)) continue;
      const nt = tiles[nb].tone;
      used.set(nt, (used.get(nt) ?? 0) + (tiles[nb].s >= 4 ? 1.6 : 1));
    }

    let bestIdx = ideal;
    let bestCost = Infinity;
    for (const idx of candidates) {
      const tone = TONES[idx];
      const lightError = Math.abs(L - bandCenters[idx]) * 4.2;
      const sameNeighborPenalty = (used.get(tone) ?? 0) * 0.26;
      const cost = lightError + sameNeighborPenalty + (idx === ideal ? 0 : 0.18);
      if (cost < bestCost) {
        bestCost = cost;
        bestIdx = idx;
      }
    }
    t.tone = TONES[bestIdx];
    assigned.add(t.id);
  }

  const cleanTiles: PixelTile[] = tiles.map(({ x, y, s, tone }) => ({ x, y, s, tone }));
  return {
    body: path(on),
    dark: path((x, y) => at(x, y) === 'o'),
    hi: rectPath(cleanTiles.filter((t) => t.tone === 'hi')),
    light: rectPath(cleanTiles.filter((t) => t.tone === 'light')),
    dim: rectPath(cleanTiles.filter((t) => t.tone === 'dim')),
    shade: rectPath(cleanTiles.filter((t) => t.tone === 'shade')),
    tiles: cleanTiles,
  };
}

/** Each shape as flat layers: its body, darker detail, and variable-size tonal pixels. */
export const pixelBodies = Object.fromEntries(
  Object.entries(sprites).map(([shape, rows]) => [shape, buildPixelBody(shape, rows)]),
) as Record<AvatarShape, PixelBody>;

/** In micro-cells (2 SVG units each): the left eye's top-left corner, the gap between the eyes, and the size of each eye (9x15 SVG units). */
export const faces = {
  orb: { x: 6, y: 6, gap: 3, w: 4.5, h: 7.5 },
  pebble: { x: 6, y: 7.5, gap: 3, w: 4.5, h: 7.5 },
  drop: { x: 6, y: 8, gap: 3, w: 4.5, h: 7.5 },
  bloom: { x: 6, y: 7, gap: 3, w: 4.5, h: 7.5 },
  shield: { x: 6, y: 6, gap: 3, w: 4.5, h: 7.5 },
  spark: { x: 6, y: 8, gap: 3, w: 4.5, h: 7.5 },
  cloud: { x: 3.5, y: 8, gap: 3, w: 4.5, h: 7.5 },
  gem: { x: 6, y: 8, gap: 3, w: 4.5, h: 7.5 },
  leaf: { x: 6.5, y: 7.5, gap: 3, w: 4.5, h: 7.5 },
  tile: { x: 6, y: 6, gap: 3, w: 4.5, h: 7.5 },
  moon: { x: 3, y: 13, gap: 3, w: 4.5, h: 7.5 },
  peak: { x: 6, y: 8.5, gap: 3, w: 4.5, h: 7.5 },
} satisfies Record<AvatarShape, { x: number; y: number; gap: number; w: number; h: number }>;

/** Portraits are drawn slightly larger than their box. Each micro-pixel lands on a whole half-point, so variable pixel edges stay crisp. */
export const pixelScale = (size: number) => (Math.max(2, Math.ceil((size / GRID) * 1.05 * 2)) / 2) * (GRID / size);
