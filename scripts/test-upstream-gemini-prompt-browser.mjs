import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createPersonalServer} from './serve-personal-figureforge.mjs';

// Upstream Step 1-3 prompts on the personal local base: reference analysis keeps
// panel/zone names and roles, and the native Gemini prompt uses upstream's
// 6,000-character budget with the personal figure rules still present.
const {chromium}=await import('../_local/test/node_modules/playwright-core/index.mjs');
let imageBase64='';
const geminiCalls=[];
const keyFolder=mkdtempSync(join(tmpdir(),'figureforge-upstream-keys-'));
const keyFile=join(keyFolder,'figureforge_keys.env');
writeFileSync(keyFile,'OPENAI_API_KEY=mock-default-openai\nGEMINI_API_KEY=mock-default-gemini\n',{mode:0o600});
const server=createPersonalServer({keyFile,sharedKeyFile:join(keyFolder,'.ai_keys.env'),legacyKeyFile:join(keyFolder,'legacy.env'),
  ocrImpl:async()=>({characters:120,lines:[]}),
  fetchImpl:async(url,init)=>{
    if(url.endsWith(':countTokens')) return new Response(JSON.stringify({totalTokens:3200}),{headers:{'Content-Type':'application/json'}});
    geminiCalls.push(JSON.parse(init.body.toString()));
    return new Response(JSON.stringify({candidates:[{content:{parts:[{inlineData:{mimeType:'image/png',data:imageBase64}}]}}]}),{headers:{'Content-Type':'application/json'}});
  }});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const origin=`http://127.0.0.1:${server.address().port}`;
const browser=await chromium.launch({headless:true,executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
const page=await browser.newPage({serviceWorkers:'block'});
const errors=[];page.on('pageerror',e=>errors.push(e.message));
const analysisBodies=[];
try{
  await page.route(origin+'/_local/paperbananabench/default-selection.json',route=>route.fulfill({status:404}));
  await page.route(origin+'/forge/',async route=>{
    const response=await route.fetch();
    const html=(await response.text()).replace('\nawait boot();','\nwindow.__selectedRefs=()=>[...refs];\nawait boot();');
    await route.fulfill({response,body:html});
  });
  await page.route('https://api.openai.com/**',async route=>{
    const url=new URL(route.request().url());
    if(url.pathname.endsWith('/models')) return route.fulfill({json:{data:[{id:'gpt-6.1-sol'}]}});
    if(url.pathname.endsWith('/chat/completions')){
      analysisBodies.push(route.request().postDataJSON());
      const ids=await page.evaluate(()=>window.__selectedRefs());
      const answer={
        density:{containers:3,modulesPerPanel:4,solidBorders:12,dashedBorders:2,connectors:8,boxFillPercent:70,nesting:'panel > 4 boxes',variety:'icons and grids',fill:'mostly full'},
        strokes:{box:3,arrow:3,connector:2},typography:{panelHeader:30,label:24,note:18},
        palette:{background:'#ffffff',primary:'#3366cc',accent:'#ff9900',neutral:'#888888',others:['#66aa66']},
        layout:'three panels read left to right',
        panels:[{name:'Retrieval Panel',role:'shows the memory bank lookup',x:0,y:0,w:520,h:900},
          {name:'Reasoning Panel',role:'stacks reasoning blocks',x:540,y:0,w:520,h:900},
          {name:'Output Panel',role:'shows generated answers',x:1080,y:0,w:520,h:900}],
        layoutBlueprint:[{id:'zone-1',role:'Memory Bank Slot',x:20,y:80,w:480,h:380,moduleCount:3,occupancy:80,moduleKinds:['icon','matrix'],nesting:'3 boxes',flow:'down'},
          {id:'zone-2',role:'Reasoning Stack Slot',x:560,y:80,w:480,h:380,moduleCount:4,occupancy:75,moduleKinds:['diagram fragment'],nesting:'4 boxes',flow:'down'}],
        topology:{anchor:'left-to-right chain',zones:'three columns',flow:'left to right',spacing:'even gutters'},
        styleFingerprint:{background:'white',panelShape:'square',moduleShape:'square boxes',iconStyle:'flat',arrowStyle:'straight',textTreatment:'compact headers'},
        elements:'square boxes and straight arrows',hierarchy:'panels then modules',
        representative:ids.slice(0,4),imageRefIds:ids.slice(0,3),
        refinedPrompt:'Three dense panels: a retrieval panel with a memory grid, a reasoning panel with stacked blocks, and an output panel.'};
      return route.fulfill({json:{choices:[{finish_reason:'stop',message:{content:JSON.stringify(answer)}}]}});
    }
    return route.fulfill({status:404,json:{error:{message:'mock unavailable'}}});
  });
  await page.goto(origin+'/forge/',{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>document.querySelector('#privateRefStatus')?.textContent.includes('42'));
  imageBase64=await page.evaluate(()=>{
    const canvas=document.createElement('canvas');canvas.width=1280;canvas.height=720;
    const ctx=canvas.getContext('2d');ctx.fillStyle='#fff';ctx.fillRect(0,0,1280,720);
    return canvas.toDataURL('image/png').split(',')[1];
  });
  await page.locator('#keySource').selectOption('manual');
  await page.locator('#key').fill('mock-openai-key');
  await page.locator('#geminiKeySource').selectOption('manual');
  await page.locator('#geminiKey').fill('mock-gemini-key');
  await page.locator('#imageResolution').selectOption('1K');
  const sections=Array.from({length:12},(_,i)=>`[Section ${i+1}] Stage ${i+1} transforms features with a ${'long detailed explanation '.repeat(30)}\nEvidence: page ${i+1}`);
  const paperText=['Figure prompt: Draw a retriever feeding a reasoner that writes the answer.',...sections,'Title: Retrieval Reasoner','Abstract highlights: A retriever and a reasoner.'].join('\n\n');
  await page.locator('#paper').fill(paperText);
  await page.locator('#genBtn').click();
  await page.waitForSelector('#out img[data-step3-output="true"]',{timeout:45000});
  assert.equal(analysisBodies.length,1,'two-stage mode analyzes the drawn references once');
  assert.equal(geminiCalls.length,1);
  const parts=geminiCalls[0].contents[0].parts;
  const text=parts[0].text;
  assert.equal(parts.filter(part=>part.inlineData).length,3,'the analysis-selected references reach Gemini');
  assert.ok(text.length<=6000,`upstream 6,000-character prompt budget, got ${text.length}`);
  assert.match(text,/COMPOSITION RULES/);
  assert.match(text,/Internal composition plan, never visible text/);
  assert.match(text,/Memory Bank Slot bbox=\(20,80,480,380\)/,'reference zone names and roles are carried into the prompt');
  assert.doesNotMatch(text,/preserve every zone/);
  assert.match(text,/Figure prompt: Draw a retriever feeding a reasoner/);
  assert.doesNotMatch(text,/\[Section 12\]/,'low-priority paper text is cut by the upstream budget');
  assert.match(text,/must be English/);
  assert.match(text,/Comic Sans MS/);
  assert.match(text,/figure-wide title banner/);
  assert.match(text,/Final method-only rule/);
  const status=await page.locator('#imageBudgetStatus').textContent();
  assert.match(status,new RegExp(`Bitmap prompt: ${text.length.toLocaleString('en-US')} / 6,000 characters`));
  assert.match(status,new RegExp(`paper text sent: [\\d,]+ of ${paperText.length.toLocaleString('en-US')} characters`));
  assert.deepEqual(errors,[]);
  console.log('PASS browser: upstream Gemini prompt budget, reference zone roles and personal figure rules');
}finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
