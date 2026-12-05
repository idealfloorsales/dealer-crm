'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {normalizeItems}=require('../server/instagram-stories');
const {classify,productDirectory}=require('../server/instagram-report');
const {credits}=require('../public/instagram-accounts');
const now=new Date('2026-11-30T12:00:00Z');
const item=(extra={})=>({status:'ok',source:'story',username:'dealer',storyId:'123456789',postedAt:'2026-11-30T11:00:00Z',mediaType:'image',imageUrl:'https://scontent.cdninstagram.com/image.jpg',...extra});
test('normalizes valid stories, retains only safe CDN URLs and deduplicates by account/id',()=>{
 const result=normalizeItems([item(),item(),item({imageUrl:'http://127.0.0.1/private',storyId:'123456780'})],['dealer'],now);
 assert.equal(result.posts.length,2);assert.equal(result.posts[0].kind,'story');
 assert.equal(result.posts[0].visualInput.assets[0].url,'https://scontent.cdninstagram.com/image.jpg');
 assert.equal(result.posts[1].visualInput.assets.length,0);
 assert.equal(result.posts[1].visualInput.incomplete,true);
 assert.ok(!JSON.stringify(result).includes('127.0.0.1'));
});
test('rejects other accounts, highlights, expired items and invalid dates without calling these an empty history',()=>{
 const result=normalizeItems([item({username:'unrequested'}),item({source:'highlight'}),item({postedAt:'2026-10-01T00:00:00Z'}),item({postedAt:'invalid'})],['dealer','other'],now);
 assert.equal(result.posts.length,0);assert.equal(result.rejected,4);
 assert.equal(result.accounts[0].status,'partial');assert.equal(result.accounts[1].status,'missing');
 const empty=normalizeItems([{username:'dealer',status:'no_active_stories'},{username:'other',status:'private'}],['dealer','other'],now);
 assert.deepEqual(empty.accounts.map(a=>a.status),['no_active_stories','private']);
});
test('stories share the account-day credit with posts, while different accounts count separately and TRIUMPH alone earns none',()=>{
 const result=normalizeItems([item({mentions:['ideafloor.kz']}),item({storyId:'123456781',mentions:['triumph']}),item({username:'other',storyId:'123456782',hashtags:['8EH34-711']})],['dealer','other'],now);
 const posts=classify([...result.posts,{id:'post1',username:'dealer',timestamp:now,caption:'IDEAL FLOOR'}],productDirectory([{sku:'8EH34-711',name:'Дуб Миндаль'}]),[]);
 assert.equal(posts.filter(p=>p.ideal).length,3);assert.equal(credits(posts),2);
 assert.equal(posts[1].ideal,false);assert.equal(posts[0].kind,'story');
 assert.ok(!JSON.stringify(posts).includes('cdninstagram'));
});

const {cycleHandles,mergeAccounts,cycleProgress,batchInput,retryPause}=require('../server/instagram-stories');
test('full dealer cycles include every unique handle, irrespective of city',()=>{
 const dealers=Array.from({length:75},(_,i)=>({city:i%2?'Астана':'Актобе',instagram:'dealer'+i,instagram_extra:i===1?['dealer0']:[]}));
 const handles=cycleHandles(dealers,[{username:'dealer0',status:'received',checkedAt:now}]);
 assert.equal(handles.length,75);assert.equal(handles.at(-1),'dealer0');
 const batches=[];for(let i=0;i<handles.length;i+=10)batches.push(batchInput(handles.slice(i)));
 assert.equal(batches.length,8);assert.equal(batches.at(-1).usernames.length,5);
 assert.deepEqual(batches.flatMap(b=>b.usernames).sort(),handles.slice().sort());
 assert.ok(batches.every(b=>b.usernames.length<=10&&b.maxItems===50&&!b.saveMedia&&!b.includeHighlights));
});
test('progress counts unavailable separately and never counts earlier cycles as fresh',()=>{
 const old=new Date(+now-3600000);
 const merged=mergeAccounts([{username:'a',status:'received',checkedAt:old},{username:'b',status:'received',checkedAt:old}],
   [{username:'a',status:'no_active_stories',checkedAt:now},{username:'c',status:'missing',checkedAt:now}]);
 assert.equal(merged.length,3);
 assert.deepEqual(cycleProgress(merged,['a','b','c','d'],now),{target:4,attempted:2,verified:1,unavailable:1});
 assert.deepEqual(cycleProgress(merged,['c'],now),{target:1,attempted:1,verified:0,unavailable:1});
});
test('quota and authentication pause daily; rate limits retain hourly backoff',()=>{
 assert.equal(retryPause('apify_http_402'),86400000);
 assert.equal(retryPause('not-enough-usage-to-run-paid-actor'),86400000);
 assert.equal(retryPause('invalid-token'),86400000);
 assert.equal(retryPause('apify_http_429'),3600000);
 assert.equal(retryPause('request_failed'),86400000);
});

