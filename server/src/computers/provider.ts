import type { Agent } from '../types.js';

/**
 * A computer backend. Kanto Bot's screen leasing, input ownership, queueing,
 * take-over and the VNC relay (computer.ts, vnc.ts) are the same for every
 * backend; a provider only knows how to run one machine and act on one of its
 * desktops.
 *
 * Two exist: the local Linux VM on this Mac (local.ts) and Orgo's cloud
 * computer (orgo-provider.ts). Neither is ever created without the owner
 * asking for it.
 */
export type ProviderId = 'local' | 'orgo';
export type MachineStatus = 'running' | 'stopped' | 'suspended' | 'starting' | 'suspending' | 'resuming' | 'creating' | 'error' | 'missing';

export interface Readiness { ok: boolean; title?: string; detail?: string; command?: string }
export interface ShellResult { exit_code: number; output: string }
export interface Screenshot { base64: string; mime: string; width: number; height: number }

/** A raw byte stream to a desktop's VNC server, however the backend reaches it. */
export interface VncTransport {
  send(b: Buffer): void;
  onData(cb: (b: Buffer) => void): void;
  onClose(cb: (reason: string) => void): void;
  close(): void;
}

export interface ComputerProvider {
  readonly id: ProviderId;
  /** Shown to the owner, e.g. "Linux computer on this Mac". */
  readonly label: string;
  /** How agents should think of it in tool descriptions. */
  readonly noun: string;
  /** True when keeping it running costs money at a third party. */
  readonly billed: boolean;
  /** "Sleep" means different things: Orgo suspends, the local VM shuts down. */
  readonly sleepVerb: string;
  readonly sleepNote: string;

  maxScreens(): number;
  resources(): { cpus: number; memoryGb: number; diskGb: number | null; resolution: string };
  /** Whether a computer can be created or used right now, and if not, what is missing. Never creates anything. */
  readiness(): Promise<Readiness>;

  /** The owner's explicit action. Returns the machine id. */
  create(progress: (line: string) => void): Promise<string>;
  status(id: string): Promise<MachineStatus>;
  /** Bring a stopped or suspended machine to running. */
  wake(id: string, current: MachineStatus): Promise<void>;
  sleep(id: string): Promise<void>;
  /** Remove the machine. `deleted` is false when it could only be forgotten locally. */
  remove(id: string): Promise<{ deleted: boolean; note: string }>;

  /** Pick a desktop nobody has leased, creating one if the backend allows it. Null when all are taken. */
  allocateScreen(id: string, taken: Set<string>, agent: Agent, anyLeased: boolean): Promise<string | null>;
  /** Make this desktop usable by this agent (idempotent). False when the desktop no longer exists. */
  ensureScreen(id: string, screen: string, agent: Agent): Promise<boolean>;
  /** A desktop is being taken from an agent that is not using it. */
  releaseScreen(id: string, screen: string, previous: Agent | null): Promise<void>;

  screenshot(id: string, screen: string, agent: Agent): Promise<Screenshot>;
  click(id: string, screen: string, agent: Agent, a: { x: number; y: number; button?: string; double?: boolean }): Promise<void>;
  drag(id: string, screen: string, agent: Agent, a: { start_x: number; start_y: number; end_x: number; end_y: number }): Promise<void>;
  scroll(id: string, screen: string, agent: Agent, a: { x: number; y: number; direction: 'up' | 'down'; amount: number }): Promise<void>;
  type(id: string, screen: string, agent: Agent, text: string): Promise<void>;
  key(id: string, screen: string, agent: Agent, key: string): Promise<void>;
  /** Run a command in the agent's own working folder. */
  shell(id: string, screen: string, agent: Agent, command: string, timeoutSeconds: number): Promise<ShellResult>;
  /** Open an address in the agent's own browser profile on its desktop. */
  openUrl(id: string, screen: string, agent: Agent, url: string): Promise<ShellResult>;
  workDir(agent: Agent): string;

  /** Password and byte stream for the desktop's VNC server. The password stays on the server. */
  vnc(id: string, screen: string): Promise<{ password: string; connect(): Promise<VncTransport> }>;
}

/** The backend cannot be used until the owner does something. Surfaced as a setup card, not as an error. */
export class SetupRequired extends Error {
  constructor(public need: 'computer', public title: string, public detail: string) { super(`${title}. ${detail}`); }
}
