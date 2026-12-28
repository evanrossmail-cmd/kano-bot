import { useEffect, useRef } from 'react';
import type { Agent, Approval, LiveState } from '@shared/types';
import type { Reaction } from '../avatar/state';

export type KantoMarkState = 'idle' | 'thinking' | 'working' | 'needs_you' | 'done' | 'error';

export interface GlobalKantoStatus {
  state: KantoMarkState;
  label: string;
  agentId?: string;
  chatId?: string;
  needsApproval?: boolean;
}

interface PixelDef {
  x: number;
  y: number;
  w: number;
  h: number;
  c: string;
  pigment: 'blue' | 'yellow' | 'green' | 'red' | 'ink';
  o: number;
  role: 'wash' | 'spine' | 'armUp' | 'armDn' | 'fleck' | 'anchor' | 'spark';
  idx: number;
}

const YELLOW = 'var(--kano-yellow, #C4962C)';

// Exact 5A overlapping pixel-K geometry and four-pigment palette from web/public/favicon.svg.
const PIXELS: readonly PixelDef[] = [
  // Atmospheric color washes (5)
  { x: 10, y: 9, w: 14, h: 14, c: '#6F8FA8', pigment: 'blue', o: 0.58, role: 'wash', idx: 0 },
  { x: 11, y: 34, w: 15, h: 15, c: YELLOW, pigment: 'yellow', o: 0.72, role: 'wash', idx: 1 },
  { x: 35, y: 10, w: 14, h: 14, c: '#7E9B72', pigment: 'green', o: 0.60, role: 'wash', idx: 2 },
  { x: 28, y: 21, w: 11, h: 11, c: '#6F8FA8', pigment: 'blue', o: 0.34, role: 'wash', idx: 3 },
  { x: 37, y: 40, w: 15, h: 15, c: '#C95E3C', pigment: 'red', o: 0.62, role: 'wash', idx: 4 },

  // Core K spine ink blocks (7)
  { x: 15, y: 8, w: 8, h: 8, c: 'var(--color-ink)', pigment: 'ink', o: 0.86, role: 'spine', idx: 0 },
  { x: 13, y: 14, w: 9, h: 9, c: 'var(--color-ink)', pigment: 'ink', o: 0.76, role: 'spine', idx: 1 },
  { x: 15, y: 21, w: 8, h: 8, c: 'var(--color-ink)', pigment: 'ink', o: 0.84, role: 'spine', idx: 2 },
  { x: 13, y: 27, w: 10, h: 10, c: 'var(--color-ink)', pigment: 'ink', o: 0.80, role: 'spine', idx: 3 },
  { x: 14, y: 35, w: 10, h: 10, c: 'var(--color-ink)', pigment: 'ink', o: 0.82, role: 'spine', idx: 4 },
  { x: 13, y: 44, w: 11, h: 11, c: 'var(--color-ink)', pigment: 'ink', o: 0.86, role: 'spine', idx: 5 },
  { x: 10, y: 49, w: 5, h: 5, c: 'var(--color-ink)', pigment: 'ink', o: 0.42, role: 'spine', idx: 6 },

  // Upper diagonal arm (5)
  { x: 23, y: 26, w: 8, h: 8, c: 'var(--color-ink)', pigment: 'ink', o: 0.80, role: 'armUp', idx: 0 },
  { x: 29, y: 20, w: 8, h: 8, c: 'var(--color-ink)', pigment: 'ink', o: 0.82, role: 'armUp', idx: 1 },
  { x: 36, y: 15, w: 7, h: 7, c: 'var(--color-ink)', pigment: 'ink', o: 0.84, role: 'armUp', idx: 2 },
  { x: 42, y: 10, w: 9, h: 9, c: 'var(--color-ink)', pigment: 'ink', o: 0.76, role: 'armUp', idx: 3 },
  { x: 49, y: 9, w: 4, h: 4, c: 'var(--color-ink)', pigment: 'ink', o: 0.88, role: 'armUp', idx: 4 },

  // Lower diagonal leg (3)
  { x: 26, y: 33, w: 9, h: 9, c: 'var(--color-ink)', pigment: 'ink', o: 0.82, role: 'armDn', idx: 0 },
  { x: 33, y: 38, w: 9, h: 9, c: 'var(--color-ink)', pigment: 'ink', o: 0.84, role: 'armDn', idx: 1 },
  { x: 41, y: 45, w: 10, h: 10, c: 'var(--color-ink)', pigment: 'ink', o: 0.80, role: 'armDn', idx: 2 },

  // Mid-layer pigment flecks (5)
  { x: 19, y: 13, w: 6, h: 6, c: '#6F8FA8', pigment: 'blue', o: 0.78, role: 'fleck', idx: 0 },
  { x: 11, y: 32, w: 5, h: 5, c: '#7E9B72', pigment: 'green', o: 0.84, role: 'fleck', idx: 1 },
  { x: 27, y: 28, w: 5, h: 5, c: YELLOW, pigment: 'yellow', o: 0.90, role: 'fleck', idx: 2 },
  { x: 40, y: 12, w: 6, h: 6, c: '#7E9B72', pigment: 'green', o: 0.78, role: 'fleck', idx: 3 },
  { x: 43, y: 44, w: 9, h: 9, c: '#C95E3C', pigment: 'red', o: 0.84, role: 'fleck', idx: 4 },

  // Deep crisp anchors (5)
  { x: 16, y: 10, w: 3, h: 3, c: 'var(--color-ink)', pigment: 'ink', o: 1.0, role: 'anchor', idx: 0 },
  { x: 15, y: 38, w: 5, h: 5, c: 'var(--color-ink)', pigment: 'ink', o: 1.0, role: 'anchor', idx: 1 },
  { x: 32, y: 22, w: 3, h: 3, c: 'var(--color-ink)', pigment: 'ink', o: 1.0, role: 'anchor', idx: 2 },
  { x: 46, y: 12, w: 3, h: 3, c: 'var(--color-ink)', pigment: 'ink', o: 1.0, role: 'anchor', idx: 3 },
  { x: 48, y: 49, w: 4, h: 4, c: 'var(--color-ink)', pigment: 'ink', o: 1.0, role: 'anchor', idx: 4 },

  // Satellite colored sparks (3)
  { x: 52, y: 15, w: 3, h: 3, c: '#7E9B72', pigment: 'green', o: 0.85, role: 'spark', idx: 0 },
  { x: 53, y: 45, w: 2, h: 2, c: '#C95E3C', pigment: 'red', o: 1.0, role: 'spark', idx: 1 },
  { x: 24, y: 49, w: 3, h: 3, c: YELLOW, pigment: 'yellow', o: 0.96, role: 'spark', idx: 2 },
];

