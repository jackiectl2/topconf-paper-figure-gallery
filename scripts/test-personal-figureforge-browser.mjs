import assert from 'node:assert/strict';
import {readFileSync,mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createPersonalServer} from './serve-personal-figureforge.mjs';

function zipEntry(zip,name){
  for(let pos=0;pos<zip.length-30;){
    if(zip.readUInt32LE(pos)!==0x04034b50)break;
    const size=zip.readUInt32LE(pos+18),nameSize=zip.readUInt16LE(pos+26),extraSize=zip.readUInt16LE(pos+28);
    const entryName=zip.subarray(pos+30,pos+30+nameSize).toString();
    const start=pos+30+nameSize+extraSize;
    if(entryName===name)return zip.subarray(start,start+size);
    pos=start+size;
  }
  throw new Error('Missing ZIP entry: '+name);
}

function zipNames(zip){
  const names=[];
  for(let pos=0;pos<zip.length-30;){
    if(zip.readUInt32LE(pos)!==0x04034b50)break;
    const size=zip.readUInt32LE(pos+18),nameSize=zip.readUInt16LE(pos+26),extraSize=zip.readUInt16LE(pos+28);
    names.push(zip.subarray(pos+30,pos+30+nameSize).toString());
    pos+=30+nameSize+extraSize+size;
  }
  return names;
}
// Download names: figure-forge-<mon><DD>-<HHMM>, local time of the moment the Step 3 draft appeared.
const MONTHS=['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'];
function fileStem(iso){const d=new Date(iso),two=n=>String(n).padStart(2,'0');return `figure-forge-${MONTHS[d.getMonth()]}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}`;}
function zipRecord(zip){
  const name=zipNames(zip).find(n=>n.endsWith('-references.json'));
  assert.ok(name,'the zip carries <stem>-references.json: '+zipNames(zip).join(', '));
  const record=JSON.parse(zipEntry(zip,name).toString());
  assert.equal(name,fileStem(record.finishedAt)+'-references.json');
  return record;
}

