import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { Kanto } from '../integration/harness.mjs';

const k = new Kanto({ port: 18451, hermesPort: 18452, modelPort: 18453 });
let browser;
try {
  await k.start();
  await k.setup();
  await k.post('/onboarding/done');
  browser = await chromium.launch({ channel: 'chrome' });
  const page = await browser.newPage({ viewport: { width: 1100, height: 720 } });
  await page.context().addCookies([{ name: 'kano_session', value: k.cookie.split('=')[1], url: k.base }]);
  await page.goto(k.base);
  const header = page.locator('.chat-topbar__id .avatar');
  const sidebar = page.locator('.sidebar .atile .avatar').first();
  const animations = el => el.getAnimations({ subtree: true }).map(a => a.animationName).filter(Boolean).sort();
  assert.equal(await header.getAttribute('data-motion'), 'none', 'header avatar stays still');
  assert.equal(await sidebar.getAttribute('data-motion'), 'full', 'left-sidebar avatar can animate');
  await header.hover();
  await page.waitForTimeout(250);
  assert.deepEqual(await header.evaluate(animations), [], 'hovering header avatar does not animate it');
  await sidebar.hover();
  await page.waitForFunction(() => document.querySelector('.sidebar .atile .avatar')?.dataset.attention === 'pointer');
  assert.deepEqual(await sidebar.evaluate(animations), ['avatar-bob'], 'hovering left-sidebar avatar animates it');
  await page.mouse.move(0, 0);
  const input = page.locator('.composer__input').first();
  await input.fill('How does a long reply fit in this conversation?');
  await input.press('Enter');
  await page.waitForFunction(() => document.querySelector('.sidebar .atile .avatar')?.classList.contains('can-animate'));
  assert.deepEqual(await header.evaluate(animations), [], 'header avatar stays still while replying');
  await page.getByText(/This passage was sent.*Finished\./).last().waitFor();
  await page.waitForFunction(() => !document.querySelector('.sidebar .atile .avatar')?.classList.contains('can-animate'));
  console.log('PASS only left-sidebar avatars animate (hover and working); header avatar stays still');
} finally {
  await browser?.close();
  await k.destroy();
}
