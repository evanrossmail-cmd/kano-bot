import type { ComputerState } from '@shared/types';

const STATUS_TEXT: Record<ComputerState['status'], string> = {
  unconfigured: 'Not set up',
  absent: 'Not set up yet',
  creating: 'Being set up…',
  starting: 'Starting…',
  running: 'Running',
  suspending: 'Shutting down…',
  suspended: 'Asleep',
  resuming: 'Waking…',
  error: 'Problem',
  stopped: 'Shut down',
};

export const computerStatusText = (c: ComputerState | null) => (c ? STATUS_TEXT[c.status] : 'Checking…');
