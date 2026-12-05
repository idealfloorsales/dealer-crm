'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {refreshQueuedInput,claimPlan,pollDelay,install}=require('../server/instagram-visual-queue');
const {classify}=require('../server/instagram-report');
const {credits,audit}=require('../public/instagram-accounts');
const {installReview,parseReview}=require('../server/instagram-review');
const fs=require('node:fs');
const vm=require('node:vm');
const now=new Date('2026-12-02T05:00:00Z');
test('fresh signed locators preserve remaining slides and video frame cursor',()=>{
 const current={assets:[{slide:2,video:true,url:'old',thumbnail:'old-cover',progress:{revision:2,nextFrame:6,textAt:2}}, {slide:3,video:false,url:'old-image'}],examined:true,incomplete:true};
 const fresh={assets:[{slide:1,video:false,url:'already-finished'},{slide:2,video:true,url:'new',thumbnail:'new-cover'},{slide:3,video:false,url:'new-image'}]};
 const updated=refreshQueuedInput(current,fresh);
 assert.deepEqual(updated.assets.map(a=>a.slide),[2,3]);assert.equal(updated.assets[0].url,'new');
 assert.deepEqual(updated.assets[0].progress,current.assets[0].progress);
 assert.equal(updated.incomplete,true);assert.equal(updated.examined,true);
 assert.equal(current.assets[0].url,'old');assert.equal(refreshQueuedInput(updated,fresh),null);
 assert.equal(refreshQueuedInput(current,{assets:[]}),null);
});
test('fresh stories and recent feed outrank stale backlog, but older items have a turn',()=>{
 const normal=claimPlan(now,1),fair=claimPlan(now,4);
 assert.equal(normal[0].kind,'story');assert.equal(+normal[0].timestamp.$gte,+now-86400000);
 assert.equal(+normal[1].timestamp.$gte,+now-72*3600000);
 assert.deepEqual(fair[0],{});assert.deepEqual(normal.at(-1),{});
 assert.equal(pollDelay(true,2000),5000);assert.equal(pollDelay(true,40000),30000);assert.equal(pollDelay(false,1),30000);
});
test('manual confirmation does not duplicate incentive days and removing it preserves automatic matches',()=>{
 const reel={username:'decordoma.01',id:'18046307849837143',timestamp:'2026-11-30T07:43:32Z',caption:'Идеальный ламинат от IDEAL FLOOR',permalink:'https://www.instagram.com/reel/DgW5K5gSPhv/'};
 const unknown={...reel,id:'18046307849837144',caption:'',manualReview:{confirmed:true},visual:{status:'partial'}};
 const rows=classify([reel,unknown],[],[]);
 assert.deepEqual(rows.map(p=>p.ideal),[true,true]);assert.equal(rows[1].manualConfirmed,true);assert.equal(credits(rows),1);
 const report=audit([{usernames:['decordoma.01'],posts:rows}],'2026-11');
 assert.equal(report.matched,2);assert.equal(report.credits,1);assert.equal(report.manualMatched,1);assert.equal(report.textMatched,1);
 assert.equal(classify([{...unknown,manualReview:{confirmed:false}}],[],[])[0].ideal,false);
 assert.equal(classify([{...reel,manualReview:{confirmed:false}}],[],[])[0].ideal,true);
});
test('review input validation rejects unknown identifiers and untrusted decision values',()=>{
 const valid={username:'decordoma.01',id:'18046307849837143',confirmed:true,reason:'Логотип виден на упаковке'};
 assert.deepEqual(parseReview(valid),valid);
 for(const patch of [{username:'../bad'},{id:'abc'},{confirmed:'true'},{reason:''},{reason:'x'.repeat(301)}])assert.equal(parseReview({...valid,...patch}),null);
});
test('admin review is scoped, reversible, recorded atomically, and cannot invent a publication',async()=>{
 let route,adminGuard=()=>{},document={_id:'post',manualReview:null},writes=[];
 const History={findOne:filter=>({select:()=>({lean:async()=>filter.id==='18046307849837143'?document:null})}),
 updateOne:async(filter,update)=>{writes.push({filter,update});document={...document,manualReview:update.$set.manualReview};return {matchedCount:1}}};
 const Dealer={find:()=>({select:()=>({lean:async()=>[{instagram:'@decordoma.01'}]})})};
 installReview({app:{put:(path,guard,fn)=>{assert.equal(path,'/api/instagram/report/review');assert.equal(guard,adminGuard);route=fn;}},History,Dealer,
 getWorkingDealerFilter:x=>x,getDealerFilter:()=>({}),requireAdmin:adminGuard});
 async function send(body){const res={statusCode:200,status(code){this.statusCode=code;return this},json(payload){this.payload=payload;return this}};await route({body,user:{id:'admin1'}},res);return res;}
 const valid={username:'decordoma.01',id:'18046307849837143',confirmed:true,reason:'Логотип виден'};
 assert.equal((await send({...valid,username:'other'})).statusCode,404);
 assert.equal((await send({...valid,id:'11111'})).statusCode,404);assert.equal(writes.length,0);
 assert.equal((await send(valid)).payload.confirmed,true);assert.equal(writes.length,1);
 assert.equal(writes[0].update.$set.manualReview.reviewedBy,'admin1');
 assert.deepEqual(writes[0].update.$push.manualReviewHistory,writes[0].update.$set.manualReview);
 assert.equal((await send(valid)).payload.unchanged,true);assert.equal(writes.length,1);
 assert.equal((await send({...valid,confirmed:false,reason:'Решение пересмотрено'})).payload.confirmed,false);
 assert.equal(writes.length,2);assert.equal(writes[1].filter['manualReview.confirmed'],true);
});
test('modified frontend and server scripts parse and existing review controls are admin gated',()=>{
 for(const p of ['server.js','server/instagram-report.js','server/instagram-monitor.js','server/instagram-visual-queue.js','server/instagram-review.js','public/instagram-report.js','public/instagram-accounts.js'])new vm.Script(fs.readFileSync(p,'utf8'),{filename:p});
 const ui=fs.readFileSync('public/instagram-report.js','utf8');
 assert.match(ui,/review&&data\.canReview/);assert.match(ui,/Все полученные материалы за месяц/);
 assert.match(ui,/Зачётные дни/);
});

