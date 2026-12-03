'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),crypto=require('node:crypto');
const mongoose=require('mongoose'),express=require('express');
const {installRevision,createDealerUpdater,createCodeAllocator}=require('../server/dealer-integrity'),{createWorkshopAtomic}=require('../server/workshop-atomic');
const uri=process.env.CRM_INTEGRITY_MONGO_URI;
test('replica-set MongoDB: atomic workshop writes/retries/concurrency; dealer conflicts and parallel code allocation',{skip:!uri,timeout:120000},async()=>{
 assert.equal(uri,'mongodb://127.0.0.1:27017/?replicaSet=rs0','Only a disposable local replica set is allowed');
 mongoose.set('transactionAsyncLocalStorage',true);
 const dbName='ideal_integrity_fixture_'+crypto.randomBytes(8).toString('hex'),conn=await mongoose.createConnection(uri,{dbName}).asPromise(),servers=[];
 try{
  const dealerSchema=new mongoose.Schema({dealer_id:String,name:String,visits:[{date:String,comment:String}],products:[mongoose.Schema.Types.ObjectId]},{timestamps:true});installRevision(dealerSchema);
  const Dealer=conn.model('IntegrityDealer',dealerSchema),Counter=conn.model('IntegrityCounter',new mongoose.Schema({_id:String,value:Number})),Claim=conn.model('IntegrityClaim',new mongoose.Schema({_id:String,owner:String}));
  const Material=conn.model('IntegrityMaterial',new mongoose.Schema({name:String,stockQty:Number,unit:String})),Movement=conn.model('IntegrityMovement',new mongoose.Schema({material:mongoose.Schema.Types.ObjectId,qty:Number,direction:String,type:String,date:Date,note:String,entityType:String,serviceMemoNumber:String,createdBy:mongoose.Schema.Types.Mixed}));
  const Receipt=conn.model('IntegrityReceipt',new mongoose.Schema({_id:String,fingerprint:String,status:Number,response:mongoose.Schema.Types.Mixed}));
  await Promise.all([Dealer.init(),Counter.init(),Claim.init(),Material.init(),Movement.init(),Receipt.init()]);
  const allocator=createCodeAllocator({Dealer,Counter,Claim});await Dealer.create({dealer_id:'IF150',name:'Fixture'});
  const codes=await Promise.all(Array.from({length:12},()=>allocator.next()));assert.equal(new Set(codes).size,12);assert.ok(codes.every(code=>Number(code.slice(2))>150));
  assert.deepEqual((await Promise.all([allocator.claim('IF999','one'),allocator.claim('IF999','two')])).sort(),[false,true]);
  // Intentionally duplicated historical branch codes remain supported.
  await Dealer.create([{dealer_id:'IF150',name:'Branch 2'},{dealer_id:'IF150',name:'Branch 3'}]);assert.equal(await Dealer.countDocuments({dealer_id:'IF150'}),3);
  const updater=createDealerUpdater({Dealer,Product:{},canonicalDealerPayload:x=>({...x}),getDealerFilter:()=>({}),isGlobalViewer:()=>true,hasPermission:()=>true,activeProductFilter:x=>x});
  const app=express();app.use(express.json());app.use((req,_res,next)=>{req.user={id:'fixture-user',role:'admin'};next();});app.patch('/dealers/:id',updater);
  let failMovement=false;
  const source=fs.readFileSync('server.js','utf8'),a=source.indexOf('async function workshopChangeMaterial('),b=source.indexOf('async function workshopChangeRecipe(',a);
  const context=vm.createContext({app,requirePermission:()=>((_req,_res,next)=>next()),workshopAtomic:createWorkshopAtomic({connection:conn,Receipt,logger:{warn(){}}}),WorkshopMaterial:Material,WorkshopMovement:{create:async value=>{if(failMovement){failMovement=false;throw Error('Injected journal failure');}return Movement.create(value);}},workshopNumber:Number,workshopUser:()=>({id:'fixture-user'}),convertToClient:doc=>doc?.toObject?doc.toObject():doc,Date});
  vm.runInContext(source.slice(a,b),context);
  const start=source.indexOf("app.post('/api/workshop/material-movement'"),end=source.indexOf('\n}));',start)+6;vm.runInContext(source.slice(start,end),context);
  const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});servers.push(server);const base='http://127.0.0.1:'+server.address().port;
  const request=async(path,body,key,method='POST')=>{const res=await fetch(base+path,{method,headers:{'Content-Type':'application/json',...(key?{'Idempotency-Key':key}:{})},body:JSON.stringify(body)});return {status:res.status,body:await res.json()};};
  const dealer=await Dealer.create({dealer_id:'IF500',name:'Original',visits:[]}),original=dealer.toObject();
  await Dealer.updateOne({_id:dealer._id},{$push:{visits:{date:'2026-12-03',comment:'Added after form opened'}}});
  assert.equal((await request('/dealers/'+dealer._id,{_editRevision:original.editRevision,name:'Stale',visits:[]},null,'PATCH')).status,409);
  assert.equal((await Dealer.findById(dealer._id)).visits.length,1);
  let fresh=await Dealer.findById(dealer._id).lean();
  const writes=await Promise.all(['A','B'].map(name=>request('/dealers/'+dealer._id,{_editRevision:fresh.editRevision,name},null,'PATCH')));assert.deepEqual(writes.map(r=>r.status).sort(),[200,409]);
  assert.equal((await request('/dealers/'+dealer._id,{name:'No token'},null,'PATCH')).status,428);
  const legacyId=new mongoose.Types.ObjectId();await Dealer.collection.insertOne({_id:legacyId,name:'Legacy'});
  assert.equal((await request('/dealers/'+legacyId,{_editRevision:'legacy',name:'Updated legacy'},null,'PATCH')).status,200);
  assert.equal((await request('/dealers/'+legacyId,{_editRevision:'legacy',name:'Stale legacy'},null,'PATCH')).status,409);
  const item=await Material.create({name:'Фанера',stockQty:10,unit:'лист'}),body={materialId:String(item._id),qty:2,direction:'out'};
  failMovement=true;const rejected=await request('/api/workshop/material-movement',body,'failure-request-0001');assert.equal(rejected.status,400);assert.equal((await Material.findById(item._id)).stockQty,10);assert.equal(await Movement.countDocuments(),0);assert.equal(await Receipt.countDocuments(),0);
  assert.equal((await request('/api/workshop/material-movement',body,'failure-request-0001')).status,201);assert.equal((await Material.findById(item._id)).stockQty,8);
  // A response lost after commit is safely retried, even in a new request.
  assert.equal((await request('/api/workshop/material-movement',body,'failure-request-0001')).status,201);assert.equal((await Material.findById(item._id)).stockQty,8);assert.equal(await Movement.countDocuments(),1);
  assert.equal((await request('/api/workshop/material-movement',{...body,qty:3},'failure-request-0001')).status,409);assert.equal((await Material.findById(item._id)).stockQty,8);
  const same=await Promise.all(Array.from({length:4},()=>request('/api/workshop/material-movement',body,'concurrent-request-0001')));assert.ok(same.every(r=>r.status===201));assert.equal((await Material.findById(item._id)).stockQty,6);assert.equal(await Movement.countDocuments(),2);
  const insufficient=await Promise.all(['a','b'].map(k=>request('/api/workshop/material-movement',{...body,qty:5},'insufficient-'+k+'-request')));assert.deepEqual(insufficient.map(r=>r.status).sort(),[201,400]);assert.equal((await Material.findById(item._id)).stockQty,1);assert.equal(await Movement.countDocuments(),3);
  assert.equal((await request('/api/workshop/material-movement',body)).status,428);assert.equal((await Material.findById(item._id)).stockQty,1);
 }finally{await Promise.all(servers.map(s=>new Promise(resolve=>{s.closeAllConnections();s.close(resolve);})));await conn.dropDatabase();await conn.close();}
});
