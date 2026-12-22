// The agents' headless browser, against a real Chrome and a local site. Skipped where no Chromium-based browser is installed.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

const home = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'kano-browser-'));
process.env.KANO_HOME = home;
process.env.KANO_TEST_MODE = '1';
delete process.env.KANO_BROWSER_CDP_URL;

const browser = await import('../../server/src/browser.ts');
const skip = browser.findBrowserExecutable() ? false : 'no Chromium-based browser here';

const PAGES = {
  '/form': `<form action="/sent"><input name="q" placeholder="Search"><select name="size"><option value="s">Small</option><option value="l">Large</option></select>
    <label><input type="checkbox" name="gift" value="yes"> Gift wrap</label></form>`,
  '/ask': '<button onclick="document.title = confirm(\'Delete everything?\') ? \'yes\' : \'no\'">Delete</button><a href="/sent?q=link" target="_blank">New tab</a>',
};
let site, base;
before(async () => {
  site = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    res.setHeader('content-type', 'text/html');
    res.end(`<title>${url.pathname}</title>${PAGES[url.pathname] ?? `<p>Got ${url.search}</p>`}`);
  });
  await new Promise((r) => site.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${site.address().port}`;
});
after(async () => {
  browser.shutdownBrowser();
  site.closeAllConnections();
  site.close();
  await new Promise((r) => setTimeout(r, 500)); // Chrome writes its profile as it quits
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

test('browser: agents starting at the same moment share one Chrome', { skip }, async () => {
  const [a, b, c] = await Promise.all([browser.browserOpen('one', `${base}/form`), browser.browserOpen('two', `${base}/ask`), browser.browserSnapshot('two')]);
  assert.equal(a.title, '/form');
  assert.equal(b.title, '/ask');
  assert.ok(c.url);
  assert.equal(browser.browserStatus().activeSessions, 2);
});

test('browser: fills drop-downs and checkboxes, and Enter sends the form', { skip }, async () => {
  const snap = await browser.browserOpen('one', `${base}/form`);
  const ref = (match) => snap.elements.find(match).ref;
  assert.deepEqual(snap.elements.find((e) => e.tag === 'select').options, ['Small', 'Large']);
  await browser.browserFill('one', { ref: ref((e) => e.tag === 'select'), value: 'Large' });
  await assert.rejects(browser.browserFill('one', { selector: 'select', value: 'Huge' }), /No option "Huge"/);
  const { snapshot } = await browser.browserFill('one', { selector: '[name=gift]', value: 'true' });
  assert.equal(snapshot.elements.find((e) => e.type === 'checkbox').checked, true);
  await browser.browserFill('one', { selector: '[name=q]', value: 'tea' });
  const after = await browser.browserPressKey('one', 'Enter');
  assert.match(after.snapshot.url, /\/sent\?q=tea&size=l&gift=yes$/);
});

test('browser: a question box does not hang the page, and a new-tab link opens here', { skip }, async () => {
  await browser.browserOpen('two', `${base}/ask`);
  const { snapshot } = await browser.browserClick('two', { selector: 'button' });
  assert.equal(snapshot.title, 'no');
  assert.match(snapshot.dialog, /Delete everything\?.*answered Cancel/);
  assert.equal((await browser.browserSnapshot('two')).dialog, undefined);
  const link = await browser.browserClick('two', { selector: 'a' });
  assert.match(link.snapshot.textExcerpt, /q=link/);
});

test('browser: a site that cannot be reached is an error, not text', { skip }, async () => {
  await assert.rejects(browser.fetchRenderedText('http://127.0.0.1:1/'), /Could not open/);
  const { content } = await browser.fetchRenderedText(`${base}/sent?q=1`);
  assert.match(content, /Got \?q=1/);
});

test('browser: keeps working after its tab closes, and picks up a Chrome left running', { skip }, async () => {
  await browser.browserOpen('one', `${base}/form`);
  const wsUrl = browser.browserStatus().cdpUrl;
  const port = new URL(wsUrl).port;
  const tab = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.url.endsWith('/form'));
  await fetch(`http://127.0.0.1:${port}/json/close/${tab.id}`);
  await new Promise((r) => setTimeout(r, 300));
  assert.equal((await browser.browserOpen('one', `${base}/form`)).title, '/form');

  // A second copy of the module stands for the server after a crash: same profile, Chrome still running.
  const again = await import('../../server/src/browser.ts?after-crash');
  assert.equal((await again.browserOpen('one', `${base}/ask`)).title, '/ask');
  assert.equal(again.browserStatus().cdpUrl, wsUrl);
  const pdf = await again.renderHtmlToPdf('<h1>Report</h1>');
  assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
});