const vm=require('node:vm');
const fs=require('node:fs');
const {createRequire}=require('node:module');
function monitorHarness(count,failLaunch=false){
 const source=fs.readFileSync(require.resolve('../server/instagram-stories'),'utf8');
 let clock=+now,doc=null,sequence=0;
 const launches=[],launchRequests=[],runs=new Map(),archived=[];
 const copy=x=>x==null?x:structuredClone(x);
 function apply(update){
   Object.assign(doc,copy(update.$set||{}));
   for(const key of Object.keys(update.$unset||{}))delete doc[key];
   for(const [key,value] of Object.entries(update.$inc||{}))doc[key]=(doc[key]||0)+value;
 }
 const model={
   findById(){return {lean:async()=>copy(doc)};},
   async updateOne(filter,update,options={}){
     if(!doc){if(options.upsert)doc={_id:filter._id,...copy(update.$setOnInsert||{})};return {matchedCount:0};}
     if(filter.leaseId&&filter.leaseId!==doc.leaseId)return {matchedCount:0};
     if(filter.state&&filter.state!==doc.state)return {matchedCount:0};
     if(filter.leaseUntil&&!(+doc.leaseUntil<+filter.leaseUntil.$lt))return {matchedCount:0};
     for(const key of ['actorId','runId'])if(filter[key]?.$exists===false&&doc[key]!==undefined)return {matchedCount:0};
     if(filter.$or?.some(f=>f.leaseUntil)&&doc.leaseUntil&&+doc.leaseUntil>=clock)return {matchedCount:0};
     apply(update);return {matchedCount:1};
   },
   findOneAndUpdate(filter,update){
     return {lean:async()=>{
       if(!doc||doc.state==='starting'||(doc.leaseUntil&&+doc.leaseUntil>=clock)||(doc.nextRunAt&&+doc.nextRunAt>clock))return null;
       apply(update);return copy(doc);
     }};
   }
 };
 const dealers=Array.from({length:count},(_,i)=>({instagram:'dealer'+i}));
 const request=async(url,options)=>{
   if(url.includes('/actors/')){
     launchRequests.push({url,method:options.method});
     const input=JSON.parse(options.body);launches.push(input);
     if(failLaunch===404)return {ok:false,status:404,json:async()=>({error:{type:'record-not-found',message:'Actor with this name was not found'}})};
     if(failLaunch)return {ok:false,status:402,json:async()=>({error:{type:'not-enough-usage-to-run-paid-actor'}})};
     const id='run'+(++sequence);runs.set(id,input);
     return {ok:true,json:async()=>({data:{id}})};
   }
   if(url.includes('/actor-runs/')){
     const id=url.split('/').at(-1);
     return {ok:true,json:async()=>({data:{status:'SUCCEEDED',defaultDatasetId:id,finishedAt:new Date(clock).toISOString(),usageTotalUsd:0.003}})};
   }
   const id=url.split('/datasets/')[1].split('/')[0],input=runs.get(id);
   return {ok:true,json:async()=>input.usernames.map(username=>({username,status:'no_active_stories'}))};
 };
 const module={exports:{}};
 const context={module,exports:module.exports,require:createRequire(require.resolve('../server/instagram-stories')),
   process:{env:{APIFY_TOKEN:'test-token'}},console:{info(){},warn(){}},fetch:request,AbortSignal,
   Date:class extends Date{constructor(...args){super(...(args.length?args:[clock]));}static now(){return clock;}},
   setTimeout:()=>({unref(){}}),setInterval:()=>({unref(){}})};
 vm.runInNewContext(source,context);
 const monitor=module.exports.install({mongoose:{Schema:class{},model:()=>model,connection:{readyState:1}},
   Dealer:{find:()=>({select:()=>({lean:async()=>dealers})})},getWorkingDealerFilter:x=>x,
   archive:async(...args)=>archived.push(args),app:{get(){}},requireAdmin(){}});
 return {monitor,launches,launchRequests,archived,advance:ms=>clock+=ms,document:()=>copy(doc),setNextRunAt:value=>{doc.nextRunAt=value;},setJob:value=>{doc=copy(value);},setLegacyMissing:()=>{doc.state='failed';doc.error='apify_http_404';delete doc.runId;}};
}
test('story launches use the permanent Actor ID with the proven build and existing spending limit',async()=>{
 const h=monitorHarness(10);
 await h.monitor.tick();
 assert.equal(h.launchRequests.length,1);
 const request=h.launchRequests[0],url=new URL(request.url);
 assert.equal(request.method,'POST');
 assert.equal(url.origin,'https://api.apify.com');
 assert.equal(url.pathname,'/v2/actors/K9fzgWN0Vx7SDEWxS/runs');
 assert.equal(url.searchParams.get('build'),'0.1.13');
 assert.equal(url.searchParams.get('maxTotalChargeUsd'),'0.2');
 assert.equal(url.searchParams.has('token'),false);
 assert.equal((await h.monitor.status()).state,'running');
});
test('the old slug failure recovers once without waiting another day',async()=>{
 const h=monitorHarness(10);
 h.setJob({_id:'apify-stories-monitor-v2',state:'provider_unavailable',error:'actor_unavailable',nextRunAt:new Date(+now+86400000)});
 await h.monitor.tick();
 assert.equal(h.launches.length,1);
 assert.equal(h.document().actorId,'K9fzgWN0Vx7SDEWxS');
 await h.monitor.tick();await h.monitor.tick();
 assert.equal(h.launches.length,1);assert.equal((await h.monitor.status()).state,'completed');
});
test('recovery never restarts existing runs, uncertain launches or active leases',async()=>{
 for(const extra of [{runId:'existing-run'},{error:'launch_uncertain'},{state:'starting'},{leaseUntil:new Date(+now+300000)}]){
  const h=monitorHarness(10);
  h.setJob({_id:'apify-stories-monitor-v2',state:'failed',error:'apify_http_404',nextRunAt:new Date(+now+86400000),...extra});
  await h.monitor.tick();assert.equal(h.launches.length,0);
 }
});
test('scheduler automatically completes the 75-account cycle and resumes only at the next interval',async()=>{
 const h=monitorHarness(75);
 for(let i=0;i<16;i++)await h.monitor.tick();
 assert.equal(h.launches.length,8);assert.equal(h.launches.flatMap(x=>x.usernames).length,75);
 let status=await h.monitor.status();
 assert.equal(status.state,'completed');assert.equal(status.progress.verified,75);assert.equal(status.progress.target,75);
 assert.ok(Math.abs(status.costUsd-0.024)<1e-9);
 await h.monitor.tick();assert.equal(h.launches.length,8);
 assert.equal(status.intervalHours,24);
 h.advance(4*3600000);await h.monitor.tick();assert.equal(h.launches.length,8);
 h.advance(19*3600000);await h.monitor.tick();assert.equal(h.launches.length,8);
 h.advance(3600000);await h.monitor.tick();assert.equal(h.launches.length,9);
 status=await h.monitor.status();assert.equal(status.state,'running');assert.equal(status.progress.attempted,0);
});
test('provider quota refusal persists a pause and prevents repeated paid launches',async()=>{
 const h=monitorHarness(75,true);
 await h.monitor.tick();assert.equal(h.launches.length,1);
 const status=await h.monitor.status();
 assert.equal(status.state,'quota_paused');assert.equal(status.progress.attempted,0);
 assert.equal(+new Date(status.nextRunAt)-+now,24*3600000);
 h.advance(4*3600000);await h.monitor.tick();assert.equal(h.launches.length,1);
});

