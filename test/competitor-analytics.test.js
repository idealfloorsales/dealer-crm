'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const {summarize,salesSignals,install}=require('../server/competitor-analytics');
const {periodCoverage,classify,competitorDirectory}=require('../server/instagram-report');
const now=new Date('2026-12-02T07:00:00Z'),month='2026-12';
const a={_id:'a',name:'A',city:'Астана',instagram:'shared',competitors:[{brand:'RIMI',collection:'Oak',price_opt:'5000'}]};
const b={_id:'b',name:'B',city:'Астана',instagram:'shared',competitors:[]};
const c={_id:'c',name:'C',city:'Алматы',instagram:'other',competitors:[{brand:'RIMI'}]};
const refs=[{_id:'r',name:'RIMI',logoPresent:true,collections:[{name:'Oak',price_opt:'7000',currency:'KZT'}]},{_id:'e',name:'EBM',logoPresent:false}];
const sample=(id,day,username,brands,status='complete')=>({id,day,username,brands,competitorStatus:status,competitorEvidence:brands.map(brand=>({brand,method:'caption'})),url:'https://www.instagram.com/reel/abc/'});
test('shared handles deduplicate ads, preserve uncertain dealer attribution and keep catalog prices separate',()=>{
 const one=sample('1','2026-12-01','shared',['RIMI']);
 const result=summarize({dealers:[a,b,c],references:refs,posts:[one,one,sample('2','2026-11-02','shared',['RIMI']),sample('3','2026-12-02','other',[],'queued'),sample('4','2026-12-02','hidden',['EBM'])],scans:new Map(),month,now,canSales:false,sales:[],periodCoverage});
 const r=result.rows.find(x=>x.name==='RIMI');assert.equal(r.registered,2);assert.equal(r.current,1);assert.equal(r.previous,1);assert.equal(r.accounts,1);
 assert.equal(r.unlisted.length,1);assert.equal(r.unlisted[0].shared,true);assert.equal(r.unlisted[0].recordedSome,true);assert.deepEqual(r.unlisted[0].candidates.map(d=>d.id),['b']);
 assert.equal(r.priceRows[0].opt,'7000');assert.equal(r.dealerPrices[0].opt,'5000');assert.equal(result.coverage.received,2);assert.equal(result.coverage.incomplete,1);
 assert.equal(result.accounts,2);assert.equal(result.linkedDealers,3);assert.equal(result.canSales,false);assert.equal(r.sales,undefined);
});
test('Gemini remains unconfirmed, future and outside-period records are not included',()=>{
 const candidate={...sample('1','2026-12-01','shared',[],'partial'),geminiReview:{matches:[{brand:'EBM',own:false}]}};
 const result=summarize({dealers:[a,b],references:refs,posts:[candidate,sample('2','2026-10-01','shared',['EBM']),sample('3','2027-01-01','shared',['EBM'])],scans:new Map(),month,now,canSales:false,periodCoverage});
 const e=result.rows.find(x=>x.name==='EBM');assert.equal(e.current,0);assert.equal(e.aiCandidates,1);assert.equal(e.unlisted.length,0);
});
test('sales comparison uses six closed months and distinguishes sparse rows and full decline',()=>{
 const months=['2026-06','2026-07','2026-08','2026-09','2026-10','2026-11'];
 const rows=months.flatMap((m,i)=>[{dealerId:'a',month:m,fact:i<3?100:60},...(i===3?[]:[{dealerId:'c',month:m,fact:i<3?100:60}])]);
 rows.push({dealerId:'a',month:'2026-12',fact:9999},{dealerId:'a',month:'2026-11',fact:9999,isCustom:true});
 const s=salesSignals(rows,month,now);assert.equal(s.signals.get('a').change,-40);assert.equal(s.signals.get('a').preliminary,false);assert.equal(s.signals.get('c').preliminary,true);
 const result=summarize({dealers:[a,b,c],references:refs,posts:[],scans:new Map(),month,now,canSales:true,sales:rows,periodCoverage});
 const r=result.rows.find(x=>x.name==='RIMI');assert.deepEqual(r.sales,{compared:2,decline:1,preliminary:1});
});
test('route requires competitor and dealer permissions, queries only scoped accounts and does not read sales without permission',async()=>{
 const handlers=[],reads=[];const guard=p=>({permission:p});
 const query=(data,tag)=>({select(){return this;},limit(){return this;},maxTimeMS(){return this;},lean:async()=>data});
 const model=(data,tag)=>({find(q){reads.push([tag,q]);return query(data,tag);}});
 const app={get(...args){handlers.push(args);}};
 install({app,Dealer:model([a],'dealer'),CompRef:{aggregate(){return{option:async()=>refs};}},History:model([],'history'),Scan:model([],'scan'),Sales:model([],'sales'),
 requirePermission:guard,hasPermission:()=>false,getDealerFilter:()=>({responsible:'astana'}),getWorkingDealerFilter:q=>({$and:[q,{status:{$nin:['potential','archive']}}]}),classify,competitorDirectory,periodCoverage,now:()=>now});
 const [path,p1,p2,handler]=handlers[0];assert.equal(path,'/api/competitors-ref/analytics');assert.equal(p1.permission,'can_view_competitors');assert.equal(p2.permission,'can_view_dealers');
 const res={code:200,status(n){this.code=n;return this;},set(){return this;},json(value){this.body=value;return this;}};
 await handler({query:{month:{$ne:'bad'}}},res);assert.equal(res.code,400);assert.equal(reads.length,0);
 res.code=200;await handler({query:{month,city:'Астана'}},res);assert.equal(res.code,200);
 assert.deepEqual(reads.find(r=>r[0]==='dealer')[1].$and[0],{responsible:'astana'});
 assert.deepEqual(reads.find(r=>r[0]==='history')[1].username.$in,['shared']);assert.ok(!reads.some(r=>r[0]==='sales'));
 assert.deepEqual(res.body.availableCities,['Астана']);assert.equal(res.body.dealers,1);
});
test('analytics interface uses separate lazy-loaded tabs and safe text rendering',()=>{
 const html=fs.readFileSync('public/competitors.html','utf8'),js=fs.readFileSync('public/competitor-analytics.js','utf8');
 for(const tab of ['directory','analysis','monitor'])assert.ok(html.includes('data-market-tab="'+tab+'"'));
 assert.match(html,/id="market-insights"[^>]*hidden/);new vm.Script(js);assert.match(js,/textContent/);assert.doesNotMatch(js,/innerHTML\s*=/);
});

test('city filter cannot erase shared-account ambiguity',()=>{
 const result=summarize({dealers:[b],references:refs,posts:[sample('1','2026-12-01','shared',['RIMI'])],scans:new Map(),month,now,canSales:false,periodCoverage,accountDealerCounts:new Map([['shared',2]])});
 assert.equal(result.rows.find(r=>r.name==='RIMI').unlisted[0].shared,true);
});
