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
  const outline = element => element.querySelector('.avatar__body .avatar__base').getAttribute('d');
  const picture = element => [...element.querySelectorAll('.avatar__body path')].map(p => p.getAttribute('d')).join('|');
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
    assert.equal(await portrait.locator('.avatar__eyes path').count(),2);
    assert.ok(await portrait.locator('.avatar__body .avatar__base').getAttribute('d'));
    await page.mouse.move(0,0);
    await portrait.scrollIntoViewIfNeeded();
    await rest();
    await still(portrait, `${shape} at rest`);
    // Hovering wakes it: it bobs, and it turns as a solid about its own centre to follow the pointer from side
    // to side. The body never slides sideways (that made round shapes look as if they pushed out of the screen).
    const at = async (side) => {
      const box = await portrait.boundingBox();
      await page.mouse.move(box.x + box.width * side, box.y + box.height / 2);
      await page.waitForFunction(()=>document.querySelector('.avatar[data-motion="full"]').dataset.attention==='pointer');
      await page.waitForTimeout(320);
      return { ...(await portrait.evaluate(pose)), outline: await portrait.evaluate(outline), picture: await portrait.evaluate(picture) };
    };
    const right = await at(0.97), left = await at(0.03);
    assert.equal(right.lean, 0, `${shape} body stays centred while turning right`);
    assert.equal(left.lean, 0, `${shape} body stays centred while turning left`);
    assert.notEqual(right.picture, left.picture, `${shape} turns in 3D to follow the pointer`);
    // A real sphere keeps its outline whichever way it turns; only its surface moves under the light.
    if (shape === 'orb') assert.equal(right.outline, left.outline, 'the sphere keeps its outline as it turns');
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
