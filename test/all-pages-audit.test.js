'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const root=path.join(__dirname,'../public');
const pages=fs.readdirSync(root).filter(p=>p.endsWith('.html'));
const read=p=>fs.readFileSync(path.join(root,p),'utf8');
test('all local client scripts and executable inline scripts parse, with no duplicate static element ids or missing Bootstrap targets',()=>{
 for(const p of fs.readdirSync(root).filter(x=>x.endsWith('.js')))new vm.Script(read(p),{filename:p});
 for(const p of pages){
  const raw=read(p);
  for(const m of raw.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)){
   if(/type\s*=\s*["'](?:application\/json|application\/ld\+json|importmap)["']/i.test(m[1]))continue;
   if(m[2].trim())new vm.Script(m[2],{filename:p+' inline'});
  }
  const html=raw.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,'').replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi,'').replace(/<!--[\s\S]*?-->/g,'');
  const ids=[...html.matchAll(/\bid="([^"]+)"/g)].map(m=>m[1]);
  assert.equal(new Set(ids).size,ids.length,p+' duplicate ids');
  for(const m of html.matchAll(/data-bs-target="(#[-\w]+)"/g))assert.ok(ids.includes(m[1].slice(1)),p+' missing '+m[1]);
  for(const m of html.matchAll(/<(?:link|script)\b[^>]*(?:href|src)=["']([^"']+)["'][^>]*>/gi)){
   const asset=m[1];
   if(/^(?:https?:|\/\/|data:|#)/i.test(asset))continue;
   const file=asset.split(/[?#]/)[0].replace(/^\//,'');
   if(!/\.(?:css|js)$/i.test(file))continue;
   assert.ok(fs.existsSync(path.resolve(root,file)),p+' missing asset '+file);
  }
 }
});
test('every local Bootstrap modal has a unique id and a keyboard focus target',()=>{
 let count=0;
 for(const p of pages){
  const html=read(p).replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,'').replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi,'');
  for(const m of html.matchAll(/<div\b[^>]*class="modal(?:\s|")[^>]*>/gi)){
   count++;assert.match(m[0],/\bid="[^"]+"/,p);assert.match(m[0],/tabindex="-1"/,p);
  }
 }
 assert.ok(count>=40);console.log('Static modal inventory: '+count+' across '+pages.length+' HTML pages');
});