const snap = (v: number) => Math.round(v);

function evaluatePixel(
  p: PixelDef,
  state: KantoMarkState,
  t: number,
  elapsed: number,
  reducedMotion: boolean,
): { x: number; y: number; w: number; h: number; o: number } {
  let dx = 0;
  let dy = 0;
  let dw = 0;
  let dh = 0;
  let op = p.o;
  const isColor = p.role === 'wash' || p.role === 'fleck' || p.role === 'spark';

  if (state === 'idle') {
    // Completely still
  } else if (state === 'thinking') {
    if (p.pigment === 'blue') {
      if (reducedMotion) {
        op = Math.min(0.95, p.o + 0.28);
      } else {
        const ph = t * 2.2 + p.idx * 1.45;
        const swell = Math.sin(ph) > 0.15 ? 2 : 0;
        dx = snap(Math.sin(ph) * 2.1) - (swell ? 1 : 0);
        dy = snap(Math.cos(ph * 0.9) * 2.1) - (swell ? 1 : 0);
        dw = swell;
        dh = swell;
        op = Math.min(0.96, p.o + 0.26 + 0.14 * Math.sin(ph));
      }
    } else if (isColor) {
      op = p.o * 0.74;
    }
  } else if (state === 'working') {
    if (!reducedMotion) {
      const phase = (t % 1.6) / 1.6;
      const pulseAt = (pos: number, width: number) => {
        const d = Math.abs(phase - pos);
        return d < width ? Math.cos((d / width) * Math.PI * 0.5) : 0;
      };
      if (p.role === 'spine') {
        const hit = pulseAt(0.06 + (p.idx / 6) * 0.34, 0.14);
        if (hit > 0.35) {
          dx = 1;
          op = Math.min(1, p.o + hit * 0.16);
        }
      } else if (p.role === 'armUp') {
        const hit = pulseAt(0.28 + (p.idx / 4) * 0.32, 0.15);
        if (hit > 0.35) {
          dx = 1;
          dy = -1;
          op = Math.min(1, p.o + hit * 0.18);
        }
      } else if (p.role === 'armDn') {
        const hit = pulseAt(0.34 + (p.idx / 2) * 0.28, 0.16);
        if (hit > 0.35) {
          dx = 1;
          dy = 1;
          op = Math.min(1, p.o + hit * 0.18);
        }
      } else if (p.role === 'wash') {
        const order = [0.14, 0.36, 0.48, 0.3, 0.56][p.idx] ?? 0.3;
        const hit = pulseAt(order, 0.22);
        const swell = hit > 0.5 ? 2 : 0;
        dw = swell;
        dh = swell;
        dx = swell ? -1 : 0;
        dy = swell ? -1 : 0;
        op = Math.min(0.84, p.o + hit * 0.22);
      } else if (p.role === 'fleck') {
        const order = [0.18, 0.34, 0.32, 0.52, 0.58][p.idx] ?? 0.35;
        const hit = pulseAt(order, 0.18);
        if (hit > 0.45) {
          dx = 1;
          dy = p.idx < 3 ? -1 : 1;
          op = Math.min(0.96, p.o + hit * 0.22);
        }
      } else if (p.role === 'spark') {
        const order = [0.58, 0.64, 0.46][p.idx] ?? 0.55;
        const hit = pulseAt(order, 0.16);
        if (hit > 0.4) {
          dx = 1;
          dy = p.idx === 0 ? -1 : 1;
          op = 1;
        } else {
          op = p.o * 0.8;
        }
      }
    }
  } else if (state === 'needs_you') {
    const beatCycle = (t % 1.45) / 1.45;
    const beat = reducedMotion
      ? 0
      : (beatCycle > 0.05 && beatCycle < 0.18)
        ? 1
        : (beatCycle > 0.24 && beatCycle < 0.37)
          ? 0.8
          : 0;
    if (p.pigment === 'yellow') {
      const swell = beat > 0.5 ? 2 : 0;
      dw = swell;
      dh = swell;
      dx = (beat > 0.5 ? 1 : 0) - (swell ? 1 : 0);
      dy = (beat > 0.5 ? -2 : 0) - (swell ? 1 : 0);
      op = beat > 0 ? 0.98 : Math.min(0.86, p.o + 0.2);
    } else if (isColor) {
      op = p.o * 0.74;
    } else if (p.role === 'armUp' && p.idx <= 1 && beat > 0.5) {
      dx = 2;
      dy = -1;
    }
  } else if (state === 'done') {
    const k = !reducedMotion && elapsed < 0.65 ? Math.sin((elapsed / 0.65) * Math.PI) : 0;
    if (p.pigment === 'green') {
      const swell = k > 0.25 ? 2 : 0;
      dw = swell;
      dh = swell;
      dx = snap(k * 2.5) - (swell ? 1 : 0);
      dy = snap(-k * 2.5) - (swell ? 1 : 0);
      op = k > 0 ? 0.98 : Math.min(0.88, p.o + 0.22);
    } else if (isColor) {
      op = p.o * 0.76;
    } else if (k > 0 && (p.role === 'armUp' || p.role === 'armDn')) {
      dx = snap(k * 1.2);
    }
  } else if (state === 'error') {
    const fault = !reducedMotion && (elapsed < 0.14 || (elapsed > 0.22 && elapsed < 0.34));
    if (p.pigment === 'red') {
      op = fault ? 1 : Math.min(0.9, p.o + 0.22);
      dw = fault ? 2 : 1;
      dh = fault ? 2 : 1;
      dx = fault ? 1 : 0;
      dy = fault ? -1 : 0;
    } else if (isColor) {
      op = p.o * 0.72;
    } else if (p.role === 'armUp') {
      dx = fault ? 3 : 2;
      dy = fault ? -1 : 0;
    } else if (p.role === 'armDn') {
      dx = fault ? -3 : -1;
      dy = fault ? 1 : 1;
    } else if (p.role === 'spine' && p.idx % 2 === 1 && fault) {
      dx = -2;
    }
  }

  return { x: p.x + dx, y: p.y + dy, w: p.w + dw, h: p.h + dh, o: op };
}

