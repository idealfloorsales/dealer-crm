'use strict';
const crypto=require('node:crypto');
class RejectedOperation extends Error {constructor(response){super('Operation rejected');this.response=response;}}
function createWorkshopAtomic({connection,Receipt,logger=console}){
 return handler=>async(req,res)=>{
  const key=String(req.get?.('Idempotency-Key')||req.headers?.['idempotency-key']||'');
  if(!/^[a-zA-Z0-9_-]{16,100}$/.test(key))return res.status(428).json({error:'Обновите страницу цеха и повторите операцию. Остатки не изменены.'});
  const identity=[String(req.user?.id||''),req.method,req.path,key].join('|');
  const id=crypto.createHash('sha256').update(identity).digest('hex');
  const fingerprint=crypto.createHash('sha256').update(JSON.stringify(req.body||{})).digest('hex');
  let response;
  try{
   await connection.transaction(async()=>{
    const previous=await Receipt.findById(id).lean();
    if(previous){
     if(previous.fingerprint!==fingerprint)throw new RejectedOperation({status:409,body:{error:'Ранее отправленная операция уже выполнена. Новые данные не применены. Проверьте журнал перед новой операцией.'}});
     response={status:previous.status,body:previous.response};return;
    }
    const output={status:200,body:null};
    const staged={status(code){output.status=code;return this;},json(body){output.body=body;return this;}};
    await handler(req,staged);
    if(output.body===null)throw Error('Missing operation response');
    if(output.status>=400)throw new RejectedOperation(output);
    await Receipt.create({_id:id,fingerprint,status:output.status,response:output.body});
    response=output;
   },{readPreference:'primary',readConcern:{level:'snapshot'},writeConcern:{w:'majority'},maxCommitTimeMS:20000});
   return res.status(response.status).json(response.body);
  }catch(error){
   if(error instanceof RejectedOperation)return res.status(error.response.status).json(error.response.body);
   // Concurrent identical requests can meet at the unique receipt key. Only a
   // committed receipt is replayed; no successful response is sent before commit.
   if(error?.code===11000){
    const previous=await Receipt.findById(id).lean().catch(()=>null);
    if(previous?.fingerprint===fingerprint)return res.status(previous.status).json(previous.response);
   }
   logger.warn?.('Workshop transaction not completed', {code:error?.code||'operation_failed'});
   return res.status(503).json({error:'Не удалось подтвердить операцию цеха. Повторите отправку: повторное списание исключено для этого запроса.'});
  }
 };
}
module.exports={createWorkshopAtomic};
