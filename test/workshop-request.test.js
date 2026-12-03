'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),crypto=require('node:crypto');
test('workshop retries reuse the same key after lost response, simultaneous sends share one write, new confirmed actions get fresh keys',async()=>{
 const calls=[],store=new Map();let fail=true,release;const waiting=new Promise(resolve=>release=resolve);
 const window={CRMAuth:{user:{id:'user-a'}}};
 const c=vm.createContext({window,URL,Headers,TextEncoder,Uint8Array,location:{href:'https://crm.example/workshop.html'},crypto:crypto.webcrypto,sessionStorage:{getItem:k=>store.get(k),setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k)},fetch:async(url,opts)=>{calls.push(opts.headers.get('Idempotency-Key'));if(fail){fail=false;throw Error('Connection lost');}await waiting;return new Response(JSON.stringify({ok:true}),{status:201});}});
 vm.runInContext(fs.readFileSync('public/workshop-request.js','utf8'),c);
 const opts={method:'POST',body:'{"qty":2}'};
 await assert.rejects(window.CRMWorkshopRequest('/api/workshop/writeoff',opts),/Connection lost/);
 const a=window.CRMWorkshopRequest('/api/workshop/writeoff',opts),b=window.CRMWorkshopRequest('/api/workshop/writeoff',opts);release();await Promise.all([a,b]);
 assert.equal(calls[0],calls[1]);assert.equal(calls.length,2);assert.equal(store.size,0);
 await window.CRMWorkshopRequest('/api/workshop/writeoff',opts);assert.notEqual(calls[2],calls[1]);
});
