'use strict';
const {key}=require('../public/sales-changes');
const {createHash}=require('node:crypto');
const validMonth=value=>typeof value==='string'&&/^20\d{2}-(0[1-9]|1[0-2])$/.test(value);
const idPattern=/^[a-f0-9]{24}$/i;
const text=(value,max,empty=false)=>typeof value==='string'&&value.length<=max&&(empty||Boolean(value.trim()))&&!/[\u0000-\u001f]/.test(value);
const number=value=>typeof value==='number'&&Number.isFinite(value)&&Math.abs(value)<=1e9;
const amount=value=>Number.isFinite(value)?value:0;
function invalid(message,status=400){return Object.assign(Error(message),{status});}
const conflict=()=>invalid('Продажи изменились в другом окне или у другого сотрудника. Скопируйте свои несохранённые значения и обновите месяц перед повторным сохранением.',409);
function parse(body,{canFact,canPlan}){
    if(body?.mode!=='changes-v1')throw invalid('Обновите страницу продаж: изменился способ безопасного сохранения.',409);
    if(!validMonth(body.month)||!Array.isArray(body.changes)||body.changes.length>500)throw invalid('Некорректный месяц или список изменений.');
    const keys=new Set();
    const changes=body.changes.map(raw=>{
        const r=raw?.identity;
        if(!r||typeof r.isCustom!=='boolean')throw invalid('Некорректная строка продаж.');
        let ident;
        if(r.isCustom){
            if(!text(r.group,250)||!text(r.dealerName,500))throw invalid('Укажите название и группу разовой продажи.');
            ident={isCustom:true,group:r.group,dealerName:r.dealerName};
        }else{
            if(!text(r.dealerId,300)||(!idPattern.test(r.dealerId)&&!/^PLAN_[\p{L}\p{N}_-]+$/u.test(r.dealerId))||r.dealerId.startsWith('PLAN_manager_'))throw invalid('Некорректный дилер или план.');
            if(!text(r.group,250,true)||!text(r.dealerName,500,true))throw invalid('Некорректные сведения о строке.');
            ident={isCustom:false,dealerId:r.dealerId,group:r.group,dealerName:r.dealerName};
        }
        const k=key(ident);if(keys.has(k))throw invalid('Повторяющаяся строка изменений.');keys.add(k);
        const before=raw.before;
        if(before!==null&&(!before||!number(before.fact)||!number(before.plan)||before.id!==undefined&&(typeof before.id!=='string'||!idPattern.test(before.id))))throw invalid('Некорректное исходное значение.');
        if(raw.remove===true){
            if(!canFact)throw invalid('Нет прав на удаление разовой продажи.',403);
            if(!ident.isCustom||!before||raw.set!==undefined)throw invalid('Удалять можно только явно выбранные разовые записи.');
            return {identity:ident,before,remove:true};
        }
        if(raw.remove!==undefined)throw invalid('Некорректное удаление.');
        const set=raw.set,planRow=!ident.isCustom&&ident.dealerId.startsWith('PLAN_');
        if(!set||typeof set!=='object'||Array.isArray(set)||!Object.keys(set).length||Object.keys(set).some(k=>!['fact','plan'].includes(k)))throw invalid('Нет допустимых изменений.');
        for(const [field,value] of Object.entries(set)){
            if(field==='fact'&&(!canFact||planRow)||field==='plan'&&(!canPlan||!planRow))throw invalid('Нет прав на изменение указанного показателя.',403);
            if(!number(value)||field==='plan'&&value<0)throw invalid('Проверьте числовое значение. План не может быть отрицательным.');
        }
        return {identity:ident,before,set:{...set}};
    });
    return {month:body.month,changes};
}
const rowFilter=(month,r)=>r.isCustom?{month,isCustom:true,group:r.group,dealerName:r.dealerName}:
    {month,isCustom:{$ne:true},dealerId:r.dealerId};
