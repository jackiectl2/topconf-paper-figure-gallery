import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createPersonalServer} from './serve-personal-figureforge.mjs';

const {chromium}=await import('../_local/test/node_modules/playwright-core/index.mjs');
const folder=mkdtempSync(join(tmpdir(),'figureforge-ratio-planner-'));
const noKey=join(folder,'missing.env');
const server=createPersonalServer({keyFile:noKey,sharedKeyFile:noKey,legacyKeyFile:noKey,
  fetchImpl:async()=>new Response(JSON.stringify({input_tokens:1234}),{headers:{'Content-Type':'application/json'}})});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const origin=`http://127.0.0.1:${server.address().port}`;
let browser,replanFail=false;
const pdfCalls=[],replans=[],errors=[];
try{
  browser=await chromium.launch({headless:true,executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
  const page=await browser.newPage({serviceWorkers:'block'});
  page.on('pageerror',error=>errors.push(error.stack||error.message));
  await page.route('https://api.openai.com/**',route=>{
    const url=new URL(route.request().url());
    if(url.pathname.endsWith('/models')) return route.fulfill({json:{data:[{id:'gpt-6.2-astra'}]}});
    if(url.pathname.endsWith('/responses')){
      pdfCalls.push(route.request().postDataJSON());
      return route.fulfill({json:{status:'completed',output_text:JSON.stringify({
        title:'Sample paper',abstract:'A simple flow.',
        selectedSections:[{section:'Method',summary:'Input goes to encoder and output.',evidence:'Page 2'}],
        figurePrompt:'Draw a 21:9 flow from input to output.'})}});
    }
    if(url.pathname.endsWith('/chat/completions')){
      replans.push(route.request().postDataJSON());
      if(replanFail) return route.fulfill({status:500,json:{error:{message:'mock planner unavailable'}}});
      return route.fulfill({json:{choices:[{finish_reason:'stop',message:{content:JSON.stringify({figurePrompt:'Draw a 3:2 flow from input to output.'})}}]}});
    }
    return route.fulfill({status:404,json:{error:{message:'mock unavailable'}}});
  });
  await page.goto(origin+'/forge/',{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>document.querySelector('#provider')?.value==='oai');
  await page.locator('#keySource').selectOption('manual');
  await page.locator('#key').fill('fake-test-key');
  const first=page.locator('#paperFigureRatio'),later=page.locator('#figureRatio');
  assert.equal(await first.inputValue(),'16:9');
  assert.equal(await later.inputValue(),'16:9');
  assert.equal(await first.evaluate(e=>getComputedStyle(e).backgroundColor),'rgb(255, 255, 255)');
  await first.selectOption('21:9');
  assert.equal(await later.inputValue(),'21:9');
  await page.locator('#pdfFile').setInputFiles({name:'synthetic.pdf',mimeType:'application/pdf',buffer:Buffer.from('%PDF-1.4\nsynthetic fixture')});
  await page.waitForFunction(()=>document.querySelector('#contentModeHint')?.dataset.state==='success');
  assert.equal(pdfCalls.length,1);
  assert.match(pdfCalls[0].input[0].content[1].text,/21:9/);
  assert.match(pdfCalls[0].input[0].content[1].text,/figurePrompt/);
  assert.match(await page.locator('#paper').inputValue(),/^Figure prompt: Draw a 21:9 flow/);

  await later.selectOption('3:2');
  await page.waitForFunction(()=>document.querySelector('#paper')?.value.startsWith('Figure prompt: Draw a 3:2 flow'));
  assert.equal(await first.inputValue(),'3:2');
  assert.equal(pdfCalls.length,1,'changing the ratio must not resend the PDF');
  assert.equal(replans.length,1);
  assert.doesNotMatch(JSON.stringify(replans[0]),/input_file|file_data|%PDF-1\.4/);
  // The PDF planner and the ratio replanner both forbid a figure-wide title in figurePrompt.
  assert.match(pdfCalls[0].input[0].content[1].text,/\nfigurePrompt must not ask for a figure-wide title, title banner, headline or standalone title row/);
  const replanInstruction=replans[0].messages.at(-1).content;
  assert.match(replanInstruction,/do not introduce pixel dimensions\. figurePrompt must not ask for a figure-wide title, title banner, headline or standalone title row, and must not name the whole figure .*The paper title belongs only in the title field\. If the current figurePrompt asks for such a title, drop that request\. Return STRICT JSON/);
  const replanned=await page.locator('#paper').inputValue();
  assert.match(replanned,/\[Method\] Input goes to encoder and output\./);

  replanFail=true;
  await first.selectOption('4:3');
  await page.waitForFunction(()=>document.querySelector('#paperRatioStatus')?.textContent.includes('was not updated'));
  assert.equal(await page.locator('#paper').inputValue(),replanned,'a failed replan must not discard the extracted paper');
  assert.equal(pdfCalls.length,1);
  await page.locator('#genBtn').click();
  assert.match(await page.locator('#genErr').textContent(),/still uses the previous canvas ratio/);

  await page.locator('#paper').fill('My manually edited method text.');
  await first.selectOption('1:1');
  assert.equal(await later.inputValue(),'1:1');
  assert.equal(await page.locator('#paper').inputValue(),'My manually edited method text.');
  assert.equal(replans.length,2,'manual text must not be overwritten by background replanning');
  assert.deepEqual(errors,[]);
  console.log('PASS Step 1 ratio guides PDF planning; Step 3 mirrors it; text-only replanning preserves sections, edits and failure state');
}finally{
  if(browser) await browser.close();
  await new Promise(resolve=>server.close(resolve));
  rmSync(folder,{recursive:true,force:true});
}
