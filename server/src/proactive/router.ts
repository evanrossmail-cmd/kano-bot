import { getAgentCore, listAgentsCore, mainAgent } from '../agents.js';
import { db } from '../db.js';
import type { Agent } from '../types.js';
import type { ProactiveCategory } from './types.js';

const STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'your', 'about', 'into', 'when', 'where',
  'what', 'will', 'have', 'been', 'they', 'their', 'them', 'then', 'than', 'only', 'just', 'more',
  'some', 'over', 'also', 'very', 'here', 'there', 'after', 'before', 'today', 'tomorrow', 'agent',
  'assistant', 'helper', 'task', 'tasks', 'work', 'help', 'main', 'general',
]);

const DOMAIN_HINTS: Array<{ pattern: RegExp; keywords: string[]; toolHints: string[] }> = [
  {
    pattern: /\b(git|repo|repository|commit|branch|pr|pull request|deploy|build|bug|stack trace|typescript|python|swift|rust|test suite|ci|codebase|refactor|server|api)\b/i,
    keywords: ['code', 'coding', 'engineer', 'engineering', 'developer', 'dev', 'software', 'ops', 'devops', 'tech', 'technical', 'git', 'repo', 'systems'],
    toolHints: ['terminal', 'file', 'code', 'web'],
  },
  {
    pattern: /\b(invoice|receipt|tax|budget|expense|payment|stripe|bank|accounting|payroll|billing|forecast|pnl|p&l|revenue|cashflow|finance|financial|quote|contract)\b/i,
    keywords: ['finance', 'financial', 'accounting', 'bookkeeper', 'cfo', 'budget', 'ops', 'operations', 'business', 'legal'],
    toolHints: ['file', 'web'],
  },
  {
    pattern: /\b(research|paper|study|competitor|market|benchmark|report|analysis|literature|trend|deep dive|briefing|compare|sources)\b/i,
    keywords: ['research', 'researcher', 'analyst', 'analysis', 'strategy', 'strategist', 'intelligence', 'writer'],
    toolHints: ['web', 'browser', 'research'],
  },
  {
    pattern: /\b(email|mail|inbox|reply|draft|newsletter|blog|copy|announcement|press|post|social|campaign|outreach|pitch|deck|proposal)\b/i,
    keywords: ['comms', 'communications', 'writing', 'writer', 'editor', 'marketing', 'sales', 'executive', 'chief', 'outreach', 'mail'],
    toolHints: ['email', 'mail'],
  },
  {
    pattern: /\b(calendar|meeting|schedule|agenda|debrief|standup|1:1|sync|travel|flight|hotel|itinerary|reminder|appointment)\b/i,
    keywords: ['executive', 'chief', 'ops', 'operations', 'personal', 'coordinator', 'calendar', 'schedule', 'admin'],
    toolHints: ['calendar', 'reminders'],
  },
];

function tokenize(text: string): Set<string> {
  const words = text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !STOPWORDS.has(w));
  return new Set(words);
}

function agentToolsets(agentId: string): string[] {
  try {
    const row = db.prepare('SELECT toolsets FROM agents WHERE id=?').get(agentId) as { toolsets?: string } | undefined;
    const parsed = JSON.parse(row?.toolsets || '[]');
    return Array.isArray(parsed) ? parsed.map((t) => String(t).toLowerCase()) : [];
  } catch {
    return [];
  }
}

export interface SpecialistSelection {
  agent: Agent | null;
  reason: string;
  score: number;
  routedToSpecialist: boolean;
}

/**
 * Specialist Multi-Agent Routing:
 * Scores configured agents against a proactive signal (role, description, name, domain keywords, toolsets).
 * Falls back cleanly to Main Agent unless a specialist clears a meaningful confidence threshold,
 * preventing noisy misrouting while ensuring coding/finance/research/writing specialists claim their turf.
 */
export function selectSpecialistAgent(signal: {
  category: ProactiveCategory;
  text: string;
  preferredTools?: string[];
  fallbackAgentId?: string | null;
}): SpecialistSelection {
  const agents = listAgentsCore();
  const main = mainAgent() ?? agents[0] ?? null;
  if (!agents.length) return { agent: null, reason: 'no_agents', score: 0, routedToSpecialist: false };

  if (signal.fallbackAgentId) {
    const explicit = getAgentCore(signal.fallbackAgentId);
    if (explicit) {
      return {
        agent: explicit,
        reason: 'explicit_assignment',
        score: 10,
        routedToSpecialist: !explicit.isMain,
      };
    }
  }

  // Morning briefings always belong to Main Agent for one unified daily home.
  if (signal.category === 'morning_brief') {
    return { agent: main, reason: 'morning_brief_main', score: 0, routedToSpecialist: false };
  }

  const specialists = agents.filter((a) => !a.isMain && a.status !== 'error');
  if (!specialists.length) {
    return { agent: main, reason: 'only_main_agent', score: 0, routedToSpecialist: false };
  }

  const signalText = signal.text.trim();
  const signalTokens = tokenize(signalText);
  const matchedDomains = DOMAIN_HINTS.filter((h) => h.pattern.test(signalText));
  const preferredTools = (signal.preferredTools ?? []).map((t) => t.toLowerCase());

  let best: { agent: Agent; score: number; matched: string[] } | null = null;

  for (const agent of specialists) {
    const profileText = `${agent.name} ${agent.role} ${agent.description}`.toLowerCase();
    const profileTokens = tokenize(profileText);
    const tools = agentToolsets(agent.id);
    let score = 0;
    const matched: string[] = [];

    // 1. Direct lexical overlap with agent role & description
    for (const tok of signalTokens) {
      if (profileTokens.has(tok)) {
        score += 2.2;
        if (matched.length < 4) matched.push(tok);
      }
    }

    // 2. Domain-hint semantic alignment (whole-token match so 'dev' never matches 'devices' and 'ops' never matches 'laptops')
    for (const domain of matchedDomains) {
      let domainHits = 0;
      for (const kw of domain.keywords) {
        if (profileTokens.has(kw)) domainHits++;
      }
      if (domainHits > 0) {
        score += Math.min(5.0, 2.5 + domainHits * 1.1);
        matched.push(`domain:${domain.keywords[0]}`);
      }
      for (const th of domain.toolHints) {
        if (tools.some((t) => t.includes(th))) score += 0.6;
      }
    }

    // 3. Explicit tool affinity
    for (const tool of preferredTools) {
      if (tools.some((t) => t.includes(tool))) {
        score += 1.5;
        matched.push(`tool:${tool}`);
      }
    }

    // 4. Local git/repo watchers naturally favor coding/engineering specialists
    if (signal.category === 'local_watch' && /\b(git|repo|branch|commit)\b/i.test(signalText)) {
      if (/\b(code|coding|engineer|dev|software|ops)\b/i.test(profileText)) {
        score += 2.0;
      }
    }

    if (!best || score > best.score) {
      best = { agent, score, matched };
    }
  }

  // Require clear specialist confidence before routing away from Main Agent
  if (best && best.score >= 3.2) {
    return {
      agent: best.agent,
      reason: `matched(${best.matched.slice(0, 3).join(',')})`,
      score: Math.round(best.score * 100) / 100,
      routedToSpecialist: true,
    };
  }

  return {
    agent: main,
    reason: 'main_default',
    score: best ? Math.round(best.score * 100) / 100 : 0,
    routedToSpecialist: false,
  };
}