/**
 * Rolls up the whole workspace into one glanceable state for Kanto's sidebar mark.
 * Priority: error > needs_you > working > thinking > done > idle.
 */
export function deriveGlobalKantoState(input: {
  agents: Agent[];
  live: Record<string, LiveState>;
  approvals: Approval[];
  reactions: Record<string, Reaction | undefined>;
  connected: boolean;
  paused: boolean;
  now?: number;
}): GlobalKantoStatus {
  const { agents, live, approvals, reactions, connected, paused } = input;
  const now = input.now ?? Date.now();
  const agentName = (id?: string) => agents.find((a) => a.id === id)?.name;
  const liveList = Object.values(live);

  // 1. Error
  const erroredAgent = agents.find((a) => a.status === 'error');
  if (erroredAgent) {
    return {
      state: 'error',
      label: `Kanto · ${erroredAgent.name}: ${erroredAgent.statusDetail || 'Needs attention'}`,
      agentId: erroredAgent.id,
    };
  }
  const errorReaction = Object.entries(reactions).find(([, r]) => r?.mood === 'error');
  if (errorReaction) {
    const [agentId, r] = errorReaction;
    return {
      state: 'error',
      label: `Kanto · ${agentName(agentId) ?? 'Run'} needs attention`,
      agentId,
      chatId: r?.chatId,
    };
  }

  // 2. Needs you (approvals, waiting runs, or unconfigured model)
  if (approvals.length > 0) {
    const first = approvals[0];
    return {
      state: 'needs_you',
      label: approvals.length === 1
        ? `Kanto · Needs approval (${agentName(first.agentId) ?? 'agent'})`
        : `Kanto · ${approvals.length} approvals waiting`,
      agentId: first.agentId,
      chatId: first.chatId,
      needsApproval: true,
    };
  }
  const waiting = liveList.find((l) => l.state === 'waiting');
  if (waiting) {
    return {
      state: 'needs_you',
      label: `Kanto · ${agentName(waiting.agentId) ?? 'Agent'}: ${waiting.activity?.text ?? 'Waiting for you'}`,
      agentId: waiting.agentId,
      chatId: waiting.chatId,
    };
  }
  const needsModel = agents.find((a) => a.status === 'needs_model');
  if (needsModel) {
    return {
      state: 'needs_you',
      label: `Kanto · ${needsModel.name} needs a model`,
      agentId: needsModel.id,
    };
  }

  // 3. Working (active tool / file / search / exec / speech) vs 4. Thinking
  const running = liveList.filter(
    (l) => l.state === 'running' && l.activity?.text !== 'Reconnecting to Hermes',
  );
  const workingRun = running.find((l) => l.activity?.kind && l.activity.kind !== 'thinking');
  if (workingRun) {
    const who = agentName(workingRun.agentId);
    const what = workingRun.activity?.text || 'Working';
    return {
      state: 'working',
      label: who ? `Kanto · ${who}: ${what}` : `Kanto · ${what}`,
      agentId: workingRun.agentId,
      chatId: workingRun.chatId,
    };
  }
  if (running.length > 0) {
    const first = running[0];
    const who = agentName(first.agentId);
    const what = first.activity?.text || 'Thinking';
    return {
      state: 'thinking',
      label: who ? `Kanto · ${who}: ${what}` : `Kanto · ${what}`,
      agentId: first.agentId,
      chatId: first.chatId,
    };
  }

  // 5. Done (transient settle after completion)
  const doneEntry = Object.entries(reactions).find(
    ([, r]) => r?.mood === 'success' && now - r.at < 2200,
  );
  if (doneEntry) {
    const [agentId, r] = doneEntry;
    return {
      state: 'done',
      label: `Kanto · ${agentName(agentId) ?? 'Run'} finished`,
      agentId,
      chatId: r?.chatId,
    };
  }

  // 6. Idle
  if (!connected) return { state: 'idle', label: 'Kanto · Reconnecting…' };
  if (paused) return { state: 'idle', label: 'Kanto · Paused' };
  return { state: 'idle', label: 'Kanto · Ready' };
}

