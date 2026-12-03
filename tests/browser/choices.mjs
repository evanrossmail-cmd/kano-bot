// Every choice is on the page and nothing drops down.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { Kano } from '../integration/harness.mjs';

const k = new Kano({ port: 18551, hermesPort: 18552, modelPort: 18553 });
let browser;
try {
  await k.start();
  await k.setup();
  await k.post('/onboarding/done');
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
  await page.context().addCookies([{ name: 'kano_session', value: k.cookie.split('=')[1], url: k.base }]);
  await page.goto(k.base);
  await page.locator('.composer__input').waitFor();
  const none = async (where) => {
    assert.equal(await page.locator('select, datalist, input[list], [role="menu"], [role="listbox"], [role="combobox"]').count(), 0, `${where} has no dropdown`);
    const wide = await page.locator('.optionset').evaluateAll((els) => els.filter((el) => el.scrollWidth > el.clientWidth + 1 || el.getBoundingClientRect().right > innerWidth + 1).length);
    assert.equal(wide, 0, `${where}: every choice fits`);
    const many = await page.locator('[role="radiogroup"]').evaluateAll((els) => els.filter((el) => el.querySelectorAll('[role="radio"][aria-checked="true"]').length > 1).map((el) => el.getAttribute('aria-label')));
    assert.deepEqual(many, [], `${where}: only one option is ever selected`);
    const off = await page.locator('.optionset__option').evaluateAll((els) => els.filter((el) => getComputedStyle(el).alignItems !== 'center' || getComputedStyle(el).textAlign !== 'left' || getComputedStyle(el).flexDirection !== 'row').length);
    assert.equal(off, 0, `${where}: option text is aligned`);
  };
  await none('the conversation');

  await page.locator('.navlink', { hasText: 'Goals' }).click();
  await page.getByRole('button', { name: 'New goal' }).click();
  const kind = page.getByRole('radiogroup', { name: 'Kind', exact: true }).first();
  const radio = (name) => kind.getByRole('radio', { name, exact: true });
  await radio('Personal').waitFor();
  await radio('Work').click();
  assert.equal(await radio('Work').getAttribute('aria-checked'), 'true');
  // Clicking a field's name must not press its first choice.
  await page.locator('.field__label', { hasText: /^Kind$/ }).first().click();
  assert.equal(await radio('Work').getAttribute('aria-checked'), 'true', 'clicking the name changes nothing');
  // Arrow keys move; only Space or Enter chooses.
  await radio('Work').focus();
  await page.keyboard.press('ArrowLeft');
  assert.ok(await radio('Personal').evaluate((el) => el === document.activeElement));
  assert.equal(await radio('Work').getAttribute('aria-checked'), 'true', 'moving does not choose');
  await page.keyboard.press('Space');
  assert.equal(await radio('Personal').getAttribute('aria-checked'), 'true');
  await none('a new goal');
  for (const section of ['Feed', 'Routines', 'Experiments', 'Brain']) {
    await page.locator('.navlink', { hasText: section }).click();
    await page.getByRole('heading', { name: section, exact: true, level: 1 }).waitFor();
    await page.locator('.page__body .loading').waitFor({ state: 'detached', timeout: 20_000 }).catch(() => {});
    await none(section);
  }
  for (const tabName of ['Overview', 'Memories', 'Knowledge', 'Projects', 'Connections', 'Activity', 'Settings']) {
    await page.getByRole('tab', { name: tabName, exact: true }).click();
    await page.locator('.page__body .loading').waitFor({ state: 'detached', timeout: 20_000 }).catch(() => {});
    await none(`Brain → ${tabName}`);
  }

  await page.locator('.account').click();
  const tabs = await page.locator('.settings__tab').allTextContents();
  assert.ok(tabs.length >= 11, `every settings page is checked (${tabs})`);
  for (const name of tabs) {
    await page.locator('.settings__tab').filter({ hasText: new RegExp(`^${name}$`) }).click();
    await page.locator('.settings__body .loading').waitFor({ state: 'detached', timeout: 30_000 }).catch(() => {});
    await page.waitForTimeout(250);
    await none(`Settings → ${name}`);
  }
  // Every one of these lists is long enough to scroll and search in place.
  await page.locator('.settings__tab').filter({ hasText: /^Permissions$/ }).click();
  const known = page.getByRole('radiogroup', { name: 'Known actions', exact: true });
  await known.waitFor();
  const total = await known.getByRole('radio').count();
  const search = page.getByRole('searchbox', { name: 'Search Known actions' });
  await search.fill('save_doc');
  assert.ok(await known.getByRole('radio').count() < total && await known.getByRole('radio', { name: 'save_document', exact: true }).isVisible());
  await search.press('Enter');
  assert.equal(await page.getByLabel('Action', { exact: true }).inputValue(), 'save_document', 'a searched choice fills the field');
  await page.locator('.settings-sheet').getByRole('button', { name: 'Close', exact: true }).click();

  // The agent's actions, and then its own settings, which hold the longest lists.
  await page.locator('.atile').first().click({ button: 'right' });
  const panel = page.locator('.action-panel');
  await panel.waitFor();
  await none('the action panel');
  const box = await panel.boundingBox();
  assert.ok(Math.abs(box.x + box.width / 2 - 640) < 2 && Math.abs(box.y + box.height / 2 - 430) < 60, 'the panel is in the middle of the window');
  await panel.getByRole('button', { name: 'Settings', exact: true }).click();
  const dialog = page.getByRole('dialog');
  for (const name of ['Model', 'Tools', 'Voice']) {
    const t = dialog.getByRole('tab', { name, exact: true });
    if (!await t.count()) continue;
    await t.click();
    await page.waitForTimeout(700);
    await none(`agent settings → ${name}`);
  }
  console.log(`PASS no dropdowns in the conversation, four rooms, ${tabs.length} settings pages or agent settings; names, keyboard, search and the centred panel behave`);
} finally {
  await browser?.close();
  await k.destroy();
}
