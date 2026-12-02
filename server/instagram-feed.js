'use strict';

const {handle} = require('../public/instagram-accounts');
const monthFormat = new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Almaty',year:'numeric',month:'2-digit'});
const zoneOffset = new Intl.DateTimeFormat('en',{timeZone:'Asia/Almaty',timeZoneName:'longOffset'});
const localMonth = date => monthFormat.format(date);
const PAGE_SIZE = 50;
const PAGES_PER_PASS = 4;
const PREVIEW_SIZE = 12;

function offsetMonth(month,offset) {
    const date = new Date(month+'-01T12:00:00Z');
    date.setUTCMonth(date.getUTCMonth()+offset);
    return date.toISOString().slice(0,7);
}

function monthStart(month) {
    const day=month+'-01';
    const offset=zoneOffset.formatToParts(new Date(day+'T00:00:00Z')).find(p=>p.type==='timeZoneName').value.slice(3);
    return new Date(day+'T00:00:00'+offset);
}

function brandInCaption(caption) {
    const value=String(caption || '').normalize('NFKC').toLowerCase().replace(/[\u200b-\u200d\ufeff]/g,'');
    return /(?:^|[^\p{L}\p{N}])(?:ideal[\s._-]*floor(?:[\s._-]*(?:kz|kazakhstan))?|idea[\s._-]*floor[\s._-]*(?:kz|kazakhstan)|идеал[\s._-]*фло{1,2}р(?:[\s._-]*(?:кз|казахстан))?|идеа[\s._-]*фло{1,2}р[\s._-]*кз)(?![\p{L}\p{N}])/u.test(value);
}

function fieldsFor(username,after,since,until) {
    if (!handle(username) || handle(username)!==username) throw new Error('Некорректное имя Instagram');
    if (after && (typeof after!=='string' || after.length>4096 || /[(),{}\s]/.test(after))) {
        throw new Error('Недействительный курсор публикаций Instagram');
    }
    const period=since==null ? '' : '.since('+since+').until('+until+')';
    const cursor=after ? '.after('+after+')' : '';
    return 'business_discovery.username('+username+'){username,followers_count,media_count,media.limit('+PAGE_SIZE+')'+
        period+cursor+'{id,caption,media_type,permalink,timestamp,like_count,comments_count}}';
}

// A Graph version or account may allow the post, but deny its carousel edge
// or media locators. A media permission failure must never hide the post itself.
function mediaReader(graphGet) {
    let level=2;
    const fields=['',',media_url,thumbnail_url',',media_url,thumbnail_url,children.limit(20){media_type,media_url,thumbnail_url}'];
    return async base=>{
        for (let i=level;i>=0;i--) {
            try {
                const result=await graphGet(base.slice(0,-2)+fields[i]+'}}');
                level=i;
                return result;
            } catch (error) {
                const tooManyFields=error.metaCode===1 && /reduce the amount of data/i.test(error.message);
                if (!i || (!tooManyFields && ![10,100,200].includes(error.metaCode))) throw error;
            }
        }
    };
}

function cdnUrl(value) {
    try {
        const url = new URL(value);
        if (url.protocol === 'https:' && !url.port && !url.username && !url.password &&
            /\.(?:cdninstagram\.com|fbcdn\.net|fbsbx\.com)$/.test(url.hostname)) return url.href;
    } catch (_) {}
    return '';
}

function mediaInputs(item) {
    const album = item.media_type === 'CAROUSEL_ALBUM';
    const children = album && item.children?.data;
    const hasSlides = Array.isArray(children) && children.length>0;
    const media = hasSlides ? children.slice(0,20) : [item];
    let incomplete = Boolean(album && (!hasSlides || children.length>20 || item.children?.paging?.next));
    const assets = [];
    for (const [n,entry] of media.entries()) {
        const video = entry?.media_type === 'VIDEO';
        const url = cdnUrl(entry?.media_url), thumbnail = cdnUrl(entry?.thumbnail_url);
        if (!url && !thumbnail) { incomplete=true; continue; }
        assets.push({url, thumbnail, video, slide:album ? n+1 : 0});
    }
    return {assets,incomplete};
}

function parsePage(result) {
    const profile=result?.business_discovery;
    if (!profile) throw Object.assign(new Error('Meta не вернула профессиональный профиль Instagram.'),{status:422});
    const edge=profile.media;
    if (!Array.isArray(edge?.data) && !(edge==null && profile.media_count===0)) {
        throw new Error('Meta вернула профиль без списка публикаций. Проверка периода не завершена.');
    }
    const posts=new Map();
    let skipped=0;
    for (const item of edge?.data || []) {
        const timestamp=new Date(item?.timestamp);
        if (!item?.id || !item.timestamp || !Number.isFinite(+timestamp)) {
            skipped++;
            continue;
        }
        const caption=String(item.caption || '');
        posts.set(String(item.id),{id:String(item.id),mediaType:String(item.media_type || ''),permalink:String(item.permalink || ''),
            visualInput:mediaInputs(item),
            caption,timestamp,likeCount:Number.isFinite(item.like_count) ? item.like_count : null,
            commentsCount:Number.isFinite(item.comments_count) ? item.comments_count : null,textMatch:brandInCaption(caption)});
    }
    const after=edge?.paging?.cursors?.after;
    if (edge?.paging?.next && !after) throw new Error('Meta не вернула курсор следующей страницы.');
    return {profile,posts:[...posts.values()],after:after || '',skipped};
}

