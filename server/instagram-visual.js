'use strict';

const {brandInCaption,cdnUrl} = require('./instagram-feed');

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
async function inspector(codes) {
    const sharp = require('sharp');
    const {matchesLogo} = require('./instagram-logo');
    const {createWorker,PSM} = require('tesseract.js');
    const path = require('node:path');
    const skus=skuIndex(codes);
    let ocr;
    sharp.cache(false); sharp.concurrency(1);
    return {
        async inspect(buffer) {
            const {data,info}=await sharp(buffer,{limitInputPixels:30e6,failOn:'error'}).rotate()
                .flatten({background:'#fff'}).resize({width:960,height:960,fit:'inside'}).greyscale()
                .raw().toBuffer({resolveWithObject:true});
            if (await matchesLogo(data,info.width,info.height)) return {method:'logo'};
            const raw={width:info.width,height:info.height,channels:1};
            for (const [size,angle] of [[470,0],[960,-12],[960,12]]) {
                const view=await sharp(data,{raw}).rotate(angle,{background:'#aaa'}).resize({width:size,height:size,fit:'inside'})
                    .greyscale().raw().toBuffer({resolveWithObject:true});
                if (await matchesLogo(view.data,view.info.width,view.info.height)) return {method:'logo'};
            }
            if (!ocr) {
                ocr=await createWorker('eng',1,{langPath:path.join(path.dirname(require.resolve('@tesseract.js-data/eng')),'4.0.0_best_int'),
                    cacheMethod:'none',errorHandler:()=>{}});
                await ocr.setParameters({tessedit_pageseg_mode:PSM.SPARSE_TEXT,user_defined_dpi:'150'});
            }
            const png=await sharp(data,{raw}).normalize().png().toBuffer();
            const {data:output}=await ocr.recognize(png,{}, {blocks:true,text:false});
            return readPrint(output.blocks,skus);
        },
        async close() { if (ocr) await ocr.terminate(); }
    };
}

async function* frames(bytes, directory) {
    const {execFile} = require('node:child_process');
    const {promisify} = require('node:util');
    const {writeFile,unlink} = require('node:fs/promises');
    const path = require('node:path');
    const run=promisify(execFile), file=path.join(directory,'video.mp4');
    const input=['-protocol_whitelist','file,pipe','-max_alloc','67108864','-f','mov'];
    await writeFile(file,bytes,{mode:0o600});
    try {
        const {stdout:metadata}=await run('ffprobe',['-v','error',...input,'-select_streams','v:0',
            '-show_entries','format=duration:stream=avg_frame_rate','-of','json',file],{timeout:4500,maxBuffer:16384});
        const info=JSON.parse(metadata);
        const duration=Number(info.format?.duration);
        if (!Number.isFinite(duration) || duration<=0) throw Error('unknown duration');
        const [n,d]=String(info.streams?.[0]?.avg_frame_rate || '').split('/').map(Number);
        const last=Math.max(0,duration-(n>0 && d>0 ? d/n : 0.15));
        const times=[0,...[0.25,0.5,0.75,0.95].map(p=>Math.min(duration*p,last))];
        for (const time of new Set(times.map(t=>t.toFixed(2)))) {
            const {stdout}=await run('ffmpeg',['-nostdin','-loglevel','error',...input,'-threads','1','-ss',time,'-i',file,'-map','0:v:0',
                '-vf','scale=w=800:h=800:force_original_aspect_ratio=decrease','-frames:v','1',
                '-threads','1','-c:v','png','-f','image2pipe','pipe:1'],{encoding:'buffer',timeout:6000,maxBuffer:3*1024*1024});
            if (!stdout.length) throw Error('frame unavailable');
            yield {buffer:stdout,seconds:Number(time)};
        }
    } finally { await unlink(file).catch(()=>{}); }
}

async function analyze(input, inspect, directory, get=download, sample=frames) {
    let examined=0, incomplete=input.incomplete;
    for (const asset of input.assets) {
        if (asset.video && asset.url) {
            try {
                for await (const frame of sample(await get(asset.url,24*1024*1024),directory)) {
                    const found=await inspect(frame.buffer); examined++;
                    if (found) return {status:'matched',...found,source:'frame',seconds:frame.seconds,slide:asset.slide};
                }
            } catch (_) { incomplete=true; }
        } else if (asset.video) incomplete=true;
        const still=asset.video ? asset.thumbnail : asset.url || asset.thumbnail;
        if (still) {
            try {
                const found=await inspect(await get(still,8*1024*1024)); examined++;
                if (found) return {status:'matched',...found,source:asset.video ? 'cover' : 'photo',slide:asset.slide};
            } catch (_) { incomplete=true; }
        }
    }
    return {status:!examined ? 'unavailable' : incomplete ? 'partial' : 'no_match'};
}

if (require.main===module) process.once('message',async ({input,codes,directory})=>{
    let recognizer;
    let result={status:'unavailable'};
    try {
        recognizer=await inspector(codes);
        result=await analyze(input,recognizer.inspect,directory);
    } finally {
        await recognizer?.close();
        process.send(result,()=>process.disconnect());
    }
});
module.exports={analyze,inspector,readPrint,skuIndex};
