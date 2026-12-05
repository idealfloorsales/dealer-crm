'use strict';

const {brandInCaption,cdnUrl} = require('./instagram-feed');
const VISUAL_REVISION=2;
const FRAME_STEP=0.5;
const FRAME_BATCH=6;
const MULTI_FRAME_BATCH=18;
const {createHash}=require('node:crypto');
const {createLogoMatcher,readCompetitorPrint,mergeEvidence}=require('./instagram-competitor-vision');
const {collector}=require('./instagram-gemini');

async function download(value, maxBytes) {
    let url = cdnUrl(value);
    const timeout = AbortSignal.timeout(14000);
    for (let hop=0; url && hop<4; hop++) {
        const res = await fetch(url, {redirect:'manual',signal:timeout});
        if ([301,302,303,307,308].includes(res.status)) {
            await res.body?.cancel();
            url = cdnUrl(new URL(res.headers.get('location') || '',url).href);
            continue;
        }
        if (!res.ok || !res.body || Number(res.headers.get('content-length'))>maxBytes) {
            await res.body?.cancel();
            throw Error('media unavailable');
        }
        let size=0;
        const chunks=[];
        for await (const chunk of res.body) {
            size+=chunk.length;
            if (size>maxBytes) throw Error('media too large');
            chunks.push(chunk);
        }
        return Buffer.concat(chunks,size);
    }
    throw Error('media unavailable');
}

const skuChars = value => value.toUpperCase().replace(/[‐‑‒–—−]/g,'-').replace(/[-._ ]/g,'');
function skuIndex(codes) {
    const byKey = new Map();
    for (const sku of new Set(codes)) {
        if (!/^[a-z\d._ -]+$/i.test(sku) || !/[a-z]/i.test(sku) || !/\d/.test(sku)) continue;
        const key=skuChars(sku);
        if (key.length>=5) byKey.set(key,byKey.has(key) ? null : sku);
    }
    return byKey;
}

