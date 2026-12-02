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

test('radar renders every working dealer and switches to complete counted lists without collapsed tails',()=>{
 const start=sales.indexOf('    function salesMonthOffset('),end=sales.indexOf('    async function init()',start);
 const node=()=>({innerHTML:'',textContent:'',after(){},remove(){},querySelector:()=>null});
 const ctx=vm.createContext({CRMSalesRadar:require('../public/sales-radar'),monthPicker:{value:'2026-12'},window:{},
  salesRadarReport:null,salesRadarFilter:'all',salesRadarQuery:'',salesRadarRegion:'',
  salesIntelligenceKpis:node(),salesIntelligenceRegions:node(),salesIntelligenceList:node(),
  document:{getElementById:()=>node(),createElement:()=>node()},
  escapeHtml:v=>String(v).replace(/&/g,'&amp;').replace(/</g,'&lt;'),Date:class extends Date{constructor(...args){super(...(args.length?args:['2026-12-02T06:00:00Z']));}},
  allDealers:[...Array.from({length:23},(_,i)=>({id:'d'+i,name:'Риск '+i,status:'active',visits:[]})),{id:'zero',name:'Нулевая база'},{id:'missing',name:'Нет истории'},{id:'growth',name:'Рост'}]});
 vm.runInContext(sales.slice(start,end),ctx);
 const months=['2026-06','2026-07','2026-08','2026-09','2026-10','2026-11'],rows=[];
 for(let i=0;i<23;i++)for(const [j,m] of months.entries())if(i!==0||j!==3)rows.push({dealerId:'d'+i,month:m,fact:j<3?100:40});
 for(const [j,m] of months.entries()){rows.push({dealerId:'zero',month:m,fact:0});rows.push({dealerId:'growth',month:m,fact:j<3?100:150});}
 ctx.renderSalesIntelligence(rows);
 let html=ctx.salesIntelligenceList.innerHTML;
 assert.equal((html.match(/data-radar-dealer=/g)||[]).length,26);assert.match(html,/Риск 22/);assert.match(html,/Предварительно/);
 assert.match(html,/Нулевая база сравнения/);assert.match(html,/Нет истории/);
 assert.match(ctx.salesIntelligenceKpis.innerHTML,/Рост от 15%<\/span><strong>1<\/strong>/);
 ctx.setSalesRadarFilter('critical');html=ctx.salesIntelligenceList.innerHTML;
 assert.equal((html.match(/data-radar-dealer=/g)||[]).length,23);assert.doesNotMatch(html,/Остальные дилеры|data-radar-dealer="growth"/);
 ctx.setSalesRadarFilter('growth');assert.equal((ctx.salesIntelligenceList.innerHTML.match(/data-radar-dealer=/g)||[]).length,1);
 ctx.setSalesRadarFilter('unavailable');assert.equal((ctx.salesIntelligenceList.innerHTML.match(/data-radar-dealer=/g)||[]).length,2);
});

test('calendar follows Kazakhstan even across the UTC month boundary; future periods have no invented forecast',()=>{
 const ctx=vm.createContext({monthPicker:{value:'2026-12'},Date:class extends Date{constructor(...args){super(...(args.length?args:['2026-11-30T20:15:00Z']));}}});
 vm.runInContext(sales.slice(sales.indexOf('    function fmt(num)'),sales.indexOf('    function captureState()')),ctx);
 assert.equal(ctx.isCurrentSelectedMonth(),true);
 ctx.monthPicker.value='2026-11';assert.equal(ctx.isCurrentSelectedMonth(),false);
 assert.match(ctx.buildDeviationCell(100,80,30,30,true),/Итог месяца к плану/);
 ctx.monthPicker.value='2027-01';assert.match(ctx.buildDeviationCell(100,0,31,0,true),/Месяц ещё не начался/);
});