const {chromium}=await import('../_local/test/node_modules/playwright-core/index.mjs');
let imageBase64='';
let geminiStatus=200;
let svgDraft=false;
const geminiCalls=[];
const geminiCounts=[];
const keyFolder=mkdtempSync(join(tmpdir(),'figureforge-browser-keys-'));
const keyFile=join(keyFolder,'figureforge_keys.env');
const sharedKeyFile=join(keyFolder,'.ai_keys.env');
writeFileSync(keyFile,'OPENAI_API_KEY=mock-default-openai\nGEMINI_API_KEY=mock-default-gemini\n',{mode:0o600});
const server=createPersonalServer({keyFile,sharedKeyFile,legacyKeyFile:join(keyFolder,'legacy.env'),ocrImpl:async()=>({characters:20}),fetchImpl:async(url,init)=>{
  if(url.endsWith(':countTokens')){
    geminiCounts.push({url,headers:init.headers,body:JSON.parse(init.body.toString())});
    return new Response(JSON.stringify({totalTokens:2400}),{status:200,headers:{'Content-Type':'application/json'}});
  }
  geminiCalls.push({url,headers:init.headers,body:JSON.parse(init.body.toString())});
  return new Response(JSON.stringify(geminiStatus===200?{candidates:[{content:{parts:[{inlineData:{mimeType:'image/png',data:imageBase64}}]}}]}:{error:{message:'Mock provider rejected the request'}}),{status:geminiStatus,headers:{'Content-Type':'application/json'}});
}});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const origin=`http://127.0.0.1:${server.address().port}`;
const browser=await chromium.launch({headless:true,executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
const page=await browser.newPage({serviceWorkers:'block'});
const errors=[],chatBodies=[],consoleMessages=[],openAIImages=[];
page.on('pageerror',error=>errors.push(error.message));
page.on('console',message=>consoleMessages.push(message.text()));
try{
  const defaultSelectionURL=origin+'/_local/paperbananabench/default-selection.json';
  await page.route(defaultSelectionURL,route=>route.fulfill({status:404}));
  await page.route(origin+'/forge/',async route=>{
    const response=await route.fetch();
    let html=await response.text();
    html=html.replace('\nawait boot();','\nwindow.__selectedRefs=()=>[...refs];window.__normalizeRequest=(body,scope)=>withReasoning(body,scope);window.__refDataURIs=(ids)=>refDataURIs(ids);\nawait boot();');
    await route.fulfill({response,body:html});
  });
  await page.route('https://api.openai.com/**',async route=>{
    const url=new URL(route.request().url());
    if(url.pathname.endsWith('/models')) return route.fulfill({json:{data:[{id:'gpt-6.1-sol'},{id:'gpt-image-2.5-sunburst'}]}});
    if(url.pathname.endsWith('/chat/completions')){
      const body=route.request().postDataJSON();chatBodies.push(body);
      if(svgDraft && body.messages?.[0]?.content?.includes('world-class scientific figure designer')) return route.fulfill({json:{choices:[{finish_reason:'stop',message:{content:'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 900"><rect id="background" data-role="background" data-editable="true" x="0" y="0" width="1600" height="900" fill="#ffffff"/><text id="title" data-role="label" data-editable="true" x="80" y="80" font-size="32">Demo</text></svg>'}}]}});
      const ids=await page.evaluate(()=>window.__selectedRefs());
      const answer={representative:ids.slice(5,9),imageRefIds:ids.slice(4,7),refinedPrompt:'Dense panels and arrows',layout:'three panels',elements:'arrows',hierarchy:'left to right'};
      return route.fulfill({json:{choices:[{finish_reason:'stop',message:{content:JSON.stringify(answer)}}]}});
    }
    if(url.pathname.endsWith('/images/edits')||url.pathname.endsWith('/images/generations')){
      openAIImages.push({url:url.pathname,authorization:route.request().headers().authorization,contentType:route.request().headers()['content-type'],body:route.request().postData()});
      return route.fulfill({json:{data:[{b64_json:imageBase64}]}});
    }
    return route.fulfill({status:404,json:{error:{message:'mock unavailable'}}});
  });
  await page.goto(origin+'/forge/',{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>document.querySelector('#privateRefStatus')?.textContent.includes('42'));
  assert.equal(await page.locator('#target').inputValue(),'pipeline');
  assert.equal(await page.locator('#contentMode').inputValue(),'intent');
  assert.equal(await page.locator('#provider').inputValue(),'oai');
  assert.equal(await page.locator('#parseModel').inputValue(),'gpt-6.2-astra');
  assert.equal(await page.locator('#parseReasoningEffort').inputValue(),'high');
  assert.equal(await page.locator('#privateRefCount').inputValue(),'10');
  assert.equal(await page.locator('#passTabs button.on').getAttribute('data-pass'),'two');
  assert.equal(await page.locator('#modeTabs button.on').getAttribute('data-mode'),'image');
  assert.equal(await page.locator('#imageProvider').inputValue(),'gemini');
  assert.equal(await page.locator('#model').inputValue(),'gemini-3-pro-image');
  assert.equal(await page.locator('#imageResolution').inputValue(),'4K');
  assert.equal(await page.locator('#figureRatio').inputValue(),'16:9');
  assert.equal(await page.locator('#analyzeModel').inputValue(),'gpt-6.2-astra');
  assert.equal(await page.locator('#visualReasoningEffort').inputValue(),'high');
  assert.equal(await page.locator('#reconModel').inputValue(),'gpt-6.2-astra');
  assert.equal(await page.locator('#reconReasoningEffort').inputValue(),'high','Step 4 uses high, not the provider default');
  assert.equal(await page.locator('#keySource').inputValue(),'default');
  assert.equal(await page.locator('#geminiKeySource').inputValue(),'default');
  assert.equal(await page.locator('#key').inputValue(),'mock-default-openai');
  assert.equal(await page.locator('#geminiKey').inputValue(),'mock-default-gemini');
  imageBase64=await page.evaluate(()=>{
    const canvas=document.createElement('canvas');canvas.width=1280;canvas.height=720;
    const ctx=canvas.getContext('2d');ctx.fillStyle='#fff';ctx.fillRect(0,0,1280,720);
    return canvas.toDataURL('image/png').split(',')[1];
  });
  await page.locator('#provider').selectOption('oai');
  await page.locator('#keySource').selectOption('manual');
  await page.locator('#key').fill('mock-openai-key');
  const normalized=await page.evaluate(()=>['parse','visual','recon'].map(scope=>window.__normalizeRequest({model:'gpt-6.1-sol',max_tokens:5000,temperature:0.1,messages:[]},scope)));
  for(const body of normalized){assert.equal(body.max_completion_tokens,5000);assert.equal('max_tokens' in body,false);assert.equal('temperature' in body,false);}
  const unsupported=await page.evaluate(()=>{
    document.querySelector('#visualReasoningEffort').value='high';
    try{window.__normalizeRequest({model:'gpt-4o',max_tokens:5000,messages:[]},'visual');return false;}
    catch{return true;}
    finally{document.querySelector('#visualReasoningEffort').value='';}
  });
  assert.equal(unsupported,true);
  await page.locator('#modeTabs button[data-mode="image"]').click();
  await page.locator('#imageProvider').selectOption('gemini');
  await page.locator('#geminiKeySource').selectOption('manual');
  await page.locator('#geminiKey').fill('mock-gemini-key');
  await page.locator('#imageResolution').selectOption('1K');
  await page.locator('#paper').fill('A method with input, encoder, memory, decoder and evaluation stages.');
  assert.equal(await page.locator('#model').inputValue(),'gemini-3-pro-image');
  assert.equal(await page.locator('#analyzeModel').inputValue(),'gpt-6.2-astra');
  await page.locator('#genBtn').click();
  await page.waitForSelector('#out img[data-step3-output="true"]',{timeout:45000});
  await page.waitForFunction(()=>!document.querySelector('#genBtn').disabled);
  assert.equal(await page.evaluate(()=>window.__ffExportState.reviewPending),true);
  assert.equal(await page.evaluate(()=>window.__ffExportState.reconPending),false);
  assert.equal(await page.locator('#exportConfirm').isDisabled(),true);
  assert.equal(chatBodies.length,1,'bitmap preview must not start reconstruction');
  // Step 3 bitmap download: <stem>-nosvg.zip holding <stem>-nosvg.png and <stem>-references.json.
  const dlImgPromise=page.waitForEvent('download');
  await page.locator('#dlImg').click();
  const dlImg=await dlImgPromise;
  const dlImgZip=readFileSync(await dlImg.path());
  const step3Record=zipRecord(dlImgZip);
  const bitmapStem=fileStem(step3Record.finishedAt);
  assert.match(bitmapStem,/^figure-forge-[a-z]{3}\d{2}-\d{4}$/);
  assert.ok(Date.parse(step3Record.finishedAt)>=Date.parse(step3Record.createdAt),'the stem uses the time the draft appeared');
  assert.equal(dlImg.suggestedFilename(),bitmapStem+'-nosvg.zip');
  assert.equal(step3Record.outputFile,bitmapStem+'-nosvg.png');
  assert.deepEqual(zipNames(dlImgZip),[bitmapStem+'-nosvg.png',bitmapStem+'-references.json']);
  await page.locator('#continueToStep4').click();
  assert.equal(await page.evaluate(()=>window.__ffExportState.reviewPending),false);
  assert.equal(await page.locator('#reconBtn').isEnabled(),true);
  assert.equal(chatBodies.length,1,'entering Step 4 must wait for manual reconstruction');
  await page.evaluate(()=>{
    const state=window.__ffExportState;
    state.svg='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 900"><rect id="panel" data-role="panel" data-editable="true" x="20" y="20" width="500" height="300" fill="#ffffff"/><text id="label" data-role="label" data-editable="true" x="40" y="60" font-size="24">Paper component</text><polygon id="arrowhead" data-editable="true" points="600,40 700,40 650,120" fill="#ff0000"/></svg>';
    state.scene=null;
    window.__ffRefreshExportCard();
  });
  // Five export buttons: All formats first and selected by default, then the four single formats.
  assert.deepEqual(await page.locator('#exportActions [data-export]').evaluateAll(b=>b.map(x=>x.dataset.export)),['all','svg','pptx','vsdx','drawio']);
  assert.equal(await page.locator('#exportActions [data-export="all"]').getAttribute('aria-pressed'),'true');
  assert.match(await page.locator('#exportActions [data-export="all"]').textContent(),/All/);
  const allPromise=page.waitForEvent('download');
  await page.locator('#exportConfirm').click();
  const allExport=await allPromise;
  const allZip=readFileSync(await allExport.path());
  const allRecord=zipRecord(allZip);
  assert.equal(allExport.suggestedFilename(),bitmapStem+'.zip');
  assert.equal(allRecord.outputKind,'step4-all');
  assert.deepEqual(zipNames(allZip),['svg','pptx','vsdx','drawio'].map(f=>bitmapStem+'.'+f).concat([bitmapStem+'-nosvg.png',bitmapStem+'-references.json']));
  assert.deepEqual(allRecord.outputFiles,['svg','pptx','vsdx','drawio'].map(f=>bitmapStem+'.'+f));
  assert.equal(allRecord.failedFormats,undefined);
  for(const f of ['pptx','vsdx']) assert.equal(zipEntry(allZip,bitmapStem+'.'+f).readUInt32LE(0),0x04034b50,f+' is a real OOXML package');
  assert.match(zipEntry(allZip,bitmapStem+'.drawio').toString(),/<mxfile/);
  // The polygon becomes a closed polyline, so PPTX no longer fails on it.
  const arrowhead=await page.evaluate(()=>window.__ffExportState.scene.nodes.find(n=>/650|600/.test(String(n.points||''))));
  assert.equal(arrowhead.type,'polyline');
  assert.equal(arrowhead.closed,true);
  assert.match(await page.locator('#exportStatus').textContent(),/All 4 formats are ready/);
  // One format failing leaves the others in the zip and names the failure in the status box.
  await page.evaluate(()=>{
    const state=window.__ffExportState;
    state.svg='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 900"><rect id="panel" data-role="panel" data-editable="true" x="20" y="20" width="500" height="300" fill="#ffffff"/><image id="crop" x="40" y="40" width="80" height="60" href="https://example.invalid/crop.png"/></svg>';
    state.scene=null;
    window.__ffRefreshExportCard();
  });
  const partialPromise=page.waitForEvent('download');
  await page.locator('#exportConfirm').click();
  const partialZip=readFileSync(await (await partialPromise).path());
  const partialRecord=zipRecord(partialZip);
  assert.deepEqual(partialRecord.outputFiles,[bitmapStem+'.svg',bitmapStem+'.drawio']);
  assert.deepEqual(partialRecord.failedFormats.map(f=>f.format),['pptx','vsdx']);
  assert.deepEqual(zipNames(partialZip),[bitmapStem+'.svg',bitmapStem+'.drawio',bitmapStem+'-nosvg.png',bitmapStem+'-references.json']);
  assert.match(await page.locator('#exportStatus').textContent(),/SVG, draw\.io ready.*Failed: PPTX.*VSDX/);
  await page.evaluate(()=>{
    const state=window.__ffExportState;
    state.svg='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 900"><rect id="panel" data-role="panel" data-editable="true" x="20" y="20" width="500" height="300" fill="#ffffff"/><text id="label" data-role="label" data-editable="true" x="40" y="60" font-size="24">Paper component</text></svg>';
    state.scene=null;
    window.__ffRefreshExportCard();
  });
  await page.locator('#exportActions [data-export="svg"]').click();
  const bitmapExportPromise=page.waitForEvent('download');
  await page.locator('#exportConfirm').click();
  const bitmapExport=await bitmapExportPromise;
  const bitmapZip=readFileSync(await bitmapExport.path());
  const bitmapRecord=zipRecord(bitmapZip);
  assert.equal(bitmapRecord.outputKind,'step4-svg');
  // Step 4 export: <stem>.zip holding <stem>.svg, the original bitmap as <stem>-nosvg.png, and <stem>-references.json.
  assert.equal(bitmapExport.suggestedFilename(),bitmapStem+'.zip');
  assert.equal(bitmapRecord.outputFile,bitmapStem+'.svg');
  assert.equal(bitmapRecord.sourceBitmapFile,bitmapStem+'-nosvg.png');
  assert.match(zipEntry(bitmapZip,bitmapRecord.outputFile).toString(),/<svg/);
  assert.deepEqual(zipEntry(bitmapZip,bitmapRecord.sourceBitmapFile),Buffer.from(imageBase64,'base64'));
  await page.locator('#exportActions [data-export="drawio"]').click();
  const bitmapDrawioPromise=page.waitForEvent('download');
  await page.locator('#exportConfirm').click();
  const bitmapDrawio=readFileSync(await (await bitmapDrawioPromise).path());
  const bitmapDrawioRecord=zipRecord(bitmapDrawio);
  assert.equal(bitmapDrawioRecord.outputKind,'step4-drawio');
  assert.equal(bitmapDrawioRecord.outputFile,bitmapStem+'.drawio');
  assert.equal(bitmapDrawioRecord.sourceBitmapFile,bitmapRecord.sourceBitmapFile);
  assert.deepEqual(zipEntry(bitmapDrawio,bitmapDrawioRecord.sourceBitmapFile),Buffer.from(imageBase64,'base64'));
  const jpegBase64=await page.evaluate(()=>{
    const canvas=document.createElement('canvas');canvas.width=24;canvas.height=16;
    canvas.getContext('2d').fillRect(0,0,24,16);
    const uri=canvas.toDataURL('image/jpeg',0.8);
    window.__ffLastGeneratedImage=uri;
    window.__ffStep3Bitmap=uri;
    window.__ffExportState.bitmap=uri;
    return uri.split(',')[1];
  });
  await page.locator('#exportActions [data-export="svg"]').click();
  const jpegExportPromise=page.waitForEvent('download');
  await page.locator('#exportConfirm').click();
  const jpegZip=readFileSync(await (await jpegExportPromise).path());
  const jpegRecord=zipRecord(jpegZip);
  assert.equal(jpegRecord.sourceBitmapFile,bitmapStem+'-nosvg.jpg');
  assert.deepEqual(zipEntry(jpegZip,jpegRecord.sourceBitmapFile),Buffer.from(jpegBase64,'base64'));
  const selected=await page.evaluate(()=>window.__selectedRefs());
  assert.equal(selected.length,10);
  assert.equal(new Set(selected).size,10);
  assert.equal(await page.locator('#refsStrip .refmini img').count(),10);
  assert.equal(chatBodies[0].model,'gpt-6.2-astra');
  assert.equal(chatBodies[0].max_completion_tokens,16000);
  assert.equal('max_tokens' in chatBodies[0],false);
  assert.equal('temperature' in chatBodies[0],false);
  assert.equal(chatBodies[0].messages[1].content.filter(x=>x.type==='image_url').length,10);
  assert.equal(geminiCalls.length,1);
  assert.equal(geminiCounts.length,1);
  assert.deepEqual(geminiCounts[0].body.contents,geminiCalls[0].body.contents);
  assert.equal(geminiCalls[0].headers['x-goog-api-key'],'mock-gemini-key');
  assert.equal('Authorization' in geminiCalls[0].headers,false);
  assert.equal(geminiCalls[0].body.contents[0].parts.filter(x=>x.inlineData).length,3);
  assert.match(JSON.stringify(geminiCalls[0].body),/Comic Sans MS/);
  assert.match(JSON.stringify(geminiCalls[0].body),/every visible word in the finished figure must be English/);
  assert.match(JSON.stringify(geminiCalls[0].body),/Do not add any figure-wide title banner or standalone title row/);
  assert.match(JSON.stringify(geminiCalls[0].body),/restrained cartoon illustration style/);
  assert.match(JSON.stringify(geminiCalls[0].body),/A method with input, encoder, memory, decoder and evaluation stages\./,'text pasted without a PDF reaches the generation request');
  const disclosure=await page.locator('#sentRefsSummary').textContent();
  for(const id of selected) assert.ok(disclosure.includes(id));
  assert.equal(await page.locator('#sentRefsPreview img').count(),3);
  assert.deepEqual(await page.locator('#sentRefsPreview b').allTextContents(),selected.slice(4,7),'bitmap uses the visual model selections');
  const stored=await page.evaluate(()=>Object.keys(localStorage).filter(key=>key.includes('key')));
  assert.deepEqual(stored,[]);
  assert.deepEqual(errors,[]);
  assert.ok(consoleMessages.every(message=>!message.includes('mock-openai-key')&&!message.includes('mock-gemini-key')));
  await page.waitForFunction(()=>!document.querySelector('#genBtn').disabled);
  await page.locator('#imageProvider').selectOption('step1');
  const paperBeforeRegenerate=await page.locator('#paper').inputValue();
  await page.locator('#regenerateDraft').click();
  await page.waitForFunction(()=>document.querySelector('#out img[data-step3-output="true"]') && !document.querySelector('#genBtn').disabled,{timeout:45000});
  assert.equal(await page.locator('#paper').inputValue(),paperBeforeRegenerate);
  assert.equal(chatBodies.length,2,'regeneration repeats reference analysis without reparsing the paper');
  const second=await page.evaluate(()=>window.__selectedRefs());
  assert.equal(second.length,10);
  assert.equal(new Set([...selected,...second]).size,20);
  assert.equal(openAIImages.length,1);
  assert.equal(openAIImages[0].authorization,'Bearer mock-openai-key');
  assert.match(openAIImages[0].contentType,/multipart\/form-data/);
  assert.ok(!openAIImages[0].body.includes('mock-gemini-key'));
  assert.match(openAIImages[0].body,/Comic Sans MS/);
  assert.match(openAIImages[0].body,/every visible word in the finished figure must be English/);
  assert.match(openAIImages[0].body,/Do not add any figure-wide title banner or standalone title row/);
  assert.match(openAIImages[0].body,/restrained cartoon illustration style/);
  assert.equal(geminiCalls.length,1);
  await page.locator('#imageProvider').selectOption('gemini');
  await page.locator('#geminiKey').fill('');
  await page.locator('#genBtn').click();
  assert.match(await page.locator('#genErr').textContent(),/Gemini API Key/);
  assert.equal(geminiCalls.length,1);
  await page.locator('#geminiKey').fill('mock-gemini-key');
  geminiStatus=401;
  await page.locator('#genBtn').click();
  await page.waitForFunction(()=>document.querySelector('#genErr')?.textContent.includes('HTTP 401'));
  assert.equal(geminiCalls.length,2);
  assert.ok(!(await page.locator('#genErr').textContent()).includes('mock-gemini-key'));
  geminiStatus=200;
  await page.locator('#passTabs button[data-pass="direct"]').click();
  await page.locator('#privateRefCount').selectOption('10');
  await page.locator('#model').selectOption('gemini-3-pro-image');
  await page.locator('#genBtn').click();
  await page.waitForFunction(()=>document.querySelector('#out img[data-step3-output="true"]') && !document.querySelector('#genBtn').disabled);
  assert.equal((await page.evaluate(()=>window.__selectedRefs())).length,10);
  assert.equal(geminiCalls[2].body.contents[0].parts.filter(x=>x.inlineData).length,3);
  assert.equal(await page.locator('#sentRefsPreview img').count(),3);
  assert.match(await page.locator('#sentRefsSummary').textContent(),/not run/);
  svgDraft=true;
  await page.locator('#passTabs button[data-pass="two"]').click();
  await page.locator('#modeTabs button[data-mode="svg"]').click();
  await page.locator('#provider').selectOption('oai');
  await page.locator('#genBtn').click();
  await page.waitForSelector('#out iframe',{timeout:45000});
  await page.waitForFunction(()=>!document.querySelector('#genBtn').disabled);
  assert.match(await page.locator('#out iframe').getAttribute('srcdoc'),/Comic Sans MS/);
  assert.match(JSON.stringify(chatBodies.at(-1)),/Never add a figure-wide title banner or standalone title row/);
  assert.equal(await page.evaluate(()=>window.__ffExportState.reviewPending),true);
  assert.equal(await page.locator('#exportConfirm').isDisabled(),true);
  const svgDownloadPromise=page.waitForEvent('download');
  await page.locator('#dlSvg').click();
  const svgDownload=await svgDownloadPromise;
  const svgZip=readFileSync(await svgDownload.path());
  const svgRecord=zipRecord(svgZip);
  assert.equal(svgRecord.outputKind,'step3-svg');
  const svgStem=fileStem(svgRecord.finishedAt);
  assert.equal(svgDownload.suggestedFilename(),svgStem+'-draft.zip');
  assert.equal(svgRecord.outputFile,svgStem+'-draft.svg');
  assert.equal(svgRecord.selectedReferenceIds.length,10);
  assert.equal(svgRecord.analysisReferenceIds.length,10);
  assert.equal(svgRecord.generationReferenceIds.length,4);
  assert.deepEqual(svgRecord.generationReferenceIds,svgRecord.analysisReferenceIds.slice(5,9),'SVG uses the visual model representatives');
  assert.match(zipEntry(svgZip,svgRecord.outputFile).toString(),/<svg/);
  const beforeSvgContinue=chatBodies.length;
  await page.locator('#continueToStep4').click();
  assert.equal(await page.evaluate(()=>window.__ffExportState.reviewPending),false);
  assert.equal(await page.locator('#exportFont').inputValue(),'Comic Sans MS');
  assert.equal((await page.evaluate(()=>window.__ffExportState.scene.nodes.find(n=>n.type==='text')?.fontFamily)).replaceAll('"',''),'Comic Sans MS');
  assert.equal(await page.locator('#exportConfirm').isEnabled(),true);
  assert.equal(chatBodies.length,beforeSvgContinue,'SVG continuation must not call another model');
  const exportPromise=page.waitForEvent('download');
  await page.locator('#exportConfirm').click();
  const exported=await exportPromise;
  const exportZip=readFileSync(await exported.path());
  const exportRecord=zipRecord(exportZip);
  // A new draft defaults to All formats: one <stem>.zip with the four files and the references record.
  assert.equal(exportRecord.outputKind,'step4-all');
  assert.equal(exported.suggestedFilename(),svgStem+'.zip');
  assert.equal(exportRecord.outputFile,svgStem+'.svg');
  assert.deepEqual(zipNames(exportZip),['svg','pptx','vsdx','drawio'].map(f=>svgStem+'.'+f).concat([svgStem+'-references.json']));
  assert.equal(exportRecord.sourceBitmapFile,undefined);
  assert.equal(exportRecord.draftId,svgRecord.draftId);
  assert.deepEqual(exportRecord.selectedReferenceIds,svgRecord.selectedReferenceIds);
  assert.match(zipEntry(exportZip,exportRecord.outputFile).toString(),/<svg/);
  for(const format of ['svg','drawio','pptx','vsdx']){
    await page.locator(`#exportActions [data-export="${format}"]`).click();
    const promise=page.waitForEvent('download');
    await page.locator('#exportConfirm').click();
    const file=await promise;
    const bytes=readFileSync(await file.path());
    const record=zipRecord(bytes);
    assert.equal(record.outputKind,'step4-'+format);
    assert.equal(file.suggestedFilename(),svgStem+'.zip');
    assert.equal(record.outputFile,svgStem+'.'+format);
    assert.equal(record.draftId,svgRecord.draftId);
    const output=zipEntry(bytes,record.outputFile);
    if(format==='drawio')assert.match(output.toString(),/<mxfile/);
    else if(format==='svg')assert.match(output.toString(),/<svg/);
    else assert.equal(output.readUInt32LE(0),0x04034b50);
  }
  // Step 4 records carry the same stem.
  const reconPromise=page.waitForEvent('download');
  await page.evaluate(()=>{window.__ffReconArchive={version:1,responses:[{status:'completed'}]};document.querySelector('#downloadReconResponse').click();});
  const recon=await reconPromise;
  assert.equal(recon.suggestedFilename(),svgStem+'-reconstruction.zip');
  assert.deepEqual(zipNames(readFileSync(await recon.path())),[svgStem+'-reconstruction.json',svgStem+'-references.json']);
  const validationPromise=page.waitForEvent('download');
  await page.evaluate(()=>{delete window.__ffReconArchive;window.__ffSavedWholeImage=window.__ffExportState.wholeImageResult;window.__ffExportState.wholeImageResult={accepted:true};document.querySelector('#downloadWholeImage').click();});
  const validation=await validationPromise;
  await page.evaluate(()=>{window.__ffExportState.wholeImageResult=window.__ffSavedWholeImage;});
  assert.equal(validation.suggestedFilename(),svgStem+'-validation.zip');
  assert.deepEqual(zipNames(readFileSync(await validation.path())),[svgStem+'-validation.json',svgStem+'-references.json']);
  const callsBeforeTooFew=chatBodies.length;
  await page.locator('#privateRefCount').selectOption('3');
  await page.locator('#refsPickPrivateBtn').click();
  const choices=page.locator('#privatePickerGrid button[data-id]');
  for(let i=0;i<3;i++)await choices.nth(i).click();
  await page.locator('#privatePickerConfirm').click();
  await page.locator('#genBtn').click();
  assert.match(await page.locator('#genErr').textContent(),/at least 4 references/);
  assert.equal(chatBodies.length,callsBeforeTooFew,'two-stage selection under four must not call a model');
  await page.locator('#privateRefCount').selectOption('10');
  const tenChoices=page.locator('#privatePickerGrid button[data-id]');
  for(let i=3;i<10;i++)await tenChoices.nth(i).click();
  await page.locator('#privatePickerConfirm').click();
  const manualAnalysisIds=await page.evaluate(()=>window.__selectedRefs());
  assert.equal(manualAnalysisIds.length,10);
  await page.locator('#modeTabs button[data-mode="image"]').click();
  await page.locator('#imageProvider').selectOption('gemini');
  await page.locator('#bitmapRefsPickBtn').click();
  for(const index of [1,4,9])await page.locator('#bitmapRefPickerGrid button[data-id]').nth(index).click();
  await page.locator('#bitmapRefPickerConfirm').click();
  const manualImageIds=[manualAnalysisIds[1],manualAnalysisIds[4],manualAnalysisIds[9]];
  assert.deepEqual(await page.evaluate(()=>window.__selectedRefs()),manualAnalysisIds,'selecting generation references does not alter the analysis set');
  assert.match(await page.locator('#bitmapRefsStatus').textContent(),new RegExp(manualImageIds[0]));
  const pastedMethod='My manually pasted method uses a private encoder and a novel query operator.';
  await page.locator('#paper').fill(pastedMethod);
  await page.locator('#genBtn').click();
  await page.waitForFunction(()=>document.querySelector('#out img[data-step3-output="true"]') && !document.querySelector('#genBtn').disabled,{timeout:45000});
  assert.equal(chatBodies.at(-1).messages[1].content.filter(x=>x.type==='image_url').length,10,'analysis sees all manually selected references');
  assert.deepEqual(await page.locator('#sentRefsPreview b').allTextContents(),manualImageIds,'manual generation selection overrides model-chosen IDs');
  assert.match(JSON.stringify(geminiCalls.at(-1).body),/My manually pasted method uses a private encoder and a novel query operator/);
  const actualImageData=geminiCalls.at(-1).body.contents[0].parts.filter(part=>part.inlineData).map(part=>part.inlineData.data);
  const expectedImageData=(await page.evaluate(ids=>window.__refDataURIs(ids),manualImageIds)).map(uri=>uri.split(',')[1]);
  assert.equal(actualImageData.length,3);
  assert.ok(actualImageData.every((data,index)=>data===expectedImageData[index]),'Gemini receives the exact three resized images chosen in the picker');
  assert.deepEqual((await page.evaluate(()=>window.__ffExportState.provenance)).generationReferenceIds,manualImageIds);
  // The references record names the Step 1 text mode; pasted text without a PDF parse has none.
  const textModeRecord=await page.evaluate(()=>window.__ffExportState.provenance);
  assert.ok('figureTextMode' in textModeRecord);
  assert.equal(textModeRecord.figureTextMode,null);
  await page.locator(`#refsStrip .x[data-id="${manualImageIds[0]}"]`).click();
  assert.match(await page.locator('#bitmapRefsStatus').textContent(),/model chooses up to 3/,'changing the analysis set clears the manual generation selection');
  await page.locator('#refsAutoBtn').click();
  assert.deepEqual(await page.evaluate(()=>window.__selectedRefs()),[]);
  await page.locator('#bitmapRefsPickBtn').click();
  const autoAnalysisIds=await page.evaluate(()=>window.__selectedRefs());
  assert.equal(autoAnalysisIds.length,10,'opening the generation picker draws the default analysis set');
  for(const index of [0,2,8])await page.locator('#bitmapRefPickerGrid button[data-id]').nth(index).click();
  await page.locator('#bitmapRefPickerConfirm').click();
  const autoImageIds=[autoAnalysisIds[0],autoAnalysisIds[2],autoAnalysisIds[8]];
  assert.match(await page.locator('#privateRefStatus').textContent(),/fixed to preserve/);
  await page.locator('#genBtn').click();
  await page.waitForFunction(()=>document.querySelector('#out img[data-step3-output="true"]') && !document.querySelector('#genBtn').disabled,{timeout:45000});
  assert.deepEqual(await page.evaluate(()=>window.__selectedRefs()),autoAnalysisIds,'generation keeps the analysis set chosen before the manual three');
  assert.deepEqual(await page.locator('#sentRefsPreview b').allTextContents(),autoImageIds);
  assert.equal(chatBodies.at(-1).messages[1].content.filter(x=>x.type==='image_url').length,10);
  await page.locator('#bitmapRefsAutoBtn').click();
  assert.deepEqual(await page.evaluate(()=>window.__selectedRefs()),[],'returning to automatic model selection releases the frozen automatic draw');
  const overlongSvg=await page.evaluate(()=>{
    window.__ffRenderSVG(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 900"><text x="20" y="40">${'A'.repeat(1301)}</text></svg>`,false,[],false);
    return document.querySelector('#out .hint').textContent;
  });
  assert.match(overlongSvg,/1,301.*target 1,300.*above target/);
  const manifest=await (await fetch(origin+'/_local/paperbananabench/manifest.json')).json();
  const configuredIds=manifest.figures.slice(0,10).map(figure=>figure.id);
  await page.unroute(defaultSelectionURL);
  await page.route(defaultSelectionURL,route=>route.fulfill({json:{ids:configuredIds}}));
  await page.reload({waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>document.querySelector('#refsStrip .refmini'));
  assert.deepEqual(await page.locator('#refsStrip .x').evaluateAll(buttons=>buttons.map(button=>button.dataset.id)),configuredIds,'a local-only configuration selects ten references on page entry');
  assert.match(await page.locator('#privateRefStatus').textContent(),/fixed/);
  console.log('PASS browser: pasted paper text, manual 10-image analysis and exact 3-image bitmap routing, SVG/bitmap review gate, regeneration, private rotation, dual providers and errors');
}finally{
  await browser.close();
  await new Promise(resolve=>server.close(resolve));
  rmSync(keyFolder,{recursive:true,force:true});
}
