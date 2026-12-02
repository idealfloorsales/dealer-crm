'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {catalog,logoGroups,readCompetitorPrint,mergeEvidence,geometry}=require('../server/instagram-competitor-vision');
const {classify,competitorDirectory}=require('../server/instagram-report');
const {analyzeMulti}=require('../server/instagram-visual');
const {checkMultiBatch,enqueueMulti}=require('../server/instagram-visual-queue');
const {credits}=require('../public/instagram-accounts');
const fs=require('node:fs'),vm=require('node:vm');
const now=new Date('2026-12-02T05:00:00Z');
const logo='data:image/png;base64,YWJj';
const records=[{_id:'rimi',name:'RIMI'},{_id:'ebm',name:'EBM',logoUrl:logo},{_id:'ideal',name:'Ideal'},{_id:'china',name:'Китай'}];
const blocks=text=>[{paragraphs:[{lines:[{words:text.split(' ').map(t=>({text:t,confidence:97}))}]}]}];
test('global directory covers unlisted brands and ignores generic country labels; duplicate logos are not counted twice',()=>{
 const d=catalog(records);assert.equal(d.records.length,3);assert.equal(d.records.find(r=>r.id==='rimi').logoUrl,'');
 assert.equal(logoGroups([...d.records,{id:'dup',name:'Other brand',logoUrl:logo}]).length,0);
 const grouped=logoGroups([{id:'base',name:'Kronopol',logoUrl:logo},{id:'eh',name:'Kronopol (EH)',logoUrl:logo}]);
 assert.equal(grouped.length,1);assert.equal(grouped[0].id,'base');
 assert.notEqual(catalog([{_id:'rimi',name:'RIMI',logoUrl:logo}]).revision,catalog([{_id:'rimi',name:'RIMI'}]).revision);
});
test('exact high-confidence printed brand names work without reference logos; generic Ideal and fragments do not',()=>{
 const d=catalog(records).records;
 assert.deepEqual(readCompetitorPrint(blocks('RIMI EBM'),d).map(r=>r.brandId),['rimi','ebm']);
 assert.deepEqual(readCompetitorPrint(blocks('IDEAL FLOOR RIMIX rimi Китай'),d),[]);
 assert.deepEqual(readCompetitorPrint([{paragraphs:[{lines:[{words:[{text:'RIMI',confidence:50}]}]}]}],d),[]);
});
test('own brand and multiple competitors can coexist on one publication without changing the daily credit',()=>{
 const post={username:'shop',id:'1',timestamp:now,caption:'IDEAL FLOOR',textMatch:true,competitorVisual:{status:'complete',matches:[{brandId:'ebm',method:'logo',source:'frame',seconds:5},{brandId:'rimi',method:'lettering',source:'photo'}]}};
 const d=competitorDirectory(records);
 const [row]=classify([post],[],d);
 assert.equal(row.ideal,true);assert.deepEqual(row.brands,['RIMI','EBM']);assert.equal(row.competitorEvidence.length,2);assert.equal(credits([row]),1);
 const [hidden]=classify([post],[],[]);assert.deepEqual(hidden.brands,[]);assert.deepEqual(hidden.competitorEvidence,[]);assert.equal(hidden.competitorStatus,undefined);
 const [onlyRival]=classify([{...post,textMatch:false,caption:''}],[],d);assert.equal(onlyRival.ideal,false);assert.equal(credits([onlyRival]),0);
});
test('multiple slides and later video frames are examined even after the own brand is found',async()=>{
 const input={assets:[{url:'one',video:false,slide:1},{url:'two',video:true,slide:2}],multiRevision:'v'};
 const result=await analyzeMulti(input,async (buffer,options)=>buffer==='one'?{own:{method:'logo'},rivals:[]}:{own:null,rivals:[{brandId:buffer,method:'logo'}]},'',async u=>u,
 async function*(){yield {buffer:'rimi',seconds:0,nextFrame:1,complete:false};yield {buffer:'ebm',seconds:1,nextFrame:2,complete:true};});
 assert.equal(result.ownEvidence.status,'matched');assert.deepEqual(result.competitorMatches.map(m=>m.brandId),['rimi','ebm']);assert.equal(result.competitorMatches[1].seconds,1);
});
test('resuming batches keeps own evidence and all rivals even when later media are unavailable',async()=>{
 const start={assets:[{url:'one',video:false,slide:1},{url:'two',video:true,slide:2}],multiRevision:'v'};
 const one=await checkMultiBatch(start,[],async()=>({status:'no_match',ownEvidence:{status:'matched',method:'logo'},competitorMatches:[{brandId:'rimi',method:'lettering'}]}),records);
 assert.equal(one.remaining.ownEvidence.status,'matched');
 const two=await checkMultiBatch(one.remaining,[],async()=>({status:'unavailable'}),records);
 assert.equal(two.result.status,'partial');assert.equal(two.result.ownEvidence.status,'matched');assert.equal(two.result.competitorMatches[0].brandId,'rimi');
 assert.equal(mergeEvidence([{brandId:'rimi',method:'lettering'}],[{brandId:'rimi',method:'logo'}])[0].method,'logo');
});
test('caption-confirmed posts are queued for competitors without clearing known own matches or an active lease',async()=>{
 let writes=[];const rows=[{_id:'1',id:'1',visual:{status:'matched',method:'logo'}},{_id:'2',id:'2',visualLease:'live',visualDue:new Date(+now+60000)}];
 const h={find:()=>({select:()=>({lean:async()=>rows})}),bulkWrite:async w=>writes=w};
 const posts=rows.map(r=>({id:r.id,textMatch:true,visualInput:{assets:[{url:'new',video:false,slide:0}]}}));
 await enqueueMulti(h,'shop',posts,catalog(records),now);
 assert.equal(writes.length,1);assert.equal(writes[0].updateOne.filter._id,'1');
 assert.equal(writes[0].updateOne.update.$set.competitorVisual.status,'queued');assert.equal(writes[0].updateOne.update.$set.visual,undefined);
});
test('geometric logo evidence requires multiple spread-out consistent matches',()=>{
 const pairs=Array.from({length:12},(_,i)=>{const x=20+(i%4)*35,y=20+Math.floor(i/4)*25;return {a:{x,y},b:{x:x*1.1+10,y:y*1.1+20}}});
 assert.equal(geometry(pairs,110,60),true);
 assert.equal(geometry(pairs.slice(0,4),110,60),false);
 assert.equal(geometry(pairs.map((p,i)=>({...p,b:{x:i*2,y:i*2}})),110,60),false);
});
test('new competitor UI and server scripts parse',()=>{
 for(const p of ['server/instagram-competitor-vision.js','server/instagram-visual.js','server/instagram-visual-queue.js','server/instagram-report.js','public/instagram-report.js','public/competitors.js'])new vm.Script(fs.readFileSync(p,'utf8'),{filename:p});
 assert.match(fs.readFileSync('public/instagram-report.html','utf8'),/value="unlisted"/);
});

