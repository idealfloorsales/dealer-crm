'use strict';

const {fork} = require('node:child_process');
const {randomUUID} = require('node:crypto');
const {mkdtemp,rm} = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {VISUAL_REVISION,FRAME_STEP}=require('./instagram-visual');

async function processMedia(input,codes) {
    const directory=await mkdtemp(path.join(os.tmpdir(),'crm-ig-'));
    try {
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
            child.send({input,codes,directory});
        });
    } finally { await rm(directory,{force:true,recursive:true}); }
}

async function checkBatch(input,codes,recognize) {
    const {assets}=input;
    const nextVideo=assets.findIndex(asset=>asset.video);
    const count=nextVideo===0 ? 1 : Math.min(3,nextVideo<0 ? assets.length : nextVideo);
    let result;
    try { result=await recognize({assets:assets.slice(0,count),incomplete:false,examined:Boolean(input.examined)},codes); }
    catch (_) { result={status:'unavailable'}; }
    if (result.status==='matched') return {result};
    if(result.status==='continuing' && result.remaining?.assets?.length) return {remaining:{
        assets:[...result.remaining.assets,...assets.slice(count)],
        incomplete:Boolean(input.incomplete || result.remaining.incomplete),examined:Boolean(input.examined || result.remaining.examined)
    }};
    const examined=Boolean(input.examined || result.status!=='unavailable');
    const incomplete=Boolean(input.incomplete || result.status!=='no_match');
    if (count<assets.length) return {remaining:{assets:assets.slice(count),incomplete,examined}};
    return {result:{status:!examined ? 'unavailable' : incomplete ? 'partial' : 'no_match'}};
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
    return worked?Math.max(10000,Math.ceil(elapsed*0.75)):30000;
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
function install({History,Product,mongoose,recognize=processMedia,canRun=memoryAvailable}) {
    let busy=false, skuCache=[], cachedUntil=0, turn=0;
    async function enqueue(username,posts) {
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
        busy=true;
        try {
            const lease=randomUUID();
            const claim=filter=>History.findOneAndUpdate(filter,
                {$set:{visualDue:new Date(Date.now()+150000),visualLease:lease}},
                {sort:{visualDue:1,timestamp:-1},new:true}).select('+visualInput').lean();
            const now=new Date();
            const due={visualDue:{$lte:now},'visual.status':'queued'};
            let job;
            for(const priority of claimPlan(now,++turn)){
                job=await claim({...due,...priority});
                if(job)break;
            }
            if (!job) return false;
            if(job.textMatch){
                await History.updateOne({_id:job._id,visualLease:lease},{$unset:{visual:1,visualInput:1,visualDue:1,visualLease:1,visualSourceAt:1}});
                return true;
            }
            if (Date.now()>=cachedUntil) {
                skuCache=await Product.distinct('sku',{product_type:{$ne:'equipment'}});
                cachedUntil=Date.now()+3600000;
            }
            const {remaining,result}=job.visualInput?.assets?.length ? await checkBatch(job.visualInput,skuCache,recognize) : {result:{status:'unavailable'}};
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
            if(result && saved.modifiedCount) console.info('Instagram visual completed '+JSON.stringify({kind:job.kind || 'post',status:result.status,method:result.method || '',revision:VISUAL_REVISION}));
            return true;
        } catch (error) { console.warn('Instagram visual check interrupted',error.name); }
        finally { busy=false; }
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
module.exports={install,processMedia,checkBatch,refreshQueuedInput,claimPlan,pollDelay};
