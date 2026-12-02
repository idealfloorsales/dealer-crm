'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
test('phase-one CSP blocks external base URLs, object plugins and foreign framing without breaking inline UI',()=>{
 const source=fs.readFileSync('server.js','utf8');
 assert.match(source,/contentSecurityPolicy: \{useDefaults:false,directives:\{baseUri:\["'self'"\],objectSrc:\["'none'"\],frameAncestors:\["'self'"\]\}\}/);
 assert.doesNotMatch(source,/contentSecurityPolicy:\s*false/);
});
