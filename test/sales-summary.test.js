'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const sales=fs.readFileSync('public/sales.js','utf8');
function render(month,plan,fact,days,day,screen=true){
    const context=vm.createContext({monthPicker:{value:month},Date:class extends Date{
        constructor(...args){super(...(args.length?args:['2026-12-01T10:00:00']));}
    }});
    const start=sales.indexOf('    function fmt(num)');
    const end=sales.indexOf('    function captureState()',start);
    vm.runInContext(sales.slice(start,end),context);
    return context.buildDeviationCell(plan,fact,days,day,screen);
}
test('active month retains agreed remaining plan, signed pace and forecast',()=>{
    const html=render('2026-12',5400,3974.41,30,23);
    assert.match(html,/Осталось до плана/);
    assert.match(html,/1425\.59 м²/);
    assert.match(html,/Темп к дате/);
    assert.match(html,/−165\.59 м²/);
    assert.match(html,/Прогноз к плану/);
    assert.match(html,/−215\.99 м²/);
    assert.equal(html,render('2026-12',5400,3974.41,30,23,false));
});
test('closed month retains both metric rows and displays actual result, not a forecast',()=>{
    const html=render('2026-11',5400,3974.41,30,30);
    assert.match(html,/Недобор до плана/);
    assert.match(html,/1425\.59 м²/);
    assert.match(html,/Темп к дате<\/span><strong>—/);
    assert.match(html,/Итог месяца к плану<\/span><strong>−1425\.59 м²/);
    assert.match(html,/−26\.4%/);
    assert.match(html,/Месяц завершён/);
    assert.doesNotMatch(html,/при текущем темпе/);
    assert.match(render('2026-11',100,120,30,30),/is-positive">20 м²/);
    assert.match(render('2026-11',100,100,30,30),/План выполнен/);
});
test('missing plan and future month preserve layout without inventing a forecast',()=>{
    const noPlan=render('2026-12',0,0,31,1);
    assert.match(noPlan,/Темп к дате<\/span><strong>—/);
    assert.match(noPlan,/Прогноз к плану<\/span><strong>—/);
    const future=render('2027-01',5400,0,31,31);
    assert.match(future,/Месяц ещё не начался/);
    assert.match(future,/Прогноз к плану<\/span><strong>—/);
    assert.doesNotMatch(future,/Итог месяца к плану/);
});
test('printed report still uses the original closed-month display',()=>{
    const print=render('2026-11',5400,3974.41,30,30,false);
    assert.match(print,/Итог месяца к плану<\/span><strong class="is-negative">−1425\.59 м²/);
    assert.doesNotMatch(print,/summary-deviation-lines/);
    assert.match(sales,/buildDeviationCell\(row\.plan, row\.fact, daysInMonth, currentDay\)/);
});
test('summary CSS is screen-only and independent of the other CRM pages',()=>{
    const html=fs.readFileSync('public/sales.html','utf8');
    assert.match(html,/href="sales-summary\.css\?v=\{\{VER\}\}" media="screen"/);
    assert.match(fs.readFileSync('public/sales-summary.css','utf8'),/\.sales-page #summary-list \.summary-deviation-cell/);
});
