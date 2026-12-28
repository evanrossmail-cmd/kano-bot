import { useState } from 'react';
import {
  ArrowUpLeft, BookOpen, Brain, CalendarDays, CalendarClock, CircleHelp, Code2, CornerDownRight, Cpu,
  Eye, File, FileArchive, FileAudio, FileCode2, FileImage, FileSpreadsheet, FileText, FileVideo,
  Flag, Folder, FolderOpen, Globe, KeyRound, Layers, LayoutGrid, Library, ListChecks, ListOrdered,
  Lock, Mail, Minus, Monitor, Newspaper, Pin, Plug, PlusCircle, Repeat, RotateCcw, Search, Server,
  ShieldAlert, ShieldCheck, Sparkles, SquareTerminal, Target, Trash2, UserCheck, Users, Webhook, Wrench, Zap,
  type LucideIcon,
} from 'lucide-react';
import {
  fileKind, serviceKey, serviceMark, toolMarkTarget, watcherSiteHost,
  type FileKind, type MarkKind, type ToolCategory,
} from '../lib/serviceMarks';

// Vite fingerprints the files, but only the images on screen need to be fetched.
const files = import.meta.glob<string>('../../../assets/Brands/*.png', { eager: true, import: 'default', query: '?url&no-inline' });

function fallback(id: string, kind: MarkKind) {
  switch (kind) {
    case 'provider': return id === 'custom' ? Server : id === 'auto' ? Sparkles : id === 'none' ? Minus : !id ? ArrowUpLeft : Cpu;
    case 'site': return Globe;
    case 'key': return KeyRound;
    case 'server': {
      const key = serviceKey(id);
      return key === 'filesystem' || key === 'localfilesystem' ? Folder : key === 'fetch' ? Globe : Server;
    }
    case 'webhook': return Webhook;
    case 'computer': return Monitor;
    case 'service': return LayoutGrid;
  }
}

interface Props { id: string; kind?: MarkKind; size?: number; logo?: string }

/** Decorative. The visible text beside the mark remains the control's accessible name. */
export function ServiceMark({ id, kind = 'service', size = 20, logo }: Props) {
  const [failed, setFailed] = useState<string>();
  const mark = serviceMark(id, kind);
  const local = mark && files[`../../../assets/Brands/${mark.name}.png`];
  const url = local || (kind === 'service' && logo && /^https:\/\//i.test(logo) ? logo : undefined);
  const style = { width: size, height: size };
  if (url && url !== failed) {
    if (local && mark?.template) {
      return <span aria-hidden className="service-mark service-mark--template" style={{ ...style, maskImage: `url("${local}")` }} />;
    }
    return <img aria-hidden className={local ? 'service-mark' : 'service-mark service-mark--remote'} src={url} alt="" style={style}
      referrerPolicy="no-referrer" onError={() => setFailed(url)} />;
  }
  const Icon = fallback(id, kind);
  return <Icon aria-hidden className="service-mark" size={size} />;
}

const TOOL_CATEGORY_ICON: Record<ToolCategory, LucideIcon> = {
  terminal: SquareTerminal,
  code: Code2,
  browser: Globe,
  search: Search,
  mail: Mail,
  calendar: CalendarDays,
  memory: Brain,
  mac: Monitor,
  file: FileText,
  task: ListChecks,
  schedule: CalendarClock,
  delegate: Users,
  mcp: Plug,
  approval: ShieldAlert,
  tool: Wrench,
};

/** Decorative icon for chat tool steps and approval cards: matches bundled service logos before falling back to a category icon. */
export function ToolMark({ name, payload, size = 14, fallback: fallbackCategory = 'tool' }: { name: string; payload?: unknown; size?: number; fallback?: ToolCategory }) {
  const target = toolMarkTarget(name, payload, fallbackCategory);
  if (target.kind === 'service') return <ServiceMark id={target.id} size={size} />;
  const Icon = TOOL_CATEGORY_ICON[target.category];
  return <Icon aria-hidden className="service-mark" size={size} />;
}

const FILE_KIND_ICON: Record<FileKind, LucideIcon> = {
  image: FileImage,
  audio: FileAudio,
  video: FileVideo,
  pdf: FileText,
  spreadsheet: FileSpreadsheet,
  code: FileCode2,
  markdown: FileText,
  archive: FileArchive,
  web: Globe,
  file: File,
};

/** Decorative file-type symbol for attachments, library documents and vault notes. */
export function FileMark({ name, mime, kind, size = 15, className }: { name: string; mime?: string | null; kind?: string | null; size?: number; className?: string }) {
  const Icon = FILE_KIND_ICON[fileKind(name, mime, kind)];
  return <Icon aria-hidden className={className ? `service-mark ${className}` : 'service-mark'} size={size} />;
}

const SLASH_ICON: Record<string, LucideIcon> = {
  goal: Target,
  research: Search,
  btw: CornerDownRight,
  auto: Sparkles,
  curator: Library,
  playbook: ListOrdered,
  'grill-me': CircleHelp,
  loop: Repeat,
  swarm: Layers,
  plan: ListChecks,
  remember: Brain,
  recall: Search,
  vault: BookOpen,
  private: Lock,
  model: Cpu,
  summarize: FileText,
  clear: RotateCcw,
};

export function SlashCommandIcon({ name, size = 14 }: { name: string; size?: number }) {
  const Icon = SLASH_ICON[name.toLowerCase()] ?? Zap;
  return <Icon aria-hidden className="service-mark" size={size} />;
}

export function WatcherMark({ kind, target, size = 15 }: { kind: string; target: string; size?: number }) {
  if (kind !== 'web') return <FolderOpen aria-hidden className="service-mark" size={size} />;
  const host = watcherSiteHost(kind, target);
  if (host) return <ServiceMark id={host} kind="site" size={size} />;
  return <Globe aria-hidden className="service-mark" size={size} />;
}

export function TriggerTypeIcon({ triggerType, size = 13 }: { triggerType: string; size?: number }) {
  const Icon = triggerType === 'vault_change' ? BookOpen
    : triggerType === 'feed_match' ? Newspaper
      : triggerType === 'goal_update' ? Target
        : triggerType === 'webhook' ? Webhook
          : Zap;
  return <Icon aria-hidden className="service-mark" size={size} />;
}

export function MemoryTypeIcon({ kind, size = 12 }: { kind: string; size?: number }) {
  const Icon = kind === 'core' ? Pin
    : kind === 'user_explicit' ? UserCheck
      : kind === 'verified_external' ? ShieldCheck
        : kind === 'agent_observed' ? Eye
          : kind === 'inferred' ? Sparkles
            : kind === 'unconfirmed' ? CircleHelp
              : kind === 'retain' ? PlusCircle
                : kind === 'delete' ? Trash2
                  : kind === 'flag' ? Flag
                    : kind === 'recall' ? Search
                      : kind === 'project' ? Folder
                      : Brain;
  return <Icon aria-hidden className="service-mark" size={size} />;
}

export const providerIcon = (id: string) => <ServiceMark id={id} kind="provider" size={16} />;
export const webhookIcon = (id: string) => <ServiceMark id={id} kind="webhook" size={16} />;
