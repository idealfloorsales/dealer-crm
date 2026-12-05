'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const {mkdtemp,writeFile,rm}=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {createMediaStore,keyOf}=require('../server/instagram-media-store');
const {storedInput,publicArchive,mediaType,install}=require('../server/instagram-media-archive');
const {archivedDownload}=require('../server/instagram-visual');
const {matchesPresence,formatOf}=require('../public/instagram-accounts');
const {classify}=require('../server/instagram-report');
const picture=Buffer.from([255,216,255,224,1,2,3,4]);
const key=keyOf('dealer','123456789',0,'url');
test('saved copies preserve frame progress and public responses expose scoped CRM links only',()=>{
 const input={assets:[{slide:0,video:true,url:'expired',thumbnail:'cover',progress:{nextFrame:36}}],examined:true};
 const files=[{key,slide:0,role:'url',mime:'video/mp4'}];
 const saved=storedInput(input,files);assert.equal(saved.assets[0].url,'crm-archive:'+key);
 assert.deepEqual(saved.assets[0].progress,{nextFrame:36});assert.equal(input.assets[0].url,'expired');
 const publicValue=publicArchive({state:'stored',files,storedAt:new Date()},'dealer','123456789');
 assert.equal(publicValue.files[0].url,'/api/instagram/report/media/dealer/123456789/0');
 assert.ok(!JSON.stringify(publicValue).includes(key));assert.ok(!JSON.stringify(publicValue).includes('expired'));
 assert.equal(mediaType(picture),'image/jpeg');assert.throws(()=>mediaType(Buffer.from('<html>bad</html>')),/invalid_media/);
});
test('recognition reads archived media after the original CDN link expires, with local-path and size bounds',async()=>{
 const directory=await mkdtemp(path.join(os.tmpdir(),'crm-archive-test-'));
 try{
  const file=path.join(directory,'archive-'+key+'.bin');await writeFile(file,picture);
  const ref='crm-archive:'+key;
  assert.deepEqual(await archivedDownload(ref,100,{[ref]:file},directory),picture);
  await assert.rejects(archivedDownload(ref,2,{[ref]:file},directory),/too large/);
  await assert.rejects(archivedDownload(ref,100,{[ref]:'/etc/passwd'},directory),/invalid archive/);
 }finally{await rm(directory,{recursive:true,force:true});}
});
function driveHarness({lostResponse=false,shared=false}={}){
 const docs=new Map(),files=new Map();let uploads=0,generated=0;
 const collection={findOne:async f=>structuredClone(docs.get(f._id)||null),updateOne:async(f,u)=>{
  let d=docs.get(f._id);if(!d){d={_id:f._id,...u.$setOnInsert};docs.set(f._id,d);}Object.assign(d,u.$set||{});return {matchedCount:1};}};
 const store=createMediaStore({connection:{collection:()=>collection},token:async()=>({access:'test-only',folderId:'private-folder'}),
  google:async(url,options={})=>{
   assert.equal(new URL(url).hostname,'www.googleapis.com');assert.equal(options.headers.Authorization,'Bearer test-only');
   if(url.includes('/generateIds?'))return new Response(JSON.stringify({ids:['allocated-'+(++generated)]}));
   if(url.includes('/files/private-folder?'))return new Response(JSON.stringify({id:'private-folder',shared,trashed:false}));
   if(url.includes('uploadType=resumable')){
    const meta=JSON.parse(options.body);assert.equal(meta.parents[0],'private-folder');assert.equal(meta.permissions,undefined);
    return new Response(null,{headers:{location:'https://www.googleapis.com/upload/drive/session/'+meta.id}});
   }
   if(options.method==='PUT'){
    uploads++;const id=url.split('/').at(-1),buffer=Buffer.from(options.body),mime=options.headers['Content-Type'];
    files.set(id,{buffer,id,size:String(buffer.length),mimeType:mime,md5Checksum:crypto.createHash('md5').update(buffer).digest('hex'),shared:false,trashed:false});
    if(lostResponse){lostResponse=false;throw Error('lost upload response');}return new Response(JSON.stringify({id}));
   }
   const id=new URL(url).pathname.split('/').at(-1),file=files.get(id);if(!file)throw Error('not found');
   return url.endsWith('alt=media')?new Response(file.buffer):new Response(JSON.stringify(file));
  }});
 return {store,uploads:()=>uploads,generated:()=>generated};
}
test('private Drive uploads are verified and resumed by saved file ID after a lost response',async()=>{
 const h=driveHarness({lostResponse:true});
 await assert.rejects(h.store.put(key,picture,'image/jpeg'),/lost upload response/);
 const saved=await h.store.put(key,picture,'image/jpeg');assert.equal(saved.key,key);
 assert.equal(h.uploads(),1);assert.equal(h.generated(),1);
 assert.deepEqual((await h.store.get(key)).buffer,picture);
 await h.store.put(key,picture,'image/jpeg');assert.equal(h.uploads(),1);
 const publicParent=driveHarness({shared:true});await assert.rejects(publicParent.store.put(key,picture,'image/jpeg'),/GOOGLE_PERMISSION/);assert.equal(publicParent.uploads(),0);
 await assert.rejects(h.store.get('../other'),/invalid_media/);
});
function at(doc,key){return key.split('.').reduce((a,k)=>a?.[k],doc);}
function matches(doc,filter){return Object.entries(filter).every(([k,v])=>{
 if(k==='$or')return v.some(f=>matches(doc,f));const actual=at(doc,k);
 if(v&&typeof v==='object'&&!(v instanceof Date))return Object.entries(v).every(([op,value])=>op==='$exists'?(actual!==undefined)===value:op==='$in'?value.includes(actual):op==='$lte'?actual<=value:false);
 return v===null?actual==null:actual===v;
});}
function set(doc,key,value){const keys=key.split('.'),last=keys.pop();let target=doc;for(const k of keys)target=target[k]||(target[k]={});target[last]=structuredClone(value);}
function harness({fail=false,active=false,missingCover=false,sampledVideo=false,queueFull=false}={}){
 let doc={_id:'history',username:'dealer',id:'123456789',kind:'story',timestamp:new Date(),
  visual:{status:'unavailable'},archiveInput:{assets:[{slide:0,video:false,url:'https://scontent.cdninstagram.com/photo.jpg'}]},
  mediaArchive:{state:'queued'},archiveDue:new Date(active?Date.now()+300000:0),...(active?{archiveLease:'other-worker'}:{})};
 if(missingCover||sampledVideo)doc.archiveInput.assets=[{slide:0,video:true,url:'https://scontent.cdninstagram.com/video.mp4',thumbnail:'https://scontent.cdninstagram.com/expired.jpg'}];
 let copies=0,reads=0,allowed=true,route;
 const apply=u=>{for(const [k,v] of Object.entries(u.$set||{}))set(doc,k,v);for(const k of Object.keys(u.$unset||{}))delete doc[k];};
 const query=result=>({select(){return this;},sort(){return this;},limit(){return this;},lean:async()=>structuredClone(result)});
 const History={find:f=>query(matches(doc,f)?[doc]:[]),findOne:f=>query(matches(doc,f)?doc:null),
  findOneAndUpdate(f,u){if(!matches(doc,f))return query(null);apply(u);return query(doc);},
  async updateOne(f,u){if(!matches(doc,f))return {matchedCount:0};apply(u);return {matchedCount:1};},async bulkWrite(){}};
 const options={History,mediaStore:{put:async(k,b,mime)=>{copies++;return {key:k,bytes:b.length,mime};},get:async()=>{reads++;return {buffer:picture,mime:'image/jpeg'};}},
  mongoose:{connection:{readyState:1}},app:{get:(p,g,fn)=>route=fn},Dealer:{find:()=>query(allowed?[{instagram:'dealer'}]:[])},
  getDealerFilter:()=>({}),getWorkingDealerFilter:x=>x,requirePermission:()=>()=>{},download:async url=>{if(fail||missingCover&&url.endsWith('.jpg'))throw Error('expired CDN');return missingCover||sampledVideo?Buffer.from('0000ftypisom0000'):picture;}};
 if(sampledVideo){options.canRun=()=>true;options.gate={tryVisual:()=>()=>{}};
  options.sampleVideo=async()=>[{data:'/9j/AAAAAAAAAAAAAAAAAAAAAA==',source:'frame',seconds:3,slide:0}];
  options.reviewer={enqueue:async(post,samples,mode)=>{assert.equal(post.mediaArchive.state,'sampled');assert.equal(mode.prepared,true);assert.equal(samples.length,1);return !queueFull;}};}
 const service=install(options);
 return {service,restart:()=>install(options),doc:()=>doc,copies:()=>copies,reads:()=>reads,setAllowed:x=>allowed=x,
  async open(){const res={code:200,status(n){this.code=n;return this;},sendStatus(n){this.code=n;return this;},set(){return this;},type(){return this;},send(b){this.body=b;return this;},json(b){this.body=b;return this;}};await route({params:{username:'dealer',id:'123456789',index:'0'}},res);return res;}};
}
test('archiving survives worker restarts, revives failed recognition, and enforces dealer scope when viewing',async()=>{
 const h=harness();assert.equal(await h.service.tick(),true);assert.equal(h.doc().mediaArchive.state,'stored');
 assert.equal(h.doc().visual.status,'queued');assert.ok(h.doc().visualInput.assets[0].url.startsWith('crm-archive:'));
 assert.equal(h.doc().archiveInput,undefined);assert.equal(await h.restart().tick(),false);assert.equal(h.copies(),1);
 assert.deepEqual((await h.open()).body,picture);assert.equal(h.reads(),1);
 h.setAllowed(false);assert.equal((await h.open()).code,404);assert.equal(h.reads(),1);
});
test('unavailable sources stay retryable and active archive leases never launch another copy',async()=>{
 const h=harness({fail:true});assert.equal(await h.service.tick(),false);assert.equal(h.doc().mediaArchive.state,'retry');
 assert.ok(h.doc().archiveInput.assets.length);assert.ok(h.doc().archiveDue>new Date());assert.equal(h.doc().archiveLease,undefined);
 const locked=harness({active:true});assert.equal(await locked.service.tick(),false);assert.equal(locked.copies(),0);
});
test('an expired optional cover cannot invalidate an already verified full video copy',async()=>{
 const h=harness({missingCover:true});assert.equal(await h.service.tick(),true);
 assert.equal(h.doc().mediaArchive.state,'stored');assert.equal(h.doc().mediaArchive.files.length,1);
 assert.equal(h.doc().mediaArchive.files[0].mime,'video/mp4');assert.equal(h.doc().visual.status,'queued');
});
test('new videos persist only prepared frames and never upload a full video to Drive',async()=>{
 const h=harness({sampledVideo:true});assert.equal(await h.service.tick(),true);
 assert.equal(h.doc().mediaArchive.state,'sampled');assert.equal(h.doc().mediaArchive.files.length,0);
 assert.equal(h.copies(),0);assert.equal(h.doc().archiveInput,undefined);
 const full=harness({sampledVideo:true,queueFull:true});assert.equal(await full.service.tick(),false);
 assert.equal(full.doc().mediaArchive.state,'retry');assert.ok(full.doc().archiveInput.assets.length);assert.equal(full.copies(),0);
});
test('publication filters distinguish empty dealers, own/rival/both materials, formats and queues',()=>{
 const own={ideal:true,kind:'story',brands:[],archive:{state:'stored'}},rival={ideal:false,url:'https://instagram.com/reel/ABC/',brands:['RIMI']};
 assert.equal(matchesPresence([],'published'),false);assert.equal(matchesPresence([own],'own'),true);assert.equal(matchesPresence([own],'rivals'),false);
 assert.equal(matchesPresence([own,rival],'both'),true);assert.equal(formatOf(own),'story');assert.equal(formatOf(rival),'reel');
 assert.equal(matchesPresence([{...own,visual:{status:'queued'}}],'queued'),true);
 assert.equal(matchesPresence([{...own,archive:{state:'retry'}}],'archive-issue'),true);assert.equal(matchesPresence([own],'archive-issue'),false);
 assert.equal(matchesPresence([{...own,archive:{state:'stored',files:[{}]}}],'archived'),true);assert.equal(matchesPresence([own],'archived'),false);
 const automatic={username:'dealer',id:'123456789',timestamp:new Date(),caption:'IDEAL FLOOR',manualReview:{decision:'rejected'}};
 assert.equal(classify([automatic],[],[])[0].ideal,false);assert.equal(classify([{...automatic,manualReview:{decision:'reset'}}],[],[])[0].ideal,true);
});