function prepare({month,changes,existing,working,groups}){
    const index=new Map();
    for(const row of existing){const k=key(row);if(!index.has(k))index.set(k,[]);index.get(k).push(row);}
    const writes=[];
    for(const change of changes){
        const r=change.identity,before=change.before,rows=index.get(key(r))||[];
        if(rows.length>1)throw invalid('Найдены дубликаты строк продаж. Требуется ручная сверка.',409);
        const current=rows[0];
        if(!r.isCustom){
            const id=r.dealerId;
            if(id.startsWith('PLAN_vip_')&&!working.has(id.slice(9))||!id.startsWith('PLAN_')&&!working.has(id))throw invalid('Дилер не входит в рабочую сеть. Обновите страницу.',409);
            if(!current&&id.startsWith('PLAN_')&&!id.startsWith('PLAN_vip_')&&!groups.has(id.slice(5)))throw invalid('Неизвестная группа плана.');
        }else if(!current&&!change.remove&&!groups.has(r.group))throw invalid('Неизвестная группа разовой продажи.');
        if(current&&before?.id&&String(current._id)!==before.id)throw conflict();
        if(change.remove){
            if(!current)continue; // Repeating a completed deletion is safe.
            if(amount(current.fact)!==before.fact||amount(current.plan)!==before.plan)throw conflict();
            writes.push({kind:'delete',filter:{_id:current._id,month,isCustom:true,fact:current.fact??null,plan:current.plan??null}});
            continue;
        }
        if(!current){
            if(before)throw conflict();
            // The built-in unique _id index also protects inserts when two
            // server processes have both read an absent row. No legacy rows
            // or indexes need to be rewritten to enable this protection.
            const _id=createHash('sha256').update(JSON.stringify(['sales-v1',month,key(r)])).digest('hex').slice(0,24);
            writes.push({kind:'insert',filter:{...rowFilter(month,r),_id},data:{...r,month,fact:0,plan:0,...change.set}});
            continue;
        }
        const set={},filter={_id:current._id,month};
        for(const [field,value] of Object.entries(change.set)){
            if(amount(current[field])===value)continue; // Idempotent retry after a lost response.
            if(!before||amount(current[field])!==before[field])throw conflict();
            set[field]=value;filter[field]=current[field]??null;
        }
        if(Object.keys(set).length)writes.push({kind:'update',filter,set});
    }
    return writes;
}
function install({app,Sales,Dealer,Sector,hasPermission,getWorkingDealerFilter,logger=console}){
    const saving=new Set();
    app.post('/api/sales',async(req,res)=>{
        const canFact=hasPermission(req,'can_edit_sales_fact'),canPlan=hasPermission(req,'can_edit_sales_plan');
        // Preserve the existing company-wide Sales screen policy; no other
        // read context gains a new ability to edit data.
        if(!hasPermission(req,'can_view_sales')||(!canFact&&!canPlan)||req.query.context!=='sales')
            return res.status(403).json({error:'Недостаточно прав для изменения продаж.'});
        let data;
        try{data=parse(req.body,{canFact,canPlan});}catch(error){return res.status(error.status||400).json({error:error.message});}
        if(!data.changes.length)return res.json({status:'ok',changed:0});
        if(saving.has(data.month))return res.status(503).json({error:'Месяц сейчас сохраняет другой сотрудник. Повторите сохранение.'});
        saving.add(data.month);
        try{
            const [existing,dealers,sectors]=await Promise.all([
                Sales.find({month:data.month}).select('_id dealerId group dealerName isCustom fact plan').maxTimeMS(8000).lean(),
                Dealer.find(getWorkingDealerFilter({})).select('_id').maxTimeMS(8000).lean(),
                Sector.find({}).select('name type').maxTimeMS(8000).lean()
            ]);
            const groups=new Set(['vip','other','regional_astana','regional_regions','total_all','astana_all','regions_all']);
            for(const s of sectors)if(s.name&&['astana','region'].includes(s.type))groups.add((s.type==='astana'?'astana_':'sector_')+String(s.name).replace(/\s+/g,'_').toLowerCase());
            const writes=prepare({...data,existing,groups,working:new Set(dealers.map(d=>String(d._id)))});
            // Validate every row before any write. CAS on changed fields
            // preserves unrelated updates; explicit deletion also checks both amounts.
            for(const w of writes){
                let result;
                if(w.kind==='delete'){result=await Sales.deleteOne(w.filter);if(result.deletedCount!==1)throw conflict();}
                else if(w.kind==='update'){result=await Sales.updateOne(w.filter,{$set:w.set});if(result.matchedCount!==1)throw conflict();}
                else{
                    const now=new Date();
                    result=await Sales.updateOne(w.filter,{$setOnInsert:{...w.data,createdAt:now,updatedAt:now}},{upsert:true,timestamps:false,setDefaultsOnInsert:false});
                    if(result.upsertedCount!==1)throw conflict();
                }
            }
            return res.json({status:'ok',changed:writes.length});
        }catch(error){
            if(error.code===11000)error=conflict();
            if(!error.status)logger.warn('Sales changes failed',error.name);
            return res.status(error.status||503).json({error:error.status?error.message:'Не все изменения удалось подтвердить. Повторите сохранение; уже сохранённые значения не будут продублированы.'});
        }finally{saving.delete(data.month);}
    });
}
module.exports={install,parse,prepare,validMonth};
