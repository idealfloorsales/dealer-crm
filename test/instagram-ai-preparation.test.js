'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {mkdtemp,readFile,rm}=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const run=require('node:util').promisify(require('node:child_process').execFile);
const {sampleVideo}=require('../server/instagram-ai-preparation');
const sharp=require('sharp');
test('isolated preparation samples the end of a real video and removes temporary full videos',async()=>{
 const directory=await mkdtemp(path.join(os.tmpdir(),'crm-ai-fixture-'));
 try{
  const file=path.join(directory,'six-seconds.mp4');
  await run('ffmpeg',['-nostdin','-loglevel','error','-f','lavfi','-i','color=c=blue:s=320x240:r=5:d=6',
   '-vf',"drawbox=x=0:y=0:w=iw:h=ih:color=red:t=fill:enable='gte(t,4)'",'-threads','1','-c:v','libx264','-pix_fmt','yuv420p',file],{timeout:15000});
  const samples=await sampleVideo(await readFile(file),{slide:0});
  assert.equal(samples.length,6);assert.equal(samples[0].seconds,0);assert.ok(samples.at(-1).seconds>=5.5);
  const first=await sharp(Buffer.from(samples[0].data,'base64')).stats(),last=await sharp(Buffer.from(samples.at(-1).data,'base64')).stats();
  assert.ok(first.channels[2].mean>200);assert.ok(last.channels[0].mean>200);
  assert.ok(samples.every(s=>s.data.length<=120000&&s.source==='frame'));
 }finally{await rm(directory,{recursive:true,force:true});}
});
test('a longer audio track cannot move the final sample beyond the last 1fps video frame',async()=>{
 const directory=await mkdtemp(path.join(os.tmpdir(),'crm-ai-audio-tail-'));
 try{
  const file=path.join(directory,'audio-tail.mp4');
  await run('ffmpeg',['-nostdin','-loglevel','error','-f','lavfi','-i','color=c=blue:s=320x240:r=1:d=6',
   '-f','lavfi','-i','anullsrc=r=44100:cl=mono','-t','6.25','-threads','1','-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac',file],{timeout:15000});
  const samples=await sampleVideo(await readFile(file),{slide:0});
  assert.equal(samples.length,6);assert.equal(samples.at(-1).seconds,5);
 }finally{await rm(directory,{recursive:true,force:true});}
});
