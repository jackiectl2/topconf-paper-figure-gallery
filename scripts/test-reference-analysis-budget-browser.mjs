import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createPersonalServer} from './serve-personal-figureforge.mjs';

const {chromium}=await import('../_local/test/node_modules/playwright-core/index.mjs');
const folder=mkdtempSync(join(tmpdir(),'figureforge-analysis-budget-'));
const noKey=join(folder,'missing.env');
const server=createPersonalServer({keyFile:noKey,sharedKeyFile:noKey,legacyKeyFile:noKey});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const origin=`http://127.0.0.1:${server.address().port}`;
let browser,truncate=false;
const calls=[],errors=[];
try{
  browser=await chromium.launch({headless:true,executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
  const page=await browser.newPage({serviceWorkers:'block'});
  page.on('pageerror',error=>errors.push(error.message));
  await page.route(origin+'/forge/',async route=>{
    const response=await route.fetch();
    const html=(await response.text()).replace('\nawait boot();','\nwindow.__runRefAnalysis=()=>analyzeReferences();window.__prepareRefs=()=>{refs=new Set([...privateFigures.keys()].slice(0,4));return refs.size;};\nawait boot();');
    await route.fulfill({response,body:html});
  });
  await page.route('https://api.openai.com/**',route=>{
    const url=new URL(route.request().url());
    if(url.pathname.endsWith('/models')) return route.fulfill({json:{data:[{id:'gpt-6.2-astra'}]}});
    if(url.pathname.endsWith('/chat/completions')){
      calls.push(route.request().postDataJSON());
      const answer={layout:'balanced panels',elements:'rectangles and arrows',palette:{background:'#ffffff'},hierarchy:'left to right'};
      return route.fulfill({json:{choices:[{finish_reason:truncate?'length':'stop',message:{content:JSON.stringify(answer)}}],
        usage:{completion_tokens:truncate?48000:1800,completion_tokens_details:{reasoning_tokens:truncate?47000:700}}}});
    }
    return route.fulfill({status:404,json:{error:{message:'mock unavailable'}}});
  });
  await page.goto(origin+'/forge/',{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>document.querySelector('#provider')?.value==='oai');
  await page.waitForFunction(()=>window.__prepareRefs?.()===4);
  await page.locator('#keySource').selectOption('manual');
  await page.locator('#key').fill('fake-test-key');
  await page.locator('#refreshModels').click();
  await page.waitForFunction(()=>[...document.querySelector('#analyzeModel').options].some(option=>option.value==='gpt-6.2-astra'));
  await page.locator('#analyzeModel').selectOption('gpt-6.2-astra');
  await page.locator('#visualReasoningEffort').selectOption('high');
  await page.evaluate(()=>window.__runRefAnalysis());
  assert.equal(calls.length,1);
  assert.equal(calls[0].max_completion_tokens,32000);
  assert.equal('max_tokens' in calls[0],false);
  assert.match(await page.locator('#analyzeTokenStatus').textContent(),/1,800.*32,000.*700/);

  truncate=true;
  await page.locator('#visualReasoningEffort').selectOption('xhigh');
  const error=await page.evaluate(async()=>{try{await window.__runRefAnalysis();return null;}catch(e){return e.message;}});
  assert.equal(calls.length,2);
  assert.equal(calls[1].max_completion_tokens,48000);
  assert.match(error,/48,000/);
  assert.match(await page.locator('#analyzeTokenStatus').textContent(),/48,000.*47,000/);
  assert.deepEqual(errors,[]);
  console.log('PASS reference analysis uses 32K/48K completion budgets and reports actual usage and truncation');
}finally{
  if(browser) await browser.close();
  await new Promise(resolve=>server.close(resolve));
  rmSync(folder,{recursive:true,force:true});
}
