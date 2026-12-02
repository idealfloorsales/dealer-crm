'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const pages=['index','dealer','sales','products','report','reclamations','workshop','pricing','competitors','instagram-report','knowledge','users','map','audit','login'];
test('every interactive CRM page including login loads the common design layer exactly once',()=>{
 for(const page of pages){
  const html=fs.readFileSync('public/'+page+'.html','utf8');
  assert.equal((html.match(/href=["']ui-consistency\.css\?v=\{\{VER\}\}/g)||[]).length,1,page);
 }
});
test('design-system additions are screen-only with light/dark tokens and no global layout or print changes',()=>{
 const css=fs.readFileSync('public/ui-consistency.css','utf8'),start=css.indexOf('IDEAL FLOOR CRM — DESIGN SYSTEM'),layer=css.slice(start);
 assert.ok(start>=0);assert.match(layer,/@media screen\s*\{/);assert.match(layer,/:root\[data-crm-theme="dark"\]/);
 assert.match(layer,/--crm-ui-active-bg:#292a30/);assert.match(layer,/--crm-ui-active-fg:#25262b/);
 assert.match(layer,/--crm-ui-card-radius:16px/);assert.match(layer,/\[hidden\]\s*\{display:none!important\}/);
 assert.doesNotMatch(layer,/@media print/);
 assert.doesNotMatch(layer,/display\s*:\s*(?:none|flex|grid)\s*!important(?!\s*\})/);
});
