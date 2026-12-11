import type { CSSProperties } from 'react';
import { AGENT_COLORS, type AgentColor } from '@shared/types';

/**
 * Agent colours: a matte, low-saturation family (terracotta, ochre, sage,
 * dusty rose, slate and so on). `fill` is the avatar. `bubble` is the colour of
 * your messages in that agent's chats and `action` its buttons and toggles;
 * both are dark enough for white text (at least 4.5:1).
 *
 * The keys are stored with each agent, so they stay; only the values changed.
 */
export interface AgentPalette { fill: string; bubble: string; action: string; hover: string; name: string }

export const PALETTES: Record<AgentColor, AgentPalette> = {
  // Ink follows the theme (charcoal on light, bone on dark), so it uses tokens.
  ink: { name: 'Charcoal', fill: 'var(--color-avatar-ink)', bubble: 'var(--color-bubble-user)', action: 'var(--color-primary)', hover: 'var(--color-bg-primary-hover)' },
  coral: { name: 'Terracotta', fill: '#C8745A', bubble: '#A4553D', action: '#A4553D', hover: '#8E4832' },
  amber: { name: 'Ochre', fill: '#C79A45', bubble: '#8C681F', action: '#8C681F', hover: '#775818' },
  moss: { name: 'Sage', fill: '#8AA37B', bubble: '#56744B', action: '#56744B', hover: '#48633F' },
  teal: { name: 'Sea', fill: '#6FA39C', bubble: '#3F756E', action: '#3F756E', hover: '#34635D' },
  sky: { name: 'Mist blue', fill: '#7D9DBB', bubble: '#4A6F90', action: '#4A6F90', hover: '#3E5F7C' },
  indigo: { name: 'Dusk', fill: '#8B8DBE', bubble: '#5C5F97', action: '#5C5F97', hover: '#4E5183' },
  plum: { name: 'Heather', fill: '#A688B0', bubble: '#775A85', action: '#775A85', hover: '#664C72' },
  rose: { name: 'Dusty rose', fill: '#C9919A', bubble: '#9C5C67', action: '#9C5C67', hover: '#874E58' },
  clay: { name: 'Clay', fill: '#B08A6C', bubble: '#84603F', action: '#84603F', hover: '#715135' },
  slate: { name: 'Slate', fill: '#8791A0', bubble: '#57626F', action: '#57626F', hover: '#49535F' },
};
export const COLOR_ORDER = AGENT_COLORS;

export const palette = (c: string | undefined): AgentPalette => PALETTES[(c as AgentColor) ?? 'ink'] ?? PALETTES.ink;

/** CSS custom properties that theme a subtree with an agent's colour. */
export function agentVars(c: string | undefined): CSSProperties {
  const p = palette(c);
  const ink = p === PALETTES.ink;
  return {
    ['--agent-fill' as string]: p.fill, ['--agent-bubble' as string]: p.bubble, ['--agent-action' as string]: p.action, ['--agent-action-hover' as string]: p.hover,
    ['--agent-accent-l' as string]: p.action,
    ['--agent-accent-d' as string]: p.fill,
    ['--agent-on-action' as string]: ink ? 'var(--color-on-primary)' : '#FFFFFF',
    ['--agent-soft' as string]: ink ? 'var(--color-bg-tertiary)' : `color-mix(in srgb, ${p.fill} 20%, transparent)`,
    ['--agent-text' as string]: ink ? 'var(--color-text-primary)' : `color-mix(in srgb, ${p.fill} 55%, var(--color-text-primary))`,
  };
}
