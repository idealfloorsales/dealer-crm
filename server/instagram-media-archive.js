'use strict';
const {randomUUID}=require('node:crypto');
const {keyOf,validKey,MAX_BYTES}=require('./instagram-media-store');
const {cdnUrl}=require('./instagram-feed');
const {handle,handles}=require('../public/instagram-accounts');
const reference=key=>'crm-archive:'+key;
function mediaType(buffer){
    if(buffer.length>=3&&buffer[0]===255&&buffer[1]===216&&buffer[2]===255)return 'image/jpeg';
    if(buffer.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))return 'image/png';
    if(buffer.toString('ascii',0,4)==='RIFF'&&buffer.toString('ascii',8,12)==='WEBP')return 'image/webp';
    if(buffer.toString('ascii',4,8)==='ftyp')return 'video/mp4';
    throw Error('invalid_media');
}
function storedInput(input,files=[]){
    const bySlot=new Map(files.map(f=>[f.slide+'/'+f.role,f]));
    return {...input,assets:(input?.assets||[]).map(asset=>{
        const result={...asset};
        for(const role of ['url','thumbnail']){const file=bySlot.get(asset.slide+'/'+role);if(validKey(file?.key))result[role]=reference(file.key);}
        return result;
    })};
}
function publicArchive(value,username,id){
    if(!value)return null;
    return {state:value.state,storedAt:value.storedAt||null,error:value.error||'',
        files:(value.files||[]).map((f,index)=>validKey(f.key)?{index,role:f.role,video:f.mime==='video/mp4',
            url:'/api/instagram/report/media/'+encodeURIComponent(username)+'/'+encodeURIComponent(id)+'/'+index}:null).filter(Boolean)};
}
function install({History,mediaStore,mongoose,app,Dealer,getDealerFilter,getWorkingDealerFilter,requirePermission,download,reviewer,sampleVideo=require('./instagram-ai-preparation').sampleVideo,gate=require('./heavy-work').heavyGate,canRun=require('./instagram-visual-queue').memoryAvailable}){
    if(!mediaStore)return {enqueue:async()=>{},tick:async()=>false};
    let busy=false;
    async function enqueue(username,posts){
        const candidates=posts.filter(p=>p.kind==='story'&&p.id&&p.visualInput?.assets?.length);
        if(!candidates.length)return;
        const rows=await History.find({username,id:{$in:candidates.map(p=>String(p.id))}}).select('id +mediaArchive +archiveLease +archiveDue').lean();
        const byId=new Map(rows.map(r=>[String(r.id),r])),writes=[],now=new Date();
        for(const p of candidates){
            const row=byId.get(String(p.id));
            if(!row||['stored','sampled'].includes(row.mediaArchive?.state)||row.archiveLease&&+new Date(row.archiveDue)>+now)continue;
            const assets=p.visualInput.assets.slice(0,50).map(a=>({slide:a.slide||0,video:Boolean(a.video),url:cdnUrl(a.url),thumbnail:cdnUrl(a.thumbnail)}));
            if(!assets.some(a=>a.url||a.thumbnail))continue;
            writes.push({updateOne:{filter:{_id:row._id,archiveLease:row.archiveLease??null,archiveDue:row.archiveDue??null},
                update:{$set:{archiveInput:{assets,incomplete:Boolean(p.visualInput.incomplete)},archiveDue:now,
                    mediaArchive:{...(row.mediaArchive||{}),state:'queued',error:''}},$unset:{archiveLease:1}}}});
        }
        if(writes.length)await History.bulkWrite(writes,{ordered:false});
    }
    async function bootstrap(){
        const rows=await History.find({kind:'story',mediaArchive:{$exists:false},'visualInput.assets.0':{$exists:true}})
            .sort({timestamp:-1}).limit(50).select('username id kind timestamp +visualInput').lean();
        const groups=new Map();for(const row of rows){if(!groups.has(row.username))groups.set(row.username,[]);groups.get(row.username).push(row);}
        for(const [username,posts] of groups)await enqueue(username,posts);
    }
    async function tick(){
        if(busy||mongoose.connection.readyState!==1)return false;
        busy=true;let job,lease;
        try{
            await bootstrap();
            const now=new Date();lease=randomUUID();
            job=await History.findOneAndUpdate({kind:'story','mediaArchive.state':{$in:['queued','retry']},archiveDue:{$lte:now}},
                {$set:{archiveLease:lease,archiveDue:new Date(+now+300000)}},{sort:{timestamp:-1},new:true})
                .select('username id kind permalink timestamp textMatch visual competitorVisual geminiReview +archiveInput +mediaArchive').lean();
            if(!job)return false;
            const files=[...(job.mediaArchive?.files||[])];let incomplete=Boolean(job.archiveInput?.incomplete);
            let sampled=Boolean(job.mediaArchive?.sampledVideo||job.geminiReview?.coverage==='representative'&&job.geminiReview.status==='checked');
            for(const asset of job.archiveInput?.assets||[]){
                if(asset.video&&reviewer&&!files.some(f=>f.slide===asset.slide&&f.role==='url')){
                    // Keep a bounded JPEG queue, never upload new full videos to Drive.
                    if(!sampled){
                        const release=canRun()&&gate.tryVisual();
                        if(!release){
                            await History.updateOne({_id:job._id,archiveLease:lease},{$set:{archiveDue:new Date(Date.now()+30000)},$unset:{archiveLease:1}});
                            return false;
                        }
                        try{
                            const buffer=await download(asset.url,MAX_BYTES);
                            if(mediaType(buffer)!=='video/mp4')throw Error('invalid_media');
                            const samples=await sampleVideo(buffer,asset);
                            if(!await reviewer.enqueue({...job,mediaArchive:{state:'sampled'}},samples,{prepared:true}))throw Error('frames_not_queued');
                        }finally{release();}
                        sampled=true;
                        await History.updateOne({_id:job._id,archiveLease:lease},{$set:{'mediaArchive.sampledVideo':true}});
                    }
                    continue;
                }
                for(const role of ['url','thumbnail']){
                    if(!asset[role]||files.some(f=>f.slide===asset.slide&&f.role===role))continue;
                    const key=keyOf(job.username,job.id,asset.slide,role);let stored;
                    try{
                        const buffer=await download(asset[role],MAX_BYTES),mime=mediaType(buffer);
                        if((role==='url'&&asset.video)!==(mime==='video/mp4'))throw Error('invalid_media');
                        stored=await mediaStore.put(key,buffer,mime);
                    }catch(error){
                        if(role==='thumbnail'&&files.some(f=>f.slide===asset.slide&&f.role==='url'))continue;
                        throw error;
                    }
                    files.push({...stored,slide:asset.slide,role});
                    // Checkpoint each complete file before attempting the next one.
                    const saved=await History.updateOne({_id:job._id,archiveLease:lease},{$set:{'mediaArchive.files':files}});
                    if(!saved.matchedCount)return false;
                }
            }
            if(!files.length&&!sampled)throw Error('media_unavailable');
            const archive={state:sampled?'sampled':incomplete?'partial':'stored',sampledVideo:sampled,files,storedAt:new Date(),error:incomplete?'incomplete_source':''};
            await History.updateOne({_id:job._id,archiveLease:lease},{$set:{mediaArchive:archive},$unset:{archiveInput:1,archiveDue:1,archiveLease:1}});
            // Renew failed/partial recognition from the saved copy, without
            // touching a leased worker or an already proven positive match.
            await History.updateOne({_id:job._id,'visual.status':{$in:['partial','unavailable']},
                $or:[{visualLease:{$exists:false}},{visualDue:{$lte:new Date()}}]},
                {$set:{visual:{status:'queued'},visualInput:storedInput(job.archiveInput,files),visualDue:new Date(),visualSourceAt:new Date(),
                    'competitorVisual.status':'queued'},$unset:{visualLease:1}});
            console.info('Instagram story media archived files='+files.length+' state='+archive.state);
            return true;
        }catch(error){
            if(job){
                const attempts=(job.mediaArchive?.attempts||0)+1;
                const code=/^GOOGLE_/.test(error.message)?'storage_unavailable':/large/.test(error.message)?'media_too_large':'media_unavailable';
                await History.updateOne({_id:job._id,archiveLease:lease},{$set:{'mediaArchive.state':'retry','mediaArchive.error':code,
                    'mediaArchive.attempts':attempts,archiveDue:new Date(Date.now()+Math.min(86400000,300000*2**Math.min(attempts-1,9)))},$unset:{archiveLease:1}}).catch(()=>{});
                console.warn('Instagram story media archive delayed '+code);
            }
            return false;
        }finally{busy=false;}
    }
    app.get('/api/instagram/report/media/:username/:id/:index',requirePermission('can_view_dealers'),async(req,res)=>{
        const {username,id,index}=req.params;
        if(handle(username)!==username||!/^\d{5,40}$/.test(id)||!/^\d{1,3}$/.test(index))return res.sendStatus(400);
        try{
            const dealers=await Dealer.find(getWorkingDealerFilter(getDealerFilter(req))).select('instagram instagram_extra').lean();
            if(!dealers.some(d=>handles(d).includes(username)))return res.sendStatus(404);
            const post=await History.findOne({username,id}).select('+mediaArchive').lean();
            const file=post?.mediaArchive?.files?.[Number(index)];
            if(!file||!validKey(file.key))return res.sendStatus(404);
            const saved=await mediaStore.get(file.key);
            res.set({'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Content-Disposition':'inline'}).type(saved.mime).send(saved.buffer);
        }catch(_){res.status(503).json({error:'Не удалось открыть сохранённое медиа. Повторите позже.'});}
    });
    async function poll(){const worked=await tick();setTimeout(poll,worked?1000:30000).unref();}
    setTimeout(poll,5000).unref();
    return {enqueue,tick};
}
module.exports={install,storedInput,publicArchive,mediaType,reference};
