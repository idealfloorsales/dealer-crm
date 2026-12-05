'use strict';

const {fork} = require('node:child_process');
const {randomUUID} = require('node:crypto');
const {mkdtemp,rm,writeFile} = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {VISUAL_REVISION,FRAME_STEP}=require('./instagram-visual');
const {catalog,mergeEvidence}=require('./instagram-competitor-vision');
const {heavyGate}=require('./heavy-work');

let logoCacheDir;
async function processMedia(input,codes,competitors=[],mediaStore) {
    if(competitors.length&&!logoCacheDir){
        logoCacheDir=await mkdtemp(path.join(os.tmpdir(),'crm-ig-logos-'));
        process.once('exit',()=>{try{require('node:fs').rmSync(logoCacheDir,{recursive:true,force:true});}catch(_){}});
    }
    const logoCacheFile=competitors.length?path.join(logoCacheDir,'templates.bin'):undefined;
    const directory=await mkdtemp(path.join(os.tmpdir(),'crm-ig-'));
    try {
        const archiveFiles={};
        for(const asset of input.assets||[])for(const role of ['url','thumbnail']){
            const value=asset[role],key=typeof value==='string'&&value.match(/^crm-archive:([a-f0-9]{64})$/)?.[1];
            if(!key||archiveFiles[value])continue;
            if(!mediaStore)throw Error('Archive unavailable');
            const {buffer}=await mediaStore.get(key),file=path.join(directory,'archive-'+key+'.bin');
            await writeFile(file,buffer,{mode:0o600});archiveFiles[value]=file;
        }
        return await new Promise((resolve,reject)=>{
            const child=fork(require.resolve('./instagram-visual'),[],{
                execArgv:['--max-old-space-size=80'],stdio:['ignore','ignore','ignore','ipc'],
                // Recognition only needs local packages and public CDN URLs.
                env:{PATH:process.env.PATH,NODE_PATH:process.env.NODE_PATH,LANG:'C',OMP_NUM_THREADS:'1',VIPS_CONCURRENCY:'1'}
            });
            try {os.setPriority(child.pid,os.constants.priority.PRIORITY_LOW);} catch (_) {}
            let result,checkpoint;
            const timer=setTimeout(()=>child.kill('SIGKILL'),100000);
            child.on('message',message=>{
                if(message.type==='checkpoint') checkpoint=message.remaining;
                else result=message.type==='result' ? message.result : message;
            });
            child.once('error',error=>{clearTimeout(timer);reject(error);});
            child.once('exit',()=>{
                clearTimeout(timer);
                if(result) resolve(result);
                else if(checkpoint) resolve({status:'continuing',remaining:checkpoint});
                else reject(Error('Recognition interrupted'));
            });
            child.send({input,codes,directory,competitors,logoCacheFile,archiveFiles});
        });
    } finally { await rm(directory,{force:true,recursive:true}); }
}

async function checkBatch(input,codes,recognize) {
    const {assets}=input;
    const nextVideo=assets.findIndex(asset=>asset.video);
    const count=nextVideo===0 ? 1 : Math.min(3,nextVideo<0 ? assets.length : nextVideo);
    let result;
    try { result=await recognize({assets:assets.slice(0,count),incomplete:false,examined:Boolean(input.examined),...(input.wantGeminiSample?{wantGeminiSample:true}:{})},codes); }
    catch (_) { result={status:'unavailable'}; }
    const review=result.geminiSamples?.length?{geminiSamples:result.geminiSamples}:{};
    if (result.status==='matched') return {...review,result};
    if(result.status==='continuing' && result.remaining?.assets?.length) return {...review,remaining:{
        assets:[...result.remaining.assets,...assets.slice(count)],
        incomplete:Boolean(input.incomplete || result.remaining.incomplete),examined:Boolean(input.examined || result.remaining.examined)
    }};
    const examined=Boolean(input.examined || result.status!=='unavailable');
    const incomplete=Boolean(input.incomplete || result.status!=='no_match');
    if (count<assets.length) return {...review,remaining:{assets:assets.slice(count),incomplete,examined}};
    return {...review,result:{status:!examined ? 'unavailable' : incomplete ? 'partial' : 'no_match'}};
}

