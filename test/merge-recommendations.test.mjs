import test from 'node:test';
import assert from 'node:assert/strict';
import {rankMergeTargets,equivalentMergeTarget} from '../lib/merge-recommendations.mjs';

const title='Deep Residual Learning for Image Recognition';
const preprint={paperId:'arxiv:1512.03385',recordId:'arxiv:1512.03385',title,authors:['Synthetic Author'],doi:[],arxiv:['1512.03385']};
const published={paperId:'doi:10.4242/resnet',recordId:'doi:10.4242/resnet',title,authors:['Synthetic Author'],doi:['10.4242/resnet'],arxiv:[]};
const row={allowedActions:['merge'],mergeSource:{paperId:preprint.paperId},connectedPaper:preprint,candidates:[],mergeSuggestions:[],duplicateRecommendations:[]};

test('preferring merge over match requires the same unambiguous record and the same source scope',()=>{
  const input={title:'SWL-adapt'},candidateId='name:swladapt';
  const source={...row,candidateId,defaultAction:'match',recordId:published.recordId,mergeSource:{paperId:candidateId,sourceCandidateIds:[candidateId]}};
  const choose=(changes={},targets=[published,preprint],p=input)=>equivalentMergeTarget({...source,...changes},p,published,targets);
  assert.equal(choose(),published);
  assert.equal(choose({},[preprint]),null);
  assert.equal(choose({},[published,{...published,paperId:'another-group'}]),null);
  assert.equal(choose({mergeSource:{...source.mergeSource,sourceCandidateIds:[candidateId,'another']}}),null);
  assert.equal(choose({},[published],{...input,identifiers:[{kind:'doi',key:'doi:10.1234/other'}]}),null);
  for(const decision of ['different','uncertain','same_work_different_version']){
    assert.equal(choose({duplicateRecommendations:[{otherPaperId:published.paperId,decision}]}),null);
  }
});

test('an existing official title ranks a publication without trusting a stale LLM relation or a bare acronym',()=>{
  const input={title:'ResNet',aliases:[],identifiers:[]},source={...row,duplicateRecommendations:[{decision:'same_paper',otherPaperId:published.paperId,stale:true}]},before=JSON.stringify([source,input]);
  const ranked=rankMergeTargets(source,input,[preprint,published]);assert.equal(ranked.length,1);assert.equal(ranked[0].paperId,published.paperId);assert.ok(ranked[0].reasons.includes('현재 공식 제목 일치'));assert.match(ranked[0].warning,/식별자가 다릅니다/);
  assert.equal(JSON.stringify([source,input]),before);
  assert.deepEqual(rankMergeTargets({...row,connectedPaper:null,mergeSource:null},input,[published]),[],'no arbitrary association from an acronym alone');
});

test('identifier and record matches outrank title-only candidates, with a stable tie order',()=>{
  const sameId={...published,paperId:'same-id',arxiv:preprint.arxiv},other={...published,paperId:'doi:10.4242/other',recordId:'doi:10.4242/other'};
  const targets=[other,published,sameId],a=rankMergeTargets(row,{title:'ResNet'},targets),b=rankMergeTargets(row,{title:'ResNet'},[...targets].reverse());
  assert.equal(a[0].paperId,sameId.paperId);assert.ok(a[0].reasons.includes('식별자 일치'));assert.deepEqual(a,b);
});

test('current different-paper and version decisions exclude a target; stale same-paper claims alone do not rank one',()=>{
  for(const decision of ['different','same_work_different_version'])assert.deepEqual(rankMergeTargets({...row,duplicateRecommendations:[{decision,otherPaperId:published.paperId}]},{title:'ResNet'},[published]),[]);
  const source={...row,connectedPaper:null,duplicateRecommendations:[{decision:'same_paper',otherPaperId:published.paperId,stale:true}]};
  assert.deepEqual(rankMergeTargets(source,{title:'Unrelated'},[published]),[]);
  const active=rankMergeTargets({...source,duplicateRecommendations:[{decision:'same_paper',otherPaperId:published.paperId}]},{title:'Unrelated'},[published]);assert.equal(active.length,1);assert.match(active[0].warning,/확인한 뒤 승인/);
  assert.deepEqual(rankMergeTargets({...row,allowedActions:[]},{title},[published]),[]);
});
