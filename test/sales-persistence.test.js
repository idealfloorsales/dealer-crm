'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
const source=fs.readFileSync(path.join(__dirname,'../public/sales.js'),'utf8');
const {changes}=require('../public/sales-changes');
const row={_id:'c'.repeat(24),dealerId:'a'.repeat(24),dealerName:'Дилер',group:'other',isCustom:false,plan:0,fact:100};
function harness(){
 const requests=[],states=[],timers=[],notices=[],events=[];
 const c=vm.createContext({isLoading:false,loadedMonth:'2026-12',monthPicker:{value:'2026-12'},canEditFact:true,canEditPlan:true,
  isDirty:true,autoSaveRevision:1,autoSaveInFlight:false,autoSaveQueued:false,saveConflict:false,
  currentSales:[{...row,fact:110}],salesBaseline:[{...row}],API_SALES:'/api/sales',CRMSalesChanges:{changes},
  cancelScheduledAutoSave(){},captureState(){},clearDirty(){c.isDirty=false;},setSaveButtonState:s=>states.push(s),setAutoSaveInfo:s=>states.push(s),
  scheduleAutoSave:delay=>timers.push(delay),scheduleSalesIntelligenceRefresh(){},lastUpdateInfo:{textContent:''},
  CustomEvent:class{constructor(type,options){this.type=type;this.detail=options.detail;}},console:{error(){}},alert:s=>notices.push(s),
  window:{showToast:s=>notices.push(s)},document:{querySelectorAll:()=>[],dispatchEvent:e=>events.push(e)},
  fetch(url,opts){return new Promise((resolve,reject)=>requests.push({url,body:JSON.parse(opts.body),resolve,reject}));}});
 vm.runInContext(source.slice(source.indexOf('    async function persistSales('),source.indexOf('    function getProgressLevel(')),c);
 return {c,requests,states,timers,notices,events};
}
test('edits made during an in-flight save remain dirty and send only the next change',async()=>{
 const h=harness(),{c}=h,first=c.persistSales();
 assert.equal(h.requests.length,1);assert.equal(h.requests[0].body.changes[0].before.fact,100);
 c.currentSales[0].fact=120;c.autoSaveRevision++;
 assert.equal(await c.persistSales(),false);assert.equal(c.autoSaveQueued,true);assert.equal(h.requests.length,1);
 h.requests[0].resolve({ok:true});assert.equal(await first,true);
 assert.equal(c.salesBaseline[0].fact,110);assert.equal(c.currentSales[0].fact,120);assert.equal(c.isDirty,true);assert.deepEqual(h.timers,[250]);
 const second=c.persistSales();assert.equal(h.requests[1].body.changes[0].before.fact,110);assert.equal(h.requests[1].body.changes[0].set.fact,120);
 h.requests[1].resolve({ok:true});await second;assert.equal(c.isDirty,false);assert.equal(c.salesBaseline[0].fact,120);
});
test('lost response retains the baseline and retries the same explicit operation',async()=>{
 const h=harness(),{c}=h,first=c.persistSales();h.requests[0].reject(Error('Connection closed'));assert.equal(await first,false);
 assert.equal(c.isDirty,true);assert.equal(c.salesBaseline[0].fact,100);assert.deepEqual(h.timers,[5000]);assert.equal(h.events.length,0);
 const retry=c.persistSales();assert.deepEqual(h.requests[1].body,h.requests[0].body);
 h.requests[1].resolve({ok:true});await retry;assert.equal(c.isDirty,false);
});
test('a conflict keeps local values visible and stops retries without claiming a successful save',async()=>{
 const h=harness(),{c}=h,pending=c.persistSales();
 h.requests[0].resolve({ok:false,status:409,json:async()=>({error:'Продажи изменились в другом окне'})});assert.equal(await pending,false);
 assert.equal(c.isDirty,true);assert.equal(c.currentSales[0].fact,110);assert.equal(c.salesBaseline[0].fact,100);
 assert.equal(c.saveConflict,true);assert.deepEqual(h.timers,[]);assert.equal(h.events.length,0);assert.match(c.lastUpdateInfo.textContent,/другом/);
 assert.equal(await c.persistSales(true),false);assert.equal(h.requests.length,1);
});
test('invalid input is not posted, and unchanged data causes no request',async()=>{
 const h=harness(),{c}=h;let reported=false;
 c.document.querySelectorAll=()=>[{disabled:false,validity:{badInput:true},reportValidity(){reported=true;}}];
 assert.equal(await c.persistSales(true),false);assert.equal(reported,true);assert.equal(c.isDirty,true);assert.equal(h.requests.length,0);
 c.document.querySelectorAll=()=>[];c.currentSales=[{...row}];assert.equal(await c.persistSales(),true);assert.equal(h.requests.length,0);assert.equal(c.isDirty,false);
});
