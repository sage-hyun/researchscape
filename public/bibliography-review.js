/* One review workspace for provider candidates and LLM suggestions. No LLM calls. */
(()=>{
  const route='/api/bibliography/review/import',workspace='/api/bibliography/review/queue',PAGE=50,MAX_UPLOAD=16*1024*1024;
  const statuses={pending:'미처리 전체',approvable:'바로 승인 가능','needs-confirmation':'확인 필요',completed:'처리 완료',error:'오류',all:'전체'};
  const viewLabels={first:'우선 검토',later:'추가 검토',completed:'처리 완료'};
  const issueCopy={
    blocked:{label:'서지정보 충돌 또는 조회 실패',detail:'공식 정보를 찾거나 확인하지 못했거나, 제목·DOI·arXiv ID가 서로 맞지 않습니다.'},
    'no-candidate':{label:'연결할 공식 논문 후보 없음',detail:'현재 선택할 수 있는 공식 논문이 없습니다. 서지정보를 더 찾아보거나 연결 없이 유지할 수 있습니다.'},
    target:{label:'대상이나 처리 방법 고르기',detail:'공식 후보가 여럿이거나 처리 방법이 정해지지 않았습니다. 연결·통합할 대상이나 별도 유지·제외를 고르세요.'},
    identity:{label:'같은 논문인지 확인',detail:'대화의 약칭이나 제목과 공식 논문을 같은 논문으로 볼 근거가 부족합니다. 공식 제목과 언급된 대화를 확인하세요.'},
    stale:{label:'이전 검토 결과 다시 확인',detail:'내보낸 검토 파일과 현재 후보·서지정보에 차이가 있습니다. 지금 표시되는 후보와 근거를 확인하세요.'},
    duplicate:{label:'기존 논문과의 관계 확인',detail:'라이브러리의 다른 항목과 비교한 기록이 있습니다. 같은 논문, 다른 버전, 다른 논문, 판단 보류가 모두 포함됩니다.'},
    version:{label:'같은 연구의 다른 버전인지 확인',detail:'프리프린트와 출판본처럼 같은 연구의 다른 버전일 수 있습니다. 각 항목의 제목과 식별자를 비교하세요.'}
  };
  let totals={withCandidates:0,withoutCandidates:0},job=null,queue=null,offset=0,selected=new Map(),choices=new Map(),mergeQueries=new Map(),working='',restore=true,timer=null,searchTimer=null,version=0,confirmed=false,notice='',failure='';
  const selection=s=>({...s,action:s.action||'',recordId:s.recordId||null});
  let reviewView='first',legacyQueue=false,loading=false,selecting='',pageButton='';
  const bulkModes=$('#bibBulkAction');
  const resetBulkMode=()=>{bulkModes.querySelector('[value="row"]').checked=true;};
  const workingLabels={upload:'검토 파일 가져오는 중…',apply:'승인 내용 저장 중…',stop:'검증 중단 중…',resume:'다시 검증하는 중…',discard:'미리보기 닫는 중…'};
  const filters=()=>{
    const sort=$('#bibQueueSort').value;
    return {status:$('#bibQueueStatus').value,lane:['first','later'].includes(reviewView)?reviewView:'',issue:$('#bibQueueIssue').value,evidence:$('#bibQueueEvidence').value,sort:legacyQueue&&sort==='priority'?'evidence':sort,search:$('#bibQueueSearch').value};
  };
  function bundleLink(){const size=Number($('#bibBatchSize').value),total=totals.withCandidates+totals.withoutCandidates;$('#bibBundleDownload').href=appUrl('/api/bibliography/export?'+new URLSearchParams({format:'bundle',batchSize:size}));$('#bibBundleInfo').textContent=`미연결 후보 ${num(total)}건 · 파일 1개 · 개인 대화 제외`;}
  function exportLink(){const group=$('#bibExportGroup').value,limit=Number($('#bibExportSize').value),total=totals[group==='with-candidates'?'withCandidates':'withoutCandidates'],pages=Math.max(1,Math.ceil(total/limit)),page=Math.max(1,Math.min(pages,Number($('#bibExportPage').value)||1));$('#bibExportPage').max=pages;$('#bibExportPage').value=page;$('#bibCompactDownload').href=appUrl('/api/bibliography/export?'+new URLSearchParams({format:'compact',group,limit,offset:(page-1)*limit}));$('#bibExportInfo').textContent=`${num(total)}건 · ${page} / ${pages}묶음`;}
  function refresh(data){
    totals=data.reviewTotals||totals;bundleLink();exportLink();const d=data.diagnostics||{};
    $('#bibAliasDiagnostics').innerHTML='<summary>Curated alias 적용 진단</summary>'+(d.curatedAliases||[]).map(a=>`<p><strong>${esc(a.alias)}</strong> · ${esc(a.lookupStatus)} → ${esc(a.identityStatus)} → ${esc(a.applicationStatus)}<br><small>${a.appliedCandidateIds.length} / ${a.candidateIds.length}개 적용 · ${esc(a.reasons.join(', '))}</small></p>`).join('');
    const versions=d.workVersions||[];
    $('#bibWorkVersions').innerHTML=`<summary>Work·Version 관계 제안 ${num(versions.length)}건 · 자동 병합 안 함</summary><p>같은 제목·저자의 arXiv와 출판본 관계를 확인하세요. 저자 정보가 없으면 근거 부족으로 표시합니다. 식별자는 분리된 채 유지됩니다.</p>`+versions.slice(0,60).map(v=>`<article class="bib-review"><strong>${esc(v.title)}</strong><p>${v.reason==='possible-work-versions'?'제목·저자 일치 · 동일 Work의 다른 Version인지 확인':'제목 일치 · 저자 정보 부족으로 수동 확인 필요'}</p>${v.versions.map(r=>`<p>${esc(r.recordId)} · ${esc(r.year||'연도 미상')}<br><small>${esc(r.authors.join(', ')||'저자 정보 없음')}</small></p>`).join('')}</article>`).join('');
    if(restore&&!job&&!working&&data.reviewImport){restore=false;job={id:data.reviewImport.id};}
    if(!working&&!loading&&!selecting)reload(!queue);
  }
  function query(extra={}){return workspace+'?'+new URLSearchParams({...filters(),...(job?{importId:job.id}:{}),offset,limit:PAGE,...extra});}
  async function reload(foreground=true){
    clearTimeout(timer);const current=++version;
    if(foreground){loading=true;failure='';renderActivity();}
    try{
      if(job){const data=await api(route+'?'+new URLSearchParams({id:job.id,limit:1}));if(current!==version)return;job=data;}
      let data;
      try{data=await api(query());}
      catch(e){
        if(current!==version)return;
        if(e.code!=='INVALID_SORT'||$('#bibQueueSort').value!=='priority'||legacyQueue)throw e;
        legacyQueue=true;
        data=await api(query());
      }
      if(current!==version)return;
      if(offset&&offset>=data.total){offset=data.total?Math.floor((data.total-1)/PAGE)*PAGE:0;return reload(foreground);}
      queue=data;
      if(queue.running)timer=setTimeout(()=>reload(false),1200);
    }catch(e){
      if(current!==version)return;
      if(e.code==='IMPORT_NOT_FOUND'){job=null;selected.clear();return reload(foreground);}
      failure=e.message;
      if(foreground)queue=null;
    }finally{
      if(current===version){loading=false;pageButton='';render();}
    }
  }
  async function upload(text,fileName){
    if(working)return;working='upload';failure='';notice='';renderActivity();
    try{const body=typeof text==='function'?await text():text;const result=await api(route+'?'+new URLSearchParams({filename:fileName}),{method:'POST',body});job=result.job;selected.clear();choices.clear();resetBulkMode();confirmed=false;restore=false;offset=0;notice=result.duplicate?'이미 가져온 JSON의 검토 상태를 열었습니다.':'';await reload(false);}
    catch(e){failure=e.message;}
    finally{working='';render();}
    $(failure?'#bibReviewNotices':'#bibReviewViews').scrollIntoView({block:'nearest'});
  }
  function readFiles(files){
    if(!files.length)return;if(files.reduce((n,f)=>n+f.size,0)>MAX_UPLOAD){failure='검토 JSON은 합쳐서 16MB 이하로 가져와주세요.';render();return;}
    return upload(async()=>{
      const texts=await Promise.all(files.map(f=>f.text())),documents=[];
      for(const [i,text]of texts.entries()){try{documents.push(JSON.parse(text));}catch{throw new Error(`${files[i].name}: 올바른 JSON이 아닙니다.`);}}
      return files.length===1?texts[0]:JSON.stringify(documents.flat());
    },files.length===1?files[0].name:`${files[0].name} 외 ${files.length-1}개`);
  }
  async function control(action){
    if(!job||working)return;working=action;failure='';renderActivity();
    try{await post(route+'/'+action,{importId:job.id});if(action==='discard'){job=null;selected.clear();choices.clear();confirmed=false;notice='가져온 미리보기를 닫았습니다.';}if(action==='resume')selected.clear();await reload(false);}
    catch(e){failure=e.message;}finally{working='';render();}
  }
  function statusHTML(){
    if(!job)return failure?`<strong>확인 필요</strong><span>${esc(failure)}</span>`:'';
    const c=job.counts||{},button=(action,text)=>`<button class="text-button" data-review-action="${action}" ${working?'disabled':''}>${text}</button>`;
    const title=job.running?`검증 중 ${num(job.processed)} / ${num(job.total)}건`:`가져온 JSON ${num(job.total)}건 · 적용 ${num(c.applied)}건`;
    const d=job.duplicateReview,duplicates=d?.errors.length?`<details><summary>중복 제안 오류 ${num(d.errors.length)}건</summary>${d.errors.slice(0,20).map(e=>`<p>${esc(e.pairId||'pairId 없음')} · ${esc(e.reason)}</p>`).join('')}${d.errors.length>20?'<p>처음 20개 오류 표시 · 전체 사유는 가져오기 API에서 확인할 수 있습니다.</p>':''}</details>`:'';
    return `<strong>${esc(title)}</strong><span>${esc(job.fileName||'결과 JSON')}${job.progress?.current?' · '+esc(job.progress.current):''}</span>${duplicates}<div class="bib-import-actions">${job.running?button('stop','검증 중단'):(job.resumable?button('resume','실패 항목 다시 검증'):'')+button('discard','가져온 미리보기 닫기')}</div>${failure?`<span class="bib-import-error">${esc(failure)}</span>`:''}`;
  }
  function rowChoice(r){const prior=choices.get(r.candidateId);return prior?.token===r.token?prior:selection({candidateId:r.candidateId,token:r.token,action:r.defaultAction,recordId:r.recordId,allowedActions:r.allowedActions,...(r.targetPaperId?{targetPaperId:r.targetPaperId,targetToken:r.targetToken}:{})});}
  const actions={merge:'기존 논문과 통합',match:'공식 서지정보에 연결',dismiss:'논문 후보에서 제외',separate:'서지 연결 없이 별도 유지'};
  const relations={same_paper:'같은 논문 제안',same_work_different_version:'같은 연구의 다른 버전',different:'서로 다른 논문',uncertain:'관계 판단 보류'};
  function option(value,label,selected){
    return `<option value="${esc(value)}" ${value===selected?'selected':''}>${esc(label)}</option>`;
  }
  function mergeTargets(r,s,query=''){
    const needle=query.trim().toLocaleLowerCase(),rank=new Map(r.mergeSuggestions.map((id,i)=>[id,i]));
    const all=queue.libraryTargets.filter(t=>t.paperId!==r.mergeSource?.paperId&&[t.title,t.paperId,t.recordId,...t.doi,...t.arxiv].some(v=>v.toLocaleLowerCase().includes(needle)));
    all.sort((a,b)=>(rank.get(a.paperId)??rank.size)-(rank.get(b.paperId)??rank.size));
    const shown=all.slice(0,100),chosen=all.find(t=>t.paperId===s.targetPaperId);
    if(chosen&&!shown.includes(chosen))shown[shown.length-1]=chosen;
    return {all,shown};
  }
  function mergeOptions(r,s,query){
    const {all,shown}=mergeTargets(r,s,query);
    return option('',all.length?`논문 선택 · ${num(all.length)}건`:'검색 결과 없음',s.targetPaperId||'')+shown.map(t=>option(t.paperId,`${t.recordId} · ${t.title}`,s.targetPaperId)).join('');
  }
  function targetPicker(r,s,target){
    const id=esc(r.candidateId);
    let controls='';
    if(s.action==='match'&&r.candidates.length>1){
      controls=`<select data-match-target="${id}" aria-label="연결할 공식 레코드">${option('','연결할 레코드 선택',s.recordId||'')}${r.candidates.map(c=>option(c.recordId,`${c.recordId} · ${c.title}`,s.recordId)).join('')}</select>`;
    }
    if(s.action==='merge'){
      const query=mergeQueries.get(r.candidateId)||'';
      controls=`<label>기존 논문 검색<input type="search" data-merge-search="${id}" value="${esc(query)}" placeholder="제목, DOI 또는 arXiv ID"></label>
        <select data-merge-target="${id}" aria-label="통합할 기존 논문">${mergeOptions(r,s,query)}</select>`;
    }
    if(!controls)return '';
    return `<details class="bib-target-picker" ${target?'':'open'}><summary>${target?'대상 변경':'대상 선택'}</summary>${controls}</details>`;
  }
  function recordHTML(record){
    if(!record)return '';
    const url=safeLink(record.url);
    return `<div class="bib-official"><strong>${esc(record.title)}</strong><p>${esc([record.authors?.slice(0,5).join(', '),record.year,record.recordId].filter(Boolean).join(' · '))}${url?` · <a href="${esc(url)}" target="_blank" rel="noopener noreferrer">원문 ↗</a>`:''}</p></div>`;
  }
  function evidenceHTML(r){
    const recommendation=r.recommendedMergeTarget;
    const otherIssues=r.primaryIssue?r.reviewIssues.filter(issue=>issue!==r.primaryIssue).map(issue=>issueCopy[issue]?.label).filter(Boolean):[];
    const duplicates=(r.duplicateRecommendations||[]).map(d=>`<p><strong>${esc(relations[d.decision])}</strong> · ${esc(d.otherTitle)} (${esc(d.otherPaperId)})${d.alreadyUnified?' · 이미 통합됨':d.stale?' · 이전 검토 결과':''}</p>${d.evidence.map(e=>`<p>${esc(e.type)} · ${esc(e.detail)}</p>`).join('')}`).join('');
    const blocked=(r.blockedCandidates||[]).map(c=>`<p><strong>${esc(c.title)}</strong> · ${esc(c.recordId)}<br>${esc(c.reason)} ${c.issues.map(i=>esc([i.kind||i.type,...(i.values||[])].join(' · '))).join('<br>')}${safeLink(c.url)?` · <a href="${esc(c.url)}" target="_blank" rel="noopener noreferrer">공식 레코드 ↗</a>`:''}</p>`).join('');
    if(!recommendation&&!blocked&&!duplicates&&!r.evidence.length&&!r.verification&&!r.snapshotNotice&&!otherIssues.length)return '';
    return `<details class="bib-row-details"><summary>검토 근거와 이력</summary>
      ${otherIssues.length?`<p>함께 확인할 사항 · ${otherIssues.map(esc).join(' · ')}</p>`:''}
      ${recommendation?`<p>통합 추천 · ${esc(recommendation.paperId)} · ${recommendation.reasons.map(esc).join(' · ')}</p>`:''}
      ${blocked}${duplicates}${r.evidence.map(e=>`<p><strong>${esc(e.type)}</strong> · ${esc(e.detail)}</p>`).join('')}
      ${r.verification?`<p>공식 조회 · ${esc(r.verification.status)} · ${esc(r.verification.detail||'')}</p>`:''}
      ${r.snapshotNotice?`<p>${esc(r.snapshotNotice)}</p>`:''}
      <p>후보 ID · ${esc(r.candidateId)}${r.duplicates?` · 중복 결과 ${num(r.duplicates)}건`:''}</p></details>`;
  }
  function rowHTML(r){
    const s=rowChoice(r),id=esc(r.candidateId);
    const target=s.action==='merge'?queue.libraryTargets.find(t=>t.paperId===s.targetPaperId):s.action==='match'?r.candidates.find(c=>c.recordId===s.recordId):null;
    const available=Object.keys(actions).filter(a=>r.allowedActions?.includes(a)&&(a!=='match'||r.candidates.length));
    const options=[option('','동작 선택',s.action),...available.map(a=>option(a,actions[a],s.action))].join('');
    const applied={dismiss:'논문 후보에서 제외됨',separate:'서지 연결 없이 별도 유지',merge:'기존 논문과 통합됨',match:'공식 논문에 연결됨'};
    const multipleVersions=target&&r.candidates.some(c=>c.recordId!==target.recordId&&c.title===target.title);
    let reason='';
    if(r.readiness==='needs-confirmation'){
      reason=issueCopy[r.primaryIssue]?.detail||r.connectionMessage||r.readinessReason;
      if(multipleVersions&&(r.primaryIssue==='target'||!r.primaryIssue&&!r.reviewIssues.includes('blocked')))reason='같은 제목의 서지 레코드가 여러 개입니다. 선택한 판본의 식별자를 확인하세요.';
    }
    const relation=target&&s.action==='merge'&&r.duplicateRecommendations.find(d=>d.otherPaperId===target.paperId&&!d.stale&&!d.alreadyUnified&&d.decision!=='same_paper');
    const warning=relation?`이 대상의 검토 결과는 ‘${relations[relation.decision]}’입니다. 통합 전에 판본을 확인하세요.`:target&&s.action==='merge'&&r.recommendedMergeTarget?.paperId===target.paperId?r.recommendedMergeTarget.warning:'';
    const originalChoice=s.action===r.defaultAction&&(s.action==='merge'?s.targetPaperId===r.targetPaperId:s.recordId===r.recordId);
    const priority=originalChoice&&r.priorityReason?r.priorityGroup:'';
    const badge=(priority==='verified'?r.priorityReason:priority==='quick'?'대상 확인':null)||(!originalChoice&&r.readiness==='approvable'?'직접 선택':statuses[r.readiness])||'오류';
    if(priority==='quick'&&r.priorityOrder===13&&!r.reviewIssues.includes('stale'))reason='';
    if(priority==='quick'&&r.priorityOrder<13)reason=[r.priorityReason,reason].filter(Boolean).join(' · ');
    const badgeClass=priority==='verified'||r.readiness==='completed'?'':r.readiness==='needs-confirmation'?'amber':'gray';
    return `<article class="bib-review bib-row" data-status="${esc(r.status)}" data-status-group="${esc(r.statusGroup)}" data-readiness="${esc(r.readiness)}" data-review-priority="${esc(priority)}">
      <div class="bib-workspace-row-heading"><label><input type="checkbox" data-review-approve="${id}" ${selected.has(r.candidateId)?'checked':''} ${!r.selectable||working||queue.running?'disabled':''}><strong>${esc(r.title)}</strong></label><span class="badge ${badgeClass}">${esc(badge)}</span></div>
      <div class="bib-row-meta"><span>${num(r.count)}회 언급</span>${r.contextPaperId?`<button class="text-button bib-context-open" type="button" data-review-conversations="${esc(r.contextPaperId)}">언급된 대화 보기</button>`:''}</div>
      ${r.selectable?`<div class="bib-row-action"><select data-review-choice="${id}" aria-label="${esc(r.title)} 처리 방법" ${working||queue.running?'disabled':''}>${options}</select></div>`:`<p>${esc(applied[r.appliedAction]||r.reason)}</p>`}
      ${recordHTML(target||(!s.action?r.connectedPaper:null))}
      ${targetPicker(r,s,target)}
      ${reason||warning?`<p class="bib-decision-note">${esc([warning,reason].filter(Boolean).join(' '))}</p>`:''}
      ${evidenceHTML(r)}</article>`;
  }
  function renderActivity(){
    const busy=loading||!!working||!!selecting;
    const countInTab=reviewView&&!['bibQueueSearch','bibQueueIssue','bibQueueEvidence'].some(id=>$('#'+id).value);
    $('#bibQueueSummary').hidden=loading||!queue||!!countInTab;
    const issueHelp=$('#bibIssueHelp');
    const issueDetail=issueCopy[$('#bibQueueIssue').value]?.detail;
    const issueNotice=queue&&!queue.issueScope?'검토 사유를 한 항목씩 집계하려면 Researchscape 서버를 다시 실행하세요.':'';
    issueHelp.textContent=[issueDetail,issueNotice].filter(Boolean).join(' ');
    issueHelp.hidden=!issueHelp.textContent;
    const progress=$('#bibQueueProgress');
    progress.textContent=workingLabels[working]||(selecting?'선택할 항목 확인 중…':loading?'검토 목록 불러오는 중…':'');
    progress.hidden=!progress.textContent;
    const preview=$('#bibReviewPreview');
    preview.inert=busy;
    preview.setAttribute('aria-busy',String(loading||working==='apply'));
    for(const button of $('#bibReviewViews').querySelectorAll('button')){
      const view=button.dataset.reviewView;
      button.disabled=!!working;
      button.classList.toggle('active',view===reviewView);
      button.setAttribute('aria-pressed',String(view===reviewView));
    }
    const verified=$('#bibSelectVerified');
    verified.hidden=reviewView!=='first'||!queue?.verifiedTotal;
    verified.disabled=busy||!!queue?.running;
    verified.textContent=selecting==='verified'?'선택 중…':`근거 확인된 ${num(queue?.verifiedTotal)}건 선택`;
    const filtered=$('#bibSelectFiltered');
    filtered.disabled=busy||!queue?.total||!!queue?.running;
    filtered.textContent=selecting==='filtered'?'선택 중…':'현재 결과 전체 선택';
    bulkModes.disabled=busy;
    $('#bibClearSelected').disabled=busy;
    for(const id of ['bibQueueStatus','bibQueueIssue','bibQueueEvidence','bibQueueSort','bibQueueSearch'])$('#'+id).disabled=!!working;
    if($('#bibQueueRetry'))$('#bibQueueRetry').disabled=busy;
    for(const [id,label,boundary] of [['bibQueuePrev','이전',!queue?.offset],['bibQueueNext','다음',!queue||queue.offset+PAGE>=queue.total]]){
      const button=$('#'+id);
      button.disabled=busy||boundary;
      button.textContent=pageButton===id?'불러오는 중…':label;
      button.setAttribute('aria-busy',String(pageButton===id));
    }
    for(const [id,label] of [['bibReviewPick','LLM 검토 결과 JSON 가져오기'],['bibReviewPaste','붙여넣은 JSON 가져오기']]){
      const button=$('#'+id);
      button.disabled=!!working||!!job?.running;
      button.textContent=working==='upload'?'가져오는 중…':label;
    }
    for(const button of $('#bibImportStatus').querySelectorAll('[data-review-action]')){
      button.disabled=!!working;
      if(working===button.dataset.reviewAction){button.textContent=workingLabels[working];button.setAttribute('aria-busy','true');}
    }
    applyButton();
  }
  function render(){
    $('#bibImportStatus').hidden=!job;
    $('#bibImportStatus').innerHTML=statusHTML();
    const summary=$('#bibQueueSummary');
    summary.textContent=queue?`현재 필터 ${num(queue.total)}건`:'';
    let notes=legacyQueue?'<p class="bib-notice warn">새 검토 순서를 사용하려면 Researchscape 서버를 재시작하세요.</p>':'';
    if(job?.running)notes+=`<p class="bib-notice">가져온 JSON 검증 중 · ${num(job.processed)} / ${num(job.total)}건</p>`;
    if(failure)notes+=`<p class="bib-notice warn" role="alert">${esc(failure)}</p>${!queue?'<button type="button" class="button" id="bibQueueRetry">목록 다시 불러오기</button>':''}`;
    if(notice)notes+=`<p class="bib-notice">${esc(notice)}</p>`;
    if(queue?.requiresConfirmation)notes+=`<p class="bib-notice warn">현재 서버에 내보낸 기록이 없는 snapshot입니다.<label><input type="checkbox" data-review-confirm ${confirmed?'checked':''}> 다른 snapshot의 결과임을 확인했고 현재 후보를 직접 검토했습니다.</label></p>`;
    $('#bibReviewNotices').innerHTML=notes;
    if(!queue){
      $('#bibReviewPreview').replaceChildren();
      $('#bibQueuePage').parentElement.hidden=true;
      renderActivity();return;
    }
    const counts=queue.priorityCounts;
    for(const button of $('#bibReviewViews').querySelectorAll('button')){
      const view=button.dataset.reviewView;
      const count=view==='first'?counts?counts.verified+counts.quick:queue.groups.pending:view==='later'?counts?.later:queue.groups.completed;
      button.hidden=view==='later'&&legacyQueue;
      button.textContent=`${legacyQueue&&view==='first'?'미처리':viewLabels[view]} ${num(count)}`;
    }
    const issueSelect=$('#bibQueueIssue'),issue=issueSelect.value;
    issueSelect.innerHTML='<option value="">모든 사유</option>'+(queue.issueCatalog||[]).map(i=>`<option value="${esc(i.value)}">${esc(issueCopy[i.value]?.label||i.label)} (${num(queue.issueCounts?.[i.value])})</option>`).join('');
    issueSelect.value=issue;
    const evidence=$('#bibQueueEvidence').value,catalog=queue.evidenceCatalog||[];
    $('#bibQueueEvidence').innerHTML='<option value="">모든 근거</option>'+catalog.map(e=>`<option value="${esc(e.type)}">${e.rank}. ${esc(e.label)} · ${esc(e.type)} (${num(queue.evidenceCounts?.[e.type])})</option>`).join('')+`<option value="none">근거 미기재 (${num(queue.evidenceCounts?.none)})</option>`;$('#bibQueueEvidence').value=evidence;
    const help=$('#bibEvidenceHelp');
    help.textContent=catalog.find(e=>e.type===evidence)?.detail||'';
    help.hidden=!help.textContent;
    $('#bibEvidenceGuide').innerHTML=catalog.map(e=>`<li><strong>${esc(e.label)}</strong> <code>${esc(e.type)}</code><p>${esc(e.detail)}</p></li>`).join('');
    const empty=reviewView==='first'&&!$('#bibQueueSearch').value?'우선 검토할 논문이 없습니다. 추가 검토에서 나머지 후보를 확인할 수 있습니다.':'이 조건의 검토 항목이 없습니다.';
    $('#bibReviewPreview').innerHTML=queue.rows.map(rowHTML).join('')||`<p class="bib-empty">${empty}</p>`;
    $('#bibQueuePage').textContent=`${queue.total?offset+1:0}–${Math.min(offset+PAGE,queue.total)} / ${num(queue.total)}건`;
    $('#bibQueuePage').parentElement.hidden=queue.total<=PAGE;
    renderActivity();
  }
  function effective(s){const mode=bulkModes.querySelector(':checked').value;return mode==='row'?s:{...s,action:mode,recordId:mode==='match'?s.recordId:null};}
  function canApply(s){return ['match','merge','dismiss','separate'].includes(s.action)&&(!s.allowedActions||s.allowedActions.includes(s.action))&&(s.action!=='match'||!!s.recordId)&&(s.action!=='merge'||!!s.targetPaperId&&!!s.targetToken);}
  const applicableSelections=()=>[...selected.values()].map(effective).filter(canApply);
  function applyButton(){
    const counts={match:0,merge:0,dismiss:0,separate:0},list=applicableSelections(),remaining=selected.size-list.length;
    for(const s of list)if(s.action in counts)counts[s.action]++;
    const labels={match:'연결',merge:'통합',dismiss:'후보 제외',separate:'별도 유지'};
    const breakdown=Object.entries(counts).filter(([,n])=>n).map(([action,n])=>`${labels[action]} ${num(n)}건`);
    $('#bibSelectedCount').textContent=[...breakdown,...(remaining?[`${num(remaining)}건은 동작·대상 선택이 필요합니다.`]:[])].join(' · ');
    $('#bibSelectedCount').parentElement.hidden=!selected.size&&working!=='apply';
    const button=$('#bibReviewApply');
    button.disabled=!!working||loading||!!selecting||!queue||!!queue.running||!list.length||(queue.requiresConfirmation&&!confirmed);
    button.setAttribute('aria-busy',String(working==='apply'));
    button.textContent=working==='apply'?'승인 내용 저장 중…':`선택한 ${num(list.length)}건 최종 승인·적용`;
  }
  for(const id of ['bibExportGroup','bibExportSize','bibExportPage'])$('#'+id).onchange=exportLink;
  $('#bibBatchSize').onchange=bundleLink;$('#bibExportPage').oninput=exportLink;
  $('#bibReviewPick').onclick=()=>$('#bibReviewFile').click();$('#bibReviewFile').onchange=async e=>{const files=[...e.target.files];e.target.value='';await readFiles(files);};
  $('#bibReviewPaste').onclick=()=>{const text=$('#bibReviewInput').value.trim();if(text)upload(text,'붙여넣은 JSON');};
  $('#bibImportStatus').onclick=e=>{const b=e.target.closest('[data-review-action]');if(b)control(b.dataset.reviewAction);};
  const resetFilter=()=>{selected.clear();resetBulkMode();offset=0;failure='';version++;};
  const changedFilter=()=>{clearTimeout(searchTimer);resetFilter();reload();};
  $('#bibReviewViews').onclick=e=>{
    const view=e.target.closest('[data-review-view]')?.dataset.reviewView;
    if(!view||view===reviewView)return;
    reviewView=view;
    $('#bibQueueStatus').value=view==='completed'?'completed':'pending';
    $('#bibQueueSort').value='priority';
    $('#bibQueueIssue').value='';$('#bibQueueEvidence').value='';
    changedFilter();
  };
  $('#bibQueueStatus').onchange=()=>{reviewView='';changedFilter();};
  for(const id of ['bibQueueIssue','bibQueueEvidence'])$('#'+id).onchange=changedFilter;
  $('#bibQueueSort').onchange=()=>{clearTimeout(searchTimer);offset=0;reload();};
  // Reset selection when input changes, not when the delayed request starts.
  // Otherwise a preceding request can render the new query before this timer
  // fires and erase a selection the user already made on those results.
  $('#bibQueueSearch').oninput=()=>{
    clearTimeout(searchTimer);resetFilter();loading=true;renderActivity();
    searchTimer=setTimeout(reload,250);
  };
  for(const [id,delta] of [['bibQueuePrev',-PAGE],['bibQueueNext',PAGE]])$('#'+id).onclick=()=>{
    if(!queue||loading||working||selecting)return;
    offset=Math.max(0,queue.offset+delta);pageButton=id;reload();
  };
  async function selectBatch(verified){
    if(!queue||loading||working||selecting||queue.running)return;
    const current=version;
    selecting=verified?'verified':'filtered';failure='';renderActivity();
    try{
      const data=await api(query({...(verified?{lane:'verified'}:{}),ids:'selectable',limit:1}));
      if(current!==version||working||data.running||verified&&!data.priorityCounts)return;
      if(verified){resetBulkMode();selected.clear();}
      let skipped=0;
      for(const entry of data.selections){
        const saved=choices.get(entry.candidateId);
        const choice=saved?.token===entry.token?saved:selection(entry);
        const changed=choice.action!==entry.action||choice.action==='match'&&choice.recordId!==entry.recordId||choice.action==='merge'&&choice.targetPaperId!==entry.targetPaperId;
        if((verified&&changed)||!canApply(effective(choice))){skipped++;continue;}
        selected.set(choice.candidateId,choice);
      }
      notice=skipped?`${num(skipped)}건은 처리 방법이나 대상을 확인한 뒤 개별 선택할 수 있습니다.`:'';
    }catch(e){if(current===version)failure=e.message;}
    finally{selecting='';if(current===version)render();else renderActivity();}
  }
  $('#bibSelectFiltered').onclick=()=>selectBatch(false);
  $('#bibSelectVerified').onclick=()=>selectBatch(true);
  $('#bibClearSelected').onclick=()=>{selected.clear();resetBulkMode();render();};bulkModes.onchange=applyButton;
  $('#bibReviewNotices').onchange=e=>{if(e.target.matches('[data-review-confirm]')){confirmed=e.target.checked;applyButton();}};
  $('#bibReviewNotices').onclick=e=>{if(e.target.id==='bibQueueRetry')reload();};
  $('#bibReviewPreview').onchange=e=>{
    const el=e.target,id=el.dataset.reviewApprove||el.dataset.reviewChoice||el.dataset.matchTarget||el.dataset.mergeTarget;
    const r=queue.rows.find(r=>r.candidateId===id);
    if(!r)return;
    if(el.matches('[data-review-approve]')){
      if(el.checked)selected.set(id,rowChoice(r));else selected.delete(id);
      applyButton();return;
    }
    const previous=rowChoice(r);
    const action=el.matches('[data-review-choice]')?el.value:previous.action;
    const recordId=el.matches('[data-match-target]')?el.value:previous.recordId||r.recordId;
    const targetId=el.matches('[data-merge-target]')?el.value:previous.targetPaperId||r.recommendedMergeTarget?.paperId;
    const target=action==='merge'&&queue.libraryTargets.find(t=>t.paperId===targetId);
    const matchId=action==='merge'?r.candidates.find(c=>c.recordId===target?.recordId)?.recordId:action==='match'?recordId:null;
    const choice={candidateId:id,token:r.token,action,recordId:matchId||null,allowedActions:r.allowedActions,
      ...(target?{targetPaperId:target.paperId,targetToken:target.token}:{})};
    choices.set(id,choice);
    if(selected.has(id))selected.set(id,choice);
    const card=el.closest('.bib-row');
    card.outerHTML=rowHTML(r);
    const control=$('#bibReviewPreview').querySelector(`[data-review-choice="${CSS.escape(id)}"]`);
    control?.focus({preventScroll:true});
    applyButton();
  };
  $('#bibReviewPreview').oninput=e=>{
    const id=e.target.dataset.mergeSearch;
    if(!id)return;
    mergeQueries.set(id,e.target.value);
    const r=queue.rows.find(r=>r.candidateId===id);
    e.target.closest('.bib-target-picker').querySelector('[data-merge-target]').innerHTML=mergeOptions(r,rowChoice(r),e.target.value);
  };
  // Read-only conversation dialog above the review dialog. It never changes the main
  // paper drawer, active filters, selected approvals or LLM export contents.
  let contextVersion=0,contextPaperId='',contextMentions=[],contextTotal=0,contextOpener=null;
  const safeLink=value=>{try{const url=new URL(value);return ['https:','http:'].includes(url.protocol)?url.href:null;}catch{return null;}};
  function conversationHTML(m){
    const url=safeLink(sourceLink(m)),project=safeLink(m.projectUrl);
    return `<article class="mention" data-review-mention="${esc(m.id)}"><div class="mention-meta"><span class="badge">${m.role==='user'?'내 메시지':'AI 메시지'}</span><span>${date(m.date)}</span></div><h3>${esc(m.conversationTitle||'제목 없는 대화')}</h3><p>${esc(m.projectName||'프로젝트 정보 없음')}${project?` · <a href="${esc(project)}" target="_blank" rel="noopener noreferrer">프로젝트 ↗</a>`:''}</p><div class="excerpt">${excerptHTML(m)}</div><div class="mention-actions">${url?`<a class="text-button" href="${esc(url)}" target="_blank" rel="noopener noreferrer">ChatGPT 원문 ↗</a>`:''}<button class="text-button" type="button" data-review-context="${esc(m.id)}">앞뒤 맥락 보기</button></div><div class="context-slot"></div></article>`;
  }
  async function fetchConversations(more=false){
    const current=contextVersion,button=$('#bibContextMore');button.disabled=true;
    if(more){button.textContent='불러오는 중…';button.setAttribute('aria-busy','true');}
    try{
      const data=await api('/api/paper?'+new URLSearchParams({id:contextPaperId,offset:more?contextMentions.length:0}));
      if(current!==contextVersion||!$('#bibContextDialog').open)return;
      if(!more){contextMentions=[];$('#bibContextMentions').innerHTML='';}
      contextMentions.push(...data.mentions);contextTotal=data.total;
      $('#bibContextTitle').textContent=data.paper.title+' · 언급된 대화';
      $('#bibContextSummary').textContent=`${num(data.paper.conversationCount)}개 대화 · ${num(data.total)}회 언급 · ${num(contextMentions.length)}건 표시 · 전체 기간 기준`;
      $('#bibContextMentions').insertAdjacentHTML('beforeend',data.mentions.map(conversationHTML).join('')||(!contextMentions.length?'<p>이 논문에 연결된 언급이 없습니다.</p>':''));
      button.hidden=contextMentions.length>=contextTotal;
    }catch(e){if(current===contextVersion)$('#bibContextSummary').textContent=e.message;}
    finally{if(current===contextVersion){button.disabled=false;button.textContent='언급 더 보기';button.setAttribute('aria-busy','false');}}
  }
  $('#bibReviewPreview').onclick=e=>{
    const button=e.target.closest('[data-review-conversations]');if(!button)return;
    contextOpener=button;contextPaperId=button.dataset.reviewConversations;contextMentions=[];contextTotal=0;contextVersion++;
    $('#bibContextTitle').textContent='언급된 대화';$('#bibContextSummary').textContent='대화의 언급과 맥락을 불러오고 있습니다…';$('#bibContextMentions').innerHTML='';$('#bibContextMore').hidden=true;
    $('#bibContextDialog').showModal();fetchConversations();
  };
  $('#bibContextClose').onclick=()=>$('#bibContextDialog').close();
  $('#bibContextDialog').addEventListener('close',()=>{contextVersion++;if(contextOpener?.isConnected)contextOpener.focus();});
  $('#bibContextMore').onclick=()=>fetchConversations(true);
  $('#bibContextMentions').onclick=async e=>{
    const button=e.target.closest('[data-review-context]');if(!button)return;
    const mention=contextMentions.find(m=>m.id===button.dataset.reviewContext),slot=button.closest('.mention').querySelector('.context-slot'),current=contextVersion;if(!mention)return;
    if(slot.childNodes.length){slot.replaceChildren();button.textContent='앞뒤 맥락 보기';return;}
    button.disabled=true;button.textContent='불러오는 중…';button.setAttribute('aria-busy','true');
    try{
      const data=await api('/api/context?'+new URLSearchParams({cid:mention.conversationId,mid:mention.messageId}));if(current!==contextVersion||!button.isConnected)return;
      slot.innerHTML='<div class="context-messages">'+data.messages.map(m=>`<div class="context-message ${m.target?'target':''}"><strong>${m.role==='user'?'나':'ChatGPT'}${m.target?' · 언급된 메시지':''}</strong><pre>${m.target&&mention.start<m.text.length?esc(m.text.slice(0,mention.start))+'<mark>'+esc(m.text.slice(mention.start,mention.end))+'</mark>'+esc(m.text.slice(mention.end)):esc(m.text)}</pre>${m.truncated?'<small>긴 메시지는 일부만 표시합니다. 전체 내용은 원문에서 확인하세요.</small>':''}</div>`).join('')+(data.messages.length?'':'<p>해당 메시지를 찾지 못했습니다.</p>')+'</div>';
      button.textContent='앞뒤 맥락 접기';
    }catch(err){if(current===contextVersion){$('#bibContextSummary').textContent=err.message;button.textContent='앞뒤 맥락 보기';}}
    finally{if(button.isConnected){button.disabled=false;button.setAttribute('aria-busy','false');}}
  };
  $('#bibReviewApply').onclick=async()=>{
    if(working||$('#bibReviewApply').disabled)return;
    const selections=applicableSelections();
    working='apply';failure='';renderActivity();
    try{
      const result=await post(workspace+'/apply',{...(job?{importId:job.id}:{}),approved:true,confirmSnapshot:confirmed,selections});
      for(const s of selections){selected.delete(s.candidateId);choices.delete(s.candidateId);}
      const actions=[['연결',result.matched],['통합',result.merged],['후보 제외',result.dismissed],['별도 유지',result.separated]];
      notice=actions.filter(([,count])=>count).map(([action,count])=>`${action} ${num(count)}건`).join(' · ');
      if(result.skipped.length)notice=[notice,`${num(result.skipped.length)}건 보류 · ${[...new Set(result.skipped.map(s=>s.reason))].join(' ')}`].filter(Boolean).join(' · ');
      if(result.applied)toast('승인한 서지 검토를 저장했습니다.');
      if(!$('#drawer').hidden)closeDrawer();
      await Promise.all([reload(false),load(),refreshBibDialog()]);
    }catch(e){
      if(e.code==='PARTIAL_APPLY'){selected.clear();await reload(false);}
      failure=e.message;
    }finally{working='';render();}
  };
  $('#bibliographyDialog').addEventListener('close',()=>{
    clearTimeout(timer);clearTimeout(searchTimer);
    if(loading&&!working){version++;loading=false;pageButton='';renderActivity();}
    if($('#bibContextDialog').open)$('#bibContextDialog').close();
  });
  window.ResearchscapeBibliographyReview={refresh,showLoadError(message){if(!queue){failure=message;render();}}};bundleLink();exportLink();
})();
