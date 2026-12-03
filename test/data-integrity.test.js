'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const calendar=require('../public/crm-calendar'),{createWorkshopAtomic}=require('../server/workshop-atomic'),{revisionFilter}=require('../server/dealer-integrity');
test('business dates agree across UTC midnight, month/year edges and foreign client timezones',()=>{
 for(const [iso,date,month]of [['2026-12-02T21:00:00Z','2026-12-03','2026-12'],['2026-12-31T21:00:00Z','2027-01-01','2027-01'],['2026-12-31T18:59:59Z','2026-12-31','2026-12']]){
  assert.equal(calendar.day(new Date(iso)),date);assert.equal(calendar.month(new Date(iso)),month);
 }
 assert.equal(calendar.day('2026-12-03'),'2026-12-03');assert.equal(calendar.day('bad'),'');
 assert.equal(calendar.offsetMonth('2027-01',-1),'2026-12');assert.equal(calendar.offsetMonth('2026-12',1),'2027-01');
});
test('every workshop mutation stages the response in a transaction and propagates transient errors',()=>{
 const source=fs.readFileSync('server.js','utf8');
 const routes=[...source.matchAll(/^app\.(post|put|patch|delete)\('\/api\/workshop\/[^']*'[^\n]*/gm)];
 assert.equal(routes.length,21);for(const route of routes)assert.match(route[0],/workshopAtomic\(async/);
 assert.match(source,/mongoose\.set\('transactionAsyncLocalStorage', true\)/);
 const handlers=routes.map(m=>source.slice(m.index,source.indexOf('\n}));',m.index)));
 for(const handler of handlers){assert.doesNotMatch(handler,/Promise\.all/);if(/catch\s*\(/.test(handler))assert.match(handler,/hasErrorLabel/);}
});
test('transaction failure cannot send a staged success, validation failure aborts, missing keys never write',async()=>{
 let called=0,sent;
 const response={status(code){this.code=code;return this;},json(body){sent={status:this.code,body};return this;}};
 const connection={async transaction(fn){called++;await fn();throw Error('commit failure');}};
 const Receipt={findById:()=>({lean:async()=>null}),create:async()=>{}};
 const wrap=createWorkshopAtomic({connection,Receipt,logger:{warn(){}}});
 await wrap(async(_req,res)=>res.status(201).json({ok:true}))({headers:{},method:'POST',path:'/api/workshop/writeoff'},response);
 assert.equal(sent.status,428);assert.equal(called,0);
 await wrap(async(_req,res)=>res.status(201).json({ok:true}))({headers:{'idempotency-key':'a'.repeat(20)},method:'POST',path:'/api/workshop/writeoff'},response);
 assert.equal(sent.status,503);assert.equal(called,1);
 connection.transaction=async fn=>{await fn();throw Error('should be aborted before this point');};
 await wrap(async(_req,res)=>res.status(400).json({error:'Insufficient stock'}))({headers:{'idempotency-key':'b'.repeat(20)},method:'POST',path:'/api/workshop/writeoff'},response);
 assert.equal(sent.status,400);assert.equal(sent.body.error,'Insufficient stock');
});
test('revision checks reject missing/forged tokens and explicitly support pre-migration records',()=>{
 assert.equal(revisionFilter(),null);assert.equal(revisionFilter({$ne:null}),null);assert.equal(revisionFilter(''),null);
 assert.deepEqual(revisionFilter('legacy'),{editRevision:{$exists:false}});
 assert.deepEqual(revisionFilter('f'.repeat(8)+'-ffff-ffff-ffff-'+ 'f'.repeat(12)),{editRevision:'ffffffff-ffff-ffff-ffff-ffffffffffff'});
});
test('profile sales load distinguishes denied/failed/malformed data from a genuine empty month',async()=>{
 const source=fs.readFileSync('public/dealer.js','utf8'),a=source.indexOf('    async function loadDealerSales('),b=source.indexOf('    function renderDealerOverview(',a);
 const c=vm.createContext({can:()=>true,API_SALES_URL:'/api/sales',dealerId:'dealer',console:{warn(){}},fetch:async()=>({ok:false})});
 vm.runInContext(source.slice(a,b),c);assert.equal(await c.loadDealerSales({}),null);
 c.fetch=async()=>({ok:true,json:async()=>({not:'an array'})});assert.equal(await c.loadDealerSales({}),null);
 c.fetch=async()=>({ok:true,json:async()=>[]});assert.equal((await c.loadDealerSales({})).length,0);
});

test('every page loading a business-calendar consumer also loads the shared calendar first',()=>{
 for(const page of fs.readdirSync('public').filter(name=>name.endsWith('.html'))){
  const html=fs.readFileSync('public/'+page,'utf8'),scripts=[...html.matchAll(/<script\b[^>]*\bsrc=["']([^"']+)["']/gi)].map(m=>m[1].split('?')[0]);
  for(const script of scripts){
   if(script==='crm-calendar.js'||/^(?:https?:|\/\/)/.test(script)||!fs.existsSync('public/'+script))continue;
   if(fs.readFileSync('public/'+script,'utf8').includes('CRMCalendar.'))assert.ok(scripts.indexOf('crm-calendar.js')>=0&&scripts.indexOf('crm-calendar.js')<scripts.indexOf(script),page+' requires calendar before '+script);
  }
 }
});
test('a profile conflict drops the tab cache; the next profile request bypasses HTTP cache',async()=>{
 const source=fs.readFileSync('public/dealer.js','utf8'),removed=[];
 const modal={dataset:{editSection:'notes',editRevision:'outdated'},querySelector:()=>null};
 const c=vm.createContext({currentDealer:{},window:{CRMAuth:{can:()=>true},showToast(){}},document:{getElementById:id=>id==='dealer-profile-edit-modal'?modal:null},editValue:()=> 'draft',API_DEALERS_URL:'/api/dealers',dealerId:'fixture',profileCacheKey:'fixture-cache',sessionStorage:{removeItem:key=>removed.push(key)},fetch:async()=>({ok:false,status:409,json:async()=>({error:'conflict'})})});
 vm.runInContext(source.slice(source.indexOf('    async function saveProfileEdit('),source.indexOf('    function setupDealerReturnNavigation(')),c);
 await c.saveProfileEdit({preventDefault(){}});assert.deepEqual(removed,['fixture-cache']);
 const loader=source.slice(source.indexOf('    async function loadDealerProfile('),source.indexOf('    async function loadProductCount('));assert.match(loader,/fetch\(url, \{cache:'no-store'\}\)/);
});
