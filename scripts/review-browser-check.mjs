// Optional development check for the LLM review dialog. It needs a Chromium/Edge started with
// --remote-debugging-port=9337 (or RESEARCHSCAPE_CDP_URL) and uses only a disposable fixture:
// 1,220 fictional candidates, a temporary state folder and a stand-in for the metadata providers.
// It never reads personal data and never opens a logged-in browser profile.
import fs from 'node:fs/promises';
import assert from 'node:assert/strict';
import os from 'node:os';
import zlib from 'node:zlib';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {exportConversations,reviewStore,orphanDoi,orphanTitle} from '../test/fixtures/review-candidates.mjs';

const endpoint=process.env.RESEARCHSCAPE_CDP_URL||'http://127.0.0.1:9337',root=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const shots=process.env.RESEARCHSCAPE_SCREENSHOT_DIR||path.join(root,'.local');
const temp=await fs.mkdtemp(path.join(os.tmpdir(),'researchscape-review-browser-')),data=path.join(temp,'data'),state=path.join(temp,'state');
await fs.mkdir(data);await fs.mkdir(state);await fs.mkdir(shots,{recursive:true});
await fs.writeFile(path.join(data,'conversations.json'),JSON.stringify(exportConversations()));
await fs.writeFile(path.join(state,'bibliography.json'),JSON.stringify(reviewStore()));
const proposedIds=[0,4,8,12],preload=path.join(temp,'provider-fixture.mjs');
await fs.writeFile(preload,`
  const works=${JSON.stringify(Object.fromEntries(proposedIds.slice(0,3).map(i=>[orphanDoi(i),{DOI:orphanDoi(i),title:[orphanTitle(i)],author:[{given:'Fixture',family:'Author'}],published:{'date-parts':[[2024]]}}])))};
  globalThis.fetch=async input=>{
    const url=new URL(input);if(url.hostname!=='api.crossref.org'||!url.pathname.startsWith('/works/'))throw new Error('Unexpected provider request in fixture');
    const work=works[decodeURIComponent(url.pathname.slice(7))];
    return new Response(JSON.stringify(work?{message:work}:{}),{status:work?200:404,headers:{'Content-Type':'application/json'}});
  };
`);
const child=spawn(process.execPath,['--import',pathToFileURL(preload).href,path.join(root,'server.mjs')],{env:{...process.env,PORT:'0',RESEARCHSCAPE_DATA_DIR:data,RESEARCHSCAPE_STATE_DIR:state},stdio:['ignore','pipe','pipe']});
let logs='';child.stderr.on('data',d=>logs+=d);
let target,ws;
try{
  const base=await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('fixture startup timeout '+logs)),20000);child.stdout.on('data',d=>{logs+=d;const m=/ready at (http:\/\/127\.0\.0\.1:\d+)/.exec(logs);if(m){clearTimeout(timer);resolve(m[1]);}});child.on('error',reject);});
  target=await(await fetch(endpoint+'/json/new?about:blank',{method:'PUT'})).json();
  ws=new WebSocket(target.webSocketDebuggerUrl);await new Promise((resolve,reject)=>{ws.onopen=resolve;ws.onerror=reject;});
  let serial=0;const pending=new Map(),errors=[],requests=[],dialogs=[],approvals=[];
  const call=(method,params={})=>new Promise((resolve,reject)=>{const id=++serial;pending.set(id,{resolve,reject});ws.send(JSON.stringify({id,method,params}));});
  ws.onmessage=event=>{
    const message=JSON.parse(event.data);
    if(message.id){const p=pending.get(message.id);if(!p)return;pending.delete(message.id);message.error?p.reject(new Error(JSON.stringify(message.error))):p.resolve(message.result);}
    if(message.method==='Runtime.exceptionThrown')errors.push(message.params.exceptionDetails.text+': '+(message.params.exceptionDetails.exception?.description||''));
    if(message.method==='Network.requestWillBeSent')requests.push(message.params.request.url);
    if(message.method==='Network.requestWillBeSent'&&message.params.request.url.endsWith('/review/queue/apply'))approvals.push(JSON.parse(message.params.request.postData));
    // The final approval asks once more before writing; the check answers like a person who agrees.
    if(message.method==='Page.javascriptDialogOpening'){dialogs.push(message.params.message);call('Page.handleJavaScriptDialog',{accept:true});}
  };
  const run=async expression=>{const r=await call('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw new Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value;};
  const until=async(expression,label=expression)=>{for(let i=0;i<300;i++){if(await run(expression))return;await new Promise(r=>setTimeout(r,100));}throw new Error('Timed out waiting for '+label+' · '+await run('document.querySelector("#bibImportStatus")?.textContent+" | "+document.querySelector("#bibReviewPreview")?.textContent.slice(0,300)'));};
  // One rendered pixel from a 1×1 PNG: the bytes after the scanline filter byte are its RGB(A).
  const pixel=async(x,y)=>{
    const png=Buffer.from((await call('Page.captureScreenshot',{format:'png',clip:{x,y,width:1,height:1,scale:1}})).data,'base64'),idat=[];
    for(let at=8;at<png.length;){const length=png.readUInt32BE(at);if(png.toString('ascii',at+4,at+8)==='IDAT')idat.push(png.subarray(at+8,at+8+length));at+=12+length;}
    return [...zlib.inflateSync(Buffer.concat(idat)).subarray(1,4)];
  };
  const shot=async name=>{const {data:image}=await call('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});await fs.writeFile(path.join(shots,name),Buffer.from(image,'base64'));};
  const visible=selector=>run(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});return !!e&&e.checkVisibility();})()`);
  const text=selector=>run(`document.querySelector(${JSON.stringify(selector)})?.textContent||''`);
  const chooseFiles=async files=>{const {root:doc}=await call('DOM.getDocument'),{nodeId}=await call('DOM.querySelector',{nodeId:doc.nodeId,selector:'#bibReviewFile'});await call('DOM.setFileInputFiles',{nodeId,files});};

  await call('Page.enable');await call('Runtime.enable');await call('Network.enable');await call('DOM.enable');
  await call('Emulation.setDeviceMetricsOverride',{width:1440,height:1000,deviceScaleFactor:1,mobile:false});
  await call('Page.navigate',{url:base+'/'});
  await until('document.querySelector("#statPapers")?.textContent==="1,220"','overview');
  await run('document.querySelector("#bibliographyOpen").click()');
  await until('document.querySelector("#bibBundleInfo").textContent.includes("1,220건")','bundle totals');

  // ---- unified queue, with no separate candidate section or per-row buttons ----
  const change=(id,value)=>run(`(()=>{const e=document.querySelector(${JSON.stringify('#'+id)});e.value=${JSON.stringify(value)};e.dispatchEvent(new Event('change'));})()`);
  assert.equal(await run('document.querySelector("[data-review-view=first]").getAttribute("aria-pressed")'), 'true');
  assert.equal(await run('document.querySelector("#bibReviewFilters").open'),false);
  assert.equal(await visible('#bibBulkAction'),true,'bulk options are visible with filters closed');
  assert.equal(await visible('#bibSelectFiltered.button'),true,'select all uses the shared button style');
  await change('bibQueueStatus','pending');
  await until('document.querySelectorAll(".bib-row").length===50','initial unified queue');
  assert.equal(await run('document.querySelectorAll("#bibQueueEvidence option").length'),12,'all ten types, all and missing evidence');
  assert.equal(await run('document.querySelectorAll("#bibEvidenceGuide li").length'),10);
  assert.equal(await run('!!document.querySelector("#bibQueue")'),false);
  assert.equal(await run('document.querySelector("#bibAdvanced").open'),false);
  assert.equal(await run('document.querySelectorAll(".bib-row button:not([data-review-conversations])").length'),0);
  assert.equal(await run('document.querySelectorAll("[data-review-conversations]").length'),50,'one conversation button per real candidate');
  assert.ok(await run('[...document.querySelectorAll("[data-review-choice]")].every(s=>new Set([...s.options].map(o=>o.text)).size===s.options.length)'),'each action appears once regardless of the number of records');
  assert.equal(await run('document.querySelectorAll(".bib-row-details[open]").length'),0,'long review evidence is collapsed');
  assert.ok(await run('document.querySelector("[data-review-view]").classList.contains("tab")'),'review reuses the main tabs');
  assert.ok(await run('!document.querySelector(".bib-candidate-meta")'),'candidate IDs stay out of row headers');
  assert.ok((await text('#bibBundleInfo')).includes('파일 1개'));
  const href=await run('document.querySelector("#bibBundleDownload").href'),bundle=await(await fetch(href)).json();assert.equal(bundle.total,1220);
  const proposed=new Map(proposedIds.map(i=>['name:orph'+i+'lab',i])),evidence=[{type:'explicit-alias-expansion',detail:'Fixture evidence for the browser check.'}];
  const decisions=bundle.items.map(item=>proposed.has(item.candidateId)?{candidateId:item.candidateId,decision:'propose',recordId:null,proposal:{doi:orphanDoi(proposed.get(item.candidateId))},evidence,needsManualReview:false}:item.candidates.length?{candidateId:item.candidateId,decision:'match',recordId:item.candidates[0].recordId,evidence,needsManualReview:false}:{candidateId:item.candidateId,decision:Number(/\d+/.exec(item.title)[0])%2?'separate':'defer',recordId:null,evidence,needsManualReview:false});
  decisions.sort((a,b)=>(b.decision==='propose')-(a.decision==='propose'));decisions.push(structuredClone(decisions[0]),{candidateId:'name:never-seen',decision:'separate',recordId:null,evidence,needsManualReview:false});
  const half=Math.floor(decisions.length/2),files=[path.join(temp,'result-part-1.json'),path.join(temp,'result-part-2.json')];
  await fs.writeFile(files[0],JSON.stringify({schemaVersion:2,snapshot:bundle.snapshot,decisions:decisions.slice(0,half)}));await fs.writeFile(files[1],JSON.stringify({schemaVersion:2,snapshot:bundle.snapshot,decisions:decisions.slice(half)}));
  await chooseFiles(files);await until('document.querySelector("#bibImportStatus strong")?.textContent.includes("가져온 JSON 1,222건")','validation finished');
  const imports=await(await fetch(base+'/api/bibliography/review/import')).json(),importId=imports.imports[0].id;
  const queue=await(await fetch(base+'/api/bibliography/review/queue?'+new URLSearchParams({importId,status:'all'}))).json();
  assert.equal(queue.counts.ready,913);assert.equal(queue.counts['needs-manual-review'],1);assert.equal(queue.counts.error,1);assert.equal(queue.total,1221,'duplicate import rows appear once');
  assert.equal(await run('document.querySelectorAll("[data-review-approve]:checked").length'),0);
  assert.equal(await fs.readFile(path.join(state,'bibliography-decisions.json'),'utf8').catch(()=>null),null);
  const priority=await(await fetch(base+'/api/bibliography/review/queue?'+new URLSearchParams({importId,lane:'first',sort:'priority'}))).json();
  const verified=await(await fetch(base+'/api/bibliography/review/queue?'+new URLSearchParams({importId,lane:'verified',ids:'selectable'}))).json();
  assert.ok(priority.total>0);
  assert.equal(priority.priorityCounts.verified,verified.selections.length);
  assert.ok(priority.rows.every((r,i,rows)=>r.priorityGroup!=='later'&&(!i||rows[i-1].priorityOrder<=r.priorityOrder)));
  await run('document.querySelector("[data-review-view=first]").click()');
  await until('document.querySelector("[data-review-view=first]").getAttribute("aria-pressed")==="true"&&!document.querySelector("#bibReviewPreview").inert&&document.querySelector(".bib-row[data-review-priority=verified], .bib-row[data-review-priority=quick]")','priority review');
  if(verified.total){
    await run('document.querySelector("#bibSelectVerified").click()');
    await until(`document.querySelector("#bibReviewApply").textContent.includes(${JSON.stringify(verified.total.toLocaleString('en-US')+'건')})`,'select verified only');
    assert.equal(await run('document.querySelectorAll(".bib-row:not([data-review-priority=verified]) [data-review-approve]:checked").length'),0);
    await run('document.querySelector("#bibClearSelected").click()');
  }
  await shot('review-priority.png');
  assert.ok(await run(`(()=>{
    const fetch=window.fetch;
    window.fetch=(url,...options)=>{
      if(!String(url).includes('lane=later'))return fetch(url,...options);
      window.fetch=fetch;
      return Promise.reject(new Error('Fixture queue unavailable'));
    };
    const tab=document.querySelector("[data-review-view=later]");
    tab.click();
    return tab.getAttribute('aria-pressed')==='true'&&document.querySelector('#bibReviewPreview').inert
      &&document.querySelector('#bibQueueProgress').textContent.includes('불러오는 중');
  })()`),'switching lists shows loading and highlights the requested tab immediately');
  await until('document.querySelector("#bibQueueRetry")&&!document.querySelector("#bibQueueRetry").disabled','failed queue load is retryable');
  assert.equal(await visible('#bibQueueProgress'),false,'loading clears after a failed request');
  await run('document.querySelector("#bibQueueRetry").click()');
  await until('document.querySelector(".bib-row")&&!document.querySelector("#bibReviewPreview").inert','later review retry');
  assert.equal(await run('document.querySelectorAll(".bib-row[data-review-priority=verified], .bib-row[data-review-priority=quick]").length'),0);
  assert.deepEqual(await run('[...document.querySelector("#bibQueueStatus").options].map(o=>o.textContent)'),['미처리 전체','바로 승인 가능','확인 필요','처리 완료','오류','전체']);
  await change('bibQueueStatus','approvable');await until('document.querySelectorAll(".bib-row[data-readiness=approvable]").length>0','approval-ready filter');assert.equal(await run('document.querySelectorAll(".bib-row:not([data-readiness=approvable])").length'),0);
  await change('bibQueueStatus','needs-confirmation');await change('bibQueueIssue','no-candidate');await until('document.querySelectorAll(".bib-row").length>0&&[...document.querySelectorAll(".bib-row")].every(e=>e.dataset.readiness==="needs-confirmation")','confirmation issue filter');
  assert.match(await run('document.querySelector("#bibQueueIssue").selectedOptions[0].textContent'),/^연결할 공식 논문 후보 없음/);
  assert.match(await text('#bibIssueHelp'),/현재 선택할 수 있는 공식 논문이 없습니다/);
  const missing=await(await fetch(base+'/api/bibliography/review/queue?'+new URLSearchParams({importId,status:'needs-confirmation',issue:'no-candidate'}))).json();assert.ok(missing.total>0);assert.ok(missing.rows.every(r=>r.primaryIssue==='no-candidate'));
  assert.equal(Object.values(missing.issueCounts).reduce((sum,n)=>sum+n,0),missing.readinessCounts['needs-confirmation']);
  await change('bibQueueIssue','');
  await change('bibQueueStatus','error');await until('document.querySelectorAll(".bib-row[data-status=error]").length===1','error filter');
  await shot('review-error.png');
  await change('bibQueueStatus','pending');await run('document.querySelector("#bibQueueSearch").value="Vela";document.querySelector("#bibQueueSearch").dispatchEvent(new Event("input"))');await until('document.querySelector("#bibQueueSummary").textContent.includes("현재 필터 600건")','search candidates');
  await run('document.querySelector("[data-review-approve]").click()');assert.equal(await text('#bibReviewApply'),'선택한 1건 최종 승인·적용');
  assert.ok(await run('(()=>{const b=document.querySelector("#bibSelectFiltered");b.click();return b.disabled&&b.textContent==="선택 중…";})()'),'bulk selection reports its pending state immediately');
  await until('document.querySelector("#bibReviewApply").textContent==="선택한 600건 최종 승인·적용"','select entire filter');
  await run('document.querySelector("#bibBulkAction [value=dismiss]").click()');
  assert.equal(await text('#bibSelectedCount'),'후보 제외 600건','visible bulk options update the approval summary');
  await run('document.querySelector("#bibBulkAction [value=row]").click()');
  await run('(()=>{const s=document.querySelector("[data-review-choice]");s.value="";s.dispatchEvent(new Event("change",{bubbles:true}));})()');assert.equal(await text('#bibReviewApply'),'선택한 599건 최종 승인·적용');
  assert.ok((await text('#bibSelectedCount')).includes('1건은 동작·대상 선택이 필요'));
  await run('document.querySelector("[data-review-conversations]").click()');await until('document.querySelector("#bibContextDialog").open&&document.querySelectorAll("#bibContextMentions .mention").length>0','conversation preview');
  await run('document.querySelector("[data-review-context]").click()');await until('document.querySelectorAll("#bibContextDialog .context-message.target").length>0','surrounding conversation');
  await run('document.querySelector("#bibContextClose").click()');assert.equal(await text('#bibReviewApply'),'선택한 599건 최종 승인·적용','conversation inspection preserves approval choices');
  await run('document.querySelector("#bibReviewViews").scrollIntoView({block:"start"})');await shot('review-selected.png');
  // A delayed search request must not clear choices made on its rendered results.
  await new Promise(resolve=>setTimeout(resolve,300));
  assert.equal(await run('document.querySelector("#bibReviewApply").disabled'),false,await text('#bibSelectedCount'));
  assert.ok(await run('(()=>{const b=document.querySelector("#bibReviewApply");b.click();b.click();return b.disabled&&b.getAttribute("aria-busy")==="true"&&b.textContent==="승인 내용 저장 중…";})()'),'approval reports saving and disables repeat clicks');
  for(let i=0;!approvals.length&&i<100;i++)await new Promise(r=>setTimeout(r,25));
  assert.equal(approvals[0]?.selections?.length,599);assert.deepEqual(approvals[0].selections.filter(s=>!['match','separate','dismiss'].includes(s.action)||typeof s.candidateId!=='string'||typeof s.token!=='string'||s.action==='match'&&typeof s.recordId!=='string'),[]);
  await until('document.querySelector("#bibImportStatus")?.textContent.includes("적용 599건")','explicit approval');
  await until('document.querySelector("#bibReviewApply").getAttribute("aria-busy")==="false"','saving indicator clears');
  assert.equal(approvals.length,1);
  assert.equal(dialogs.length,0,'the single final approval button replaces an extra confirmation dialog');
  // The confirmation toast is drawn above the open modal dialog, not behind it.
  await until('!document.querySelector("#toast").hidden','approval toast');
  assert.equal(await run('document.querySelector("#toast").textContent'),'승인한 서지 검토를 저장했습니다.');
  // Everything outside a modal dialog is inert, so hit-testing cannot show what is drawn on top.
  // Read the rendered pixel in the toast's padding instead: the toast colour only if it is in front.
  assert.ok(await run('document.querySelector("#bibliographyDialog").open'));
  const [x,y]=await run('(()=>{const r=document.querySelector("#toast").getBoundingClientRect();return [r.left+scrollX+10,r.top+scrollY+6];})()'),[red,green,blue]=await pixel(x,y);
  assert.ok(Math.abs(red-0x31)<=3&&Math.abs(green-0x4f)<=3&&Math.abs(blue-0x39)<=3,`toast is drawn above the bibliography dialog (pixel ${red},${green},${blue})`);
  await shot('review-toast.png');
  assert.equal(Object.keys(JSON.parse(await fs.readFile(path.join(state,'bibliography-decisions.json'),'utf8'))).length,599);
  await until('document.querySelector("#bibBundleInfo").textContent.includes("621건")','remaining candidates');
  await change('bibQueueStatus','completed');await until('document.querySelector("#bibQueueSummary").textContent.includes("현재 필터 599건")','completed group');
  assert.equal(await run(`document.querySelectorAll("[data-review-choice] option[value='match']").length`),0,'completed approvals can only be explicitly merged, not overwritten by ordinary actions');
  await chooseFiles(files);await until('document.querySelector("#bibReviewNotices").textContent.includes("이미 가져온 JSON")','reopen duplicate');
  assert.equal((await(await fetch(base+'/api/bibliography/review/import')).json()).imports.length,1);
  await run('document.querySelector("#bibAdvanced").open=true');await change('bibBatchSize','50');assert.ok((await run('document.querySelector("#bibBundleDownload").href')).includes('batchSize=50'));
  await run('document.querySelector("#bibReviewInput").value="{\\"schemaVersion\\":2}";document.querySelector("#bibReviewPaste").click()');await until('document.querySelector("#bibImportStatus").textContent.includes("decisions 배열")','invalid paste');
  await call('Page.reload');await until('!!document.querySelector("#bibliographyOpen")','reload');await run('document.querySelector("#bibliographyOpen").click()');await until('document.querySelector("#bibImportStatus")?.textContent.includes("적용 599건")','restore pending manual rows');
  await call('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
  assert.ok(await run('(()=>{const d=document.querySelector("#bibliographyDialog");return d.scrollWidth<=d.clientWidth+1;})()'),'phone dialog has no horizontal overflow');
  await run('document.querySelector("#bibReviewViews").scrollIntoView({block:"start"})');await shot('review-mobile.png');
  assert.deepEqual(errors,[]);assert.deepEqual(requests.filter(u=>{const parsed=new URL(u);return ['http:','https:'].includes(parsed.protocol)&&parsed.origin!==new URL(base).origin;}),[]);
  console.log('Passed: priority review, readiness filters, conversation/context preview, 599 explicit approvals, preservation, reload and mobile layout.');

}finally{
  ws?.close();if(target)await fetch(endpoint+'/json/close/'+target.id).catch(()=>{});
  if(child.exitCode===null){const done=once(child,'exit');child.kill();await done;}
  const resolved=path.resolve(temp);assert.ok(resolved.startsWith(path.resolve(os.tmpdir())+path.sep)&&path.basename(resolved).startsWith('researchscape-review-browser-'));
  await fs.rm(resolved,{recursive:true,force:true});
}
