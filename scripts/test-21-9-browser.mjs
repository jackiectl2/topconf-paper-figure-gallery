import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createPersonalServer} from './serve-personal-figureforge.mjs';

const {chromium}=await import('../_local/test/node_modules/playwright-core/index.mjs');
const folder=mkdtempSync(join(tmpdir(),'figureforge-ratio-test-'));
const noKey=join(folder,'missing.env');
const server=createPersonalServer({keyFile:noKey,sharedKeyFile:noKey,legacyKeyFile:noKey});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const origin=`http://127.0.0.1:${server.address().port}`;
let browser;
try{
  browser=await chromium.launch({headless:true,executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
  const page=await browser.newPage({serviceWorkers:'block'});
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.goto(origin+'/forge/',{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>document.querySelector('#model')?.value==='gemini-3-pro-image');
  const ratio=page.locator('#figureRatio');
  assert.equal(await ratio.inputValue(),'16:9');
  assert.equal(await ratio.evaluate(element=>getComputedStyle(element).backgroundColor),'rgb(255, 255, 255)');
  assert.ok(await ratio.evaluate(element=>element.getBoundingClientRect().width)>=110);
  assert.equal(await page.locator('#figureRatio option[value="21:9"]').isEnabled(),true);
  await ratio.selectOption('21:9');
  assert.equal(await page.locator('#imageRatioWarn').isVisible(),false);

  await page.locator('#imageProvider').selectOption('step1');
  await page.waitForFunction(()=>[...document.querySelector('#model').options].some(option=>option.value==='gpt-image-1'));
  await page.locator('#model').selectOption('gpt-image-1');
  assert.equal(await ratio.inputValue(),'21:9','unsupported model must not silently change the Step 1 ratio');
  assert.equal(await page.locator('#paperFigureRatio').inputValue(),'21:9');
  assert.equal(await page.locator('#figureRatio option[value="21:9"]').isEnabled(),true);
  assert.equal(await page.locator('#imageRatioWarn').isVisible(),true);

  await page.locator('#model').selectOption('gpt-image-2.5-sunburst');
  assert.equal(await page.locator('#imageRatioWarn').isVisible(),false);
  assert.deepEqual(errors,[]);
  console.log('PASS 21:9 selector, default ratio, unsupported model warning, and white-box layout');
}finally{
  if(browser) await browser.close();
  await new Promise(resolve=>server.close(resolve));
  rmSync(folder,{recursive:true,force:true});
}
