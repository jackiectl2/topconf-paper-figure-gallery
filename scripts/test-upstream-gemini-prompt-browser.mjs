import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createPersonalServer} from './serve-personal-figureforge.mjs';

// Native Gemini prompt on the upstream-prompts base: reference panel/zone names and
// roles always reach Gemini; the paper text is sent whole (or cut from the tail at a
// chosen limit); panel count and slot filling can follow the paper or the references;
// "upstream" keeps the single 6,000-character budget.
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
  // Figure prompt has several paragraphs; section 7 starts with a keyword the old scorer promoted.
  const figurePrompt=['Figure prompt: Draw a retriever feeding a reasoner that writes the answer.',
    'STAGE 1 — input: the query enters the retriever.',
    'AUXILIARY STRIP — matched camera-height pairs built for training.'].join('\n\n');
  const sections=Array.from({length:12},(_,i)=>`[Section ${i+1}${i===6?' Method':''}] Stage ${i+1} transforms features with a ${'long detailed explanation '.repeat(45)}\nEvidence: page ${i+1}`);
  const paperText=[figurePrompt,...sections,'Title: Retrieval Reasoner','Abstract highlights: A retriever and a reasoner.'].join('\n\n');
  const noEvidence=paperText.split('\n').filter(line=>!/^Evidence:/.test(line)).join('\n');
  await page.locator('#paper').fill(paperText);
  const generate=async()=>{
    const before=geminiCalls.length;
    await page.locator('#genBtn').click();
    for(let waited=0;geminiCalls.length===before;waited+=100){
      if(waited>45000) throw new Error('Gemini request was not sent');
      await new Promise(resolve=>setTimeout(resolve,100));
    }
    await page.waitForFunction(()=>document.querySelector('#out img[data-step3-output="true"]')&&!document.querySelector('#genBtn').disabled,{timeout:45000});
    return geminiCalls.at(-1).contents[0].parts;
  };
  const MEASURED_RESULTS_RULE='Measured-results rule: diagnosis, evaluation and benchmark steps may appear as ordinary process boxes, but draw no measured result values, result tables or result charts.';
  const paperPart=text=>text.split('\nPaper content (figure-critical facts first):\n')[1].split('\n'+MEASURED_RESULTS_RULE)[0];
  const upstreamPanels=[/Use the recurring zone count/,/preserve these precise relative positions/];
  const upstreamSlots=[/every defined slot must receive/,/FILL EVERY SECTION/,/use the module kind named by the blueprint/];

  // Defaults: the whole editor text (minus Evidence lines) in its own order; panels from reference zones; every slot filled.
  assert.deepEqual(await page.locator('#geminiPaperBudget option').evaluateAll(o=>o.map(x=>x.value)),['8000','12000','20000','30000','all','upstream']);
  assert.equal(await page.locator('#geminiPaperBudget').inputValue(),'all');
  assert.equal(await page.locator('#panelSource').inputValue(),'reference');
  assert.equal(await page.locator('#slotFill').inputValue(),'fill');
  for(const id of ['#geminiPaperBudgetRow','#panelSourceRow','#slotFillRow']) assert.equal(await page.locator(id).isVisible(),true,id);
  // The three Gemini dropdowns use the same white bordered box as the Bitmap provider select.
  const boxStyle=sel=>page.locator(sel).evaluate(e=>{const s=getComputedStyle(e);return [s.borderTopWidth,s.borderTopStyle,s.borderTopColor,s.borderRadius,s.paddingLeft,s.backgroundColor].join(' ');});
  const providerBox=await boxStyle('#imageProvider');
  assert.match(providerBox,/^1px solid/);
  for(const id of ['#geminiPaperBudget','#panelSource','#slotFill']) assert.equal(await boxStyle(id),providerBox,id);
  // The padded box must still fit the longest option (no clipped "upstream").
  for(const id of ['#geminiPaperBudget','#panelSource','#slotFill']){
    const fit=await page.locator(id).evaluate(e=>{const cs=getComputedStyle(e),c=document.createElement('canvas').getContext('2d');
      c.font=`${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
      return {width:e.getBoundingClientRect().width,need:Math.max(...[...e.options].map(o=>c.measureText(o.text).width))+parseFloat(cs.paddingLeft)+parseFloat(cs.paddingRight)+16};});
    assert.ok(fit.width>=fit.need,`${id} is ${fit.width}px but needs ${fit.need}px`);
  }
  const full=(await generate())[0].text;
  assert.equal(paperPart(full),noEvidence,'all paper text is sent unchanged and in editor order');
  assert.match(full,/Retrieval Panel — shows the memory bank lookup/,'reference panel names and roles still reach Gemini');
  assert.match(full,/Memory Bank Slot bbox=\(20,80,480,380\)/);
  for(const re of [...upstreamPanels,...upstreamSlots]) assert.match(full,re);
  assert.doesNotMatch(full,/PANEL COUNT COMES FROM THE PAPER|SLOTS ARE OPTIONAL/);
  assert.match(full,/COMPOSITION RULES/);
  assert.match(full,/Comic Sans MS/);
  // Pipeline figures: evaluation steps may be drawn, measured results may not, and nothing points Gemini at a "method output".
  assert.doesNotMatch(full,/method output|method-output|Final method-only rule|Results stage|evaluation panels|Ignore any source request|result thumbnail/);
  assert.match(full,/a small example-image thumbnail beside its stage/);
  assert.match(full,/name the variable, the stage, the metric or the component it stands for/);
  assert.ok(full.includes('\n'+MEASURED_RESULTS_RULE),'the measured-results rule follows the paper text');
  assert.match(await page.locator('#imageBudgetStatus').textContent(),/paper text ([\d,]+) of \1 characters \(limit: all;.*panels from references · slots must be filled · Gemini input incl\. images: 3,200/);

  // A limit keeps the figure prompt whole, then the editor's order, cut from the tail (no keyword reordering).
  await page.locator('#geminiPaperBudget').selectOption('8000');
  const capped=paperPart((await generate())[0].text);
  assert.ok(capped.length<=8000&&capped.length>7000,`paper text within the 8,000 limit, got ${capped.length}`);
  assert.ok(noEvidence.startsWith(capped),'a capped paper text is a prefix of the editor text');
  assert.match(capped,/AUXILIARY STRIP — matched camera-height pairs/);
  assert.doesNotMatch(capped,/Title: Retrieval Reasoner/);

  // A figure prompt longer than the limit is never cut.
  const longPrompt='Figure prompt: '+'Stage detail with modules and arrows. '.repeat(250);
  await page.locator('#paper').fill(longPrompt+'\n\n'+sections.join('\n\n'));
  assert.equal(paperPart((await generate())[0].text),longPrompt.trim(),'the whole figure prompt and nothing else');
  await page.locator('#paper').fill(paperText);

  // Panels from the paper and optional slots can each be chosen.
  await page.locator('#geminiPaperBudget').selectOption('all');
  await page.locator('#panelSource').selectOption('paper');
  await page.locator('#slotFill').selectOption('optional');
  const fromPaper=(await generate())[0].text;
  assert.match(fromPaper,/PANEL COUNT COMES FROM THE PAPER/);
  assert.match(fromPaper,/SLOTS ARE OPTIONAL/);
  for(const re of [...upstreamPanels,...upstreamSlots]) assert.doesNotMatch(fromPaper,re);
  assert.match(fromPaper,/Retrieval Panel — shows the memory bank lookup/,'reference names and roles also reach Gemini when panels follow the paper');
  assert.match(fromPaper,/Memory Bank Slot bbox=\(20,80,480,380\)/);
  await page.locator('#panelSource').selectOption('reference');
  const mixed=(await generate())[0].text;
  for(const re of upstreamPanels) assert.match(mixed,re);
  for(const re of upstreamSlots) assert.doesNotMatch(mixed,re);
  assert.match(mixed,/SLOTS ARE OPTIONAL/);
  await page.locator('#slotFill').selectOption('fill');

  // "Upstream" keeps the original single 6,000-character budget and upstream wording.
  await page.locator('#geminiPaperBudget').selectOption('upstream');
  assert.equal(await page.locator('#panelSource').isDisabled(),true);
  assert.equal(await page.locator('#slotFill').isDisabled(),true);
  const parts=await generate();
  assert.equal(analysisBodies.length,6,'two-stage mode analyzes the drawn references on every draft');
  const text=parts[0].text;
  assert.doesNotMatch(text,/FILL EVERY SECTION/);
  assert.equal(parts.filter(part=>part.inlineData).length,3,'the analysis-selected references reach Gemini');
  assert.ok(text.length<=6000,`upstream 6,000-character prompt budget, got ${text.length}`);
  assert.match(text,/COMPOSITION RULES/);
  assert.match(text,/Internal composition plan, never visible text/);
  assert.match(text,/preserve these precise relative positions/);
  assert.match(text,/Memory Bank Slot bbox=\(20,80,480,380\)/,'reference zone names and roles are carried into the prompt');
  assert.doesNotMatch(text,/PANEL COUNT COMES FROM THE PAPER|SLOTS ARE OPTIONAL/);
  assert.match(text,/Figure prompt: Draw a retriever feeding a reasoner/);
  assert.doesNotMatch(text,/\[Section 12\]/,'low-priority paper text is cut by the upstream budget');
  assert.match(text,/must be English/);
  assert.match(text,/Comic Sans MS/);
  assert.match(text,/figure-wide title banner/);
  assert.ok(text.includes(MEASURED_RESULTS_RULE));
  assert.doesNotMatch(text,/method output|method-output|Final method-only rule/);
  const status=await page.locator('#imageBudgetStatus').textContent();
  assert.match(status,new RegExp(`Bitmap prompt: ${text.length.toLocaleString('en-US')} / 6,000 characters`));
  assert.match(status,new RegExp(`paper text sent: [\\d,]+ of ${paperText.length.toLocaleString('en-US')} characters`));
  assert.deepEqual(errors,[]);
  console.log('PASS browser: Gemini sends all paper text in editor order by default (figure prompt never cut), 8k-30k limits cut from the tail, panel-count and slot-filling choices, and the upstream 6,000-character option');
}finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
