import { useEffect, type RefObject } from 'react';
import type { AvatarShape } from '@shared/types';
import { CELL, faces } from './pixels';
import { MAX_PITCH, MAX_YAW, TONES, eyePath, solidEyes, solidPaths } from './solid';

const bound = (n: number) => Math.max(-1, Math.min(1, n));

export type ScanMode = 'none' | 'work' | 'listen' | 'speak';

/**
 * Turns an avatar's solid towards what it is looking at (the pointer, or the end of a reply being written), without
 * React re-renders: yaw and pitch ease on requestAnimationFrame only while moving, and stop once it settles. Each
 * frame redraws the solid's pixels (solid.ts, remembered per pose) and moves the eyes with its surface.
 */
export function useAttention(
  ref: RefObject<HTMLSpanElement | null>,
  shape: AvatarShape,
  pixel: 1 | 2,
  enabled: boolean,
  watchResponse: boolean,
  scanMode: ScanMode = 'none',
  phaseSec = 0,
  hoverOnly = false,
) {
  useEffect(() => {
    const el = ref.current;
    if (!el || !enabled) return;

    const baseEl = el.querySelector<SVGPathElement>('.avatar__base');
    const clipEl = el.querySelector<SVGPathElement>('.avatar__clip');
    const darkEl = el.querySelector<SVGPathElement>('.avatar__dark');
    const toneEls = TONES.map((_, i) => el.querySelector<SVGPathElement>(`.avatar__shade[data-tone="${i}"]`));
    const eyeLeftEl = el.querySelector<SVGPathElement>('.avatar__eye-l');
    const eyeRightEl = el.querySelector<SVGPathElement>('.avatar__eye-r');

    const fine = matchMedia('(hover: hover) and (pointer: fine)');
    const target = hoverOnly ? el : (el.closest<HTMLElement>('.atile, .pill') ?? el);
    const pane = watchResponse ? el.closest<HTMLElement>('.convo-pane') : null;
    const transcript = pane?.querySelector<HTMLElement>('.transcript');

    const faceOriginX = faces[shape].x * CELL;
    const faceOriginY = faces[shape].y * CELL;
    const TRACK_X = 3.8;
    const TRACK_Y = 2.0;

    let hovering = false;
    let pointerFrame = 0;
    let animFrame = 0;
    let timer = 0;
    let px = 0;
    let py = 0;
    let gaze: [number, number] = [0, 0];
    let targetX = 0;
    let targetY = 0;
    let curX = 0;
    let curY = 0;
    let eyeX = 0;
    let eyeY = 0;
    let source: 'rest' | 'pointer' | 'response' = 'rest';
    let lastTs = 0;
    let renderedFlat = true;
    let lastBodyKey = '';

    const applyPose = (bx: number, by: number, ex: number, ey: number) => {
      const bodyFlat = Math.abs(bx) < 1e-3 && Math.abs(by) < 1e-3;
      const eyeFlat = Math.abs(ex) < 1e-3 && Math.abs(ey) < 1e-3;
      const flat = bodyFlat && eyeFlat;
      const sbx = bodyFlat ? 0 : bx;
      const sby = bodyFlat ? 0 : by;
      const sex = eyeFlat ? 0 : ex;
      const sey = eyeFlat ? 0 : ey;

      el.style.setProperty('--look-x', String(sex));
      el.style.setProperty('--look-y', String(sey));

      if (flat && renderedFlat) return;
      renderedFlat = flat;

      const yaw = sbx * MAX_YAW;
      const pitch = sby * MAX_PITCH;
      const bodyKey = `${Math.round(sbx * 40)}:${Math.round(sby * 40)}`;
      if (bodyKey !== lastBodyKey) {
        lastBodyKey = bodyKey;
        const body = solidPaths(shape, yaw, pitch, pixel);
        baseEl?.setAttribute('d', body.base);
        clipEl?.setAttribute('d', body.base);
        darkEl?.setAttribute('d', body.dark);
        toneEls.forEach((t, i) => t?.setAttribute('d', body.tones[i]));
      }
      if (eyeLeftEl && eyeRightEl) {
        // Subtract the CSS .avatar__tracking transform so eyes land exactly at solidEyes(yaw, pitch, eyeX, eyeY).
        const offX = faceOriginX + sex * TRACK_X;
        const offY = faceOriginY + sey * TRACK_Y;
        const [eL, eR] = solidEyes(shape, yaw, pitch, sex, sey);
        const rendering = flat ? 'crispEdges' : 'geometricPrecision';
        eyeLeftEl.setAttribute('d', eyePath(eL, offX, offY));
        eyeRightEl.setAttribute('d', eyePath(eR, offX, offY));
        eyeLeftEl.setAttribute('shape-rendering', rendering);
        eyeRightEl.setAttribute('shape-rendering', rendering);
      }
    };

    const scanTarget = (nowMs: number): [number, number] => {
      if (hoverOnly || scanMode === 'none') return [0, 0];
      const t = nowMs / 1000 + phaseSec;
      if (scanMode === 'listen') {
        return [Math.sin(t * 1.1) * 0.14, -0.58];
      }
      if (scanMode === 'speak') {
        return [Math.sin(t * 2.1) * 0.24, Math.sin(t * 3.2) * 0.12];
      }
      // Calm 3.6s scan cycle: eyes dart first, then the 3D solid smoothly turns left, pauses, turns right, pauses.
      const cycle = ((t % 3.6) + 3.6) % 3.6;
      let tx = 0;
      if (cycle < 0.35) tx = 0;
      else if (cycle < 1.55) tx = -0.82;
      else if (cycle < 1.95) tx = 0;
      else if (cycle < 3.15) tx = 0.82;
      else tx = 0;
      const ty = Math.sin(t * 1.4) * 0.12;
      return [tx, ty];
    };

    const step = (ts: number) => {
      animFrame = 0;
      const dt = lastTs ? Math.min(0.05, (ts - lastTs) / 1000) : 1 / 60;
      lastTs = ts;

      let goalX = targetX;
      let goalY = targetY;
      const scanning = !hovering && source === 'rest' && !hoverOnly && scanMode !== 'none';
      if (scanning) {
        [goalX, goalY] = scanTarget(ts);
      }

      // Eyes ease faster than the 3D body so they dart toward the target first and the solid follows.
      const bodySpeed = scanning ? 6.0 : 18;
      const eyeSpeed = scanning ? 16.0 : 36;
      const bodyAlpha = 1 - Math.exp(-bodySpeed * dt);
      const eyeAlpha = 1 - Math.exp(-eyeSpeed * dt);
      curX += (goalX - curX) * bodyAlpha;
      curY += (goalY - curY) * bodyAlpha;
      eyeX += (goalX - eyeX) * eyeAlpha;
      eyeY += (goalY - eyeY) * eyeAlpha;

      const settled = !scanning
        && Math.abs(goalX - curX) < 0.0035 && Math.abs(goalY - curY) < 0.0035
        && Math.abs(goalX - eyeX) < 0.0035 && Math.abs(goalY - eyeY) < 0.0035;
      if (settled) {
        curX = goalX;
        curY = goalY;
        eyeX = goalX;
        eyeY = goalY;
      }

      applyPose(curX, curY, eyeX, eyeY);

      if (scanning || !settled) {
        animFrame = requestAnimationFrame(step);
      } else {
        lastTs = 0;
      }
    };

    const kick = () => {
      if (!animFrame) {
        lastTs = 0;
        animFrame = requestAnimationFrame(step);
      }
    };

    const setTarget = (x: number, y: number, nextSource: 'rest' | 'pointer' | 'response') => {
      targetX = bound(x);
      targetY = bound(y);
      source = nextSource;
      el.dataset.attention = nextSource;
      kick();
    };

    const update = () => {
      clearTimeout(timer);
      timer = 0;
      const bubble = transcript?.querySelector('.bubble.is-agent.is-streaming');
      gaze = [0, 0];
      if (bubble && transcript) {
        const a = el.getBoundingClientRect();
        const viewport = transcript.getBoundingClientRect();
        const walker = document.createTreeWalker(bubble, NodeFilter.SHOW_TEXT);
        let tail: Node = bubble;
        while (tail.lastChild) tail = tail.lastChild;
        walker.currentNode = tail;
        while (tail.nodeType !== Node.TEXT_NODE || !tail.textContent?.trim()) {
          const prev = walker.previousNode();
          if (!prev) break;
          tail = prev;
        }
        const last = tail.nodeType === Node.TEXT_NODE ? (tail as Text) : null;
        let end: DOMRect | undefined;
        if (last) {
          const range = document.createRange();
          range.setStart(last, Math.max(0, last.length - 1));
          range.setEnd(last, last.length);
          end = range.getBoundingClientRect();
        }
        const headerBottom = pane?.querySelector('.pillbar')?.getBoundingClientRect().bottom ?? viewport.top;
        if (end && end.bottom > Math.max(viewport.top, headerBottom) && end.top < viewport.bottom && end.right > viewport.left && end.left < viewport.right) {
          const dx = end.right - (a.left + a.width / 2);
          const dy = end.bottom - (a.top + a.height / 2);
          const scale = Math.max(180, Math.hypot(dx, dy));
          gaze = [dx / scale, dy / scale];
        } else {
          gaze = [0, 0.65];
        }
      }
      if (!hovering) setTarget(gaze[0], gaze[1], bubble ? 'response' : 'rest');
    };

    const schedule = () => {
      if (!timer) timer = window.setTimeout(update, 100);
    };

    const move = (e: PointerEvent) => {
      if (!fine.matches || e.pointerType === 'touch') return;
      hovering = true;
      px = e.clientX;
      py = e.clientY;
      if (!pointerFrame) {
        pointerFrame = requestAnimationFrame(() => {
          pointerFrame = 0;
          const box = target.getBoundingClientRect();
          const nx = box.width > 0 ? (px - box.left - box.width / 2) / (box.width / 2) : 0;
          const ny = box.height > 0 ? (py - box.top - box.height / 2) / (box.height / 2) : 0;
          setTarget(nx, ny, 'pointer');
        });
      }
    };

    const leave = () => {
      hovering = false;
      cancelAnimationFrame(pointerFrame);
      pointerFrame = 0;
      update();
    };

    target.addEventListener('pointermove', move);
    target.addEventListener('pointerleave', leave);
    target.addEventListener('pointercancel', leave);
    fine.addEventListener('change', leave);

    const observer = transcript ? new MutationObserver(schedule) : null;
    const resize = transcript || pane ? new ResizeObserver(schedule) : null;
    if (transcript) {
      observer!.observe(transcript, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['class'] });
      transcript.addEventListener('scroll', schedule, { passive: true });
      resize!.observe(transcript);
    }
    if (pane) resize!.observe(pane);

    // The previous effect's clean-up has just put its own shape back over what React drew, so draw this one.
    renderedFlat = false;
    applyPose(0, 0, 0, 0);
    update();
    if (!hoverOnly && scanMode !== 'none') kick();

    return () => {
      cancelAnimationFrame(pointerFrame);
      cancelAnimationFrame(animFrame);
      clearTimeout(timer);
      observer?.disconnect();
      resize?.disconnect();
      target.removeEventListener('pointermove', move);
      target.removeEventListener('pointerleave', leave);
      target.removeEventListener('pointercancel', leave);
      fine.removeEventListener('change', leave);
      transcript?.removeEventListener('scroll', schedule);
      el.dataset.attention = 'rest';
      renderedFlat = false;
      lastBodyKey = '';
      applyPose(0, 0, 0, 0);
    };
  }, [ref, shape, pixel, enabled, watchResponse, scanMode, phaseSec, hoverOnly]);
}