test('an existing four-hour deadline is migrated without launching an extra cycle',async()=>{
 const h=monitorHarness(10);
 await h.monitor.tick();await h.monitor.tick();
 assert.equal(h.launches.length,1);
 h.setNextRunAt(new Date(+now+4*3600000));
 assert.equal(+new Date((await h.monitor.status()).nextRunAt),+now+86400000);
 h.advance(4*3600000);await h.monitor.tick();
 assert.equal(h.launches.length,1);
 assert.equal(+new Date(h.document().nextRunAt),+now+86400000);
 h.advance(20*3600000);await h.monitor.tick();
 assert.equal(h.launches.length,2);
});

// A missing configured Actor is an integration issue, never an empty successful scan.
test('missing story Actor is reported separately and does not launch repeatedly',async()=>{
 const h=monitorHarness(75,404);
 await h.monitor.tick();
 let status=await h.monitor.status();
 assert.equal(status.state,'provider_unavailable');assert.equal(status.error,'actor_unavailable');
 assert.equal(status.progress.attempted,0);assert.equal(h.archived.length,0);
 assert.equal(+new Date(status.nextRunAt)-+now,86400000);
 await h.monitor.tick();h.advance(3600000);await h.monitor.tick();assert.equal(h.launches.length,1);
 h.setLegacyMissing();status=await h.monitor.status();assert.equal(status.state,'provider_unavailable');
});
test('archive upgrade recovers only current allowed story locators with bounded read-only provider calls',async()=>{
 const {recoverRecentMedia}=require('../server/instagram-stories'),calls=[],archived=[];
 const actor='K9fzgWN0Vx7SDEWxS';
 const run=(id,extra={})=>({actId:actor,status:'SUCCEEDED',defaultDatasetId:id,finishedAt:now,...extra});
 const result=await recoverRecentMedia({now,usernames:['dealer'],archive:async(u,p)=>archived.push([u,p]),request:async(url,options)=>{
  calls.push(url);assert.equal(options,undefined);assert.ok(!url.includes('token='));
  if(url.startsWith('actors/'))return {data:{items:[run('dataset1'),run('dataset2'),run('dataset3',{actId:'another'}),run('dataset4',{finishedAt:new Date(+now-30*3600000)}),run('../invalid')]}};
  return [item(),item({username:'other'}),item({source:'highlight'}),item({postedAt:new Date(+now-28*3600000).toISOString()})];
 }});
 assert.deepEqual(result,{datasets:2,posts:1});assert.equal(calls.length,3);assert.equal(archived.length,1);
 assert.equal(archived[0][0],'dealer');assert.equal(archived[0][1][0].visualInput.assets[0].url,'https://scontent.cdninstagram.com/image.jpg');
 assert.equal(archived[0][1][0].kind,'story');assert.equal(archived[0][1][0].timestamp.toISOString(),'2026-11-30T11:00:00.000Z');
});
