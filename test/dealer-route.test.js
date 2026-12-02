'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const core=require('../public/dealer-route-core');
const d=(id,x,y=51)=>({id,latitude:y,longitude:x});
test('nearest-next route follows previous stop rather than radial distance from start',()=>{
 const data=[d('start',71),d('west',70.98),d('east',71.01),d('far-east',71.02),{id:'missing'},d('invalid',200)];
 const before=JSON.stringify(data),result=core.order(data,{startId:'start'});
 assert.deepEqual(result.map(d=>d.id),['start','east','far-east','west','missing','invalid']);
 assert.equal(JSON.stringify(data),before);assert.equal(new Set(result.map(d=>d.id)).size,data.length);
 assert.deepEqual(core.order(data,{startId:'west'}).map(d=>d.id),['west','start','east','far-east','missing','invalid']);
});
test('geolocation origin selects closest first; missing locations retain their relative order',()=>{
 const data=[{id:'missing'},d('far',71),d('near',72),{id:'missing2'}];
 assert.deepEqual(core.order(data,{origin:{latitude:51,longitude:72.001}}).map(d=>d.id),['near','far','missing','missing2']);
 assert.deepEqual(core.order([],{}),[]);assert.deepEqual(core.order([{id:'a'},{id:'b'}]),[{id:'a'},{id:'b'}]);
 assert.deepEqual(core.order([d('only',71)]).map(d=>d.id),['only']);
});
test('coordinates validate strings, bounds, sentinel and malformed inputs; distances remain finite',()=>{
 for(const p of [null,{},d('x',''),d('x',' '),d('x',Infinity),d('x',false),d('x',1,91),d('x',181),d('x',0,0)])assert.equal(core.point(p),null);
 assert.deepEqual(core.point(d('x','71','51')),{latitude:51,longitude:71});
 assert.ok(core.point(d('equator',71,0)));assert.equal(core.distance(d('a',71),d('a',71)),0);
 assert.equal(core.distance({},d('a',71)),null);
 assert.ok(Math.abs(core.distance(d('a',0,1),d('b',0,2))-111.195)<.01);
 assert.ok(Number.isFinite(core.distance(d('a',0,90),d('b',180,-90))));
});
test('equal distances keep original order',()=>{
 assert.deepEqual(core.order([d('start',71),d('a',71),d('b',71)]).map(d=>d.id),['start','a','b']);
});
