'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const helmet=require('helmet'),express=require('express');
test('the real Helmet middleware starts with phase-one CSP and emits the intended restrictive headers',async()=>{
 const source=fs.readFileSync('server.js','utf8');
 const start=source.indexOf('app.use(helmet({'),end=source.indexOf('app.use(express.json',start);
 assert.ok(start>=0&&end>start);
 const app=express();vm.runInNewContext(source.slice(start,end),{app,helmet});
 app.get('/test',(req,res)=>res.send('<html><body><script>window.fixture=1</script></body></html>'));
 const server=app.listen(0);
 try{
  const r=await fetch('http://127.0.0.1:'+server.address().port+'/test');
  assert.equal(r.status,200);const csp=r.headers.get('content-security-policy');
  assert.ok(csp);assert.match(csp,/(?:^|;)base-uri 'self'(?:;|$)/);
  assert.match(csp,/(?:^|;)object-src 'none'(?:;|$)/);
  assert.match(csp,/(?:^|;)frame-ancestors 'self'(?:;|$)/);
  assert.doesNotMatch(csp,/(?:^|;)(?:default-src|script-src|style-src)(?: |;|$)/);
  assert.equal(r.headers.get('x-frame-options'),'SAMEORIGIN');
 }finally{await new Promise(resolve=>server.close(resolve));}
});
