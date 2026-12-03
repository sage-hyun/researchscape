// UI workflow classification. LLM evidence labels alone never establish identity.
import {aliasIdentity,exactTitle,specificTitle} from './bibliography-policy.mjs';

export const REVIEW_ISSUES=[
  {value:'blocked',label:'서지 충돌·연결 보류'},
  {value:'no-candidate',label:'연결 후보 없음'},
  {value:'version',label:'다른 버전 관계 확인'},
  {value:'stale',label:'검토 후 정보 변경'},
  {value:'duplicate',label:'중복 통합 확인'},
  {value:'target',label:'연결·통합 대상 선택 필요'},
  {value:'identity',label:'약칭·동일 논문 확인'}
];
const negative=['conflict','ambiguous','title-mismatch','candidate-mismatch','lookup-failed','not-found','unconfirmed-identifier'];

export function primaryReviewIssue(row){
  if(row.readiness!=='needs-confirmation')return null;
  // Work through the catalog in the order in which a reviewer can act.
  // An available library merge may still be useful without a fresh official match.
  const issue=REVIEW_ISSUES.find(({value})=>row.reviewIssues.includes(value)&&(value!=='no-candidate'||!row.recommendedMergeTarget));
  return issue?.value||'target';
}

function identityProof(input,target){
  const ids=target.identifiers||[...(target.doi||[]).map(v=>({kind:'doi',key:'doi:'+v})),...(target.arxiv||[]).map(v=>({kind:'arxiv',key:'arxiv:'+v}))];
  const explicit=(input.identifiers||[]).filter(i=>['doi','arxiv','openreview'].includes(i.kind));
  // A title cannot silently override a different DOI, an edition or an unverified ID.
  if(explicit.some(i=>!ids.some(t=>t.key===i.key)))return null;
  if(explicit.length)return 'identifier';
  const names=[input.title,...(input.aliases||[])];
  if(names.some(t=>specificTitle(t)&&exactTitle(t,target.title)))return 'title';
  if(names.some(t=>{const alias=aliasIdentity(t);return alias&&exactTitle(alias.title,target.title)&&alias.identifiers.some(id=>ids.some(i=>i.key===id));}))return 'curated-alias';
  return null;
}

const proofLabels={identifier:'식별자 일치',title:'정식 제목 일치','curated-alias':'검증된 약칭 일치'};
const proofOrder=['identifier','title','curated-alias'];

export function reviewPriority(row,input,records,target){
  const later={priorityGroup:'later',priorityOrder:20};
  if(!row.selectable||!input||!target||!['approvable','needs-confirmation'].includes(row.readiness))return later;
  const evidence=(row.evidence||[]).map(e=>e.type);
  const record=records.get(target.recordId)||target;
  const proof=identityProof(input,record);
  const uncertain=(row.duplicateRecommendations||[]).some(d=>!d.stale&&!d.alreadyUnified&&d.otherPaperId===(target.paperId||target.recordId)&&['different','uncertain'].includes(d.decision));
  const mergeWarning=row.defaultAction==='merge'&&row.recommendedMergeTarget?.paperId===target.paperId&&row.recommendedMergeTarget.warning;
  if(row.status==='deferred'||row.reviewIssues.some(i=>['blocked','version'].includes(i))||evidence.includes('insufficient-evidence')||uncertain||mergeWarning)return later;
  if(proof){
    if(row.candidates.length>1&&proof!=='identifier')return later;
    const verified=row.readiness==='approvable';
    return {priorityGroup:verified?'verified':'quick',priorityOrder:(verified?0:10)+proofOrder.indexOf(proof),priorityReason:proofLabels[proof]};
  }
  const explicit=(input.identifiers||[]).some(i=>['doi','arxiv','openreview'].includes(i.kind));
  const verifiedProposal=row.verification?.registered&&row.verification.record?.recordId===target.recordId;
  const specificClaim=evidence.some(type=>['identifier-match','exact-title','explicit-alias-expansion'].includes(type));
  if(explicit||row.snapshotNotice||row.candidates.length!==1||row.candidates[0].recordId!==target.recordId||!verifiedProposal&&!specificClaim)return later;
  return {priorityGroup:'quick',priorityOrder:13,priorityReason:'공식 후보 1편 · 같은 논문인지 확인'};
}

