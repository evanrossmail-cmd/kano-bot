// Dictation in the message box, with a generated tone for the microphone and a scripted transcription.
import path from 'node:path';
import { chromium } from 'playwright';
import { Kanto } from '../integration/harness.mjs';

const assert = (ok, message) => { if (!ok) throw new Error(message); };
const shots = process.env.KANO_SHOTS;
const k = new Kanto({ port: 18897, hermesPort: 18752, modelPort: 18909 });
let browser;
try {
  await k.start();
  await k.setup('Alex');
  browser = await chromium.launch({ channel: 'chrome', args: ['--autoplay-policy=no-user-gesture-required'] });
  const context = await browser.newContext({ viewport: { width: 393, height: 760 }, colorScheme: 'dark', baseURL: k.base });
  await context.addCookies([{ name: 'kano_session', value: k.cookie.split('=').slice(1).join('='), url: k.base }].filter((c) => c.value));
  const page = await context.newPage();
  await page.addInitScript(() => {
    window.micDelay = 200;
    navigator.mediaDevices.getUserMedia = async () => {
      await new Promise((f) => setTimeout(f, window.micDelay));
      const ctx = new AudioContext(), tone = ctx.createOscillator(), gain = ctx.createGain(), wobble = ctx.createOscillator(), depth = ctx.createGain(), out = ctx.createMediaStreamDestination();
      gain.gain.value = 0.1; wobble.frequency.value = 0.7; depth.gain.value = 0.1;
      wobble.connect(depth).connect(gain.gain); tone.connect(gain).connect(out); tone.start(); wobble.start();
      return (window.lastMic = out.stream);
    };
  });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  let uploads = 0, words = 'hello from dictation';
  await page.route('**/api/voice/stt', async (r) => { uploads++; await new Promise((f) => setTimeout(f, 600)); await r.fulfill({ json: { text: words } }); });
  const posted = [];
  page.on('request', (r) => { if (r.method() === 'POST' && /\/messages$/.test(r.url())) posted.push(r.postDataJSON().text); });
  await page.goto('/');
  const mic = page.getByRole('button', { name: 'Dictate', exact: true }), send = page.getByRole('button', { name: 'Send dictation' });
  const cancel = page.getByRole('button', { name: 'Cancel dictation' }), edit = page.getByRole('button', { name: 'Edit before sending' });
  const live = () => page.locator('[data-dictation=send]:enabled').waitFor();
  const box = page.getByLabel(/^Message /);
  await page.getByRole('button', { name: 'Skip the guide' }).click();
  await page.locator('.atile__main').first().click();
  await mic.waitFor();
  const top = () => page.locator('.composer').evaluate((e) => e.getBoundingClientRect().top);
  const before = await top();
  const middle = async (l) => { const b = await l.boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2]; };
  const micAt = await middle(mic);

  await mic.click(); await live(); await page.waitForTimeout(3200);
  assert(await top() === before, 'The message box must not move while recording.');
  if (shots) await page.screenshot({ path: path.join(shots, 'web-dictation.png') });
  await cancel.click(); await send.waitFor({ state: 'detached' });
  assert(uploads === 0, 'Cancelling must not upload anything.');

  await mic.click(); await live(); await page.waitForTimeout(1500); await edit.click();
  await page.locator('.dictation.is-transcribing').waitFor();
  if (shots) await page.screenshot({ path: path.join(shots, 'web-transcribing.png') });
  await page.waitForFunction(() => document.querySelector('.composer__input').value === 'hello from dictation');
  assert(posted.length === 0, 'Edit must not send.');

  // Hold, let go elsewhere: still recording. Then Enter sends, together with the draft.
  words = 'and more';
  await page.mouse.move(...await middle(mic)); await page.mouse.down(); await live(); await page.waitForTimeout(1200);
  await page.mouse.move(200, 300); await page.mouse.up(); await page.waitForTimeout(300);
  assert(await send.isVisible(), 'Letting go away from a choice must keep recording.');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelector('.composer__input').value === '' && !document.querySelector('.dictation'));
  assert(posted.join('|') === 'hello from dictation and more', 'Sent: ' + posted.join('|'));

  // Hold and slide onto Send.
  words = 'slide to send';
  await page.mouse.move(...micAt); await page.mouse.down(); await live(); await page.waitForTimeout(1200);
  await page.mouse.move(...await middle(send), { steps: 5 });
  await page.locator('.dictation__choice.is-send.is-hot').waitFor();
  await page.mouse.up();
  await page.waitForFunction(() => !document.querySelector('.dictation'));
  await page.waitForTimeout(300);
  assert(posted.at(-1) === 'slide to send' && posted.length === 2, 'Sent: ' + posted.join('|'));

  // Nothing heard: say so, send nothing. Escape cancels.
  words = '';
  await mic.click(); await live(); await page.waitForTimeout(1200); await send.click();
  await page.getByText('didn’t catch that').waitFor();
  assert(posted.length === 2 && await box.inputValue() === '', 'Silence must not send.');
  await mic.focus(); await page.keyboard.press('Space'); await live(); await page.keyboard.press('Escape'); await send.waitFor({ state: 'detached' });

  // Cancelling while the microphone is still opening closes it when it arrives.
  await page.evaluate(() => { window.micDelay = 800; window.lastMic = null; });
  await mic.click(); await cancel.waitFor(); assert(await send.isDisabled(), 'Send waits for the microphone.');
  await cancel.click(); await send.waitFor({ state: 'detached' });
  await page.waitForFunction(() => window.lastMic?.getTracks().every((t) => t.readyState === 'ended'));
  assert(uploads === 4 && errors.length === 0, `uploads ${uploads}; ${errors.join('; ')}`);
  console.log('Dictation passed');
} finally { await browser?.close(); await k.destroy(); }
