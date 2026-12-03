import test from 'node:test';
import assert from 'node:assert/strict';
import {reviewReadiness,reviewPriority,primaryReviewIssue} from '../lib/review-readiness.mjs';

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

test('priority requires current identity evidence for bulk selection and defers conflicts, competing versions and unsubstantiated claims',()=>{
  const order=(entry,inputData,target=record)=>reviewPriority({...entry,...reviewReadiness(entry,inputData)},inputData,new Map(),target);
  const identifier={title:'ShortName',identifiers:[{kind:'doi',key:record.recordId}]};
  const weak={...row,evidence:[{type:'explicit-alias-expansion'}]},acronym={title:'ShortName'};
  assert.equal(order(row,identifier).priorityGroup,'verified');
  assert.ok(order(row,identifier).priorityOrder<order(row,input).priorityOrder);
  assert.equal(order(weak,acronym).priorityGroup,'quick');
  assert.equal(order(weak,acronym,null).priorityGroup,'later');
  assert.equal(order({...weak,snapshotNotice:'changed'},acronym).priorityGroup,'later');
  assert.equal(order({...row,snapshotNotice:'changed'},input).priorityGroup,'quick');
  assert.equal(order({...row,verification:{status:'conflict'}},identifier).priorityGroup,'later');
  assert.equal(order({...row,evidence:[{type:'possible-work-version'}]},identifier).priorityGroup,'later');
  assert.equal(order({...row,candidates:[record,{...record,recordId:'arxiv:2401.12345'}]},input).priorityGroup,'later');
  assert.equal(order({...row,status:'ready',defaultAction:'separate'},input,null).priorityGroup,'later');
  assert.equal(order({...weak,duplicateRecommendations:[{otherPaperId:record.recordId,decision:'uncertain'}]},acronym).priorityGroup,'later');
});

test('every combination of review reasons has one primary reason in action order',()=>{
  const order=['blocked','no-candidate','version','stale','duplicate','target','identity'];
  for(let mask=0;mask<2**order.length;mask++){
    const reviewIssues=order.filter((_,index)=>mask&(2**index));
    const first=reviewIssues[0]||'target';
    assert.equal(primaryReviewIssue({readiness:'needs-confirmation',reviewIssues:[...reviewIssues].reverse()}),first);
  }
  const row={readiness:'needs-confirmation',reviewIssues:['no-candidate','duplicate'],recommendedMergeTarget:{paperId:'existing'}};
  assert.equal(primaryReviewIssue(row),'duplicate');
  assert.equal(primaryReviewIssue({...row,readiness:'approvable'}),null);
});
