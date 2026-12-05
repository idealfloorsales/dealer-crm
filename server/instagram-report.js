'use strict';
const {handle, handles: dealerHandles, audit} = require('../public/instagram-accounts');
const {brandInCaption, localMonth, monthStart, offsetMonth} = require('./instagram-feed');
const {installReview}=require('./instagram-review');

const localDate = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Almaty', year: 'numeric', month: '2-digit', day: '2-digit'
});
const dayOf = value => localDate.format(new Date(value));
const normalize = value => String(value || '').normalize('NFKC').toLowerCase()
    .replace(/[‐‑‒–—−]/g, '-').replace(/ё/g, 'е');
const escapePattern = value => value.replace(/[.*+?^{}$()|[\]\\]/g, '\\$&');
function matcher(value) {
    const escaped = escapePattern(normalize(value).trim());
    return escaped ? new RegExp('(?:^|[^\\p{L}\\p{N}])' + escaped + '(?![\\p{L}\\p{N}])','u') : null;
}

function competitorDirectory(records) {
    const byName = new Map();
    for (const record of records) {
        const name = String(record.name || '').trim().replace(/\s+/g,' ');
        if (!name) continue;
        const key = normalize(name);
        if (['китай','china','ideal floor','idealfloor','идеал флор','идеал флоор'].includes(key)) continue;
        if (!byName.has(key)) byName.set(key,{name,pattern:key==='ideal'?null:matcher(name),accounts:new Set(),ids:new Set()});
        if(record._id!=null||record.id!=null)byName.get(key).ids.add(String(record._id??record.id));
        const accounts = byName.get(key).accounts;
        if (handle(name) === key && key!=='ideal') accounts.add(key);
        const account = handle(record.instagram);
        if (account) accounts.add(account);
    }
    return [...byName.values()];
}

// Dealers often type visually identical Cyrillic letters or omit a printed
// separator in hashtags. Only fold an alphanumeric SKU with a unique catalogue key.
const skuLetters = {a:'а',b:'в',c:'с',e:'е',h:'н',k:'к',m:'м',o:'о',p:'р',t:'т',x:'х',y:'у'};
const latinOf = new Map(Object.entries(skuLetters).map(([latin,cyrillic])=>[cyrillic,latin]));
const skuKey = sku => Array.from(normalize(sku),c=>latinOf.get(c)||c).join('').replace(/[\s._/-]+/gu,'');
function skuPattern(sku,unique) {
    const key=skuKey(sku);
    const flexible=unique && key.length>=5 && /^[a-z0-9]+$/.test(key) && /[a-z]/.test(key) && /\d/.test(key);
    const parts=normalize(sku).trim().split(flexible ? /[\s._/-]+/u : /\s*-\s*/u);
    const pattern=parts.map(part=>flexible ? Array.from(part,c=>{
        const latin=latinOf.get(c)||c;
        return skuLetters[latin] ? '['+latin+skuLetters[latin]+']' : escapePattern(c);
    }).join('') : escapePattern(part)).join(flexible ? '[\\s._/-]*' : '\\s*-\\s*');
    return new RegExp('(?:^|[^\\p{L}\\p{N}_-])' + pattern + '(?![\\p{L}\\p{N}_]|[-/][\\p{L}\\p{N}])','u');
}

