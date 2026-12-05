'use strict';

// Report reads are safe to retry; never retry forbidden requests or CRM mutations.
async function fetchInstagramReport(url, {request=fetch, delay=ms=>new Promise(resolve=>setTimeout(resolve,ms)), isCurrent=()=>true}={}) {
    const retryable=new Set([408,425,429,500,502,503,504]);
    for(let attempt=0;attempt<3;attempt++){
        if(!isCurrent()) return null;
        let response, payload, error, retry=false;
        try {
            response=await request(url,{cache:'no-store'});
            const raw=await response.text();
            try {payload=JSON.parse(raw);} catch(_) {}
            if(!response.ok){
                retry=retryable.has(response.status);
                error=new Error(typeof payload?.error==='string' ? payload.error : 'Сервер не смог загрузить отчёт Instagram (HTTP '+response.status+').');
            } else if(!payload || !Array.isArray(payload.rows) || !Array.isArray(payload.catalog)){
                retry=true;
                error=new Error('Ответ сервера Instagram пустой или неполный. Повторите загрузку.');
            } else return payload;
        } catch(err) {
            if(err?.message==='Сессия завершена') throw err;
            retry=true;
            error=new Error('Связь с сервером прервалась. Повторите загрузку отчёта Instagram.');
        }
        if(!retry || attempt===2) throw error;
        await delay(attempt===0?1500:4000);
    }
}
document.addEventListener('DOMContentLoaded', () => {
    const panel = document.getElementById('home-instagram');
    if (!panel) return;
    const el = key => document.getElementById('ig-' + key);
    const params=new URLSearchParams(location.search);
    const requested=params.get('dealer'),requestedCompetitor=params.get('competitor');
    const brandKey=value=>String(value||'').normalize('NFKC').toLowerCase().replace(/ё/g,'е').replace(/\s+/g,' ').trim();
    const dealerFields = ['sector','city','manager'];
    const filters = [...dealerFields,'dealer','collection','decor','competitor','format'];
    const managerNames = new Map([['regional_astana','Астана'],['regional_regions','Регионы'],['office','Офис']]);
    const order = new Intl.Collator('ru',{numeric:true});
    const plurals = new Intl.PluralRules('ru');
    const words = {
        posts:{one:'пост',few:'поста',many:'постов'},
        brands:{one:'бренд',few:'бренда',many:'брендов'}
    };
    const count = (n,unit) => n + ' ' + words[unit][plurals.select(n)];
    const fmt = n => Number(n).toLocaleString('ru-RU',{maximumFractionDigits:3});
    const shortDate = new Intl.DateTimeFormat('ru-RU',{day:'numeric',month:'short',timeZone:'UTC'});
    const checkedDate = new Intl.DateTimeFormat('ru-RU',{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit',timeZone:'Asia/Almaty'});
    const monthFormat = new Intl.DateTimeFormat('sv-SE',{year:'numeric',month:'2-digit',timeZone:'Asia/Almaty'});
    const date = iso => shortDate.format(new Date(iso+'T12:00:00Z'));
    const newest = (a,b) => b.day.localeCompare(a.day);
    const requestedMonth=params.get('month');
    el('month').value = /^20\d{2}-(0[1-9]|1[0-2])$/.test(requestedMonth||'')&&requestedMonth<=monthFormat.format(new Date())?requestedMonth:monthFormat.format(new Date());
    let data, version = 0, refreshTimer, refreshedAt = 0, visibleDealerIds=[];

    function elem(tag,text,cls) {
        const node = document.createElement(tag);
        if (text != null) node.textContent = text;
        if (cls) node.className = cls;
        return node;
    }
    function icon(name) {
        const node = elem('i',null,'bi bi-'+name);
        node.setAttribute('aria-hidden','true');
        return node;
    }
    const mediaDialog=elem('dialog',null,'ig-dialog ig-media-dialog');
    mediaDialog.setAttribute('aria-label','Сохранённая публикация');
    const mediaHead=elem('div',null,'ig-dialog-head'),mediaTitle=elem('strong','Сохранённая копия'),mediaClose=elem('button','Закрыть','ig-action');
    mediaClose.type='button';mediaHead.append(mediaTitle,mediaClose);
    const mediaBody=elem('div',null,'ig-dialog-body');mediaDialog.append(mediaHead,mediaBody);panel.append(mediaDialog);
    let mediaObjectURL,mediaVersion=0;
    mediaClose.onclick=()=>mediaDialog.close();
    mediaDialog.addEventListener('close',()=>{mediaVersion++;mediaBody.querySelector('video')?.pause();mediaBody.replaceChildren();if(mediaObjectURL)URL.revokeObjectURL(mediaObjectURL);mediaObjectURL=null;});
    async function openSaved(post,file){
        const current=++mediaVersion;mediaTitle.textContent='Сохранённая копия · @'+post.username+' · '+date(post.day);
        mediaBody.replaceChildren(elem('p','Загружаем сохранённый материал…'));mediaDialog.showModal();
        try{
            const response=await fetch(file.url,{cache:'no-store'});
            if(!response.ok)throw Error('Не удалось открыть копию. Повторите позже.');
            const blob=await response.blob();
            if(!/^(image\/(jpeg|png|webp)|video\/mp4)$/.test(blob.type)||blob.size>24*1024*1024)throw Error('Неподдерживаемый файл.');
            if(current!==mediaVersion||!mediaDialog.open)return;
            mediaObjectURL=URL.createObjectURL(blob);
            const media=elem(file.video?'video':'img');media.src=mediaObjectURL;
            if(file.video){media.controls=true;media.playsInline=true;media.preload='metadata';}else media.alt='Публикация @'+post.username;
            mediaBody.replaceChildren(media,elem('p','Копия сохранена в CRM. Оригинальная сторис в Instagram уже может быть недоступна.'));
        }catch(error){if(current===mediaVersion&&mediaDialog.open)mediaBody.replaceChildren(elem('p',error.message));}
    }
    function addFilter(key,title) {
        const label = elem('label',title);
        const select = elem('select',null,'form-select');
        select.id = 'ig-'+key;
        label.append(select);
        panel.querySelector('.ig-filter-grid').append(label);
    }
    addFilter('decor','Декор IDEAL FLOOR');
    addFilter('competitor','Обнаруженный конкурент');

    function groupPosts(posts,getTags) {
        const groups = new Map();
        for (const post of posts) for (const tag of new Set(getTags(post))) {
            if (!groups.has(tag)) groups.set(tag,[]);
            groups.get(tag).push(post);
        }
        return groups;
    }
    function activity(row,catalog,bySku,filtered) {
        const inScope = sku=>!filtered || bySku.has(sku);
        const posts = row.posts.filter(p=>p.day.startsWith(data.month)).sort(newest);
        const earlier = row.posts.filter(p=>!p.day.startsWith(data.month)).sort(newest);
        const own = posts.filter(p=>p.ideal && (!filtered || p.skus.some(inScope)));
        const productPosts = groupPosts(own,p=>p.skus.filter(inScope));
        const displayed = new Set(row.displayed);
        const samples = catalog.filter(p=>!p.archived && displayed.has(p.id));
        const silent = samples.filter(p=>!productPosts.has(p.sku)).sort((a,b)=>order.compare(a.sku,b.sku));
        const rivals = posts.filter(p=>p.brands.length);
        const oldRivals = earlier.filter(p=>p.brands.length);
        const registered=new Set((row.recordedCompetitors||[]).map(brandKey));
        const unlistedBrands=groupPosts(rivals,p=>p.brands.filter(b=>!registered.has(brandKey(b))));
        const rivalPending=posts.filter(p=>!p.competitorStatus||['queued','not_checked'].includes(p.competitorStatus)).length;
        const rivalPartial=posts.filter(p=>['partial','unavailable','sampled'].includes(p.competitorStatus)).length;
        const feedKnown = row.coverage ? row.coverage.total>0 && row.coverage.checked===row.coverage.total :
            posts.length>0 || (row.hasMonthCheck ?? (row.checked && monthFormat.format(new Date(row.checked))===data.month));
        const outstanding=posts.filter(p=>!p.ideal&&!p.manuallyRejected && p.visual?.status!=='no_match');
        const queued=outstanding.filter(p=>p.visual?.status==='queued').length;
        const aiCandidates=posts.filter(p=>p.geminiReview?.matches?.length);
        const known=feedKnown && !outstanding.length && !data.stories?.configured;
        return {posts,earlier,own,productPosts,bySku,samples,silent,rivals,oldRivals,known,feedKnown,outstanding,queued,aiCandidates,
            brands:groupPosts(rivals,p=>p.brands),unlistedBrands,rivalPending,rivalPartial,previousBrands:groupPosts(oldRivals,p=>p.brands),
            previousKnown:Boolean(row.previousCoverage?.total && row.previousCoverage.checked===row.previousCoverage.total),credits:InstagramAccounts.credits(posts),daily:row.daily.filter(p=>inScope(p.sku))};
    }
    function include(s,filtered,focus=el('focus').value) {
        if (filtered && !s.samples.length && !s.own.length && !s.daily.length) return false;
        if (el('competitor').value && !s.brands.has(el('competitor').value)) return false;
        if(!InstagramAccounts.matchesPresence(s.posts,focus))return false;
        if(['own','both'].includes(focus)&&!s.own.length)return false;
        switch (focus) {
            case 'silent': return s.known && s.silent.length>0;
            case 'near': return s.credits===7;
            case 'ai-review': return s.aiCandidates.length>0;
            case 'unlisted':return data.canCompetitors&&s.unlistedBrands.size>0&&(!el('competitor').value||s.unlistedBrands.has(el('competitor').value));
            case 'rising': {
                const current=s.posts.filter(p=>p.kind!=='story'),earlier=s.earlier.filter(p=>p.kind!=='story');
                return s.feedKnown && s.previousKnown && earlier.length && current.length &&
                    current.filter(p=>p.brands.length).length/current.length > earlier.filter(p=>p.brands.length).length/earlier.length;
            }
            default: return true;
        }
    }
    function metric(label,value,unit,note,cls) {
        const cell = elem('span',null,'ig-metric '+cls);
        cell.append(elem('small',label,'ig-mobile-label'));
        const number = elem('span',null,'ig-number');
        number.append(elem('strong',value ?? '—'));
        if (unit && value!=null) number.append(' '+unit);
        if (value>0) cell.classList.add('has-activity');
        cell.append(number);
        if (note) cell.append(elem('small',note,'ig-sub'));
        return cell;
    }
    function summary(row,s) {
        const node = elem('summary',null,'ig-columns');
        const identity = elem('span',null,'ig-identity');
        const shop = icon('shop');
        shop.classList.add('ig-shop');
        const caption = elem('span',null,'ig-dealer-caption');
        const meta = elem('small');
        if (row.code) meta.append(elem('span',row.code,'ig-code'));
        meta.append([row.city,row.sector].filter(Boolean).join(' · '));
        caption.append(elem('strong',row.name),meta);
        identity.append(shop,caption);

        const metrics = elem('span',null,'ig-metrics');
        const pending = data.connection && !data.connection.connected ? 'Требуется доступ Meta' : !row.username ? 'Нет профиля' : row.coverage?.pending ? 'Проверяется месяц' :
            !s.feedKnown ? 'История за месяц неполная' : data.stories?.configured ? 'История сторис неполная' : s.queued ? 'Проверяются фото и видео' : 'Часть медиа не проверена';
        metrics.append(metric('IDEAL FLOOR',s.known || s.own.length ? s.own.length : null,'материалов',
            s.known ? (s.own.length ? 'Последний · '+date(s.own[0].day) : '') : pending,'ig-own'));
        if (data.canMatrix) metrics.append(metric('Наши декоры',s.known || s.productPosts.size ? s.productPosts.size : null,'в постах',s.samples.length+' на витрине','ig-products'));
        if (data.canCompetitors) {
            const known=s.feedKnown&&!s.rivalPending&&!s.rivalPartial&&data.hasCompetitorBrands&&!data.stories?.configured;
            const detected=s.brands.size, shown=known?detected:detected?'≥ '+detected:null;
            metrics.append(metric('Конкуренты',shown,words.brands[plurals.select(detected)],
                detected?count(s.rivals.length,'posts')+(s.unlistedBrands.size?' · '+s.unlistedBrands.size+' не внесено':''):
                s.rivalPending||s.rivalPartial?'Визуальная проверка не завершена':'', 'ig-rivals'));
        }
        const progress = elem('span',null,'ig-progress');
        const credit = elem('strong',s.known || s.credits ? s.credits : '—');
        credit.append(elem('small',' / 8 дней'));
        progress.title = 'Зачёты за месяц. У каждой страницы дилера засчитывается одна публикация IDEAL FLOOR за день.';
        progress.append(elem('small','Зачёты','ig-sr'),credit);
        if (s.known || s.credits) {
            const meter = elem('progress');
            meter.max = 8; meter.value = Math.min(8,s.credits); meter.setAttribute('aria-label','Зачёты из восьми');
            progress.append(meter);
            if (s.credits>=8) progress.classList.add('is-complete');
        }
        const arrow = icon('chevron-down');
        arrow.classList.add('ig-chevron');
        node.append(identity,metrics,progress,arrow);
        return node;
    }

    function source(post,detail,review=false) {
        const line = elem('div',null,'ig-entry');
        const time = elem('time',date(post.day));
        time.dateTime = post.day;
        const type = post.kind==='story' ? 'Сторис' : /\/reels?\//i.test(post.url) ? 'Reels' : 'Публикация';
        const title = [type,post.username && '@'+post.username].filter(Boolean).join(' · ');
        const link = elem(post.url ? 'a' : 'span',title);
        if (post.url) {
            link.href=post.url; link.target='_blank'; link.rel='noopener';
            link.append(' ',icon('box-arrow-up-right'));
        }
        line.append(time,link);
        const proof=post.manuallyRejected?'Исключено администратором':post.manualConfirmed?'Подтверждено вручную':post.autoRecognized?'Автоматически · точное название IDEAL FLOOR':post.visual?.status==='matched' ? InstagramAccounts.visualLabel(post.visual) : '';
        if (detail || proof) line.append(elem('small',[proof,detail].filter(Boolean).join(' · ')));
        const ai=post.geminiReview;
        if(ai?.matches?.length){
            const label=ai.matches.map(m=>m.brand+(m.method==='logo'?' · возможный логотип':' · возможная надпись')+
                (m.source==='frame'&&Number.isFinite(m.seconds)?' · '+Math.floor(m.seconds/60)+':'+String(Math.floor(m.seconds%60)).padStart(2,'0'):'')).join('; ');
            line.append(elem('small','Gemini: '+label+' · дополнительная находка, без автоматического зачёта','ig-ai-candidate'));
        }else if(ai?.coverage==='representative'&&ai.status==='checked'){
            const result={detected:'Бренды распознаны автоматически',uncertain:'Есть неоднозначная находка',not_detected:'В проверенных кадрах бренды не обнаружены'}[ai.result]||'Проверка завершена';
            line.append(elem('small','ИИ: '+result+' · кадров: '+ai.sampleCount+' · краткое упоминание между кадрами может быть пропущено','ig-ai-candidate'));
        }else if(review&&ai){
            line.append(elem('small',({queued:'Gemini: в очереди',checked:'Gemini: нет новых кандидатов в выбранных кадрах',expired:'Gemini: срок хранения кадров истёк',unavailable:'Gemini: дополнительная проверка недоступна'})[ai.status]||'Gemini: статус неизвестен','ig-ai-candidate'));
        }
        if(post.archive){
            const labels={stored:'Медиа сохранено',sampled:ai?.status==='checked'?'Видео не хранится · результат сохранён':'Видео не хранится · кадры в очереди ИИ',queued:'Подготовка медиа',retry:'Обработка отложена — повтор автоматически',partial:'Сохранена доступная часть'};
            line.append(elem('small',labels[post.archive.state]||'Архив недоступен','ig-archive-state'));
            const file=post.archive.files?.find(f=>f.video)||post.archive.files?.find(f=>f.role==='url')||post.archive.files?.[0];
            if(file){const saved=elem('button',file.video?'Смотреть сохранённое видео':'Открыть сохранённое фото','ig-check');saved.type='button';saved.onclick=()=>openSaved(post,file);line.append(saved);}
        }else if(post.kind==='story')line.append(elem('small','Сохранённая копия пока недоступна','ig-archive-state'));
        if(review&&data.canReview){
            const status=elem('small','','ig-review-feedback');status.setAttribute('role','status');
            function addAction(label,confirmed,decision){
                const action=elem('button',label,'ig-check ig-review-action');action.type='button';
                action.onclick=async()=>{
                const month=data.month;
                const reason=window.prompt(confirmed?'Почему эта публикация относится к IDEAL FLOOR?':decision==='rejected'?'Почему материал не относится к IDEAL FLOOR?':'Причина возврата к автоматической проверке:', '');
                if(reason===null)return;
                if(reason.trim().length<3||reason.trim().length>300){status.textContent='Введите причину (3–300 символов).';return;}
                action.disabled=true;status.textContent='Сохранение…';
                try{
                    const response=await fetch('/api/instagram/report/review',{method:'PUT',headers:{'Content-Type':'application/json'},
                        body:JSON.stringify({username:post.username,id:String(post.id),confirmed,reason:reason.trim(),...(decision?{decision}:{})})});
                    const payload=await response.json().catch(()=>null);
                    if(!response.ok||!payload?.ok)throw Error(payload?.error||'Не удалось сохранить решение.');
                    status.textContent='Сохранено.';
                    if(el('month').value===month)await load(true);
                }catch(error){status.textContent=error.message||'Не удалось сохранить решение.';}
                finally{action.disabled=false;}
                };
                line.append(action);
            }
            if(!post.ideal)addAction('Подтвердить IDEAL FLOOR',true);
            if(!post.manuallyRejected)addAction('Не IDEAL FLOOR',false,'rejected');
            if(post.manualConfirmed||post.manuallyRejected)addAction(post.manualConfirmed?'Снять подтверждение':'Вернуть автоматическую проверку',false,'reset');
            line.append(status);
        }
        return line;
    }
    function disclosure(title,total,children,cls='ig-disclosure') {
        const d = elem('details',null,cls);
        const head = elem('summary');
        head.append(elem('span',title),elem('span',total,'ig-tally'),icon('chevron-down'));
        const content = elem('div',null,'ig-details-content');
        content.append(...children);
        d.append(head,content);
        return d;
    }
    function panelFor(title,symbol) {
        const block = elem('section',null,'ig-detail-panel');
        const h = elem('h3');
        h.append(icon(symbol),title);
        block.append(h);
        return block;
    }
    function ranking(block,groups,describe) {
        const entries = [...groups].sort(([a,pa],[b,pb])=>pb.length-pa.length || newest(pa[0],pb[0]) || order.compare(a,b));
        const rest = [];
        for (const [index,[key,posts]] of entries.entries()) {
            const {name,meta,evidence} = describe(key);
            const d = elem('details',null,'ig-mention');
            const h = elem('summary');
            const label = elem('span',null,'ig-item-label');
            label.append(elem('strong',name));
            if (meta) label.append(elem('small',meta));
            const stats = elem('span',null,'ig-item-stats');
            stats.append(elem('strong',count(posts.length,'posts')),elem('small',date(posts[0].day)));
            h.append(label,stats,icon('chevron-down'));
            d.append(h,...posts.map(p=>source(p,evidence?.(p))));
            if (index<3) block.append(d); else rest.push(d);
        }
        if (rest.length) block.append(disclosure('Показать остальные',rest.length,rest));
    }
    function productsPanel(s) {
        const block = panelFor('Декоры IDEAL FLOOR','layers');
        if (s.known && s.samples.length) {
            const p = elem('p','Декоры с витрины в постах · ');
            p.append(elem('strong',(s.samples.length-s.silent.length)+' из '+s.samples.length));
            block.append(p);
        }
        const onShelf = new Set(s.samples.map(p=>p.sku));
        ranking(block,s.productPosts,sku=>{
            const p=s.bySku.get(sku);
            return {name:p?.name || sku,meta:[sku,p?.collection,!onShelf.has(sku) && 'Нет отметки на витрине'].filter(Boolean).join(' · '),
                evidence:post=>post.visualSku===sku ? '' : post.namedSkus?.includes(sku) ? 'По названию и бренду' : 'По артикулу'};
        });
        if (s.silent.length) {
            const tiles=elem('ul',null,'ig-samples');
            for (const p of s.silent) {
                const li=elem('li');
                li.append(elem('strong',p.name || p.sku),elem('small',p.sku));
                tiles.append(li);
            }
            block.append(disclosure(s.known ? 'На витрине без упоминаний' : 'На витрине · упоминаний пока не найдено',s.silent.length,[tiles]));
        }
        const brandOnly = s.own.filter(p=>!p.skus.length);
        if (brandOnly.length) block.append(disclosure('О бренде без указания декора',brandOnly.length,brandOnly.map(p=>source(p))));
        if (!s.samples.length && !s.own.length) block.append(elem('p','Образцы не отмечены. Упоминаний декоров за месяц пока нет.'));
        return block;
    }
    function competitorProof(post,brand){
        const evidence=(post.competitorEvidence||[]).filter(e=>e.brand===brand);
        return [...new Set(evidence.map(e=>e.method==='caption'?'Описание / упоминание':(e.method==='logo'?'Логотип':'Надпись')+(e.source==='frame'?' · кадр '+Math.floor((e.seconds||0)/60)+':'+String(Math.floor((e.seconds||0)%60)).padStart(2,'0'):e.source==='cover'?' · обложка':' · фото')))].join(' · ');
    }
    function rivalsPanel(s) {
        const block = panelFor('Бренды конкурентов','people');
        if (!data.hasCompetitorBrands) {
            block.append(elem('p','Справочник конкурентов пуст.'));
            return block;
        }
        if (s.rivals.length) {
            const p=elem('p','Материалы с конкурентами · ');
            p.append(elem('strong',s.rivals.length+' из '+s.posts.length));
            block.append(p);
        } else block.append(elem('p',s.feedKnown ? 'В проверенных материалах пока нет совпадений.' : 'За этот месяц пока нет данных.'));
        if(s.rivalPending||s.rivalPartial)block.append(elem('p','Визуальная проверка: ожидают '+s.rivalPending+' · частично / недоступно '+s.rivalPartial));
        if(s.unlistedBrands.size){
            const note=elem('div',null,'ig-rival-signal');
            note.append(elem('strong','Не внесены в карточку дилера'),elem('small',[...s.unlistedBrands.keys()].join(', ')),elem('small','Сигнал для проверки наличия. Не является подтверждением выкладки.'));
            block.append(note);
        }
        ranking(block,s.brands,brand=>({name:brand,
            meta:[s.unlistedBrands.has(brand)?'Не указан у дилера':'',s.previousKnown && s.earlier.length ? 'В прошлом месяце · '+count(s.previousBrands.get(brand)?.length || 0,'posts') : ''].filter(Boolean).join(' · '),evidence:p=>competitorProof(p,brand)}));
        const previousOnly=new Map([...s.previousBrands].filter(([brand])=>!s.brands.has(brand)));
        if (previousOnly.size) {
            const items=document.createDocumentFragment();
            ranking(items,previousOnly,brand=>({name:brand}));
            block.append(disclosure('Упоминались только в прошлом месяце',previousOnly.size,[items]));
        }
        return block;
    }

    function scanInfo(row,s) {
        const wrap=elem('div',null,'ig-scan-info');
        const label=elem('small');
        label.setAttribute('role','status');
        const c=row.coverage;
        const info=data.connection && !data.connection.connected ? 'Загрузка приостановлена · требуется доступ Meta' : c.pending ? 'Идёт проверка' : s.feedKnown ? 'Лента проверена '+checkedDate.format(new Date(c.asOf)) :
            'Период проверен у '+c.checked+' из '+c.total+' страниц';
        label.textContent='Получено за месяц · '+count(s.posts.length,'posts')+' · '+info;
        if (s.queued) label.textContent+=' · В очереди на распознавание: '+s.queued;
        wrap.append(label);
        for(const account of c.accounts||[]){
            if(!account.pending||!account.issue)continue;
            const reasons={timeout:'Meta не ответила вовремя',invalid_json:'Некорректный ответ Meta',empty_response:'Пустой ответ Meta',upstream:'Временная ошибка Meta',meta_error:'Ошибка запроса Meta',profile_or_permission:'Профиль / права доступа',authorization:'Требуется повторное подключение',rate_limit:'Лимит запросов Meta',temporary:'Временный сбой'};
            const reason=reasons[account.errorReason]||({retry:'Ожидает повторной попытки',profile:'Профиль недоступен',auth:'Требуется повторное подключение',rate:'Лимит запросов Meta'})[account.issue]||'Проверка отложена';
            const extra=[account.errorCode?'код Meta '+account.errorCode:'',account.errorStatus?'HTTP '+account.errorStatus:'',account.retryAt?'повтор не ранее '+checkedDate.format(new Date(account.retryAt)):''].filter(Boolean).join(' · ');
            wrap.append(elem('small','@'+account.username+' · '+reason+(extra?' · '+extra:'')));
        }
        if ((data.connection && !data.connection.connected) || !c.total || el('month').value>monthFormat.format(new Date())) return wrap;
        const button=elem('button',c.pending ? 'Обновить результат' : 'Перепроверить месяц','ig-check');
        button.type='button';
        button.onclick=async ()=>{
            button.disabled=true;
            const month=data.month;
            try {
                if (!c.pending) {
                    const response=await fetch('/api/dealers/'+encodeURIComponent(row.id)+'/instagram-monitor/check-month',{
                        method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({month})
                    });
                    if (!response.ok) throw Error((await response.json()).error || 'Не удалось запустить проверку');
                }
                if (el('month').value===month) await load(true);
            } catch (error) { label.textContent=error.message; }
            finally { button.disabled=false; }
        };
        wrap.append(button);
        return wrap;
    }

    function cardBody(row,s) {
        const body=elem('div',null,'ig-row-body');
        if (row.coverage?.total) body.append(scanInfo(row,s));
        const types={post:0,reel:0,story:0};
        for(const p of s.own){const type=p.kind==='story'?'story':(p.url||'').includes('/reel/')||(p.url||'').includes('/reels/')?'reel':'post';types[type]++;}
        const counts=elem('div',null,'ig-dealer-counts');
        for(const [label,n] of [['Посты IDEAL FLOOR',types.post],['Reels IDEAL FLOOR',types.reel],['Сторис IDEAL FLOOR',types.story],['Зачётные дни',s.credits]]){
            const item=elem('span');item.append(elem('small',label),elem('strong',n));counts.append(item);
        }
        body.append(counts);
        if(s.aiCandidates.length)body.append(disclosure('Gemini · находки для проверки',s.aiCandidates.length,s.aiCandidates.map(p=>source(p,'Выборочная ИИ-проверка, без автоматического зачёта',true)),'ig-disclosure ig-ai-findings'));
        if(s.posts.length&&!el('decor').value&&!el('collection').value){
            const all=s.posts.map(p=>source(p,p.ideal?(p.manualConfirmed?'':'IDEAL FLOOR'):
                p.visual?.status==='no_match'?'Совпадений не найдено':InstagramAccounts.visualLabel(p.visual),true));
            body.append(disclosure('Все полученные материалы за месяц',all.length,all,'ig-disclosure ig-all-posts'));
        }
        const panels=elem('div',null,'ig-detail-grid');
        if (data.canMatrix) panels.append(productsPanel(s));
        if (data.canCompetitors) panels.append(rivalsPanel(s));
        if (panels.childElementCount) body.append(panels);

        if (!el('decor').value && !el('collection').value) {
            const other=s.posts.filter(post=>!post.ideal && post.visual?.status==='no_match');
            if (other.length) body.append(disclosure('Без совпадения с IDEAL FLOOR',other.length,
                other.map(post=>source(post,post.brands.length ? post.brands.join(', ') : InstagramAccounts.visualLabel(post.visual)))));
            if (s.outstanding.length) body.append(disclosure('Ожидают проверки или проверены частично',s.outstanding.length,
                s.outstanding.map(post=>source(post,InstagramAccounts.visualLabel(post.visual)))));
        }
        const engaged=s.own.filter(p=>p.interactions!=null).sort((a,b)=>b.interactions-a.interactions);
        if (engaged.length) body.append(disclosure('Отклик на наши посты',engaged.length,engaged.map(p=>{
            const peers=s.posts.filter(other=>other!==p && other.interactions!=null).map(other=>other.interactions).sort((a,b)=>a-b);
            const middle=Math.floor(peers.length/2);
            const median=peers.length%2 ? peers[middle] : (peers[middle-1]+peers[middle])/2;
            return source(p,'Реакции · '+fmt(p.interactions)+(peers.length ? ' · медиана остальных постов '+fmt(median) : ''));
        })));
        if (data.canSales && (row.sales!=null || s.daily.length)) {
            const sales=elem('div',null,'ig-sales');
            if (row.sales!=null) sales.append(elem('span','Продажи дилера · '+fmt(row.sales)+' м²'));
            if (s.daily.length) sales.append(elem('span','По артикулам · '+fmt(s.daily.reduce((total,x)=>total+x.sqm,0))+' м²'));
            body.append(sales);
        }
        const events=s.own.map(p=>({day:p.day,node:source(p,p.skus.join(', ') || 'IDEAL FLOOR')}));
        for (const sale of s.daily) events.push({day:sale.day,node:elem('div',date(sale.day)+' · '+sale.sku+' · '+fmt(sale.sqm)+' м²','ig-entry')});
        if (events.length) body.append(disclosure(data.canSales ? 'Публикации и продажи по датам' : 'Публикации по датам',events.length,events.sort(newest).map(e=>e.node)));
        const footer=elem('div',null,'ig-footer');
        const checked=row.checked ? 'Проверено '+checkedDate.format(new Date(row.checked)) :
            row.checkedProfiles ? 'Проверено страниц '+row.checkedProfiles+' из '+row.usernames.length : row.username ? 'Ожидает проверки' : 'Профиль не указан';
        footer.append(elem('small',[managerNames.get(row.manager) || row.manager,checked].filter(Boolean).join(' · ')));
        const link=elem('a','Карточка дилера');
        link.href='/dealer.html?id='+encodeURIComponent(row.id);link.target='_blank';link.rel='noopener noreferrer';
        link.append(' ',icon('arrow-up-right'));
        footer.append(link);
        body.append(footer);
        return body;
    }

    function normalizePlace(value) {
        return window.CRMDealerScope?.normalize?.(value) || String(value || '').trim().replace(/\s+/g,' ');
    }
    function placeKey(value) {return normalizePlace(value).toLocaleLowerCase('ru');}
    function applyMainScope() {
        const scope=window.CRMDealerScope;
        if (!scope) return;
        for (const f of dealerFields) el(f).value=placeKey(scope[f]);
    }
    function geographicRows(withDealer=true) {
        return data.rows.filter(row=>(!window.CRMDealerScope || window.CRMDealerScope.ids.has(String(row.id))) &&
            dealerFields.every(k=>!el(k).value || placeKey(row[k])===el(k).value) &&
            (!withDealer || !el('dealer').value || row.id===el('dealer').value));
    }
    function renderOverview(rows) {
        el('overview').hidden=false;
        const accounts=new Map(), posts=new Map();
        for (const row of rows) {
            for (const account of row.coverage?.accounts || []) accounts.set(account.username,account);
            for (const post of row.posts) if (post.day.startsWith(data.month)) posts.set(post.username+'/'+post.id,post);
        }
        const checked=[...accounts.values()].filter(a=>a.checked).length;
        const known=accounts.size>0 && checked===accounts.size && !data.stories?.configured;
        const own=[...posts.values()].filter(p=>p.ideal);
        const visualPending=[...posts.values()].some(p=>!p.ideal && p.visual?.status!=='no_match');
        const number=(n,complete)=>n ? (complete?'':'≥ ')+fmt(n) : complete?'0':'—';
        el('total-received').textContent=number(posts.size,known);
        el('total-own').textContent=number(own.length,known&&!visualPending);
        el('total-credit').textContent=number(InstagramAccounts.credits(own),known&&!visualPending);
        el('total-pages').textContent=checked+' / '+accounts.size;
        el('scope-title').textContent=(el('city').selectedOptions[0]?.textContent || 'Все города')+' · '+rows.length+' дилеров';
        el('coverage-note').textContent= !accounts.size ? 'В этой выборке нет страниц Instagram.' :
            data.connection?.connected===false ? 'Загрузка приостановлена. Показаны сохранённые данные. Итог месяца будет доступен после восстановления доступа Meta и проверки страниц.' :
            !known ? 'Данные за месяц неполные. Это количество найденных совпадений в загруженных материалах. Разбивка загрузки и распознавания приведена ниже.' :
            visualPending ? 'Ленты загружены. Часть фото и видео ожидает распознавания или недоступна для проверки.' : 'Ленты проверены. Зачёт — одна публикация IDEAL FLOOR за день на каждой странице.';
        el('batch').disabled=!accounts.size || data.connection?.connected===false;
        renderAudit(rows);
        const rivalInfo=el('rival-coverage');
        rivalInfo.hidden=!data.canCompetitors;
        if(data.canCompetitors){
            const materials=[...posts.values()];
            const recognized=materials.filter(p=>p.brands.length).length;
            const complete=materials.filter(p=>p.competitorStatus==='complete').length;
            const waiting=materials.filter(p=>!p.competitorStatus||['queued','not_checked'].includes(p.competitorStatus)).length;
            const unavailable=materials.length-complete-waiting;
            const unlisted=rows.filter(row=>{
                const registered=new Set((row.recordedCompetitors||[]).map(brandKey));
                return row.posts.some(p=>p.day.startsWith(data.month)&&p.brands.some(b=>!registered.has(brandKey(b))));
            }).length;
            rivalInfo.textContent='Конкуренты: '+recognized+' материалов с совпадениями · визуально проверено '+complete+' / '+materials.length+' · ожидают '+waiting+' · частично / недоступно '+unavailable+' · '+unlisted+' дилеров с брендами вне карточки.';
        }
        renderGemini([...posts.values()]);
        renderStories(rows);
        renderConnection();
    }
    function renderGemini(posts){
        const box=el('gemini-status'),summary=el('gemini-state'),note=el('gemini-note'),button=el('gemini-toggle');
        if(!box)return;
        const settings=data.gemini;
        box.hidden=!settings;
        if(!settings)return;
        button.hidden=Boolean(settings.unavailable||!settings.configured);
        const checked=posts.filter(p=>p.geminiReview?.status==='checked').length;
        const candidates=posts.filter(p=>p.geminiReview?.matches?.length).length;
        summary.textContent=settings.unavailable?'Статус недоступен':!settings.configured?'Ключ не настроен':!settings.enabled?'Ожидает включения':
            settings.pausedUntil&&+new Date(settings.pausedUntil)>Date.now()?'Пауза по квоте / доступу':'Включён';
        note.textContent=settings.unavailable?'Локальное распознавание продолжает работать.':
            'Проверено в этой выборке: '+checked+' · кандидаты: '+candidates+' · очередь CRM: '+(settings.pending||0)+' · запросы сегодня: '+(settings.used||0)+' / '+(settings.dailyLimit||10)+
            '. До '+(settings.batchSize||1)+' публикаций за запрос, результат каждой проверяется отдельно. Видео: кадры по всей длительности; краткое упоминание между кадрами может быть пропущено. Точное читаемое название при высокой уверенности учитывается автоматически; остальные находки — без автоматического зачёта. Кадры удаляются из очереди после успешной проверки. Google Free может использовать контент для улучшения продуктов.';
        if(settings.enabled&&settings.pausedUntil&&+new Date(settings.pausedUntil)>Date.now())note.textContent+=' Повтор после '+checkedDate.format(new Date(settings.pausedUntil))+'.';
        button.textContent=settings.enabled?'Отключить Gemini':'Включить бесплатную проверку';
        button.onclick=async()=>{
            const enabled=!settings.enabled;
            if(enabled&&!window.confirm('Подтверждаю, что проект ключа GEMINI_API_KEY в Google AI Studio сейчас на Free tier без подключённого платного биллинга. Разрешаю отправку выбранных кадров публичных рекламных постов, Reels и сохранённых сторис в Gemini. Точное читаемое название при высокой уверенности учитывается автоматически.'))return;
            button.disabled=true;
            try{
                const response=await fetch('/api/instagram/report/gemini-settings',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({enabled,confirmedFreeTier:enabled})});
                const result=await response.json().catch(()=>null);
                if(!response.ok||!result)throw Error(result?.error||'Не удалось изменить настройку Gemini');
                await load(true);
            }catch(error){note.textContent=error.message||'Не удалось изменить настройку Gemini';}
            finally{button.disabled=false;}
        };
    }
    function renderAudit(rows) {
        const report=InstagramAccounts.audit(rows,data.month,data.stories);
        el('audit-accounts').textContent='Instagram указан у '+report.linked+' из '+report.dealers+' дилеров · '+report.accounts+' страниц. '+
            'Лента за месяц проверена у '+report.feedChecked+' из '+report.accounts+' страниц. '+
            'Ожидают проверки '+report.feedPending+'; временные сбои '+(report.feedRetry||0)+', профиль / доступ '+report.feedUnavailable+', лимит Meta '+report.feedRateLimited+', авторизация '+(report.feedAuth||0)+'. '+
            (data.stories?.configured ? 'Сторис: подтверждена проверка '+report.storiesVerified+' из '+report.accounts+' страниц; частично или недоступно '+report.storiesUnavailable+'.' : 'Сбор сторис не подключён.');
        el('audit-rows').replaceChildren(...Object.entries(report.byType).map(([type,values])=>{
            const tr=elem('tr');
            for(const value of [{post:'Посты',reel:'Reels',story:'Сторис'}[type],values.received,values.matched,values.queued,values.unavailable]) tr.append(elem('td',value));
            return tr;
        }));
        el('audit-media').textContent='Совпадения по тексту и артикулам · '+report.textMatched+'. По изображениям и кадрам · '+report.visualMatched+'. Автоматически через ИИ · '+report.aiMatched+'. Ручные подтверждения · '+report.manualMatched+'. '+
            'На проверенных фото и выбранных кадрах совпадений не найдено · '+report.noMatch+'.';
    }
    function renderStories(rows) {
        const stories=data.stories;
        el('stories-status').hidden=!stories?.configured;
        if(!stories?.configured)return;
        const labels={idle:'Ожидание следующего сбора',waiting:'В очереди',starting:'Запуск пакета',running:'Автоматическая проверка',
            completed:'Цикл завершён',partial:'Цикл завершён частично',failed:'Временный сбой',provider_unavailable:'Сервис сбора недоступен',quota_paused:'Лимит Apify — сбор приостановлен',auth_paused:'Требуется проверка доступа Apify'};
        el('stories-state').textContent=labels[stories.state]||'Подготовка';
        const handles=new Set(rows.flatMap(r=>r.usernames||[])),cycle=(stories.accounts||[]).filter(a=>handles.has(a.username)&&stories.startedAt&&+new Date(a.checkedAt)>=+new Date(stories.startedAt));
        const verified=cycle.filter(a=>['received','no_active_stories'].includes(a.status)).length;
        const report=InstagramAccounts.audit(rows,data.month,stories),media=report.byType.story;
        const unique=new Map();for(const row of rows)for(const post of row.posts)if(post.kind==='story'&&post.day.startsWith(data.month))unique.set(post.username+'/'+post.id,post);
        const saved=[...unique.values()].filter(p=>p.archive?.state==='stored').length;
        const saving=[...unique.values()].filter(p=>p.archive?.state==='queued').length;
        const sampled=[...unique.values()].filter(p=>p.archive?.state==='sampled').length;
        const archiveProblems=unique.size-saved-saving-sampled;
        const time=v=>v?checkedDate.format(new Date(v)):'—';
        el('stories-note').textContent=(stories.intervalHours===24?'Автосбор раз в сутки':'Автосбор каждые '+(stories.intervalHours||24)+' ч')+' · текущий цикл: '+cycle.length+' / '+handles.size+' страниц обработано, '+verified+' подтверждено, '+(cycle.length-verified)+' частично или недоступно. '+
            'Начало: '+time(stories.startedAt)+'. '+(stories.nextRunAt?'Следующий цикл: '+time(stories.nextRunAt)+'. ':'')+
            'За выбранный месяц: '+media.received+' сторис, IDEAL FLOOR: '+media.matched+', ожидают распознавания: '+media.queued+'. '+
            'История сторис до включения регулярного мониторинга может быть неполной.';
        el('stories-note').textContent+=' Медиа: сохранено '+saved+', видео без хранения '+sampled+', подготавливается '+saving+', отложено или неполно '+archiveProblems+'. Новые видео обрабатываются по кадрам и не загружаются на Google Диск. Прежние копии пока сохранены.';
        if(data.canManageConnection&&stories.costUsd!=null)el('stories-note').textContent+=' Стоимость текущего цикла: $'+Number(stories.costUsd).toFixed(3)+'.';
        if(data.canManageConnection&&stories.error)el('stories-note').textContent+=' Код проверки: '+stories.error+'.';
        if(stories.state==='provider_unavailable')el('stories-note').textContent+=' Apify не находит настроенный сборщик сторис. Новые сторис не загружаются; ранее сохранённая история доступна. Администратору нужно проверить доступность сборщика в Apify.';
    }
    function renderConnection() {
        const state=data.connection?.state;
        const paused=+new Date(data.connection?.pausedUntil || 0)>Date.now();
        el('connection').hidden=!state || (state==='connected' && !paused);
        if (!state || (state==='connected' && !paused)) return;
        if(paused && state==='connected') {
            el('connection-title').textContent='Meta временно ограничила запросы';
            el('connection-detail').textContent='Следующая попытка после '+checkedDate.format(new Date(data.connection.pausedUntil))+'. Найденные публикации сохранены. Загрузка продолжится автоматически.';
            el('connect').hidden=true;el('page-picker').hidden=true;return;
        }
        el('connection-title').textContent=state==='reauthorize' ? 'Нужно восстановить доступ Meta' : state==='select_page' ? 'Выберите страницу Facebook' : 'Подключите Meta';
        el('connection-detail').textContent=data.canManageConnection ? 'Подтвердите подключение для загрузки публикаций дилеров.' : 'Администратору CRM нужно подтвердить подключение Meta.';
        el('connect').hidden=!data.canManageConnection;
        el('connect').textContent=state==='reauthorize' ? 'Восстановить доступ' : 'Подключить Meta';
        if (state==='select_page' && data.canManageConnection) loadPages().catch(()=>{el('connection-detail').textContent='Не удалось загрузить страницы. Повторите подключение.';});
    }
    async function loadPages() {
        const response=await fetch('/api/admin/integrations/instagram/status');
        if (!response.ok) return;
        const status=await response.json();
        const pages=(status.pages || []).filter(p=>p.instagramUserId || p.hasProfessionalInstagram);
        el('page').replaceChildren(...pages.map(p=>new Option(p.name || p.id,p.id)));
        el('page-picker').hidden=!pages.length;
    }
    el('page-apply').onclick=async()=>{
        const response=await fetch('/api/admin/integrations/instagram/select-page',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({pageId:el('page').value})});
        if (!response.ok) {el('connection-detail').textContent=(await response.json()).error;return;}
        el('page-picker').hidden=true;
        await load(true);
    };
    el('connect').onclick=async()=>{
        const popup=window.open('about:blank','crm-instagram-meta-connect','popup,width=620,height=760');
        if (!popup) {el('connection-detail').textContent='Разрешите всплывающее окно для входа через Meta.';return;}
        try {
            const response=await fetch('/api/admin/integrations/instagram/start',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
            const result=await response.json();
            if (!response.ok) throw Error(result.error || 'Не удалось открыть Meta');
            popup.location.href=result.authUrl;
            const timer=setInterval(()=>{if(popup.closed) {clearInterval(timer);window.removeEventListener('message',receive);load(true);}},700);
            function receive(event) {
                if(event.origin!==location.origin || event.source!==popup || event.data?.type!=='crm-instagram-oauth') return;
                clearInterval(timer);window.removeEventListener('message',receive);load(true);
            }
            window.addEventListener('message',receive);
        } catch(error) {popup.close();el('connection-detail').textContent=error.message;}
    };
    el('batch').onclick=async()=>{
        el('batch').disabled=true;
        try {
            const ids=visibleDealerIds;
            for(let i=0;i<ids.length;i+=500) {
                const response=await fetch('/api/instagram/report/check-month',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({month:data.month,dealerIds:ids.slice(i,i+500)})});
                if(!response.ok) throw Error((await response.json()).error || 'Не удалось запустить проверку');
            }
            await load(true);
        } catch(error) {el('coverage-note').textContent=error.message;}
        finally {el('batch').disabled=data?.connection?.connected===false;}
    };
    el('clear-view').onclick=()=>{for(const k of ['focus','format','collection','decor','competitor']) el(k).value='';setDecors();render();};
    document.addEventListener('crm:dealer-scope',()=>{
        if(!data) return;
        applyMainScope();
        setOptions('dealer',geographicRows(false).map(r=>[r.id,r.name]));
        render();
    });

    function render() {
        const collection=el('collection').value, sku=el('decor').value;
        const filtered=Boolean(collection || sku);
        const catalog=data.catalog.filter(p=>(!collection || p.collection===collection) && (!sku || p.sku===sku));
        const bySku=new Map(catalog.map(p=>[p.sku,p]));
        const fragment=document.createDocumentFragment();
        const base=geographicRows().map(row=>({...row,posts:row.posts.filter(p=>!el('format').value||InstagramAccounts.formatOf(p)===el('format').value)}));
        const entries=base.map(row=>({row,s:activity(row,catalog,bySku,filtered)}));
        const shown=entries.filter(({s})=>include(s,filtered));
        renderOverview(shown.map(({row})=>row));
        visibleDealerIds=shown.filter(({row})=>row.usernames?.length).map(({row})=>row.id);
        const shortcuts=[['','Все'],['published','Есть публикации'],['own','IDEAL FLOOR'],['rivals','Конкуренты'],['both','Наши и конкуренты'],['queued','В обработке']];
        el('presence-tabs').replaceChildren(...shortcuts.filter(([key])=>data.canCompetitors||!['rivals','both'].includes(key)).map(([key,title])=>{
            const button=elem('button',null,'ig-presence-tab');button.type='button';
            const total=entries.filter(({s})=>include(s,filtered,key)).length;
            button.append(elem('span',title),elem('b',total));button.setAttribute('aria-pressed',String(el('focus').value===key));
            button.onclick=()=>{el('focus').value=el('focus').value===key?'':key;render();};return button;
        }));
        for (const {row,s} of shown) {
            const card=elem('details',null,'ig-row');
            card.dataset.dealerId=row.id;
            card.append(summary(row,s));
            card.addEventListener('toggle',()=>{
                if (card.open && card.childElementCount===1) card.append(cardBody(row,s));
            });
            fragment.append(card);
        }
        const n=fragment.childElementCount;
        el('results').replaceChildren(fragment);
        el('count').textContent=n;
        el('list-scope').textContent='Показано '+n+' из '+base.length;
        el('clear-view').hidden=!['focus','format','collection','decor','competitor'].some(k=>el(k).value);
        el('status').hidden=Boolean(n);
        el('status').textContent=n ? '' : el('focus').value==='rising' && base.some(r=>!r.previousCoverage?.checked || r.coverage?.checked!==r.coverage?.total) ? 'Для сравнения доли конкурентов нужно завершить проверку обоих месяцев.' : 'По выбранным фильтрам дилеров нет.';
        const active=[...dealerFields,'collection','decor','competitor','format'].filter(key=>el(key).value).length;
        el('filter-count').textContent=active ? '('+active+')' : '';
    }
    function setOptions(key,entries,selected=el(key).value) {
        const select=el(key);
        select.replaceChildren(new Option({city:'Все города',dealer:'Все дилеры',manager:'Все ответственные',sector:'Все секторы'}[key] || 'Все',''),...entries.map(([value,label])=>new Option(label,value)));
        select.value=entries.some(([value])=>value===selected) ? selected : '';
    }
    function setDecors() {
        const collection=el('collection').value;
        const options=new Map(data.catalog.filter(p=>p.sku && (!collection || p.collection===collection)).map(p=>[p.sku,[p.sku,p.name].filter(Boolean).join(' · ')]));
        setOptions('decor',[...options].sort(([a],[b])=>order.compare(a,b)));
    }
    function bindFilters(initial) {
        const distinct=values=>[...new Set(values.filter(Boolean))].sort(order.compare);
        for (const f of dealerFields) {
            const options=new Map(data.rows.filter(r=>r[f]).map(r=>[placeKey(r[f]),f==='manager' ? managerNames.get(r[f]) || r[f] : normalizePlace(r[f])]));
            setOptions(f,[...options].sort(([a],[b])=>order.compare(a,b)));
        }
        applyMainScope();
        setOptions('dealer',geographicRows(false).map(r=>[r.id,r.name]),initial && requested ? requested : el('dealer').value);
        setOptions('collection',distinct(data.catalog.map(p=>p.collection)).map(v=>[v,v]));
        setDecors();
        const brands=data.competitorNames||data.rows.flatMap(row=>row.posts.filter(p=>p.day.startsWith(data.month)).flatMap(p=>p.brands));
        const selected=initial&&requestedCompetitor?brands.find(b=>brandKey(b)===brandKey(requestedCompetitor)):el('competitor').value;
        setOptions('competitor',distinct(brands).map(v=>[v,v]),selected);
        el('focus').querySelector('[value="unlisted"]').hidden=!data.canCompetitors;
        el('decor').parentElement.hidden=el('collection').parentElement.hidden=!data.canMatrix;
        el('competitor').parentElement.hidden=!data.canCompetitors;
        const silent=el('focus').querySelector('[value="silent"]');
        silent.textContent='Есть декоры на витрине без упоминаний';
        silent.hidden=!data.canMatrix;
        el('focus').querySelector('[value="rising"]').hidden=!data.canCompetitors;
        for(const value of ['rivals','both'])el('focus').querySelector('[value="'+value+'"]').hidden=!data.canCompetitors;
        if (el('focus').selectedOptions[0]?.hidden) el('focus').value='';
        const columns=['Дилер','IDEAL FLOOR · материалы'];
        if (data.canMatrix) columns.push('Наши декоры');
        if (data.canCompetitors) columns.push('Конкуренты');
        panel.style.setProperty('--ig-metrics',String(columns.length-1));
        const head=panel.querySelector('.ig-column-head');
        head.replaceChildren(...[...columns,'Зачётные дни',''].map(t=>elem('span',t)));
        head.hidden=false;
    }
    function scheduleRefresh() {
        clearTimeout(refreshTimer);
        if(!data || panel.hidden || document.hidden) return;
        const collectingStories=data.stories?.configured && ['waiting','starting','running'].includes(data.stories.state);
        const checkingFeed=data.connection?.connected!==false && (Boolean(data.connection?.pausedUntil) || data.rows.some(row=>row.coverage?.pending));
        const checkingMedia=data.rows.some(row=>row.posts.some(p=>p.day.startsWith(data.month)&&((!p.ideal&&p.visual?.status==='queued')||p.competitorStatus==='queued'||p.geminiReview?.status==='queued')));
        if(collectingStories || checkingFeed || checkingMedia) refreshTimer=setTimeout(()=>load(true),45000);
        else if(data.stories?.configured || data.connection?.connected) refreshTimer=setTimeout(()=>load(true),120000);
    }
    async function load(quiet=false) {
        quiet=quiet===true && data?.month===el('month').value;
        clearTimeout(refreshTimer);
        const openRows=quiet ? new Set([...panel.querySelectorAll('.ig-row[open]')].map(n=>n.dataset.dealerId)) : new Set();
        const run=++version, initial=!data;
        const month=el('month').value;
        if (!quiet) {
            el('status').hidden=false;
            el('retry').hidden=true;
            el('count').textContent='—';
            el('status').textContent='Загружаем отчёт…';
            el('results').replaceChildren();
            panel.querySelector('.ig-column-head').hidden=true;
            el('import-box').hidden=true;
        }
        try {
            const payload=await fetchInstagramReport('/api/instagram/report?month='+encodeURIComponent(month),{isCurrent:()=>run===version});
            if (run!==version || !payload) return;
            data=payload;
            bindFilters(initial);
            el('import-box').hidden=!data.canImport;
            refreshedAt=Date.now();
            render();
            for (const n of panel.querySelectorAll('.ig-row')) if (openRows.has(n.dataset.dealerId)) n.open=true;
        } catch(e) {
            if(run===version) {
                if (!quiet) data=null;
                el('retry').hidden=false;el('status').hidden=false;el('status').textContent=(quiet ? 'Не удалось обновить данные. Показан последний загруженный отчёт. ' : '')+(e.message || 'Ошибка загрузки');
            }
        } finally { if (run===version) scheduleRefresh(); }
    }
    document.addEventListener('visibilitychange',scheduleRefresh);
    el('month').onchange=load;
    el('focus').onchange=()=>data && data.month===el('month').value && render();
    for (const f of filters) el(f).onchange=()=>{
        if (!data || data.month!==el('month').value) return;
        if (f==='collection') setDecors();
        if (dealerFields.includes(f)) {
            const main=document.getElementById({city:'filter-city',sector:'filter-sector',manager:'filter-responsible'}[f]);
            const option=main && [...main.options].find(o=>placeKey(o.value)===el(f).value);
            if (option) {main.value=option.value;main.dispatchEvent(new Event('change',{bubbles:true}));}
            setOptions('dealer',geographicRows(false).map(r=>[r.id,r.name]));
        }
        render();
    };
    InstagramSalesImport.bind(load);
    el('retry').onclick=()=>load(Boolean(data && data.month===el('month').value));
    Promise.resolve(window.CRMAuth?.ready).then(()=>{if(window.CRMAuth?.can('can_view_dealers'))load();});
});
