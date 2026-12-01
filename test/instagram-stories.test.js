'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {normalizeItems}=require('../server/instagram-stories');
const {classify,productDirectory}=require('../server/instagram-report');
const {credits}=require('../public/instagram-accounts');
const now=new Date('2026-11-30T12:00:00Z');
const item=(extra={})=>({status:'ok',source:'story',username:'dealer',storyId:'123456789',postedAt:'2026-11-30T11:00:00Z',mediaType:'image',imageUrl:'https://scontent.cdninstagram.com/image.jpg',...extra});
test('normalizes valid stories, retains only safe CDN URLs and deduplicates by account/id',()=>{
 const result=normalizeItems([item(),item(),item({imageUrl:'http://127.0.0.1/private',storyId:'123456780'})],['dealer'],now);
 assert.equal(result.posts.length,2);assert.equal(result.posts[0].kind,'story');
 assert.equal(result.posts[0].visualInput.assets[0].url,'https://scontent.cdninstagram.com/image.jpg');
 assert.equal(result.posts[1].visualInput.assets.length,0);
 assert.equal(result.posts[1].visualInput.incomplete,true);
 assert.ok(!JSON.stringify(result).includes('127.0.0.1'));
});
test('rejects other accounts, highlights, expired items and invalid dates without calling these an empty history',()=>{
 const result=normalizeItems([item({username:'unrequested'}),item({source:'highlight'}),item({postedAt:'2026-10-01T00:00:00Z'}),item({postedAt:'invalid'})],['dealer','other'],now);
 assert.equal(result.posts.length,0);assert.equal(result.rejected,4);
 assert.equal(result.accounts[0].status,'partial');assert.equal(result.accounts[1].status,'missing');
 const empty=normalizeItems([{username:'dealer',status:'no_active_stories'},{username:'other',status:'private'}],['dealer','other'],now);
 assert.deepEqual(empty.accounts.map(a=>a.status),['no_active_stories','private']);
});
test('stories share the account-day credit with posts, while different accounts count separately and TRIUMPH alone earns none',()=>{
 const result=normalizeItems([item({mentions:['ideafloor.kz']}),item({storyId:'123456781',mentions:['triumph']}),item({username:'other',storyId:'123456782',hashtags:['8EH34-711']})],['dealer','other'],now);
 const posts=classify([...result.posts,{id:'post1',username:'dealer',timestamp:now,caption:'IDEAL FLOOR'}],productDirectory([{sku:'8EH34-711',name:'Дуб Миндаль'}]),[]);
 assert.equal(posts.filter(p=>p.ideal).length,3);assert.equal(credits(posts),2);
 assert.equal(posts[1].ideal,false);assert.equal(posts[0].kind,'story');
 assert.ok(!JSON.stringify(posts).includes('cdninstagram'));
});

const {cycleHandles,mergeAccounts,cycleProgress,batchInput,retryPause}=require('../server/instagram-stories');
test('full dealer cycles include every unique handle, irrespective of city',()=>{
 const dealers=Array.from({length:75},(_,i)=>({city:i%2?'Астана':'Актобе',instagram:'dealer'+i,instagram_extra:i===1?['dealer0']:[]}));
 const handles=cycleHandles(dealers,[{username:'dealer0',status:'received',checkedAt:now}]);
 assert.equal(handles.length,75);assert.equal(handles.at(-1),'dealer0');
 const batches=[];for(let i=0;i<handles.length;i+=10)batches.push(batchInput(handles.slice(i)));
 assert.equal(batches.length,8);assert.equal(batches.at(-1).usernames.length,5);
 assert.deepEqual(batches.flatMap(b=>b.usernames).sort(),handles.slice().sort());
 assert.ok(batches.every(b=>b.usernames.length<=10&&b.maxItems===50&&!b.saveMedia&&!b.includeHighlights));
});
test('progress counts unavailable separately and never counts earlier cycles as fresh',()=>{
 const old=new Date(+now-3600000);
 const merged=mergeAccounts([{username:'a',status:'received',checkedAt:old},{username:'b',status:'received',checkedAt:old}],
   [{username:'a',status:'no_active_stories',checkedAt:now},{username:'c',status:'missing',checkedAt:now}]);
 assert.equal(merged.length,3);
 assert.deepEqual(cycleProgress(merged,['a','b','c','d'],now),{target:4,attempted:2,verified:1,unavailable:1});
 assert.deepEqual(cycleProgress(merged,['c'],now),{target:1,attempted:1,verified:0,unavailable:1});
});
test('quota and authentication pauses are longer than transient errors',()=>{
 assert.equal(retryPause('apify_http_402'),86400000);
 assert.equal(retryPause('not-enough-usage-to-run-paid-actor'),86400000);
 assert.equal(retryPause('invalid-token'),86400000);
 assert.equal(retryPause('apify_http_429'),3600000);
 assert.equal(retryPause('request_failed'),14400000);
});
