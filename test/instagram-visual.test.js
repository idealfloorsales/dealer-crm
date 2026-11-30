'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const os=require('node:os');
const fs=require('node:fs/promises');
const {execFile}=require('node:child_process');
const run=require('node:util').promisify(execFile);
const sharp=require('sharp');
const {mediaReader,fieldsFor,monthStart,cdnUrl,mediaInputs}=require('../server/instagram-feed');
const {analyze,inspector,readPrint,skuIndex}=require('../server/instagram-visual');
const {classify,productDirectory}=require('../server/instagram-report');
const {checkBatch}=require('../server/instagram-visual-queue');
const {credits}=require('../public/instagram-accounts');
const ink=path.join(__dirname,'../public/logo.png');
const url='https://scontent.cdninstagram.com/media.jpg';
const label=text=>sharp(Buffer.from('<svg width="800" height="420" xmlns="http://www.w3.org/2000/svg"><rect width="100%" height="100%" fill="#ccab82"/><text x="60" y="210" font-family="DejaVu Sans" font-size="64" fill="#161412">'+text+'</text></svg>')).png().toBuffer();

test('a missing media permission preserves pagination and captions',async()=>{
    const requests=[];
    const read=mediaReader(async fields=>{
        requests.push(fields);
        if (fields.includes('children') || fields.includes('media_url')) throw Object.assign(Error('field'),{metaCode:100});
        return {ok:true};
    });
    const base=fieldsFor('dealer','cursor',1,2);
    assert.deepEqual(await read(base),{ok:true});
    assert.equal(requests.length,3);
    assert.ok(requests[0].includes('.after(cursor)'));
    assert.equal(requests.at(-1),base);
    await read(base);
    assert.equal(requests.length,4);
    await assert.rejects(mediaReader(async()=>{throw Object.assign(Error('rate'),{metaCode:4});})(base),/rate/);
    assert.equal(monthStart('2026-11').toISOString(),'2026-10-31T19:00:00.000Z');
    assert.equal(monthStart('2023-11').toISOString(),'2023-10-31T18:00:00.000Z');
});

test('checks every available slide, distinguishes inaccessible video and protects signed URLs',async()=>{
    const input=mediaInputs({media_type:'CAROUSEL_ALBUM',children:{data:[
        {media_type:'IMAGE',media_url:url},{media_type:'IMAGE',media_url:url+'2'}]}});
    const get=async u=>u;
    assert.deepEqual(await analyze(input,async data=>data===url+'2' ? {method:'logo'} : null,'',get),
        {status:'matched',source:'photo',method:'logo',slide:2});
    const cover=mediaInputs({media_type:'VIDEO',thumbnail_url:url});
    assert.deepEqual(await analyze(cover,async()=>null,'',get),{status:'partial'});
    assert.deepEqual(await analyze(cover,async()=>({method:'logo'}),'',get),{status:'matched',method:'logo',source:'cover',slide:0});
    assert.deepEqual(await analyze(mediaInputs({media_type:'IMAGE'}),async()=>null,'',get),{status:'unavailable'});
    assert.equal(cdnUrl('https://fbcdn.net.example.com/x'),'');
    assert.equal(cdnUrl('http://scontent.cdninstagram.com/x'),'');
    assert.equal(cdnUrl('https://a.fbcdn.net@other.test/x'),'');
});

test('a visual SKU or brand-only mark earns one credit per account and day with no description',()=>{
    const list=[['first','logo'],['first','sku'],['second','lettering']].map(([username,method],i)=>({
        username,id:String(i),timestamp:'2026-11-07T04:00:00Z',caption:'',
        visual:{status:'matched',method,source:'frame',sku:method==='sku' ? '8EH34-711' : undefined}
    }));
    list.push({username:'second',id:'x',timestamp:'2026-11-08T04:00:00Z',visual:{status:'partial'}});
    const products=productDirectory([{sku:'8EH34-711',name:'Дуб Миндаль'}]);
    const rows=classify(list,products,[]);
    assert.deepEqual(rows.map(p=>p.skus),[[],['8EH34-711'],[],[]]);
    assert.equal(credits(rows),2);
    const hidden=classify(list,products,[],false);
    assert.equal(credits(hidden),2);
    assert.ok(!JSON.stringify(hidden).includes('8EH34-711'));
    const blocks=text=>[{paragraphs:[{lines:[{words:text.split(' ').map(t=>({text:t,confidence:94}))}]}]}];
    assert.equal(readPrint(blocks('the ideal floor for you'),new Map()),null);
    assert.equal(readPrint(blocks('AB-1234'),skuIndex(['AB1234','AB-1234'])),null);
});

test('a slow or missing slide does not prevent checking the rest of the album',async()=>{
    const assets=Array.from({length:6},(_,i)=>({url,video:i===3,slide:i+1}));
    const first=await checkBatch({assets},[],async()=>({status:'no_match'}));
    assert.deepEqual(first.remaining.assets.map(a=>a.slide),[4,5,6]);
    const next=await checkBatch(first.remaining,[],async()=>{throw Error('expired');});
    assert.deepEqual(next.remaining.assets.map(a=>a.slide),[5,6]);
    assert.deepEqual((await checkBatch(next.remaining,[],async()=>({status:'no_match'}))).result,{status:'partial'});
    const found={status:'matched',source:'photo',slide:6,method:'logo'};
    assert.deepEqual((await checkBatch(next.remaining,[],async()=>found)).result,found);
});

