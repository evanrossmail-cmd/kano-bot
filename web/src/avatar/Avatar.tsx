import { CELL, faces, pixelScale } from './pixels';
import { DARK_OPACITY, TONES, eyePath, rasterPixel, solidEyes, solidPaths } from './solid';
import { useAttention, type ScanMode } from './useAttention';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import type { ActivityKind, AvatarShape } from '@shared/types';
import { palette } from '../lib/colors';

export type AvatarMood = ActivityKind | 'idle' | 'resting' | 'listening' | 'success' | 'error' | 'offline';

export const isWorking = (mood: AvatarMood) => !['idle', 'resting', 'paused', 'waiting', 'queued', 'offline', 'success', 'error'].includes(mood);

/** Small glyphs for the prop badge, drawn in a 10 by 10 box. */
const GLYPH: Partial<Record<AvatarMood, ReactNode>> = {
  success: <path d="m2 5 2 2 4-4" />,
  error: <><path d="M5 2v3.5" /><circle cx="5" cy="8" r=".4" /></>,
  offline: <><path d="M2 2l6 6M1.5 5a5 5 0 0 1 7 0M3 6.5a3 3 0 0 1 4 0" /><circle cx="5" cy="8" r=".4" /></>,
  listening: <><path d="M2 6V5a3 3 0 0 1 6 0v1M2 5v3M8 5v3" /></>,
  researching: <><circle cx="4.300" cy="4.300" r="2.700" /><path d="m6.300 6.300 2.400 2.400" /></>,
  writing: <path d="M2 8l.6-2.200L7 1.400 8.600 3 4.200 7.400 2 8Z" />,
  messaging: <><rect x="1.200" y="2.400" width="7.600" height="5.200" rx="1" /><path d="m1.700 3.200 3.300 2.600 3.300-2.600" /></>,
  apps: <><rect x="1.600" y="1.600" width="2.800" height="2.800" rx=".6" /><rect x="5.600" y="1.600" width="2.800" height="2.800" rx=".6" /><rect x="1.600" y="5.600" width="2.800" height="2.800" rx=".6" /><rect x="5.600" y="5.600" width="2.800" height="2.800" rx=".6" /></>,
  remembering: <path d="M3 1.500h4v7L5 6.800 3 8.500v-7Z" />,
  queued: <><circle cx="5" cy="5" r="3.500" /><path d="M5 3v2.200l1.500.9" /></>,
  paused: <path d="M3.600 2.600v4.800M6.400 2.600v4.800" />,
  waiting: <><path d="M5 2v3.600" /><path d="M5 7.800v.1" /></>,
  working: <path d="M2.400 5h.1M5 5h.1M7.600 5h.1" />,
};

interface Props {
  shape: string;
  color: string;
  size: number;
  mood?: AvatarMood;
  /** A small star for the main agent. Hidden while an activity prop is showing in the same corner. */
  main?: boolean;
  /** A faint shadow on the ground beneath it. For the large portrait only (the workspace header, an empty chat). */
  grounded?: boolean;
  title?: string;
  className?: string;
  motion?: 'full' | 'quiet' | 'hover' | 'none' | 'header';

}