// A name without a SKU identifies a decor only when unique in the catalogue
// and explicitly paired with IDEAL FLOOR in the caption.
function productDirectory(catalog) {
    const key = p => normalize(p.name).trim().replace(/\s+/g,' ');
    const codesByName = new Map();
    const suffixes = new Set();
    const codesByKey = new Map();
    for (const p of catalog) {
        const name = key(p);
        const compact=skuKey(p.sku);
        if (!codesByKey.has(compact)) codesByKey.set(compact,new Set());
        codesByKey.get(compact).add(p.sku);
        if (!codesByName.has(name)) codesByName.set(name,new Set());
        codesByName.get(name).add(p.sku);
        const parts = name.split(' ');
        for (let i=1; i<parts.length; i++) suffixes.add(parts.slice(i).join(' '));
    }
    const brand = '(?:ideal[ ._-]?floor(?:\\.kz)?|ideafloor\\.kz|идеал[ -]?флор)';
    const join = '[ \\t«»"“”„:,-]+';
    const start = '(?:^|[^\\p{L}\\p{N}._@])';
    return catalog.filter(p=>String(p.sku || '').trim()).map(p=>{
        const name = key(p);
        let namePattern = null;
        if (name.length >= 5 && /\p{L}/u.test(name) && codesByName.get(name).size === 1) {
            const words = name.split(' ').map(escapePattern).join('[ \\t]+');
            const brandFirst = '@?' + brand + join + words + '(?=[ \\t]*(?:$|[»"”.,;!?#()\\n]))';
            const nameFirst = words + join + '(?:от[ \\t]+)?@?' + brand + '(?![\\p{L}\\p{N}_]|\\.[\\p{L}\\p{N}_])';
            const nameStart = suffixes.has(name) ? '(?:^|[\\n:;,.!?«(])[ \\t"«]*' : start;
            namePattern = new RegExp(start + brandFirst + '|' + nameStart + nameFirst,'u');
        }
        return {sku:p.sku,pattern:skuPattern(p.sku,codesByKey.get(skuKey(p.sku)).size===1),namePattern};
    });
}

