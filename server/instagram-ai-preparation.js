'use strict';
const {randomUUID}=require('node:crypto');
const {heavyGate}=require('./heavy-work');
const {processMedia,memoryAvailable}=require('./instagram-visual-queue');
const {keyOf}=require('./instagram-media-store');
async function sampleVideo(buffer,asset={slide:0}){
    const key=keyOf('temporary','video',asset.slide,'frames'),url='crm-archive:'+key;
    const result=await processMedia({sampleOnly:true,assets:[{slide:asset.slide,video:true,url}]},[],[],{get:async()=>({buffer})});
    if(!result.geminiSamples?.length)throw Error('frames_unavailable');
    return result.geminiSamples;
}
function install({History,mongoose,reviewer,mediaStore,gate=heavyGate,schedule=true,recognize=processMedia,canRun=memoryAvailable}){
    let busy=false;
    async function tick(){
        if(busy||!mediaStore||mongoose.connection.readyState!==1||!canRun())return false;
        const release=gate.tryVisual();if(!release)return false;
        busy=true;let post,lease;
        try{
            const now=new Date();lease=randomUUID();
            post=await History.findOneAndUpdate({kind:'story','mediaArchive.state':'stored',
                'geminiReview.status':{$nin:['checked','unavailable']},'geminiReview.coverage':{$ne:'representative'},
                $or:[{aiPrepareDue:{$exists:false}},{aiPrepareDue:{$lte:now}}]},
                {$set:{aiPrepareLease:lease,aiPrepareDue:new Date(+now+180000)}},{sort:{timestamp:-1},new:true})
                .select('+mediaArchive +aiPrepareDue +aiPrepareLease').lean();
            if(!post)return false;
            if(!await reviewer.canPrepare(post))return false;
            const files=(post.mediaArchive.files||[]).filter(f=>f.role==='url').slice(0,6);
            if(!files.length)throw Error('frames_unavailable');
            const assets=files.map(f=>({slide:f.slide,video:f.mime==='video/mp4',url:'crm-archive:'+f.key}));
            const result=await recognize({sampleOnly:true,assets},[],[],mediaStore);
            if(!result.geminiSamples?.length||!await reviewer.enqueue(post,result.geminiSamples,{prepared:true}))throw Error('frames_not_queued');
            await History.updateOne({_id:post._id,aiPrepareLease:lease},{$unset:{aiPrepareDue:1,aiPrepareLease:1}});
            console.info('Instagram AI frames prepared samples='+result.geminiSamples.length);
            return true;
        }catch(error){
            if(post)await History.updateOne({_id:post._id,aiPrepareLease:lease},{$set:{aiPrepareDue:new Date(Date.now()+15*60000)},$unset:{aiPrepareLease:1}}).catch(()=>{});
            console.warn('Instagram AI frame preparation delayed '+error.name);return false;
        }finally{busy=false;release();}
    }
    async function poll(){const worked=await tick();setTimeout(poll,worked?1000:30000).unref();}
    if(schedule)setTimeout(poll,8000).unref();
    return {tick};
}
module.exports={install,sampleVideo};