export function Avatar({ shape, color, size, mood = 'idle', main, grounded, title, className, motion = 'none' }: Props) {
  const ref = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(false);
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    if (motion === 'none') return;
    const el = ref.current!;
    const media = matchMedia('(prefers-reduced-motion: reduce)');
    let intersecting = true;
    const update = () => { setVisible(intersecting && document.visibilityState === 'visible'); setReduced(media.matches); };
    const observer = new IntersectionObserver(([e]) => { intersecting = e.isIntersecting; update(); });
    observer.observe(el);
    document.addEventListener('visibilitychange', update);
    media.addEventListener('change', update); update();
    return () => { observer.disconnect(); document.removeEventListener('visibilitychange', update); media.removeEventListener('change', update); };
  }, [motion]);

  const avatarShape = (shape in faces ? shape : 'orb') as AvatarShape;
  const f = faces[avatarShape];
  // The solid seen straight on; useAttention turns it. Larger avatars are drawn in half-size pixels.
  const px = rasterPixel(size, pixelScale(size));
  const rest = solidPaths(avatarShape, 0, 0, px);
  const restEyes = solidEyes(avatarShape, 0, 0);
  // Working agents move at different moments, so a row of them never moves in unison.
  const beat = -([...`${shape}${color}`].reduce((sum, c) => sum + c.charCodeAt(0), 0) % 90) / 10;
  const eye = 'var(--color-avatar-eye)';
  const busy = isWorking(mood);
  const hoverOnly = motion === 'hover';
  // Avatars are still unless they are working. Hovering is handled by useAttention and the stylesheet.
  const animate = busy && visible && !reduced && motion !== 'none' && !hoverOnly;
  const scanMode: ScanMode = !animate ? 'none' : mood === 'listening' ? 'listen' : mood === 'speaking' ? 'speak' : 'work';
  useAttention(ref, avatarShape, px, visible && !reduced && motion !== 'none', motion === 'header', scanMode, -beat, hoverOnly);

  const glyph = !busy && GLYPH[mood];
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '');
  return (
    <span ref={ref} data-shape={shape} data-state={mood} data-motion={motion} className={`avatar is-${mood}${animate ? ' can-animate' : ''}${busy ? ' is-busy' : ''} ${className ?? ''}`} style={{ width: size, height: size, '--avatar-scale': pixelScale(size), '--beat': `${beat}s` } as React.CSSProperties} role="img" aria-label={title ?? `Agent: ${mood}`} title={title}>
      <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden>
        <defs>
          <mask id={`eyeCutout${uid}`} maskUnits="userSpaceOnUse" x="-8" y="-8" width="64" height="64">
            <rect x="-8" y="-8" width="64" height="64" fill="white" />
            <use href={`#face${uid}`} filter="brightness(0)" />
          </mask>
          {/* The eyes are paint on the surface, so they never show beyond the body's outline. */}
          <clipPath id={`body${uid}`}><path className="avatar__clip" d={rest.base} /></clipPath>
          {grounded && <radialGradient id={`ag${uid}`}><stop offset="0" stopColor="#000" stopOpacity="0.3" /><stop offset="1" stopColor="#000" stopOpacity="0" /></radialGradient>}
        </defs>
        {grounded && <ellipse className="avatar__ground" cx="24" cy="46.400" rx="14" ry="2.300" fill={`url(#ag${uid})`} />}
        <g className="avatar__turn">
        <g className="avatar__lean"><g className="avatar__character">
        <g className="avatar__paint" style={{ '--eye-cutout': `url(#eyeCutout${uid})` } as React.CSSProperties}>
        <g className="avatar__body" style={{ color: palette(color).fill }} fill="currentColor" shapeRendering="crispEdges">
          <path className="avatar__base" d={rest.base} />
          {TONES.map((val, i) => (
            <path key={i} className="avatar__shade" data-tone={i} d={rest.tones[i]} fill={val > 0 ? '#FFFFFF' : '#000000'} fillOpacity={Math.abs(val)} />
          ))}
          <path className="avatar__dark" d={rest.dark} fill="#000000" fillOpacity={DARK_OPACITY} />
        </g>
        </g>
        <g className="avatar__face-paint" clipPath={`url(#body${uid})`}>
        <g className="avatar__face" id={`face${uid}`} transform={`translate(${f.x * CELL} ${f.y * CELL})`} fill={eye} stroke={eye}>
          <g className="avatar__tracking"><g className="avatar__gaze">
            <g className="avatar__eyes" stroke="none">
              {/* Paths, not rectangles: while turning, each eye takes the shape of the surface it sits on. */}
              <path className="avatar__eye-l" shapeRendering="crispEdges" d={eyePath(restEyes[0], f.x * CELL, f.y * CELL)} />
              <path className="avatar__eye-r" shapeRendering="crispEdges" d={eyePath(restEyes[1], f.x * CELL, f.y * CELL)} />
            </g>
          </g>
        </g></g>
        </g></g></g></g>
        {glyph ? (
          <g className="avatar__prop" transform="translate(32 32)">
            <rect x="2" y="2" width="14" height="14" className={`avatar__prop-bg${mood === 'waiting' || mood === 'error' ? ' is-attention' : ''}`} />
            <g transform="translate(4 4)" fill="none" strokeWidth="1.300" strokeLinecap="round" strokeLinejoin="round" className={`avatar__prop-glyph${mood === 'waiting' || mood === 'error' ? ' is-attention' : ''}`}>{glyph}</g>
          </g>
        ) : main ? (
          <g className="avatar__star" transform="translate(32 32)">
            <rect x="2" y="2" width="14" height="14" className="avatar__star-bg" />
            <path transform="translate(1 1)" d="M8 3.400l1.400 2.900 3.200.400-2.300 2.200.600 3.100L8 10.500 5.100 12l.600-3.100-2.300-2.200 3.200-.400L8 3.400Z" className="avatar__star-glyph" />
          </g>
        ) : null}
      </svg>
    </span>
  );
}

/** Several agents as one picture, for group and team conversations: up to four small avatars in a cluster. */
export function GroupAvatar({ members, size, title }: { members: { avatarShape: string; avatarColor: string; id: string }[]; size: number; title?: string }) {
  const list = members.slice(0, 4);
  const each = Math.round(size * (list.length <= 1 ? 0.9 : list.length === 2 ? 0.62 : 0.54));
  const spots: [number, number][] = list.length <= 1 ? [[0.05, 0.05]]
    : list.length === 2 ? [[0, 0.04], [0.38, 0.34]]
    : list.length === 3 ? [[0.23, 0], [0, 0.44], [0.46, 0.44]]
    : [[0, 0], [0.46, 0], [0, 0.46], [0.46, 0.46]];
  return (
    <span className="avatar avatar--group" style={{ width: size, height: size }} role="img" aria-label={title} title={title}>
      {list.map((m, i) => <span key={m.id} className="avatar--group__one" style={{ left: spots[i][0] * size, top: spots[i][1] * size }}><Avatar shape={m.avatarShape} color={m.avatarColor} size={each} /></span>)}
    </span>
  );
}

/** The Kanto Bot mark: a square tile with the same two eyes the agents have. */
export function BrandMark({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" role="img" aria-label="Kanto Bot">
      <rect x="3" y="3" width="42" height="42" fill="var(--color-primary)" />
      <rect x="15" y="15" width="6" height="9" fill="var(--color-on-primary)" />
      <rect x="27" y="15" width="6" height="9" fill="var(--color-on-primary)" />
      <rect x="15" y="33" width="18" height="3" fill="var(--color-on-primary)" />
    </svg>
  );
}
