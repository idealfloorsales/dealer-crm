'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {periodCoverage}=require('../server/instagram-report');
const {parse}=require('../public/instagram-sales-import');
test('a scan early in a month cannot certify the full closed month, and current-month checks must be fresh',()=>{
    const scans=new Map([['shop/2026-10',{checkedAt:'2026-10-05T12:00:00Z'}]]);
    const now=new Date('2026-11-30T12:00:00Z');
    assert.equal(periodCoverage(['shop'],'2026-10',scans,now).checked,0);
    scans.set('shop/2026-11',{checkedAt:'2026-11-29T12:00:00Z'});
    assert.equal(periodCoverage(['shop'],'2026-10',scans,now).checked,1);
    assert.equal(periodCoverage(['shop'],'2026-11',scans,now).checked,0);
    scans.set('shop/2026-11',{checkedAt:now,pending:true,issue:'auth'});
    const current=periodCoverage(['shop'],'2026-11',scans,now);
    assert.equal(current.checked,1);assert.equal(current.pending,1);assert.equal(current.accounts[0].issue,'auth');
});
test('sales preview handles BOM and comma quantities and rejects invalid dates or duplicate totals',()=>{
    const header='\uFEFFДата;Дилер;Артикул;м²\r\n';
    assert.deepEqual(parse(header+'2026-11-05;IF001;8EH34-721;12,6'),[['2026-11-05','IF001','8EH34-721','12,6']]);
    for(const value of ['2026-11-31;IF001;SKU;3','2026-11-05;IF001;SKU;NaN','2026-11-05;IF001;SKU;3\n2026-11-05;IF001;SKU;4']) assert.throws(()=>parse(header+value));
    assert.throws(()=>parse(header));
});

test('coverage audit separates post/Reel/story retrieval and recognition and deduplicates shared accounts',()=>{
    const {audit}=require('../public/instagram-accounts');
    const posts=[
        {id:'1',username:'shop',day:'2026-11-05',ideal:true,url:'https://www.instagram.com/p/1/'},
        {id:'2',username:'shop',day:'2026-11-05',ideal:true,url:'https://www.instagram.com/reel/2/',visual:{status:'matched'}},
        {id:'3',username:'shop',day:'2026-11-06',kind:'story',ideal:false,visual:{status:'queued'}},
        {id:'4',username:'shop',day:'2026-11-06',kind:'story',ideal:false,visual:{status:'unavailable'}},
        {id:'5',username:'shop',day:'2026-10-01',ideal:true}
    ];
    const row={usernames:['shop'],coverage:{accounts:[{username:'shop',checked:false,pending:true,issue:'rate'}]},posts};
    const result=audit([row,row,{usernames:[],posts:[]}],'2026-11',{accounts:[{username:'shop',status:'received'}]});
    assert.equal(result.received,4);assert.equal(result.matched,2);assert.equal(result.credits,1);
    assert.equal(result.accounts,1);assert.equal(result.feedRateLimited,1);assert.equal(result.feedChecked,0);
    assert.equal(result.linked,2);assert.equal(result.dealers,3);assert.equal(result.storiesTouched,1);
    assert.equal(result.byType.post.received,1);assert.equal(result.byType.reel.received,1);
    assert.equal(result.byType.story.received,2);assert.equal(result.byType.story.queued,1);
    assert.equal(result.byType.story.unavailable,1);assert.equal(result.visualMatched,1);assert.equal(result.textMatched,1);
});

test('coverage exposes safe retry diagnostics without confusing a retry with a completed page',()=>{
 const now=new Date('2026-12-02T06:00:00Z'),retryAt=new Date(+now+120000);
 const scans=new Map([['shop/2026-12',{pending:true,issue:'retry',errorReason:'timeout',errorCode:110,errorStatus:400,retryAt,attempts:2}]]);
 const coverage=periodCoverage(['shop'],'2026-12',scans,now);
 assert.equal(coverage.checked,0);assert.equal(coverage.pending,1);assert.equal(coverage.accounts[0].errorReason,'timeout');
 assert.equal(coverage.accounts[0].retryAt,retryAt);assert.equal(coverage.accounts[0].attempts,2);
 const {audit}=require('../public/instagram-accounts');
 assert.equal(audit([{usernames:['shop'],coverage,posts:[]}],'2026-12').feedRetry,1);
});
