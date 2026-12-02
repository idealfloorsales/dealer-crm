(function(root,factory){
    const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.CRMSalesChanges=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(){
    'use strict';
    const amount=value=>Number.isFinite(value)?value:0;
    const identity=row=>row.isCustom===true?{isCustom:true,group:String(row.group??''),dealerName:String(row.dealerName??'')}:
        {isCustom:false,dealerId:String(row.dealerId??''),group:String(row.group??''),dealerName:String(row.dealerName??'')};
    const key=row=>row.isCustom===true?JSON.stringify(['custom',row.group,row.dealerName]):JSON.stringify(['dealer',String(row.dealerId??'')]);
    function snapshot(rows){
        const byKey=new Map();
        for(const row of rows||[]){
            if(!row||String(row.dealerId||'').startsWith('PLAN_manager_'))continue;
            const ident=identity(row),k=key(ident);
            if(byKey.has(k))throw Error('В этом месяце есть повторяющиеся строки продаж. Нужна сверка администратора.');
            byKey.set(k,{...ident,...(row._id?{_id:String(row._id)}:{}),fact:amount(row.fact),plan:amount(row.plan)});
        }
        return byKey;
    }
    function changes(before,after,{canFact,canPlan}){
        const old=snapshot(before),next=snapshot(after),result=[];
        for(const [k,row] of next){
            const prev=old.get(k),planRow=!row.isCustom&&row.dealerId.startsWith('PLAN_'),set={};
            if(canFact&&!planRow&&(!prev||prev.fact!==row.fact))set.fact=row.fact;
            if(canPlan&&planRow&&(!prev||prev.plan!==row.plan))set.plan=row.plan;
            if(!Object.keys(set).length)continue;
            result.push({identity:identity(row),before:prev?{fact:prev.fact,plan:prev.plan,...(prev._id?{id:prev._id}:{})}:null,set});
        }
        if(canFact)for(const [k,row] of old)if(row.isCustom&&!next.has(k)){
            result.push({identity:identity(row),before:{fact:row.fact,plan:row.plan,...(row._id?{id:row._id}:{})},remove:true});
        }
        return result;
    }
    return {changes,key,identity,snapshot};
});
