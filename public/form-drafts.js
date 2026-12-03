/* Per-user, per-tab text drafts. Attachments are never written to browser storage. */
(function(root){
 'use strict';
 const states=new Map(),adapters=new WeakMap(),prefix='crm:draft:v1:';
 const supported=form=>form?.id&&(form.id==='edit-dealer-form'||form.id==='dealer-profile-edit-form'||form.id.startsWith('ws-'));
 const actor=()=>String(root.CRMAuth?.user?.id||root.CRMAuth?.user?._id||'');
 function fieldKey(el,form){
  if(el.id)return 'id:'+el.id;
  if(['checkbox','radio'].includes(el.type)&&el.value&&el.value!=='on')return 'choice:'+el.name+':'+el.value;
  const row=el.closest('[data-product-id],[data-id],[data-route-id]');
  if(row&&form.contains(row))return 'row:'+String(row.dataset.type||'')+':'+String(row.dataset.id||row.dataset.productId||row.dataset.routeId)+':'+[...row.querySelectorAll('input,select,textarea')].indexOf(el);
  const path=[];for(let n=el;n&&n!==form;n=n.parentElement)path.unshift([...n.parentElement.children].filter(el=>!el.classList.contains('crm-draft-notice')&&!el.classList.contains('crm-draft-review')).indexOf(n));
  return 'path:'+path.join('.');
 }
 function fields(form){return [...form.querySelectorAll('input,select,textarea')].filter(el=>!['password','file','hidden','submit','button','search'].includes(el.type)&&!el.id?.endsWith('-search')&&!el.closest('.crm-draft-notice,.crm-draft-review')&&(!adapters.get(form)?.ignore||!el.closest(adapters.get(form).ignore)));}
 function snapshot(form){
  const values=fields(form).map(el=>({key:fieldKey(el,form),label:el.labels?.[0]?.textContent?.trim()||el.parentElement?.querySelector('label')?.textContent?.trim()||el.placeholder||el.getAttribute('aria-label')||'Поле формы',editable:!el.disabled&&!el.readOnly,value:el.multiple?[...el.selectedOptions].map(o=>o.value):el.value,checked:el.checked}));
  return {values,extra:adapters.get(form)?.capture?.()||null};
 }
 function storageKey(form){const adapter=adapters.get(form),entity=typeof adapter?.entity==='function'?adapter.entity():form.dataset.draftEntity||new URLSearchParams(location.search).get('id')||'new';return prefix+actor()+':'+location.pathname+':'+form.id+':'+entity;}
 function write(state){
  if(!actor())return;
  try{
   const current=snapshot(state.form),base=JSON.parse(state.baseline),prior=new Map(base.values.map(item=>[item.key,item]));
   const values=current.values.filter(item=>JSON.stringify(item)!==JSON.stringify(prior.get(item.key))).map(item=>({...item,base:prior.get(item.key)||null}));
   const extra={},extraBase={};for(const [key,value]of Object.entries(current.extra||{}))if(JSON.stringify(value)!==JSON.stringify(base.extra?.[key])){extra[key]=value;extraBase[key]=base.extra?.[key]??null;}
   sessionStorage.setItem(state.key,JSON.stringify({owner:actor(),at:Date.now(),data:{values,extra,extraBase},attachments:state.attachments}));state.stored=true;
  }
  catch(_){state.stored=false;}
 }
 function banner(state,message,actions=[]){
  let box=state.form.querySelector(':scope > .crm-draft-notice');
  if(!box){box=document.createElement('div');box.className='crm-draft-notice';box.setAttribute('role','status');box.style.cssText='padding:10px 14px;background:var(--crm-theme-surface-2,#f5f3ed);color:var(--crm-theme-text,#34302a);font-size:12px;border-bottom:1px solid var(--crm-theme-border,#ddd);display:flex;gap:10px;align-items:center;flex-wrap:wrap';state.form.prepend(box);}
  box.replaceChildren(document.createTextNode(message));
  for(const [label,action]of actions){const button=document.createElement('button');button.type='button';button.className='btn btn-link btn-sm p-0';button.textContent=label;button.addEventListener('click',action);box.append(button);}
 }
 function touch(form){
  const state=states.get(form);if(!state||state.restoring||!state.active)return;
  state.dirty=JSON.stringify(snapshot(form))!==state.baseline||state.attachments;
  if(state.dirty){write(state);banner(state,!state.stored?'Не удалось сохранить черновик на устройстве. Не закрывайте страницу до сохранения.':state.attachments?'Текст черновика сохранён в этой вкладке. После перезагрузки вложения нужно выбрать повторно.':'Черновик сохранён в этой вкладке.');}
 }
 function start(form){
  if(!supported(form))return;
  const state={form,key:storageKey(form),baseline:JSON.stringify(snapshot(form)),dirty:false,stored:false,attachments:false,active:true};states.set(form,state);
  form.querySelector(':scope > .crm-draft-notice')?.remove();form.querySelector(':scope > .crm-draft-review')?.remove();
  let saved;try{saved=JSON.parse(sessionStorage.getItem(state.key)||'null');}catch(_){}
  if(!saved)return;
  if(saved.owner!==actor()||Date.now()-saved.at>86400000||!Array.isArray(saved.data?.values)){try{sessionStorage.removeItem(state.key);}catch(_){}return;}
  banner(state,'Есть несохранённый черновик этой формы.',[
   ['Восстановить',()=>{
    const fresh=snapshot(form),current=new Map(fresh.values.map(item=>[item.key,item]));
    const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
    const conflict=saved.data.values.some(item=>{const now=current.get(item.key);return (item.base&&!now)||(now&&item.base&&(!now.editable||(!same(now,item.base)&&!same({...now,value:item.value,checked:item.checked},now))));})||Object.entries(saved.data.extra||{}).some(([key,value])=>!same(fresh.extra?.[key],saved.data.extraBase?.[key])&&!same(fresh.extra?.[key],value));
    if(conflict){
     banner(state,'Данные изменились после создания черновика. Сверьте свой ввод с текущей формой.',[['Показать черновик',()=>{
      let details=form.querySelector(':scope > .crm-draft-review');if(details){details.remove();return;}
      details=document.createElement('div');details.className='crm-draft-review';details.style.cssText='padding:12px;max-height:240px;overflow:auto';
      const area=document.createElement('textarea');area.className='form-control';area.readOnly=true;area.rows=7;
      const titles={contacts:'Контакты',addresses:'Адреса',pos:'Оборудование',visits:'Визиты',competitors:'Конкуренты',legal:'Реквизиты',memo:'Позиции служебной записки',opening:'Входящие остатки'};
      area.value=saved.data.values.map(item=>item.label+': '+(Array.isArray(item.value)?item.value.join(', '):item.checked===true?'Отмечено':item.value)).join('\n')+'\n'+Object.entries(saved.data.extra||{}).map(([key,value])=>(titles[key]||'Строки формы')+': '+JSON.stringify(value,null,2)).join('\n');
      details.append(area);form.prepend(details);
     }]]);return;
    }
    state.restoring=true;
    try{
     adapters.get(form)?.restore?.(saved.data.extra);
     const controls=new Map(fields(form).map(el=>[fieldKey(el,form),el]));
     for(const item of saved.data.values){const el=controls.get(item.key);if(!el||el.disabled||el.readOnly)continue;
      if(el.tagName==='SELECT'){const values=Array.isArray(item.value)?item.value:[item.value];for(const option of el.options)option.selected=values.includes(option.value);}
      else if(['checkbox','radio'].includes(el.type))el.checked=Boolean(item.checked);
      else if(typeof item.value==='string')el.value=item.value;
      el.dispatchEvent(new Event('input',{bubbles:true}));
      el.dispatchEvent(new Event('change',{bubbles:true}));
     }
     // Preserve the fresh server revision/record identity; only user input is restored.
     state.dirty=true;state.attachments=Boolean(saved.attachments);write(state);
     banner(state,saved.attachments?'Черновик восстановлен. Вложения выберите повторно. Проверьте данные перед сохранением.':'Черновик восстановлен. Проверьте данные перед сохранением.');
    }finally{state.restoring=false;}
   }],
   ['Удалить',()=>{try{sessionStorage.removeItem(state.key);}catch(_){}form.querySelector(':scope > .crm-draft-notice')?.remove();form.querySelector(':scope > .crm-draft-review')?.remove();}]
  ]);
 }
 function saved(form){const state=states.get(form);if(!state)return;try{sessionStorage.removeItem(state.key);}catch(_){}state.dirty=false;state.attachments=false;state.baseline=JSON.stringify(snapshot(form));form.querySelector(':scope > .crm-draft-notice')?.remove();form.querySelector(':scope > .crm-draft-review')?.remove();}
 document.addEventListener('shown.bs.modal',event=>event.target.querySelectorAll('form').forEach(start));
 document.addEventListener('hide.bs.modal',event=>{
  for(const form of event.target.querySelectorAll('form')){const state=states.get(form);if(!state?.active)continue;
   if(state.dirty&&!root.confirm(state.stored?'Есть несохранённые изменения. Черновик останется в этой вкладке. Закрыть форму?':'Есть несохранённые изменения, черновик сохранить не удалось. Закрыть без сохранения?')){event.preventDefault();return;}
  }
 });
 document.addEventListener('hidden.bs.modal',event=>event.target.querySelectorAll('form').forEach(form=>{const state=states.get(form);if(state)state.active=false;}));
 for(const type of ['input','change'])document.addEventListener(type,event=>{const form=event.target.closest('form');if(!supported(form)||event.target.closest('.crm-draft-notice'))return;const state=states.get(form);if(state&&event.target.type==='file'&&event.target.files?.length)state.attachments=true;touch(form);});
 document.addEventListener('click',event=>{const form=event.target.closest('form');if(!supported(form)||event.target.closest('.crm-draft-notice,[data-bs-dismiss]'))return;queueMicrotask(()=>touch(form));},true);
 root.addEventListener('beforeunload',event=>{if([...states.values()].some(s=>s.dirty)){event.preventDefault();event.returnValue='';}});
 root.CRMFormDrafts={configure(form,adapter){if(form)adapters.set(form,adapter);},start,saved,touch,clearUser(){for(const state of states.values()){state.dirty=false;state.attachments=false;state.active=false;}try{for(let i=sessionStorage.length-1;i>=0;i--){const key=sessionStorage.key(i);if(key?.startsWith(prefix)||key?.startsWith('crm:workshop-request:'))sessionStorage.removeItem(key);}}catch(_){}}};
})(window);
