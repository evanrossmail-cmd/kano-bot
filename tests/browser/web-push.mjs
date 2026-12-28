// Alerts while the web app is closed: real Chrome, its real push service, a throwaway Kanto Bot.
// Needs the internet and opens a window (Chrome has no push service when headless), so it is not part of run.mjs.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium, devices } from 'playwright';
import { Kanto, sleep } from '../integration/harness.mjs';

const PASS = 'correct horse battery staple';
const k = new Kanto({ port: 18837, hermesPort: 18838, modelPort: 18839 });
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'kano-chrome-'));
let ctx;
try {
  await k.start();
  await k.setup('Alex', PASS);
  await k.post('/onboarding/done', {});
  const launch = { channel: 'chrome', headless: false, ignoreDefaultArgs: ['--disable-background-networking', '--disable-component-update', '--disable-sync'] };
  ctx = await chromium.launchPersistentContext(profile, launch);
  await ctx.grantPermissions(['notifications'], { origin: k.base });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(k.base);
  await page.locator('input[type=password]').fill(PASS);
  await page.keyboard.press('Enter');
  await page.locator('.atile').first().waitFor();
  await page.goto(k.base + '/?settings=account');
  await page.getByRole('button', { name: 'Turn on alerts on this device' }).click();
  await page.getByText('Alerts are on for this device, even when Kanto is closed.').waitFor({ timeout: 30_000 });
  await page.getByText('This device: on, even when closed').waitFor();
  if (process.env.KANO_TEST_SHOT) await page.screenshot({ path: process.env.KANO_TEST_SHOT });

  const worker = ctx.serviceWorkers()[0] ?? await ctx.waitForEvent('serviceworker');
  await page.goto('about:blank');
  const space = await k.get('/bootstrap');
  const agent = space.agents[0];
  await k.post('/notifications/test', { title: 'Scout', text: 'Sent while the page was closed' });
  const shown = () => worker.evaluate(async () => (await self.registration.getNotifications()).map((n) => ({ title: n.title, body: n.body, data: n.data })));
  let got = [];
  for (let i = 0; i < 60 && !got.length; i++) { await sleep(500); got = await shown(); }
  assert.equal(got[0]?.title, 'Scout');
  assert.equal(got[0]?.body, 'Sent while the page was closed');
  console.log('An alert arrived through the browser’s push service with Kanto closed.');

  // Tapping an alert while Kanto is open goes to its chat; from closed, the address carries it.
  await page.goto(`${k.base}/?notice=${got[0].data.id}&agent=${agent.id}&chat=${space.chats[agent.id][0].id}`);
  await page.locator('.composer__cta').first().waitFor();
  await page.waitForFunction(() => location.search === '');
  for (let i = 0; i < 20 && !(await k.get('/notifications')).every((n) => n.read); i++) await sleep(100);
  assert((await k.get('/notifications')).every((n) => n.read), 'a tapped alert is read');

  await page.goto(k.base + '/?settings=account');
  await page.getByRole('button', { name: 'Turn off here' }).click();
  await page.getByRole('button', { name: 'Turn on alerts on this device' }).waitFor();
  assert.deepEqual(errors, []);
  console.log('Tapping, reading and turning off passed.');

  // An iPhone browser tab cannot offer alerts: it says how to get them.
  const phone = await chromium.launch({ channel: 'chrome' });
  try {
    const p = await (await phone.newContext({ ...devices['iPhone 13'] })).newPage();
    await p.goto(k.base);
    await p.locator('input[type=password]').fill(PASS);
    await p.keyboard.press('Enter');
    await p.locator('.atile').first().waitFor();
    await p.goto(k.base + '/?settings=account');
    await p.getByText('tap Share, then Add to Home Screen').waitFor();
    assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    if (process.env.KANO_TEST_SHOT) await p.screenshot({ path: process.env.KANO_TEST_SHOT.replace('.png', '-phone.png') });
  } finally { await phone.close(); }
  console.log('The Home Screen instructions show on an iPhone.');
} finally {
  await ctx?.close().catch(() => {});
  fs.rmSync(profile, { recursive: true, force: true });
  await k.destroy();
}