test('partial OCR preserves a detected logo and marks the visual pass incomplete',async()=>{
 const result=await analyzeMulti({assets:[{url:'image',video:false,slide:0}]},async()=>({own:null,rivals:[{brandId:'ebm',method:'logo'}],incomplete:true}),'',async u=>u);
 assert.equal(result.status,'partial');assert.equal(result.competitorMatches[0].brandId,'ebm');
});

test('longer competitor batches retain half-second sample schedule and exact checkpoint',async()=>{
 const {analyzeMulti,MULTI_FRAME_BATCH,FRAME_STEP}=require('../server/instagram-visual');
 assert.equal(FRAME_STEP,.5);assert.equal(MULTI_FRAME_BATCH,18);
 let budget,checkpoints=[];
 const out=await analyzeMulti({assets:[{url:'video',video:true,slide:0}]},async()=>({own:null,rivals:[]}),'',async()=>Buffer.from('video'),
 async function*(b,d,opts){budget=opts.frameBudget;for(let i=0;i<budget;i++)yield {buffer:'frame',seconds:i*.5,nextFrame:i+1,complete:false};},p=>checkpoints.push(p));
 assert.equal(budget,18);assert.equal(out.remaining.assets[0].progress.nextFrame,18);assert.equal(checkpoints.length,18);
});
test('byte-identical frames reuse results only with identical recognition settings; changed or incomplete frames still run',async()=>{
 const {memoInspect}=require('../server/instagram-visual');let calls=0;
 const inspect=memoInspect(async(b,o)=>{calls++;return {own:null,rivals:[],...(b.toString()==='broken'?{incomplete:true}:{})};});
 const a=Buffer.from('a');
 await inspect(a,{multi:true,text:false,foundIds:['rimi']});await inspect(Buffer.from('a'),{multi:true,text:false,foundIds:['rimi']});assert.equal(calls,1);
 await inspect(a,{multi:true,text:true,foundIds:['rimi']});await inspect(a,{multi:true,text:false,foundIds:[]});await inspect(Buffer.from('b'),{multi:true,text:false,foundIds:['rimi']});assert.equal(calls,4);
 await inspect(Buffer.from('broken'));await inspect(Buffer.from('broken'));assert.equal(calls,6);
});
test('allocation-free candidate deduplication preserves exact original candidate order and distances',()=>{
 const {candidatePairs,buckets}=require('../server/instagram-competitor-vision');
 const count=n=>{let v=n>>>0,c=0;while(v){v=(v&(v-1))>>>0;c++;}return c;};
 let rng=1234567;const random=()=>{rng=(Math.imul(rng,1664525)+1013904223)>>>0;return rng;};
 const scene={points:Array.from({length:150},(_,i)=>({x:i,y:i%7})),bits:Uint32Array.from({length:1200},random)};
 scene.buckets=buckets(scene.bits,scene.points.length);
 const template={points:Array.from({length:25},(_,i)=>({x:i,y:i%4})),bits:new Uint32Array(200)};
 for(let i=0;i<25;i++)for(let j=0;j<8;j++)template.bits[i*8+j]=scene.bits[(i*3)*8+j]^(j===7?1:0);
 const original=(t,s)=>{const best=new Map();for(let i=0;i<t.points.length;i++){const candidates=new Set();for(let slot=0;slot<8;slot++){const key=slot*256+((t.bits[i*8+slot]>>>(slot%2?15:0))&255);for(const k of s.buckets.get(key)||[])candidates.add(k);}
 let nearest=-1,first=257,second=257;for(const k of candidates){let d=0;for(let j=0;j<8;j++)d+=count(t.bits[i*8+j]^s.bits[k*8+j]);if(d<first){second=first;first=d;nearest=k;}else if(d<second)second=d;}if(nearest<0||first>58||first>=second*.82||(best.get(nearest)?.distance??257)<=first)continue;best.set(nearest,{a:t.points[i],b:s.points[nearest],distance:first});}return [...best.values()].sort((a,b)=>a.distance-b.distance).slice(0,42);};
 const expected=original(template,scene);assert.ok(expected.length>10);
 assert.deepEqual(candidatePairs(template,scene,count),expected);assert.deepEqual(candidatePairs(template,scene,count),expected);
});
