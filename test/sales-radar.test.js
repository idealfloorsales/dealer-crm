'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const radar=require('../public/sales-radar'),{readPeriod}=require('../server/sales-period'),{fixture,months}=require('./fixtures/sales-radar');
const calendar={month:'2026-12',currentMonth:'2026-12',day:2,now:+new Date('2026-12-02T06:00:00Z')};
const source=fs.readFileSync('public/sales.js','utf8');
test('every working dealer is visible and 7 declines, 4 criticals, 10 growth cards select exactly their counters',()=>{
 const {dealers,rows}=fixture();dealers.push({...dealers[0]});
 rows.push({dealerId:dealers[0].id,month:'2026-11',fact:99999,isCustom:true},{dealerId:'PLAN_total_all',month:'2026-11',fact:99999});
 const report=radar.analyze(dealers,rows,calendar);
 assert.deepEqual(report.counts,{all:26,compared:22,decline:7,critical:4,growth:10,unavailable:4,watch:2,stable:3});
 for(const key of Object.keys(radar.filters)){
  const list=radar.select(report,key);assert.equal(list.length,report.counts[key]);assert.equal(new Set(list.map(x=>x.id)).size,list.length);
 }
 const decline=new Set(radar.select(report,'decline').map(x=>x.id));assert.ok(radar.select(report,'critical').every(x=>decline.has(x.id)));
 assert.equal(radar.select(report,'compared').length+radar.select(report,'unavailable').length,26);
 assert.equal(report.regions[0].count,7);assert.equal(radar.select(report,'decline','',report.regions[0].key).length,7);
 assert.equal(radar.select(report,'all','Стабильный 1').length,1);assert.equal(radar.select(report,'growth','алматы').length,10);
});
test('missing, sparse, zero and negative history have separate reasons; partial comparison remains explicit',()=>{
 const {dealers,rows}=fixture();rows.splice(rows.findIndex(r=>r.dealerId===dealers[0].id&&r.month==='2026-09'),1);
 const report=radar.analyze(dealers,rows,calendar),unknown=radar.select(report,'unavailable');
 for(const [name,reason] of [['Нет истории',/Нет записей/],['Мало истории',/Недостаточно истории/],['Нулевая база',/Нулевая база/],['Возвраты в базе',/Отрицательная база/]]){
  const item=unknown.find(x=>x.dealer.name===name);assert.ok(item,name);assert.match(item.reason,reason);assert.equal(item.change,null);
 }
 const partial=report.items.find(x=>x.id===dealers[0].id);assert.equal(partial.comparable,true);assert.equal(partial.recentCoverage,2);assert.equal(partial.recentTotal,100);
});
test('exact thresholds and displayed percentages do not promote a near-threshold value into the next category',()=>{
 const dealers=[],rows=[];
 for(const [i,change] of [-40,-39.99,-20,-19.99,-10,-9.99,14.99,15].entries()){
  const id='d'+i;dealers.push({id,name:id});for(const [j,month] of months.entries())rows.push({dealerId:id,month,fact:j<3?100:100+change});
 }
 const report=radar.analyze(dealers,rows,calendar);
 assert.equal(report.counts.critical,1);assert.equal(report.counts.decline,3);assert.equal(report.counts.growth,1);
 assert.equal(radar.percent(-19.99),'−19,9%');assert.equal(radar.percent(14.99),'+14,9%');assert.equal(radar.percent(null),'—');
 assert.equal(radar.percent(0),'0%');assert.equal(radar.percent(-0.001),'0%');
});
test('historical selection uses its own closed periods and year comparison; future selection names its actual available anchor',()=>{
 const current=radar.period('2026-12','2026-12');assert.deepEqual(current.recent,['2026-09','2026-10','2026-11']);assert.equal(current.from,'2025-09');
 const old=radar.period('2025-02','2026-12');assert.deepEqual(old.recent,['2024-12','2025-01','2025-02']);assert.deepEqual(old.previous,['2024-09','2024-10','2024-11']);assert.equal(old.from,'2023-12');
 const future=radar.period('2027-01','2026-12');assert.equal(future.future,true);assert.deepEqual(future.recent,current.recent);
 assert.throws(()=>radar.period('2026-13','2026-12'));
});
test('current pace does not duplicate a growing dealer in a risk category, and future visits are not completed history',()=>{
 const dealers=[{id:'a',name:'Рост',visits:[{isCompleted:true,date:'2027-01-01'}]},{id:'b',name:'Темп'}],rows=[];
 for(const d of dealers){for(const [i,month] of months.entries())rows.push({dealerId:d.id,month,fact:i<3?100:d.id==='a'?150:100});rows.push({dealerId:d.id,month:'2026-12',fact:1});}
 const report=radar.analyze(dealers,rows,{...calendar,day:15});
 assert.equal(report.counts.growth,1);assert.equal(report.counts.watch,1);assert.equal(report.items.find(x=>x.id==='a').daysSince,null);
 assert.equal(report.items.find(x=>x.id==='a').paceWarning,true);
});
test('bounded historical API ranges reject injection and contradictory periods, preserving legacy month queries',()=>{
 assert.deepEqual(readPeriod({fromMonth:'2025-09',toMonth:'2026-12'},'2026-12'),{month:{$gte:'2025-09',$lte:'2026-12'}});
 assert.deepEqual(readPeriod({month:'2026-11'},'2026-12'),{month:'2026-11'});
 assert.deepEqual(readPeriod({months:'16'},'2026-12'),{month:{$gte:'2025-09'}});
 for(const q of [{fromMonth:'2026-01'},{fromMonth:{$ne:null},toMonth:'2026-12'},{fromMonth:'2026-12',toMonth:'2026-01'},{fromMonth:'2024-01',toMonth:'2026-12'},{fromMonth:'2026-01',toMonth:'2026-12',month:'2026-12'},{month:['2026-01']},{months:{$gt:1}}])assert.throws(()=>readPeriod(q,'2026-12'),e=>e.status===400);
});