test('recognizes the official logo in a photograph and reads a carton SKU; unrelated branding earns nothing',async()=>{
    const worker=await inspector(['8EH34-711','RWN-37']);
    try {
        const logo=await sharp(ink).resize(270).rotate(8,{background:'#ffffff00'}).png().toBuffer();
        const photo=await sharp({create:{width:900,height:600,channels:3,background:'#c4a179'}})
            .composite([{input:logo,left:430,top:280}]).jpeg({quality:77}).toBuffer();
        assert.deepEqual(await worker.inspect(photo),{method:'logo'});
        assert.deepEqual(await worker.inspect(await label('8EH34-711')),{method:'sku',sku:'8EH34-711'});
        assert.deepEqual(await worker.inspect(await label('RWN-37')),{method:'sku',sku:'RWN-37'});
        assert.deepEqual(await worker.inspect(await label('IDEAL FLOOR')),{method:'lettering'});
        assert.equal(await worker.inspect(await label('TRIUMPH')),null);
        const cropped=await sharp(ink).extract({left:0,top:0,width:745,height:196}).resize(260).png().toBuffer();
        const other=await sharp({create:{width:900,height:600,channels:3,background:'#c4a179'}})
            .composite([{input:cropped,left:430,top:280}]).jpeg().toBuffer();
        assert.equal(await worker.inspect(other),null);
    } finally { await worker.close(); }
});

test('finds the logo inside a reel with a blank cover and removes its temporary video',async t=>{
    try { await run('ffmpeg',['-version']); await run('ffprobe',['-version']); }
    catch (_) { t.skip('ffmpeg and ffprobe are required for video');return; }
    const dir=await fs.mkdtemp(path.join(os.tmpdir(),'ig-video-test-'));
    const worker=await inspector([]);
    try {
        const scene=await sharp(ink).resize(340).png().toBuffer();
        for (let i=0;i<5;i++) {
            let frame=sharp({create:{width:640,height:420,channels:3,background:'#c6af98'}});
            if (i===3) frame=frame.composite([{input:scene,left:120,top:170}]);
            await frame.png().toFile(path.join(dir,'frame'+i+'.png'));
        }
        const clip=path.join(dir,'source.mp4');
        await run('ffmpeg',['-loglevel','error','-framerate','1','-i',path.join(dir,'frame%d.png'),
            '-threads','1','-c:v','libx264','-pix_fmt','yuv420p',clip],{timeout:15000});
        const cover=await fs.readFile(path.join(dir,'frame0.png'));
        const result=await analyze(mediaInputs({media_type:'VIDEO',media_url:url,thumbnail_url:url+'cover'}),
            worker.inspect,dir,async value=>value===url ? fs.readFile(clip) : cover);
        assert.deepEqual(result,{status:'matched',method:'logo',source:'frame',seconds:2.5,slide:0});
        assert.equal((await fs.readdir(dir)).includes('video.mp4'),false);
    } finally {await worker.close();await fs.rm(dir,{recursive:true,force:true});}
});

test('video chunks preserve their frame cursor and incomplete state until the last frame',async()=>{
    const asset={url,video:true,slide:0};
    const progress={revision:2,nextFrame:6,textAt:2};
    const first=await checkBatch({assets:[asset,{url,video:false,slide:2}],incomplete:true},[],async()=>({status:'continuing',remaining:{assets:[{...asset,progress}],incomplete:false,examined:true}}));
    assert.deepEqual(first.remaining.assets[0].progress,progress);
    assert.equal(first.remaining.assets.length,2);assert.equal(first.remaining.incomplete,true);
    const second=await checkBatch(first.remaining,[],async input=>{
        assert.equal(input.assets[0].progress.nextFrame,6);
        return {status:'no_match'};
    });
    assert.equal(second.remaining.assets[0].slide,2);
    assert.deepEqual((await checkBatch(second.remaining,[],async()=>({status:'no_match'}))).result,{status:'partial'});
});

test('a brief logo between the old five sample points is found after resuming later chunks',async t=>{
    try {await run('ffmpeg',['-version']);await run('ffprobe',['-version']);}
    catch (_) {t.skip('ffmpeg and ffprobe are required for video');return;}
    const dir=await fs.mkdtemp(path.join(os.tmpdir(),'ig-video-resume-'));
    const worker=await inspector([]);
    try {
        const logo=await sharp(ink).resize(300).png().toBuffer();
        const blank=await sharp({create:{width:640,height:420,channels:3,background:'#c6af98'}}).png().toBuffer();
        const marked=await sharp(blank).composite([{input:logo,left:140,top:170}]).png().toBuffer();
        for(let i=0;i<48;i++) await fs.writeFile(path.join(dir,'shot'+String(i).padStart(2,'0')+'.png'),i===42 ? marked : blank);
        const clip=path.join(dir,'source.mp4');
        await run('ffmpeg',['-loglevel','error','-framerate','4','-i',path.join(dir,'shot%02d.png'),'-threads','1','-c:v','libx264','-pix_fmt','yuv420p',clip],{timeout:15000});
        const bytes=await fs.readFile(clip),get=async()=>bytes;
        let input={assets:[{url,video:true,slide:0}]},result,passes=0;
        do {
            const outcome=await checkBatch(input,[],next=>analyze(next,worker.inspect,dir,get));
            passes++;
            if(outcome.result) result=outcome.result;
            else {
                assert.equal(outcome.remaining.assets[0].progress.nextFrame,passes*6);
                assert.equal(outcome.remaining.examined,true);
                input=JSON.parse(JSON.stringify(outcome.remaining));
            }
            assert.ok(passes<=5);
        } while(!result);
        assert.equal(passes,4);
        assert.deepEqual(result,{status:'matched',method:'logo',source:'frame',seconds:10.5,slide:0});
        assert.equal((await fs.readdir(dir)).includes('video.mp4'),false);
    } finally {await worker.close();await fs.rm(dir,{recursive:true,force:true});}
});
