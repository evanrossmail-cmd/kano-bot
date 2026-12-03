// Exercise the shared renderer with explicit development fixtures.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../web/', import.meta.url));
const server = await createServer({root, server:{host:'127.0.0.1',port:0},logLevel:'error'});
let browser;
try {
  await server.listen();
  browser = await chromium.launch({channel:'chrome',headless:true});
  const page = await browser.newPage();
  await page.goto(server.resolvedUrls.local[0] + '__dev/avatars');
  const portrait = page.locator('.avatar[data-motion="full"]').first();
  const header = page.locator('.pill .avatar');
  const animations = element => element.getAnimations({subtree:true}).map(a=>a.animationName).filter(Boolean).sort();
  const pose = element => {
    const x = selector => new DOMMatrix(getComputedStyle(element.querySelector(selector)).transform).m41;
    return { lean: x('.avatar__lean'), eyes: x('.avatar__tracking') };
  };
  const rest = () => page.waitForFunction(()=>document.querySelector('.avatar[data-motion="full"]').dataset.attention==='rest');
  const still = async (element, what) => {
    await page.waitForTimeout(350);
    assert.deepEqual(await element.evaluate(animations), [], `${what} has no running animation`);
    assert.deepEqual(await element.evaluate(pose), { lean: 0, eyes: 0 }, `${what} is centred`);
  };
  await page.getByRole('button',{name:'idle',exact:true}).click();
  for (const shape of ['orb','pebble','drop','bloom','shield','spark','cloud','gem','leaf','tile','moon','peak']) {
    await page.getByRole('button',{name:'Shape ' + shape,exact:true}).click();
    assert.equal(await portrait.getAttribute('data-shape'),shape);
    assert.equal(await portrait.locator('.avatar__eyes rect').count(),2);
    assert.ok(await portrait.locator('.avatar__body path').first().getAttribute('d'));
    await page.mouse.move(0,0);
    await portrait.scrollIntoViewIfNeeded();
    await rest();
    await still(portrait, `${shape} at rest`);
    // Hovering wakes it: it bobs, and its eyes and whole body follow the pointer from side to side.
    const at = async (side) => {
      const box = await portrait.boundingBox();
      await page.mouse.move(box.x + box.width * side, box.y + box.height / 2);
      await page.waitForFunction(()=>document.querySelector('.avatar[data-motion="full"]').dataset.attention==='pointer');
      await page.waitForTimeout(320);
      return portrait.evaluate(pose);
    };
    const right = await at(0.97), left = await at(0.03);
    assert.ok(right.lean - left.lean > 6, `${shape} body leans (${left.lean} to ${right.lean})`);
    assert.ok(right.eyes - left.eyes > 6, `${shape} eyes move across the face`);
    assert.deepEqual(await portrait.evaluate(animations), ['avatar-bob'], `${shape} bobs while hovered`);
    await page.mouse.move(0,0);
    await rest();
    await still(portrait, `${shape} after the pointer leaves`);
  }
  for (const state of ['working','computer','writing','researching','speaking','listening']) {
    await page.getByRole('button',{name:state,exact:true}).click();
    await portrait.scrollIntoViewIfNeeded();
    await page.waitForFunction(()=>document.querySelector('.avatar[data-motion="full"]').classList.contains('can-animate'));
    const names = await portrait.evaluate(animations);
    assert.ok(names.includes('avatar-bob') && names.includes('avatar-blink'), `${state} moves (${names})`);
  }
  // Waiting, finished and stopped agents are not working, so they are still.
  for (const state of ['idle','waiting','paused','success','error','offline']) {
    const button = page.getByRole('button',{name:state,exact:true});
    if (!await button.count()) continue;
    await button.click();
    await page.mouse.move(0,0);
    await rest();
    await still(portrait, state);
  }
  await page.mouse.move(0,0);
  await page.waitForFunction(()=>document.querySelector('.pill .avatar').dataset.attention==='rest');
  await still(header, 'the idle header');
  await header.hover();
  await page.waitForFunction(()=>document.querySelector('.pill .avatar').dataset.attention==='pointer');
  assert.deepEqual(await header.evaluate(animations), ['avatar-bob']);
  await page.getByRole('button',{name:'working',exact:true}).click();
  await page.emulateMedia({reducedMotion:'reduce'});
  assert.deepEqual(await portrait.evaluate(animations),[]);
  console.log('Passed twelve shapes: still at rest, moving when hovered or working, still again afterwards, header and reduced motion.');
} finally {
  await browser?.close();
  await server.close();
}
