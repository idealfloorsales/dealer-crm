'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),{JSDOM}=require('jsdom');
const source=fs.readFileSync('public/form-drafts.js','utf8');
function harness(saved,other='server'){
 const dom=new JSDOM('<div class="modal" id="editor"><form id="edit-dealer-form"><input type="hidden" id="record-id" value="record-current"><input id="title" placeholder="Название" value="'+other+'"><input id="visit" placeholder="Визит" value="server visit"><input type="file" id="attachment"></form></div>',{url:'https://crm.example/index.html',runScripts:'outside-only'}),w=dom.window;
 w.CRMAuth={user:{id:'employee-a'}};w.confirm=()=>false;
 if(saved)for(const[k,v]of Object.entries(saved))w.sessionStorage.setItem(k,v);
 w.eval(source);const form=w.document.querySelector('form');form.dataset.draftEntity='dealer-1';w.CRMFormDrafts.start(form);
 return{w,dom,form,change(id,value){const input=w.document.getElementById(id);input.value=value;input.dispatchEvent(new w.Event('input',{bubbles:true}));},stored(){return Object.fromEntries(Array.from({length:w.sessionStorage.length},(_,i)=>{const k=w.sessionStorage.key(i);return[k,w.sessionStorage.getItem(k)];}));}};
}
test('draft recovery restores only edited values, keeps record identity, and clears after confirmed save',()=>{
 const first=harness();first.change('title','My draft');const data=first.stored();assert.equal(Object.keys(data).length,1);assert.match(first.form.textContent,/Черновик сохранён/);
 assert.equal(JSON.parse(Object.values(data)[0]).data.values.length,1);
 const next=harness(data);next.w.document.getElementById('visit').value='new visit from coworker';
 [...next.form.querySelectorAll('button')].find(b=>b.textContent==='Восстановить').click();
 assert.equal(next.w.document.getElementById('title').value,'My draft');assert.equal(next.w.document.getElementById('visit').value,'new visit from coworker');assert.equal(next.w.document.getElementById('record-id').value,'record-current');
 const hide=new next.w.Event('hide.bs.modal',{bubbles:true,cancelable:true});next.w.document.getElementById('editor').dispatchEvent(hide);assert.equal(hide.defaultPrevented,true);
 next.w.CRMFormDrafts.saved(next.form);assert.equal(next.w.sessionStorage.length,0);
 const close=new next.w.Event('hide.bs.modal',{bubbles:true,cancelable:true});next.w.document.getElementById('editor').dispatchEvent(close);assert.equal(close.defaultPrevented,false);
 first.dom.window.close();next.dom.window.close();
});
test('a changed server field cannot be silently replaced by an old draft; saved text remains available for comparison',()=>{
 const first=harness();first.change('title','My draft');const next=harness(first.stored(),'coworker change');
 [...next.form.querySelectorAll('button')].find(b=>b.textContent==='Восстановить').click();
 assert.equal(next.w.document.getElementById('title').value,'coworker change');assert.match(next.form.textContent,/Данные изменились/);
 [...next.form.querySelectorAll('button')].find(b=>b.textContent==='Показать черновик').click();assert.match(next.form.querySelector('textarea').value,/My draft/);assert.equal(next.w.sessionStorage.length,1);
 first.dom.window.close();next.dom.window.close();
});
test('drafts never cross users; blocked storage still protects an edited form; logout removes tab drafts',()=>{
 const first=harness();first.change('title','Private text');first.w.CRMFormDrafts.clearUser();assert.equal(first.w.sessionStorage.length,0);
 const second=harness();Object.defineProperty(second.w,'sessionStorage',{value:{getItem(){throw Error('denied');},setItem(){throw Error('denied');},removeItem(){}}});second.change('title','Still edited');assert.match(second.form.textContent,/Не удалось сохранить/);
 const event=new second.w.Event('beforeunload',{cancelable:true});second.w.dispatchEvent(event);assert.equal(event.defaultPrevented,true);
 first.dom.window.close();second.dom.window.close();
});
test('repeated contact/visit rows are recovered through adapters; a newer visit blocks destructive recovery',()=>{
 const first=harness();let rows=[{comment:'old'}];first.w.CRMFormDrafts.configure(first.form,{capture:()=>({visits:rows}),restore:x=>{if(x.visits)rows=x.visits;}});first.w.CRMFormDrafts.start(first.form);
 rows=[{comment:'edited'}];first.w.CRMFormDrafts.touch(first.form);
 const next=harness(first.stored());let current=[{comment:'old'},{comment:'new visit'}];next.w.CRMFormDrafts.configure(next.form,{capture:()=>({visits:current}),restore:x=>{current=x.visits;}});next.w.CRMFormDrafts.start(next.form);
 [...next.form.querySelectorAll('button')].find(b=>b.textContent==='Восстановить').click();assert.equal(current.length,2);assert.match(next.form.textContent,/Данные изменились/);
 first.dom.window.close();next.dom.window.close();
});
