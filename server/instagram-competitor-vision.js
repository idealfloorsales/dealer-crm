'use strict';
const {createHash}=require('node:crypto');
const normalize=v=>String(v||'').normalize('NFKC').trim().replace(/\s+/g,' ').toLowerCase();
const generic=new Set(['китай','china','ideal floor','idealfloor','идеал флор','идеал флоор']);
const ambiguous=new Set(['ideal','rooms','kraft','boho','chester','parador','green','floor','smart','wood']);
const sha=v=>createHash('sha256').update(v).digest('hex');
function raster(value){
    if(typeof value!=='string'||value.length>1400000)return null;
    const m=value.match(/^data:image\/(?:png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=]+)$/i);
    return m?Buffer.from(m[1],'base64'):null;
}
function catalog(records){
    const result=[];
    for(const r of records){
        const id=String(r._id??r.id??''),name=String(r.name||'').trim();
        if(!id||!name||generic.has(normalize(name)))continue;
        result.push({id,name,logoUrl:raster(r.logoUrl)?r.logoUrl:'',instagram:String(r.instagram||'')});
    }
    result.sort((a,b)=>a.id.localeCompare(b.id));
    return {records:result,revision:sha(JSON.stringify(result.map(r=>[r.id,r.name,sha(r.logoUrl),r.instagram])))};
}
function baseName(name){return normalize(name).replace(/\s*\([^)]*\)\s*$/,'');}
function logoGroups(records){
    const grouped=new Map();
    for(const r of records){
        const bytes=raster(r.logoUrl);
        if(!bytes)continue;
        const key=sha(bytes);
        if(!grouped.has(key))grouped.set(key,{bytes,items:[]});
        grouped.get(key).items.push(r);
    }
    return [...grouped.values()].flatMap(g=>{
        if(new Set(g.items.map(r=>baseName(r.name))).size!==1)return [];
        const chosen=g.items.slice().sort((a,b)=>a.name.length-b.name.length||a.id.localeCompare(b.id))[0];
        return [{id:chosen.id,bytes:g.bytes,name:chosen.name}];
    });
}
function readCompetitorPrint(blocks,records){
    const found=new Set(),names=records.filter(r=>!ambiguous.has(normalize(r.name))&&!generic.has(normalize(r.name))&&/^[\p{L}\p{N}][\p{L}\p{N} ._-]{2,}$/u.test(r.name)&&!r.name.includes('('));
    const lookup=new Map(names.map(r=>[normalize(r.name),r.id]));
    for(const block of blocks||[])for(const paragraph of block.paragraphs||[])for(const line of paragraph.lines||[]){
        const words=line.words||[];
        for(let i=0;i<words.length;i++){
            let phrase='';
            for(let j=i;j<Math.min(i+5,words.length);j++){
                if(!Number.isFinite(words[j].confidence)||words[j].confidence<86)break;
                phrase+=(phrase?' ':'')+String(words[j].text||'').trim();
                const label=phrase.replace(/^[#(@«"']+|[).,»"':;]+$/g,'');
                const key=normalize(label),id=lookup.get(key);
                if(id&&(key.length>4||label===label.toUpperCase()))found.add(id);
            }
        }
    }
    return [...found].map(brandId=>({brandId,method:'lettering'}));
}
function buckets(bits,count){
    const map=new Map();
    for(let i=0;i<count;i++)for(let slot=0;slot<8;slot++){
        const key=slot*4096+((bits[i*8+slot]>>>(slot%2?15:0))&4095);
        const list=map.get(key);
        if(list)list.push(i);else map.set(key,[i]);
    }
    return map;
}
function candidatePairs(template,scene,bitCount){
    const best=new Map();
    for(let t=0;t<template.points.length;t++){
        const candidates=new Set();
        for(let slot=0;slot<8;slot++){
            const key=slot*4096+((template.bits[t*8+slot]>>>(slot%2?15:0))&4095);
            for(const i of scene.buckets.get(key)||[])candidates.add(i);
        }
        let nearest=-1,first=257,second=257;
        for(const i of candidates){
            let d=0;
            for(let j=0;j<8;j++)d+=bitCount(template.bits[t*8+j]^scene.bits[i*8+j]);
            if(d<first){second=first;first=d;nearest=i;}else if(d<second)second=d;
        }
        if(nearest<0||first>52||first>=second*.77||(best.get(nearest)?.distance??257)<=first)continue;
        best.set(nearest,{a:template.points[t],b:scene.points[nearest],distance:first});
    }
    return [...best.values()].sort((a,b)=>a.distance-b.distance).slice(0,42);
}
function geometry(pairs,width,height){
    if(pairs.length<8)return false;
    const span=Math.hypot(width,height);
    for(let i=0;i<pairs.length-1;i++)for(let j=i+1;j<pairs.length;j++){
        const p=pairs[i],q=pairs[j],dx=q.a.x-p.a.x,dy=q.a.y-p.a.y,d2=dx*dx+dy*dy;
        if(d2<(span*.28)**2)continue;
        const u=q.b.x-p.b.x,v=q.b.y-p.b.y,c=(u*dx+v*dy)/d2,s=(v*dx-u*dy)/d2,scale=Math.hypot(c,s);
        if(scale<.55||scale>1.8)continue;
        let n=0,l=Infinity,r=-Infinity,t=Infinity,b=-Infinity,errorSum=0;
        const tolerance=(2.3+span*scale*.008)**2;
        for(const pair of pairs){
            const x=pair.a.x-p.a.x,y=pair.a.y-p.a.y;
            const error=(p.b.x+x*c-y*s-pair.b.x)**2+(p.b.y+x*s+y*c-pair.b.y)**2;
            if(error>tolerance)continue;
            n++;errorSum+=error;l=Math.min(l,pair.a.x);r=Math.max(r,pair.a.x);t=Math.min(t,pair.a.y);b=Math.max(b,pair.a.y);
        }
        if(n>=8&&n>=pairs.length*.32&&r-l>width*.55&&b-t>height*.30&&errorSum/n<tolerance*.65)return true;
    }
    return false;
}
async function createLogoMatcher(records){
    const sharp=require('sharp'),{features,bitCount}=require('./instagram-logo');
    const templates=[];
    for(const group of logoGroups(records)){
        try{
            const source=await sharp(group.bytes,{limitInputPixels:8e6,failOn:'error'}).rotate().flatten({background:'#fff'})
                .trim({threshold:12}).resize({width:360,height:360,fit:'inside'}).greyscale().png().toBuffer();
            for(const size of [110,200,340])for(const inverse of [false,true]){
                let image=sharp(source).resize({width:size,height:size,fit:'inside'}).extend({top:20,bottom:20,left:20,right:20,background:'#fff'});
                if(inverse)image=image.negate();
                const {data,info}=await image.greyscale().raw().toBuffer({resolveWithObject:true});
                const ref=features(data,info.width,info.height,110);
                if(ref.points.length>=8)templates.push({...ref,id:group.id,name:group.name,width:info.width-40,height:info.height-40});
            }
        }catch(_){/* Unsupported reference: exact text can still work. */}
    }
    return {supported:new Set(templates.map(t=>t.id)),match(gray,width,height,excluded=new Set(),own=false){
        if(!templates.length)return [];
        const scene=features(gray,width,height,640);
        scene.buckets=buckets(scene.bits,scene.points.length);
        const found=new Set();
        for(const t of templates){
            if(found.has(t.id)||excluded.has(t.id)||(own&&normalize(t.name)==='ideal'))continue;
            if(geometry(candidatePairs(t,scene,bitCount),t.width,t.height))found.add(t.id);
        }
        return [...found].map(brandId=>({brandId,method:'logo'}));
    }};
}
function mergeEvidence(...lists){
    const found=new Map();
    for(const list of lists)for(const item of list||[]){
        if(!item?.brandId)continue;
        const old=found.get(item.brandId);
        if(!old||old.method!=='logo'&&item.method==='logo')found.set(item.brandId,item);
    }
    return [...found.values()];
}
module.exports={catalog,raster,logoGroups,readCompetitorPrint,geometry,createLogoMatcher,mergeEvidence,normalize};