const previous = month => offsetMonth(month,-1);
function publicVisual(post) {
    const visual=post.visual;
    if (!visual) return null;
    if (visual.status!=='matched') return {status:visual.status,...(Number.isFinite(visual.checkedThrough) ? {checkedThrough:visual.checkedThrough} : {})};
    return {status:'matched',method:visual.method,source:visual.source,slide:visual.slide || 0,seconds:visual.seconds};
}
function publicGemini(post,competitors,ideal,brands){
    const review=post.geminiReview;
    if(!review?.status)return undefined;
    const status=review.status==='queued'&&review.expiresAt&&+new Date(review.expiresAt)<=Date.now()?'expired':review.status;
    const matches=[];
    for(const match of review.matches||[]){
        const own=match.brandId==='OWN';
        const name=own?'IDEAL FLOOR':competitors.find(c=>c.ids?.has(String(match.brandId)))?.name;
        if(!name||own&&(ideal||post.manualReview?.decision==='rejected')||!own&&brands.includes(name))continue;
        if(!['logo','lettering'].includes(match.method))continue;
        matches.push({brand:name,own,method:match.method,source:match.source,slide:match.slide,seconds:match.seconds});
    }
    const visible=(review.matches||[]).filter(m=>m.brandId==='OWN'||competitors.some(c=>c.ids?.has(String(m.brandId))));
    return {status,sampleCount:review.sampleCount||0,coverage:review.coverage,
        result:visible.some(m=>m.verified===true)?'detected':visible.length?'uncertain':'not_detected',matches};
}
function classify(posts, products, competitors, revealProducts=true) {
    return posts.filter(p => p.timestamp && Number.isFinite(+new Date(p.timestamp))).map(post => {
        const caption = normalize(post.caption);
        const hasBrand=Boolean(post.textMatch || brandInCaption(caption));
        const accounts = [];
        const prose = caption.replace(/(^|[^\p{L}\p{N}._])@([a-z0-9._]+)/gu, (_,prefix,account) => {
            accounts.push(account.replace(/\.+$/,''));
            return prefix + ' ';
        });
        const codes = new Set(), names = new Set();
        for (const p of products) {
            if (p.pattern?.test(prose) || (post.visual?.status==='matched' && post.visual.method==='sku' && post.visual.sku===p.sku)) codes.add(p.sku);
            else if (hasBrand && p.namePattern?.test(caption)) names.add(p.sku);
        }
        const namedSkus = [...names].filter(sku=>!codes.has(sku));
        const skus = [...codes,...namedSkus];
        const competitorEvidence=[];
        const brands=competitors.filter(c=>{
            const text=Boolean(c.pattern?.test(prose)||accounts.some(a=>c.accounts?.has(a)));
            const matches=[...(post.competitorVisual?.matches||[]),...(post.geminiReview?.matches||[]).filter(m=>m.verified===true)].filter(m=>c.ids?.has(String(m.brandId)));
            for(const m of matches)competitorEvidence.push({brand:c.name,method:m.method,source:m.source,slide:m.slide,seconds:m.seconds});
            if(text)competitorEvidence.push({brand:c.name,method:'caption'});
            return text||matches.length>0;
        }).map(c=>c.name);
        const autoOwn=(post.geminiReview?.matches||[]).some(m=>m.brandId==='OWN'&&m.verified===true);
        const ideal=post.manualReview?.decision==='rejected'?false:Boolean(hasBrand || skus.length || post.visual?.status==='matched' || post.manualReview?.confirmed===true || autoOwn);
        const interactions = [post.likeCount, post.commentsCount].every(Number.isFinite)
            ? post.likeCount + post.commentsCount : null;
        return { id: post.id, username: post.username, day: dayOf(post.timestamp), skus:revealProducts ? skus : [], namedSkus:revealProducts ? namedSkus : [],
            archive:require('./instagram-media-archive').publicArchive(post.mediaArchive,post.username,post.id),
            brands,competitorEvidence,competitorStatus:competitors.length?(post.competitorVisual?.status||'not_checked'):undefined, ideal,
            geminiReview:publicGemini(post,competitors,ideal,brands),
            manualConfirmed:post.manualReview?.confirmed===true,
            manuallyRejected:post.manualReview?.decision==='rejected',autoRecognized:autoOwn,
            kind:post.kind || 'post',visual:publicVisual(post),
            visualSku:revealProducts && post.visual?.status==='matched' && post.visual.method==='sku' ? post.visual.sku : undefined,
            interactions, url: /^https:\/\/(?:www\.)?instagram\.com\//i.test(post.permalink) ? post.permalink : '' };
    });
}
function install(options) {
    const { mongoose, app, Dealer, Product, Sales, CompRef, Snapshot, Scan,
        getDealerFilter, getWorkingDealerFilter, hasPermission, requirePermission, syncDealer, getConnection, checkAccess, connectionStatus } = options;
    const schema = new mongoose.Schema({ username: String, id: String, timestamp: Date, caption: String,
        kind:String, permalink: String, textMatch: Boolean, likeCount: Number, commentsCount: Number,
        visual: {type:new mongoose.Schema({status:String,method:String,sku:String,source:String,slide:Number,seconds:Number,revision:Number,checkedThrough:Number,checkedAt:Date},{_id:false})},
        competitorVisual:{type:new mongoose.Schema({status:String,revision:String,checkedAt:Date,matches:[{_id:false,brandId:String,method:String,source:String,slide:Number,seconds:Number}]},{_id:false})},
        geminiReview:{type:new mongoose.Schema({status:String,checkedAt:Date,expiresAt:Date,sampleCount:Number,coverage:String,matches:[{_id:false,brandId:String,method:String,source:String,slide:Number,seconds:Number,verified:Boolean,visibleText:String}]},{_id:false})},
        manualReview:{type:new mongoose.Schema({confirmed:Boolean,decision:String,reviewedAt:Date,reviewedBy:String,reason:String},{_id:false})},
        manualReviewHistory:{type:[new mongoose.Schema({confirmed:Boolean,decision:String,reviewedAt:Date,reviewedBy:String,reason:String},{_id:false})],select:false,default:undefined},
        mediaArchive:{type:mongoose.Schema.Types.Mixed,select:false},archiveInput:{type:mongoose.Schema.Types.Mixed,select:false},archiveDue:{type:Date,select:false},archiveLease:{type:String,select:false},
        visualInput:{type:mongoose.Schema.Types.Mixed,select:false},visualLease:{type:String,select:false},visualDue:{type:Date,select:false},visualSourceAt:{type:Date,select:false} });
    schema.add({aiPrepareDue:{type:Date,select:false},aiPrepareLease:{type:String,select:false}});
    schema.index({ username: 1, id: 1 }, { unique: true });
    schema.index({ username: 1, timestamp: 1 });
    schema.index({ visualDue:1, timestamp:-1 },{partialFilterExpression:{visualDue:{$type:'date'}}});
    schema.index({ archiveDue:1, timestamp:-1 },{partialFilterExpression:{archiveDue:{$type:'date'}}});
    const History = mongoose.model('InstagramPostHistory', schema);
    installReview({...options,History});
    require('./competitor-analytics').install({...options,History,classify,competitorDirectory,periodCoverage});
    const reviewer=require('./instagram-gemini').install({History,CompRef,mongoose});
    const mediaArchive=require('./instagram-media-archive').install({...options,History,reviewer,download:require('./instagram-visual').download});
    require('./instagram-ai-preparation').install({...options,History,reviewer});
    const visualQueue=require('./instagram-visual-queue').install({History,Product,CompRef,mongoose,reviewer,mediaStore:options.mediaStore});
    app.put('/api/instagram/report/gemini-settings',options.requireAdmin,async(req,res)=>{
        const enabled=req.body?.enabled;
        if(typeof enabled!=='boolean'||enabled&&req.body?.confirmedFreeTier!==true)
            return res.status(400).json({error:'Подтвердите бесплатный тариф Google AI Studio и обработку публичных рекламных кадров.'});
        try{
            res.json(await reviewer.setEnabled(enabled,req.user.id));
        }catch(error){
            res.status(error.message==='missing_key'?409:503).json({error:error.message==='missing_key'?'Ключ Gemini не настроен или интеграция отключена на сервере.':'Не удалось изменить настройку Gemini.'});
        }
    });
    const dailySchema = new mongoose.Schema({ dealer: String, day: String, sku: String, sqm: Number });
    dailySchema.index({ dealer: 1, day: 1, sku: 1 }, { unique: true });
    const Daily = mongoose.model('InstagramReportDailySales', dailySchema);

    async function archive(username, posts) {
        const writes = posts.filter(p => p.id && p.timestamp).map(p => {
            const filter = { username: username.toLowerCase(), id: p.id };
            return { updateOne: { filter, update: { $set: { ...filter, timestamp: p.timestamp,
                kind:p.kind || 'post',caption: p.caption, permalink: p.permalink, textMatch: p.textMatch,
                likeCount: p.likeCount, commentsCount: p.commentsCount } }, upsert: true } };
        });
        if (writes.length) {
            await History.bulkWrite(writes);
            await mediaArchive.enqueue(username,posts).catch(error=>console.warn('Instagram media archive enqueue interrupted '+(error?.name||'Error')));
            // Publication counts must survive a failure of the optional recognition queue.
            // Media without recognition remains visibly unverified; later feed refreshes retry it.
            await visualQueue.enqueue(username,posts).catch(error=>console.warn('Instagram visual enqueue failed '+JSON.stringify({kind:error?.name||'Error'})));
        }
    }

    const stories=require('./instagram-stories').install({...options,archive,summarize:async usernames=>{
        const [records,catalog]=await Promise.all([
            History.find({username:{$in:usernames},kind:'story'}).select('username id timestamp caption textMatch visual manualReview').lean(),
            Product.find({product_type:{$ne:'equipment'}}).select('sku name').lean()
        ]);
        const posts=classify(records,productDirectory(catalog),[],false);
        return {total:posts.length,matched:posts.filter(p=>p.ideal).length,
            pending:posts.filter(p=>!p.ideal && (!p.visual || p.visual.status==='queued')).length,
            unavailable:posts.filter(p=>!p.ideal && ['partial','unavailable'].includes(p.visual?.status)).length};
    }});

    async function logCoverageAudit(attempt=0) {
        if(mongoose.connection.readyState!==1) {
            if(attempt<12) setTimeout(()=>logCoverageAudit(attempt+1),10000).unref();
            return;
        }
        try {
            const month=localMonth(new Date());
            const dealers=await Dealer.find(getWorkingDealerFilter({})).select('city instagram instagram_extra').lean();
            const usernames=[...new Set(dealers.flatMap(dealerHandles))];
            const [records,scans,catalog,connection,storyStatus]=await Promise.all([
                History.find({username:{$in:usernames},timestamp:{$gte:monthStart(month),$lt:monthStart(offsetMonth(month,1))}}).select('username id kind timestamp caption textMatch visual permalink manualReview').lean(),
                Scan.find({username:{$in:usernames},month:{$in:[month,offsetMonth(month,1)]}}).select('username month checkedAt pending issue').lean(),
                Product.find({product_type:{$ne:'equipment'}}).select('sku name').lean(),getConnection(),stories.status(usernames)
            ]);
            const products=productDirectory(catalog),byScan=new Map(scans.map(s=>[s.username+'/'+s.month,s]));
            const posts=classify(records,products,[],false),now=new Date();
            for(const [scope,subset] of [['all',dealers],['astana',dealers.filter(d=>String(d.city || '').toLocaleLowerCase('ru').includes('астана'))]]) {
                const rows=subset.map(d=>{const names=dealerHandles(d);return {usernames:names,coverage:periodCoverage(names,month,byScan,now),posts:posts.filter(p=>names.includes(p.username))};});
                const report=audit(rows,month,storyStatus);
                console.info('Instagram coverage audit '+JSON.stringify({scope,month,connection:connectionStatus(connection).state,pausedUntil:connectionStatus(connection).pausedUntil,...report}));
            }
        } catch(error) {console.warn('Instagram coverage audit failed',error.name);}
    }
    setTimeout(logCoverageAudit,20000).unref();

    // Advance even after an inaccessible profile; retry on the next rotation.
    const Rotation = mongoose.model('InstagramReportRotation', new mongoose.Schema({
        _id: String, lastDealer: mongoose.Schema.Types.ObjectId, queuedMonth:String
    }));
    let running = false;
    let pausedUntil = 0;
    let migrated = false;
    let pendingTurn=0;
    const mustPause = error => !error.locallyDeferred && ([4,17,32,613,80002].includes(error.metaCode) || error.status===429);
    async function refresh(dealer,username,month) {
        try { await syncDealer(dealer,username,month); }
        catch (error) {
            if(error.locallyDeferred) return;
            if (mustPause(error) || error.metaCode===190 || error.reauthorize) throw error;
            console.warn('Instagram profile update failed',error.metaCode || error.name);
        }
    }
    async function continuePending(month) {
        // Prioritize the current reporting month without starving older requests.
        const due={pending:true,retryAt:{$lte:new Date()}};
        const currentFirst=++pendingTurn%4!==0;
        const pending=(currentFirst?await Scan.findOne({...due,month}).sort({retryAt:1}).lean():null)||await Scan.findOne(due).sort({retryAt:1}).lean();
        if (!pending) return;
        const dealer=await Dealer.findOne(getWorkingDealerFilter({_id:pending.dealerId})).select('instagram instagram_extra').lean();
        if (dealer && dealerHandles(dealer).includes(pending.username)) {
            await refresh(dealer,pending.username,pending.month);
        } else {
            await Scan.updateOne({_id:pending._id,revision:pending.revision},{$set:{pending:false,after:''},$inc:{revision:1}});
        }
    }
    async function tick() {
        if (running || Date.now() < pausedUntil || mongoose.connection.readyState !== 1) return;
        running = true;
        try {
            if (!migrated) {
                for await (const row of Snapshot.find({}).select('username posts').lean().cursor()) {
                    // Existing history takes priority over older cached counters.
                    const missing = await History.distinct('id', { username: row.username, id: { $in: row.posts.map(p => p.id) } });
                    await archive(row.username, row.posts.filter(p => !missing.includes(p.id)));
                }
                migrated = true;
            }
            if (!await checkAccess(await getConnection())) return;
            const month=localMonth(new Date());
            const filter = getWorkingDealerFilter({ $or: [
                { instagram: { $type:'string', $ne:'' } }, { 'instagram_extra.0': { $exists:true } }
            ] });
            const rotation=await Rotation.findById('dealers').lean();
            if(rotation?.queuedMonth!==month){
                const dealers=await Dealer.find(filter).select('instagram instagram_extra').lean();
                const queued=await queueDealers(dealers,month,true);
                await Rotation.updateOne({_id:'dealers'},{$set:{queuedMonth:month}},{upsert:true});
                console.info('Instagram automatic monthly queue accounts='+queued+' month='+month);
            }
            await continuePending(month);
            const cursor = rotation?.lastDealer;
            const query = cursor ? { $and: [filter, { _id: { $gt: cursor } }] } : filter;
            const dealer = await Dealer.findOne(query).select('instagram instagram_extra').sort({ _id: 1 }).lean();
            await Rotation.updateOne({ _id: 'dealers' }, { $set: { lastDealer: dealer?._id || null } }, { upsert: true });
            if (!dealer) return;
            for (const username of dealerHandles(dealer)) {
                const recent = await Scan.exists({username,month,$or:[
                    {pending:true},{pending:false,mediaFields:true,startedAt:{$gt:new Date(Date.now()-6*3600000)}}
                ]});
                if (!recent) await refresh(dealer,username,month);
            }
        } catch (error) {
            if (mustPause(error)) pausedUntil = Date.now() + 3600000;
            console.warn('Instagram background update failed', error.metaCode || error.name);
        } finally { running = false; }
    }
    setTimeout(tick,3000).unref();
    setInterval(tick,20000).unref();

    async function resumeAfterLogin() {
        await Scan.updateMany({pending:true,issue:{$in:[null,'','auth']}},{$set:{retryAt:new Date(),issue:''}});
        setTimeout(tick,0).unref();
    }

    async function queueDealers(dealers,month,onlyMissing=false) {
        const byHandle=new Map();
        for (const d of dealers) for (const username of dealerHandles(d)) byHandle.set(username,String(d._id));
        const entries=[...byHandle];
        if (!entries.length) return 0;
        const now=new Date();
        // Insert missing keys, then queue only idle scans. Keep busy cursors and rate-limit backoff.
        await Scan.bulkWrite(entries.map(([username])=>({updateOne:{filter:{username,month},
            update:{$setOnInsert:{username,month,revision:0}},upsert:true}})));
        const queued=await Scan.bulkWrite(entries.map(([username,dealerId])=>({updateOne:{filter:{username,month,pending:{$ne:true},...(onlyMissing?{checkedAt:null}: {})},
            update:{$set:{dealerId,pending:true,after:'',ranged:true,skipped:0,issue:'',attempts:0,errorReason:'',errorCode:null,errorStatus:null,lastErrorAt:null,startedAt:now,retryAt:now},$inc:{revision:1}}}})));
        setTimeout(tick,0).unref();
        return queued.modifiedCount||0;
    }

    app.post('/api/instagram/report/check-month',requirePermission('can_view_dealers'),async(req,res)=>{
        const {month,dealerIds}=req.body || {};
        if (typeof month!=='string' || !/^20\d\d-(0[1-9]|1[0-2])$/.test(month) || month>localMonth(new Date()) ||
            !Array.isArray(dealerIds) || !dealerIds.length || dealerIds.length>500 || !dealerIds.every(id=>typeof id==='string' && mongoose.isObjectIdOrHexString(id))) {
            return res.status(400).json({error:'Проверьте месяц и список дилеров'});
        }
        try {
            const ids=[...new Set(dealerIds)];
            const dealers=await Dealer.find(getWorkingDealerFilter({$and:[getDealerFilter(req),{_id:{$in:ids}}]})).select('instagram instagram_extra').lean();
            if (dealers.length!==ids.length) return res.status(404).json({error:'Список доступных дилеров изменился. Обновите отчёт.'});
            const status=connectionStatus(await getConnection());
            if (!status.connected) return res.status(409).json({error:'Для проверки требуется подключение Meta',state:status.state});
            res.status(202).json({queued:await queueDealers(dealers,month)});
        } catch (_) {res.status(503).json({error:'Не удалось поставить страницы на проверку'});}
    });

    app.get('/api/instagram/report', requirePermission('can_view_dealers'), async (req, res) => {
        const month = req.query.month || dayOf(Date.now()).slice(0, 7);
        if (!/^20\d\d-(0[1-9]|1[0-2])$/.test(month)) return res.status(400).json({error:'Некорректный месяц'});
        try {
            const canSales = hasPermission(req, 'can_view_sales');
            const canMatrix = ['can_view_products','can_view_report'].some(p => hasPermission(req,p));
            const canCompetitors = hasPermission(req,'can_view_competitors');
            const before = previous(month);
            const next = offsetMonth(month,1);
            const [dealers, catalog, rivals] = await Promise.all([
                Dealer.find(getWorkingDealerFilter(getDealerFilter(req))).select('dealer_id name city region_sector responsible instagram instagram_extra products competitors').sort({name:1}).lean(),
                Product.find({ product_type: { $ne: 'equipment' } }).select(canMatrix ? 'sku name collection is_archived' : 'sku name').lean(),
                canCompetitors ? CompRef.find({}).select('name instagram').lean() : []
            ]);
            const handles = [...new Set(dealers.flatMap(dealerHandles))];
            const ids = dealers.map(d => String(d._id));
            const [posts, snapshots, sales, daily, scans, connection] = await Promise.all([
                History.find({ username: { $in: handles }, timestamp: { $gte: monthStart(before), $lt: monthStart(next) } }).select('username id timestamp caption textMatch visual kind permalink likeCount commentsCount manualReview geminiReview +mediaArchive'+(canCompetitors?' competitorVisual':'')).lean(),
                Snapshot.find({username:{$in:handles}}).select('username fetchedAt').lean(),
                canSales ? Sales.find({ dealerId:{$in:ids}, month, isCustom:{$ne:true} }).select('dealerId fact').lean() : [],
                canSales ? Daily.find({ dealer:{$in:ids},day:{$gte:month+'-01',$lte:month+'-31'} }).lean() : [],
                Scan.find({username:{$in:handles},month:{$in:[before,month,next]}}).select('username month checkedAt pending issue retryAt errorReason errorCode errorStatus attempts lastErrorAt').lean(),
                getConnection()
            ]);
            const products = productDirectory(catalog);
            const brands = competitorDirectory(rivals);
            const grouped = new Map();
            for (const post of classify(posts,products,brands,canMatrix)) {
                if (!grouped.has(post.username)) grouped.set(post.username, []);
                grouped.get(post.username).push(post);
            }
            const checked = new Map(snapshots.map(s => [s.username,s.fetchedAt]));
            const byScan=new Map(scans.map(s=>[s.username+'/'+s.month,s]));
            const now=new Date();
            const rows = dealers.map(d => {
                const usernames = dealerHandles(d);
                const dates = usernames.map(name => checked.get(name)).filter(Boolean);
                const coverage=periodCoverage(usernames,month,byScan,now);
                const id = String(d._id);
                const facts = sales.filter(s => s.dealerId === id && Number.isFinite(s.fact));
                return { id, name:d.name, code:d.dealer_id, city:d.city, sector:d.region_sector, manager:d.responsible,
                    username:usernames[0], usernames, coverage,previousCoverage:periodCoverage(usernames,before,byScan,now),checkedProfiles:dates.length, hasMonthCheck:dates.some(date=>dayOf(date).startsWith(month)),
                    checked:dates.length === usernames.length && dates.length ? new Date(Math.min(...dates.map(Number))) : null, displayed:canMatrix ? (d.products || []).map(String) : [],
                    recordedCompetitors:canCompetitors?[...new Set((d.competitors||[]).map(c=>normalize(c.brand).trim()).filter(Boolean))]:[],
                    posts:usernames.flatMap(name=>grouped.get(name)||[]), daily:daily.filter(s => s.dealer === id).map(s => ({day:s.day,sku:s.sku,sqm:s.sqm})),
                    sales:facts.length ? facts.reduce((a,s)=>a+s.fact,0) : null };
            });
            res.json({month, rows, stories:await stories.status(handles),connection:connectionStatus(connection),canManageConnection:req.user?.role==='admin' && req.user?.permissions?.is_admin===true,
                canReview:req.user?.role==='admin' && req.user?.permissions?.is_admin===true,
                gemini:req.user?.role==='admin' && req.user?.permissions?.is_admin===true ? await reviewer.status().catch(()=>({unavailable:true})) : null,
                canSales, canMatrix, canCompetitors, hasCompetitorBrands:brands.length > 0,
                competitorNames:canCompetitors?brands.map(c=>c.name):[],
                canImport:canSales && hasPermission(req,'can_edit_sales_fact'),
                catalog:canMatrix ? catalog.map(p => ({id:String(p._id),sku:p.sku,name:p.name,collection:p.collection,archived:p.is_archived})) : []});
        } catch (err) { console.warn('Instagram report failed',err?.name || 'Error'); if(!res.headersSent) res.status(500).json({error:'Не удалось загрузить отчёт Instagram'}); }
    });

    app.post('/api/instagram/report/daily-sales', requirePermission('can_edit_sales_fact'), requirePermission('can_view_sales'), requirePermission('can_view_dealers'), async (req,res) => {
        const rows = req.body?.rows;
        if (!Array.isArray(rows) || !rows.length || rows.length > 10000) return res.status(400).json({error:'Допустимо от 1 до 10 000 строк'});
        try {
            const [dealers, products] = await Promise.all([
                Dealer.find(getWorkingDealerFilter(getDealerFilter(req))).select('dealer_id').lean(),
                Product.distinct('sku',{product_type:{$ne:'equipment'}})
            ]);
            const ids = new Map(dealers.map(d => [d.dealer_id,String(d._id)]));
            const skus = new Set(products);
            const keys = new Set();
            const writes = [];
            for (const [i, row] of rows.entries()) {
                const [day,code,sku,raw] = Array.isArray(row) ? row : [];
                const dealer = ids.get(code);
                const sqm = Number(String(raw).replace(',','.'));
                const key = JSON.stringify([dealer,day,sku]);
                if (!dealer || !skus.has(sku) || !/^20\d\d-\d\d-\d\d$/.test(day) || !Number.isFinite(Date.parse(day)) ||
                    new Date(day).toISOString().slice(0,10)!==day || !/^-?\d+(?:[.,]\d+)?$/.test(raw) || !Number.isFinite(sqm) || keys.has(key) || row.length !== 4) {
                    return res.status(400).json({error:'Строка '+(i+2)+': проверьте дату, код дилера, артикул, метры и повторы'});
                }
                keys.add(key);
                const filter = {dealer,day,sku};
                writes.push({updateOne:{filter,update:{$set:{...filter,sqm}},upsert:true}});
            }
            await Daily.bulkWrite(writes);
            res.json({count:writes.length});
        } catch (_) { res.status(500).json({error:'Импорт прерван. Повторите загрузку того же файла.'}); }
    });
    async function previewEvidence(username,ids) {
        if (!ids.length) return new Map();
        const [records,products]=await Promise.all([
            History.find({username,id:{$in:ids}}).select('id timestamp caption textMatch visual manualReview').lean(),
            Product.find({product_type:{$ne:'equipment'}}).select('sku name').lean()
        ]);
        return new Map(classify(records,productDirectory(products),[],false).map(post=>[post.id,{ideal:post.ideal,visual:post.visual}]));
    }
    return { archive,previewEvidence,queueDealers,resumeAfterLogin,stories };
}
function periodCoverage(usernames,month,byScan,now) {
    const next=offsetMonth(month,1);
    const end=+monthStart(next);
    const accounts=usernames.map(username=>{
        const scans=[byScan.get(username+'/'+month),byScan.get(username+'/'+next)].filter(Boolean);
        const dates=scans.map(s=>+new Date(s.checkedAt || 0)).filter(Boolean);
        const last=dates.length ? Math.max(...dates) : 0;
        const pending=scans.find(s=>s.pending);
        // A scan on the first days of a now closed month cannot certify its remaining weeks.
        const complete=Boolean(last && (end<=+now ? last>=end : dayOf(last)===dayOf(now)));
        return {username,checked:complete,asOf:last ? new Date(last) : null,pending:Boolean(pending),issue:pending?.issue || '',
            ...(pending?{retryAt:pending.retryAt||null,errorReason:pending.errorReason||'',errorCode:pending.errorCode??null,errorStatus:pending.errorStatus??null,attempts:pending.attempts||0}:{})};
    });
    const dates=accounts.filter(a=>a.checked).map(a=>+a.asOf);
    return {total:accounts.length,checked:dates.length,pending:accounts.filter(a=>a.pending).length,
        asOf:dates.length ? new Date(Math.min(...dates)) : null,accounts};
}
module.exports = { install, classify, matcher, previous, competitorDirectory, productDirectory,periodCoverage };
