import { execFileSync, spawn } from 'node:child_process';
import { existsSync, readdirSync, mkdtempSync, rmSync, mkdirSync, cpSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { testScreen } from './screen.mjs';
import { chromium } from 'playwright';
import { Kano } from '../integration/harness.mjs';

const directory = mkdtempSync(join(tmpdir(),'kano-native-test-'));
const contents = join(directory,'Kano Native Test.app','Contents');
mkdirSync(join(contents,'MacOS'),{recursive:true});
mkdirSync(join(contents,'Resources'),{recursive:true});
cpSync('desktop/macos/Info.plist',join(contents,'Info.plist'));
execFileSync('/usr/libexec/PlistBuddy',['-c','Set :CFBundleIdentifier com.kanobot.native-tests',join(contents,'Info.plist')]);
const binary = join(contents,'MacOS','KanoBot');
const k = new Kano({port:18864,hermesPort:18664,modelPort:18865});
const screen = testScreen();
try {
  execFileSync('node_modules/.bin/tsx',['--tsconfig','web/tsconfig.json','desktop/macos/artwork.tsx',join(contents,'Resources','Characters')]);
  const sources = readdirSync('desktop/macos').filter(f=>f.endsWith('.swift')).map(f=>'desktop/macos/'+f);
  execFileSync('swiftc',['-D','NATIVE_TEST','-parse-as-library','-target',execFileSync('uname',['-m'],{encoding:'utf8'}).trim()+'-apple-macos14.0',...sources,'tests/native/Smoke.swift','-o',binary],{stdio:'inherit'});
  if (process.env.KANO_NATIVE_FRAMES && process.env.KANO_NATIVE_SCREENSHOTS) {
    for (const name of ['frames','streaming']) mkdirSync(join(process.env.KANO_NATIVE_SCREENSHOTS,name),{recursive:true});
  }
  await k.start();
  const space = await k.setup();
  // New agents get a random body. Swaying is measured at its left edge, which a round body doesn't move.
  await k.patch('/agents/' + space.agents[0].id,{avatarShape:'tile'});
  await k.post('/onboarding/done');
  await new Promise((resolve,reject)=>{
    const marker = join(directory,'complete');
    const child = spawn(binary,[],{stdio:'inherit',env:{...process.env,KANO_TEST_COMPLETED:marker}});
    child.on('error',reject);
    child.on('exit',(code,signal)=>code === 0 && existsSync(marker) ? resolve() : reject(new Error('Native checks did not complete ('+(signal ?? code)+')')));
  });
  screen.verify();
  // Rich replies: the real RichMessage views with the same bundles the installed app ships, checked for
  // highlighted code, KaTeX maths, on-demand Mermaid, tables, and one shared WebKit process.
  const rich = join(directory,'rich');
  mkdirSync(rich,{recursive:true});
  execFileSync('node_modules/.bin/esbuild',['desktop/macos/rich-message.tsx','--bundle','--minify','--jsx=automatic','--alias:mermaid=./desktop/macos/mermaid-shim.ts','--loader:.woff2=dataurl','--loader:.woff=empty','--loader:.ttf=empty','--log-level=error','--outfile='+join(rich,'message.js')]);
  execFileSync('node_modules/.bin/esbuild',['desktop/macos/mermaid-entry.ts','--bundle','--minify','--log-level=error','--outfile='+join(rich,'message-mermaid.js')]);
  execFileSync('swiftc',['-parse-as-library','-target',execFileSync('uname',['-m'],{encoding:'utf8'}).trim()+'-apple-macos14.0','desktop/macos/RichMessage.swift','tests/native/RichCheck.swift','-o',join(rich,'richcheck')]);
  execFileSync(join(rich,'richcheck'),['3'],{stdio:'inherit'});
  if (process.env.KANO_NATIVE_SCREENSHOTS) {
    const browser = await chromium.launch({channel:'chrome',headless:true});
    try {
      const ctx = await browser.newContext({viewport:{width:1120,height:760},colorScheme:'light'});
      await ctx.addCookies([{name:'kano_session',value:k.cookie.split('=')[1],url:k.base}]);
      await k.post('/onboarding/done');
      const page = await ctx.newPage();
      await page.goto(k.base);
      for (const section of ['Chat','Feed','Goals','Routines','Experiments']) {
        if (section !== 'Chat') await page.getByRole('navigation',{name:'Sections'}).getByRole('button',{name:section,exact:true}).click();
        await page.waitForTimeout(350);
        await page.screenshot({path:join(process.env.KANO_NATIVE_SCREENSHOTS,'Web-'+section+'.png')});
      }
      await page.getByTitle('Settings',{exact:true}).click();
      await page.getByRole('button',{name:'General & Account',exact:true}).click();
      await page.getByText('Ways to sign in',{exact:true}).waitFor();
      await page.screenshot({path:join(process.env.KANO_NATIVE_SCREENSHOTS,'Web-Settings.png')});
      await page.getByRole('dialog').getByRole('button',{name:'Close',exact:true}).click();
      await page.locator('.atile__main').first().click();
      if (!await page.locator('#workspace').isVisible()) await page.locator('button[aria-controls="workspace"]').click();
      await page.getByRole('tab',{name:'Activity',exact:true}).click();
      await page.locator('.ov-label',{hasText:/^Routines$/}).waitFor();
      await page.waitForTimeout(250);
      await page.screenshot({path:join(process.env.KANO_NATIVE_SCREENSHOTS,'Web-Workspace.png')});
    } finally { await browser.close(); }
  }

} finally {
  screen.close();
  await k.destroy();
  rmSync(directory,{recursive:true,force:true});
}
