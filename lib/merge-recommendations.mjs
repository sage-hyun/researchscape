// Rank existing, verified library papers for a human approval preview only.
// A recommendation never changes the stored decision or proves an acronym's identity.
import {specificTitle,titleIdentityKey} from './bibliography-policy.mjs';

const ids=p=>new Set([...(p?.doi||[]).map(v=>'doi:'+v),...(p?.arxiv||[]).map(v=>'arxiv:'+v),...(p?.identifiers||[]).map(i=>i.key)]);

// Replacing a match with a merge must select exactly the same canonical record
// and affect only the candidate under review. Title-only agreement is insufficient.
export function equivalentMergeTarget(row,input,record,targets){
  if(row.defaultAction!=='match'||!record||!row.allowedActions.includes('merge'))return null;
  const members=row.mergeSource?.sourceCandidateIds;
  if(members?.length!==1||members[0]!==row.candidateId||row.blockedCandidates?.length)return null;
  const identifiers=ids(record);
  if((input.identifiers||[]).some(i=>['doi','arxiv','openreview'].includes(i.kind)&&!identifiers.has(i.key)))return null;
  const matches=targets.filter(t=>t.recordId===row.recordId&&t.paperId!==row.mergeSource.paperId);
  if(matches.length!==1)return null;
  const target=matches[0];
  if(row.duplicateRecommendations?.some(d=>d.otherPaperId===target.paperId&&!d.stale&&!d.alreadyUnified&&d.decision!=='same_paper'))return null;
  return target;
}
export function rankMergeTargets(row,input,libraryTargets,equivalent=null){
  if(!row.allowedActions?.includes('merge'))return [];
  const sourceId=row.mergeSource?.paperId||row.connectedPaper?.paperId,sourceIds=ids(row.connectedPaper||input),names=new Set([input.title,...(input.aliases||[])].filter(specificTitle).map(titleIdentityKey));
  const records=[row.connectedPaper,...(row.candidates||[])].filter(Boolean),officialTitles=new Set(records.map(r=>titleIdentityKey(r.title))),recordIds=new Set(records.map(r=>r.recordId));
  const recommendations=(row.duplicateRecommendations||[]).filter(d=>!d.stale&&!d.alreadyUnified);
  const excluded=new Set(recommendations.filter(d=>['different','same_work_different_version'].includes(d.decision)).map(d=>d.otherPaperId));
  const llm=new Set(recommendations.filter(d=>d.decision==='same_paper').map(d=>d.otherPaperId));
  return libraryTargets.flatMap(target=>{
    if(target.paperId===sourceId||excluded.has(target.paperId))return [];
    const targetIds=ids(target),key=titleIdentityKey(target.title),reasons=[];let score=0;
    if([...sourceIds].some(id=>targetIds.has(id))){score=100;reasons.push('식별자 일치');}
    if(target===equivalent){score=110;reasons.push('선택된 연결 후보와 공식 레코드 일치');}
    else if(recordIds.has(target.recordId)){score=Math.max(score,95);reasons.push('현재 연결 후보와 같은 공식 레코드');}
    if(names.has(key)){score=Math.max(score,90);reasons.push('관찰된 정식 제목 일치');}
    if(officialTitles.has(key)){score=Math.max(score,85);reasons.push('현재 공식 제목 일치');}
    if(llm.has(target.paperId)){score=Math.max(score,70);reasons.push('현재 LLM 중복 제안');}
    if((row.mergeSuggestions||[]).includes(target.paperId)){score=Math.max(score,65);if(!reasons.length)reasons.push('현재 연결 근거의 추천 후보');}
    if(!score)return [];
    const authors=new Set(records.flatMap(r=>r.authors||[]).map(titleIdentityKey));
    if((target.authors||[]).some(a=>authors.has(titleIdentityKey(a)))){score+=2;reasons.push('저자 정보 일치');}
    const disjointIds=sourceIds.size&&targetIds.size&&![...sourceIds].some(id=>targetIds.has(id));
    return [{paperId:target.paperId,reasons,score,warning:disjointIds?'현재 논문과 대상의 식별자가 다릅니다. 같은 논문인지, 다른 버전인지 확인 후 승인하세요.':score<85?'중복 제안과 실제 대화 맥락을 확인한 뒤 승인하세요.':null}];
  }).sort((a,b)=>b.score-a.score||a.paperId.localeCompare(b.paperId));
}
