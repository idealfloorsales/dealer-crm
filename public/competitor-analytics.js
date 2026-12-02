'use strict';
(async()=>{
    if(window.CRMAuth?.ready)await CRMAuth.ready;
    if(!window.CRMAuth?.can('can_view_competitors')||!window.CRMAuth?.can('can_view_dealers'))return;
    const $=id=>document.getElementById(id),tabs=$('market-tabs'),panel=$('market-insights'),directory=$('market-directory');
    if(!tabs||!panel||!directory)return;
    const period=$('market-month'),city=$('market-city'),status=$('market-status'),body=$('market-body'),kpis=$('market-kpis'),refresh=$('market-refresh');
    const actions=document.querySelector('.competitors-hero .app-page-actions');
    const localDate=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Almaty',year:'numeric',month:'2-digit',day:'2-digit'});
    const today=localDate.format(new Date());
    const currentMonth=today.slice(0,7),earliest=new Date(currentMonth+'-01T00:00:00Z');earliest.setUTCMonth(earliest.getUTCMonth()-23);
    period.value=period.max=currentMonth;period.min=earliest.toISOString().slice(0,7);
    let active='directory',report=null,request=0,controller=null,brandSearch='',order='posts',mainOnly=false;
    function el(tag,text,cls){const n=document.createElement(tag);if(text!==undefined)n.textContent=String(text);if(cls)n.className=cls;return n;}
    function link(text,url){const a=el('a',text);a.href=url;a.target='_blank';a.rel='noopener noreferrer';return a;}
    const dealerLink=d=>link(d.name||'Дилер','/dealer.html?id='+encodeURIComponent(d.id));
    const igLink=brand=>link('Материалы Instagram','/instagram-report.html?competitor='+encodeURIComponent(brand)+'&month='+encodeURIComponent(report.month));
    const money=x=>String(x??'').trim()||'—';
    function card(title){const n=el('section',undefined,'market-card');n.appendChild(el('h3',title));body.appendChild(n);return n;}
    function metric(label,value,note){const n=el('div',undefined,'market-kpi');n.append(el('small',label),el('strong',value),el('span',note));kpis.appendChild(n);}
    function table(parent,headers,rows){const wrap=el('div',undefined,'market-table-wrap'),t=el('table',undefined,'market-table'),head=el('thead'),tr=el('tr');headers.forEach(h=>tr.appendChild(el('th',h)));head.appendChild(tr);t.appendChild(head);const tb=el('tbody');for(const row of rows){const r=el('tr');for(const v of row){const cell=el('td');if(v instanceof Node)cell.appendChild(v);else cell.textContent=String(v);r.appendChild(cell);}tb.appendChild(r);}t.appendChild(tb);wrap.appendChild(t);parent.appendChild(wrap);}
    function details(label){const d=el('details',undefined,'market-details'),content=el('div');d.append(el('summary',label),content);return {d,content};}
    function render(){
        if(!report||active==='directory')return;
        body.replaceChildren();kpis.replaceChildren();
        const rows=report.rows,cover=report.coverage,previous=report.previousCoverage;
        status.textContent='Лента '+cover.checked+'/'+cover.total+' аккаунтов проверено · получено '+cover.received+' материалов · '+cover.incomplete+' с незавершённой проверкой конкурентов. Предыдущий месяц: '+previous.checked+'/'+previous.total+' аккаунтов, '+previous.incomplete+' материалов с неполной проверкой. Сторис могут быть собраны не полностью. Числа публикаций — только найденные материалы, не доля рынка и не доказательство выкладки.';
        metric('Дилеры',report.dealers,'Сейчас в доступной зоне');
        metric('С Instagram',report.linkedDealers,'Уникальных аккаунтов: '+report.accounts);
        metric('Бренды у дилеров',rows.filter(r=>r.registered>0).length,'По заполненным карточкам');
        metric('Найдены в рекламе',rows.filter(r=>r.current>0).length,'Материалы '+report.month);
        metric('Сигналы для сверки',rows.reduce((n,r)=>n+r.unlisted.length,0),'Связки бренд / аккаунт');
        metric('Нет логотипа',rows.filter(r=>!r.hasLogo).length,'Справочник брендов');
        if(active==='monitor'){renderMonitor(rows);return;}
        const filters=el('section',undefined,'market-filterbar');
        const search=el('input');search.type='search';search.className='form-control';search.placeholder='Название бренда';search.value=brandSearch;const sl=el('label','Поиск');sl.appendChild(search);
        const sort=el('select');sort.className='form-select';[['posts','По публикациям'],['registered','По дилерам'],['unlisted','По сигналам'],['name','По названию']].forEach(([v,t])=>{const o=el('option',t);o.value=v;sort.appendChild(o);});sort.value=order;const ol=el('label','Сортировка');ol.appendChild(sort);
        const main=el('input');main.type='checkbox';main.checked=mainOnly;const ml=el('label','Только главные');ml.appendChild(main);filters.append(sl,ol,ml);body.appendChild(filters);
        const block=card('Бренды · сравнение');
        const note=el('p','Наличие и цены — текущие записи CRM. Публикации сравниваются по двум выбранным календарным месяцам без процента роста, пока история сбора неполная.');
        block.appendChild(note);const tableHost=el('div');block.appendChild(tableHost);
        function update(){
            tableHost.replaceChildren();
            const list=rows.filter(r=>(!mainOnly||r.main)&&r.name.toLowerCase().includes(brandSearch.toLowerCase())).sort((a,b)=>order==='name'?a.name.localeCompare(b.name,'ru'):order==='registered'?b.registered-a.registered:order==='unlisted'?b.unlisted.length-a.unlisted.length:b.current-a.current);
            if(!list.length){tableHost.appendChild(el('p','Нет брендов по выбранным фильтрам.','market-empty'));return;}
            const header=['Бренд','У дилеров','Публикации '+report.month,'Пред. '+report.before,'Сверить','Цены'];
            if(report.canSales)header.push('Снижение продаж');
            const result=list.map(r=>{
                const name=el('div',r.name+(r.main?' ★':''));
                const d=details('Подробнее');
                // Defer building dealer and price lists until the user expands.
                d.d.addEventListener('toggle',()=>{
                    if(!d.d.open||d.content.dataset.loaded)return;d.content.dataset.loaded='1';
                    if(r.cities.length){const cities=el('div',undefined,'market-city-list');r.cities.forEach(c=>cities.appendChild(el('span',c.city+' · '+c.count)));d.content.appendChild(cities);}
                    if(r.dealers.length){const group=el('div');group.appendChild(el('strong','В карточках дилеров'));r.dealers.forEach(dealer=>{const row=el('div');row.append(dealerLink(dealer),el('small',' · '+dealer.city));group.appendChild(row);});d.content.appendChild(group);}
                    d.content.appendChild(el('p','Подписи: '+r.methods.caption+' · логотипы: '+r.methods.logo+' · надписи: '+r.methods.lettering+' (один материал может иметь несколько доказательств).'));
                    if(r.current||r.previous||r.aiCandidates)d.content.appendChild(igLink(r.name));
                    if(r.priceRows.length){d.content.appendChild(el('strong','Цены из справочника коллекций'));table(d.content,['Коллекция','Валюта','Опт','Розница'],r.priceRows.map(p=>[p.name,p.currency,money(p.opt),money(p.retail)]));}
                    if(r.dealerPrices.length){d.content.appendChild(el('strong','Цены в карточках дилеров'));table(d.content,['Дилер','Коллекция','Опт','Розница'],r.dealerPrices.map(p=>[dealerLink({id:p.dealerId,name:p.dealer}),p.collection||'—',money(p.opt),money(p.retail)]));}
                    if(r.aiCandidates)d.content.appendChild(el('p','Gemini: '+r.aiCandidates+' возможных совпадений. Они не включены в найденные публикации.'));
                });
                name.appendChild(d.d);
                const values=[name,r.registered,r.current,r.previous,r.unlisted.length,r.priceRows.length+' колл. / '+r.dealerPrices.length+' записей'];
                if(report.canSales){const s=r.sales;values.push(s?s.decline+' из '+s.compared+' · предв. '+s.preliminary:'—');}
                return values;
            });
            table(tableHost,header,result);
        }
        search.addEventListener('input',()=>{brandSearch=search.value;update();});sort.addEventListener('change',()=>{order=sort.value;update();});main.addEventListener('change',()=>{mainOnly=main.checked;update();});update();
        if(report.canSales&&report.periods){const c=card('Связь с продажами');c.appendChild(el('p','Снижение на 20% и более: '+report.periods.recent.join(', ')+' против '+report.periods.prior.join(', ')+'. Только дилеры, у которых бренд сейчас отмечен. В показатель снижения входят полные сравнения 3/3 месяца. Предварительные сравнения показаны отдельно. Один дилер может быть связан с несколькими брендами; это не устанавливает причину снижения.'));}
    }
    function renderMonitor(rows){
        const signals=rows.flatMap(r=>r.unlisted.map(s=>({...s,brand:r.name}))).sort((a,b)=>b.day.localeCompare(a.day));
        const signalsBox=card('Найдено в рекламе, не внесено в карточку · '+signals.length);
        signalsBox.appendChild(el('p','Не изменяет выкладку автоматически. Если аккаунт общий для нескольких точек, уточните, к какой точке относится материал.'));
        if(!signals.length)signalsBox.appendChild(el('p','Пока нет таких находок среди полученных материалов.','market-empty'));
        for(const s of signals){
            const row=el('article',undefined,'market-signal is-review'),head=el('div',undefined,'market-signal-head');head.append(el('strong',s.brand+' · @'+s.username),el('small',s.day+' · '+s.count+' мат.'));row.appendChild(head);
            row.appendChild(el('small',s.shared?'Общий аккаунт: '+(s.recordedSome?'у части точек бренд уже внесён':'проверьте конкретную точку'):'Требуется сверить наличие у дилера'));
            for(const candidate of s.candidates){const d=el('div');d.append(dealerLink(candidate),el('small',' · '+candidate.city));row.appendChild(d);}
            if(s.url)row.appendChild(link('Открыть найденный материал',s.url));row.appendChild(igLink(s.brand));signalsBox.appendChild(row);
        }
        const ai=rows.filter(r=>r.aiCandidates>0);
        const aiBox=card('Gemini · возможные совпадения');aiBox.appendChild(el('p','Кандидаты требуют проверки человеком; не считаются подтверждённым присутствием.'));
        if(ai.length)table(aiBox,['Бренд','Материалы','Проверить'],ai.map(r=>[r.name,r.aiCandidates,igLink(r.name)]));else aiBox.appendChild(el('p','Пока новых кандидатов нет.','market-empty'));
        const problems=rows.filter(r=>!r.hasLogo||!r.next||r.next<today||!r.priceRows.length).sort((a,b)=>Number(b.main)-Number(a.main)||a.name.localeCompare(b.name,'ru'));
        const quality=card('Качество справочника · '+problems.length);
        quality.appendChild(el('p','Проверьте недостающие логотипы, даты мониторинга и цены. Отсутствие записи не означает, что бренд не продаётся.'));
        table(quality,['Бренд','Логотип','Следующая проверка','Последнее наблюдение','Цены коллекций'],problems.map(r=>[r.name,r.hasLogo?'Есть':'Нет',r.next?(r.next<today?'Просрочено · ':'')+r.next:'Не задана',r.lastObservation||'Нет записи',r.priceRows.length]));
    }
    async function load(){
        if(active==='directory')return;
        const seq=++request;controller?.abort();controller=new AbortController();
        status.textContent='Собираем аналитику из сохранённых данных CRM…';refresh.disabled=true;report=null;body.replaceChildren();kpis.replaceChildren();
        try{
            const params=new URLSearchParams({month:period.value});if(city.value)params.set('city',city.value);
            const response=await fetch('/api/competitors-ref/analytics?'+params,{signal:controller.signal,crmTrackLoading:false});
            const data=await response.json().catch(()=>null);
            if(seq!==request)return;
            if(!response.ok||!data||!Array.isArray(data.rows))throw Error(data?.error||'Не удалось получить аналитику.');
            report=data;const selected=city.value;city.replaceChildren();const all=el('option','Все доступные города');all.value='';city.appendChild(all);
            for(const value of data.availableCities||[]){const opt=el('option',value);opt.value=value;city.appendChild(opt);}
            city.value=selected;render();
        }catch(error){if(seq===request&&error.name!=='AbortError')status.textContent=error.message||'Не удалось получить аналитику.';}
        finally{if(seq===request)refresh.disabled=false;}
    }
    function switchTab(name){
        if(!['directory','analysis','monitor'].includes(name))return;
        active=name;
        tabs.querySelectorAll('[data-market-tab]').forEach(b=>{const selected=b.dataset.marketTab===name;b.setAttribute('aria-selected',String(selected));b.tabIndex=selected?0:-1;});
        directory.hidden=name!=='directory';panel.hidden=name==='directory';if(actions)actions.hidden=name!=='directory';
        if(name==='directory'){request++;controller?.abort();refresh.disabled=false;return;}
        panel.setAttribute('aria-labelledby','market-tab-'+name);
        $('market-title').textContent=name==='analysis'?'Аналитика конкурентов':'Мониторинг рынка';
        $('market-description').textContent=name==='analysis'?'Дилеры, публикации и цены':'Новые сигналы и пробелы в данных';
        report?render():load();
    }
    tabs.hidden=false;
    tabs.addEventListener('click',e=>{const button=e.target.closest('[data-market-tab]');if(button)switchTab(button.dataset.marketTab);});
    tabs.addEventListener('keydown',e=>{if(!['ArrowLeft','ArrowRight','Home','End'].includes(e.key))return;const buttons=[...tabs.querySelectorAll('[data-market-tab]')];let i=buttons.indexOf(document.activeElement);if(i<0)return;e.preventDefault();i=e.key==='Home'?0:e.key==='End'?buttons.length-1:(i+(e.key==='ArrowRight'?1:-1)+buttons.length)%buttons.length;buttons[i].focus();switchTab(buttons[i].dataset.marketTab);});
    period.addEventListener('change',load);city.addEventListener('change',load);refresh.addEventListener('click',load);
    switchTab(new URLSearchParams(location.search).get('tab')||'directory');
})();
