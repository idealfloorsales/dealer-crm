'use strict';
const {handles,handle}=require('../public/instagram-accounts');
const {cdnUrl,brandInCaption}=require('./instagram-feed');
const ACTOR='first-penguin~instagram-stories-scraper';
const PILOT='apify-stories-pilot-v1';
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
function install({mongoose,Dealer,getWorkingDealerFilter,archive,app,requireAdmin,summarize}) {
    const schema=new mongoose.Schema({_id:String,state:String,runId:String,datasetId:String,usernames:[String],
        leaseUntil:Date,startedAt:Date,finishedAt:Date,error:String,received:Number,rejected:Number,costUsd:Number,retries:{type:Number,default:0},
        recognitionReported:Boolean,recognition:{total:Number,matched:Number,pending:Number,unavailable:Number},accounts:[{_id:false,username:String,status:String,checkedAt:Date}]});
    const Job=mongoose.model('InstagramStoriesJob',schema);
    let busy=false;
    const configured=()=>Boolean(process.env.APIFY_TOKEN?.trim());
    async function request(path,options={}) {
        const response=await fetch('https://api.apify.com/v2/'+path,{...options,redirect:'error',signal:AbortSignal.timeout(25000),
            headers:{Authorization:'Bearer '+process.env.APIFY_TOKEN.trim(),'Content-Type':'application/json'}});
        if(!response.ok) {
            const body=await response.json().catch(()=>({}));
            const known=new Set(['invalid-token','token-not-provided','insufficient-permissions','not-enough-usage-to-run-paid-actor',
                'apify-plan-required-to-use-paid-actor','store-terms-not-accepted','max-total-charge-usd-below-minimum','actor-not-found']);
            const code=known.has(body.error?.type)?body.error.type:'apify_http_'+response.status;
            throw Error(code);
        }
        return response.json();
    }
    async function status(usernames) {
        const job=await Job.findById(PILOT).lean();
        return {configured:configured(),mode:'pilot',state:job?.state || 'waiting',startedAt:job?.startedAt || null,
            finishedAt:job?.finishedAt || null,received:job?.received || 0,rejected:job?.rejected || 0,
            error:job?.error || '',costUsd:job?.costUsd ?? null,recognition:job?.recognition || null,
            accounts:(job?.accounts || []).filter(a=>!usernames || usernames.includes(a.username)).map(a=>({username:a.username,status:a.status,checkedAt:a.checkedAt}))};
    }
    async function tick() {
        if(busy || !configured() || mongoose.connection.readyState!==1) return;
        busy=true;
        let claimed=false,activeRun=false,retries=0;
        try {
            await Job.updateOne({_id:PILOT,state:'starting',leaseUntil:{$lt:new Date(Date.now()-300000)}},{$set:{state:'failed',error:'request_failed',finishedAt:new Date()}});
            await Job.updateOne({_id:PILOT},{$setOnInsert:{state:'waiting'}},{upsert:true});
            const now=new Date();
            const job=await Job.findOneAndUpdate({_id:PILOT,state:{$in:['waiting','running']},$or:[{leaseUntil:{$exists:false}},{leaseUntil:{$lt:now}}]},
                {$set:{leaseUntil:new Date(+now+60000)}},{new:true}).lean();
            if(!job) {
                const finished=await Job.findOne({_id:PILOT,state:{$in:['completed','partial']},recognitionReported:{$ne:true}}).lean();
                if(finished && summarize) {
                    const result=await summarize(finished.usernames);
                    const changed=['total','matched','pending','unavailable'].some(key=>finished.recognition?.[key]!==result[key]);
                    await Job.updateOne({_id:PILOT},{$set:{recognition:result,recognitionReported:!result.pending}});
                    if(changed) console.info('Instagram stories recognition total='+result.total+' matched='+result.matched+' pending='+result.pending+' unavailable='+result.unavailable);
                }
                return;
            }
            claimed=true;
            activeRun=job.state==='running';retries=job.retries || 0;
            if(job.state==='waiting') {
                // Saving the token authorizes this one bounded pilot. Persist before starting it so a lost response cannot launch twice.
                await request('users/me');
                let dealers=await Dealer.find(getWorkingDealerFilter({city:/астана/i})).select('instagram instagram_extra').sort({_id:1}).limit(50).lean();
                let usernames=[...new Set(dealers.flatMap(handles))].slice(0,3);
                if(!usernames.length) {
                    dealers=await Dealer.find(getWorkingDealerFilter({instagram:{$type:'string',$ne:''}})).select('instagram instagram_extra').sort({_id:1}).limit(50).lean();
                    usernames=[...new Set(dealers.flatMap(handles))].slice(0,3);
                }
                if(!usernames.length) throw Error('no_dealer_accounts');
                await Job.updateOne({_id:PILOT},{$set:{state:'starting',startedAt:now,usernames}});
                console.info('Instagram stories pilot starting accounts='+usernames.length+' maxItems=10 maxUsd=0.05');
                const result=await request('acts/'+ACTOR+'/runs?build=0.1.13&timeout=180&memory=256&maxTotalChargeUsd=0.05',{method:'POST',body:JSON.stringify({
                    usernames,includeStories:true,includeHighlights:false,saveMedia:false,maxItems:10,statusRows:true,monitor:false})});
                if(!result.data?.id) throw Error('invalid_run_response');
                await Job.updateOne({_id:PILOT},{$set:{state:'running',runId:result.data.id,usernames},$unset:{leaseUntil:1}});
                return;
            }
            const {data:run}=await request('actor-runs/'+encodeURIComponent(job.runId));
            if(!run || !terminal.has(run.status)) {
                await Job.updateOne({_id:PILOT},{$unset:{leaseUntil:1}});return;
            }
            if(!run.defaultDatasetId) throw Error('missing_dataset');
            const items=await request('datasets/'+encodeURIComponent(run.defaultDatasetId)+'/items?format=json&clean=true&limit=100');
            const result=normalizeItems(items,job.usernames,now);
            const grouped=new Map();
            for(const post of result.posts) {if(!grouped.has(post.username)) grouped.set(post.username,[]);grouped.get(post.username).push(post);}
            for(const [username,posts] of grouped) await archive(username,posts);
            const state=run.status==='SUCCEEDED' && !result.rejected && result.accounts.every(a=>['received','no_active_stories','private','not_found'].includes(a.status)) && result.posts.length<10 ? 'completed':'partial';
            await Job.updateOne({_id:PILOT},{$set:{state,received:result.posts.length,rejected:result.rejected,accounts:result.accounts,
                costUsd:Number.isFinite(run.usageTotalUsd)?run.usageTotalUsd:null,finishedAt:now,datasetId:run.defaultDatasetId},$unset:{leaseUntil:1}});
            console.info('Instagram stories pilot '+state+' received='+result.posts.length+' rejected='+result.rejected+' costUsd='+(Number.isFinite(run.usageTotalUsd)?run.usageTotalUsd:'unknown')+' accountStates='+result.accounts.map(a=>a.status).join(','));
        } catch(error) {
            // Never include a request URL, authorization header or provider response in logs.
            const safe=/^(?:invalid-token|token-not-provided|insufficient-permissions|not-enough-usage-to-run-paid-actor|apify-plan-required-to-use-paid-actor|store-terms-not-accepted|max-total-charge-usd-below-minimum|actor-not-found|apify_http_\d{3}|invalid_dataset|invalid_run_response|missing_dataset|no_dealer_accounts)$/.test(error.message) ? error.message : 'request_failed';
            if(activeRun && retries<5 && !['invalid-token','token-not-provided','insufficient-permissions'].includes(safe)) {
                await Job.updateOne({_id:PILOT},{$set:{leaseUntil:new Date(Date.now()+60000)},$inc:{retries:1}});
                return;
            }
            if(claimed) await Job.updateOne({_id:PILOT},{$set:{state:'failed',error:safe,finishedAt:new Date()},$unset:{leaseUntil:1}});
            console.warn('Instagram stories pilot failed '+safe);
        } finally {busy=false;}
    }
    app.get('/api/admin/integrations/instagram/stories',requireAdmin,async(req,res)=>{
        try {res.json(await status());}catch(_) {res.status(503).json({error:'Не удалось проверить сбор сторис'});}
    });
    console.info('Instagram stories integration configured='+configured()+' mode=pilot');
    setTimeout(tick,12000).unref();
    setInterval(tick,20000).unref();
    return {status,tick};
}
module.exports={normalizeItems,install};
