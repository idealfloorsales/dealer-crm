'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const sharp=require('sharp');
const {createLogoMatcher}=require('../server/instagram-competitor-vision');
const {inspector}=require('../server/instagram-visual');
const image=async(text,variant=0)=>sharp(Buffer.from('<svg width="380" height="130" xmlns="http://www.w3.org/2000/svg"><rect width="380" height="130" fill="white"/><path d="'+(variant?'M12 15L58 95 100 17 73 115 15 70Z':'M10 10H92V30H35V50H85V70H35V91H93V112H10Z')+'" fill="#111"/><text x="112" y="82" font-family="DejaVu Sans" font-size="54" font-weight="bold" fill="#111">'+text+'</text><path d="M110 92h250v5H110Z" fill="#111"/></svg>')).png().toBuffer();
test('catalog logo match on a rotated/compressed scene and unrelated logo is rejected',async()=>{
 const logo=await image('RIMI'),other=await image('OTHER',1);
 const records=[{id:'rimi',name:'RIMI',logoUrl:'data:image/png;base64,'+logo.toString('base64')}];
 const matcher=await createLogoMatcher(records);
 assert.ok(matcher.supported.has('rimi'));
 const render=async b=>{const placed=await sharp(b).resize(300).rotate(5,{background:'#ffffff'}).png().toBuffer();return sharp({create:{width:850,height:560,channels:3,background:'#c5b18f'}}).composite([{input:placed,left:250,top:210}]).jpeg({quality:78}).toBuffer()};
 const gray=async b=>sharp(b).greyscale().raw().toBuffer({resolveWithObject:true});
 let a=await gray(await render(logo));assert.deepEqual(matcher.match(a.data,a.info.width,a.info.height),[{brandId:'rimi',method:'logo'}]);
 a=await gray(await render(other));assert.deepEqual(matcher.match(a.data,a.info.width,a.info.height),[]);
});
test('actual OCR recognizes a competitor without a logo and does not invent an own-brand match',async()=>{
 const worker=await inspector([],[{id:'rimi',name:'RIMI',logoUrl:''}]);
 try{
  const a=await sharp(Buffer.from('<svg width="800" height="420" xmlns="http://www.w3.org/2000/svg"><rect width="800" height="420" fill="#eee"/><text x="120" y="250" font-family="DejaVu Sans" font-size="140" font-weight="bold">RIMI</text></svg>')).png().toBuffer();
  const found=await worker.inspect(a,{multi:true,ownNeeded:true});
  assert.equal(found.own,null);assert.ok(found.rivals.some(r=>r.brandId==='rimi'&&r.method==='lettering'));
 }finally{await worker.close();}
});

test('Gemini captures only bounded JPEG samples with frame timing and strips image metadata',async()=>{
 const {collector}=require('../server/instagram-gemini');
 const c=collector(true);
 const img=await sharp({create:{width:1100,height:900,channels:3,background:'#ded8c5'}}).png().toBuffer();
 for(const time of [0,.5,1,2,3,4])await c.capture(img,{source:'frame',seconds:time,slide:0});
 assert.equal(c.samples.length,3);assert.deepEqual(c.samples.map(s=>s.seconds),[0,1,2]);
 for(const s of c.samples){const meta=await sharp(Buffer.from(s.data,'base64')).metadata();assert.equal(meta.format,'jpeg');assert.ok(meta.width<=720&&meta.height<=720);assert.equal(meta.exif,undefined);}
});
