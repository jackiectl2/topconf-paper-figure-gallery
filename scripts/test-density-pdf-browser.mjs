import assert from 'node:assert/strict';
import {createPersonalServer} from './serve-personal-figureforge.mjs';

const {chromium}=await import('../_local/test/node_modules/playwright-core/index.mjs');
const sections=Array.from({length:12},(_,i)=>({section:`Section ${i+1}`,summary:`Component ${i+1} receives input and emits output to the next stage. ${'Detailed method explanation. '.repeat(40)}`,evidence:`Page ${i+1}`}));
const visualModules=Array.from({length:12},(_,i)=>({name:`Component ${i+1}`,role:`Stage ${i+1}`,inputs:[`Input ${i+1}`],outputs:[`Output ${i+1}`],connectsTo:i<11?[`Component ${i+2}`]:[],visual:'icon',evidence:`Page ${i+1}`}));
const calls=[];
let rejectCount=false;
const server=createPersonalServer({fetchImpl:async(url,init)=>{
  const body=JSON.parse(init.body.toString());
  calls.push({url,headers:init.headers,body});
  if(rejectCount||Object.keys(body).sort().join(',')!=='input,model') return new Response(JSON.stringify({error:{code:'unknown_parameter',param:'max_output_tokens'}}),{status:400,headers:{'Content-Type':'application/json'}});
  return new Response(JSON.stringify({input_tokens:4500}),{headers:{'Content-Type':'application/json'}});
}});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const origin=`http://127.0.0.1:${server.address().port}`;
const browser=await chromium.launch({headless:true,executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
const page=await browser.newPage({serviceWorkers:'block'});
const errors=[];page.on('pageerror',e=>errors.push(e.message));
const responses=[];
try{
  await page.route('https://api.openai.com/**',route=>{
    const url=new URL(route.request().url());
    if(url.pathname.endsWith('/models'))return route.fulfill({json:{data:[{id:'gpt-6.2-astra'},{id:'gpt-6.1-sol'}]}});
    if(url.pathname.endsWith('/responses')){
      responses.push(route.request().postDataJSON());
      return route.fulfill({json:{status:'completed',output_text:JSON.stringify({title:'Dense paper',abstract:'A concise method overview.',selectedSections:sections,visualModules,figurePrompt:'Draw all twelve connected components.'})}});
    }
    return route.fulfill({status:404,json:{error:{message:'mock unavailable'}}});
  });
  await page.goto(origin+'/forge/',{waitUntil:'domcontentloaded'});
  await page.locator('#provider').selectOption('oai');
  await page.locator('#keySource').selectOption('manual');
  await page.locator('#key').fill('fake-test-key');
  await page.waitForFunction(()=>[...document.querySelector('#parseModel').options].some(x=>x.value==='gpt-6.2-astra'));
  assert.equal(await page.locator('#parseModel').inputValue(),'gpt-6.2-astra','GPT-6.2 Astra is the default parser');
  await page.locator('#pdfFile').setInputFiles({name:'synthetic.pdf',mimeType:'application/pdf',buffer:Buffer.from('%PDF-1.4\nsynthetic fixture')});
  await page.waitForFunction(()=>document.querySelector('#contentModeHint')?.dataset.state==='success',{timeout:15000});
  const paper=await page.locator('#paper').inputValue();
  // Figure prompt, every returned section in the model's order, title, abstract; no 6-section or 12,000-character cap.
  assert.equal((paper.match(/\[Section \d+\]/g)||[]).length,12);
  assert.match(paper,/\[Section 12\]/);
  assert.equal(paper.startsWith('Figure prompt: Draw all twelve connected components.'),true);
  assert.ok(paper.indexOf('[Section 1]')>paper.indexOf('Figure prompt:'));
  assert.ok(paper.indexOf('[Section 12]')>paper.indexOf('[Section 11]'));
  assert.ok(paper.indexOf('Title: Dense paper')>paper.indexOf('[Section 12]'));
  assert.ok(paper.length>12000,`text box is not cut at 12,000, got ${paper.length}`);
  assert.ok(paper.endsWith('Abstract highlights: A concise method overview.'));
  assert.doesNotMatch(paper,/Drawable module inventory|connects to:/);
  assert.match(await page.locator('#pdfBudgetStatus').textContent(),/4,500.*all 12 returned sections kept · [\d,]+ characters \(no 6-section or 12,000-character cap\)/);
  // Upstream parser instruction (English output; measured results excluded, procedures kept).
  const instruction=responses[0].input[0].content[1].text;
  assert.match(instruction,/Select the most relevant sections and contiguous passages/);
  assert.doesNotMatch(instruction,/every distinct section|visualModules/);
  assert.match(instruction,/Write EVERY generated string value in English/);
  // Pipeline figures: measured result values stay out; diagnosis and evaluation procedures stay in.
  assert.match(instruction,/Do not include measured results/);
  assert.match(instruction,/Keep diagnosis, evaluation, benchmark comparison and scoring procedures as process steps/);
  assert.doesNotMatch(instruction,/Exclude empirical results|benchmark comparisons, performance|evaluation figures|End the drawing at the method output/);
  // Figure prompt is a text-light visual brief: short labels, icons over words, settings left to the caption.
  assert.match(instruction,/Write figurePrompt as a visual brief for an image model, not a method summary/);
  assert.match(instruction,/at most five words/);
  assert.match(instruction,/icons, arrows, colour and position rather than text/);
  assert.match(instruction,/under about 1,000 characters/);
  assert.match(instruction,/Preserve facts and numbers in selectedSections/);
  // Method figures: hyperparameters and other settings go to the caption; no closing list of reports.
  assert.match(instruction,/Hyperparameters, dataset sizes, thresholds and other settings belong in the caption, not in the figure/);
  assert.match(instruction,/do not end with a list of reports, documents or deliverables/);
  assert.doesNotMatch(instruction,/method dimensions, hyperparameters|Keep numbers that define the method itself/);
  // No figure-wide title in the figure prompt; the paper title stays in the title field.
  const noTitleRule=/\nfigurePrompt must not ask for a figure-wide title, title banner, headline or standalone title row, and must not name the whole figure \(no "titled \.\.\." or "with the title \.\.\."\)\. Begin it with the actual diagram panels, using only compact panel headings where needed\. The paper title belongs only in the title field\.\nReturn STRICT JSON only/;
  assert.match(instruction,noTitleRule);
  assert.equal(calls.length,1);
  assert.equal(calls[0].url,'https://api.openai.com/v1/responses/input_tokens');
  assert.equal(calls[0].headers.Authorization,'Bearer fake-test-key');
  assert.deepEqual(Object.keys(calls[0].body).sort(),['input','model']);
  assert.equal(responses.length,1);
  assert.equal(responses[0].input[0].content[0].type,'input_file');
  // Step 1 text mode dropdown: Text Light Mode by default; Text Heavy Mode restores the wording before the text-light change.
  assert.equal(await page.locator('#figureTextMode').inputValue(),'light');
  assert.deepEqual(await page.locator('#figureTextMode option').allTextContents(),['Text Light Mode (default)','Text Heavy Mode (upstream)']);
  const boxStyle=sel=>page.locator(sel).evaluate(e=>{const s=getComputedStyle(e);return [s.borderTopWidth,s.borderTopStyle,s.borderTopColor,s.borderRadius,s.paddingLeft,s.backgroundColor].join(' ');});
  assert.match(await boxStyle('#imageProvider'),/^1px solid/);
  assert.equal(await boxStyle('#figureTextMode'),await boxStyle('#imageProvider'),'white bordered box like Bitmap provider');
  const fit=await page.locator('#figureTextMode').evaluate(e=>{const cs=getComputedStyle(e),c=document.createElement('canvas').getContext('2d');
    c.font=`${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
    return {width:e.getBoundingClientRect().width,need:Math.max(...[...e.options].map(o=>c.measureText(o.text).width))+parseFloat(cs.paddingLeft)+parseFloat(cs.paddingRight)+16};});
  assert.ok(fit.width>=fit.need,`#figureTextMode is ${fit.width}px but needs ${fit.need}px`);
  // Switching the mode re-runs Step 1 on the loaded PDF, like changing the figure type; no re-upload.
  await page.locator('#figureTextMode').selectOption('heavy');
  for(let i=0;i<150&&responses.length<2;i++) await page.waitForTimeout(100);
  assert.equal(responses.length,2,'switching the text mode re-parses the loaded PDF');
  await page.waitForFunction(()=>document.querySelector('#contentModeHint')?.dataset.state==='success',{timeout:15000});
  const heavy=responses[1].input[0].content[1].text;
  assert.match(heavy,/Summarize explicit figure requirements, method stages, key modules and their inputs and outputs, and method dimensions, hyperparameters, equations, and variables\./);
  assert.match(heavy,/without their measured values\. Keep numbers that define the method itself\.\n/);
  assert.match(heavy,/not by page number\. Make figurePrompt self-contained, concrete, and grounded in the paper\. Preserve facts and numbers; do not invent content\.\nThe target bitmap canvas ratio is 16:9\..*\nfigurePrompt must not ask for a figure-wide title.*\nReturn STRICT JSON only/);
  // Both modes keep the no-title rule.
  assert.match(heavy,noTitleRule);
  assert.doesNotMatch(heavy,/visual brief|at most five words|1,000 characters|belong in the caption|list of reports/);
  // Both modes keep the measured-results rule.
  assert.match(heavy,/Do not include measured results/);
  rejectCount=true;
  await page.locator('#pdfFile').setInputFiles({name:'synthetic-failure.pdf',mimeType:'application/pdf',buffer:Buffer.from('%PDF-1.4\nerror fixture')});
  await page.waitForFunction(()=>document.querySelector('#contentModeHint')?.dataset.state==='error',{timeout:15000});
  assert.equal(calls.length,3,'a failed count must not repeat on text and image fallbacks');
  assert.equal(responses.length,2,'generation must not start after failed count');
  assert.match(await page.locator('#parseErr').textContent(),/HTTP 400; unknown_parameter, max_output_tokens/);
  assert.deepEqual(errors,[]);
  console.log('PASS browser: PDF summary keeps figure prompt, all 12 sections, title and abstract without the 12,000 cap, and counts GPT input');
}finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
