// Run as the Kanto service owner on the host Mac. No credential arguments,
// shell history, remote enrollment endpoint or requirement to know the old passphrase.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';

async function main() {
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('Run this command in an interactive terminal on the host Mac.');
  const home = process.env.KANO_HOME || path.join(os.homedir(), '.kanobot');
  const env = path.join(home, 'kano.env');
  if (fs.existsSync(env) && !process.env.KANO_DB_PATH) {
    const dbPath = fs.readFileSync(env, 'utf8').match(/^KANO_DB_PATH=(.+)$/m)?.[1];
    if (dbPath) process.env.KANO_DB_PATH = dbPath;
  }
  const { paths } = await import('../server/src/config.ts');
  if (!fs.existsSync(paths.db)) throw new Error('No workspace here. Run setup on the Mac that hosts Kanto.');
  const { ownerUid } = await import('../server/src/identity.ts');
  const { disableRecovery, enrollRecovery } = await import('../server/src/recovery.ts');
  const uid = ownerUid();
  let hidden = false;
  const output = new Writable({
    write(chunk, _, done) { if (!hidden) process.stdout.write(chunk); done(); },
  });
  const rl = createInterface({ input: process.stdin, output, terminal: true, historySize: 0 });
  rl.on('SIGINT', () => { rl.close(); process.exitCode = 130; });
  async function secret(prompt) {
    process.stdout.write(prompt);
    hidden = true;
    try { return await rl.question(''); }
    finally { process.stdout.write('\n'); }
  }
  try {
    console.log('Kanto recovery for ' + paths.db);
    if (process.argv[2] === '--disable') {
      if ((await rl.question('Disable email recovery? Enter DISABLE to confirm: ')) === 'DISABLE') {
        disableRecovery();
        console.log('Recovery disabled. You can revoke the Kanto app password in your Google Account.');
      }
      return;
    }
    console.log('Use a Gmail inbox you control. Anyone with access to this inbox can reset Kanto.');
    console.log('Create a dedicated app password for Kanto at https://myaccount.google.com/apppasswords');
    const address = (await rl.question('Gmail address: ')).trim();
    const appPassword = await secret('Google app password (16 characters, hidden): ');
    await enrollRecovery(uid, address, appPassword, () => secret('Verification code sent to Gmail (hidden): '));
    console.log('Email verified. In Kanto, choose Forgot passphrase? and request a new code to reset your passphrase.');
  } finally { rl.close(); }
}

main().catch(error => {
  console.error('Setup failed. ' + error.message);
  process.exitCode = 1;
});
