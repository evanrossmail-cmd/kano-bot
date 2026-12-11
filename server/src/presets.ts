// Agent presets: a starting role with the tools, execution scope, effort and working habits that role needs.
// Pure data, no imports, so the web app reads the same list through @shared/presets.

export type PresetExecTarget = 'remote' | 'local';

export interface AgentPreset {
  id: string;
  label: string;
  /** Filled into the Role field. Also how an existing agent is matched to its preset. */
  role: string;
  /** One line for the picker. */
  summary: string;
  /** A starting "What it is for", used only when the owner leaves it empty. */
  description: string;
  execTarget: PresetExecTarget;
  /** Hermes toolsets added on top of the base set. Local shell/file tools come from execTarget, not from here. */
  extraToolsets: string[];
  effort: 'medium' | 'high';
  /** Extra "How you work" lines for the agent's SOUL.md. */
  habits: string[];
}

export const AGENT_PRESETS: AgentPreset[] = [
  {
    id: 'assistant',
    label: 'Assistant',
    role: 'Assistant',
    summary: 'Everyday requests, messages, plans and lookups.',
    description: 'Handles everyday requests: answers, plans, drafts and lookups.',
    execTarget: 'remote',
    extraToolsets: [],
    effort: 'medium',
    habits: [],
  },
  {
    id: 'coder',
    label: 'Coder',
    role: 'Coder',
    summary: 'Writes, runs and fixes code in its own workspace folder on this Mac.',
    description: 'Writes, runs, tests and fixes code and scripts.',
    execTarget: 'local',
    extraToolsets: [],
    effort: 'high',
    habits: [
      'Read the code before changing it, and keep changes in the project you were asked to work on.',
      'Run what you build: execute it, run the tests, and report the real output. Do not stop at a plan or a stub.',
      'When a command fails, read the error and try a fix or a different approach before reporting a blocker.',
      'Use git in the workspace: small commits with clear messages, so any change can be undone.',
    ],
  },
  {
    id: 'researcher',
    label: 'Researcher',
    role: 'Researcher',
    summary: 'Searches the web, reads sources and writes up findings.',
    description: 'Researches questions on the web and writes up findings with sources.',
    execTarget: 'remote',
    // x_search is left off: it needs an xAI key and is billed per use. Add it in the agent's settings.
    extraToolsets: ['browser'],
    effort: 'high',
    habits: [
      'Check several sources before concluding, and link the ones you relied on.',
      'Separate what a source says from your own inference, and say when sources disagree.',
    ],
  },
  {
    id: 'creative',
    label: 'Creative',
    role: 'Creative',
    summary: 'Writing, images and voice: drafts, visuals and ideas.',
    description: 'Writes, drafts and makes images and audio.',
    execTarget: 'remote',
    extraToolsets: ['image_gen', 'tts'],
    effort: 'medium',
    habits: [
      'Offer a first draft quickly, then refine from feedback rather than asking questions up front.',
    ],
  },
];

export const presetById = (id: unknown): AgentPreset | null =>
  typeof id === 'string' ? AGENT_PRESETS.find((p) => p.id === id) ?? null : null;

/** The preset an agent's role names, such as "Coder" or "coder", if any. */
export const presetForRole = (role: unknown): AgentPreset | null => {
  const r = typeof role === 'string' ? role.trim().toLowerCase() : '';
  return r ? AGENT_PRESETS.find((p) => p.role.toLowerCase() === r) ?? null : null;
};
