'use strict';
(async()=>{
 if(window.CRMAuth?.ready)await CRMAuth.ready;
 if(!window.CRMAuth?.can('can_manage_users'))return;
 const shell=document.getElementById('crm-data-quality'),launch=document.getElementById('quality-launch');
 if(!shell&&!launch)return;
 const $=(tag,text,cls)=>{const n=document.createElement(tag);if(text!==undefined)n.textContent=String(text);if(cls)n.className=cls;return n;};
 const time=new Intl.DateTimeFormat('ru-RU',{timeZone:'Asia/Almaty',day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'});
 const levels={critical:'Системные риски',warning:'Требуют проверки',notice:'Дополнить'};
 const link=(text,url)=>{const a=$('a',text,'quality-link');if(/^\/(?:dealer\.html\?id=[a-f0-9]{24}|users\.html\?backup=1|products\.html|instagram-report\.html\?month=20\d{2}-\d{2})$/i.test(url||'')){a.href=url;a.target='_blank';a.rel='noopener noreferrer';}return a;};
 async function request(summary=false){
  const r=await fetch('/api/admin/data-quality'+(summary?'?summary=1':''),{crmTrackLoading:false,cache:'no-store'});
  const data=await r.json().catch(()=>null);
  if(!r.ok||!data||!Array.isArray(data.groups)||!data.totals)throw Error(data?.error||'Не удалось проверить данные.');
  return data;
 }
 if(launch){
  launch.hidden=false;
  try{
   const d=await request(true),n=d.totals;
   document.getElementById('quality-launch-summary').textContent=(d.unknown?.length?'Проверка неполная · ':'')+n.critical+' системных · '+n.warning+' на сверку · '+n.notice+' дополнить';
  }catch(_){document.getElementById('quality-launch-summary').textContent='Проверка пока недоступна';}
  return;
 }
 shell.hidden=false;
 const header=$('div',undefined,'quality-head'),copy=$('div'),title=$('h2','Контроль качества данных');title.id='quality-title';
 copy.append(title,$('p','Проверка рабочих карточек и интеграций. Данные не изменяются автоматически.'));
 const refresh=$('button','Обновить','team-secondary');refresh.type='button';header.append(copy,refresh);
 const status=$('p','Откройте вкладку «Управление», чтобы загрузить проверку.','quality-status');status.setAttribute('role','status');
 const metrics=$('div',undefined,'quality-metrics'),body=$('div',undefined,'quality-groups');shell.append(header,status,metrics,body);
 let busy=false,loaded=false;
 function render(d){
  metrics.replaceChildren();body.replaceChildren();
  for(const [key,title] of Object.entries(levels)){const m=$('div',undefined,'quality-metric');m.append($('small',title),$('strong',d.totals[key]||0),$('span','Сигналы, не число уникальных дилеров'));metrics.append(m);}
  status.textContent='Проверка: '+time.format(new Date(d.generatedAt))+' · рабочих дилеров: '+(d.dealers??'не проверено')+(d.unknown?.length?' · Недоступно: '+d.unknown.join(', '):'')+'. Пороги актуальности — ориентиры для проверки.';
  for(const g of d.groups){
   const detail=$('details',undefined,'quality-group'),summary=$('summary'),left=$('div'),number=$('strong',g.count,'quality-count');
   left.append($('strong',g.title),$('small',g.description));summary.append(left,number);detail.append(summary);
   if(g.count>0)detail.dataset.level=g.level;
   detail.addEventListener('toggle',()=>{
    if(!detail.open||detail.dataset.loaded)return;detail.dataset.loaded='1';
    const list=$('div',undefined,'quality-items');
    if(!g.items.length)list.append($('p','По этому правилу замечаний нет.','quality-empty'));
    for(const row of g.items){
     const card=$('article',undefined,'quality-item'),copy=$('div');
     copy.append($('strong',row.title),$('small',row.detail));
     if(row.dealers?.length){const links=$('div',undefined,'quality-dealer-links');for(const d of row.dealers)links.append(link(d.title,d.href));copy.append(links);}
     card.append(copy);if(row.href)card.append(link('Открыть',row.href));list.append(card);
    }
    detail.append(list);
   });
   body.append(detail);
  }
 }
 async function load(){
  if(busy)return;busy=true;refresh.disabled=true;status.textContent='Проверяем сохранённые данные…';
  try{render(await request());loaded=true;}
  catch(error){status.textContent=error.message+' Ранее показанные результаты могут устареть.';}
  finally{busy=false;refresh.disabled=false;}
 }
 refresh.addEventListener('click',load);
 const panel=document.getElementById('employee-management-section');
 function openWhenVisible(){if(panel&&!panel.hidden&&!loaded)void load();}
 if(panel)new MutationObserver(openWhenVisible).observe(panel,{attributes:true,attributeFilter:['hidden']});
 const params=new URLSearchParams(location.search);
 if(params.has('quality')){
  let scrolled=false;
  const reveal=()=>{if(panel&&!panel.hidden&&!scrolled){scrolled=true;shell.scrollIntoView({block:'start'});}};
  window.addEventListener('crm:employee-section-change',()=>{openWhenVisible();reveal();});
  const tab=document.querySelector('[data-section="management"]');if(tab&&panel?.hidden)tab.click();
  reveal();
 }
 openWhenVisible();
})();
