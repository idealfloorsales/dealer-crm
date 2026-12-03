(function(root,factory){
    const commonJS=typeof module==='object'&&module.exports;
    const api=factory(commonJS?require('./display-labels'):root.CRMDisplay);if(commonJS)module.exports=api;else root.CRMSalesRadar=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(labels){
    'use strict';
    const validMonth=value=>typeof value==='string'&&/^20\d{2}-(0[1-9]|1[0-2])$/.test(value);
    const amount=value=>Number.isFinite(Number(value))?Number(value):0;
    const idOf=dealer=>String(dealer.id||dealer._id||'');
    const filters={all:'Вся рабочая сеть',compared:'Дилеров в сравнении',decline:'Снижение от 20%',critical:'Критическое от 40%',growth:'Рост от 15%',unavailable:'Без сравнения',watch:'Наблюдение',stable:'Без значимых изменений'};
    function offset(month,delta){
        const [year,number]=month.split('-').map(Number),date=new Date(Date.UTC(year,number-1+delta,1));
        return date.toISOString().slice(0,7);
    }
    function period(selected,current){
        if(!validMonth(selected)||!validMonth(current))throw Error('Выберите корректный месяц анализа');
        const anchor=selected>current?current:selected,last=anchor===current?-1:0;
        const recent=[last-2,last-1,last].map(n=>offset(anchor,n));
        const previous=recent.map(m=>offset(m,-3)),yearAgo=recent.map(m=>offset(m,-12));
        return {selected,anchor,recent,previous,yearAgo,from:yearAgo[0],to:anchor,future:selected>current};
    }
    function analyze(dealers,rows,{month,currentMonth,day,now=Date.now()}){
        const periods=period(month,currentMonth),byDealer=new Map(),working=new Map();
        for(const dealer of dealers||[]){
            if(dealer&&!['potential','archive'].includes(dealer.status)&&idOf(dealer))working.set(idOf(dealer),dealer);
        }
        for(const row of rows||[]){
            if(!row||row.isCustom||String(row.dealerId||'').startsWith('PLAN_')||!validMonth(row.month)||row.month<periods.from||row.month>periods.to)continue;
            const id=String(row.dealerId||'');if(!working.has(id))continue;
            if(!byDealer.has(id))byDealer.set(id,new Map());
            const values=byDealer.get(id);values.set(row.month,(values.get(row.month)||0)+amount(row.fact));
        }
        const sum=(values,keys)=>keys.reduce((n,key)=>n+(values.get(key)||0),0);
        const coverage=(values,keys)=>keys.filter(key=>values.has(key)).length;
        const items=[];
        for(const [id,dealer] of working){
            const values=byDealer.get(id)||new Map(),recentCoverage=coverage(values,periods.recent),previousCoverage=coverage(values,periods.previous);
            const recentTotal=sum(values,periods.recent),previousTotal=sum(values,periods.previous);
            const item={dealer,id,recentTotal,previousTotal,recentCoverage,previousCoverage,recentAvg:recentTotal/3,previousAvg:previousTotal/3,
                comparable:false,change:null,severity:0,growth:false,paceWarning:false,clues:[],actions:[],reason:'',yearChange:null,yearCoverage:coverage(values,periods.yearAgo)};
            if(!recentCoverage&&!previousCoverage)item.reason='Нет записей за выбранные периоды сравнения.';
            else if(recentCoverage<2||previousCoverage<2)item.reason='Недостаточно истории: записей по месяцам '+recentCoverage+'/3 и '+previousCoverage+'/3. Нужно хотя бы 2 месяца в каждом периоде.';
            else if(previousTotal<=0)item.reason=previousTotal===0?'Нулевая база сравнения — процент изменения не определяется.':'Отрицательная база сравнения (возвраты) — процент не используется.';
            else{
                item.comparable=true;item.change=(recentTotal-previousTotal)/previousTotal*100;
                item.severity=item.change<=-40+1e-9?3:item.change<=-20+1e-9?2:item.change<=-10+1e-9?1:0;
                item.growth=item.change>=15-1e-9;
                const yearTotal=sum(values,periods.yearAgo);
                if(item.yearCoverage>=2&&yearTotal>0)item.yearChange=(recentTotal-yearTotal)/yearTotal*100;
            }
            const completed=(Array.isArray(dealer.visits)?dealer.visits:[]).filter(v=>v&&v.isCompleted&&v.date).map(v=>new Date(v.date)).filter(d=>Number.isFinite(+d)&&+d<=now).sort((a,b)=>b-a);
            item.daysSince=completed.length?Math.max(0,Math.floor((now-+completed[0])/86400000)):null;
            item.competitors=Array.isArray(dealer.competitors)?dealer.competitors.length:0;
            item.products=Array.isArray(dealer.products)?dealer.products.length:0;
            if(item.comparable&&periods.anchor===currentMonth&&day>=10){
                const days=new Date(Date.UTC(Number(currentMonth.slice(0,4)),Number(currentMonth.slice(5)),0)).getUTCDate();
                if(values.has(currentMonth)&&item.recentAvg>0&&values.get(currentMonth)/Math.max(day/days,.1)<item.recentAvg*.75){
                    item.paceWarning=true;item.clues.push('Темп текущего месяца ниже недавнего среднего; это отдельный предварительный сигнал.');
                    if(!item.growth&&item.severity===0)item.severity=1;
                }else if(!values.has(currentMonth))item.clues.push('Факт за текущий месяц ещё не внесён — проверьте актуальность данных.');
            }
            if(item.yearChange!==null&&item.yearChange>=-8&&item.change<=-20)item.clues.push('Сравнение с тем же периодом прошлого года мягче: проверьте сезонность; сигнал снижения сохраняется.');
            else if(item.yearChange!==null&&item.yearChange<=-20)item.clues.push('Продажи также ниже того же периода прошлого года.');
            if(item.competitors){item.clues.push('В CRM отмечены конкуренты ('+item.competitors+'). Это фактор для проверки, не доказанная причина.');item.actions.push('Уточнить, какие марки и предложения конкурента дилер продаёт активнее.');}
            if(item.daysSince===null||item.daysSince>45){item.clues.push(item.daysSince===null?'Нет завершённого визита в CRM.':'Последний визит был '+item.daysSince+' дн. назад.');item.actions.push('Запланировать визит и проверить продажи, выкладку, ценники и обратную связь продавцов.');}
            if(!item.products){item.clues.push('В матрице дилера не отмечены наши товары.');item.actions.push('Сверить фактическую выкладку и подобрать подходящие декоры.');}
            if(!item.comparable)item.actions.unshift('Проверить и дополнить историю продаж за указанные периоды.');
            else if(item.growth){item.actions.unshift('Выяснить, какие действия поддержали рост, и проверить возможность повторить их.');if(item.paceWarning)item.actions.push('Проверить замедление текущего месяца отдельно от роста завершённых периодов.');}
            else if(item.severity)item.actions.push('Сверить цену и наличие ходовых позиций; при необходимости подготовить адресное предложение.');
            else item.actions.push('Сохранить контакт с дилером и проверить потребность в товарах и образцах.');
            items.push(item);
        }
        items.sort((a,b)=>Number(b.comparable)-Number(a.comparable)||b.severity-a.severity||Number(b.growth)-Number(a.growth)||(a.change??0)-(b.change??0)||String(a.dealer.name||'').localeCompare(String(b.dealer.name||''),'ru'));
        const report={period:periods,items};
        report.counts=Object.fromEntries(Object.keys(filters).map(key=>[key,select(report,key).length]));
        const regions=new Map();
        for(const item of select(report,'decline')){
            const key=regionKey(item.dealer),label=[item.dealer.city,item.dealer.region_sector].filter(Boolean).join(' · ')||'Территория не указана';
            if(!regions.has(key))regions.set(key,{key,label,count:0});regions.get(key).count++;
        }
        report.regions=[...regions.values()].filter(r=>r.count>=2).sort((a,b)=>b.count-a.count||a.label.localeCompare(b.label,'ru'));
        return report;
    }
    const regionKey=dealer=>JSON.stringify([String(dealer.city||'').trim(),String(dealer.region_sector||'').trim()]);
    function select(report,filter='all',query='',region=''){
        const q=String(query).trim().toLocaleLowerCase('ru');
        return report.items.filter(item=>{
            const match=filter==='compared'?item.comparable:filter==='decline'?item.comparable&&item.change<=-20+1e-9:
                filter==='critical'?item.comparable&&item.change<=-40+1e-9:filter==='growth'?item.comparable&&item.growth:
                filter==='unavailable'?!item.comparable:filter==='watch'?item.comparable&&item.severity===1:
                filter==='stable'?item.comparable&&item.severity===0&&!item.growth:true;
            return match&&(!region||regionKey(item.dealer)===region)&&(!q||[item.dealer.name,item.dealer.city,item.dealer.region_sector,labels.responsible(item.dealer.responsible),item.dealer.dealer_id].join(' ').toLocaleLowerCase('ru').includes(q));
        });
    }
    // Do not round a displayed -19.99% into the -20% threshold category.
    function percent(value){
        if(value===null)return '—';const truncated=Math.trunc((Math.abs(value)+1e-9)*10)/10;
        return (truncated===0?'':value>0?'+':'−')+new Intl.NumberFormat('ru-RU',{maximumFractionDigits:1}).format(truncated)+'%';
    }
    return {analyze,select,period,offset,filters,percent,regionKey};
});
