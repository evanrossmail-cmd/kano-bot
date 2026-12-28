import type { ActivityKind } from './types.js';

/**
 * Turns a real tool event into the short phrase shown beside the agent's avatar.
 * Only tool names and (for Kanto tools) their arguments are used: this never
 * invents or exposes the model's private reasoning.
 */
export interface Activity { kind: ActivityKind; text: string }

const BUILTIN: Record<string, Activity> = {
  web_search: { kind: 'researching', text: 'Searching sources' },
  web_extract: { kind: 'researching', text: 'Reading a page' },
  x_search: { kind: 'researching', text: 'Searching X' },
  session_search: { kind: 'remembering', text: 'Looking through past conversations' },
  memory: { kind: 'remembering', text: 'Updating its notes' },
  terminal: { kind: 'terminal', text: 'Running a command' },
  process_manage: { kind: 'terminal', text: 'Checking a running command' },
  execute_code: { kind: 'terminal', text: 'Running code' },
  read_file: { kind: 'working', text: 'Reading a file' },
  search_files: { kind: 'working', text: 'Searching files' },
  write_file: { kind: 'writing', text: 'Writing a file' },
  patch: { kind: 'writing', text: 'Editing a file' },
  skills_list: { kind: 'working', text: 'Checking its skills' },
  skill_view: { kind: 'working', text: 'Reading a skill' },
  skill_manage: { kind: 'writing', text: 'Updating a skill' },
  todo_list: { kind: 'working', text: 'Planning the steps' },
  delegate_task: { kind: 'messaging', text: 'Briefing a helper' },
  cronjob_manage: { kind: 'working', text: 'Setting up a schedule' },
  vision_analyze: { kind: 'working', text: 'Looking at an image' },
  image_generate: { kind: 'working', text: 'Creating an image' },
  text_to_speech: { kind: 'working', text: 'Preparing audio' },
  honcho_search: { kind: 'remembering', text: 'Searching memory' },
  honcho_context: { kind: 'remembering', text: 'Recalling context' },
  honcho_reasoning: { kind: 'remembering', text: 'Thinking about what it knows' },
  honcho_profile: { kind: 'remembering', text: 'Checking your profile' },
  honcho_conclude: { kind: 'remembering', text: 'Saving something it learned' },
};

type Describer = (args: Record<string, any>) => Activity;
const kanoDescribers = new Map<string, Describer>();
export const registerActivity = (tool: string, fn: Describer) => kanoDescribers.set(tool, fn);

export function describeTool(tool: string, args?: Record<string, any>): Activity {
  const d = kanoDescribers.get(tool);
  if (d) { try { return d(args ?? {}); } catch { /* fall through */ } }
  if (BUILTIN[tool]) return BUILTIN[tool];
  if (tool.startsWith('browser_')) return { kind: 'researching', text: 'Browsing the web' };
  if (tool.startsWith('computer_')) return { kind: 'computer', text: 'Using its computer' };
  if (tool.startsWith('mcp_')) return { kind: 'apps', text: 'Using a connected tool' };
  return { kind: 'working', text: `Using ${tool.replace(/_/g, ' ')}` };
}

export const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
