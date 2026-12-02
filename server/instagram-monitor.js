'use strict';

const crypto = require('crypto');
const {handle, handles} = require('../public/instagram-accounts');
const {fieldsFor, mediaReader, parsePage, scanPeriod, localMonth, monthStart, offsetMonth, PREVIEW_SIZE,retryInfo,mergePreview} = require('./instagram-feed');

function installInstagramMonitor(options) {
    const {
        app, mongoose, Dealer, User, requireAdmin, requirePermission,
        getDealerFilter, origin
    } = options;

    Dealer.schema.add({ instagram_extra: [String] });
    Dealer.recompileSchema();

    function normalizeAccounts(req, res, next) {
        const body = req.body;
        if (!body || !Object.hasOwn(body, 'instagram_extra')) return next();
        if (!Array.isArray(body.instagram_extra)) return res.status(400).json({error:'Ожидается список страниц Instagram'});
        const raw = [body.instagram, ...body.instagram_extra].filter(value => value != null && value !== '');
        const names = raw.map(handle);
        if (names.some(name => !name)) return res.status(400).json({error:'Укажите @имя или ссылку на профиль Instagram'});
        const urls = [...new Set(names)].map(name => 'https://www.instagram.com/' + name + '/');
        body.instagram = urls.shift() || '';
        body.instagram_extra = urls;
        next();
    }
    app.post('/api/dealers', normalizeAccounts);
    app.put('/api/dealers/:id', normalizeAccounts);
    app.patch('/api/dealers/:id', normalizeAccounts);

    const pageSchema = new mongoose.Schema({
        pageId: { type: String, required: true },
        pageName: { type: String, default: '' },
        instagramUserId: { type: String, default: '' },
        instagramUsername: { type: String, default: '' },
        pageTokenEncrypted: { type: String, default: '' }
    }, { _id: false });

    const connectionSchema = new mongoose.Schema({
        key: { type: String, unique: true, default: 'primary' },
        pages: { type: [pageSchema], default: [] },
        selectedPageId: { type: String, default: '' },
        connectedBy: { type: String, default: '' },
        connectedAt: { type: Date, default: null },
        authInvalidAt: Date,
        rateLimitedUntil:Date,nextSyncAt:Date,
        accessCheckedAt: Date,
        userTokenExpiresAt: { type: Date, default: null }
    }, { timestamps: true, collection: 'instagram_monitor_connection' });
    const Connection = mongoose.models.InstagramMonitorConnection ||
        mongoose.model('InstagramMonitorConnection', connectionSchema);

    const stateSchema = new mongoose.Schema({
        state: { type: String, required: true, unique: true },
        adminId: { type: String, required: true },
        expiresAt: { type: Date, required: true }
    }, { timestamps: true, collection: 'instagram_monitor_oauth_states' });
    stateSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
    const OAuthState = mongoose.models.InstagramMonitorOAuthState ||
        mongoose.model('InstagramMonitorOAuthState', stateSchema);

    const postSchema = new mongoose.Schema({
        id: String,
        mediaType: String,
        permalink: String,
        caption: String,
        timestamp: Date,
        likeCount: Number,
        commentsCount: Number,
        textMatch: Boolean
    }, { _id: false });

    const snapshotSchema = new mongoose.Schema({
        username: { type: String, required: true, unique: true, index: true },
        dealerId: { type: String, default: '' },
        followersCount: { type: Number, default: null },
        mediaCount: { type: Number, default: null },
        checkedMediaCount: { type: Number, default: 0 },
        textMatchCount: { type: Number, default: 0 },
        posts: { type: [postSchema], default: [] },
        fetchedAt: { type: Date, default: null },
        error: { type: String, default: '' }
    }, { timestamps: true, collection: 'instagram_dealer_snapshots' });
    const Snapshot = mongoose.models.InstagramDealerSnapshot ||
        mongoose.model('InstagramDealerSnapshot', snapshotSchema);

    const scanSchema = new mongoose.Schema({
        username:String, month:String, dealerId:String, startedAt:Date, checkedAt:Date,
        after:String, ranged:Boolean, pending:Boolean, skipped:Number, retryAt:Date, issue:String, mediaFields:Boolean, revision:{type:Number,default:0},
        errorReason:String,errorCode:Number,errorStatus:Number,attempts:Number,lastErrorAt:Date
    });
    scanSchema.index({username:1,month:1},{unique:true});
    scanSchema.index({pending:1,retryAt:1});
    const Scan = mongoose.models.InstagramPeriodScan || mongoose.model('InstagramPeriodScan',scanSchema);

    const graphVersion = /^v\d+\.\d+$/.test(String(process.env.META_GRAPH_API_VERSION || ''))
        ? String(process.env.META_GRAPH_API_VERSION)
        : 'v27.0';
    const configured = () => Boolean(process.env.META_APP_ID && process.env.META_APP_SECRET);
    const loginConfigId = () => String(process.env.META_IG_LOGIN_CONFIG_ID || '').trim();
    const redirectUri = () => String(process.env.META_IG_REDIRECT_URI || (String(origin || '').replace(/\/+$/, '') + '/api/instagram/callback'));

    function encryptionKey() {
        const secret = String(process.env.META_APP_SECRET || '');
        if (!secret) throw new Error('Instagram API не настроен');
        return crypto.createHash('sha256').update('ideal-floor-crm:instagram-token:v1\0' + secret).digest();
    }

    function encryptToken(value) {
        const iv = crypto.randomBytes(12);
        const cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey(), iv);
        const encrypted = Buffer.concat([cipher.update(String(value), 'utf8'), cipher.final()]);
        return [iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), encrypted.toString('base64url')].join('.');
    }

    function decryptToken(value) {
        const parts = String(value || '').split('.');
        if (parts.length !== 3) throw new Error('Нужно заново подключить Instagram');
        const decipher = crypto.createDecipheriv('aes-256-gcm', encryptionKey(), Buffer.from(parts[0], 'base64url'));
        decipher.setAuthTag(Buffer.from(parts[1], 'base64url'));
        return Buffer.concat([decipher.update(Buffer.from(parts[2], 'base64url')), decipher.final()]).toString('utf8');
    }

    async function requestJson(url, options) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 15000);
        timer.unref?.();
        try {
            const response = await fetch(url, { ...options, signal: controller.signal });
            let payload;
            try {payload=await response.json();}catch(error){
                // Preserve HTTP rate/auth status even if Meta returns a non-JSON body.
                if(response.ok)throw Object.assign(new Error('Meta returned invalid JSON'),{reason:'invalid_json',status:response.status});
                payload={};
            }
            if(response.ok&&(!payload||typeof payload!=='object'||Array.isArray(payload)))throw Object.assign(new Error('Meta returned an empty response'),{reason:'empty_response',status:response.status});
            if (!response.ok || payload.error) {
                const error = new Error(String(payload.error?.message || 'Meta не выполнила запрос'));
                error.metaCode = Number(payload.error?.code) || 0;
                error.status = response.status;
                let minutes=0;
                try {
                    const usage=JSON.parse(response.headers.get('x-business-use-case-usage') || '{}');
                    minutes=Math.max(0,...Object.values(usage).flat().map(row=>Number(row.estimated_time_to_regain_access)||0));
                } catch (_) {}
                const retry=Number(response.headers.get('retry-after')) || 0;
                error.retryDelayMs=Math.min(86400000,Math.max(3600000,minutes*60000,retry*1000));
                throw error;
            }
            return payload;
        } finally {
            clearTimeout(timer);
        }
    }

    function graphUrl(path, params) {
        const url = new URL('https://graph.facebook.com/' + graphVersion + '/' + String(path).replace(/^\/+/, ''));
        Object.entries(params || {}).forEach(([key, value]) => url.searchParams.set(key, String(value)));
        return url;
    }

    async function graphGet(path, token, params) {
        return requestJson(graphUrl(path, params), {
            method: 'GET',
            headers: { Authorization: 'Bearer ' + token, Accept: 'application/json' }
        });
    }

    function callbackPage(payload) {
        const json = JSON.stringify(payload).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');
        const targetOrigin = JSON.stringify(String(origin || '').replace(/\/+$/, ''));
        return '<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Instagram CRM</title><body style="font:16px Arial,sans-serif;padding:28px;color:#333"><p id="result">Завершаем подключение Instagram…</p><a href="/">Вернуться в CRM</a><script>(function(){var data=' + json + ';var target=' + targetOrigin + ';document.getElementById("result").textContent=data.status==="ok"?"Instagram подключён. Это окно можно закрыть.":(data.message||"Не удалось подключить Instagram.");if(window.opener){window.opener.postMessage({type:"crm-instagram-oauth",payload:data},target);setTimeout(function(){window.close()},500)}})();</script></body></html>';
    }

    function publicSnapshot(snapshot) {
        if (!snapshot) return null;
        return {
            username: snapshot.username,
            followersCount: snapshot.followersCount,
            mediaCount: snapshot.mediaCount,
            checkedMediaCount: snapshot.checkedMediaCount,
            textMatchCount: snapshot.textMatchCount,
            posts: (snapshot.posts || []).map(post => ({
                id: post.id,
                mediaType: post.mediaType,
                permalink: post.permalink,
                caption: post.caption,
                timestamp: post.timestamp,
                likeCount: post.likeCount,
                commentsCount: post.commentsCount,
                textMatch: Boolean(post.textMatch)
            })),
            fetchedAt: snapshot.fetchedAt,
            error: snapshot.error || ''
        };
    }

    function profileErrorMessage(error) {
        if(error?.locallyDeferred) return 'Проверка ожидает очереди запросов Meta. Результат будет обновлён после загрузки.';
        if([4,17,32,613,80002].includes(error?.metaCode) || error?.status===429) return 'Meta временно ограничила запросы. Проверка продолжится после паузы.';
        if (error?.metaCode === 190) return 'Подключение Meta истекло. Администратору нужно подключить Instagram заново.';
        if ([10, 100, 200].includes(Number(error?.metaCode))) {
            return 'Meta не отдала этот профиль. Обычно так бывает, если аккаунт дилера личный/закрытый или не выданы права Instagram Public Content.';
        }
        return 'Не удалось получить данные от Meta. Проверьте подключение и повторите позже.';
    }

    async function getConnection() {
        return Connection.findOne({ key: 'primary' }).lean();
    }

    function connectionStatus(connection) {
        const page=connection?.pages?.find(p=>p.pageId===connection.selectedPageId);
        const state=connection?.authInvalidAt ? 'reauthorize' : page?.instagramUserId && page.pageTokenEncrypted ? 'connected' :
            connection?.pages?.some(p=>p.instagramUserId) ? 'select_page' : 'not_connected';
        return {state,connected:state==='connected',account:page?.instagramUsername || '',connectedAt:connection?.connectedAt || null,
            pausedUntil:+new Date(connection?.rateLimitedUntil || 0)>Date.now() ? connection.rateLimitedUntil : null,invalidAt:connection?.authInvalidAt || null};
    }

    async function checkedConnection(connection,page,invalid) {
        // An in-flight request with old credentials must not invalidate a new login.
        const key={_id:connection._id,connectedAt:connection.connectedAt,selectedPageId:page.pageId,
            pages:{$elemMatch:{pageId:page.pageId,pageTokenEncrypted:page.pageTokenEncrypted}},authInvalidAt:null};
        const now=new Date();
        await Connection.updateOne(key,{$set:invalid ? {authInvalidAt:now,accessCheckedAt:now} : {accessCheckedAt:now}});
    }
    async function deferRateLimit(connection,error) {
        if(![4,17,32,613,80002].includes(error.metaCode) && error.status!==429) return;
        const until=new Date(Date.now()+(error.retryDelayMs || 3600000));
        await Connection.updateOne({_id:connection._id,connectedAt:connection.connectedAt},{$max:{rateLimitedUntil:until}});
    }
    async function reserveSync(connection) {
        const now=new Date();
        const interval=options.graphIntervalMs ?? 120000;
        const reserved=await Connection.findOneAndUpdate({_id:connection._id,connectedAt:connection.connectedAt,
            $and:[{$or:[{nextSyncAt:{$exists:false}},{nextSyncAt:null},{nextSyncAt:{$lte:now}}]},
                {$or:[{rateLimitedUntil:{$exists:false}},{rateLimitedUntil:null},{rateLimitedUntil:{$lte:now}}]}]},
            {$set:{nextSyncAt:new Date(+now+interval)}},{new:true}).lean();
        if(!reserved) throw Object.assign(new Error('Проверка ожидает очереди запросов Meta.'),{status:429,locallyDeferred:true});
    }
    async function checkAccess(connection) {
        if (connectionStatus(connection).state!=='connected' || Math.max(+new Date(connection?.rateLimitedUntil || 0),+new Date(connection?.nextSyncAt || 0))>Date.now()) return false;
        if (+new Date(connection.accessCheckedAt || 0)>Date.now()-3600000) return true;
        const page=connection.pages.find(p=>p.pageId===connection.selectedPageId);
        let token;
        try {token=decryptToken(page.pageTokenEncrypted);}
        catch (_) {await checkedConnection(connection,page,true);return false;}
        try {await graphGet(page.instagramUserId,token,{fields:'id'});}
        catch (error) {
            if (error.metaCode!==190) {await deferRateLimit(connection,error);throw error;}
            await checkedConnection(connection,page,true);
            console.warn('Instagram access requires a new Meta login',190);
            return false;
        }
        await checkedConnection(connection,page,false);
        return true;
    }

    function safePage(page) {
        return {
            id: page.pageId,
            name: page.pageName || 'Facebook Page',
            instagramUsername: page.instagramUsername || '',
            hasProfessionalInstagram: Boolean(page.instagramUserId && page.pageTokenEncrypted)
        };
    }

    app.get('/api/integrations/instagram/status', requirePermission('can_view_dealers'), async (req, res) => {
        try {
            const connection = await getConnection();
            res.json(connectionStatus(connection));
        } catch (_) {
            res.status(503).json({ error: 'Не удалось проверить подключение Instagram' });
        }
    });

    app.get('/api/admin/integrations/instagram/status', requireAdmin, async (req, res) => {
        try {
            const connection = await getConnection();
            const selected = connection?.pages?.find(page => page.pageId === connection.selectedPageId);
            res.json({
                configured: configured(),
                loginConfigConfigured: Boolean(loginConfigId()),
                redirectUri: redirectUri(),
                ...connectionStatus(connection),
                selectedPage: selected ? safePage(selected) : null,
                pages: (connection?.pages || []).map(safePage),
                connectedAt: connection?.connectedAt || null
            });
        } catch (_) {
            res.status(503).json({ error: 'Не удалось проверить подключение Instagram' });
        }
    });

    app.post('/api/admin/integrations/instagram/start', requireAdmin, async (req, res) => {
        try {
            if (!configured()) return res.status(503).json({ error: 'В Render ещё не заданы META_APP_ID и META_APP_SECRET' });
            const state = crypto.randomBytes(32).toString('hex');
            await OAuthState.create({ state, adminId: String(req.user.id), expiresAt: new Date(Date.now() + 10 * 60 * 1000) });
            const url = new URL('https://www.facebook.com/' + graphVersion + '/dialog/oauth');
            url.searchParams.set('client_id', process.env.META_APP_ID);
            url.searchParams.set('redirect_uri', redirectUri());
            url.searchParams.set('response_type', 'code');
            url.searchParams.set('state', state);
            const configId = loginConfigId();
            if (configId) {
                // Facebook Login for Business takes permissions from the saved configuration.
                url.searchParams.set('config_id', configId);
                url.searchParams.set('response_type', 'code');
                url.searchParams.set('override_default_response_type', 'true');
            } else {
                // Keep compatibility with classic Facebook Login while no Business config is set.
                url.searchParams.set('scope', 'pages_show_list,instagram_basic,pages_read_engagement');
            }
            url.searchParams.set('auth_type', 'rerequest');
            res.json({ authUrl: url.toString() });
        } catch (_) {
            res.status(500).json({ error: 'Не удалось начать подключение Instagram' });
        }
    });

    app.get('/api/instagram/callback', async (req, res) => {
        const fail = message => res.status(200).type('html').send(callbackPage({ status: 'error', message }));
        try {
            if (!configured()) return fail('В CRM пока не настроены ключи Meta.');
            if (req.query.error) return fail('Meta не завершила подключение. Можно попробовать ещё раз.');
            const code = String(req.query.code || '');
            const state = String(req.query.state || '');
            if (!code || !/^[a-f0-9]{32,128}$/i.test(state)) return fail('Ссылка подключения неполная. Запустите подключение из CRM заново.');
            const savedState = await OAuthState.findOneAndDelete({ state }).lean();
            if (!savedState || savedState.expiresAt <= new Date()) return fail('Срок действия подключения истёк. Запустите его из CRM заново.');
            const admin = await User.findById(savedState.adminId).lean();
            if (!admin || admin.isBlocked || !(admin.permissions?.is_admin === true || admin.role === 'admin')) {
                return fail('Подключить Instagram может только действующий администратор CRM.');
            }

            const tokenUrl = graphUrl('oauth/access_token', {
                client_id: process.env.META_APP_ID,
                client_secret: process.env.META_APP_SECRET,
                redirect_uri: redirectUri(),
                code
            });
            const shortToken = await requestJson(tokenUrl, { method: 'GET', headers: { Accept: 'application/json' } });
            if (!shortToken.access_token) return fail('Meta не выдала доступ. Откройте подключение заново.');
            let userToken=shortToken.access_token, expiresIn=Number(shortToken.expires_in);
            if (!(expiresIn>86400)) {
                try {
                const longToken = await requestJson(graphUrl('oauth/access_token', {
                    grant_type: 'fb_exchange_token',
                    client_id: process.env.META_APP_ID,
                    client_secret: process.env.META_APP_SECRET,
                    fb_exchange_token: userToken
                }), { method: 'GET', headers: { Accept: 'application/json' } });
                    if (!longToken.access_token) throw Error('missing token');
                    userToken=longToken.access_token;
                    expiresIn=Number(longToken.expires_in);
                } catch (_) {
                    // Business Login may already issue a long-lived or non-expiring credential.
                    const debug=await graphGet('debug_token',process.env.META_APP_ID+'|'+process.env.META_APP_SECRET,{input_token:userToken});
                    const info=debug?.data;
                    if (!info?.is_valid || String(info.app_id)!==String(process.env.META_APP_ID) || info.expires_at==null ||
                        (Number(info.expires_at)!==0 && Number(info.expires_at)<Date.now()/1000+86400)) {
                        return fail('Meta выдала только временный доступ. Повторите подключение для фоновой проверки дилеров.');
                    }
                    expiresIn=info.expires_at ? Number(info.expires_at)-Date.now()/1000 : 0;
                }
            }

            const pageData = await graphGet('me/accounts', userToken, {
                fields: 'id,name,access_token,tasks,instagram_business_account',
                limit: 100
            });
            const pages = [];
            for (const page of (Array.isArray(pageData.data) ? pageData.data : []).slice(0, 100)) {
                if (!page?.id || !page?.access_token) continue;
                let igUserId = String(page.instagram_business_account?.id || '');
                let username = '';
                if (igUserId) {
                    try {
                        const igProfile = await graphGet(igUserId, page.access_token, { fields: 'id,username,name' });
                        username = String(igProfile.username || '');
                    } catch (_) {
                        igUserId = '';
                    }
                }
                pages.push({
                    pageId: String(page.id),
                    pageName: String(page.name || 'Facebook Page'),
                    instagramUserId: igUserId,
                    instagramUsername: username,
                    pageTokenEncrypted: encryptToken(page.access_token)
                });
            }

            const usable = pages.filter(page => page.instagramUserId);
            if (!usable.length) return fail('Meta не вернула связанную профессиональную страницу Instagram. Выберите её при входе через Facebook.');
            const prior=await Connection.findOne({key:'primary'}).select('selectedPageId').lean();
            const selectedPageId=usable.find(p=>p.pageId===prior?.selectedPageId)?.pageId || (usable.length===1 ? usable[0].pageId : '');
            await Connection.findOneAndUpdate({ key: 'primary' }, {
                $set: {
                    pages,
                    selectedPageId,
                    connectedBy: String(admin._id),
                    connectedAt: new Date(),
                    userTokenExpiresAt: expiresIn>0 ? new Date(Date.now()+expiresIn*1000) : null,
                    authInvalidAt:null,accessCheckedAt:new Date()
                }
            }, { upsert: true, new: true });
            if (selectedPageId) {
                console.info('Instagram connection restored');
                reports.resumeAfterLogin().catch(error=>console.warn('Instagram resume failed',error.name));
            }
            res.status(200).type('html').send(callbackPage({
                status: 'ok',
                pagesFound: usable.length,
                selected: Boolean(selectedPageId)
            }));
        } catch (error) {
            fail(error?.metaCode === 190
                ? 'Meta вернула недействительный доступ. Проверьте аккаунт Facebook/Instagram и повторите подключение.'
                : 'Meta не завершила подключение. Проверьте настройки приложения и повторите.');
        }
    });

    app.post('/api/admin/integrations/instagram/select-page', requireAdmin, async (req, res) => {
        try {
            const pageId = String(req.body?.pageId || '');
            const connection = await Connection.findOne({ key: 'primary' });
            if (!connection) return res.status(409).json({ error: 'Сначала подключите аккаунт Meta' });
            if (connection.authInvalidAt) return res.status(409).json({error:'Подтвердите доступ через Meta'});
            const page = connection.pages.find(item => item.pageId === pageId && item.instagramUserId && item.pageTokenEncrypted);
            if (!page) return res.status(400).json({ error: 'У выбранной страницы нет подключённого профессионального Instagram' });
            connection.selectedPageId = page.pageId;
            connection.connectedAt = connection.connectedAt || new Date();
            await connection.save();
            await reports.resumeAfterLogin();
            res.json({ ok: true, selectedPage: safePage(page) });
        } catch (_) {
            res.status(500).json({ error: 'Не удалось выбрать страницу Meta' });
        }
    });

    app.delete('/api/admin/integrations/instagram', requireAdmin, async (req, res) => {
        try {
            await Connection.deleteOne({ key: 'primary' });
            await OAuthState.deleteMany({});
            res.json({ ok: true });
        } catch (_) {
            res.status(500).json({ error: 'Не удалось отключить Instagram' });
        }
    });

    async function accessibleDealer(req, dealerId) {
        return Dealer.findOne({ _id: dealerId, ...getDealerFilter(req) }).select('_id name instagram instagram_extra').lean();
    }

    app.get('/api/dealers/:id/instagram-monitor', requirePermission('can_view_dealers'), async (req, res) => {
        try {
            const dealer = await accessibleDealer(req, req.params.id);
            if (!dealer) return res.status(404).json({ error: 'Дилер не найден' });
            const usernames = handles(dealer);
            const selected = req.query.username;
            const username = selected ? handle(selected) : usernames[0];
            if (selected && !usernames.includes(username)) return res.status(400).json({error:'Страница не привязана к дилеру'});
            const snapshot = username ? await Snapshot.findOne({ username: username.toLowerCase() }).lean() : null;
            res.json({
                dealer: { id: String(dealer._id), name: dealer.name, username, usernames },
                snapshot: await snapshotForClient(snapshot,localMonth(new Date()))
            });
        } catch (_) {
            res.status(500).json({ error: 'Не удалось загрузить данные Instagram' });
        }
    });

    async function snapshotForClient(snapshot,month) {
        if (!snapshot) return null;
        const data=publicSnapshot(snapshot);
        const [scan,evidence]=await Promise.all([
            Scan.findOne({username:snapshot.username,month}).select('checkedAt pending').lean(),
            reports.previewEvidence(snapshot.username,data.posts.map(p=>p.id))
        ]);
        for (const post of data.posts) Object.assign(post,evidence.get(post.id));
        return {...data,periodCheckedAt:scan?.checkedAt || null,periodPending:Boolean(scan?.pending)};
    }

    const inFlight = new Map();
    async function syncDealer(dealer, username, month=localMonth(new Date())) {
        const key = username+'/'+month;
        if (inFlight.has(key)) return inFlight.get(key);
        const task = (async () => {
            const connection = await getConnection();
            if (connection?.authInvalidAt) throw Object.assign(new Error('Meta отклонила доступ. Администратору CRM нужно войти через Meta повторно.'),{status:409,reauthorize:true});
            const page = connection?.pages?.find(item => item.pageId === connection.selectedPageId);
            if (!page?.instagramUserId || !page.pageTokenEncrypted) {
                const error = new Error('Сначала администратор должен подключить профессиональный Instagram и выбрать связанную страницу Facebook.');
                error.status = 409;
                throw error;
            }
            let token;
            try { token = decryptToken(page.pageTokenEncrypted); }
            catch (_) {
                await checkedConnection(connection,page,true);
                const error = new Error('Срок доступа к Instagram закончился. Администратору нужно подключить аккаунт заново.');
                error.status = 409;
                throw error;
            }
            await reserveSync(connection);
            const now=new Date();
            const query={username,month};
            const record=await Scan.findOneAndUpdate(query,{$setOnInsert:{...query,revision:0}},
                {upsert:true,new:true,setDefaultsOnInsert:true}).lean();
            let revision=record.revision,attempts=record.attempts||0;
            const checkpoint=async (state,meta={})=>{
                const {after,ranged,pending,startedAt,checkedAt,skipped}=state;
                const updated=await Scan.updateOne({_id:record._id,revision},{
                    $set:{after,ranged,pending,startedAt,checkedAt,skipped,mediaFields:true,dealerId:String(dealer._id),retryAt:new Date(Date.now()+15000),
                        ...(meta.pageSaved?{issue:'',attempts:0,errorReason:'',errorCode:null,errorStatus:null,lastErrorAt:null}:{})},
                    $inc:{revision:1}
                });
                if (!updated.matchedCount) throw Object.assign(new Error('Проверка этой страницы уже обновилась.'),{scanMoved:true});
                revision++;
                if(meta.pageSaved)attempts=0;
            };
            const read=mediaReader(fields=>graphGet(page.instagramUserId,token,{fields}));
            const onHead=async batch=>{
                if (month!==localMonth(now)) return;
                // The archived period page already has the profile and posts.
                // Keep older known preview entries if this period is quiet;
                // do not spend another Graph request solely on the preview.
                const cached=await Snapshot.findOne({username}).select('posts').lean();
                const {profile}=batch;
                const posts=mergePreview(cached?.posts,batch.posts);
                await Snapshot.updateOne({username},{
                    $set:{dealerId:String(dealer._id),followersCount:profile.followers_count ?? null,
                        mediaCount:profile.media_count ?? null,checkedMediaCount:posts.length,
                        textMatchCount:posts.filter(p=>p.textMatch).length,posts,fetchedAt:now,error:''}
                },{upsert:true});
            };
            try {
                const saved=record.mediaFields ? record : {...record,pending:false};
                await scanPeriod({username,month,now,saved,read,onHead,checkpoint,onPreviewError:error=>console.warn('Instagram preview update failed '+JSON.stringify({kind:error?.name||'Error'})),pageBudget:options.graphIntervalMs===0 ? 4 : 1,
                    archive:posts=>reports.archive(username,posts)});
            } catch (error) {
                if (!error.scanMoved) {
                    // Successful pages are durable. Delay the failing profile so other dealers can proceed.
                    const failure=retryInfo(error,attempts);
                    if (failure.issue==='auth') await checkedConnection(connection,page,true);
                    if (failure.issue==='rate') await deferRateLimit(connection,error);
                    await Scan.updateOne({_id:record._id,revision,pending:true},{$set:{issue:failure.issue,attempts:failure.attempts,
                        errorReason:failure.reason,errorCode:failure.code,errorStatus:failure.status,lastErrorAt:new Date(),
                        retryAt:new Date(Date.now()+failure.delayMs)}});
                    console.warn('Instagram scan retry '+JSON.stringify({issue:failure.issue,reason:failure.reason,code:failure.code,status:failure.status,attempts:failure.attempts,retryMinutes:failure.delayMs/60000}));
                    throw error;
                }
            }
            return Snapshot.findOne({username}).lean();
        })();
        inFlight.set(key, task);
        try { return await task; }
        finally { inFlight.delete(key); }
    }

    const reports = require('./instagram-report').install({
        ...options, Snapshot, Scan, syncDealer, getConnection, checkAccess, connectionStatus
    });
    const validMonth = month => /^20\d\d-(0[1-9]|1[0-2])$/.test(month) && month<=localMonth(new Date());
    app.post('/api/dealers/:id/instagram-monitor/check-month', requirePermission('can_view_dealers'),async (req,res)=>{
        const month=req.body?.month;
        if (!validMonth(month)) return res.status(400).json({error:'Выберите текущий или прошедший месяц'});
        try {
            const dealer=await accessibleDealer(req,req.params.id);
            if (!dealer) return res.status(404).json({error:'Дилер не найден'});
            const usernames=handles(dealer);
            if (!usernames.length) return res.status(400).json({error:'У дилера не указана страница Instagram'});
            const connection=await getConnection();
            if (!connection?.selectedPageId) return res.status(409).json({error:'Сначала подключите Instagram к CRM'});
            if (connection.authInvalidAt) return res.status(409).json({error:'Подтвердите доступ через Meta',state:'reauthorize'});
            res.status(202).json({queued:await reports.queueDealers([dealer],month)});
        } catch (_) { res.status(503).json({error:'Не удалось поставить проверку в очередь. Повторите запрос.'}); }
    });
    app.post('/api/dealers/:id/instagram-monitor/sync', requirePermission('can_view_dealers'), async (req, res) => {
        try {
            const dealer = await accessibleDealer(req, req.params.id);
            if (!dealer) return res.status(404).json({ error: 'Дилер не найден' });
            const usernames = handles(dealer);
            const selected = req.query.username;
            const username = selected ? handle(selected) : usernames[0];
            if (selected && !usernames.includes(username)) return res.status(400).json({error:'Страница не привязана к дилеру'});
            if (!username) return res.status(400).json({ error: 'В карточке дилера укажите ссылку на профиль Instagram вида instagram.com/username' });
            const month=req.query.month || localMonth(new Date());
            if (!validMonth(month)) {
                return res.status(400).json({error:'Выберите текущий или прошедший месяц'});
            }
            const snapshot = await syncDealer(dealer, username,month);
            res.json({ snapshot: await snapshotForClient(snapshot,month) });
        } catch (error) {
            const status = Number(error?.status) || 502;
            res.status(status).json({ error: error?.status ? error.message : profileErrorMessage(error) });
        }
    });
}

module.exports = { installInstagramMonitor };
