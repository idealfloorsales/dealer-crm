(function(root){
 'use strict';
 const active=new Map(),uncertain=new Map();
 root.CRMWorkshopRequest=async function(url,options={}){
  const method=String(options.method||'GET').toUpperCase(),path=new URL(url,location.href).pathname;
  if(method==='GET'||!path.startsWith('/api/workshop/'))return fetch(url,options);
  const actor=String(root.CRMAuth?.user?.id||root.CRMAuth?.user?._id||'');
  const identity=actor+'|'+method+'|'+path,body=String(options.body||'');
  if(active.has(identity)){
   const pending=active.get(identity);
   if(pending.body!==body)throw new Error('Дождитесь результата предыдущей операции.');
   return (await pending.promise).clone();
  }
  const promise=(async()=>{
   const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(identity));
   const storageKey='crm:workshop-request:'+Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('');
   let id=uncertain.get(storageKey);try{id=id||sessionStorage.getItem(storageKey);}catch(_){}
   if(!id)id=crypto.randomUUID();uncertain.set(storageKey,id);try{sessionStorage.setItem(storageKey,id);}catch(_){}
   const headers=new Headers(options.headers||{});headers.set('Idempotency-Key',id);
   const response=await fetch(url,{...options,headers});
   if(response.ok){try{await response.clone().json();}catch(_){throw new Error('Не удалось подтвердить результат. Повторите отправку того же запроса.');}}
   if(response.ok||(response.status>=400&&response.status<500)){
    uncertain.delete(storageKey);try{sessionStorage.removeItem(storageKey);}catch(_){}
   }
   return response;
  })();
  active.set(identity,{body,promise});
  try{return (await promise).clone();}finally{active.delete(identity);}
 };
})(window);
