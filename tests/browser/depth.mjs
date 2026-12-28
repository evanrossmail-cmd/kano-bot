// Scratch: the same set of screens, at the same viewports, for before/after comparison of the depth refinement.
//   node depth-shots.mjs <out-dir>
import fs from 'node:fs';
import { chromium } from 'playwright';
import { Kanto } from '../integration/harness.mjs';

const OUT = process.argv[2];
fs.mkdirSync(OUT, { recursive: true });
const k = new Kanto({ port: 18837, hermesPort: 18682, modelPort: 18839 });
const PASS = 'correct horse battery staple';
let browser;
try {
  await k.start();
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, locale: 'en-GB', timezoneId: 'Europe/London' });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.log('PAGE ERROR', e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) console.log('CONSOLE', m.text().slice(0, 300)); });
  const api = async (method, p, data) => { const r = await ctx.request.fetch(`${k.base}/api${p}`, { method, data, headers: { origin: k.base } }); return r.json().catch(() => null); };
  const centre = page.locator('.convo-pane');
  const send = async (text, scope = centre) => { await scope.getByLabel(/^Message /).fill(text); await scope.locator('.composer__cta').click(); };
  const idle = () => page.waitForFunction(() => !document.querySelector('.bubble-now.is-working') && !document.querySelector('.bubble.is-streaming') && !document.querySelector('.tab .dot.is-working'), null, { timeout: 60_000 });
  const theme = (t) => page.evaluate((v) => { document.documentElement.dataset.theme = v; }, t);
  const both = async (name, p = page) => {
    for (const t of ['dark', 'light']) { await p.evaluate((v) => { document.documentElement.dataset.theme = v; }, t); await p.waitForTimeout(250); await p.screenshot({ path: `${OUT}/${name}-${t}.png`, animations: 'disabled' }); }
  };

  await page.goto(k.base);
  await page.getByLabel('Your name').fill('Alex');
  await page.getByLabel('Passphrase', { exact: true }).fill(PASS);
  await page.getByLabel('Passphrase again').fill(PASS);
  await page.getByRole('button', { name: 'Create and continue' }).click();
  await page.getByRole('button', { name: 'Skip the guide' }).click({ timeout: 60000 });
  await page.locator('.pill__name', { hasText: 'Kanto' }).waitFor({ timeout: 60_000 });
  const agents = await api('GET', '/agents');
  await api('PATCH', `/agents/${agents[0].id}`, { avatarColor: 'rose', avatarShape: 'orb' });
  const mk = (name, role, shape, color, pinned) => api('POST', '/agents', { name, role, avatarShape: shape, avatarColor: color, pinned });
  await mk('Scout', 'Researcher', 'tile', 'moss', true);
  await mk('Wallace', 'Planner', 'gem', 'slate', true);
  await mk('Robin', 'Inbox', 'pebble', 'coral', true);
  await mk('Michael', 'Finance', 'peak', 'amber', false);
  await mk('Arthur', 'Sales', 'moon', 'clay', false);
  await page.waitForTimeout(1500);
  await page.reload();
  await page.locator('.pill__name', { hasText: 'Kanto' }).waitFor({ timeout: 30_000 });

  await both('01-empty-chat');
  await send('What is the weather in London?');
  await page.locator('.weather').waitFor({ timeout: 60_000 });
  await idle();
  await send('Ask Scout what the capital of France is');
  await page.getByText('Answered').first().waitFor({ timeout: 90_000 });
  await idle();
  await send('Draft an email to sam@example.com about lunch on Friday');
  await page.locator('.card', { has: page.locator('.email') }).last().waitFor({ timeout: 60_000 });
  await idle();
  await send('Write a note called Shopping about the weekend');
  await page.locator('.card', { hasText: 'Shopping' }).last().waitFor({ timeout: 60_000 });
  await idle();
  await page.waitForTimeout(400);
  await both('02-chat-panel-closed');

  await page.locator('.pill').click();
  await page.locator('.wpanel').waitFor();
  await both('03-chat-panel-main');

  await page.locator('.tabstrip__add').click();
  await page.locator('.menu').waitFor();
  await both('04-plus-menu');
  await page.locator('.action-panel').getByRole('button', { name: /^New chat/ }).click();
  await page.getByLabel('Name this chat').fill('Trip planning');
  await page.keyboard.press('Enter');
  await page.locator('.wchat').waitFor({ timeout: 30_000 });
  await send('Add a task: book the train tickets', page.locator('.wpanel'));
  await page.locator('.wpanel .card').first().waitFor({ timeout: 60_000 });
  await idle();
  for (const t of ['Tasks', 'Documents', 'Terminal', 'Computer']) { await page.locator('.tabstrip__add').click(); await page.locator('.action-panel').getByRole('button', { name: new RegExp(`^${t}`) }).click(); await page.waitForTimeout(300); }
  await page.locator('.tab', { hasText: 'Trip planning' }).locator('.tab__main').click();
  await page.waitForTimeout(400);
  await both('05-tabs-specialist-chat');
  await page.locator('.tab', { hasText: 'Tasks' }).locator('.tab__main').click();
  await page.waitForTimeout(500);
  await both('06-tabs-tasks');
  await page.locator('.tab', { hasText: 'Computer' }).locator('.tab__main').click();
  await page.waitForTimeout(600);
  await both('07-tabs-computer');
  await page.locator('.tab', { hasText: /^Main$/ }).locator('.tab__main').click();

  await page.locator('.atile', { hasText: 'Arthur' }).click({ button: 'right' });
  await page.locator('.menu').waitFor();
  await both('08-agent-menu');
  await page.keyboard.press('Escape');

  await page.locator('.account').click();
  await page.locator('.settings').waitFor();
  await page.waitForTimeout(600);
  await both('09-settings-apps');
  for (const t of ['Computer', 'Permissions', 'Usage', 'History']) {
    await page.locator('.settings__tab', { hasText: new RegExp(`^${t}$`) }).click();
    await page.waitForTimeout(900);
    await both(`10-settings-${t.toLowerCase()}`);
  }
  await page.locator('.navlink', { hasText: 'Goals' }).click();
  await page.getByLabel('Goal', { exact: true }).fill('Plan the Lisbon weekend');
  await page.getByRole('button', { name: 'Add goal' }).click();
  await page.locator('.goal').waitFor();
  await both('11-goals');

  await page.getByRole('button', { name: 'New agent' }).first().click();
  await page.getByRole('dialog').waitFor();
  await both('12-new-agent-dialog');
  await page.keyboard.press('Escape');
  await page.locator('.atile', { hasText: 'Scout' }).click({ button: 'right' });
  await page.locator('.action-panel').getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('dialog').waitFor();
  await page.getByRole('dialog').getByRole('tab', { name: 'Model' }).click();
  await page.waitForTimeout(1200);
  await both('13-agent-settings-model');
  await page.keyboard.press('Escape');
  await page.keyboard.press('ControlOrMeta+k');
  await page.getByRole('textbox', { name: 'Search' }).fill('weather');
  await page.waitForTimeout(800);
  await both('14-search');
  await page.keyboard.press('Escape');

  await page.locator('.atile', { hasText: 'Kanto' }).locator('.atile__main').click();
  await page.setViewportSize({ width: 1040, height: 800 });
  await page.waitForTimeout(500);
  await both('15-medium-drawer');
  await page.setViewportSize({ width: 1440, height: 900 });
  await theme('light');
  await page.waitForTimeout(900);

  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, storageState: await ctx.storageState() });
  const pp = await phone.newPage();
  await pp.goto(k.base);
  await pp.locator('.sidebar').waitFor({ timeout: 30_000 });
  await both('20-phone-list', pp);
  await pp.locator('.atile', { hasText: 'Kanto' }).locator('.atile__main').tap();
  await pp.waitForTimeout(800);
  if (await pp.locator('.wpanel').count()) { await both('22-phone-workspace', pp); await pp.getByRole('button', { name: 'Close workspace' }).tap(); await pp.waitForTimeout(400); }
  await both('21-phone-chat', pp);
  console.log('done');
} catch (e) {
  console.log('FAILED', String(e?.message ?? e).split('\n').slice(0, 6).join('\n'));
} finally {
  await browser?.close();
  await k.destroy();
}