async function checkMultiBatch(input,codes,recognize,records){
    const assets=input.assets||[],video=assets.findIndex(a=>a.video);
    const count=video===0?1:Math.min(3,video<0?assets.length:video);
    let outcome;
    try{outcome=await recognize({...input,assets:assets.slice(0,count),incomplete:false},codes,records);}
    catch(_){outcome={status:'unavailable'};}
    const ownEvidence=input.ownEvidence||outcome.ownEvidence||outcome.remaining?.ownEvidence||null;
    const competitorMatches=mergeEvidence(input.competitorMatches,outcome.competitorMatches,outcome.remaining?.competitorMatches);
    const state={ownEvidence,competitorMatches,multiRevision:input.multiRevision,skipOwn:input.skipOwn};
    const review=outcome.geminiSamples?.length?{geminiSamples:outcome.geminiSamples}:{};
    if(outcome.status==='continuing'&&outcome.remaining?.assets?.length)return {...review,remaining:{...state,
        assets:[...outcome.remaining.assets,...assets.slice(count)],incomplete:Boolean(input.incomplete||outcome.remaining.incomplete),
        examined:Boolean(input.examined||outcome.remaining.examined)}};
    const examined=Boolean(input.examined||outcome.status!=='unavailable');
    const incomplete=Boolean(input.incomplete||outcome.status!=='no_match');
    if(count<assets.length)return {...review,remaining:{...state,assets:assets.slice(count),examined,incomplete}};
    return {...review,result:{...state,status:!examined?'unavailable':incomplete?'partial':'no_match'}};
}
function installCatalog(CompRef){
    let cached=null,until=0,inFlight;
    return async()=>{
        if(!CompRef)return null;
        if(cached&&Date.now()<until)return cached;
        if(!inFlight)inFlight=(async()=>{
            const rows=await CompRef.find({}).select('name logoUrl instagram').lean();
            cached=catalog(rows);until=Date.now()+300000;return cached;
        })().catch(error=>{console.warn('Instagram competitor catalog unavailable',error.name);until=Date.now()+60000;return cached;}).finally(()=>{inFlight=null;});
        return inFlight;
    };
}
function sameLease(row){
    return {_id:row._id,visualDue:row.visualDue??null,visualLease:row.visualLease??null};
}
async function enqueueMulti(History,username,posts,directory,now=new Date()){
    const candidates=posts.filter(p=>p.visualInput&&p.id);
    if(!candidates.length)return;
    const rows=await History.find({username,id:{$in:candidates.map(p=>String(p.id))}})
        .select('id visual competitorVisual +visualInput +visualDue +visualLease').lean();
    const byId=new Map(rows.map(r=>[String(r.id),r])),writes=[];
    const retryBefore=+now-6*3600000;
    for(const p of candidates){
        const row=byId.get(String(p.id));
        if(!row||row.visualLease&&+new Date(row.visualDue)>+now)continue;
        const fresh=p.visualInput,previous=row.competitorVisual,own=row.visual;
        const needOwn=!p.textMatch&&(!own||own.status==='queued'||own.status==='unavailable'||own.status==='partial'&&+new Date(own.checkedAt||0)<=retryBefore);
        const same=previous?.revision===directory.revision;
        const waiting=same&&previous.status==='queued'&&row.visualInput?.assets?.length;
        const due=!same||!previous||previous.status==='queued'||(['partial','unavailable'].includes(previous.status)&&+new Date(previous.checkedAt||0)<=retryBefore);
        const matches=mergeEvidence(previous?.matches);
        if(waiting){
            const input=refreshQueuedInput(row.visualInput,fresh);
            if(input)writes.push({updateOne:{filter:sameLease(row),update:{$set:{visualInput:input,visualSourceAt:now}}}});
            continue;
        }
        if(!due&&!needOwn)continue;
        if(!fresh.assets?.length){
            if(row.visualInput?.assets?.length)continue;
            const set={competitorVisual:{status:'unavailable',revision:directory.revision,matches,checkedAt:now}};
            if(needOwn)set.visual={status:'unavailable',checkedAt:now};
            writes.push({updateOne:{filter:sameLease(row),update:{$set:set}}});
            continue;
        }
        const set={visualInput:{assets:fresh.assets,incomplete:Boolean(fresh.incomplete),multiRevision:directory.revision},
            visualDue:now,visualSourceAt:now,competitorVisual:{status:'queued',revision:directory.revision,matches}};
        if(needOwn)set.visual={status:'queued'};
        writes.push({updateOne:{filter:sameLease(row),update:{$set:set,$unset:{visualLease:1}}}});
    }
    if(writes.length)await History.bulkWrite(writes,{ordered:false});
}

