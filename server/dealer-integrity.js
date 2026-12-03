'use strict';
const crypto=require('node:crypto');
const conflict='Карточка изменена другим сотрудником или в другой вкладке. Ваш ввод сохранён в форме. Обновите данные перед повторным сохранением.';
function installRevision(schema){
 schema.add({editRevision:{type:String,default:()=>crypto.randomUUID()}});
 schema.pre('save',function(next){this.editRevision=crypto.randomUUID();next();});
 for(const method of ['findOneAndUpdate','updateOne','updateMany'])schema.pre(method,function(next){
  const update=this.getUpdate()||{};
  if(Array.isArray(update)){update.push({$set:{editRevision:crypto.randomUUID()}});}
  else{delete update.editRevision;if(update.$unset)delete update.$unset.editRevision;if(update.$inc)delete update.$inc.editRevision;update.$set={...update.$set,editRevision:crypto.randomUUID()};}
  this.setUpdate(update);next();
 });
}
function revisionFilter(value){
 if(value==='legacy')return {editRevision:{$exists:false}};
 if(typeof value!=='string'||!/^[a-f0-9-]{36}$/i.test(value))return null;
 return {editRevision:value};
}
function clientRevision(doc){return doc?.editRevision||'legacy';}
function createDealerUpdater({Dealer,Product,canonicalDealerPayload,getDealerFilter,isGlobalViewer,hasPermission,activeProductFilter}){
 return async(req,res)=>{
  const revision=revisionFilter(req.body?._editRevision);
  if(!revision)return res.status(428).json({error:'Обновите карточку перед сохранением. Введённые данные остаются в форме.'});
  try{
   const payload=canonicalDealerPayload(req.body);
   for(const name of Object.keys(payload))if(name.startsWith('$')||name.includes('.')||['_id','id','__v','createdAt','updatedAt','editRevision','_editRevision','_productIds'].includes(name))delete payload[name];
   if(Object.prototype.hasOwnProperty.call(payload,'dealer_id'))payload.dealer_id=String(payload.dealer_id||'').trim().toUpperCase();
   // The matrix has its own permission and is committed together with the form.
   delete payload.products;
   if(Array.isArray(req.body?._productIds)){
    if(!hasPermission(req,'can_edit_matrix'))return res.status(403).json({error:'Нет права редактировать матрицу'});
    const ids=[...new Set(req.body._productIds.map(String))];
    const allowed=await Product.find(activeProductFilter({_id:{$in:ids},product_type:{$ne:'equipment'}})).distinct('_id');
    const current=await Dealer.findOne({_id:req.params.id,...getDealerFilter(req)}).select('products').lean();
    if(!current)return res.status(404).json({error:'Дилер не найден'});
    const archived=await Product.find({is_archived:true,_id:{$in:current.products||[]}}).distinct('_id');
    payload.products=[...new Set([...allowed,...archived].map(String))];
   }
   if(req.user.role==='manager'&&!isGlobalViewer(req)){
    delete payload.responsibleUserId;delete payload.responsibleAssignmentSource;
    if(req.user.scope==='astana')payload.responsible='regional_astana';
    if(req.user.scope==='regions')payload.responsible='regional_regions';
   }
   const filter={_id:req.params.id,...getDealerFilter(req)};
   const updated=await Dealer.findOneAndUpdate({...filter,...revision},{$set:payload},{new:true,runValidators:true}).lean();
   if(!updated){
    if(!await Dealer.exists(filter))return res.status(404).json({error:'Дилер не найден'});
    return res.status(409).json({error:conflict,code:'DEALER_CONFLICT'});
   }
   return res.json({status:'ok',editRevision:clientRevision(updated)});
  }catch(error){return res.status(400).json({error:'Не удалось сохранить карточку. Проверьте заполненные поля.'});}
 };
}
function createCodeAllocator({Dealer,Counter,Claim}){
 async function next(){
  const rows=await Dealer.find({dealer_id:{$regex:/^IF\d+$/i}}).select('dealer_id').lean();
  const max=rows.reduce((n,d)=>Math.max(n,Number(String(d.dealer_id).match(/^IF(\d+)$/i)?.[1])||0),0);
  try{await Counter.updateOne({_id:'dealer-code'},{$max:{value:max}},{upsert:true});}catch(error){if(error.code!==11000)throw error;}
  for(let attempt=0;attempt<1000;attempt++){
   const row=await Counter.findOneAndUpdate({_id:'dealer-code'},{$inc:{value:1}},{new:true});
   const code='IF'+String(row.value).padStart(3,'0');
   const literal=new RegExp('^'+code+'$','i');
   if(!await Dealer.exists({dealer_id:literal})&&!await Claim.exists({_id:code}))return code;
  }
  throw Error('Не удалось зарезервировать код дилера. Повторите позже.');
 }
 async function claim(code,owner){
  try{await Claim.create({_id:code,owner});return true;}catch(error){if(error.code===11000)return false;throw error;}
 }
 async function release(code,owner){await Claim.deleteOne({_id:code,owner});}
 return{next,claim,release};
}
module.exports={installRevision,clientRevision,revisionFilter,createDealerUpdater,createCodeAllocator};
