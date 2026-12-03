import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { BrainGraphEdge, BrainGraphNode, BrainNodeType } from '@shared/types';
import { useStore } from '../store';

export const NODE_META: Record<BrainNodeType, { label: string; short: string; colorLight: string; colorDark: string }> = {
  fact: { label: 'Fact', short: 'FCT', colorLight: '#3B3F46', colorDark: '#C4C9D4' },
  person: { label: 'Person', short: 'PER', colorLight: '#0F766E', colorDark: '#2DD4BF' },
  place: { label: 'Place', short: 'PLC', colorLight: '#3F6212', colorDark: '#A3E635' },
  project: { label: 'Project', short: 'PRJ', colorLight: '#4338CA', colorDark: '#818CF8' },
  goal: { label: 'Goal', short: 'GOL', colorLight: '#B45309', colorDark: '#FBBF24' },
  decision: { label: 'Decision', short: 'DEC', colorLight: '#C2410C', colorDark: '#FB923C' },
  vault: { label: 'Vault note', short: 'MD', colorLight: '#0369A1', colorDark: '#38BDF8' },
  device: { label: 'Device', short: 'DEV', colorLight: '#BE123C', colorDark: '#FB7185' },
  topic: { label: 'Topic', short: 'TOP', colorLight: '#7E22CE', colorDark: '#C084FC' },
  preference: { label: 'Preference', short: 'PRF', colorLight: '#9A3412', colorDark: '#FDBA74' },
  model: { label: 'Mental model', short: 'MDL', colorLight: '#115E59', colorDark: '#5EEAD4' },
  document: { label: 'Document', short: 'DOC', colorLight: '#52525B', colorDark: '#A1A1AA' },
};

interface Pos { x: number; y: number }

function hashUnit(s: string, salt = 0): number {
  let h = 2166136261 ^ salt;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 10000) / 10000;
}

function computeLayout(nodes: BrainGraphNode[], edges: BrainGraphEdge[], prev: Map<string, Pos>): Map<string, Pos> {
  const pos = new Map<string, Pos>();
  const vel = new Map<string, Pos>();
  const n = nodes.length;
  if (!n) return pos;

  const radius = Math.max(140, Math.sqrt(n) * 72);
  nodes.forEach((node, idx) => {
    const existing = prev.get(node.id);
    if (existing) {
      pos.set(node.id, { ...existing });
    } else {
      const angle = (idx / Math.max(1, n)) * Math.PI * 2 + hashUnit(node.id, 7) * 0.4;
      const r = radius * (0.35 + 0.65 * hashUnit(node.id, 19));
      pos.set(node.id, { x: Math.cos(angle) * r, y: Math.sin(angle) * r });
    }
    vel.set(node.id, { x: 0, y: 0 });
  });

  const ids = nodes.map((x) => x.id);
  const steps = Math.min(140, Math.max(40, 180 - n));
  const repulsion = 4200;
  const springLen = 115;
  const springK = 0.032;
  const centerK = 0.012;

  for (let step = 0; step < steps; step++) {
    const cool = 1 - step / (steps + 15);
    for (let i = 0; i < ids.length; i++) {
      const a = pos.get(ids[i])!;
      const va = vel.get(ids[i])!;
      va.x += -a.x * centerK;
      va.y += -a.y * centerK;
      for (let j = i + 1; j < ids.length; j++) {
        const b = pos.get(ids[j])!;
        const vb = vel.get(ids[j])!;
        let dx = a.x - b.x;
        let dy = a.y - b.y;
        const d2 = dx * dx + dy * dy + 25;
        const d = Math.sqrt(d2);
        const f = repulsion / d2;
        dx = (dx / d) * f;
        dy = (dy / d) * f;
        va.x += dx; va.y += dy;
        vb.x -= dx; vb.y -= dy;
      }
    }
    for (const e of edges) {
      const a = pos.get(e.from), b = pos.get(e.to);
      if (!a || !b) continue;
      const va = vel.get(e.from)!, vb = vel.get(e.to)!;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const d = Math.sqrt(dx * dx + dy * dy) || 1;
      const f = (d - springLen) * springK;
      const fx = (dx / d) * f;
      const fy = (dy / d) * f;
      va.x += fx; va.y += fy;
      vb.x -= fx; vb.y -= fy;
    }
    for (const id of ids) {
      const p = pos.get(id)!;
      const v = vel.get(id)!;
      const mag = Math.sqrt(v.x * v.x + v.y * v.y);
      const maxStep = 28 * cool;
      if (mag > maxStep && mag > 0) {
        v.x = (v.x / mag) * maxStep;
        v.y = (v.y / mag) * maxStep;
      }
      p.x += v.x;
      p.y += v.y;
      v.x *= 0.65;
      v.y *= 0.65;
    }
  }
  return pos;
}