// Refresh signed media locators without losing the saved frame cursor or album progress.
function refreshQueuedInput(current,fresh){
    if(!current?.assets?.length||!fresh?.assets?.length)return null;
    const latest=new Map(fresh.assets.map(a=>[a.slide+'/'+Boolean(a.video),a]));
    let changed=false;
    const assets=current.assets.map(a=>{
        const next=latest.get(a.slide+'/'+Boolean(a.video));
        if(!next)return a;
        const url=next.url||a.url,thumbnail=next.thumbnail||a.thumbnail;
        if(url===a.url&&thumbnail===a.thumbnail)return a;
        changed=true;
        return {...a,url,thumbnail};
    });
    return changed?{...current,assets}:null;
}
function claimPlan(now,turn){
    const freshStory={kind:'story',timestamp:{$gte:new Date(+now-24*3600000)}};
    const recent={timestamp:{$gte:new Date(+now-72*3600000)}};
    const renewed={visualSourceAt:{$gte:new Date(+now-6*3600000)}};
    // Every fourth pass gives the historical backlog a chance; do not let old
    // expired stories crowd out recently collected, still available media.
    return turn%4===0?[{},freshStory,recent,renewed]:[freshStory,recent,renewed,{}];
}
function pollDelay(worked,elapsed){
    return worked?Math.max(5000,Math.ceil(elapsed*0.75)):30000;
}
function memoryAvailable(){
    // One child only. Leave room for its native/WASM allocations and CRM API.
    // cgroup v2 working set excludes reclaimable file cache.
    try{
        const fs=require('node:fs');
        const limit=Number(fs.readFileSync('/sys/fs/cgroup/memory.max','utf8').trim());
        const used=Number(fs.readFileSync('/sys/fs/cgroup/memory.current','utf8').trim());
        const cache=Number(fs.readFileSync('/sys/fs/cgroup/memory.stat','utf8').match(/^inactive_file (\d+)$/m)?.[1]||0);
        if(Number.isFinite(limit)&&limit>0&&Number.isFinite(used))return limit-Math.max(0,used-cache)>=180*1024*1024;
    }catch(_){}
    return process.memoryUsage().rss<332*1024*1024;
}
function install({History,Product,CompRef,mongoose,reviewer,mediaStore,recognize=(input,codes,records)=>processMedia(input,codes,records,mediaStore),canRun=memoryAvailable,gate=heavyGate}) {
    let busy=false, skuCache=[], cachedUntil=0, turn=0;
    const getCatalog=installCatalog(CompRef);
    async function enqueue(username,posts) {
        const directory=await getCatalog();
        if(directory?.records.length)return enqueueMulti(History,username,posts,directory);
        const now=new Date(), retryBefore=new Date(+now-6*3600000);
        const writes=[];
        const fresh=new Map(posts.filter(p=>!p.textMatch&&p.visualInput?.assets?.length).map(p=>[String(p.id),p.visualInput]));
        for (const post of posts) {
            if (!post.visualInput || post.textMatch) continue;
            const {assets,incomplete}=post.visualInput;
            const eligible=[{'visual.status':{$exists:false}}];
            if (assets.length) eligible.push({'visual.status':'unavailable'},
                {'visual.status':'partial','visual.checkedAt':{$lte:retryBefore}});
            if(assets.some(asset=>asset.video)) eligible.push({'visual.status':'no_match','visual.revision':{$ne:VISUAL_REVISION}});
            const update=assets.length ? {$set:{visual:{status:'queued'},visualInput:{assets,incomplete},visualDue:now,visualSourceAt:now}} :
                {$set:{visual:{status:'unavailable',checkedAt:now}}};
            writes.push({updateOne:{filter:{username,id:post.id,$or:eligible},update}});
        }
        if (writes.length) await History.bulkWrite(writes,{ordered:false});
        // Newly fetched locators can revive queued posts whose old signed URLs expired.
        // Never replace input that is actively leased by another worker.
        if(fresh.size){
            const queued=await History.find({username,id:{$in:[...fresh.keys()]},'visual.status':'queued',visualLease:{$exists:false}})
                .select('id +visualInput +visualDue').lean();
            const renew=[];
            for(const row of queued){
                const input=refreshQueuedInput(row.visualInput,fresh.get(String(row.id)));
                if(input)renew.push({updateOne:{filter:{_id:row._id,'visual.status':'queued',visualLease:{$exists:false},visualDue:row.visualDue??null},
                    update:{$set:{visualInput:input,visualSourceAt:now}}}});
            }
            if(renew.length)await History.bulkWrite(renew,{ordered:false});
        }
        const confirmed=posts.filter(p=>p.textMatch).map(p=>String(p.id));
        if(confirmed.length)await History.updateMany({username,id:{$in:confirmed},'visual.status':'queued',visualLease:{$exists:false}},
            {$unset:{visual:1,visualInput:1,visualDue:1,visualSourceAt:1}});
    }
    async function tick() {
        if (busy || mongoose.connection.readyState!==1 || !canRun()) return false;
        const release=gate.tryVisual();
        if(!release)return false;
        busy=true;
        try {
            const lease=randomUUID();
            const claim=filter=>History.findOneAndUpdate(filter,
                {$set:{visualDue:new Date(Date.now()+150000),visualLease:lease}},
                {sort:{visualDue:1,timestamp:-1},new:true}).select('+visualInput +mediaArchive').lean();
            const now=new Date(),directory=await getCatalog();
            const multi=Boolean(directory?.records.length);
            const due=multi?{visualDue:{$lte:now},$or:[{'visual.status':'queued'},{'competitorVisual.status':'queued'}]}:{visualDue:{$lte:now},'visual.status':'queued'};
            let job;
            for(const priority of claimPlan(now,++turn)){
                job=await claim({...due,...priority});
                if(job)break;
            }
            if(!job&&mediaStore&&reviewer){
                // Free-tier AI has a small daily budget. Revisit saved stories
                // when its queue has room instead of losing skipped evidence.
                const deferred=await History.findOne({kind:'story','mediaArchive.state':'stored','geminiReview.status':{$exists:false},
                    'visual.status':{$in:['no_match','partial','unavailable']},
                    $or:[{textMatch:{$ne:true},'manualReview.confirmed':{$ne:true}},{'competitorVisual.matches.0':{$exists:false}}]}).sort({timestamp:1}).select('+mediaArchive').lean();
                if(deferred&&await reviewer.canSample(deferred).catch(()=>false)){
                    const files=deferred.mediaArchive.files||[],bySlide=new Map();
                    for(const f of files){if(!bySlide.has(f.slide))bySlide.set(f.slide,{slide:f.slide,video:false});const a=bySlide.get(f.slide);a[f.role]='crm-archive:'+f.key;if(f.role==='url')a.video=f.mime==='video/mp4';}
                    await History.updateOne({_id:deferred._id,'geminiReview.status':{$exists:false},visualLease:{$exists:false}},
                        {$set:{visual:{status:'queued'},'competitorVisual.status':'queued',visualInput:{assets:[...bySlide.values()]},visualDue:now}});
                }
            }
            if (!job) return false;
            if(job.kind==='story'&&job.geminiReview?.coverage==='representative'&&job.geminiReview.status==='checked'){
                // This is a sampled AI conclusion, never an assertion that every
                // frame was scanned. Preserve any earlier positive local evidence.
                const set={'competitorVisual.status':'sampled'};
                if(job.visual?.status!=='matched')set.visual={status:'no_match',checkedAt:new Date()};
                await History.updateOne({_id:job._id,visualLease:lease},{$set:set,$unset:{visualInput:1,visualDue:1,visualLease:1,visualSourceAt:1}});
                return true;
            }
            if(job.mediaArchive?.state==='sampled'){
                await History.updateOne({_id:job._id,visualLease:lease},{$set:{visualDue:new Date(Date.now()+5*60000)},$unset:{visualLease:1}});
                return false;
            }
            if(job.mediaArchive?.files?.length)job.visualInput=require('./instagram-media-archive').storedInput(job.visualInput,job.mediaArchive.files);
            if(job.textMatch&&!multi){
                await History.updateOne({_id:job._id,visualLease:lease},{$unset:{visual:1,visualInput:1,visualDue:1,visualLease:1,visualSourceAt:1}});
                return true;
            }
            if (Date.now()>=cachedUntil) {
                skuCache=await Product.distinct('sku',{product_type:{$ne:'equipment'}});
                cachedUntil=Date.now()+3600000;
            }
            if(multi){
                const input=job.visualInput||{assets:[],incomplete:true};
                const fresh=input.multiRevision===directory.revision;
                // Existing own-only jobs may have discarded earlier slides.
                const reset=fresh?input:{...input,assets:(input.assets||[]).map(({progress,...asset})=>asset),
                    incomplete:Boolean(input.incomplete||input.examined||input.multiRevision||(input.assets||[]).some(a=>a.progress))};
                const oldOwn=job.visual?.status==='matched'?job.visual:null;
                const start={...reset,multiRevision:directory.revision,skipOwn:Boolean(job.textMatch||oldOwn),
                    ownEvidence:oldOwn||input.ownEvidence||null,
                    competitorMatches:mergeEvidence(job.competitorVisual?.matches,input.competitorMatches)};
                // Capture only when the administrator has opted in and the small queue has room.
                const wantGeminiSample=Boolean(reviewer&&await reviewer.canSample(job).catch(()=>false));
                const started=Date.now();
                const outcome=start.assets?.length?await checkMultiBatch({...start,wantGeminiSample},skuCache,recognize,directory.records):
                    {result:{status:'unavailable',ownEvidence:start.ownEvidence,competitorMatches:start.competitorMatches}};
                const evidence=outcome.remaining||outcome.result;
                const own=evidence.ownEvidence;
                const rivalStatus=outcome.remaining?'queued':evidence.status==='no_match'?'complete':evidence.status;
                const set={competitorVisual:{status:rivalStatus,revision:directory.revision,matches:evidence.competitorMatches||[],
                    ...(outcome.remaining?{}:{checkedAt:new Date()})}};
                if(own&&!oldOwn)set.visual={...own,revision:VISUAL_REVISION,checkedAt:new Date()};
                else if(!job.textMatch&&!oldOwn)set.visual=outcome.remaining?{status:'queued',revision:VISUAL_REVISION}:
                    {status:evidence.status,revision:VISUAL_REVISION,checkedAt:new Date()};
                const update=outcome.remaining?{$set:{...set,visualInput:outcome.remaining,visualDue:new Date()},$unset:{visualLease:1}}:
                    {$set:set,$unset:{visualInput:1,visualDue:1,visualLease:1,visualSourceAt:1}};
                if(!outcome.remaining&&job.textMatch&&!oldOwn&&job.visual?.status==='queued')update.$unset.visual=1;
                const saved=await History.updateOne({_id:job._id,visualLease:lease},update);
                // Review failures must never roll back or interrupt local recognition.
                if(saved.modifiedCount&&wantGeminiSample&&outcome.geminiSamples?.length&&
                    (!(own||job.textMatch||job.manualReview?.confirmed)||!evidence.competitorMatches?.length)){
                    await reviewer.enqueue(job,outcome.geminiSamples).catch(error=>console.warn('Instagram Gemini enqueue interrupted',error.name));
                }
                if(saved.modifiedCount)console.info('Instagram multi-brand visual batch '+JSON.stringify({status:rivalStatus,kind:job.kind||'post',video:Boolean(start.assets?.[0]?.video),elapsedMs:Date.now()-started,nextFrame:outcome.remaining?.assets?.[0]?.progress?.nextFrame||0,competitors:(evidence.competitorMatches||[]).length,own:Boolean(own||job.textMatch)}));
                return true;
            }
            const wantGeminiSample=Boolean(reviewer&&await reviewer.canSample(job).catch(()=>false));
            const {remaining,result,geminiSamples}=job.visualInput?.assets?.length ? await checkBatch({...job.visualInput,wantGeminiSample},skuCache,recognize) : {result:{status:'unavailable'}};
            // Release processed URLs. Large albums resume at their next unseen slide.
            const progress=remaining?.assets[0]?.progress;
            const update=remaining ? {
                $set:{visualInput:remaining,visualDue:new Date(),visual:{status:'queued',revision:VISUAL_REVISION,
                    checkedThrough:progress ? Math.max(0,(progress.nextFrame-1)*FRAME_STEP) : undefined}},
                $unset:{visualLease:1}
            } : {
                $set:{visual:{...result,revision:VISUAL_REVISION,checkedAt:new Date()}},
                $unset:{visualInput:1,visualDue:1,visualLease:1,visualSourceAt:1}
            };
            const saved=await History.updateOne({_id:job._id,visualLease:lease},update);
            if(saved.modifiedCount&&wantGeminiSample&&geminiSamples?.length)await reviewer.enqueue(job,geminiSamples).catch(()=>{});
            if(result && saved.modifiedCount) console.info('Instagram visual completed '+JSON.stringify({kind:job.kind || 'post',status:result.status,method:result.method || '',revision:VISUAL_REVISION}));
            return true;
        } catch (error) { console.warn('Instagram visual check interrupted',error.name); }
        finally { busy=false;release(); }
    }
    async function poll() {
        const started=Date.now();
        const worked=await tick();
        // Keep a single worker, with a shorter cooldown for quick checks.
        // The frame cursor and 0.5s sampling density remain unchanged.
        setTimeout(poll,pollDelay(worked,Date.now()-started)).unref();
    }
    setTimeout(poll,10000).unref();
    return {enqueue,tick};
}
module.exports={install,processMedia,checkBatch,checkMultiBatch,enqueueMulti,refreshQueuedInput,claimPlan,pollDelay,memoryAvailable};
