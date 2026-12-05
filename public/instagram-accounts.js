'use strict';

(function () {
    function handle(value) {
        let raw = String(value || '').trim();
        if (/^(?:www\.)?instagram\.com\//i.test(raw)) raw = 'https://' + raw;
        if (/^https?:\/\//i.test(raw)) {
            let url;
            try { url = new URL(raw); } catch { return ''; }
            if (!/^(?:www\.|m\.)?instagram\.com$/i.test(url.hostname)) return '';
            const parts = url.pathname.split('/').filter(Boolean);
            if (parts.length !== 1) return '';
            raw = parts[0];
        }
        raw = raw.replace(/^@/, '').toLowerCase();
        if (['reel','reels','stories','p','explore','accounts','direct'].includes(raw)) return '';
        return /^[a-z0-9._]{1,30}$/.test(raw) ? raw : '';
    }

    function handles(dealer) {
        return [...new Set([dealer.instagram, ...(dealer.instagram_extra || [])].map(handle).filter(Boolean))];
    }

    function credits(posts) {
        return new Set(posts.filter(p => p.ideal).map(p => p.username + '/' + p.day)).size;
    }
    const formatOf=post=>post.kind==='story'?'story':/\/reels?\//i.test(post.url||'')?'reel':'post';
    function matchesPresence(posts,key){
        const own=posts.some(p=>p.ideal),rivals=posts.some(p=>p.brands?.length);
        switch(key){
            case 'published':return posts.length>0;
            case 'own':return own;
            case 'rivals':return rivals;
            case 'both':return own&&rivals;
            case 'queued':return posts.some(p=>p.visual?.status==='queued'||p.competitorStatus==='queued'||p.geminiReview?.status==='queued'||p.archive?.state==='queued');
            case 'archive-issue':return posts.some(p=>p.kind==='story'&&(!p.archive||['retry','partial'].includes(p.archive.state)));
            case 'archived':return posts.some(p=>p.kind==='story'&&p.archive?.files?.length);
            default:return true;
        }
    }

    function audit(rows,month,stories={}) {
        const accounts=new Map(),posts=new Map(),storyAccounts=new Set(),storyVerified=new Set(),storyUnavailable=new Set();
        let linked=0;
        for(const row of rows) {
            if(row.usernames?.length) linked++;
            for(const username of row.usernames || []) if(!accounts.has(username)) accounts.set(username,{username,checked:false});
            for(const account of row.coverage?.accounts || []) accounts.set(account.username,account);
            for(const post of row.posts || []) if(post.day.startsWith(month)) posts.set(post.username+'/'+post.id,post);
        }
        for(const account of stories.accounts || []) if(accounts.has(account.username)) {
            storyAccounts.add(account.username);
            if(['received','no_active_stories'].includes(account.status))storyVerified.add(account.username);else storyUnavailable.add(account.username);
        }
        const byType={post:{received:0,matched:0,queued:0,unavailable:0},reel:{received:0,matched:0,queued:0,unavailable:0},story:{received:0,matched:0,queued:0,unavailable:0}};
        let visualMatched=0,textMatched=0,manualMatched=0,aiMatched=0,noMatch=0;
        for(const post of posts.values()) {
            const type=post.kind==='story' ? 'story' : /\/reels?\//i.test(post.url || '') ? 'reel' : 'post';
            const count=byType[type];count.received++;
            if(post.ideal) {count.matched++;if(post.manualConfirmed) manualMatched++;else if(post.autoRecognized)aiMatched++;else if(post.visual?.status==='matched') visualMatched++;else textMatched++;}
            else if(post.manuallyRejected)noMatch++;
            else if(!post.visual || post.visual.status==='queued') count.queued++;
            else if(['partial','unavailable'].includes(post.visual.status)) count.unavailable++;
            else if(post.visual.status==='no_match') noMatch++;
        }
        const scanned=[...accounts.values()];
        return {dealers:rows.length,linked,accounts:accounts.size,feedChecked:scanned.filter(a=>a.checked).length,
            feedPending:scanned.filter(a=>a.pending).length,feedRetry:scanned.filter(a=>a.issue==='retry').length,feedAuth:scanned.filter(a=>a.issue==='auth').length,feedRateLimited:scanned.filter(a=>a.issue==='rate').length,
            feedUnavailable:scanned.filter(a=>a.issue==='profile').length,storiesTouched:storyAccounts.size,storiesVerified:storyVerified.size,storiesUnavailable:storyUnavailable.size,
            received:posts.size,matched:[...posts.values()].filter(p=>p.ideal).length,credits:credits([...posts.values()]),
            visualMatched,textMatched,manualMatched,aiMatched,noMatch,byType};
    }

    function visualLabel(v) {
        if(v?.status==='queued' && Number.isFinite(v.checkedThrough)) {
            const time=Math.floor(v.checkedThrough);
            return 'Проверяются кадры · пройдено '+Math.floor(time/60)+':'+String(time%60).padStart(2,'0');
        }
        if (v?.status==='matched') {
            const mark={logo:'Фирменный логотип',lettering:'Надпись IDEAL FLOOR',sku:'Артикул из матрицы'}[v.method];
            let where=v.source==='frame' ? 'кадр видео' : v.source==='cover' ? 'обложка видео' : 'фото';
            if (v.source==='frame' && Number.isFinite(v.seconds)) {
                const time=Math.round(v.seconds);
                where+=' '+Math.floor(time/60)+':'+String(time%60).padStart(2,'0');
            }
            return [mark,where,v.slide ? 'слайд '+v.slide : ''].filter(Boolean).join(' · ');
        }
        return {queued:'Фото и видео в очереди',partial:'Проверена только доступная часть',unavailable:'Изображение недоступно для проверки',
            no_match:'На проверенных фото и кадрах бренд не распознан'}[v?.status] || 'Фото и видео ещё не проверены';
    }

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = {handle, handles, credits, visualLabel, audit,formatOf,matchesPresence};
        return;
    }
    function addField(box, value) {
        const row = document.createElement('div');
        row.className = 'input-group mt-2';
        const input = document.createElement('input');
        input.className = 'form-control';
        input.placeholder = '@username';
        input.setAttribute('aria-label','Дополнительная страница Instagram');
        input.value = value;
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'btn btn-outline-secondary';
        remove.textContent = '×';
        remove.setAttribute('aria-label','Убрать страницу Instagram');
        remove.onclick = () => row.remove();
        row.append(input, remove);
        box.append(row);
        return input;
    }
    function fields(id) {
        const input = document.getElementById(id);
        let box = document.getElementById(id + '-extra');
        if (!box) {
            box = document.createElement('div');
            box.id = id + '-extra';
            const add = document.createElement('button');
            add.type = 'button';
            add.textContent = '+ Instagram';
            add.className = 'btn btn-sm btn-outline-secondary mt-2';
            add.onclick = () => addField(box,'').focus();
            input.after(box,add);
            input.form?.addEventListener('reset', () => box.replaceChildren());
        }
        return box;
    }
    function fill(id, dealer) {
        const box = fields(id);
        document.getElementById(id).value = dealer.instagram || '';
        box.replaceChildren();
        for (const value of dealer.instagram_extra || []) addField(box,value);
    }
    function values(id) {
        const inputs = [document.getElementById(id), ...fields(id).querySelectorAll('input')];
        const raw = inputs.map(input=>input.value.trim()).filter(Boolean);
        return {instagram:raw[0] || '',instagram_extra:raw.slice(1)};
    }
    window.InstagramAccounts = {handle,handles,credits,visualLabel,audit,fill,values,formatOf,matchesPresence};
    document.addEventListener('DOMContentLoaded',()=>{
        for (const id of ['instagram','edit_instagram']) if (document.getElementById(id)) fields(id);
    });
})();
