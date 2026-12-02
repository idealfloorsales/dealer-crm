'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const mongoose=require('mongoose'),express=require('express');
const {install}=require('../server/sales-changes'),{changes}=require('../public/sales-changes');
const uri=process.env.CRM_FIXTURE_MONGO_URI;
test('real MongoDB sales writes preserve other cells, reject stale tabs and tolerate retries and concurrent inserts',{skip:!uri,timeout:60000},async()=>{
 assert.equal(uri,'mongodb://127.0.0.1:27017','Only disposable localhost MongoDB may be used');
 const dbName='ideal_sales_fixture_'+crypto.randomBytes(8).toString('hex');
 const conn=await mongoose.createConnection(uri,{dbName,serverSelectionTimeoutMS:10000}).asPromise();
 const schema=new mongoose.Schema({month:String,group:String,dealerId:String,dealerName:String,plan:Number,fact:Number,isCustom:{type:Boolean,default:false}},{timestamps:true});
 schema.index({month:1,dealerId:1,isCustom:1});
 const Sales=conn.model('Sales',schema),servers=[];
 const a='a'.repeat(24),b='b'.repeat(24),rights={canFact:true,canPlan:true},month='2026-12';
 const q=rows=>({select(){return this;},maxTimeMS(){return this;},lean:async()=>rows});
 let barrier=null,failSecond=false,updateCount=0;
 const wrapped={
  find(filter){const query=Sales.find(filter);return {select(v){query.select(v);return this;},maxTimeMS(v){query.maxTimeMS(v);return this;},async lean(){const rows=await query.lean();if(barrier)await barrier();return rows;}};},
  async updateOne(...args){if(failSecond&&++updateCount===2){failSecond=false;throw Error('Simulated disconnect');}return Sales.updateOne(...args);},
  deleteOne:(...args)=>Sales.deleteOne(...args)
 };
 async function start(){
  const app=express();app.use(express.json());
  install({app,Sales:wrapped,Dealer:{find:()=>q([{_id:a},{_id:b}])},Sector:{find:()=>q([])},getWorkingDealerFilter:x=>x,
   hasPermission:(req,key)=>req.headers['x-rights'].split(',').includes(key),logger:{warn(){}}});
  const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});servers.push(server);
  return async(diff,permissions='can_view_sales,can_edit_sales_fact,can_edit_sales_plan',context='sales')=>{
   const res=await fetch('http://127.0.0.1:'+server.address().port+'/api/sales?context='+context,{method:'POST',headers:{'Content-Type':'application/json','x-rights':permissions},body:JSON.stringify({mode:'changes-v1',month,changes:diff})});
   return {status:res.status,body:await res.json()};
  };
 }
 try{
  await Sales.init();const first=await start(),second=await start();
  const saved=await Sales.create({month,dealerId:a,dealerName:'Дилер A',group:'other',fact:100,plan:0});
  const before=saved.toObject(),diff=changes([before],[{...before,fact:-15.5}],rights);
  assert.equal((await first(diff,'can_view_sales,can_edit_sales_plan')).status,403);
  assert.equal((await first(diff,undefined,'profile')).status,403);
  assert.equal((await first(diff)).status,200);assert.equal((await first(diff)).status,200);
  assert.equal((await Sales.findById(saved._id)).fact,-15.5);
  assert.equal((await first(changes([before],[{...before,fact:200}],rights))).status,409);
  // Another row created after the page loaded is neither overwritten nor deleted.
  const custom=await Sales.create({month,isCustom:true,dealerName:'Сохранённая разовая',group:'other',fact:9,plan:0});
  const prior=await Sales.findById(saved._id).lean();
  assert.equal((await first(changes([prior],[{...prior,fact:22}],rights))).status,200);
  assert.equal((await Sales.findById(custom._id)).fact,9);
  const remove=changes([custom.toObject()],[],rights);
  assert.equal((await first(remove)).status,200);assert.equal((await first(remove)).status,200);
  assert.equal(await Sales.findById(custom._id),null);
  // Two independent application instances both see an absent record before writing.
  let readers=0,release;const bothRead=new Promise(resolve=>release=resolve);
  barrier=async()=>{if(++readers===2)release();await bothRead;};
  const incoming={dealerId:b,dealerName:'Дилер B',group:'other',isCustom:false,fact:35,plan:0};
  const insert=changes([], [incoming],rights);
  const raced=await Promise.all([first(insert),second(insert)]);barrier=null;
  assert.deepEqual(raced.map(r=>r.status).sort(),[200,409]);
  assert.equal(await Sales.countDocuments({month,dealerId:b}),1);
  assert.equal((await second(insert)).status,200);
  // A failed response after the first write can be retried without undoing it.
  const rows=await Sales.find({month}).lean(),next=rows.map(r=>({...r,fact:r.fact+10}));
  const partial=changes(rows,next,rights);updateCount=0;failSecond=true;
  assert.equal((await first(partial)).status,503);assert.equal((await first(partial)).status,200);
  for(const r of next)assert.equal((await Sales.findById(r._id)).fact,r.fact);
 }finally{
  await Promise.all(servers.map(s=>new Promise(resolve=>{s.closeAllConnections();s.close(resolve);})));await conn.dropDatabase();await conn.close();
 }
});