// Archive each page before moving its cursor. Nested Business Discovery returns
// an after cursor without a next URL. Neither a short nor an empty page proves EOF.
async function scanPeriod({username,month,saved,now,read,archive,checkpoint,onHead,onPreviewError,pageBudget=PAGES_PER_PASS}) {
    let state=saved?.pending && saved.startedAt ? {...saved} :
        {startedAt:now,after:'',ranged:true,pending:true,skipped:0,checkedAt:saved?.checkedAt || null};
    // If no page cursor has been saved, a retry can safely refresh the cutoff.
    // A partially traversed period retains its original cutoff and cursor.
    if(state.pending&&!state.after&&!state.skipped&&+new Date(state.startedAt)<+now&&localMonth(now)===month){
        state={...state,startedAt:now};
    }
    const start=+monthStart(offsetMonth(month,-1));
    const end=Math.min(+new Date(state.startedAt),+monthStart(offsetMonth(month,1))-1);
    await checkpoint(state);
    const seen=new Set(state.after ? [state.after] : []);
    let pages=0;
    while (pages<pageBudget) {
        let page;
        try {
            const fields=fieldsFor(username,state.after,state.ranged ? Math.floor(start/1000)-1 : null,Math.ceil(end/1000)+1);
            page=parsePage(await read(fields));
        } catch (error) {
            // A deleted cursor, or a Graph version that rejects nested time filters,
            // must not turn a partial scan into an empty completed one.
            if (error.metaCode!==100 || (!state.after && !state.ranged)) throw error;
            state={...state,after:'',skipped:0,ranged:state.after ? state.ranged : false};
            await checkpoint(state);
            if (pages || seen.has('restart')) return state;
            seen.add('restart');
            continue;
        }
        pages++;
        const inPeriod=page.posts.filter(p=>+p.timestamp>=start && +p.timestamp<=end);
        await archive(inPeriod);
        const head=!state.after ? state : null;
        const repeated=page.after && (page.after===state.after || seen.has(page.after));
        if (repeated) {
            state={...state,after:'',pending:true};
            await checkpoint(state);
            throw new Error('Meta повторила страницу публикаций. Проверка будет продолжена.');
        }
        const finished=!page.after;
        const skipped=(state.skipped || 0)+page.skipped;
        state={...state,after:page.after,pending:!finished,skipped,
            checkedAt:finished ? (skipped ? null : state.startedAt) : state.checkedAt};
        // Publication coverage is independent of the optional dealer preview.
        // Persist the successfully archived page before attempting the preview.
        await checkpoint(state,{pageSaved:true});
        if(head&&onHead)try {await onHead(page,head);}catch(error){if(onPreviewError)onPreviewError(error);}
        if (finished) break;
        seen.add(page.after);
    }
    return state;
}
function retryInfo(error,previousAttempts=0){
    const code=Number.isInteger(error?.metaCode)?error.metaCode:null;
    const status=Number.isInteger(error?.status)?error.status:null;
    const attempts=Math.min(20,Math.max(0,Number(previousAttempts)||0)+1);
    let issue='retry',reason='temporary',delayMs=[2,5,15,30,60][Math.min(attempts-1,4)]*60000;
    if(code===190||error?.reauthorize){issue='auth';reason='authorization';delayMs=3600000;}
    else if([4,17,32,613,80002].includes(code)||status===429){
        issue='rate';reason='rate_limit';delayMs=Math.min(86400000,Math.max(3600000,error.retryDelayMs||0));
    }else if([10,100,200].includes(code)||status===422){issue='profile';reason='profile_or_permission';delayMs=6*3600000;}
    else if(error?.name==='AbortError'||error?.name==='TimeoutError'){reason='timeout';}
    else if(error?.reason==='invalid_json'||error?.reason==='empty_response'){reason=error.reason;}
    else if(status>=500){reason='upstream';}
    else if(code){reason='meta_error';}
    return {issue,reason,attempts,code,status,delayMs};
}
function mergePreview(previous,fresh,limit=PREVIEW_SIZE){
    const byId=new Map();
    for(const post of [...(previous||[]),...(fresh||[])]){
        if(post?.id&&Number.isFinite(+new Date(post.timestamp)))byId.set(String(post.id),post);
    }
    return [...byId.values()].sort((a,b)=>+new Date(b.timestamp)-+new Date(a.timestamp)).slice(0,limit);
}
module.exports={brandInCaption,cdnUrl,mediaInputs,fieldsFor,mediaReader,parsePage,scanPeriod,localMonth,monthStart,offsetMonth,PREVIEW_SIZE,retryInfo,mergePreview};
