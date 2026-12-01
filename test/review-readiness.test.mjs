import test from 'node:test';
import assert from 'node:assert/strict';
import {reviewReadiness} from '../lib/review-readiness.mjs';

const title='A Specific Inertial Motion Representation Learning Research Paper';
const record={recordId:'doi:10.4242/one',title,doi:['10.4242/one'],arxiv:[]};
const input={title,identifiers:[],aliases:[]};
const row={status:'needs-manual-review',selectable:true,candidates:[record],recordId:record.recordId,blockedCandidates:[],defaultAction:'match',allowedActions:['match','merge','separate','dismiss'],evidence:[]};

test('readiness uses actual titles and identifiers, never optimistic LLM labels or a ready import status alone',()=>{
  assert.equal(reviewReadiness(row,input).readiness,'approvable');
  const acronym={title:'UnknownAcronym',identifiers:[]};
  assert.equal(reviewReadiness({...row,status:'ready',evidence:[{type:'exact-title'}]},acronym).readiness,'needs-confirmation');
  assert.equal(reviewReadiness({...row,status:'ready',evidence:[{type:'identifier-match'}]},acronym).readiness,'needs-confirmation');
  assert.equal(reviewReadiness(row,{...acronym,identifiers:[{kind:'doi',key:record.recordId}]}).readiness,'approvable');
  assert.equal(reviewReadiness(row,{...input,identifiers:[{kind:'doi',key:'doi:10.4242/different'}]}).readiness,'needs-confirmation');
  assert.equal(reviewReadiness({...row,llmNeedsManualReview:true},input).readiness,'needs-confirmation');
});

test('blocked, failed, stale, ambiguous and version relationships are independently filterable confirmation issues',()=>{
  for(const verification of ['conflict','ambiguous','lookup-failed','not-found']){
    const result=reviewReadiness({...row,verification:{status:verification}},input);assert.equal(result.readiness,'needs-confirmation');assert.ok(result.reviewIssues.includes('blocked'));
  }
  const blocked=reviewReadiness({...row,blockedCandidates:[{issues:[{type:'multiple-identifiers'}]}]},input);assert.ok(blocked.reviewIssues.includes('blocked'));
  assert.ok(reviewReadiness({...row,snapshotNotice:'changed'},input).reviewIssues.includes('stale'));
  assert.ok(reviewReadiness({...row,evidence:[{type:'possible-work-version'}]},input).reviewIssues.includes('version'));
  assert.equal(reviewReadiness({...row,candidates:[record,{...record,recordId:'doi:10.4242/two'}]},input).readiness,'needs-confirmation');
  const missing=reviewReadiness({...row,candidates:[],recordId:null,defaultAction:''},input);assert.ok(missing.reviewIssues.includes('no-candidate'));assert.ok(missing.reviewIssues.includes('target'));
});

test('only a code-verifiable single merge target is prepared; LLM duplicate claims and editions stay manual',()=>{
  const target={...record,paperId:record.recordId,token:'target-token'},source={...row,candidates:[],defaultAction:'',recordId:null,mergeSuggestions:[target.paperId],duplicateRecommendations:[{decision:'same_paper'}]};
  const result=reviewReadiness(source,input,{libraryTargets:[target]});assert.equal(result.readiness,'approvable');assert.deepEqual(result.suggestedSelection,{action:'merge',recordId:null,targetPaperId:target.paperId,targetToken:target.token});
  assert.equal(reviewReadiness(source,{title:'ALIAS',identifiers:[]},{libraryTargets:[target]}).readiness,'needs-confirmation');
  assert.equal(reviewReadiness(source,{...input,identifiers:[{kind:'doi',key:'doi:10.4242/other-edition'}]},{libraryTargets:[target]}).readiness,'needs-confirmation');
  assert.equal(reviewReadiness({...source,duplicateRecommendations:[{decision:'same_work_different_version'}]},input,{libraryTargets:[target]}).readiness,'needs-confirmation');
  assert.equal(reviewReadiness({...source,duplicateRecommendations:[{decision:'uncertain'}]},input,{libraryTargets:[target]}).readiness,'needs-confirmation','a preselected recommendation does not resolve an uncertain relationship');
});

test('a prepared separate decision remains distinct from dismissal, and old decisions and errors retain their groups',()=>{
  const separate={...row,status:'ready',candidates:[],recordId:null,defaultAction:'separate'};
  assert.deepEqual(reviewReadiness(separate,input).suggestedSelection,{action:'separate',recordId:null});
  for(const status of ['preserved','applied'])assert.equal(reviewReadiness({...row,status},input).readiness,'completed');
  assert.equal(reviewReadiness({...row,status:'error'},input).readiness,'error');
  assert.equal(reviewReadiness(row,null).readiness,'error');
});
