// Export the avatar solids (web/src/avatar/solid.ts) as a JSON resource for the native macOS renderer.
import { mkdirSync, writeFileSync } from 'node:fs';
import { exportSolidsForNative } from '../../web/src/avatar/solid';

const dir = process.argv[2];
mkdirSync(dir, { recursive: true });
writeFileSync(`${dir}/models.json`, JSON.stringify(exportSolidsForNative()));
