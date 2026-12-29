#!/usr/bin/env node
// Browser tests: drive the real web app in Chrome (through Playwright) against a
// throwaway Kanto Bot with the real pinned Hermes and the scripted test model.
// They check the main flows on a desktop-sized window and an iPhone-sized one,
// and save the screenshots used in the docs.
//
//   node tests/browser/run.mjs            run everything (needs `npm run build` first)
//   KANO_TEST_KEEP=1 ...                   keep the temp KANO_HOME
//   KANO_TEST_HEADED=1 ...                 watch it run
//
// Nothing here touches the real ~/.kanobot data, the Keychain or any outside account.
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { Kanto, REPO, hermesAvailable, sleep } from '../integration/harness.mjs';

const SHOTS = path.join(REPO, 'docs', 'screenshots');
const results = [];
const PASS = 'correct horse battery staple';

if (!hermesAvailable()) { console.error('Hermes is not installed (run scripts/install-hermes.sh). Browser tests need the real runtime.'); process.exit(2); }
if (!fs.existsSync(path.join(REPO, 'web', 'dist', 'index.html'))) { console.error('The web app is not built. Run: npm run build'); process.exit(2); }
fs.mkdirSync(SHOTS, { recursive: true });
// The screenshots are this suite's own output: start from an empty folder so none from an older layout are left behind.
// (Numbers from 50 up are the live-computer pictures written by tests/vm, which this suite cannot make.)
for (const f of fs.readdirSync(SHOTS)) if (/^[0-4]\d-.*\.png$/.test(f)) fs.unlinkSync(path.join(SHOTS, f));

const k = new Kanto({ port: 18797, hermesPort: 18652, modelPort: 18809 });
let browser;
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => { void Promise.allSettled([browser?.close(), k.destroy()]).finally(() => process.exit(130)); });

async function check(name, fn) {
  const t0 = Date.now();
  try {
    const detail = await fn();
    results.push({ name, ok: true, detail: detail ?? '', ms: Date.now() - t0 });
    console.log(`  ok    ${name}${detail ? `\n          ${detail}` : ''}`);
  } catch (e) {
    results.push({ name, ok: false, detail: String(e?.message ?? e).split('\n')[0], ms: Date.now() - t0 });
    console.log(`  FAIL  ${name}\n          ${String(e?.message ?? e).split('\n').slice(0, 4).join('\n          ')}`);
  }
}
const assert = (cond, msg) => { if (!cond) throw new Error(msg); };

console.log('Kanto Bot browser tests');
console.log(`  temp home: ${k.home}`);
console.log('  starting server and Hermes gateway...');
await k.start();

