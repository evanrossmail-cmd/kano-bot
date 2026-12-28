// Run after npm run build. The server, Chrome profile and captured mail are all disposable.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { Kanto } from '../integration/harness.mjs';

const kano = new Kanto({ port: 19217, hermesPort: 19218, modelPort: 19219,
  env: { NODE_OPTIONS: '--import=' + new URL('../standins/recovery.mjs', import.meta.url).href } });
let browser;
try {
  await kano.start();
  const original = await kano.setup();
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage({ viewport: { width: 375, height: 590 } });
  page.setDefaultTimeout(15000);
  const click = name => page.getByRole('button', { name, exact: true }).click();
  const fill = (name, value) => page.getByLabel(name, { exact: true }).fill(value);
  const phrase = 'test recovery with a new passphrase';
  await page.goto(kano.base);
  await click('Forgot passphrase?');
  await click('Email me a code');
  await page.getByText(/Email recovery is not set up/).waitFor();
  execFileSync(process.execPath, ['--import', 'tsx', 'tests/standins/enroll.mjs'], { env: kano.env() });
  await click('Email me a code');
  await page.getByText(/Check your recovery inbox/).waitFor();
  const code = readFileSync(join(kano.home, 'test-inbox'), 'utf8');
  assert.equal(await page.locator('.auth').evaluate(e => e.scrollWidth <= e.clientWidth), true);
  await fill('8-digit code', code);
  await fill('New passphrase', phrase);
  await fill('Confirm new passphrase', phrase + ' mistake');
  await click('Reset passphrase');
  await page.getByText(/passphrases don’t match/).waitFor();
  await fill('Confirm new passphrase', phrase);
  await click('Reset passphrase');
  await page.getByRole('heading', { name: 'Passphrase changed' }).waitFor();
  assert.equal((await kano.api('GET', '/bootstrap')).status, 401);
  await click('Back to sign in');
  await fill('Passphrase', phrase);
  const response = page.waitForResponse(r => r.url() === kano.base + '/api/bootstrap' && r.ok());
  await click('Sign in');
  const restored = await (await response).json();
  assert.equal(restored.agents[0].id, original.agents[0].id);
  console.log('Verified setup guidance, email request, validation, reset, session revocation and sign-in to the same workspace.');
} finally {
  await browser?.close();
  await kano.destroy();
}