interface Props {
  nodes: BrainGraphNode[];
  edges: BrainGraphEdge[];
  selectedId: string | null;
  highlightedIds: Set<string>;
  onSelect: (id: string | null) => void;
}

interface Palette {
  dark: boolean;
  bg: string;
  ink: string;
  muted: string;
  gridColor: string;
  edgeBase: string;
  edgeActive: string;
}

function readPalette(): Palette {
  const dark = document.documentElement.dataset.theme === 'dark' || (document.documentElement.dataset.theme !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches);
  const styles = getComputedStyle(document.documentElement);
  return {
    dark,
    bg: styles.getPropertyValue('--surface-raised').trim() || (dark ? '#18191B' : '#FDFDFC'),
    ink: styles.getPropertyValue('--color-ink').trim() || (dark ? '#ECECEF' : '#1E1F22'),
    muted: styles.getPropertyValue('--color-text-secondary').trim() || (dark ? '#9A9EA6' : '#646870'),
    gridColor: dark ? 'rgba(255,255,255,0.025)' : 'rgba(30,31,34,0.032)',
    edgeBase: dark ? 'rgba(220,224,232,0.18)' : 'rgba(30,31,34,0.16)',
    edgeActive: dark ? 'rgba(240,244,252,0.78)' : 'rgba(20,22,26,0.78)',
  };
}