function readPrint(blocks, codes) {
    for (const block of blocks || []) for (const paragraph of block.paragraphs || []) for (const line of paragraph.lines || []) {
        const words=line.words || [];
        for (let i=0;i<words.length;i++) {
            let phrase='';
            for (let j=i;j<Math.min(i+3,words.length);j++) {
                if (!Number.isFinite(words[j].confidence) || words[j].confidence<78) break;
                phrase+=(phrase?' ':'')+words[j].text.trim();
                const label=phrase.replace(/^[#(@«"']+|[).,»"':;]+$/g,'');
                const code=codes.get(skuChars(label));
                if (code) return {method:'sku',sku:code};
                const brandSpelling=/^(?:ideal[ ._-]*floor|идеал[ ._-]*фло{1,2}р)$/iu.test(label);
                if (brandInCaption(label) && (/^@?ideal?floor\.kz$/i.test(label) ||
                    (brandSpelling && (words.length===j-i+1 || /^(?:Ideal|IDEAL|Идеал|ИДЕАЛ)/u.test(label))))) {
                    return {method:'lettering'};
                }
            }
        }
    }
    return null;
}

// The media processor lives in a short-lived child so OCR and video decoding
// release their native/WASM heaps after each post.
async function inspector(codes,competitors=[],logoCacheFile) {
    const sharp = require('sharp');
    const {matchesLogo} = require('./instagram-logo');
    const {createWorker,PSM} = require('tesseract.js');
    const path = require('node:path');
    const skus=skuIndex(codes);
    let ocr,logoMatcher;
    sharp.cache(false); sharp.concurrency(1);
    return {
        async inspect(buffer,{text=true,multi=false,ownNeeded=true,foundIds=[]}={}) {
            const {data,info}=await sharp(buffer,{limitInputPixels:30e6,failOn:'error'}).rotate()
                .flatten({background:'#fff'}).resize({width:960,height:960,fit:'inside'}).greyscale()
                .raw().toBuffer({resolveWithObject:true});
            let own=null;
            const raw={width:info.width,height:info.height,channels:1};
            if(ownNeeded){
                if(await matchesLogo(data,info.width,info.height))own={method:'logo'};
                if(!own)for (const [size,angle] of [[470,0],[960,-12],[960,12]]) {
                    const view=await sharp(data,{raw}).rotate(angle,{background:'#aaa'}).resize({width:size,height:size,fit:'inside'})
                        .greyscale().raw().toBuffer({resolveWithObject:true});
                    if(await matchesLogo(view.data,view.info.width,view.info.height)){own={method:'logo'};break;}
                }
            }
            if(own&&!multi)return own;
            let rivals=[];
            if(multi&&competitors.length){
                if(!logoMatcher)logoMatcher=await createLogoMatcher(competitors,logoCacheFile);
                rivals=logoMatcher.match(data,info.width,info.height,new Set(foundIds),Boolean(own)||!ownNeeded);
            }
            if(!text)return multi?{own,rivals}:own;
            try{
            if (!ocr) {
                ocr=await createWorker('eng',1,{langPath:path.join(path.dirname(require.resolve('@tesseract.js-data/eng')),'4.0.0_best_int'),
                    cacheMethod:'none',errorHandler:()=>{}});
                await ocr.setParameters({tessedit_pageseg_mode:PSM.SPARSE_TEXT,user_defined_dpi:'150'});
            }
            const png=await sharp(data,{raw}).normalize().png().toBuffer();
            const {data:output}=await ocr.recognize(png,{}, {blocks:true,text:false});
            if(ownNeeded&&!own)own=readPrint(output.blocks,skus);
            if(multi)return {own,rivals:mergeEvidence(rivals,readCompetitorPrint(output.blocks,competitors))};
            return own;
            }catch(error){if(multi)return {own,rivals,incomplete:true};throw error;}
        },
        async close() { if (ocr) await ocr.terminate(); }
    };
}

async function* frames(bytes, directory, {nextFrame=0,frameBudget=FRAME_BATCH,representative=false}={}) {
    const {execFile} = require('node:child_process');
    const {promisify} = require('node:util');
    const {writeFile,unlink} = require('node:fs/promises');
    const path = require('node:path');
    const run=promisify(execFile), file=path.join(directory,'video.mp4');
    const input=['-protocol_whitelist','file,pipe','-max_alloc','67108864','-f','mov'];
    await writeFile(file,bytes,{mode:0o600});
    try {
        const {stdout:metadata}=await run('ffprobe',['-v','error',...input,'-select_streams','v:0',
            '-show_entries','format=duration:stream=avg_frame_rate,duration','-of','json',file],{timeout:4500,maxBuffer:16384});
        const info=JSON.parse(metadata);
        const duration=Number(info.format?.duration);
        if (!Number.isFinite(duration) || duration<=0) throw Error('unknown duration');
        const [n,d]=String(info.streams?.[0]?.avg_frame_rate || '').split('/').map(Number);
        // Container duration may include a longer audio tail. Seeking past the
        // final video timestamp produces no frame, especially in 1fps stories.
        const videoDuration=Number(info.streams?.[0]?.duration);
        const clipDuration=Number.isFinite(videoDuration)&&videoDuration>0?Math.min(duration,videoDuration):duration;
        const margin=n>0&&d>0?Math.max(d/n,representative?0.25:0):0.25;
        const last=Math.max(0,clipDuration-margin);
        const frameCount=Math.ceil(last/FRAME_STEP)+1;
        const start=Number.isSafeInteger(nextFrame) && nextFrame>=0 ? nextFrame : 0;
        const stop=Math.min(frameCount,start+frameBudget);
        const indices=representative?Array.from({length:6},(_,i)=>i):Array.from({length:stop-start},(_,i)=>start+i);
        for (const index of indices) {
            const time=(representative?last*index/5:Math.min(index*FRAME_STEP,last)).toFixed(3);
            const {stdout}=await run('ffmpeg',['-nostdin','-loglevel','error',...input,'-threads','1','-ss',time,'-i',file,'-map','0:v:0',
                '-vf','scale=w=800:h=800:force_original_aspect_ratio=decrease','-frames:v','1',
                '-threads','1','-c:v','png','-f','image2pipe','pipe:1'],{encoding:'buffer',timeout:6000,maxBuffer:3*1024*1024});
            if (!stdout.length) throw Error('frame unavailable');
            yield {buffer:stdout,seconds:Number(time),nextFrame:index+1,complete:representative?index===5:index+1===frameCount};
        }
    } finally { await unlink(file).catch(()=>{}); }
}

async function analyze(input, inspect, directory, get=download, sample=frames, checkpoint=()=>{},frameBudget=FRAME_BATCH) {
    let examined=input.examined ? 1 : 0, incomplete=Boolean(input.incomplete);
    const started=Date.now();
    for (const [index,asset] of input.assets.entries()) {
        let progress=asset.progress?.revision===VISUAL_REVISION ? {...asset.progress} : {revision:VISUAL_REVISION,nextFrame:0,textAt:-2};
        const remaining=()=>({assets:[{...asset,progress},...input.assets.slice(index+1)],incomplete,examined:Boolean(examined)});
        // A marked cover can establish a match without decoding the clip.
        const still=asset.video ? (!progress.coverChecked && asset.thumbnail) : asset.url || asset.thumbnail;
        if(still) {
            try {
                const found=await inspect(await get(still,8*1024*1024),{source:asset.video?'cover':'photo',slide:asset.slide});examined++;
                if(found) return {status:'matched',...found,source:asset.video ? 'cover' : 'photo',slide:asset.slide};
            } catch (_) {incomplete=true;}
            progress.coverChecked=true;
        }
        if(asset.video && asset.url) {
            let lastFrame;
            try {
                const bytes=await get(asset.url,24*1024*1024);
                for await(const frame of sample(bytes,directory,{nextFrame:progress.nextFrame,frameBudget})) {
                    // Logo matching runs on every sampled frame. OCR also runs regularly
                    // across the full duration, keeping each worker's CPU use bounded.
                    const text=frame.seconds-progress.textAt>=2 || frame.complete===true;
                    const found=await inspect(frame.buffer,{text,source:'frame',slide:asset.slide,seconds:frame.seconds});examined++;
                    if(found) return {status:'matched',...found,source:'frame',seconds:frame.seconds,slide:asset.slide};
                    if(text) progress.textAt=frame.seconds;
                    if(Number.isSafeInteger(frame.nextFrame)) {
                        progress.nextFrame=frame.nextFrame;
                        checkpoint(remaining());
                    }
                    lastFrame=frame;
                    if(frame.complete===false && Date.now()-started>=45000) return {status:'continuing',remaining:remaining()};
                }
                if(lastFrame?.complete===false) return {status:'continuing',remaining:remaining()};
            } catch (_) {incomplete=true;}
        } else if(asset.video) incomplete=true;
    }
    return {status:!examined ? 'unavailable' : incomplete ? 'partial' : 'no_match'};
}

// Cache only byte-identical frames with identical recognition settings.
// A bounded per-child cache retains no media and cannot skip changed images.
function memoInspect(inspect){
    const cache=new Map();
    return async(buffer,options={})=>{
        if(!Buffer.isBuffer(buffer))return inspect(buffer,options);
        const key=createHash('sha256').update(buffer).digest('hex')+':'+JSON.stringify([options.text!==false,Boolean(options.multi),options.ownNeeded!==false,[...(options.foundIds||[])].sort()]);
        if(cache.has(key))return cache.get(key);
        const result=await inspect(buffer,options);
        if(!result?.incomplete){cache.set(key,result);if(cache.size>4)cache.delete(cache.keys().next().value);}
        return result;
    };
}
// Continue after an own-brand match; preserve all evidence in checkpoints.
async function analyzeMulti(input,inspect,directory,get=download,sample=frames,checkpoint=()=>{}){
    let ownEvidence=input.ownEvidence||null,matches=input.competitorMatches||[],scanIncomplete=Boolean(input.incomplete);
    const evidence=()=>({ownEvidence,competitorMatches:matches});
    const outcome=await analyze(input,async(buffer,options={})=>{
        const {source,slide,seconds}=options;
        const found=await inspect(buffer,{...options,multi:true,ownNeeded:!input.skipOwn&&!ownEvidence,foundIds:matches.map(m=>m.brandId)});
        if(found?.incomplete)scanIncomplete=true;
        if(found?.own&&!ownEvidence)ownEvidence={status:'matched',...found.own,source,slide,seconds};
        matches=mergeEvidence(matches,(found?.rivals||[]).map(r=>({...r,source,slide,seconds})));
        return null;
    },directory,get,sample,next=>checkpoint({...next,incomplete:Boolean(next.incomplete||scanIncomplete),...evidence(),multiRevision:input.multiRevision,skipOwn:input.skipOwn}),MULTI_FRAME_BATCH);
    return {...outcome,status:scanIncomplete&&outcome.status==='no_match'?'partial':outcome.status,...evidence(),...(outcome.remaining?{remaining:{...outcome.remaining,incomplete:Boolean(outcome.remaining.incomplete||scanIncomplete),...evidence(),multiRevision:input.multiRevision,skipOwn:input.skipOwn}}:{})};
}
async function archivedDownload(value,maxBytes,files,directory){
    const file=files?.[value];
    if(!file)return download(value,maxBytes);
    const path=require('node:path'),fs=require('node:fs/promises');
    if(!/^crm-archive:[a-f0-9]{64}$/.test(value)||path.dirname(file)!==directory||!/^archive-[a-f0-9]{64}\.bin$/.test(path.basename(file)))throw Error('invalid archive');
    if((await fs.stat(file)).size>maxBytes)throw Error('media too large');
    return fs.readFile(file);
}
if (require.main===module) process.once('message',async ({input,codes,directory,competitors=[],logoCacheFile,archiveFiles={}})=>{
    let recognizer;
    let result={status:'unavailable'};
    try {
        if(input.sampleOnly){
            const review=collector(true,6);
            for(const asset of input.assets||[]){
                const buffer=await archivedDownload(asset.url||asset.thumbnail,asset.video?24*1024*1024:8*1024*1024,archiveFiles,directory);
                if(asset.video){
                    for await(const frame of frames(buffer,directory,{representative:true}))await review.capture(frame.buffer,{source:'frame',slide:asset.slide,seconds:frame.seconds});
                }else await review.capture(buffer,{source:'photo',slide:asset.slide});
            }
            result={status:'sampled',geminiSamples:review.samples};
            return;
        }
        recognizer=await inspector(codes,competitors,logoCacheFile);
        const scan=competitors.length?analyzeMulti:analyze;
        const review=collector(input.wantGeminiSample===true);
        const recognize=memoInspect((buffer,meta)=>recognizer.inspect(buffer,meta));
        const inspect=async(buffer,meta)=>{
            await review.capture(buffer,meta);
            return recognize(buffer,meta);
        };
        result=await scan(input,inspect,directory,(value,max)=>archivedDownload(value,max,archiveFiles,directory),frames,remaining=>process.send({type:'checkpoint',remaining}));
        if(review.samples.length)result.geminiSamples=review.samples;
    } finally {
        await recognizer?.close();
        process.send({type:'result',result},()=>process.disconnect());
    }
});
module.exports={analyze,analyzeMulti,inspector,readPrint,skuIndex,frames,memoInspect,VISUAL_REVISION,FRAME_STEP,MULTI_FRAME_BATCH,download,archivedDownload};
