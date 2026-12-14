import './recovery.mjs';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ownerUid } from '../../server/src/identity.ts';
import { enrollRecovery } from '../../server/src/recovery.ts';

await enrollRecovery(ownerUid(), 'fixture@example.invalid', 'abcd efgh ijkl mnop',
  async () => readFileSync(join(process.env.KANO_HOME, 'test-inbox'), 'utf8'));
