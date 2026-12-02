'use strict';
const {handles}=require('../public/instagram-accounts');
const {localMonth,monthStart,offsetMonth}=require('./instagram-feed');
const DAY=86400000,MAX_DEALERS=2000;
const norm=value=>String(value??'').normalize('NFKC').trim().toLowerCase().replace(/\s+/g,' ');
const present=value=>typeof value==='string'&&value.trim().length>0;
const date=value=>{if(!value)return null;const d=new Date(value);return Number.isFinite(+d)?d:null;};
const dealerId=d=>String(d._id??d.id??'');
const link=d=>'/dealer.html?id='+encodeURIComponent(dealerId(d));
const label=d=>[d.name||'Без названия',d.city].filter(Boolean).join(' · ');
const item=(title,detail,href)=>({title:String(title),detail:String(detail),href});
const group=(key,title,level,description,items)=>({key,title,level,description,count:items.length,items});
const age=(value,now)=>{const d=date(value);return d?Math.max(0,Math.floor((+now-+d)/DAY)):null;};
function lastVisit(d,now){
    return (d.visits||[]).filter(v=>v.isCompleted===true).map(v=>date(v.date)).filter(v=>v&&+v<=+now).sort((a,b)=>b-a)[0]||null;
}
function dealerGroups(dealers,now){
    const missing=[],duplicate=[],visits=[],instagram=[],coordinates=[];
    const codes=new Map();
    for(const d of dealers){
        const fields=[];
        if(!present(d.name))fields.push('название');
        if(!present(d.dealer_id))fields.push('код');
        else {const key=norm(d.dealer_id);if(!codes.has(key))codes.set(key,[]);codes.get(key).push(d);}
        if(!present(d.city))fields.push('город');
        if(!present(d.address))fields.push('адрес');
        if(!present(d.responsible)&&!present(d.responsibleUserId))fields.push('ответственный');
        if(!(d.contacts||[]).some(c=>present(c.contactInfo)))fields.push('контакт');
        if(fields.length)missing.push(item(label(d),'Не заполнено: '+fields.join(', '),link(d)));
        const last=lastVisit(d,now),days=age(last,now);
        if(days===null||days>=60)visits.push(item(label(d),days===null?'Нет завершённого визита в истории':'Последний завершённый визит '+days+' дн. назад',link(d)));
        if(!handles(d).length)instagram.push(item(label(d),'Нет корректной ссылки / имени профиля Instagram',link(d)));
        if(!Number.isFinite(d.latitude)||!Number.isFinite(d.longitude)||Math.abs(d.latitude)>90||Math.abs(d.longitude)>180||d.latitude===0&&d.longitude===0)
            coordinates.push(item(label(d),'Нет корректных координат',link(d)));
    }
    for(const [code,rows] of codes)if(rows.length>1)duplicate.push({...item('Код '+code.toUpperCase(),rows.length+' карточек. Может быть сеть филиалов; требуется сверка.',null),dealers:rows.map(d=>item(label(d),'Карточка дилера',link(d)))});
    return [
        group('dealer-fields','Незаполненные карточки','warning','Рабочие дилеры, без потенциальных и архивных. Контакты и данные документов не передаются в отчёт.',missing),
        group('dealer-codes','Повторяющиеся коды','warning','Сигналы для ручной сверки. Ничего не объединяется автоматически.',duplicate),
        group('visits','Давно не посещали','notice','Порог 60 дней. Только завершённые визиты, будущие визиты не считаются.',visits),
        group('instagram-links','Не привязан Instagram','notice','Не означает, что у дилера нет аккаунта.',instagram),
        group('geo','Координаты дилеров','notice','Для точного отображения на карте.',coordinates)
    ];
}
function displayGroups(dealers,checks,prices,now){
    const inspected=new Map(checks.map(d=>[String(d._id),d.latest]));
    const priced=new Map();
    for(const p of prices){const id=String(p._id);if(!priced.has(id)||+new Date(p.latest)>+new Date(priced.get(id)))priced.set(id,p.latest);}
    const stale=[],noPrices=[];
    for(const d of dealers.filter(x=>x.products?.length)){
        const id=dealerId(d),checkAge=age(inspected.get(id),now),priceAge=age(priced.get(id),now);
        if(checkAge===null||checkAge>=90)stale.push(item(label(d),checkAge===null?'Нет зафиксированных проверок выставленности':'Последняя зафиксированная проверка '+checkAge+' дн. назад',link(d)));
        if(priceAge===null||priceAge>=30)noPrices.push(item(label(d),priceAge===null?'Нет записей положительных цен на витрине':'Последняя внесённая цена '+priceAge+' дн. назад',link(d)));
    }
    return [
        group('display','Контроль выставленности','warning','Дилеры с отмеченными образцами; последняя запись проверки старше 90 дней или отсутствует. Наличие записей не означает полную проверку всех образцов.',stale),
        group('prices','Актуальность цен на витринах','warning','Дилеры с отмеченными образцами; нет положительной цены или последняя запись старше 30 дней. Не сравнение с обязательной РРЦ.',noPrices)
    ];
}
function catalogGroup(dealers,products){
    const byId=new Map(products.map(p=>[String(p._id),p])),issues=[];
    for(const dealer of dealers){
        const missing=[],archived=[];
        for(const id of new Set((dealer.products||[]).map(String))){
            const product=byId.get(id);
            if(!product)missing.push(id);
            else if(product.is_archived===true)archived.push(product.sku||'Без артикула');
        }
        if(missing.length||archived.length){
            const details=[missing.length?'Недоступных ссылок: '+missing.length:'',archived.length?'Архивных позиций: '+archived.length+' ('+archived.join(', ')+')':''].filter(Boolean).join(' · ');
            issues.push(item(label(dealer),details,link(dealer)));
        }
    }
    return group('catalog-links','Связи выставленности с матрицей','warning','Архивные позиции могут быть реально выставлены и требуют сверки. Недоступные ссылки — на отсутствующие записи товаров. История автоматически не удаляется.',issues);
}
function backupGroup(state,now){
    const issues=[],url='/users.html?backup=1',days=age(state?.lastDriveAt,now);
    if(state?.automatic!==true)issues.push(item('Автоматическое копирование выключено','Проверьте настройки резервирования.',url));
    if(!date(state?.lastDriveAt)||+now-+date(state.lastDriveAt)>36*3600000)issues.push(item('Свежая копия не подтверждена',days===null?'Нет даты успешной копии':'Последняя успешная копия '+days+' дн. назад',url));
    if(state?.lastRunStatus==='error')issues.push(item('Последняя попытка резервирования неуспешна','Подробности в резервных копиях.',url));
    return group('backup','Резервирование','critical','Проверка последней успешной записи и состояния автоматического копирования. Не заменяет тест восстановления реального архива.',issues);
}
function stockGroup(meta,gmail,now){
    const issues=[],url='/products.html';
    if(!date(meta?.importedAt)||+now-+date(meta.importedAt)>72*3600000)issues.push(item('Остатки не обновлялись более 72 часов',meta?.importedAt?'Последний импорт '+new Date(meta.importedAt).toLocaleString('ru-RU',{timeZone:'Asia/Almaty'}):'Нет подтверждённого импорта',url));
    if(gmail?.configured&&gmail.lastError)issues.push(item('Ошибка автоматического импорта Gmail','Проверьте состояние подключения на странице товаров.',url));
    if(gmail?.configured&&(!date(gmail.lastCheckedAt)||+now-+date(gmail.lastCheckedAt)>30*60000))issues.push(item('Автоимпорт не проверял почту более 30 минут','Проверка сохранённого статуса; запрос к Gmail не выполняется.',url));
    return group('stock','Импорт остатков','critical','Порог актуальности 72 часа учитывает выходные. Настроенный Gmail контролируется отдельно.',issues);
}
function instagramGroup(dealers,scans,history,now){
    const month=localMonth(now),users=[...new Set(dealers.flatMap(handles))],byScan=new Map(scans.map(s=>[s.username,s]));
    const issues=[],url='/instagram-report.html?month='+month;
    const pending=users.filter(u=>!byScan.get(u)?.checkedAt||byScan.get(u)?.pending===true);
    const failed=users.filter(u=>byScan.get(u)?.issue&&byScan.get(u)?.pending===true);
    const count=status=>history.filter(h=>h._id===status).reduce((n,h)=>n+h.n,0);
    if(pending.length)issues.push(item('Незавершённая загрузка ленты','Проверено '+(users.length-pending.length)+' / '+users.length+'; ожидают повторов с ошибками: '+failed.length,url));
    const backlog=count('queued')+count('not_checked');
    if(backlog)issues.push(item('Очередь распознавания конкурентов',backlog+' полученных материалов ещё не проверены полностью',url));
    const limited=count('partial')+count('unavailable');
    if(limited)issues.push(item('Частично проверенные / недоступные материалы',limited+' материалов. Отсутствие совпадений не подтверждено.',url));
    return group('instagram','Состояние Instagram','warning','Текущий календарный месяц. Сторис могут отсутствовать в сохранённой истории; проверяется только фактически полученное.',issues);
}
async function bounded(model,query,projection,limit=MAX_DEALERS){
    const rows=await model.find(query).select(projection).limit(limit+1).maxTimeMS(6000).lean();
    if(rows.length>limit)throw Error('QUALITY_LIMIT');
    return rows;
}
function install({app,mongoose,Dealer,DealerDisplayPrice,DealerCollectionDisplayPrice,StockImportMeta,gmailStockSync,requireAdmin,getWorkingDealerFilter,now=()=>new Date()}){
    let cached,inFlight;
    async function build(){
        const time=now(),groups=[],unknown=[];
        const results=await Promise.allSettled([
            bounded(Dealer,getWorkingDealerFilter({}),'_id dealer_id name city address responsible responsibleUserId contacts.contactInfo visits.date visits.isCompleted instagram instagram_extra latitude longitude products'),
            mongoose.connection.collection('crm_backup_config').findOne({_id:'drive'},{projection:{automatic:1,lastDriveAt:1,lastRunStatus:1},maxTimeMS:6000}),
            Promise.all([StockImportMeta.findOne({key:'free_stock'}).select('importedAt').maxTimeMS(6000).lean(),gmailStockSync.status()])
        ]);
        const [d,b,s]=results;
        if(b.status==='fulfilled')groups.push(backupGroup(b.value,time));else unknown.push('Резервирование');
        if(s.status==='fulfilled')groups.push(stockGroup(...s.value,time));else unknown.push('Импорт остатков');
        if(d.status==='fulfilled'){
            const dealers=d.value;groups.push(...dealerGroups(dealers,time));
            const ids=dealers.map(d=>d._id),users=[...new Set(dealers.flatMap(handles))],month=localMonth(time);
            const latest=async(model,filter)=>model.aggregate([{$match:{dealer:{$in:ids},...filter}},{$group:{_id:'$dealer',latest:{$max:'$updatedAt'}}}]).option({maxTimeMS:6000});
            const details=await Promise.allSettled([
                Promise.all([latest(mongoose.models.DealerExhibitionCheck,{}),latest(DealerDisplayPrice,{price:{$gt:0}}),latest(DealerCollectionDisplayPrice,{price:{$gt:0}})]),
                Promise.all([bounded(mongoose.models.InstagramPeriodScan,{username:{$in:users},month},'username checkedAt pending issue',MAX_DEALERS),
                    Promise.resolve().then(()=>mongoose.models.InstagramPostHistory.aggregate([{$match:{username:{$in:users},timestamp:{$gte:monthStart(month),$lt:monthStart(offsetMonth(month,1))}}},{$group:{_id:{$ifNull:['$competitorVisual.status','not_checked']},n:{$sum:1}}}]).option({maxTimeMS:6000}))])
            ]);
            if(details[0].status==='fulfilled'){const [checks,p,c]=details[0].value;groups.push(...displayGroups(dealers,checks,[...p,...c],time));}
            else unknown.push('Выставленность и цены');
            if(details[1].status==='fulfilled')groups.push(instagramGroup(dealers,...details[1].value,time));else unknown.push('Instagram');
            try{
                const products=await bounded(mongoose.models.Product,{},'_id sku is_archived',10000);
                groups.push(catalogGroup(dealers,products));
            }catch(_){unknown.push('Связи выставленности с матрицей');}
        }else unknown.push('Карточки дилеров','Выставленность и цены','Instagram');
        const rank={critical:0,warning:1,notice:2};
        groups.sort((a,b)=>rank[a.level]-rank[b.level]||b.count-a.count);
        const totals={critical:0,warning:0,notice:0};
        for(const g of groups)totals[g.level]+=g.count;
        return {generatedAt:time.toISOString(),dealers:d.status==='fulfilled'?d.value.length:null,groups,unknown,totals};
    }
    app.get('/api/admin/data-quality',requireAdmin,async(req,res)=>{
        try{
            if(!cached||+now()-+new Date(cached.generatedAt)>=60000){
                if(!inFlight)inFlight=build().then(value=>cached=value).finally(()=>inFlight=null);
                await inFlight;
            }
            res.set('Cache-Control','private, no-store');
            if(req.query.summary==='1'){const {generatedAt,dealers,unknown,totals,groups}=cached;return res.json({generatedAt,dealers,unknown,totals,groups:groups.map(({key,title,level,count})=>({key,title,level,count}))});}
            res.json(cached);
        }catch(error){console.warn('Data quality unavailable',error.name);res.status(503).json({error:'Не удалось проверить качество данных. Повторите позже.'});}
    });
}
module.exports={install,dealerGroups,displayGroups,backupGroup,stockGroup,instagramGroup,lastVisit,catalogGroup};
