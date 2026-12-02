'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const {sessionVersion,sessionMatches,validLogin,validNewPassword,installSessionRevocation}=require('../server/auth-sessions');
test('existing tokens remain valid at generation zero; password changes and revocation invalidate all old generations',()=>{
 assert.equal(sessionVersion(undefined),0);assert.equal(sessionMatches({},{}),true);
 assert.equal(sessionMatches({sessionVersion:0},{sv:0}),true);
 assert.equal(sessionMatches({sessionVersion:1},{}),false);
 assert.equal(sessionMatches({sessionVersion:1},{sv:0}),false);
 assert.equal(sessionMatches({sessionVersion:1},{sv:1}),true);
 assert.equal(sessionMatches({isBlocked:true,sessionVersion:1},{sv:1}),false);
 for(const bad of [-1,1.5,'1',{},NaN,Infinity])assert.equal(sessionMatches({sessionVersion:1},{sv:bad}),false);
});
test('login rejects objects and unreasonable lengths; stronger password rules only apply to new passwords',()=>{
 assert.equal(validLogin('admin','oldpass'),true);
 assert.equal(validLogin({$ne:null},'password'),false);
 assert.equal(validLogin('admin',{$ne:null}),false);
 assert.equal(validLogin('admin','a'.repeat(4097)),false);
 assert.equal(validNewPassword('shortpass'),false);
 assert.equal(validNewPassword('a'.repeat(12)),true);
 assert.equal(validNewPassword('я'.repeat(37)),false);
 assert.equal(validNewPassword(' '.repeat(12)),false);
});
test('revoke endpoint is admin-gated and atomically increments one existing employee without deleting data',async()=>{
 let route,guard=()=>{},calls=[],version=0;
 const id='6afa9f29bfafbef704b8030c',other='6afa9f29bfafbef704b8030d';
 installSessionRevocation({app:{post:(url,g,handler)=>{assert.equal(url,'/api/admin/users/:id/revoke-sessions');assert.equal(g,guard);route=handler;}},requireAdmin:guard,User:{updateOne:async(filter,update)=>{calls.push({filter,update});if(filter._id!==id)return {matchedCount:0};version+=update.$inc.sessionVersion;return {matchedCount:1};}}});
 async function send(target,actor=other){const res={statusCode:200,status(n){this.statusCode=n;return this},json(body){this.body=body;return this}};await route({params:{id:target},user:{id:actor}},res);return res;}
 assert.equal((await send('bad')).statusCode,400);assert.equal(calls.length,0);
 assert.equal((await send(other)).statusCode,404);
 assert.deepEqual((await send(id)).body,{ok:true,self:false});
 assert.deepEqual(calls.at(-1),{filter:{_id:id},update:{$inc:{sessionVersion:1}}});
 assert.equal(sessionMatches({sessionVersion:version},{sv:0}),false);
 assert.deepEqual((await send(id,id)).body,{ok:true,self:true});
 assert.equal(version,2);
});
test('production middleware and user changes enforce token generation, signing algorithm and atomic revocation',()=>{
 const source=fs.readFileSync('server.js','utf8');
 new vm.Script(source);
 assert.match(source,/algorithms:\['HS256'\]/);
 assert.match(source,/sessionMatches\(dbUser,tokenUser\)/);
 assert.match(source,/sv:sessionVersion\(user\.sessionVersion\)/);
 assert.match(source,/const revoke=Boolean\(updateData\.password \|\| updateData\.isBlocked\)/);
 assert.match(source,/\$inc:\{sessionVersion:1\}/);
 assert.match(source,/installSessionRevocation\(\{app,User,requireAdmin\}\)/);
 assert.match(fs.readFileSync('public/users.html','utf8'),/employee-revoke-sessions/);
});