try {
  browser = await chromium.launch({ channel: 'chrome', headless: process.env.KANO_TEST_HEADED !== '1', args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
  const errors = [];
  const watch = (page, label) => {
    page.on('pageerror', (e) => errors.push(`${label}: ${e.message}`));
    page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|favicon|apple-touch/.test(m.text())) errors.push(`${label} console: ${m.text().slice(0, 200)}`); });
  };
  // animations: 'disabled' finishes entrance animations first, so a dialog is never caught half faded in.
  const shot = (page, name) => page.screenshot({ path: path.join(SHOTS, `${name}.png`), animations: 'disabled' });
  const centre = (page) => page.locator('.convo-pane');
  const panel = (page) => page.locator('.wpanel');
  /** Send a message in the centre conversation, or in the chat open in the workspace panel. */
  const send = async (page, text, scope = centre(page)) => { await scope.getByLabel(/^Message /).fill(text); await scope.locator('.composer__cta').click(); };
  const idle = (page, timeout = 60_000) => page.waitForFunction(() => !document.querySelector('.bubble-now.is-working') && !document.querySelector('.bubble.is-streaming') && !document.querySelector('.tab .dot.is-working'), null, { timeout });
  const tile = (page, name) => page.locator('.atile', { has: page.locator('.atile__name', { hasText: new RegExp(`^${name}$`) }) });
  const pick = async (page, name) => { await closeSettings(page); await tile(page, name).locator('.atile__main').click(); await page.locator('.pill__name', { hasText: new RegExp(`^${name}$`) }).waitFor(); };
  const names = (page, list) => page.locator(`[aria-label="${list}"] .atile:not(.atile--chat) .atile__name`).allTextContents();
  const tabs = (page) => page.locator('.tabstrip .tab:not(.is-new) .tab__label').allTextContents();
  const tab = (page, label) => page.locator('.tabstrip .tab', { has: page.locator('.tab__label', { hasText: new RegExp(`^${label}$`) }) });
  const plus = async (page, item) => { await page.locator('.tabstrip__add').click(); await page.getByRole('dialog').getByRole('button', { name: item }).click(); };
  const openPanel = async (page) => { if (!(await panel(page).count())) await page.locator('.chat-topbar__id').click(); await panel(page).waitFor(); };
  const closePanel = async (page) => { if (await panel(page).count()) { await panel(page).getByRole('button', { name: /^Close (workspace|details)$/ }).click(); await panel(page).waitFor({ state: 'detached' }); } };
  const agentMenu = async (page, name, item) => { await closeSettings(page); await tile(page, name).click({ button: 'right' }); await page.getByRole('dialog').getByRole('button', { name: item }).click(); };
  // On wide screens Settings is a sheet over the app, and everything behind it is inert until it closes.
  const closeSettings = async (page) => { const sheet = page.locator('.settings-sheet'); if (await sheet.count()) { await sheet.getByRole('button', { name: 'Close', exact: true }).click(); await sheet.waitFor({ state: 'detached' }); } };
  // Settings has groups in the left column and, inside a group with several parts, a sub-tab bar.
  const SETTINGS = {
    'Account': ['Account & Alerts'],
    'Permissions & Autonomy': ['Autonomy & Usage', 'Permissions & Autonomy'],
    'Connected apps': ['Connections & Browser', 'Connected apps'],
    'Model providers': ['Models & AI', 'Model Providers & Auto'],
    'Computer': ['Advanced', 'Computer & macOS'],
    'Runtime': ['Advanced', 'Runtime'],
    'Usage': ['Autonomy & Usage', 'Usage & Spend'],
    'History': ['Autonomy & Usage', 'History & Undo'],
  };
  const settings = async (page, name) => {
    if (!SETTINGS[name]) throw new Error(`the tests do not know where "${name}" lives in Settings`);
    const [group, sub] = SETTINGS[name];
    // On a phone, Settings replaces the agent list and loads a moment later, so wait for it.
    if (!(await page.locator('.settings__body').count())) { await page.locator('.account').click(); await page.locator('.settings__body').waitFor(); }
    await page.locator('.settings__nav').getByRole('button', { name: group, exact: true }).click();
    if (sub) await page.locator('.settings__subbar').getByRole('tab', { name: sub, exact: true }).click();
  };
  const brainMemories = async (page) => { await closeSettings(page); await page.locator('.navlink', { hasText: 'Brain' }).click(); await page.getByRole('tab', { name: 'Memories' }).click(); await page.locator('.brain-mem-list, .brain-card').first().waitFor({ timeout: 20_000 }); };
  const saved = (page) => page.waitForTimeout(900); // the remembered layout is written after a short pause
  const noSideScroll = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);

  // ------------------------------------------------------------------ desktop
  const desk = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, locale: 'en-GB', timezoneId: 'Europe/London', permissions: ['microphone'] });
  const page = await desk.newPage();
  watch(page, 'desktop');

  await check('setup: first run asks for an owner and a passphrase, then opens the main agent', async () => {
    await page.goto(k.base);
    await page.getByRole('heading', { name: 'Set up Kanto Bot' }).waitFor();
    await shot(page, '01-setup');
    await page.getByLabel('Your name').fill('Alex');
    await page.getByLabel('Passphrase', { exact: true }).fill(PASS);
    await page.getByLabel('Passphrase again').fill(PASS);
    await page.getByRole('button', { name: 'Create and continue' }).click();
    await page.getByRole('dialog', { name: 'Welcome guide' }).waitFor({ timeout: 60_000 });
    await page.getByRole('button', { name: 'Skip the guide' }).click();
    await page.locator('.pill__name', { hasText: 'Kanto' }).waitFor({ timeout: 60_000 });
    await page.getByText('This is your Main chat with Kanto').waitFor();
    assert(await page.locator('.banner.is-test').isVisible(), 'test mode is labelled on screen');
    assert((await names(page, 'Pinned agents and conversations')).join() === 'Kanto', 'one main agent, shown as a pinned tile');
    assert(await tile(page, 'Kanto').locator('.avatar__star').count() === 1, 'the main agent carries its star');
    return 'owner created; main agent "Kanto" with its permanent Main chat; test mode banner shown';
  });

  await check('chat: a message runs through Hermes; live activity shows under the pill; a weather card arrives', async () => {
    await send(page, 'What is the weather in London?');
    const bubble = page.locator('.bubble-now');
    await bubble.first().waitFor({ timeout: 30_000 });
    const seen = await bubble.first().innerText();
    const box = await bubble.first().boundingBox().catch(() => null);
    await page.locator('.weather').waitFor({ timeout: 60_000 });
    await idle(page);
    const temp = await page.locator('.weather__temp').innerText();
    assert(/^-?\d+°$/.test(temp.trim()), `temperature shown (${temp})`);
    assert(await page.locator('.steps__toggle').count() >= 1, 'tool steps are collapsed under the reply');
    assert(!box || box.y < 150, 'the activity bubble sits at the top, with the avatar');
    await page.locator('.steps__toggle').first().click();
    await page.locator('.step__tool', { hasText: 'show_weather' }).waitFor();
    await shot(page, '02-chat-weather');
    return `activity bubble said "${seen.replace(/\s+/g, ' ').trim()}"; card shows ${temp.trim()} for London; steps expand to the real tool call`;
  });

  await check('email card: edit, save, review, send once; the outbox holds exactly the reviewed text', async () => {
    await send(page, 'Draft an email to sam@example.com about lunch on Friday');
    const card = page.locator('.card', { has: page.locator('.email') }).last();
    await card.waitFor({ timeout: 60_000 });
    await idle(page);
    await card.locator('.email__row', { hasText: 'Subject' }).locator('input').fill('Lunch on Friday at 1pm?');
    assert(await card.getByRole('button', { name: 'Review and send' }).count() === 0, 'cannot send while there are unsaved edits');
    await card.getByRole('button', { name: 'Save changes' }).click();
    await card.getByText('Draft · v2').waitFor();
    await card.getByRole('button', { name: 'Review and send' }).click();
    await card.getByText(/Send this exact email to sam@example.com/).waitFor();
    await shot(page, '03-email-review');
    await card.getByRole('button', { name: 'Send now' }).click();
    await card.locator('.badge', { hasText: /^Sent/ }).waitFor({ timeout: 30_000 });
    const outbox = await (await desk.request.get(`${k.base}/api/apps/test-outbox`)).json();
    assert(outbox.length === 1 && outbox[0].subject === 'Lunch on Friday at 1pm?', `outbox has the edited email once (${JSON.stringify(outbox).slice(0, 200)})`);
    return 'edited subject saved as v2; send needed a second confirmation; test outbox holds one email with the edited subject (no real mailbox involved)';
  });

  await check('agents: add a second agent with its own look; it answers straight away', async () => {
    await page.getByRole('button', { name: 'New agent' }).first().click();
    const dlg = page.getByRole('dialog');
    await dlg.getByLabel('Name', { exact: true }).fill('Scout');
    await dlg.getByLabel('Role', { exact: true }).fill('Researcher');
    await dlg.getByRole('radio', { name: 'Tile', exact: true }).click();
    await dlg.getByRole('radio', { name: 'Sage', exact: true }).click();
    await shot(page, '04-new-agent');
    await dlg.getByRole('button', { name: 'Create agent' }).click();
    await page.locator('.pill__name', { hasText: 'Scout' }).waitFor({ timeout: 60_000 });
    if (await page.getByRole('dialog').count()) await page.keyboard.press('Escape');
    await send(page, 'Remember that I prefer window seats on trains');
    await page.locator('.bubble.is-agent', { hasText: 'I will remember that' }).waitFor({ timeout: 60_000 });
    await idle(page);
    assert((await names(page, 'Other agents and conversations')).includes('Scout'), 'a new agent that was not pinned is listed under Other agents and conversations');
    return 'Scout created from the sidebar and replied on its first message';
  });

  await check('specialists: a new agent takes the specialist\'s name, character, tools and first questions; an existing one can hold several, be changed and be cleared', async () => {
    const agentNamed = async (name) => (await (await desk.request.get(`${k.base}/api/agents`)).json()).find((a) => a.name === name);
    const starters = () => page.locator('.starter').allTextContents();
    await page.getByRole('button', { name: 'New agent' }).first().click();
    let dlg = page.getByRole('dialog');
    const toggle = (name) => dlg.getByRole('checkbox', { name }).click();
    const role = () => dlg.getByLabel('Role', { exact: true }).inputValue();
    await toggle(/^Teacher/);
    assert(await role() === 'Teacher', 'the role follows the specialist');
    const drawn = (l) => l.locator('.avatar__base').getAttribute('d');
    const orb = await drawn(dlg.locator('.avatar-picker__preview'));
    await toggle(/^3D printing/);
    assert(await role() === 'Teacher, 3D printing expert', 'a second specialist joins the first');
    assert(await dlg.locator('.avatar-picker__preview .avatar').getAttribute('data-shape') === 'orb', 'the first one chosen keeps the look');
    await dlg.getByText('Its look and suggested name come from Teacher').waitFor();
    await shot(page, '04b-new-specialist');
    await toggle(/^Teacher/);
    await page.waitForTimeout(200);
    assert(await dlg.locator('.avatar-picker__preview .avatar').getAttribute('data-shape') === 'gem' && await drawn(dlg.locator('.avatar-picker__preview')) !== orb, 'the large preview is redrawn in the new shape');
    await dlg.getByText('3D printing agents run commands on the Mac running Kanto').waitFor();
    await toggle(/^3D printing/);
    assert(await role() === '', 'nothing chosen leaves nothing of theirs behind');
    await toggle(/^Teacher/);
    await dlg.getByRole('button', { name: 'Create agent' }).click();
    await page.locator('.pill__name', { hasText: 'Teacher' }).waitFor({ timeout: 60_000 });
    if (await page.getByRole('dialog').count()) await page.keyboard.press('Escape');
    const made = await agentNamed('Teacher');
    assert(made.specialists.join() === 'teacher' && made.avatarShape === 'orb' && made.avatarColor === 'amber' && made.execTarget === 'remote', `made as a teacher (${made.specialists} ${made.avatarShape} ${made.avatarColor} ${made.execTarget})`);
    assert((await starters()).join() === made.starters.join() && made.starters.length === 4, `its own first questions are offered (${(await starters()).join(' / ')})`);

    await tile(page, 'Teacher').click({ button: 'right' });
    await page.locator('.action-panel').getByRole('button', { name: 'Settings' }).click();
    dlg = page.getByRole('dialog');
    await dlg.getByRole('button', { name: 'Change', exact: true }).click();
    await toggle(/^Video editor/);
    await shot(page, '04c-specialist-settings');
    await dlg.getByRole('button', { name: 'Set up without' }).click();
    await dlg.getByText('Teacher is set up.').waitFor();
    assert(await role() === 'Teacher, Video editor', 'the form shows the new role, so saving it cannot put the old one back');
    const changed = await agentNamed('Teacher');
    assert(changed.specialists.join() === 'teacher,video-editor' && changed.execTarget === 'remote' && changed.avatarShape === 'orb', 'both at once, without commands on this Mac, and it keeps its look');
    assert(changed.starters.length === 4 && changed.starters[0] === made.starters[0] && !made.starters.includes(changed.starters[1]), 'first questions from both');
    await shot(page, '04d-several-specialists');
    await dlg.getByRole('button', { name: 'Change', exact: true }).click();
    await dlg.getByRole('button', { name: 'Set up and allow Mac commands' }).click();
    await dlg.getByText('Teacher is set up.').waitFor();
    assert((await agentNamed('Teacher')).execTarget === 'local', 'commands on this Mac come only with the button that says so');
    await dlg.getByRole('button', { name: 'Change', exact: true }).click();
    await toggle(/^Teacher/);
    await toggle(/^Video editor/);
    await dlg.getByRole('button', { name: 'Remove Teacher and Video editor' }).click();
    await dlg.getByText('Teacher no longer has a specialist setup.').waitFor();
    assert((await agentNamed('Teacher')).specialists.length === 0, 'cleared, even though its role still names them');
    await page.keyboard.press('Escape');
    await desk.request.delete(`${k.base}/api/agents/${made.id}`, { headers: { origin: k.base } });
    await tile(page, 'Teacher').waitFor({ state: 'detached' });
    await pick(page, 'Scout');
    return 'Teacher made from the gallery without typing a name; given Video editor as well, with and without commands on this Mac; cleared';
  });

  await check('layout: the agent button and the Workspace button each open and close the workspace; the name stays at the top left', async () => {
    const id = page.locator('.chat-topbar__id');
    const atLeft = async () => { const p = await id.boundingBox(); const c = await centre(page).boundingBox(); return p.x - c.x; };
    const widthBefore = (await centre(page).boundingBox()).width;
    assert(await panel(page).count() === 0, 'the workspace starts closed');
    assert(await atLeft() < 80, 'the agent button sits at the top left of the conversation');
    assert(await id.locator('.avatar').count() === 1 && (await page.locator('.chat-topbar__name').textContent()) === 'Scout', 'the top bar shows the selected agent\'s avatar and name');
    await id.click();
    await panel(page).waitFor();
    assert(await id.getAttribute('aria-expanded') === 'true', 'the agent button reports that the workspace is open');
    assert((await centre(page).boundingBox()).width < widthBefore - 300, 'the conversation made room for the workspace');
    assert(await atLeft() < 80, 'the agent button stays at the top left with the workspace open');
    const big = await panel(page).locator('.wpanel__identity .avatar').boundingBox();
    assert(big.width > (await id.locator('.avatar').boundingBox()).width && (await panel(page).locator('.wpanel__name').textContent()) === 'Scout', 'the workspace shows the larger avatar and the name at the top');
    assert(await panel(page).getByRole('tablist').count() === 1 && await tab(page, 'Activity').isVisible(), 'workspace shows the Activity tab');
    await shot(page, '05-workspace-open');
    await panel(page).getByRole('button', { name: 'Close workspace' }).click();
    await panel(page).waitFor({ state: 'detached' });
    await id.click();
    await panel(page).waitFor();
    await id.click();
    await panel(page).waitFor({ state: 'detached' });
    const ws = page.locator('.chat-topbar__ws');
    await ws.click();
    await panel(page).waitFor();
    assert(await ws.getAttribute('aria-expanded') === 'true', 'the Workspace button reports that the workspace is open');
    await ws.click();
    await panel(page).waitFor({ state: 'detached' });
    return 'the agent button opened the workspace; the close button, a second click on the agent button, and the Workspace button each closed it; the name stayed at the top left throughout';
  });

  await check('workspace tabs: a specialist chat opens beside Main as its own session; tabs open once, reorder and close', async () => {
    const agentsBefore = await page.locator('.atile:not(.atile--chat)').count();
    await openPanel(page);
    await page.locator('.tabstrip__add').click();
    const offered = await page.locator('.action-panel .menu__item').allInnerTexts();
    for (const want of ['New chat', 'Computer', 'Terminal', 'Documents', 'Tasks']) assert(offered.some((t) => t.startsWith(want)), `the + menu offers ${want}`);
    await shot(page, '06-new-tab-menu');
    await page.locator('.action-panel').getByRole('button', { name: /^New chat/ }).click();
    await page.getByLabel('Name this chat').fill('Trip planning');
    await page.keyboard.press('Enter');
    await tab(page, 'Trip planning').waitFor();
    await panel(page).locator('.wchat').waitFor();
    assert(await page.locator('.atile:not(.atile--chat)').count() === agentsBefore, 'a new chat is not a new agent');

    // Two conversations side by side: Main in the centre, the specialist chat in the workspace.
    await send(page, 'Write a note called Packing list about a weekend in Lisbon', panel(page));
    const card = panel(page).locator('.card', { hasText: 'Packing list' });
    await card.waitFor({ timeout: 60_000 });
    await idle(page);
    const mainSession = await centre(page).locator('.chat').getAttribute('data-session');
    const tabSession = await panel(page).locator('.chat').getAttribute('data-session');
    assert(mainSession && tabSession && mainSession !== tabSession, `the two views are different Hermes sessions (${mainSession} / ${tabSession})`);
    assert(await centre(page).locator('.bubble', { hasText: 'Packing list' }).count() === 0, 'what was said in the specialist chat does not appear in Main');
    assert(await panel(page).locator('.bubble', { hasText: 'window seats' }).count() === 0, 'what was said in Main does not appear in the specialist chat');
    assert(await centre(page).locator('.bubble', { hasText: 'window seats' }).count() >= 1, 'Main still shows its own conversation');
    await shot(page, '07-specialist-chat-beside-main');

    // A document opens as a tab of its own; the conversation stays visible beside it.
    await card.getByRole('button', { name: 'Open' }).click();
    await tab(page, 'Packing list').waitFor();
    await panel(page).locator('.doc-read', { hasText: 'First point' }).waitFor();
    assert(await centre(page).locator('.transcript').isVisible(), 'the conversation is still on screen beside the document');
    await shot(page, '08-document-tab');

    // Tasks opened twice is still one tab.
    await plus(page, /^Tasks/);
    await plus(page, /^Tasks/);
    assert((await tabs(page)).filter((t) => t === 'Tasks').length === 1, 'a second Tasks tab is not opened');
    assert((await tabs(page)).join(' | ') === 'Activity | Trip planning | Packing list | Tasks', `tabs are in the order they were opened (${(await tabs(page)).join(' | ')})`);

    // Reorder: from the tab's menu, then by dragging.
    await tab(page, 'Tasks').click({ button: 'right' });
    await page.locator('.action-panel').getByRole('button', { name: 'Move left' }).click();
    assert((await tabs(page)).join(' | ') === 'Activity | Trip planning | Tasks | Packing list', `Move left moved the tab (${(await tabs(page)).join(' | ')})`);
    await tab(page, 'Packing list').dragTo(tab(page, 'Trip planning'));
    assert((await tabs(page)).join(' | ') === 'Activity | Packing list | Trip planning | Tasks', `dragging moved the tab (${(await tabs(page)).join(' | ')})`);

    // Main cannot be closed. Closing a chat's tab keeps the chat.
    assert(await tab(page, 'Activity').locator('.tab__close').count() === 0, 'Main has no close button');
    await tab(page, 'Trip planning').locator('.tab__close').click();
    assert(!(await tabs(page)).includes('Trip planning'), 'the chat tab closed');
    await tab(page, 'Activity').locator('.tab__main').click();
    const listed = panel(page).locator('.ov-row', { hasText: 'Trip planning' });
    await listed.waitFor();
    await shot(page, '09-main-tab-overview');
    await listed.click();
    await panel(page).locator('.card', { hasText: 'Packing list' }).waitFor({ timeout: 30_000 });
    return `"Trip planning" is session ${tabSession}, Main is ${mainSession}; messages stayed in their own conversation; Tasks opened once; tabs reordered by menu and by dragging; the closed chat was still there to reopen`;
  });

  await check('state: each agent keeps its own tabs and selected tab, across agents and across a reload', async () => {
    const scoutTabs = (await tabs(page)).join(' | ');
    await pick(page, 'Kanto');
    await panel(page).waitFor({ state: 'detached' });
    assert(await panel(page).count() === 0, 'Kanto\'s workspace is closed, as it was left');
    assert(await centre(page).locator('.email').count() >= 1, 'Kanto\'s conversation is still there');
    await openPanel(page);
    assert((await tabs(page)).join() === 'Activity', 'Kanto has only its own tabs, not Scout\'s');
    await plus(page, /^Terminal/);
    await pick(page, 'Scout');
    await panel(page).waitFor();
    assert((await tabs(page)).join(' | ') === scoutTabs, `Scout's tabs came back (${(await tabs(page)).join(' | ')})`);
    assert((await page.locator('.tab.is-on .tab__label').innerText()) === 'Trip planning', 'Scout\'s selected tab came back');
    await saved(page);
    await page.reload();
    await page.locator('.pill__name', { hasText: 'Scout' }).waitFor({ timeout: 30_000 });
    await panel(page).waitFor();
    assert((await tabs(page)).join(' | ') === scoutTabs && (await page.locator('.tab.is-on .tab__label').innerText()) === 'Trip planning', 'after a reload Scout has the same tabs and the same one selected');
    await panel(page).locator('.card', { hasText: 'Packing list' }).waitFor({ timeout: 30_000 });
    await pick(page, 'Kanto');
    await panel(page).waitFor();
    assert((await tabs(page)).join(' | ') === 'Activity | Terminal' && (await page.locator('.tab.is-on .tab__label').innerText()) === 'Terminal', 'after a reload Kanto has its own tabs back');
    return `Scout: ${scoutTabs} (Trip planning selected); Kanto: Main | Terminal (Terminal selected); both restored after switching agents and after reloading the page`;
  });

  await check('workspace: Tasks, Computer and Terminal tabs show real state, including what is not set up', async () => {
    await plus(page, /^Tasks/);
    await panel(page).getByLabel('Task title').fill('Book train tickets to Edinburgh');
    await panel(page).getByRole('button', { name: 'Add for later' }).click();
    await panel(page).locator('.task', { hasText: 'Book train tickets to Edinburgh' }).waitFor();
    assert(await panel(page).locator('.run').count() >= 2, 'work sessions are listed with their states');
    await shot(page, '10-tasks-tab');
    await plus(page, /^Computer/);
    await panel(page).getByText("Set up the agents' computer").waitFor();
    assert(await panel(page).getByText(/runs on this Mac/).count() >= 1 && await panel(page).getByText(/Orgo/).count() === 0, 'the computer tab describes the local Linux computer and asks for nothing from Orgo');
    const state = (await (await desk.request.get(`${k.base}/api/computer`)).json()).state;
    assert(state.provider === 'local' && state.status === 'absent' && state.computerId === null && state.screens.length === 0, `the server reports the local backend's real state (${state.provider}/${state.status})`);
    await shot(page, '11-computer-tab-not-set-up');
    await tab(page, 'Terminal').locator('.tab__main').click();
    await panel(page).getByText(/Commands run in Kanto's own folder on the agents' computer/).waitFor();
    await send(page, 'Open https://example.com on your computer');
    await centre(page).locator('.card', { hasText: 'No computer has been set up yet' }).waitFor({ timeout: 60_000 });
    await idle(page);
    const after = (await (await desk.request.get(`${k.base}/api/computer`)).json()).state;
    assert(after.status === 'absent' && after.computerId === null, 'an agent asking for the computer did not set one up');
    for (const t of ['Tasks', 'Computer', 'Terminal']) await tab(page, t).locator('.tab__close').click();
    await closePanel(page);
    return 'task added; runs listed; Computer reports the local Linux backend as not set up and offers to set it up; an agent that asked for it got a setup card and nothing was provisioned; Terminal targets the agents\' computer';
  });

  await check('delegation: one agent asks another; the exchange opens as a conversation and closes back to the initiating chat', async () => {
    await send(page, 'Ask Scout what the capital of France is');
    const exchange = centre(page).locator('.exchange-note').filter({ hasText: 'Scout' }).last();
    await exchange.getByRole('button', { name: /^answered$/i }).waitFor({ timeout: 90_000 });
    await idle(page);
    await shot(page, '12-agent-asks-agent');
    await exchange.getByRole('button', { name: 'View their conversation: Kanto and Scout' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.locator('.bubble', { hasText: /capital of France/ }).first().waitFor();
    await dialog.getByRole('button', { name: 'Close chat' }).click();
    assert(await centre(page).locator('.chat-topbar__id').textContent().then(text => text.includes('Kanto')), 'closing the exchange returns to the initiating conversation');
    return 'answered request opened its own conversation and returned to the initiating chat';
  });

  await check('voice: without a voice key the call explains what is missing instead of pretending', async () => {
    await centre(page).getByRole('button', { name: 'Call Kanto' }).click();
    await page.locator('.vcall.is-error', { hasText: /needs an xAI or OpenAI key/ }).waitFor({ timeout: 20_000 });
    assert(await page.locator('.vcall').getByRole('button', { name: 'Open Platform settings' }).isVisible(), 'it leads to where the key goes');
    await shot(page, '13-voice-needs-key');
    await page.locator('.vcall').getByRole('button', { name: 'Dismiss' }).click();
    return 'microphone opened, then the call bar reported that voice needs an xAI or OpenAI key and offered to open the settings for it';
  });

  await check('pinning: pin from the agent menu, reorder pinned agents, and keep both across a reload', async () => {
    assert((await names(page, 'Pinned agents and conversations')).join() === 'Kanto' && (await names(page, 'Other agents and conversations')).join() === 'Scout', 'Scout starts unpinned');
    await agentMenu(page, 'Scout', 'Pin to the top');
    await page.waitForFunction(() => document.querySelectorAll('[aria-label="Pinned agents and conversations"] .atile').length === 2);
    await page.getByRole('button', { name: 'New agent' }).first().click();
    const dlg = page.getByRole('dialog');
    await dlg.getByLabel('Name', { exact: true }).fill('Quill');
    await dlg.getByLabel('Role', { exact: true }).fill('Writer');
    await dlg.getByRole('radio', { name: 'Gem', exact: true }).click();
    await dlg.getByRole('radio', { name: 'Slate', exact: true }).click();
    await dlg.getByLabel('Pin to the top of the sidebar').check();
    await dlg.getByRole('button', { name: 'Create agent' }).click();
    await page.locator('.pill__name', { hasText: 'Quill' }).waitFor({ timeout: 60_000 });
    if (await page.getByRole('dialog').count()) await page.keyboard.press('Escape');
    assert((await names(page, 'Pinned agents and conversations')).join(' ') === 'Kanto Scout Quill', `pinned in the order they were pinned (${(await names(page, 'Pinned agents and conversations')).join(' ')})`);
    await tile(page, 'Quill').click({ button: 'right' });
    await shot(page, '14-agent-menu-pin');
    await page.locator('.action-panel').getByRole('button', { name: 'Move earlier' }).click();
    await page.waitForFunction(() => [...document.querySelectorAll('[aria-label="Pinned agents and conversations"] .atile__name')].map((e) => e.textContent).join(' ') === 'Kanto Quill Scout');
    await tile(page, 'Kanto').click({ button: 'right' });
    assert(await page.locator('.action-panel').getByRole('button', { name: 'Main agent, always pinned' }).isDisabled(), 'the main agent cannot be unpinned');
    await page.keyboard.press('Escape');
    await saved(page);
    await page.reload();
    await page.locator('.atile').first().waitFor({ timeout: 30_000 });
    assert((await names(page, 'Pinned agents and conversations')).join(' ') === 'Kanto Quill Scout', `pins and their order survived a reload (${(await names(page, 'Pinned agents and conversations')).join(' ')})`);
    await agentMenu(page, 'Quill', 'Unpin');
    await page.waitForFunction(() => document.querySelectorAll('[aria-label="Pinned agents and conversations"] .atile').length === 2);
    assert((await names(page, 'Other agents and conversations')).join() === 'Quill', 'an unpinned agent goes back under Other agents and conversations');
    await page.reload();
    await page.locator('.atile').first().waitFor({ timeout: 30_000 });
    assert((await names(page, 'Pinned agents and conversations')).join(' ') === 'Kanto Scout' && (await names(page, 'Other agents and conversations')).join() === 'Quill', 'unpinning survived a reload too');
    return 'Scout pinned from its menu; Quill created pinned and moved ahead of Scout; order Kanto, Quill, Scout survived a reload; Quill unpinned and stayed unpinned; the main agent cannot be unpinned';
  });

  await check('navigation: Feed, Automations, Goals, Experiments and Brain sit at the bottom of the sidebar; Related opens from a goal and History is in Settings', async () => {
    const nav = await page.locator('.sidebar__nav .navlink').evaluateAll((els) => els.map((el) => el.getAttribute('aria-label')));
    assert(await page.locator('.sidebar__top .brand, .sidebar__top [aria-label="Kanto Bot"]').count() === 0, 'top-left branding removed');
    for (const label of nav) {
      const button = page.getByRole('button', { name: label, exact: true });
      await button.focus();
      await button.getByRole('tooltip').waitFor({ state: 'visible' });
      const rect = await button.boundingBox();
      assert(rect.width >= 44 && rect.height >= 44, 'comfortable touch targets');
    }
    assert(nav.join(' ') === 'Feed Automations Goals Experiments Brain', `the sidebar's section links (${nav.join(' ')})`);
    const [list, links, foot] = await Promise.all(['.sidebar__scroll', '.sidebar__nav', '.sidebar__foot'].map((s) => page.locator(s).boundingBox()));
    assert(list.y + list.height <= links.y + 1 && links.y + links.height <= foot.y + 1, 'the section links are below the agent list and above the account controls');
    assert(await page.locator('.sidebar').getByText(/^(Related|History)$/).count() === 0, 'Related and History are not in the sidebar');
    const seen = [];
    for (const n of nav) {
      await page.locator('.navlink', { hasText: n }).click();
      await page.getByRole('heading', { name: n, exact: true, level: 1 }).waitFor();
      await page.locator('.page__body .loading').waitFor({ state: 'detached', timeout: 20_000 }).catch(() => {});
      seen.push(n);
    }
    await page.locator('.navlink', { hasText: 'Goals' }).click();
    await page.getByRole('button', { name: 'New goal' }).click();
    await page.getByLabel('Outcome', { exact: true }).fill('Plan the Lisbon weekend');
    await page.getByRole('button', { name: 'Add goal' }).click();
    await page.locator('.goal-path', { hasText: 'Plan the Lisbon weekend' }).waitFor();
    await shot(page, '15-goals');
    const goal = page.locator('.goal-path', { hasText: 'Plan the Lisbon weekend' });
    await goal.getByRole('button', { name: 'Plan & evidence' }).click();
    await goal.locator('summary', { hasText: 'Related work & conversations' }).click();
    await goal.getByRole('button', { name: 'Manage links to documents & work' }).click();
    await page.locator('.embedded').waitFor();
    await page.locator('.settings__body .loading').waitFor({ state: 'detached', timeout: 20_000 }).catch(() => {});
    await shot(page, '16-settings-related');
    await settings(page, 'History');
    await page.locator('.change').first().waitFor({ timeout: 20_000 });
    assert(await page.locator('.change').count() >= 3, 'history lists the changes made so far');
    await shot(page, '17-settings-history');
    return `sidebar links: ${seen.join(', ')}; Related opened from the goal's related work; History opened from Settings and lists recorded changes; a goal can be added`;
  });

  await check('connected apps: Kanto Bot\'s own screen; the platform key behind it is set up separately and is not listed as an app', async () => {
    await closeSettings(page);
    await page.locator('.sidebar__foot').getByRole('button', { name: 'Connected apps' }).click();
    await page.getByText('Connected apps are not switched on yet').waitFor();
    assert(await page.locator('.app-tile').count() === 0 && await page.locator('.settings__body').getByRole('button', { name: /^Connect$/ }).count() === 0, 'nothing is offered to connect without the platform, and no made-up catalogue is shown');
    assert(await page.locator('.settings__body .rows').count() === 0, 'Composio does not appear as a connected app');
    await shot(page, '18-connected-apps-needs-platform');
    const apps = await (await desk.request.get(`${k.base}/api/apps`)).json();
    assert(apps.configured === false && apps.catalog.length === 0 && apps.connections.length === 0, 'the server reports connected apps as not configured, with no catalogue');
    await page.getByRole('button', { name: 'Open Platform settings' }).click();
    const row = page.locator('.compact-row[data-service="composio"]');
    await row.waitFor();
    assert(/Connected apps/.test(await row.locator('.compact-row__title b').innerText()) && /Composio/.test(await row.innerText()), 'the platform key is described by what it switches on');
    assert(await row.locator('.service-mark--template[aria-hidden="true"]').count() === 1, 'the platform key has a decorative Composio mark');
    await row.locator('.badge', { hasText: 'Not added' }).waitFor();
    await shot(page, '19-settings-platform');
    // An agent that tries to use an app is told the same thing, on a card, with the server refusing the action.
    await pick(page, 'Kanto');
    const r = await desk.request.post(`${k.base}/api/apps/connect`, { data: { toolkit: 'gmail' }, headers: { origin: k.base } });
    assert(r.status() === 409 && (await r.json()).need === 'composio', `starting a sign-in without the platform is refused (${r.status()})`);
    return 'Connected apps explains that the platform is not switched on and points to Settings → Platform, where the key is listed as "Connected apps · provided by Composio"; no app catalogue is invented; the server refuses a sign-in';
  });

  await check('settings: computer, memory, usage and runtime show honest, live information', async () => {
    await settings(page, 'Computer');
    await page.getByRole('radio', { name: /^Linux computer on this Mac/ }).waitFor({ timeout: 20_000 });
    assert(await page.getByRole('radio', { name: /^Linux computer on this Mac/ }).getAttribute('aria-checked') === 'true', 'the local Linux computer is the selected backend');
    assert(await page.getByRole('radio', { name: /^Orgo cloud computer/ }).getAttribute('aria-checked') === 'false', 'Orgo is offered but not selected');
    await page.locator('.setting', { hasText: 'Status' }).locator('.badge', { hasText: 'Not set up yet' }).waitFor();
    await page.getByText(/Host: \d+ cores, \d+ GB RAM/).waitFor();
    await shot(page, '20-settings-computer');
    await brainMemories(page);
    const fact = page.locator('.brain-mem-card', { hasText: 'I prefer window seats on trains' });
    await fact.waitFor({ timeout: 20_000 });
    assert(await fact.locator('.badge', { hasText: /^User stated$/ }).count() === 1 && await fact.locator('.badge', { hasText: /^Global$/ }).count() === 1, 'fact shows its basis and scope');
    await shot(page, '21-brain-memories');
    await settings(page, 'Usage');
    await page.locator('.viz__plot svg').first().waitFor();
    const cost = page.locator('.tile', { hasText: 'Cost recorded' });
    assert(await cost.locator('.tile__value').innerText() === '–' && await cost.getByText(/\d+ unpriced runs/).count() === 1, 'an unknown cost is called unpriced, not zero');
    await page.locator('.viz__plot rect').last().hover();
    await shot(page, '22-settings-usage');
    await settings(page, 'Runtime');
    await page.locator('.settings__body .badge', { hasText: /^v\d+\.\d+\.\d+$/ }).waitFor({ timeout: 30_000 }); // shown only when Hermes matches the pinned release
    const rows = await page.locator('table tbody tr', { hasText: 'kano' }).count();
    assert(rows >= 2, 'the agents are listed with their Hermes profiles');
    await shot(page, '23-settings-runtime');
    await settings(page, 'Permissions & Autonomy');
    await page.locator('.settings__body').getByRole('button', { name: 'Pause all agents' }).click();
    await page.locator('.settings__body').getByRole('button', { name: 'Confirm pause' }).click();
    await page.locator('.banner.is-pause').waitFor();
    await closeSettings(page);
    await page.locator('.banner.is-pause').getByRole('button', { name: 'Resume' }).click();
    await page.locator('.banner.is-pause').waitFor({ state: 'detached' });
    return 'computer settings show the local backend selected and not set up, with this Mac\'s capacity; the remembered fact shows scope and basis in Brain → Memories; usage has a chart and a labelled cost basis; runtime reports the pinned Hermes and each profile; pause shows a banner and resumes';
  });

  await check('approvals: a standing "always ask" rule produces an approval card bound to the exact action', async () => {
    await settings(page, 'Permissions & Autonomy');
    const body = page.locator('.settings__body');
    await body.getByRole('tab', { name: /^Rules & approvals/ }).click();
    await body.getByRole('button', { name: 'Add rule' }).click();
    await page.getByLabel('Tool or pattern', { exact: true }).fill('save_document');
    await body.getByRole('button', { name: 'Add rule' }).click();
    await page.locator('.compact-row', { hasText: 'save_document' }).locator('.badge', { hasText: /^Ask$/ }).waitFor();
    await pick(page, 'Kanto');
    await send(page, 'Write a note called Shopping about the weekend');
    const card = centre(page).locator('.card', { hasText: /Shopping/ }).filter({ has: page.getByRole('button', { name: 'Allow once' }) });
    await card.waitFor({ timeout: 60_000 });
    await page.locator('.bubble-now.is-waiting').waitFor();
    // The dot on the agent also covers ordinary notices, so open it and check that this approval is what it lists.
    await tile(page, 'Kanto').getByRole('button', { name: 'Notices for Kanto' }).click();
    const notices = page.getByRole('dialog', { name: 'Kanto · Notices' });
    await notices.locator('.approval-item', { has: page.getByRole('button', { name: 'Allow once' }) }).waitFor();
    assert(await notices.locator('.approval-item').count() === 1, 'the notices on the agent list the one approval that is waiting');
    await notices.getByRole('button', { name: 'Close', exact: true }).click();
    await notices.waitFor({ state: 'detached' });
    assert((await card.locator('.code').innerText()).includes('Shopping'), 'the card shows exactly what will be saved');
    await shot(page, '24-approval-card');
    await card.getByRole('button', { name: 'Allow once' }).click();
    await centre(page).locator('.card', { hasText: 'Shopping' }).getByRole('button', { name: 'Open' }).waitFor({ timeout: 60_000 });
    await idle(page);
    await settings(page, 'Permissions & Autonomy');
    await page.locator('.settings__body').getByRole('tab', { name: /^Rules & approvals/ }).click();
    const rule = page.locator('.compact-row', { hasText: 'save_document' }).first();
    await rule.getByRole('button', { name: 'Remove' }).click();
    await rule.getByRole('button', { name: 'Remove rule' }).click();
    await page.getByText('No custom standing rules').waitFor();
    return 'rule added in Settings; the agent paused with a waiting bubble and an approval card showing the payload; Allow once let exactly that through; rule removed';
  });

  await check('chat tools: attach a file, react to a message, find it again with search', async () => {
    await pick(page, 'Kanto');
    await centre(page).locator('.composer input[type=file]').setInputFiles({ name: 'itinerary.txt', mimeType: 'text/plain', buffer: Buffer.from('Depart 09:15 from Kings Cross\n') });
    await centre(page).locator('.file-chip', { hasText: 'itinerary.txt' }).waitFor();
    await send(page, 'Here is the itinerary for the quokka trip');
    await centre(page).locator('.msg.is-user .attachment', { hasText: 'itinerary.txt' }).waitFor({ timeout: 30_000 });
    await idle(page);
    const mine = centre(page).locator('.msg.is-user', { hasText: 'quokka trip' });
    await mine.hover();
    await mine.getByRole('button', { name: 'React' }).click();
    await page.locator('.action-panel').getByRole('button', { name: 'React with Thumbs up' }).click();
    await mine.locator('.reaction', { hasText: '👍' }).waitFor();
    await pick(page, 'Scout');
    await page.keyboard.press('ControlOrMeta+k');
    await page.getByRole('textbox', { name: 'Search' }).fill('quokka');
    await page.getByRole('dialog').locator('.list__row', { hasText: 'quokka trip' }).first().waitFor();
    await shot(page, '25-search');
    await page.getByRole('dialog').locator('.list__row', { hasText: 'quokka trip' }).first().click();
    await page.locator('.pill__name', { hasText: 'Kanto' }).waitFor();
    await centre(page).locator('.msg.is-user', { hasText: 'quokka trip' }).waitFor();
    return 'file attached and shown on the message; reaction added; search (opened with the keyboard) from another agent jumped back to the message';
  });

  await check('group chat: several agents in one conversation, routed by @mention', async () => {
    await page.getByRole('button', { name: 'New group chat' }).click();
    await page.getByRole('dialog').getByLabel('Name', { exact: true }).fill('Weekend crew');
    await page.getByRole('dialog').locator('.pick', { hasText: 'Scout' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Create group' }).click();
    await page.locator('.pill__name', { hasText: 'Weekend crew' }).waitFor();
    await centre(page).locator('.mention', { hasText: '@Scout' }).click();
    await centre(page).getByLabel(/^Message /).pressSequentially('are you there?');
    await centre(page).locator('.composer__cta').click();
    await centre(page).locator('.msg.is-agent .msg__author', { hasText: 'Scout' }).waitFor({ timeout: 60_000 });
    await idle(page);
    await page.locator('.chat-topbar__id').click();
    await panel(page).locator('.ov-row', { hasText: 'Scout' }).waitFor();
    assert(await panel(page).getByRole('tablist').count() === 0, 'a shared conversation shows who is in it, not one agent\'s tabs');
    await shot(page, '26-group-chat');
    await closePanel(page);
    assert(await page.locator('.atile--chat', { hasText: 'Weekend crew' }).count() === 1, 'the group is listed under Conversations');
    await pick(page, 'Kanto');
    return 'group created from the sidebar; a message mentioning @Scout was answered by Scout, labelled with its name; the pill opened the list of members';
  });

  await check('agent settings: profile, personality, model, skills and where it works', async () => {
    await agentMenu(page, 'Scout', 'Settings');
    const dlg = page.getByRole('dialog');
    await dlg.getByLabel('Role', { exact: true }).fill('Research lead');
    await dlg.getByRole('radio', { name: 'Dusk', exact: true }).click();
    await dlg.getByRole('button', { name: 'Save', exact: true }).click();
    await dlg.getByText('Saved', { exact: true }).waitFor();
    await shot(page, '27-agent-settings');
    await dlg.getByRole('tab', { name: 'Personality' }).click();
    await dlg.getByLabel('Personality and instructions').waitFor();
    assert((await dlg.getByLabel('Personality and instructions').inputValue()).length > 40, 'the SOUL file Hermes loads is shown');
    await dlg.getByRole('tab', { name: 'Model' }).click();
    const providerTrigger = dlg.locator('.model-picker').getByRole('button', { name: /^Provider:/ });
    await providerTrigger.waitFor({ timeout: 30_000 });
    await providerTrigger.click();
    const providerSelect = dlg.locator('.model-picker').getByRole('radiogroup', { name: 'Provider', exact: true });
    await providerSelect.waitFor({ timeout: 10_000 });
    // In test mode the scripted model shares the slug "custom" with a local endpoint, so both are marked.
    const provider = await providerSelect.locator('[aria-checked="true"]').first().getAttribute('data-value');
    const ready = await providerSelect.locator('[role="radio"]:not([aria-disabled="true"])').evaluateAll((els) => els.filter((e) => !/needs sign-in/i.test(e.textContent ?? '')).map((e) => e.textContent));
    assert(ready.every((t) => /Scripted test model|Local or self-hosted/.test(t ?? '')), `no provider is offered as signed in unless you signed it in here (${ready.join(' | ')})`);
    await providerTrigger.click();
    await shot(page, '28-agent-settings-model');
    await dlg.getByRole('tab', { name: 'Skills' }).click();
    await dlg.locator('.skill').first().waitFor({ timeout: 30_000 });
    const skills = await dlg.locator('.skill').count();
    await dlg.getByRole('tab', { name: 'Tools' }).click();
    await dlg.getByRole('radio', { name: /A folder on this Mac/ }).click();
    await dlg.getByText(/a shell command is not a sandbox/).waitFor();
    await shot(page, '29-agent-settings-local-execution');
    await dlg.getByRole('button', { name: 'Cancel' }).click();
    assert(await dlg.getByRole('radio', { name: /The agents' computer/ }).getAttribute('aria-checked') === 'true', 'still on the agents\' computer: nothing changed without confirming');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => [...document.querySelectorAll('.atile__main')].some((e) => /Research lead/.test(e.getAttribute('title') ?? '')));
    return `role and colour saved; personality file shown; provider "${provider}" listed by Hermes; ${skills} skills listed; local execution asks for an explicit confirmation and was cancelled`;
  });

  await check('runtime trace: the conversation can show what Hermes itself holds', async () => {
    await pick(page, 'Kanto');
    await page.getByRole('button', { name: 'Conversation options' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Show runtime trace' }).click();
    const dlg = page.getByRole('dialog');
    await dlg.getByText('Hermes profile').waitFor();
    await dlg.locator('.trace__msg.is-tool').first().waitFor({ timeout: 30_000 });
    const profile = await dlg.locator('.kv dd').first().innerText();
    const session = await dlg.locator('.kv dd').nth(1).innerText();
    assert(/^kano-chat_/.test(session.trim()), `session id from Hermes (${session})`);
    await shot(page, '30-runtime-trace');
    await page.keyboard.press('Escape');
    return `profile ${profile.trim()}, session ${session.trim()}, with tool calls in Hermes's own transcript`;
  });

  await check('memory: correct a remembered fact in Brain, then delete it', async () => {
    await brainMemories(page);
    await page.locator('.brain-mem-card', { hasText: 'window seats' }).first().getByRole('button', { name: 'Edit / Correct' }).click();
    // While it is being edited the card holds a text box instead of the wording, so find it by that.
    const editing = page.locator('.brain-mem-card', { has: page.locator('textarea') });
    await editing.locator('textarea').fill('I prefer aisle seats on trains');
    await editing.getByRole('button', { name: 'Save', exact: true }).click();
    const fact = page.locator('.brain-mem-card', { hasText: 'aisle seats' }).first();
    await fact.waitFor({ timeout: 20_000 });
    await fact.getByRole('button', { name: 'Delete', exact: true }).click();
    await fact.getByRole('button', { name: 'Delete permanently' }).click();
    await page.locator('.brain-mem-card', { hasText: 'aisle seats' }).waitFor({ state: 'detached', timeout: 20_000 });
    return 'fact corrected in Brain → Memories (the old wording kept as superseded history), then deleted';
  });

  await check('routines, feed and history: create a routine, follow a topic, undo a change', async () => {
    await closeSettings(page);
    await page.locator('.navlink', { hasText: 'Automations' }).click();
    await page.getByRole('button', { name: 'New routine' }).click();
    await page.getByLabel('Name', { exact: true }).fill('Morning briefing');
    await page.getByLabel('What to do').fill('Summarise what is on today.');
    await page.getByRole('button', { name: 'Create routine' }).click();
    const routine = page.locator('.routine-entry', { hasText: 'Morning briefing' });
    await routine.waitFor({ timeout: 30_000 });
    const when = await routine.locator('header .room-meta').innerText();
    await shot(page, '31-routines');
    // The same routine shows under "Routines" on the agent's Activity tab.
    await pick(page, 'Kanto');
    await openPanel(page);
    await tab(page, 'Activity').locator('.tab__main').click();
    await panel(page).locator('.ov-row', { hasText: 'Morning briefing' }).waitFor({ timeout: 30_000 });
    await closePanel(page);
    await page.locator('.navlink', { hasText: 'Automations' }).click();
    await routine.getByRole('button', { name: 'Details & history' }).click();
    await routine.getByRole('button', { name: 'Delete', exact:true }).click();
    await routine.getByRole('button', { name: 'Delete routine' }).click();
    await page.getByText('No routines yet').waitFor({ timeout: 30_000 });

    await page.locator('.navlink', { hasText: 'Feed' }).click();
    await page.getByRole('button', { name: 'Personalise' }).click();
    await page.getByLabel('Follow', {exact:true}).fill('New Mac mini models');
    await page.getByRole('button', { name: 'Follow', exact:true }).click();
    const topic = page.getByRole('button',{name:'New Mac mini models · Unfollow'});
    await topic.waitFor(); await topic.click(); await topic.waitFor({state:'detached'});

    await settings(page, 'History');
    const change = page.locator('.change', { hasText: 'Shopping' }).first();
    await change.locator('input[type=checkbox]').check();
    await page.getByRole('button', { name: 'Preview undo' }).click();
    await page.getByText('Will be restored').waitFor();
    await shot(page, '32-history-undo-preview');
    await page.getByRole('button', { name: 'Put these back' }).click();
    await page.getByText(/1 put back/).waitFor();
    return `routine created in Hermes cron (${when.replace(/\s+/g, ' ').trim()}), shown under Routines on the agent's Activity tab, and deleted; feed topic followed and removed; the "Shopping" document change was previewed and undone from Settings → History`;
  });

  await check('dark theme: the same screen renders in dark', async () => {
    await settings(page, 'Account');
    await page.getByRole('tab', { name: 'Dark' }).click();
    await pick(page, 'Kanto');
    await page.locator('.weather').waitFor();
    await openPanel(page);
    assert(await page.evaluate(() => document.documentElement.dataset.theme) === 'dark', 'dark theme applied');
    await shot(page, '33-dark-theme');
    await closePanel(page);
    await settings(page, 'Account');
    await page.getByRole('tab', { name: 'Match this device' }).click();
    await pick(page, 'Kanto');
    return 'dark theme applied and restored';
  });

  await check('medium width: the workspace becomes a drawer over the conversation instead of a third column', async () => {
    await page.setViewportSize({ width: 1040, height: 800 });
    await page.locator('.chat-topbar__id').click();
    await page.locator('.wpanel.is-drawer').waitFor();
    assert(await page.locator('.drawer-scrim').count() === 1, 'the conversation behind is dimmed');
    const c = await centre(page).boundingBox();
    assert(c.width > 700, `the conversation keeps its full width behind the drawer (${Math.round(c.width)}px)`);
    assert(await page.locator('.wpanel').getAttribute('role') === 'dialog', 'the drawer is announced as a dialog');
    await shot(page, '34-medium-drawer');
    await page.keyboard.press('Escape');
    await page.locator('.wpanel').waitFor({ state: 'detached' });
    assert(await noSideScroll(page), 'no horizontal overflow at 1040px');
    await page.setViewportSize({ width: 1440, height: 900 });
    return 'at 1040px the workspace slid over the conversation with a dimmed backdrop; Escape closed it';
  });

  await check('desktop: no page errors and no sideways scrolling', async () => {
    assert(await noSideScroll(page), 'no horizontal overflow at 1440px');
    assert(errors.length === 0, `page errors: ${errors.slice(0, 3).join(' | ')}`);
    return 'clean';
  });
  await saved(page);
  await desk.close();

  // ------------------------------------------------------------------ iPhone-sized
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, locale: 'en-GB', timezoneId: 'Europe/London', userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1' });
  const m = await phone.newPage();
  const before = errors.length;
  watch(m, 'iphone');

  await check('iPhone: sign in with the passphrase and see the agents', async () => {
    await m.goto(k.base);
    await m.getByRole('heading', { name: 'Welcome back' }).waitFor();
    await m.getByLabel('Passphrase').fill('wrong passphrase here');
    await m.getByRole('button', { name: 'Sign in' }).tap();
    await m.getByText('That passphrase is not right.').waitFor();
    await m.getByLabel('Passphrase').fill(PASS);
    await m.getByRole('button', { name: 'Sign in' }).tap();
    await tile(m, 'Scout').waitFor({ timeout: 30_000 });
    assert(await m.locator('.convo-pane').count() === 0 && await m.locator('.wpanel').count() === 0, 'only the list is shown: one screen at a time');
    assert(await noSideScroll(m), 'the sidebar fits');
    await shot(m, '40-iphone-agents');
    return 'wrong passphrase refused; signed in; the agent tiles are shown on their own';
  });

  await check('iPhone: conversation, then the workspace as a full screen; state restored; a message can be sent', async () => {
    await tile(m, 'Kanto').locator('.atile__main').tap();
    await m.locator('.weather').first().waitFor();
    assert(await m.locator('.sidebar').count() === 0 && await m.locator('.wpanel').count() === 0, 'only the conversation is shown');
    await send(m, 'What is the weather in Edinburgh?');
    await m.locator('.card', { hasText: 'Edinburgh' }).waitFor({ timeout: 60_000 });
    await idle(m);
    await m.locator('.transcript').evaluate((el) => { el.scrollTop = el.scrollHeight; });
    await shot(m, '41-iphone-chat');
    await m.locator('.chat-topbar__id').tap();
    await m.locator('.wpanel.is-full').waitFor();
    assert(!(await m.locator('.convo-pane').isVisible()), 'the workspace takes the whole screen instead of squeezing beside the chat');
    await m.locator('.tabstrip__add').tap();
    await m.locator('.action-panel').getByRole('button', { name: /^Tasks/ }).tap();
    await m.getByText('Work sessions').waitFor();
    assert(await noSideScroll(m), 'the workspace fits at 390px');
    await shot(m, '42-iphone-workspace');
    await m.locator('.tab', { hasText: 'Tasks' }).locator('.tab__close').tap();
    await m.getByRole('button', { name: 'Close workspace' }).tap();
    await m.locator('.convo-pane').waitFor();
    await m.getByRole('button', { name: 'Back to agents' }).tap();
    await tile(m, 'Scout').locator('.atile__main').tap();
    await m.locator('.wpanel.is-full').waitFor(); // Scout's workspace was left open on its chat
    assert((await m.locator('.tab.is-on .tab__label').innerText()) === 'Trip planning', 'Scout came back on the tab it was left on');
    await m.locator('.wpanel .card', { hasText: 'Packing list' }).waitFor({ timeout: 30_000 });
    await shot(m, '43-iphone-specialist-chat');
    await m.getByRole('button', { name: 'Close workspace' }).tap();
    await m.locator('.convo-pane').waitFor();
    assert(await noSideScroll(m), 'no horizontal overflow at 390px');
    await m.getByRole('button', { name: 'Back to agents' }).tap();
    return 'chat only, then the workspace full screen with its tabs; Scout reopened on the tab it was left on; message sent and answered';
  });

  await check('iPhone: settings and sections fit the screen', async () => {
    await settings(m, 'Connected apps');
    await m.getByText('Connected apps are not switched on yet').waitFor();
    assert(await noSideScroll(m), 'settings fit');
    const sections = m.locator('.settings__group--sections');
    assert(await sections.getByRole('button').count() === 5 && await sections.evaluate((n) => n.scrollWidth <= n.clientWidth + 1), 'all Settings sections are in view without swiping');
    assert(await sections.locator('button > svg[aria-hidden="true"]').count() === 5, 'each section has an icon beside its accessible name');
    await shot(m, '44-iphone-settings');
    await settings(m, 'Usage');
    await m.locator('.viz__plot svg').first().waitFor();
    assert(await noSideScroll(m), 'usage fits');
    await settings(m, 'History');
    await m.locator('.change').first().waitFor();
    assert(await noSideScroll(m), 'history fits');
    // Kanto choosing the models: the switches reach the server, and the card fits a phone.
    // The card appears once a provider is linked; the test home has none, so mark one as linked for this page.
    const overview = /\/api\/model-providers(\?.*)?$/;
    await m.route(overview, async (route) => {
      const res = await route.fetch();
      const body = await res.json();
      body.providers[0].authenticated = true;
      await route.fulfill({ response: res, json: body });
    });
    await settings(m, 'Model providers');
    await m.locator('[data-provider="anthropic"] .service-mark--template').waitFor();
    await m.locator('[data-provider="gemini"] img.service-mark').waitFor();
    assert(await m.locator('[data-provider="gemini"] img.service-mark').evaluate((image) => image.decode().then(() => image.naturalWidth > 0)), 'the bundled Gemini logo loads');
    const best = m.getByRole('button', { name: 'Best quality' });
    await best.click();
    await m.getByText('Strong models for everything.').waitFor();
    assert(await best.getAttribute('aria-pressed') === 'true', 'the goal is saved');
    await m.getByRole('button', { name: 'Balanced' }).click();
    await m.getByText('Light models for quick questions').waitFor();
    assert(await m.getByRole('list', { name: 'What Kanto would choose now' }).isVisible(), 'the current choices are listed');
    assert(await noSideScroll(m), 'automatic model settings fit');
    await m.getByRole('list', { name: 'What Kanto would choose now' }).scrollIntoViewIfNeeded();
    await shot(m, '48-iphone-auto-models');
    await m.unroute(overview);
    await settings(m, 'Computer');
    await m.getByRole('radio', { name: /^Linux computer on this Mac/ }).waitFor();
    assert(await noSideScroll(m), 'computer settings fit');
    await shot(m, '45-iphone-computer-settings');
    assert(errors.length === before, `page errors: ${errors.slice(before, before + 3).join(' | ')}`);
    return 'Connected apps, Usage, History, automatic models and Computer fit a 390px screen without sideways scrolling; no page errors';
  });
  await check('iPhone: the specialist gallery and the new-agent form take turns, and both fit the screen', async () => {
    await m.goto(k.base); // out of Settings, back to the agent list
    const add = m.getByRole('button', { name: 'New agent' }).first();
    await add.waitFor();
    await add.click();
    const dlg = m.getByRole('dialog');
    assert(!(await dlg.getByLabel('Name', { exact: true }).isVisible()), 'the gallery comes first');
    await dlg.getByRole('checkbox', { name: /^Chef/ }).click();
    await dlg.getByRole('checkbox', { name: /^Fitness coach/ }).click();
    assert(!(await dlg.getByRole('button', { name: 'Create agent' }).isVisible()), 'one way forward at a time');
    await shot(m, '46-iphone-specialist-gallery');
    await dlg.getByRole('button', { name: 'Continue with 2 specialists' }).click();
    await dlg.getByLabel('Name', { exact: true }).waitFor();
    assert(await noSideScroll(m), 'nothing runs off the side');
    await shot(m, '47-iphone-new-specialist');
    await dlg.getByRole('button', { name: 'Change specialists' }).click();
    assert(await dlg.getByRole('checkbox', { name: /^Chef/ }).getAttribute('aria-checked') === 'true', 'what was chosen is still chosen');
    await dlg.getByRole('button', { name: 'Cancel' }).click();
    return 'chose Chef and Fitness coach, saw the form, went back to the gallery, cancelled';
  });

  await phone.close();
} finally {
  await browser?.close().catch(() => {});
  const keep = process.env.KANO_TEST_KEEP === '1';
  await k.destroy({ keep });
  const failed = results.filter((r) => !r.ok);
  const out = { at: new Date().toISOString(), node: process.version, browser: 'Google Chrome (Playwright)', passed: results.length - failed.length, failed: failed.length, results };
  fs.writeFileSync(path.join(REPO, 'tests', 'browser', 'last-results.json'), JSON.stringify(out, null, 2));
  console.log(`\n${out.passed} passed, ${out.failed} failed${keep ? `  (kept ${k.home})` : ''}`);
  await sleep(100);
  process.exitCode = failed.length ? 1 : 0;
}
