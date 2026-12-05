'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const {install,eligible,cleanSamples,publicBrands,decode,requestReview,collector,backoff,dayOf,MODEL,DAILY_LIMIT,MAX_QUEUE}=require('../server/instagram-gemini');
const {checkMultiBatch}=require('../server/instagram-visual-queue');
const {classify,competitorDirectory}=require('../server/instagram-report');
const {credits}=require('../public/instagram-accounts');
const now=new Date('2026-12-02T06:00:00Z');
const sample={data:'/9j/AAAAAAAAAAAAAAAAAAAAAA==',source:'frame',seconds:2,slide:1};
const feed={_id:'history1',username:'dealer',id:'123456789',kind:'post',permalink:'https://www.instagram.com/reel/ABCDE/',timestamp:now,caption:'PRIVATE TEST CAPTION'};
const rivals=[{_id:'mongo-rimi-id',name:'RIMI'},{_id:'mongo-ebm-id',name:'EBM'},{_id:'generic',name:'Китай'},{_id:'own',name:'IDEAL FLOOR'}];
const payload=matches=>({candidates:[{finishReason:'STOP',content:{parts:[{thought:true,text:'ignored internal thought'},{text:JSON.stringify({matches})}]}}]});
const ownMatch={brandIndex:0,sampleIndex:0,method:'lettering'};
test('only recent public feed media without a completed second opinion are eligible',()=>{
 assert.equal(eligible(feed,now),true);
 for(const patch of [{kind:'story'},{permalink:'https://example.org/reel/ABCDE/'},{permalink:'https://instagram.com/stories/dealer/123/'},
  {timestamp:new Date(+now-32*86400000)},{geminiReview:{status:'checked'}},{geminiReview:{status:'queued',expiresAt:new Date(+now+1000)}},
  {textMatch:true,competitorVisual:{matches:[{brandId:'rimi'}]}}])assert.equal(eligible({...feed,...patch},now),false);
 assert.equal(eligible({...feed,geminiReview:{status:'queued',expiresAt:new Date(+now-1)}},now),true);
 assert.equal(cleanSamples([sample]).length,1);
 assert.equal(cleanSamples([{...sample,data:'bad'},{...sample,data:'/9j/'+'A'.repeat(120001)},{...sample,source:'private'}]).length,0);
 assert.equal(cleanSamples(Array(10).fill(sample)).length,6);
 assert.equal(dayOf(now),'2026-12-01');
 assert.equal(backoff(429),21600000);assert.equal(backoff(403),86400000);
});
test('model request is a single fixed free-tier-capable Gemini model, with no CRM identifiers, captions, source URLs or tools',async()=>{
 const brands=publicBrands(rivals);let calls=0;
 assert.deepEqual(brands.map(x=>x.name),['IDEAL FLOOR','RIMI','EBM']);
 const result=await requestReview({key:'test-secret',samples:[sample],brands,fetcher:async(url,options)=>{
   calls++;assert.equal(url,'https://generativelanguage.googleapis.com/v1beta/models/'+MODEL+':generateContent');
   assert.equal(options.headers['x-goog-api-key'],'test-secret');assert.equal(options.redirect,'error');
   const body=JSON.parse(options.body);assert.equal(body.generationConfig.responseMimeType,'application/json');
   assert.equal(body.contents[0].parts.filter(p=>p.inlineData).length,1);
   for(const privateValue of ['mongo-rimi-id','mongo-ebm-id','history1','PRIVATE TEST CAPTION','instagram.com','test-secret'])assert.ok(!options.body.includes(privateValue));
   assert.equal(body.tools,undefined);
   return {ok:true,json:async()=>payload([ownMatch,{brandIndex:1,sampleIndex:0,method:'logo'}])};
 }});
 assert.equal(calls,1);assert.deepEqual(result.map(x=>x.brandId),['OWN','mongo-rimi-id']);
 assert.equal(result[0].seconds,2);
 await assert.rejects(requestReview({key:'test',samples:[sample],brands,fetcher:async()=>({ok:false,status:429})}),e=>e.status===429);
 assert.throws(()=>decode(payload([{...ownMatch,brandIndex:999}]),brands,[sample]),/invalid_response/);
 assert.throws(()=>decode(payload([{...ownMatch,sampleIndex:-1}]),brands,[sample]),/invalid_response/);
 assert.throws(()=>decode({candidates:[{finishReason:'MAX_TOKENS',content:{parts:[{text:'{"matches":[]}'}]}}]},brands,[sample]),/incomplete_response/);
});
test('Gemini candidates do not affect incentive credits or confirmed competitors and respect competitor permissions',()=>{
 const post={...feed,geminiReview:{status:'checked',sampleCount:1,matches:[{brandId:'OWN',method:'lettering',source:'frame',seconds:2},{brandId:'mongo-rimi-id',method:'logo',source:'photo'}]}};
 const [row]=classify([post],[],competitorDirectory(rivals));
 assert.equal(row.ideal,false);assert.deepEqual(row.brands,[]);assert.equal(credits([row]),0);
 assert.deepEqual(row.geminiReview.matches.map(m=>m.brand),['IDEAL FLOOR','RIMI']);
 assert.deepEqual(classify([post],[],[])[0].geminiReview.matches.map(m=>m.brand),['IDEAL FLOOR']);
 const [verified]=classify([{...post,manualReview:{confirmed:true},competitorVisual:{status:'complete',matches:[{brandId:'mongo-rimi-id',method:'logo'}]}}],[],competitorDirectory(rivals));
 assert.equal(verified.ideal,true);assert.equal(credits([verified]),1);assert.deepEqual(verified.brands,['RIMI']);assert.deepEqual(verified.geminiReview.matches,[]);
});
test('child samples never become part of stored visual progress and disabled capture does not load sharp',async()=>{
 const c=collector(false);await c.capture(Buffer.from('not an image'),{source:'frame',seconds:1});assert.deepEqual(c.samples,[]);
 const input={assets:[{url:'image',video:false,slide:0},{url:'video',video:true,slide:1}],multiRevision:'v',wantGeminiSample:true};
 const outcome=await checkMultiBatch(input,[],async()=>({status:'no_match',geminiSamples:[sample]}),[]);
 assert.deepEqual(outcome.geminiSamples,[sample]);assert.equal(outcome.remaining.geminiSamples,undefined);
 assert.equal(outcome.remaining.wantGeminiSample,undefined);
});
function value(obj,path){return path.split('.').reduce((v,k)=>v?.[k],obj);}
function match(obj,filter){
 return Object.entries(filter).every(([k,v])=>{
   if(k==='$or')return v.some(x=>match(obj,x));
   const a=value(obj,k);
   if(v&&typeof v==='object'&&!(v instanceof Date)){
     return Object.entries(v).every(([op,b])=>op==='$gt'?a>b:op==='$lt'?a<b:op==='$lte'?a<=b:op==='$in'?b.includes(a):op==='$nin'?!b.includes(a):op==='$ne'?a!==b:op==='$exists'?((a!==undefined)===b):false);
   }
   return a===v;
 });
}
function memoryCollection(){
 const docs=new Map(),indexes=[];
 const copy=x=>x==null?x:structuredClone(x);
 function change(doc,u,inserted){
   if(inserted)Object.assign(doc,copy(u.$setOnInsert||{}));
   Object.assign(doc,copy(u.$set||{}));
   for(const [key,val] of Object.entries(u.$inc||{}))doc[key]=(doc[key]||0)+val;
   for(const [key,val] of Object.entries(u.$max||{}))if(doc[key]===undefined||doc[key]<val)doc[key]=copy(val);
   for(const key of Object.keys(u.$unset||{}))delete doc[key];
 }
 return {docs,indexes,
   async createIndex(keys,options){indexes.push({keys,options});return 'index';},
   async updateMany(filter,update){let changed=0;for(const doc of docs.values())if(match(doc,filter)){change(doc,update,false);changed++;}return {modifiedCount:changed};},
   async findOne(filter){return copy([...docs.values()].find(d=>match(d,filter))||null);},
   async countDocuments(filter){return [...docs.values()].filter(d=>match(d,filter)).length;},
   async updateOne(filter,update,options={}){
     const doc=[...docs.values()].find(d=>match(d,filter));
     if(doc){const before=JSON.stringify(doc);change(doc,update,false);return {modifiedCount:Number(before!==JSON.stringify(doc)),matchedCount:1,upsertedCount:0};}
     if(!options.upsert)return {modifiedCount:0,matchedCount:0,upsertedCount:0};
     if(docs.has(filter._id)){const error=Error('duplicate');error.code=11000;throw error;}
     const added={_id:filter._id};change(added,update,true);docs.set(added._id,added);return {modifiedCount:0,matchedCount:0,upsertedCount:1};
   },
   async findOneAndUpdate(filter,update){const doc=[...docs.values()].filter(d=>match(d,filter)).sort((a,b)=>+a.createdAt-+b.createdAt)[0];if(!doc)return null;change(doc,update,false);return copy(doc);},
   async deleteOne(filter){const doc=[...docs.values()].find(d=>match(d,filter));if(doc)docs.delete(doc._id);return {deletedCount:doc?1:0};}
 };
}
function harness({key='key',failure=0}={}){
 let clock=+now,calls=0,providerFailure=failure;
 const env={GEMINI_API_KEY:key},collections={};
 const posts=new Map(),History={
   findById:id=>({select:()=>({lean:async()=>structuredClone(posts.get(id)||null)})}),
   async updateOne(filter,update){const post=posts.get(filter._id);if(!post)return {modifiedCount:0};if(filter.$or&&!match(post,filter))return {modifiedCount:0};Object.assign(post,structuredClone(update.$set||{}));return {modifiedCount:1};}
 };
 const service=install({mongoose:{connection:{readyState:1,collection:name=>collections[name]||(collections[name]=memoryCollection())}},History,
  CompRef:{find:()=>({select:()=>({lean:async()=>rivals})})},env,now:()=>new Date(clock),schedule:false,
  fetcher:async(url,options)=>{calls++;if(providerFailure)return {ok:false,status:providerFailure};
   const size=JSON.parse(options.body).generationConfig.responseSchema.properties.publications.minItems;
   return {ok:true,json:async()=>({candidates:[{finishReason:'STOP',content:{parts:[{text:JSON.stringify({publications:Array.from({length:size},(_,i)=>({publicationIndex:i,matches:[ownMatch]}))})}]}}]})};}});
 const add=async id=>{const p={...feed,_id:id,timestamp:new Date(clock)};posts.set(id,p);return service.enqueue(p,[sample]);};
 return {service,env,collections,posts,add,calls:()=>calls,advance:ms=>clock+=ms,setFailure:n=>providerFailure=n};
}
test('admin opt-in, bounded persistent samples, and success erase the temporary JPEGs',async()=>{
 const h=harness();assert.equal((await h.service.status()).enabled,false);
 assert.equal(await h.add('one'),false);assert.equal(await h.service.tick(),false);assert.equal(h.calls(),0);
 await assert.rejects(harness({key:''}).service.setEnabled(true,'admin'),/missing_key/);
 await h.service.setEnabled(true,'admin');assert.equal((await h.service.status()).enabled,true);
 assert.equal(await h.add('one'),true);assert.equal(h.posts.get('one').geminiReview.status,'queued');
 assert.equal(await h.service.tick(),true);assert.equal(h.calls(),1);
 assert.equal(h.posts.get('one').geminiReview.status,'checked');assert.equal(h.posts.get('one').geminiReview.matches[0].brandId,'OWN');
 assert.equal(h.collections.instagram_gemini_jobs.docs.size,0);
 assert.ok(h.collections.instagram_gemini_jobs.indexes.some(x=>x.options?.expireAfterSeconds===0));
 assert.equal(await h.service.canSample(h.posts.get('one')),false);
 for(let i=0;i<MAX_QUEUE;i++)assert.equal(await h.add('q'+i),true);
 assert.equal(await h.add('overflow'),false);
 await h.service.setEnabled(false,'admin');assert.equal(await h.service.tick(),false);assert.equal(h.calls(),1);
});
test('quota and provider cooldown survive repeated ticks; disabled integration makes no requests',async()=>{
 const h=harness({failure:429});await h.service.setEnabled(true,'admin');await h.add('one');
 assert.equal(await h.service.tick(),true);assert.equal(h.calls(),1);assert.equal(h.posts.get('one').geminiReview.status,'queued');
 assert.equal((await h.service.status()).used,1);
 assert.equal(await h.service.tick(),false);assert.equal(h.calls(),1);
 h.advance(6*3600000);h.setFailure(0);assert.equal(await h.service.tick(),true);assert.equal(h.calls(),2);
 assert.equal(h.posts.get('one').geminiReview.status,'checked');
 const q=harness();await q.service.setEnabled(true,'admin');
 for(let i=0;i<DAILY_LIMIT;i++)assert.equal(await q.service.reserve(now),true);
 assert.equal(await q.service.reserve(now),false);await q.add('held');
 assert.equal(await q.service.tick(),false);assert.equal(q.calls(),0);assert.equal((await q.service.status()).pending,1);
 q.advance(86400000);assert.equal(await q.service.tick(),true);assert.equal(q.calls(),1);
});
test('modified scripts parse and UI includes explicit free-tier confirmation',()=>{
 for(const p of ['server/instagram-gemini.js','server/instagram-visual.js','server/instagram-visual-queue.js','server/instagram-report.js','public/instagram-report.js'])new vm.Script(fs.readFileSync(p,'utf8'),{filename:p});
 const ui=fs.readFileSync('public/instagram-report.js','utf8'),server=fs.readFileSync('server/instagram-report.js','utf8');
 assert.match(ui,/confirmedFreeTier:enabled/);assert.match(server,/gemini-settings',options\.requireAdmin/);
 assert.match(server,/confirmedFreeTier!==true/);assert.match(ui,/без автоматического зачёта/);
});
test('clear exact AI lettering may be applied automatically; weak and misspelled candidates never earn credits',()=>{
 const brands=publicBrands(rivals);
 const matches=decode(payload([{...ownMatch,visibleText:'IDEAL FLOOR',confidence:99},
   {brandIndex:1,sampleIndex:0,method:'lettering',visibleText:'RIMI',confidence:98},
   {brandIndex:2,sampleIndex:0,method:'logo',visibleText:'EBN',confidence:100}]),brands,[sample]);
 assert.equal(matches[0].verified,true);assert.equal(matches[1].verified,true);assert.equal(matches[2].verified,undefined);
 const [post]=classify([{...feed,geminiReview:{matches}}],[],competitorDirectory(rivals));
 assert.equal(post.ideal,true);assert.equal(post.autoRecognized,true);assert.deepEqual(post.brands,['RIMI']);assert.equal(credits([post]),1);
 assert.deepEqual(classify([{...feed,geminiReview:{matches}}],[],[])[0].brands,[]);
 for(const patch of [{confidence:97},{visibleText:'IDEAL'},{confidence:101}]){
  const result=decode(payload([{...ownMatch,visibleText:'IDEAL FLOOR',confidence:99,...patch}]),brands,[sample]);
  assert.equal(result[0].verified,undefined);
 }
 const retained=decode(payload([{...ownMatch,visibleText:'IDEAL FLOOR',confidence:99},
  {...ownMatch,sampleIndex:1,method:'logo',visibleText:'IDEAL',confidence:70}]),brands,[sample,{...sample,seconds:9}]);
 assert.equal(retained[0].verified,true);assert.equal(retained[0].method,'lettering');
});
test('saved public stories remain eligible, and unfinished AI work survives a multi-day absence',async()=>{
 assert.equal(eligible({...feed,kind:'story',permalink:'https://www.instagram.com/stories/dealer/123456789/',mediaArchive:{state:'stored'}},now),true);
 const h=harness();await h.service.setEnabled(true,'admin');await h.add('saved');
 const job=h.collections.instagram_gemini_jobs.docs.get('saved');assert.equal(job.expiresAt,undefined);
 h.advance(7*86400000);assert.equal((await h.service.status()).pending,1);
 assert.equal(await h.service.tick(),true);assert.equal(h.posts.get('saved').geminiReview.status,'checked');
});
test('sixteen publications share one quota reservation and retain separate durable results',async()=>{
 const h=harness();await h.service.setEnabled(true,'admin');
 for(let i=0;i<16;i++)assert.equal(await h.add('batch'+i),true);
 assert.equal(await h.service.tick(),true);assert.equal(h.calls(),1);
 assert.equal((await h.service.status()).used,1);assert.equal((await h.service.status()).pending,0);
 for(let i=0;i<16;i++)assert.equal(h.posts.get('batch'+i).geminiReview.status,'checked');
});
test('prepared public story frames persist even while AI is disabled and disappear only after a successful response',async()=>{
 const h=harness();
 const post={...feed,_id:'story',kind:'story',permalink:'https://www.instagram.com/stories/dealer/123456789/',mediaArchive:{state:'sampled'}};
 h.posts.set(post._id,post);
 assert.equal(await h.service.enqueue(post,[sample],{prepared:true}),true);
 assert.equal(h.posts.get('story').geminiReview.coverage,'representative');
 assert.equal(await h.service.tick(),false);assert.equal(h.calls(),0);
 assert.equal(h.collections.instagram_gemini_jobs.docs.size,1);
 await h.service.setEnabled(true,'admin');h.advance(7*86400000);
 assert.equal(await h.service.tick(),true);assert.equal(h.posts.get('story').geminiReview.coverage,'representative');
 assert.equal(h.collections.instagram_gemini_jobs.docs.size,0);
});
