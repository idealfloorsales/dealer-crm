'use strict';

const jsfeat = require('jsfeat');
const sharp = require('sharp');
const path = require('node:path');

// A positive match must reconstruct the two ends of the official wordmark.
// Points on generic lettering, flooring texture or a red rectangle are insufficient.
const logo = path.join(__dirname, '../public/logo.png');
const pointPool = [];
const points = new Proxy(pointPool, { get(pool, i) { return pool[i] || (pool[i] = {}); } });

function features(raw, width, height, limit) {
    const gray = new jsfeat.matrix_t(width, height, jsfeat.U8C1_t);
    gray.data.set(raw);
    const count = jsfeat.yape06.detect(gray, points, 17);
    const candidates = pointPool.slice(0, count).sort((a, b) => b.score - a.score);
    const selected = [];
    const cells = new Map();
    for (const p of candidates) {
        const cell = (p.y >> 5) * 1024 + (p.x >> 5);
        if ((cells.get(cell) || 0) >= 12) continue;
        cells.set(cell, (cells.get(cell) || 0) + 1);
        let mx = 0, my = 0;
        for (let y = -8; y <= 8; y++) {
            for (let x = -8; x <= 8; x++) {
                const intensity = raw[(p.y+y)*width+p.x+x];
                mx += x*intensity; my += y*intensity;
            }
        }
        selected.push({x:p.x, y:p.y, angle:Math.atan2(my, mx)});
        if (selected.length === limit) break;
    }
    const descriptors = new jsfeat.matrix_t(32, Math.max(1, selected.length), jsfeat.U8C1_t);
    if (selected.length) jsfeat.orb.describe(gray, selected, selected.length, descriptors);
    return {points:selected, bits:new Uint32Array(descriptors.data.buffer, descriptors.data.byteOffset, selected.length*8)};
}

function bitCount(n) {
    n -= (n >>> 1) & 0x55555555;
    n = (n & 0x33333333) + ((n >>> 2) & 0x33333333);
    return (((n + (n >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

function corresponding(template, scene) {
    const bestByTarget = new Map();
    for (let t = 0; t < template.points.length; t++) {
        let best = 257, second = 257, index = -1;
        for (let s = 0; s < scene.points.length; s++) {
            let distance = 0;
            for (let b = 0; b < 8; b++) distance += bitCount(template.bits[t*8+b] ^ scene.bits[s*8+b]);
            if (distance < best) { second = best; best = distance; index = s; }
            else if (distance < second) second = distance;
        }
        if (best > 57 || best >= second*0.8 || (bestByTarget.get(index)?.distance ?? 257) <= best) continue;
        bestByTarget.set(index, {a:template.points[t], b:scene.points[index], distance:best});
    }
    return [...bestByTarget.values()].sort((a,b) => a.distance-b.distance).slice(0,50);
}

function shapeSamples(raw,width,inkWidth,height) {
    const samples=[];
    for (let i=0;i<12;i++) for (let j=0;j<72;j++) {
        const x=20+Math.floor((j+0.5)*inkWidth/72), y=20+Math.floor((i+0.5)*height/12);
        const gray=raw[y*width+x];
        if (gray<20 || gray>235) samples.push({x,y,ink:gray>128 ? 1 : 0,right:j>=48});
    }
    return samples;
}

function verifiesShape(template,scene,p,cos,sin) {
    // Correlate expected ink and paper in both halves. This also works for
    // light ink on a dark carton or after video compression loses fine corners.
    const sums=[new Float64Array(5),new Float64Array(5)];
    for (const dot of template.samples) {
        const x=dot.x-p.a.x,y=dot.y-p.a.y;
        const u=Math.round(p.b.x+x*cos-y*sin),v=Math.round(p.b.y+x*sin+y*cos);
        if (u<0 || v<0 || u>=scene.width || v>=scene.height) return false;
        const gray=scene.gray[v*scene.width+u], s=sums[dot.right?1:0];
        s[0]++; s[1]+=dot.ink; s[2]+=gray; s[3]+=dot.ink*gray; s[4]+=gray*gray;
    }
    const correlation=([n,ink,light,cross,sq])=>{
        const variance=sq-light*light/n;
        if (!ink || ink===n || variance<n*36) return 0;
        return (cross-ink*light/n)/Math.sqrt((ink-ink*ink/n)*variance);
    };
    const left=correlation(sums[0]),right=correlation(sums[1]);
    return Math.abs(left)>0.65 && Math.abs(right)>0.48 && left*right>0;
}

function agrees(template, scene) {
    const pairs = corresponding(template, scene);
    if (pairs.length < 4) return false;
    for (let i = 0; i < pairs.length-1; i++) for (const q of pairs.slice(i+1)) {
        const p = pairs[i];
        const dx = q.a.x-p.a.x, dy = q.a.y-p.a.y, d2 = dx*dx+dy*dy;
        if (d2 < (template.width*0.32)**2) continue;
        const u = q.b.x-p.b.x, v = q.b.y-p.b.y;
        const cos = (u*dx+v*dy)/d2, sin = (v*dx-u*dy)/d2;
        const scale = Math.hypot(cos,sin);
        if (scale<0.62 || scale>1.6) continue;
        let n=0, leftPoints=0, rightPoints=0, left=Infinity, right=0, top=Infinity, bottom=0;
        for (const {a,b} of pairs) {
            const x = a.x-p.a.x, y = a.y-p.a.y;
            const error = (p.b.x+x*cos-y*sin-b.x)**2 + (p.b.y+x*sin+y*cos-b.y)**2;
            if (error > (2.5+template.width*scale*0.009)**2) continue;
            n++; left=Math.min(left,a.x); right=Math.max(right,a.x);
            top=Math.min(top,a.y); bottom=Math.max(bottom,a.y);
            if (a.x<20+template.width*0.40) leftPoints++;
            if (a.x>20+template.width*0.68) rightPoints++;
        }
        if (n>=8 && leftPoints>=2 && rightPoints>=2 && right>20+template.width*0.75 &&
            right-left>template.width*0.55 && bottom-top>template.height*0.2) return true;
        if (n>=4 && verifiesShape(template,scene,p,cos,sin)) return true;
    }
    return false;
}

let references;
async function templates() {
    const result = [];
    for (const width of [100,145,205,290,410,580]) {
        // Convert transparency into the printed shape independently of ink colour.
        const mask = await sharp(logo).extractChannel('alpha').resize({width}).png().toBuffer();
        for (const inverted of [false,true]) {
            let ink = sharp(mask).extend({top:20,bottom:20,left:20,right:20,background:'#000'});
            if (inverted) ink = ink.negate();
            const {data, info} = await ink.greyscale().raw().toBuffer({resolveWithObject:true});
            const height=info.height-40;
            result.push({...features(data, info.width, info.height, 160),width,height,
                samples:shapeSamples(data,info.width,width,height)});
        }
    }
    return result;
}
async function matchesLogo(gray, width, height) {
    if (!references) references = templates();
    const refs = await references;
    const scene = features(gray, width, height, 640);
    Object.assign(scene,{gray,width,height});
    return refs.some(ref => agrees(ref,scene));
}
module.exports = {matchesLogo,features,bitCount};