export function reviewReadiness(row,input,{records,libraryTargets=[]}={}){
  if(['preserved','applied'].includes(row.status))return {readiness:'completed',readinessReason:'기존 연결·검토 결정이 저장되어 있습니다.',reviewIssues:[]};
  if(['error','duplicate'].includes(row.status)||!input)return {readiness:'error',readinessReason:row.reason,reviewIssues:[]};
  const issues=new Set(),verification=row.verification?.status,evidence=(row.evidence||[]).map(e=>e.type),recommendations=(row.duplicateRecommendations||[]).filter(d=>!d.alreadyUnified);
  if(row.blockedCandidates?.length||negative.includes(verification)||evidence.includes('conflicting-identifiers'))issues.add('blocked');
  if(row.snapshotNotice||recommendations.some(d=>d.stale))issues.add('stale');
  if(recommendations.length)issues.add('duplicate');
  if(evidence.includes('possible-work-version')||recommendations.some(d=>d.decision==='same_work_different_version'))issues.add('version');
  if(!row.candidates.length&&!row.connectedPaper)issues.add('no-candidate');
  const record=row.candidates.find(c=>c.recordId===row.recordId),proof=record&&identityProof(input,records?.get(record.recordId)||record);
  if(row.candidates.length>1||!row.defaultAction)issues.add('target');
  if(record&&!proof||verification==='weak-link'||evidence.includes('insufficient-evidence')||row.llmNeedsManualReview||recommendations.some(d=>d.decision==='uncertain'))issues.add('identity');
  const blockers=['blocked','stale','version','identity'].some(type=>issues.has(type))||row.status==='deferred';
  let suggestedSelection=null;
  if(row.selectable&&!blockers){
    if(row.defaultAction==='match'&&row.candidates.length===1&&proof&&!recommendations.length)suggestedSelection={action:'match',recordId:record.recordId};
    else if(row.defaultAction==='separate'&&row.status==='ready'&&!recommendations.length)suggestedSelection={action:'separate',recordId:null};
    else if(!row.defaultAction&&row.mergeSuggestions?.length===1&&row.allowedActions?.includes('merge')){
      const target=libraryTargets.find(t=>t.paperId===row.mergeSuggestions[0]);
      // Only a code-verifiable identity, never a standalone same_paper LLM claim.
      if(target&&identityProof(input,records?.get(target.recordId)||target))suggestedSelection={action:'merge',recordId:null,targetPaperId:target.paperId,targetToken:target.token};
    }
  }
  if(suggestedSelection){
    issues.delete('target');issues.delete('no-candidate');issues.delete('duplicate');
    return {readiness:'approvable',readinessReason:suggestedSelection.action==='separate'?'검토 결과의 별도 유지 동작을 최종 승인할 수 있습니다.':suggestedSelection.action==='merge'?'현재 서지정보에서 동일 논문인 단일 통합 대상을 확인했습니다.':'현재 서지정보에서 식별자·정식 제목 또는 검증된 별칭과 단일 연결 대상을 확인했습니다.',reviewIssues:[],suggestedSelection};
  }
  const reason=issues.has('blocked')?'서지정보 충돌·조회 실패 또는 보류된 연결 후보를 확인해주세요.':issues.has('stale')?'검토 뒤 정보가 바뀌었습니다. 현재 후보를 다시 확인해주세요.':issues.has('version')?'다른 버전 관계를 확인해야 합니다.':issues.has('no-candidate')?'연결 후보가 없습니다. 서지 조회 또는 제외·별도 유지 여부를 선택해주세요.':issues.has('identity')?'약칭·관찰된 제목이 이 공식 논문을 뜻하는지 대화 맥락을 확인해주세요.':issues.has('duplicate')?'중복 통합할 논문과 근거를 확인해주세요.':'연결·통합 대상 또는 제외·별도 유지 동작을 선택해주세요.';
  return {readiness:'needs-confirmation',readinessReason:reason,reviewIssues:[...issues]};
}
