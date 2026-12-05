'use strict';
const {handles,handle}=require('../public/instagram-accounts');
const {cdnUrl,brandInCaption}=require('./instagram-feed');
// first-penguin/instagram-stories-downloader: the Store slug was renamed.
// Apify's permanent Actor ID keeps the integration working across future renames.
const ACTOR='K9fzgWN0Vx7SDEWxS';
const MONITOR='apify-stories-monitor-v2';
const INTERVAL_HOURS=24;
const BATCH_SIZE=10, MAX_ITEMS=50, MAX_USD=0.20, INTERVAL=INTERVAL_HOURS*3600000;
const successful=new Set(['received','no_active_stories']);
const quotaErrors=new Set(['not-enough-usage-to-run-paid-actor','apify-plan-required-to-use-paid-actor','monthly-usage-limit-too-low','no-payment-method-available','apify_http_402','limit-reached']);
const authErrors=new Set(['invalid-token','token-not-provided','insufficient-permissions','apify_http_401','apify_http_403','store-terms-not-accepted']);
const {randomUUID}=require('node:crypto');
const terminal=new Set(['SUCCEEDED','FAILED','ABORTED','TIMED-OUT']);

function normalizeItems(items,usernames,now=new Date()) {
    if(!Array.isArray(items)) throw Error('invalid_dataset');
    const allowed=new Set(usernames),posts=new Map(),states=new Map(usernames.map(u=>[u,'missing']));
    let rejected=0;
    for(const item of items) {
        const username=handle(item?.username);
        if(!allowed.has(username)) {rejected++;continue;}
        if(item.status!=='ok') {
            const status=['no_active_stories','private','not_found','failed'].includes(item.status) ? item.status : 'invalid';
            if(states.get(username)!=='received') states.set(username,status);
            continue;
        }
        const timestamp=new Date(item.postedAt),id=String(item.storyId || '');
        if(item.source!=='story' || !/^\d{5,30}$/.test(id) || !Number.isFinite(+timestamp) ||
            +timestamp>+now+60000 || +timestamp<+now-26*3600000 || !['image','video'].includes(item.mediaType)) {
            rejected++;states.set(username,'partial');continue;
        }
        const image=cdnUrl(item.imageUrl),video=cdnUrl(item.videoUrl);
        const caption=[...(Array.isArray(item.mentions)?item.mentions:[]).filter(v=>typeof v==='string').map(v=>'@'+v.replace(/^@/,'')),
            ...(Array.isArray(item.hashtags)?item.hashtags:[]).filter(v=>typeof v==='string').map(v=>'#'+v)].join(' ').slice(0,4000);
        const isVideo=item.mediaType==='video';
        const assets=isVideo ? (video || image ? [{url:video,thumbnail:image,video:true,slide:0}] : []) :
            image ? [{url:image,thumbnail:'',video:false,slide:0}] : [];
        posts.set(username+'/'+id,{id,username,kind:'story',timestamp,caption,textMatch:brandInCaption(caption),
            permalink:'https://www.instagram.com/stories/'+username+'/'+id+'/',
            visualInput:{assets,incomplete:!assets.length || (isVideo&&!video)}});
        if(states.get(username)!=='partial') states.set(username,'received');
    }
    return {posts:[...posts.values()],accounts:[...states].map(([username,status])=>({username,status,checkedAt:now})),rejected};
}
// Prioritize accounts that have not been reached, then the oldest checks.
// Every unique public dealer handle belongs to each cycle, without a city limit.
function cycleHandles(dealers,accounts=[]){
    const last=new Map(accounts.map(a=>[a.username,a]));
    return [...new Set(dealers.flatMap(handles))].sort((a,b)=>{
        const x=last.get(a),y=last.get(b);
        const rank=v=>v ? successful.has(v.status) ? 2 : 1 : 0;
        return rank(x)-rank(y) || (+new Date(x?.checkedAt||0)-+new Date(y?.checkedAt||0)) || a.localeCompare(b);
    });
}
function mergeAccounts(previous,updates){
    const result=new Map(previous.map(a=>[a.username,a]));
    for(const account of updates)result.set(account.username,account);
    return [...result.values()];
}
function cycleProgress(accounts,targets,startedAt){
    const allowed=new Set(targets), since=+new Date(startedAt||0);
    const scanned=accounts.filter(a=>allowed.has(a.username)&&since>0&&+new Date(a.checkedAt)>=since);
    return {target:allowed.size,attempted:scanned.length,verified:scanned.filter(a=>successful.has(a.status)).length,
        unavailable:scanned.filter(a=>!successful.has(a.status)).length};
}
function batchInput(usernames){
    return {usernames:usernames.slice(0,BATCH_SIZE),includeStories:true,includeHighlights:false,saveMedia:false,maxItems:MAX_ITEMS,statusRows:true,monitor:false};
}
// A completed cycle may still have a four-hour deadline from the old release.
function dailyNextRun(job){
    if(!job || !['completed','partial'].includes(job.state) || !job.startedAt)return job?.nextRunAt||null;
    const start=+new Date(job.startedAt), next=+new Date(job.nextRunAt||0);
    if(!Number.isFinite(start)||!Number.isFinite(next))return job.nextRunAt||null;
    return new Date(Math.max(start+INTERVAL,next));
}
function retryPause(error){
    if(quotaErrors.has(error)||authErrors.has(error))return 24*3600000;
    if(error==='apify_http_429'||error==='rate-limit-exceeded'||error==='too-many-requests')return 3600000;
    return INTERVAL;
}
// Recover already collected locators during the archive upgrade. These are
// read-only provider calls; they must never start or resurrect a paid run.
async function recoverRecentMedia({request,archive,usernames,now=new Date()}){
    const since=new Date(+now-26*3600000);
    const {data}=await request('actors/'+ACTOR+'/runs?status=SUCCEEDED&desc=1&limit=12&startedAfter='+encodeURIComponent(since.toISOString()));
    if(!Array.isArray(data?.items))throw Error('invalid_run_response');
    const posts=new Map();let datasets=0;
    for(const run of data.items.slice(0,12)){
        if(run.actId!==ACTOR||run.status!=='SUCCEEDED'||!(+new Date(run.finishedAt)>=+since)||
            !/^[a-zA-Z0-9]{5,40}$/.test(run.defaultDatasetId||''))continue;
        const items=await request('datasets/'+run.defaultDatasetId+'/items?format=json&clean=true&limit=100');datasets++;
        for(const post of normalizeItems(items,usernames,now).posts)posts.set(post.username+'/'+post.id,post);
    }
    const groups=new Map();for(const post of posts.values()){if(!groups.has(post.username))groups.set(post.username,[]);groups.get(post.username).push(post);}
    for(const [username,rows] of groups)await archive(username,rows);
    return {datasets,posts:posts.size};
}
function install({mongoose,Dealer,getWorkingDealerFilter,archive,app,requireAdmin,mediaStore}) {
    const schema=new mongoose.Schema({_id:String,state:String,actorId:String,runId:String,datasetId:String,usernames:[String],
        leaseUntil:Date,leaseId:String,startedAt:Date,finishedAt:Date,error:String,received:Number,rejected:Number,costUsd:Number,retries:{type:Number,default:0},
        recognitionReported:Boolean,recognition:{total:Number,matched:Number,pending:Number,unavailable:Number},accounts:[{_id:false,username:String,status:String,checkedAt:Date}],
        cycleTargets:[String],remaining:[String],nextRunAt:Date,cyclePartial:Boolean,costUnknown:Boolean,
        mediaRecoveryAt:Date,mediaRecoveryDue:Date,mediaRecoveryLease:String});
    const Job=mongoose.model('InstagramStoriesJob',schema);
    let busy=false;
    const configured=()=>Boolean(process.env.APIFY_TOKEN?.trim());
    async function request(path,options={}) {
        const response=await fetch('https://api.apify.com/v2/'+path,{...options,redirect:'error',signal:AbortSignal.timeout(25000),
            headers:{Authorization:'Bearer '+process.env.APIFY_TOKEN.trim(),'Content-Type':'application/json'}});
        if(!response.ok){
            const body=await response.json().catch(()=>({}));
            if(response.status===404&&/^(?:acts|actors)\//.test(path))throw Error('actor_unavailable');
            const known=new Set([...quotaErrors,...authErrors,'max-total-charge-usd-below-minimum','actor-not-found','invalid-input','rate-limit-exceeded','too-many-requests']);
            throw Error(known.has(body.error?.type)?body.error.type:'apify_http_'+response.status);
        }
        return response.json();
    }
    async function status(usernames) {
        const job=await Job.findById(MONITOR).lean();
        const allowed=usernames ? new Set(usernames):null;
        const targets=(job?.cycleTargets||usernames||[]).filter(u=>!allowed||allowed.has(u));
        const accounts=(job?.accounts||[]).filter(a=>!allowed||allowed.has(a.username));
        const unavailable=job?.state==='failed'&&!job.runId&&['apify_http_404','actor-not-found','actor_unavailable'].includes(job.error);
        return {configured:configured(),mode:'automatic',state:unavailable?'provider_unavailable':job?.state||'waiting',startedAt:job?.startedAt||null,
            finishedAt:job?.finishedAt||null,nextRunAt:dailyNextRun(job),intervalHours:INTERVAL_HOURS,
            received:job?.received||0,rejected:job?.rejected||0,error:job?.error||'',
            costUsd:job?.costUnknown?null:job?.costUsd??null,progress:cycleProgress(accounts,targets,job?.startedAt),
            accounts:accounts.map(a=>({username:a.username,status:a.status,checkedAt:a.checkedAt}))};
    }
    async function tick(){
        if(busy||!configured()||mongoose.connection.readyState!==1)return;
        busy=true;
        let job,leaseId,activeRun=false;
        const now=new Date();
        const release={$unset:{leaseUntil:1,leaseId:1}};
        const save=update=>Job.updateOne({_id:MONITOR,leaseId},update);
        try{
            // A lost response while launching an external paid run is not retried immediately.
            await Job.updateOne({_id:MONITOR,state:'starting',leaseUntil:{$lt:now}},
                {$set:{state:'failed',error:'launch_uncertain',finishedAt:now,nextRunAt:new Date(+now+INTERVAL)},...release});
            await Job.updateOne({_id:MONITOR},{$setOnInsert:{state:'idle'}},{upsert:true});
            const scheduled=await Job.findById(MONITOR).lean();
            // Recover the old slug's definite launch refusal once. Never retry an
            // uncertain launch or an existing run; new failures retain daily backoff.
            if(scheduled&&!scheduled.actorId&&!scheduled.runId&&['failed','provider_unavailable'].includes(scheduled.state)&&
                ['apify_http_404','actor-not-found','actor_unavailable'].includes(scheduled.error)){
                await Job.updateOne({_id:MONITOR,state:scheduled.state,error:scheduled.error,
                    actorId:{$exists:false},runId:{$exists:false},
                    $or:[{leaseUntil:{$exists:false}},{leaseUntil:{$lt:now}}]},
                    {$set:{actorId:ACTOR,nextRunAt:now}});
            }
            const nextDaily=dailyNextRun(scheduled);
            if(scheduled && ['completed','partial'].includes(scheduled.state) && nextDaily &&
                +nextDaily>+new Date(scheduled.nextRunAt||0)){
                // Compare the old cycle fields so a concurrent worker cannot be overwritten.
                await Job.updateOne({_id:MONITOR,state:scheduled.state,startedAt:scheduled.startedAt,nextRunAt:scheduled.nextRunAt??null},
                    {$set:{nextRunAt:nextDaily}});
            }
            leaseId=randomUUID();
            job=await Job.findOneAndUpdate({_id:MONITOR,state:{$ne:'starting'},
                $and:[{$or:[{leaseUntil:{$exists:false}},{leaseUntil:{$lt:now}}]},
                    {$or:[{nextRunAt:{$exists:false}},{nextRunAt:null},{nextRunAt:{$lte:now}}]}]},
                {$set:{leaseId,leaseUntil:new Date(+now+300000)}},{new:true}).lean();
            if(!job)return;
            activeRun=job.state==='running';
            if(!activeRun){
                if(job.state!=='waiting'||!job.remaining?.length){
                    const dealers=await Dealer.find(getWorkingDealerFilter({$or:[{instagram:{$type:'string',$ne:''}},{'instagram_extra.0':{$exists:true}}]})).select('instagram instagram_extra').lean();
                    const targets=cycleHandles(dealers,job.accounts||[]);
                    if(!targets.length){await save({$set:{state:'idle',cycleTargets:[],remaining:[],accounts:[],nextRunAt:new Date(+now+INTERVAL)},...release});return;}
                    const targetSet=new Set(targets);
                    job={...job,cycleTargets:targets,remaining:targets,accounts:(job.accounts||[]).filter(a=>targetSet.has(a.username)),startedAt:now};
                    const init=await save({$set:{state:'waiting',cycleTargets:targets,remaining:targets,accounts:job.accounts,startedAt:now,
                        finishedAt:null,error:'',received:0,rejected:0,costUsd:0,costUnknown:false,cyclePartial:false,retries:0,nextRunAt:null}});
                    if(!init.matchedCount)return;
                }
                const input=batchInput(job.remaining);
                const usernames=input.usernames,remaining=job.remaining.slice(usernames.length);
                // Persist the launch intent before POST; never start a second run with this lease.
                const launch=await save({$set:{state:'starting',actorId:ACTOR,usernames,remaining,retries:0,error:''},$unset:{runId:1,datasetId:1}});
                if(!launch.matchedCount)return;
                const result=await request('actors/'+ACTOR+'/runs?build=0.1.13&timeout=180&memory=256&maxTotalChargeUsd='+MAX_USD,
                    {method:'POST',body:JSON.stringify(input)});
                if(!result.data?.id)throw Error('invalid_run_response');
                await save({$set:{state:'running',runId:result.data.id},...release});
                console.info('Instagram stories monitor batch started accounts='+usernames.length+' remaining='+remaining.length);
                return;
            }
            const {data:run}=await request('actor-runs/'+encodeURIComponent(job.runId));
            if(!run||!terminal.has(run.status)){await save(release);return;}
            if(!run.defaultDatasetId)throw Error('missing_dataset');
            // Bound the provider dataset read. 50 story rows + 10 status rows fit comfortably.
            const items=await request('datasets/'+encodeURIComponent(run.defaultDatasetId)+'/items?format=json&clean=true&limit=100');
            const reference=new Date(run.finishedAt||now);
            const result=normalizeItems(items,job.usernames,Number.isFinite(+reference)?reference:now);
            const grouped=new Map();
            for(const post of result.posts){if(!grouped.has(post.username))grouped.set(post.username,[]);grouped.get(post.username).push(post);}
            for(const [username,posts] of grouped)await archive(username,posts);
            // A full result cap is not proof of complete coverage. Preserve returned media and mark the batch partial.
            const capped=result.posts.length>=MAX_ITEMS||items.length>=100;
            const updates=result.accounts.map(a=>({...a,checkedAt:now,status:(capped||run.status!=='SUCCEEDED')&&a.status==='received'?'partial':a.status}));
            const accounts=mergeAccounts(job.accounts||[],updates);
            const partial=Boolean(job.cyclePartial||run.status!=='SUCCEEDED'||result.rejected||capped||updates.some(a=>!successful.has(a.status)));
            const remaining=job.remaining||[],more=remaining.length>0;
            const cost=Number.isFinite(run.usageTotalUsd)&&run.usageTotalUsd>=0?run.usageTotalUsd:null;
            const endState=more?'waiting':partial?'partial':'completed';
            const nextRunAt=more?null:new Date(Math.max(+new Date(job.startedAt)+INTERVAL,+now+60000));
            await save({$set:{state:endState,accounts,cyclePartial:partial,received:(job.received||0)+result.posts.length,
                rejected:(job.rejected||0)+result.rejected,costUsd:(job.costUsd||0)+(cost||0),
                costUnknown:Boolean(job.costUnknown||cost===null),finishedAt:more?null:now,nextRunAt,retries:0,datasetId:run.defaultDatasetId},...release});
            console.info('Instagram stories monitor '+endState+' batchReceived='+result.posts.length+' remaining='+remaining.length+
                ' progress='+JSON.stringify(cycleProgress(accounts,job.cycleTargets||[],job.startedAt)));
        }catch(error){
            // No tokens, external response bodies, URLs or dealer names in logs.
            const safe=quotaErrors.has(error.message)||authErrors.has(error.message)||
                /^(?:apify_http_\d{3}|max-total-charge-usd-below-minimum|actor-not-found|actor_unavailable|invalid-input|rate-limit-exceeded|too-many-requests|invalid_dataset|invalid_run_response|missing_dataset)$/.test(error.message)
                ?error.message:'request_failed';
            try{
                if(job){
                    if(activeRun&&!quotaErrors.has(safe)&&!authErrors.has(safe)&&(job.retries||0)<5){
                        await save({$set:{leaseUntil:new Date(Date.now()+(retryPause(safe)===3600000?3600000:60000)),error:safe},$inc:{retries:1}});
                    }else{
                        await save({$set:{state:quotaErrors.has(safe)?'quota_paused':authErrors.has(safe)?'auth_paused':['actor_unavailable','actor-not-found'].includes(safe)?'provider_unavailable':'failed',
                            error:safe,finishedAt:new Date(),nextRunAt:new Date(Date.now()+retryPause(safe))},...release});
                    }
                }
            }catch(_){}
            console.warn('Instagram stories monitor interrupted '+safe);
        }finally{busy=false;}
    }
    app.get('/api/admin/integrations/instagram/stories',requireAdmin,async(req,res)=>{
        try{res.json(await status());}catch(_){res.status(503).json({error:'Не удалось проверить сбор сторис'});}
    });
    let recovering=false;
    async function recoverMediaTick(){
        if(!mediaStore||recovering||!configured()||mongoose.connection.readyState!==1)return;
        recovering=true;const lease=randomUUID();let acquired=false;
        try{
            const now=new Date();
            const job=await Job.findOneAndUpdate({_id:MONITOR,mediaRecoveryAt:{$exists:false},
                $or:[{mediaRecoveryDue:{$exists:false}},{mediaRecoveryDue:{$lte:now}}]},
                {$set:{mediaRecoveryLease:lease,mediaRecoveryDue:new Date(+now+15*60000)}},{new:true}).lean();
            if(!job)return;acquired=true;
            const dealers=await Dealer.find(getWorkingDealerFilter({})).select('instagram instagram_extra').lean();
            const result=await recoverRecentMedia({request,archive,usernames:cycleHandles(dealers),now});
            await Job.updateOne({_id:MONITOR,mediaRecoveryLease:lease},{$set:{mediaRecoveryAt:new Date()},$unset:{mediaRecoveryDue:1,mediaRecoveryLease:1}});
            console.info('Instagram story media references recovered datasets='+result.datasets+' posts='+result.posts);
        }catch(_){
            if(acquired)await Job.updateOne({_id:MONITOR,mediaRecoveryLease:lease},{$set:{mediaRecoveryDue:new Date(Date.now()+3600000)},$unset:{mediaRecoveryLease:1}}).catch(()=>{});
            console.warn('Instagram story media reference recovery delayed');
        }finally{recovering=false;}
    }
    console.info('Instagram stories integration configured='+configured()+' mode=automatic');
    setTimeout(tick,12000).unref();
    setInterval(tick,20000).unref();
    if(mediaStore){setTimeout(recoverMediaTick,35000).unref();setInterval(recoverMediaTick,60000).unref();}
    return {status,tick,recoverMediaTick};
}
module.exports={normalizeItems,install,cycleHandles,mergeAccounts,cycleProgress,batchInput,retryPause,recoverRecentMedia};
