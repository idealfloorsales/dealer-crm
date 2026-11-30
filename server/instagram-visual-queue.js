'use strict';

const {fork} = require('node:child_process');
const {randomUUID} = require('node:crypto');
const {mkdtemp,rm} = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

async function processMedia(input,codes) {
    const directory=await mkdtemp(path.join(os.tmpdir(),'crm-ig-'));
    try {
        return await new Promise((resolve,reject)=>{
            const child=fork(require.resolve('./instagram-visual'),[],{
                execArgv:['--max-old-space-size=80'],stdio:['ignore','ignore','ignore','ipc'],
                // Recognition only needs local packages and public CDN URLs.
                env:{PATH:process.env.PATH,NODE_PATH:process.env.NODE_PATH,LANG:'C',OMP_NUM_THREADS:'1',VIPS_CONCURRENCY:'1'}
            });
            let result;
            const timer=setTimeout(()=>child.kill('SIGKILL'),100000);
            child.once('message',message=>{ result=message; });
            child.once('error',error=>{clearTimeout(timer);reject(error);});
            child.once('exit',()=>{
                clearTimeout(timer);
                if (result) resolve(result); else reject(Error('Recognition interrupted'));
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
    try { result=await recognize({assets:assets.slice(0,count),incomplete:false},codes); }
    catch (_) { result={status:'unavailable'}; }
    if (result.status==='matched') return {result};
    const examined=Boolean(input.examined || result.status!=='unavailable');
    const incomplete=Boolean(input.incomplete || result.status!=='no_match');
    if (count<assets.length) return {remaining:{assets:assets.slice(count),incomplete,examined}};
    return {result:{status:!examined ? 'unavailable' : incomplete ? 'partial' : 'no_match'}};
}

function install({History,Product,mongoose,recognize=processMedia}) {
    let busy=false, skuCache=[], cachedUntil=0;
    async function enqueue(username,posts) {
        const now=new Date(), retryBefore=new Date(+now-6*3600000);
        const writes=[];
        for (const post of posts) {
            if (!post.visualInput || post.textMatch) continue;
            const {assets,incomplete}=post.visualInput;
            const eligible=[{'visual.status':{$exists:false}}];
            if (assets.length) eligible.push({'visual.status':'unavailable'},
                {'visual.status':'partial','visual.checkedAt':{$lte:retryBefore}});
            const update=assets.length ? {$set:{visual:{status:'queued'},visualInput:{assets,incomplete},visualDue:now}} :
                {$set:{visual:{status:'unavailable',checkedAt:now}}};
            writes.push({updateOne:{filter:{username,id:post.id,$or:eligible},update}});
        }
        if (writes.length) await History.bulkWrite(writes,{ordered:false});
    }
    async function tick() {
        if (busy || mongoose.connection.readyState!==1) return false;
        busy=true;
        try {
            const lease=randomUUID();
            const claim=filter=>History.findOneAndUpdate(filter,
                {$set:{visualDue:new Date(Date.now()+150000),visualLease:lease}},
                {sort:{visualDue:1,timestamp:-1},new:true}).select('+visualInput').lean();
            // Story media expires quickly. Check it before the historical post backlog.
            const due={visualDue:{$lte:new Date()}};
            const job=await claim({...due,kind:'story'}) || await claim(due);
            if (!job) return;
            if (Date.now()>=cachedUntil) {
                skuCache=await Product.distinct('sku',{product_type:{$ne:'equipment'}});
                cachedUntil=Date.now()+3600000;
            }
            const {remaining,result}=await checkBatch(job.visualInput,skuCache,recognize);
            // Release processed URLs. Large albums resume at their next unseen slide.
            const update=remaining ? {$set:{visualInput:remaining,visualDue:new Date()},$unset:{visualLease:1}} :
                {$set:{visual:{...result,checkedAt:new Date()}},$unset:{visualInput:1,visualDue:1,visualLease:1}};
            await History.updateOne({_id:job._id,visualLease:lease},update);
            return true;
        } catch (error) { console.warn('Instagram visual check interrupted',error.name); }
        finally { busy=false; }
    }
    async function poll() {
        const processed=await tick();
        setTimeout(poll,processed ? 1000 : 30000).unref();
    }
    setTimeout(poll,10000).unref();
    return {enqueue,tick};
}
module.exports={install,processMedia,checkBatch};
