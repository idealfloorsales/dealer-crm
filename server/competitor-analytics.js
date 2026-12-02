'use strict';
const {handles}=require('../public/instagram-accounts');
const {localMonth,monthStart,offsetMonth}=require('./instagram-feed');
const norm=value=>String(value??'').normalize('NFKC').toLowerCase().replace(/[‐‑‒–—−]/g,'-').replace(/ё/g,'е').trim().replace(/\s+/g,' ');
const idOf=d=>String(d._id??d.id??'');
const cityOf=d=>String(d.city||'').trim()||'Город не указан';
const priced=c=>Boolean(String(c?.price_opt||'').trim()||String(c?.price_retail||'').trim());
const safeLink=value=>/^https:\/\/(?:www\.)?instagram\.com\/(?:p|reel|tv|stories)\//i.test(value||'')?value:'';
const distinct=values=>[...new Set(values)];
const monthValid=value=>typeof value==='string'&&/^20\d{2}-(0[1-9]|1[0-2])$/.test(value);
function salesSignals(sales,month,now){
    const anchor=month===localMonth(now)?offsetMonth(month,-1):month;
    const recent=[-2,-1,0].map(n=>offsetMonth(anchor,n)),prior=recent.map(m=>offsetMonth(m,-3));
    const records=new Map();
    for(const row of sales||[]){
        if(row.isCustom||!Number.isFinite(row.fact)||![...recent,...prior].includes(row.month))continue;
        const id=String(row.dealerId||'');
        if(!id||id.startsWith('PLAN_'))continue;
        if(!records.has(id))records.set(id,new Map());
        const months=records.get(id);months.set(row.month,(months.get(row.month)||0)+row.fact);
    }
    const signals=new Map();
    for(const [id,months] of records){
        const count=keys=>keys.filter(m=>months.has(m)).length;
        const sum=keys=>keys.reduce((n,m)=>n+(months.get(m)||0),0);
        const rc=count(recent),pc=count(prior),before=sum(prior);
        if(rc<2||pc<2||before<=0)continue;
        signals.set(id,{change:Math.round((sum(recent)-before)/before*1000)/10,preliminary:rc<3||pc<3});
    }
    return {signals,recent,prior};
}
function summarize({dealers,references,posts,scans,month,now,canSales,sales,periodCoverage,accountDealerCounts}){
    const before=offsetMonth(month,-1),allAccounts=new Map(),registered=new Map(),brands=new Map();
    for(const dealer of dealers){
        const id=idOf(dealer);
        const current=new Set((dealer.competitors||[]).map(c=>norm(c.brand)).filter(Boolean));
        registered.set(id,current);
        for(const user of distinct(handles(dealer))){
            if(!allAccounts.has(user))allAccounts.set(user,[]);
            allAccounts.get(user).push(dealer);
        }
    }
    const accounts=[...allAccounts.keys()];
    const coverage=periodCoverage(accounts,month,scans,now),previous=periodCoverage(accounts,before,scans,now);
    const bySales=canSales?salesSignals(sales,month,now):null;
    for(const ref of references){
        const key=norm(ref.name);
        if(!key||brands.has(key))continue;
        const matching=dealers.filter(d=>registered.get(idOf(d)).has(key));
        const cities=new Map();
        for(const d of matching)cities.set(cityOf(d),(cities.get(cityOf(d))||0)+1);
        const collections=(ref.collections||[]).filter(c=>typeof c==='object'&&c);
        const priceRows=collections.filter(priced).map(c=>({name:String(c.name||'Без названия'),currency:String(c.currency||'Не указана'),opt:String(c.price_opt||''),retail:String(c.price_retail||'')}));
        const dealerPrices=[];
        for(const d of matching)for(const c of d.competitors||[]){
            if(norm(c.brand)===key&&priced(c))dealerPrices.push({dealerId:idOf(d),dealer:d.name,city:cityOf(d),collection:c.collection||'',opt:c.price_opt||'',retail:c.price_retail||''});
        }
        const hasLogo=ref.logoPresent===true;
        const last=String(ref.last_monitoring_date||'');
        const next=String(ref.next_monitoring_date||'');
        const observationDates=(ref.observations||[]).map(o=>String(o.date||'')).filter(x=>/^\d{4}-\d{2}-\d{2}$/.test(x)).sort();
        const recent=observationDates.at(-1)||last;
        const entry={id:idOf(ref),name:String(ref.name),priority:ref.priority||'medium',main:(ref.tags||[]).some(t=>norm(t)==='главный конкурент'),status:ref.status||'active',
            hasLogo,hasInstagram:Boolean(String(ref.instagram||'').trim()),last,next,lastObservation:recent||'',collections:collections.length,priceRows,dealerPrices,
            registered:matching.length,dealers:matching.map(d=>({id:idOf(d),name:d.name,city:cityOf(d)})),cities:[...cities].map(([city,count])=>({city,count})).sort((a,b)=>b.count-a.count||a.city.localeCompare(b.city,'ru')),
            current:0,previous:0,accounts:new Set(),unlisted:new Map(),aiCandidates:0,methods:{caption:0,logo:0,lettering:0}};
        if(bySales){
            const compared=matching.map(d=>bySales.signals.get(idOf(d))).filter(Boolean);
            entry.sales={compared:compared.length,decline:compared.filter(s=>s.change<=-20&&!s.preliminary).length,
                preliminary:compared.filter(s=>s.preliminary).length};
        }
        brands.set(key,entry);
    }
    const seen=new Set();
    let received=0,incomplete=0,previousReceived=0,previousIncomplete=0;
    for(const post of posts){
        if(!allAccounts.has(post.username)||typeof post.day!=='string'||!post.id)continue;
        const period=post.day.slice(0,7);
        if(period!==month&&period!==before)continue;
        const unique=JSON.stringify([post.username,String(post.id)]);
        if(seen.has(unique))continue;
        seen.add(unique);
        const current=period===month;
        if(current){received++;if(post.competitorStatus!=='complete')incomplete++;}
        else {previousReceived++;if(post.competitorStatus!=='complete')previousIncomplete++;}
        for(const brand of distinct((post.brands||[]).map(norm))){
            const row=brands.get(brand);
            if(!row)continue;
            if(!current){row.previous++;continue;}
            row.current++;row.accounts.add(post.username);
            for(const method of distinct((post.competitorEvidence||[]).filter(e=>norm(e.brand)===brand).map(e=>e.method))){
                if(Object.hasOwn(row.methods,method))row.methods[method]++;
            }
            const related=allAccounts.get(post.username);
            const missing=related.filter(d=>!registered.get(idOf(d)).has(brand));
            if(!missing.length)continue;
            let signal=row.unlisted.get(post.username);
            if(!signal){
                signal={username:post.username,shared:(accountDealerCounts?.get(post.username)||related.length)>1,recordedSome:missing.length<related.length,
                    candidates:missing.map(d=>({id:idOf(d),name:d.name,city:cityOf(d)})),count:0,day:'',url:'',methods:[]};
                row.unlisted.set(post.username,signal);
            }
            signal.count++;
            if(post.day>=signal.day){signal.day=post.day;signal.url=safeLink(post.url);signal.methods=distinct((post.competitorEvidence||[]).filter(e=>norm(e.brand)===brand).map(e=>e.method));}
        }
        if(current)for(const key of distinct((post.geminiReview?.matches||[]).filter(m=>!m.own).map(m=>norm(m.brand)))){
            if(brands.has(key)&&!(post.brands||[]).map(norm).includes(key))brands.get(key).aiCandidates++;
        }
    }
    const rows=[...brands.values()].map(row=>({...row,accounts:row.accounts.size,unlisted:[...row.unlisted.values()].sort((a,b)=>b.day.localeCompare(a.day))}));
    rows.sort((a,b)=>b.current-a.current||b.registered-a.registered||a.name.localeCompare(b.name,'ru'));
    const cityCount=new Map();
    for(const d of dealers)cityCount.set(cityOf(d),(cityCount.get(cityOf(d))||0)+1);
    return {month,before,dealers:dealers.length,linkedDealers:dealers.filter(d=>handles(d).length).length,accounts:accounts.length,
        coverage:{checked:coverage.checked,total:coverage.total,pending:coverage.pending,asOf:coverage.asOf,received,incomplete},
        previousCoverage:{checked:previous.checked,total:previous.total,pending:previous.pending,asOf:previous.asOf,received:previousReceived,incomplete:previousIncomplete},
        canSales,periods:bySales?{recent:bySales.recent,prior:bySales.prior}:null,
        cities:[...cityCount].map(([city,count])=>({city,count})).sort((a,b)=>b.count-a.count||a.city.localeCompare(b.city,'ru')),
        rows,generatedAt:now.toISOString()};
}
async function bounded(model,query,projection,limit=12000){
    const docs=await model.find(query).select(projection).limit(limit+1).maxTimeMS(7000).lean();
    if(docs.length>limit)throw Error('ANALYTICS_TOO_LARGE');
    return docs;
}
function install({app,Dealer,CompRef,History,Scan,Sales,requirePermission,hasPermission,getDealerFilter,getWorkingDealerFilter,classify,competitorDirectory,periodCoverage,now=()=>new Date()}){
    app.get('/api/competitors-ref/analytics',requirePermission('can_view_competitors'),requirePermission('can_view_dealers'),async(req,res)=>{
        const time=now(),month=req.query.month??localMonth(time);
        if(!monthValid(month)||month>localMonth(time)||month<offsetMonth(localMonth(time),-23)||req.query.city!==undefined&&(typeof req.query.city!=='string'||req.query.city.length>160))
            return res.status(400).json({error:'Некорректный период или город. Доступны последние 24 месяца.'});
        try{
            const canSales=hasPermission(req,'can_view_sales');
            const [scoped,references]=await Promise.all([
                bounded(Dealer,getWorkingDealerFilter(getDealerFilter(req)),'_id name city instagram instagram_extra competitors',2000),
                CompRef.aggregate([{$project:{name:1,instagram:1,priority:1,status:1,tags:1,collections:1,last_monitoring_date:1,next_monitoring_date:1,'observations.date':1,
                    logoPresent:{$gt:[{$strLenCP:{$ifNull:['$logoUrl','']}},0]}}},{$limit:1001}]).option({maxTimeMS:7000})
            ]);
            if(references.length>1000)throw Error('ANALYTICS_TOO_LARGE');
            const cities=distinct(scoped.map(cityOf)).sort((a,b)=>a.localeCompare(b,'ru'));
            const accountDealerCounts=new Map();for(const d of scoped)for(const name of handles(d))accountDealerCounts.set(name,(accountDealerCounts.get(name)||0)+1);
            const dealers=req.query.city?scoped.filter(d=>cityOf(d)===req.query.city):scoped;
            const ids=dealers.map(idOf),usernames=distinct(dealers.flatMap(handles)),before=offsetMonth(month,-1),next=offsetMonth(month,1);
            const anchor=month===localMonth(time)?before:month;
            const [raw,scanRows,sales]=await Promise.all([
                usernames.length?bounded(History,{username:{$in:usernames},timestamp:{$gte:monthStart(before),$lt:monthStart(next)}},
                    'username id timestamp kind caption textMatch visual permalink competitorVisual geminiReview manualReview'):[],
                usernames.length?bounded(Scan,{username:{$in:usernames},month:{$in:[before,month,next]}},'username month checkedAt pending issue retryAt',6000):[],
                canSales&&ids.length?bounded(Sales,{dealerId:{$in:ids},month:{$gte:offsetMonth(anchor,-5),$lte:anchor},isCustom:{$ne:true}},'dealerId month fact isCustom'):[],
            ]);
            const scans=new Map(scanRows.map(row=>[row.username+'/'+row.month,row]));
            const posts=classify(raw,[],competitorDirectory(references),false);
            const result=summarize({dealers,references,posts,scans,month,now:time,canSales,sales,periodCoverage,accountDealerCounts});
            res.set('Cache-Control','private, no-store');
            res.json({...result,city:req.query.city||'',availableCities:cities});
        }catch(error){console.warn('Competitor analytics unavailable',error.name);res.status(503).json({error:'Не удалось рассчитать полную аналитику. Попробуйте позже или выберите город.'});}
    });
}
module.exports={install,summarize,salesSignals,norm,monthValid};