export function KantoMark({
  state = 'idle',
  size = 52,
}: {
  state?: KantoMarkState;
  size?: number;
}) {
  const rectRefs = useRef<(SVGRectElement | null)[]>([]);
  const stateStartRef = useRef<number>(performance.now());

  useEffect(() => {
    stateStartRef.current = performance.now();
    const reduced =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const paint = (now: number) => {
      const t = now / 1000;
      const elapsed = (now - stateStartRef.current) / 1000;
      for (let i = 0; i < PIXELS.length; i++) {
        const el = rectRefs.current[i];
        if (!el) continue;
        const v = evaluatePixel(PIXELS[i], state, t, elapsed, reduced);
        el.setAttribute('x', String(v.x));
        el.setAttribute('y', String(v.y));
        el.setAttribute('width', String(v.w));
        el.setAttribute('height', String(v.h));
        el.setAttribute('fill-opacity', v.o.toFixed(2));
      }
    };

    paint(performance.now());

    // Zero timers or rAF when idle or reduced-motion; one-shot states stop once settled.
    if (state === 'idle' || reduced) return;

    let raf = 0;
    const loop = (now: number) => {
      paint(now);
      const elapsed = (now - stateStartRef.current) / 1000;
      if ((state === 'done' && elapsed > 0.75) || (state === 'error' && elapsed > 0.45)) {
        return;
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [state]);

  return (
    <svg
      width={size}
      height={size}
      viewBox="8 6 50 50"
      shapeRendering="crispEdges"
      aria-hidden="true"
      className="kano-mark"
    >
      {PIXELS.map((p, i) => (
        <rect
          key={i}
          ref={(el) => {
            rectRefs.current[i] = el;
          }}
          x={p.x}
          y={p.y}
          width={p.w}
          height={p.h}
          fill={p.c}
          fillOpacity={p.o}
        />
      ))}
    </svg>
  );
}