export function BrainGraphCanvas({ nodes, edges, selectedId, highlightedIds, onSelect }: Props) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const positionsRef = useRef<Map<string, Pos>>(new Map());
  const cameraRef = useRef({ x: 0, y: 0, zoom: 1 });
  const dragRef = useRef<{ mode: 'pan' | 'node'; nodeId?: string; startX: number; startY: number; origX: number; origY: number; moved: boolean } | null>(null);
  const hoveredRef = useRef<string | null>(null);
  const sizeRef = useRef({ w: 680, h: 460 });
  const measuredRef = useRef(false);
  const rafRef = useRef<number | null>(null);
  const paletteRef = useRef<Palette>(readPalette());
  const propsRef = useRef({ nodes, edges, selectedId, highlightedIds });
  propsRef.current = { nodes, edges, selectedId, highlightedIds };
  const [size, setSize] = useState({ w: 680, h: 460 });
  const theme = useStore((s) => s.theme);

  const nodeSignature = useMemo(() => `${nodes.map((n) => n.id).join('|')}::${edges.map((e) => e.id).join('|')}`, [nodes, edges]);

  const drawNow = useCallback(() => {
    rafRef.current = null;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const { w, h } = sizeRef.current;
    const dpr = Math.max(1, window.devicePixelRatio || 1);
    const { nodes: curNodes, edges: curEdges, selectedId: curSel, highlightedIds: curHits } = propsRef.current;
    const hoveredId = hoveredRef.current;
    const focusId = hoveredId ?? curSel;
    const pal = paletteRef.current;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = pal.bg;
    ctx.fillRect(0, 0, w, h);

    const c = cameraRef.current;
    const gridStep = 36 * c.zoom;
    if (gridStep >= 10) {
      ctx.strokeStyle = pal.gridColor;
      ctx.lineWidth = 1;
      const ox = ((w / 2 + c.x * c.zoom) % gridStep + gridStep) % gridStep;
      const oy = ((h / 2 + c.y * c.zoom) % gridStep + gridStep) % gridStep;
      ctx.beginPath();
      for (let x = ox; x < w; x += gridStep) { ctx.moveTo(x, 0); ctx.lineTo(x, h); }
      for (let y = oy; y < h; y += gridStep) { ctx.moveTo(0, y); ctx.lineTo(w, y); }
      ctx.stroke();
    }

    const neighborSet = new Set<string>();
    if (focusId) {
      neighborSet.add(focusId);
      for (const e of curEdges) {
        if (e.from === focusId) neighborSet.add(e.to);
        if (e.to === focusId) neighborSet.add(e.from);
      }
    }

    const worldToScreen = (wx: number, wy: number) => ({
      x: (wx + c.x) * c.zoom + w / 2,
      y: (wy + c.y) * c.zoom + h / 2,
    });

    for (const e of curEdges) {
      const pa = positionsRef.current.get(e.from);
      const pb = positionsRef.current.get(e.to);
      if (!pa || !pb) continue;
      const a = worldToScreen(pa.x, pa.y);
      const b = worldToScreen(pb.x, pb.y);
      const active = !!focusId && (e.from === focusId || e.to === focusId);
      const dimmed = !!focusId && !active;

      ctx.save();
      ctx.strokeStyle = active ? pal.edgeActive : pal.edgeBase;
      ctx.globalAlpha = dimmed ? 0.25 : 1;
      ctx.lineWidth = active ? 1.5 : 1;
      if (e.kind === 'mention' || e.kind === 'structural' || e.status === 'suggested') {
        ctx.setLineDash(e.status === 'suggested' ? [2, 3] : [4, 4]);
      }
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();

      if (active && c.zoom >= 0.55) {
        const mx = (a.x + b.x) / 2;
        const my = (a.y + b.y) / 2;
        ctx.setLineDash([]);
        ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
        const tw = ctx.measureText(e.relation).width;
        ctx.fillStyle = pal.bg;
        ctx.fillRect(mx - tw / 2 - 3, my - 7, tw + 6, 14);
        ctx.fillStyle = pal.muted;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(e.relation, mx, my);
      }
      ctx.restore();
    }

    ctx.font = '11px ui-monospace, SFMono-Regular, Menlo, monospace';
    for (const n of curNodes) {
      const p = positionsRef.current.get(n.id);
      if (!p) continue;
      const s = worldToScreen(p.x, p.y);
      if (s.x < -120 || s.x > w + 120 || s.y < -60 || s.y > h + 60) continue;

      const meta = NODE_META[n.type] ?? NODE_META.fact;
      const color = pal.dark ? meta.colorDark : meta.colorLight;
      const isSelected = n.id === curSel;
      const isHovered = n.id === hoveredId;
      const isHit = curHits.has(n.id);
      const dimmed = (!!focusId && !neighborSet.has(n.id)) || (curHits.size > 0 && !isHit && !isSelected);
      const half = Math.max(5, Math.min(13, (6 + Math.min(5, n.degree * 0.9)) * Math.max(0.75, Math.min(1.25, c.zoom))));

      ctx.save();
      ctx.globalAlpha = dimmed ? 0.28 : 1;

      if (isHit) {
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.5;
        ctx.strokeRect(s.x - half - 4, s.y - half - 4, (half + 4) * 2, (half + 4) * 2);
      }

      ctx.fillStyle = n.type === 'vault' || n.type === 'model' ? pal.bg : color;
      ctx.fillRect(s.x - half, s.y - half, half * 2, half * 2);
      ctx.strokeStyle = isSelected || isHovered ? pal.ink : color;
      ctx.lineWidth = isSelected || isHovered ? 2 : 1.5;
      ctx.strokeRect(s.x - half, s.y - half, half * 2, half * 2);
      if (n.type === 'vault') {
        ctx.fillStyle = color;
        ctx.fillRect(s.x - half + 3, s.y - half + 3, (half - 3) * 2, (half - 3) * 2);
      }

      const showLabel = isSelected || isHovered || isHit || c.zoom >= 0.72 || n.degree >= 2 || curNodes.length <= 28;
      if (showLabel) {
        const text = n.label.length > 28 ? `${n.label.slice(0, 26)}…` : n.label;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        const tw = ctx.measureText(text).width;
        ctx.fillStyle = pal.bg;
        ctx.globalAlpha = dimmed ? 0.25 : 0.88;
        ctx.fillRect(s.x - tw / 2 - 3, s.y + half + 4, tw + 6, 14);
        ctx.globalAlpha = dimmed ? 0.32 : 1;
        ctx.fillStyle = isSelected || isHovered ? pal.ink : pal.muted;
        ctx.fillText(text, s.x, s.y + half + 5);
      }
      ctx.restore();
    }
  }, []);

  const scheduleDraw = useCallback(() => {
    if (rafRef.current == null) rafRef.current = requestAnimationFrame(drawNow);
  }, [drawNow]);

  useEffect(() => () => { if (rafRef.current != null) cancelAnimationFrame(rafRef.current); }, []);

  const fitCamera = useCallback(() => {
    const pts = [...positionsRef.current.values()];
    if (!pts.length) {
      cameraRef.current = { x: 0, y: 0, zoom: 1 };
      return;
    }
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const p of pts) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    const { w, h } = sizeRef.current;
    const spanX = Math.max(180, maxX - minX + 140);
    const spanY = Math.max(180, maxY - minY + 120);
    const zoom = Math.max(0.35, Math.min(1.35, Math.min(w / spanX, h / spanY)));
    cameraRef.current = { x: -(minX + maxX) / 2, y: -(minY + maxY) / 2, zoom };
  }, []);

  useEffect(() => {
    positionsRef.current = computeLayout(nodes, edges, positionsRef.current);
    fitCamera();
    scheduleDraw();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nodeSignature]);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => {
      const w = Math.max(280, Math.floor(entry.contentRect.width));
      const h = Math.max(320, Math.floor(entry.contentRect.height));
      sizeRef.current = { w, h };
      setSize((cur) => (cur.w === w && cur.h === h ? cur : { w, h }));
      if (!measuredRef.current && positionsRef.current.size > 0) {
        measuredRef.current = true;
        fitCamera();
      }
      scheduleDraw();
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [fitCamera, scheduleDraw]);

  // Resize backing store only when canvas dimensions change.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.max(1, window.devicePixelRatio || 1);
    canvas.width = Math.floor(size.w * dpr);
    canvas.height = Math.floor(size.h * dpr);
    scheduleDraw();
  }, [size, scheduleDraw]);

  // Re-read CSS tokens when theme or system color scheme changes.
  useEffect(() => {
    const refresh = () => { paletteRef.current = readPalette(); scheduleDraw(); };
    refresh();
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    mq.addEventListener('change', refresh);
    return () => mq.removeEventListener('change', refresh);
  }, [theme, scheduleDraw]);

  useEffect(() => { scheduleDraw(); }, [nodes, edges, selectedId, highlightedIds, scheduleDraw]);

  const zoomBy = useCallback((factor: number) => {
    cameraRef.current.zoom = Math.max(0.25, Math.min(2.6, cameraRef.current.zoom * factor));
    scheduleDraw();
  }, [scheduleDraw]);

  // Native non-passive wheel listener so preventDefault() stops page scroll without console warnings.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      zoomBy(e.deltaY < 0 ? 1.12 : 0.89);
    };
    canvas.addEventListener('wheel', onWheel, { passive: false });
    return () => canvas.removeEventListener('wheel', onWheel);
  }, [zoomBy]);

  function screenToWorld(sx: number, sy: number) {
    const c = cameraRef.current;
    const { w, h } = sizeRef.current;
    return { x: (sx - w / 2) / c.zoom - c.x, y: (sy - h / 2) / c.zoom - c.y };
  }

  function hitNode(sx: number, sy: number): BrainGraphNode | null {
    const w = screenToWorld(sx, sy);
    const rPad = 15 / cameraRef.current.zoom;
    for (let i = nodes.length - 1; i >= 0; i--) {
      const n = nodes[i];
      const p = positionsRef.current.get(n.id);
      if (!p) continue;
      const half = Math.min(14, 7 + Math.min(6, n.degree)) + rPad * 0.6;
      if (Math.abs(w.x - p.x) <= half && Math.abs(w.y - p.y) <= half) return n;
    }
    return null;
  }

  return (
    <div className="brain-canvas-wrap" ref={wrapRef}>
      <canvas
        ref={canvasRef}
        className="brain-canvas"
        style={{ width: size.w, height: size.h }}
        aria-label="Interactive memory map"
        onMouseDown={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          const sx = e.clientX - rect.left;
          const sy = e.clientY - rect.top;
          const hit = hitNode(sx, sy);
          if (hit) {
            const p = positionsRef.current.get(hit.id)!;
            dragRef.current = { mode: 'node', nodeId: hit.id, startX: sx, startY: sy, origX: p.x, origY: p.y, moved: false };
          } else {
            dragRef.current = { mode: 'pan', startX: sx, startY: sy, origX: cameraRef.current.x, origY: cameraRef.current.y, moved: false };
          }
        }}
        onMouseMove={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          const sx = e.clientX - rect.left;
          const sy = e.clientY - rect.top;
          const d = dragRef.current;
          if (d) {
            const dx = sx - d.startX;
            const dy = sy - d.startY;
            if (Math.abs(dx) + Math.abs(dy) > 3) d.moved = true;
            if (d.mode === 'node' && d.nodeId) {
              positionsRef.current.set(d.nodeId, { x: d.origX + dx / cameraRef.current.zoom, y: d.origY + dy / cameraRef.current.zoom });
            } else {
              cameraRef.current.x = d.origX + dx / cameraRef.current.zoom;
              cameraRef.current.y = d.origY + dy / cameraRef.current.zoom;
            }
            scheduleDraw();
            return;
          }
          const hit = hitNode(sx, sy);
          const next = hit?.id ?? null;
          if (next !== hoveredRef.current) {
            hoveredRef.current = next;
            scheduleDraw();
          }
        }}
        onMouseUp={(e) => {
          const d = dragRef.current;
          dragRef.current = null;
          if (!d || d.moved) return;
          const rect = e.currentTarget.getBoundingClientRect();
          const hit = hitNode(e.clientX - rect.left, e.clientY - rect.top);
          onSelect(hit?.id ?? null);
        }}
        onMouseLeave={() => {
          dragRef.current = null;
          if (hoveredRef.current !== null) {
            hoveredRef.current = null;
            scheduleDraw();
          }
        }}
      />
      <div className="brain-canvas-controls" aria-label="Map zoom controls">
        <button type="button" className="btn btn--sm btn--ghost" onClick={() => zoomBy(1.2)} aria-label="Zoom in">+</button>
        <button type="button" className="btn btn--sm btn--ghost" onClick={() => zoomBy(0.82)} aria-label="Zoom out">−</button>
        <button type="button" className="btn btn--sm btn--ghost" onClick={() => { fitCamera(); scheduleDraw(); }}>Fit</button>
      </div>
    </div>
  );
}