function loader(){
 const pending=[],nodes=new Map();const node=()=>({innerHTML:'',textContent:'',remove(){},after(){},querySelector:()=>null});
 const ctx=vm.createContext({CRMSalesRadar:radar,URLSearchParams,AbortController,monthPicker:{value:'2026-12'},window:{},
  document:{getElementById:id=>{if(!nodes.has(id))nodes.set(id,node());return nodes.get(id);},createElement:()=>node()},
  salesIntelligenceKpis:node(),salesIntelligenceRegions:node(),salesIntelligenceList:node(),
  salesIntelligenceLoaded:false,salesIntelligencePeriod:'',salesIntelligencePendingPeriod:'',salesIntelligencePromise:null,salesIntelligenceDirty:false,salesIntelligenceRequest:0,salesIntelligenceAbort:null,
  salesRadarReport:null,salesRadarFilter:'all',salesRadarQuery:'',salesRadarRegion:'',allDealers:[],API_SALES:'/api/sales',escapeHtml:s=>String(s),scheduleSalesIntelligenceRefresh(){},
  fetch(url,options){return new Promise(resolve=>pending.push({url,options,resolve}));}});
 vm.runInContext(source.slice(source.indexOf('    function salesMonthOffset('),source.indexOf('    async function init()')),ctx);
 ctx.salesIntelligenceToday=()=>({month:'2026-12',day:2});const rendered=[];ctx.renderSalesIntelligence=rows=>rendered.push(rows);
 return {ctx,pending,rendered};
}
test('late history responses cannot overwrite a newly selected month; unchanged period reuses cached data',async()=>{
 const {ctx,pending,rendered}=loader(),first=ctx.loadSalesIntelligence(false);
 assert.match(pending[0].url,/fromMonth=2025-09/);assert.equal(ctx.salesRadarReport,null);
 ctx.monthPicker.value='2025-02';const second=ctx.loadSalesIntelligence(false);assert.equal(pending[0].options.signal.aborted,true);
 assert.match(pending[1].url,/fromMonth=2023-12/);
 pending[1].resolve({ok:true,json:async()=>[{month:'2025-02'}]});await second;
 pending[0].resolve({ok:true,json:async()=>[{month:'2026-12'}]});await first;
 assert.equal(rendered.length,1);assert.equal(rendered[0][0].month,'2025-02');
 await ctx.loadSalesIntelligence(false);assert.equal(pending.length,2);assert.equal(rendered.length,2);
});