test('queue refresh uses compare-and-set and keeps existing work; active leases are never renewed',async()=>{
 const calls=[],due=new Date('2026-12-01T00:00:00Z');
 const input={assets:[{video:true,slide:0,url:'old',progress:{revision:2,nextFrame:18,textAt:8}}]};
 const History={
  bulkWrite:async writes=>calls.push({writes}),
  find:filter=>{calls.push({find:filter});return {select:()=>({lean:async()=>[{_id:'doc',id:'18046307849837143',visualInput:input,visualDue:due}]})}},
  updateMany:async(filter,update)=>calls.push({filter,update})
 };
 const q=install({History,Product:{},mongoose:{connection:{readyState:0}}});
 await q.enqueue('shop',[{id:'18046307849837143',visualInput:{assets:[{video:true,slide:0,url:'new'}]}},{id:'18046307849837144',textMatch:true}]);
 assert.deepEqual(calls[1].find.visualLease,{$exists:false});
 const update=calls[2].writes[0].updateOne;
 assert.deepEqual(update.filter.visualLease,{$exists:false});assert.equal(update.filter.visualDue,due);
 assert.equal(update.update.$set.visualInput.assets[0].url,'new');assert.equal(update.update.$set.visualInput.assets[0].progress.nextFrame,18);
 assert.equal(update.update.$set.visualDue,undefined);
 assert.deepEqual(calls[3].filter.id.$in,['18046307849837144']);
});
test('queue does not start OCR under memory pressure and stores a matched job only under its lease',async()=>{
 let calls=[],capacity=false,recognitions=0,lease;
 const History={
  findOneAndUpdate:(filter,update)=>{calls.push(filter);lease=update.$set.visualLease;return {select:()=>({lean:async()=>({_id:'fresh',kind:'post',visualInput:{assets:[{url:'new',video:false,slide:0}]}})})}},
  updateOne:async(filter,update)=>{calls.push({filter,update});return {modifiedCount:1}}
 };
 const q=install({History,Product:{distinct:async()=>[]},mongoose:{connection:{readyState:1}},canRun:()=>capacity,
   recognize:async()=>{recognitions++;return {status:'matched',method:'logo',source:'photo',slide:0}}});
 assert.equal(await q.tick(),false);assert.equal(calls.length,0);capacity=true;
 assert.equal(await q.tick(),true);assert.equal(recognitions,1);
 assert.equal(calls[0]['visual.status'],'queued');assert.equal(calls[0].kind,'story');
 assert.deepEqual(calls[1].filter,{_id:'fresh',visualLease:lease});
 assert.equal(calls[1].update.$set.visual.status,'matched');
});
test('completed representative AI checks release queued local work without losing existing own-brand evidence',async()=>{
 for(const matched of [false,true]){
  let saved,lease,scans=0;
  const row={_id:'story',kind:'story',visual:matched?{status:'matched',method:'logo'}:{status:'queued'},
   geminiReview:{status:'checked',coverage:'representative'}};
  const queue=install({History:{findOneAndUpdate(f,u){lease=u.$set.visualLease;return {select:()=>({lean:async()=>row})};},
   async updateOne(filter,update){saved={filter,update};return {modifiedCount:1};}},Product:{distinct:async()=>[]},
   mongoose:{connection:{readyState:1}},canRun:()=>true,recognize:async()=>{scans++;}});
  assert.equal(await queue.tick(),true);assert.equal(scans,0);assert.equal(saved.filter.visualLease,lease);
  assert.equal(saved.update.$unset.visualInput,1);assert.equal(saved.update.$set['competitorVisual.status'],'sampled');
  assert.equal(saved.update.$set.visual?.status,matched?undefined:'no_match');
 }
});
