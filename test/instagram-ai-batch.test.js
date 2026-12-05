'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {requestBatch,BATCH_SIZE}=require('../server/instagram-ai-batch');
const {cleanSamples,decode}=require('../server/instagram-gemini');
const sample={data:'/9j/AAAAAAAAAAAAAAAAAAAAAA==',source:'frame',seconds:2,slide:0};
const brands=[{id:'OWN',name:'IDEAL FLOOR'},{id:'private-db-rival-id',name:'RIMI'}];
const groups=[{samples:[sample],privateId:'private-history-id'},{samples:[{...sample,seconds:9}]}];
const match=(brandIndex,sampleIndex=0)=>({brandIndex,sampleIndex,method:'lettering',visibleText:brands[brandIndex].name,confidence:99});
const response=publications=>({ok:true,json:async()=>({candidates:[{finishReason:'STOP',content:{parts:[{text:JSON.stringify({publications})}]}}]})});
test('batch attribution is independent of result ordering and never transmits CRM identifiers',async()=>{
 const results=await requestBatch({key:'secret',groups,brands,cleanSamples,decode,model:'test-model',fetcher:async(url,options)=>{
  for(const value of ['private-db-rival-id','private-history-id','secret'])assert.ok(!options.body.includes(value));
  const body=JSON.parse(options.body);assert.equal(body.tools,undefined);
  assert.equal(body.contents[0].parts.filter(p=>p.inlineData).length,2);
  return response([{publicationIndex:1,matches:[match(1)]},{publicationIndex:0,matches:[]}]);
 }});
 assert.deepEqual(results[0],[]);assert.equal(results[1][0].brandId,brands[1].id);
 assert.equal(results[1][0].seconds,9);assert.equal(results[1][0].verified,true);
});
test('missing, duplicated or invalid publication results are retried rather than treated as brand absence',async()=>{
 for(const publications of [[{publicationIndex:0,matches:[]}],
  [{publicationIndex:0,matches:[]},{publicationIndex:0,matches:[]}],
  [{publicationIndex:0,matches:[]},{publicationIndex:3,matches:[]}],
  [{publicationIndex:0,matches:[]},{publicationIndex:1,matches:[match(1,3)]}]]){
  await assert.rejects(requestBatch({key:'secret',groups,brands,cleanSamples,decode,model:'test',fetcher:async()=>response(publications)}),/batch|invalid/);
 }
 await assert.rejects(requestBatch({key:'secret',groups:Array(BATCH_SIZE+1).fill(groups[0]),brands,cleanSamples,decode}),/invalid_batch/);
});
