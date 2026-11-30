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
