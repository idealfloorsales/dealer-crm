'use strict';
// Real page markup and local CSS; no live CRM, login token or dealer records.
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),fsp=require('node:fs/promises'),path=require('node:path'),http=require('node:http');
const {chromium}=require('playwright-core');
const root=path.resolve(__dirname,'../public');
const pages=['index','dealer','sales','products','report','reclamations','workshop','pricing','competitors','instagram-report','knowledge','users','map','audit','login'];
const mime={'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.gif':'image/gif','.svg':'image/svg+xml','.woff2':'font/woff2'};
const bootstrap=require.resolve('bootstrap/dist/css/bootstrap.min.css');
const bootstrapJS=require.resolve('bootstrap/dist/js/bootstrap.bundle.min.js');
const iconRoot=path.dirname(require.resolve('bootstrap-icons/font/bootstrap-icons.min.css'));
const rgb=hex=>'rgb('+hex.match(/[a-f0-9]{2}/gi).map(x=>parseInt(x,16)).join(', ')+')';
function luminance(value){const c=value.match(/[\d.]+/g).slice(0,3).map(x=>{const n=Number(x)/255;return n<=.04045?n/12.92:((n+.055)/1.055)**2.4;});return .2126*c[0]+.7152*c[1]+.0722*c[2];}
function ratio(a,b){const x=luminance(a),y=luminance(b);return (Math.max(x,y)+.05)/(Math.min(x,y)+.05);}
test('all 15 CRM screens load in Chromium at desktop/mobile sizes and both themes; shared controls keep contrast and dimensions',{timeout:300000},async()=>{
 const server=http.createServer(async(req,res)=>{
  try{
   const url=new URL(req.url,'http://127.0.0.1'),file=path.resolve(root,'.'+decodeURIComponent(url.pathname));
   if(!file.startsWith(root+path.sep)){res.writeHead(404).end();return;}
   const type=path.extname(file);
   if(type==='.html'){
    let html=await fsp.readFile(file,'utf8');
    html=html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,'').replace(/<html\b/i,'<html data-crm-theme="'+(url.searchParams.get('theme')==='dark'?'dark':'light')+'"');
    res.writeHead(200,{'Content-Type':mime[type]});res.end(html.replace('</head>','<link rel="stylesheet" href="/ui-motion.css"></head>'));return;
   }
   if(!Object.hasOwn(mime,type)){res.writeHead(404).end();return;}
   const stat=await fsp.stat(file);if(!stat.isFile()){res.writeHead(404).end();return;}
   res.writeHead(200,{'Content-Type':mime[type],'Content-Length':stat.size,'Cache-Control':'public, max-age=600'});fs.createReadStream(file).pipe(res);
  }catch(_){res.writeHead(404).end();}
 });
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const base='http://127.0.0.1:'+server.address().port;
 let browser;
 try{
  browser=await chromium.launch({executablePath:process.env.CRM_CHROME||'/usr/bin/google-chrome',headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
  for(const width of [1366,390])for(const theme of ['light','dark']){
   const context=await browser.newContext({viewport:{width,height:width===390?844:900},colorScheme:theme,reducedMotion:'reduce',deviceScaleFactor:1});
   await context.route('**/*',async route=>{
    const u=new URL(route.request().url());
    if(u.origin===base)return route.continue();
    if(u.hostname==='cdn.jsdelivr.net'&&u.pathname.includes('/bootstrap@')&&u.pathname.endsWith('/bootstrap.min.css'))return route.fulfill({path:bootstrap,contentType:'text/css'});
    if(u.hostname==='cdn.jsdelivr.net'&&u.pathname.includes('/bootstrap-icons@')){
      const target=path.resolve(iconRoot,u.pathname.slice(u.pathname.indexOf('/font/')+6));
      if(target.startsWith(iconRoot+path.sep)&&fs.existsSync(target))return route.fulfill({path:target,contentType:mime[path.extname(target)]||'application/octet-stream'});
    }
    return route.abort();
   });
   const page=await context.newPage();
   for(const screen of pages){
    const label=screen+' / '+width+' / '+theme;
    await page.goto(base+'/'+screen+'.html?theme='+theme,{waitUntil:'load',timeout:15000});
    const result=await page.evaluate(()=>{
      const token=name=>getComputedStyle(document.documentElement).getPropertyValue(name).trim();
      const cssLoaded=[...document.styleSheets].some(s=>s.href?.includes('/ui-consistency.css'));
      const existingWidth=document.documentElement.scrollWidth;
      const probe=document.createElement('section');probe.id='design-probe';probe.style.cssText='position:fixed;z-index:99999;top:0;left:8px;right:8px;max-width:500px;padding:8px';
      probe.innerHTML='<div class="market-controls"><label>Период <input type="month" class="form-control"></label><button class="team-secondary" type="button">Обновить</button></div><div class="market-tabs"><button aria-selected="true">Аналитика</button><button aria-selected="false">Мониторинг</button></div><div class="crm-workspace-tabs"><button class="active" aria-pressed="true">Управление</button><button aria-pressed="false">Команда</button></div><section class="quality-shell" hidden>Hidden</section><div class="crm-toast"><span class="crm-toast-title">Информация</span><span class="crm-toast-message">Проверка читаемости</span></div><a class="crm-workspace-back">Дилеры</a>';
      document.body.appendChild(probe);
      const style=(selector)=>{const el=probe.querySelector(selector),s=getComputedStyle(el),r=el.getBoundingClientRect();return {radius:s.borderTopLeftRadius,color:s.color,bg:s.backgroundColor,height:s.minHeight,display:s.display,width:r.width,right:r.right};};
      const data={cssLoaded,card:style('.market-controls'),input:style('input'),active:style('.market-tabs [aria-selected=true]'),employeeActive:style('.crm-workspace-tabs .active'),hidden:style('.quality-shell'),toast:style('.crm-toast'),toastTitle:style('.crm-toast-title'),toastMessage:style('.crm-toast-message'),back:style('.crm-workspace-back'),token:token('--crm-ui-card-radius'),existingWidth};
      probe.remove();return data;
    });
    assert.equal(result.cssLoaded,true,label);
    assert.equal(result.token,'16px',label);
    assert.equal(result.card.radius,'16px',label);assert.equal(result.input.radius,'11px',label);
    assert.equal(result.input.height,'42px',label);
    assert.equal(result.card.bg,rgb(theme==='dark'?'191a1f':'ffffff'),label);
    assert.equal(result.active.bg,rgb(theme==='dark'?'e6e4e2':'292a30'),label);
    assert.equal(result.employeeActive.bg,result.active.bg,label);
    assert.ok(ratio(result.active.color,result.active.bg)>=4.5,label+' active tab contrast');
    assert.ok(ratio(result.employeeActive.color,result.employeeActive.bg)>=4.5,label+' employee tab contrast');
    assert.equal(result.hidden.display,'none',label);
    assert.ok(ratio(result.toastTitle.color,result.toast.bg)>=4.5,label+' toast title contrast');
    assert.ok(ratio(result.toastMessage.color,result.toast.bg)>=4.5,label+' toast message contrast');
    if(theme==='dark'&&screen==='instagram-report')assert.ok(ratio(result.back.color,rgb('101114'))>=4.5,label+' back link contrast');
    if(screen==='dealer'){const tabs=await page.locator('#dealerTab .nav-link').evaluateAll(nodes=>nodes.map(n=>n.getBoundingClientRect().y));assert.ok(Math.max(...tabs)-Math.min(...tabs)<2,label+' profile tabs stay on one row');}
    assert.ok(result.card.right<=width,label+' probe overflows viewport');
    const modalIds=await page.locator('.modal[id]').evaluateAll(nodes=>nodes.map(n=>n.id));
    if(modalIds.length){
     await page.addScriptTag({path:bootstrapJS});
     await page.addStyleTag({content:'.modal,.modal-dialog,.modal-backdrop{transition:none!important;animation:none!important}'});
     for(const id of modalIds){
      const report=await page.evaluate(async id=>{
       const node=document.getElementById(id);
       const ancestors=[];let parent=node.parentElement;
       while(parent&&parent!==document.body){if(parent.hidden){ancestors.push(parent);parent.hidden=false;}parent=parent.parentElement;}
       const wait=(event,action)=>new Promise((resolve,reject)=>{
        const timer=setTimeout(()=>reject(Error('modal event timeout: '+id+' '+event)),2500);
        node.addEventListener(event,()=>{clearTimeout(timer);resolve();},{once:true});action();
       });
       const modal=bootstrap.Modal.getOrCreateInstance(node);
       await wait('shown.bs.modal',()=>modal.show());
       const content=node.querySelector('.modal-content');
       const bounds=content?.getBoundingClientRect(),field=node.querySelector('.modal-body input.form-control:not([type=hidden]):not([type=checkbox]):not([type=radio]),.modal-body textarea.form-control,.modal-body select.form-select');
       const fieldSize=field?parseFloat(getComputedStyle(field).fontSize):null;
       const visible=node.classList.contains('show')&&bounds&&bounds.width>0&&bounds.height>0;
       await wait('hidden.bs.modal',()=>modal.hide());
       modal.dispose();ancestors.forEach(p=>p.hidden=true);
       return {visible,left:bounds?.left,right:bounds?.right,fieldSize,hidden:getComputedStyle(node).display==='none',backdrops:document.querySelectorAll('.modal-backdrop').length,locked:document.body.classList.contains('modal-open')};
      },id);
      const name=label+' / '+id;
      assert.ok(report.visible,name+' not visible');
      assert.ok(report.left>=-2&&report.right<=width+2,name+' dialog outside viewport: '+JSON.stringify(report));
      assert.equal(report.hidden,true,name+' did not close');
      assert.equal(report.backdrops,0,name+' stale backdrop');assert.equal(report.locked,false,name+' scroll locked');
      if(report.fieldSize!==null&&!['imageModal','fullscreen-modal','ws-print-modal'].includes(id))assert.ok(report.fieldSize>=12,name+' tiny input: '+report.fieldSize);
      console.log('CRM modal verified: '+name);
     }
    }
    console.log('CRM screen verified: '+label+'; original static page width='+result.existingWidth);
    if(process.env.CRM_UI_SCREENSHOTS&&((width===1366&&theme==='light')||(width===390&&theme==='dark'))){
      await fsp.mkdir(process.env.CRM_UI_SCREENSHOTS,{recursive:true});
      await page.screenshot({path:path.join(process.env.CRM_UI_SCREENSHOTS,screen+'-'+width+'-'+theme+'.png'),animations:'disabled',timeout:10000});
    }
   }
   await context.close();
  }
 }finally{if(browser)await browser.close();await new Promise(r=>server.close(r));}
});
