'use strict';
const {handle,handles}=require('../public/instagram-accounts');
function parseReview(body){
    const {username,id,confirmed,reason}=body||{};
    if(typeof username!=='string'||!handle(username)||handle(username)!==username||
        typeof id!=='string'||!/^\d{5,40}$/.test(id)||typeof confirmed!=='boolean'||
        typeof reason!=='string'||reason.trim().length<3||reason.trim().length>300||
        body.decision!==undefined&&(!['rejected','reset'].includes(body.decision)||confirmed))return null;
    return {username,id,confirmed,reason:reason.trim(),...(body.decision?{decision:body.decision}:{})};
}
function installReview({app,History,Dealer,getWorkingDealerFilter,getDealerFilter,requireAdmin}){
    app.put('/api/instagram/report/review',requireAdmin,async(req,res)=>{
        const review=parseReview(req.body);
        if(!review)return res.status(400).json({error:'Укажите публикацию, решение и причину (3–300 символов).'});
        try{
            const dealers=await Dealer.find(getWorkingDealerFilter(getDealerFilter(req))).select('instagram instagram_extra').lean();
            if(!dealers.some(d=>handles(d).includes(review.username)))return res.status(404).json({error:'Аккаунт не относится к доступным дилерам.'});
            const post=await History.findOne({username:review.username,id:review.id}).select('_id manualReview').lean();
            if(!post)return res.status(404).json({error:'Публикация не найдена в архиве CRM.'});
            const previous=post.manualReview?.confirmed===true;
            const verdict=review.confirmed?'confirmed':review.decision||'reset';
            if(previous===review.confirmed&&(post.manualReview?.decision||(previous?'confirmed':'reset'))===verdict)return res.json({ok:true,id:review.id,confirmed:previous,unchanged:true});
            const decision={confirmed:review.confirmed,decision:verdict,reason:review.reason,reviewedAt:new Date(),reviewedBy:String(req.user.id)};
            const saved=await History.updateOne({_id:post._id,'manualReview.confirmed':previous?true:{$ne:true},'manualReview.decision':post.manualReview?.decision??{$exists:false}},
                {$set:{manualReview:decision},$push:{manualReviewHistory:decision}});
            if(!saved.matchedCount)return res.status(409).json({error:'Решение уже изменилось. Обновите отчёт.'});
            return res.json({ok:true,id:review.id,confirmed:review.confirmed});
        }catch(error){
            console.warn('Instagram manual review failed',error.name);
            return res.status(503).json({error:'Не удалось сохранить решение.'});
        }
    });
}
module.exports={installReview,parseReview};
