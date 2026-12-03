'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),http=require('node:http'),fs=require('node:fs/promises'),path=require('node:path'),{chromium}=require('playwright-core');
const root=path.resolve(__dirname,'../public');
test('real dealer form: mobile/desktop drafts, discard guard, safe reload and stale-field comparison',{timeout:120000},async()=>{
 const app=http.createServer(async(req,res)=>{try{
  const url=new URL(req.url,'http://fixture');
  if(url.pathname==='/'){
   let html=await fs.readFile(path.join(root,'index.html'),'utf8');html=html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,'');
   const permissions=await fs.readFile(path.join(root,'permissions.js'),'utf8');
   const themeStyles=permissions.slice(permissions.indexOf('    function ensureThemeStyles()'),permissions.indexOf('    function ensureMotionStyles()'));
   const scripts='<script>'+themeStyles+'ensureThemeStyles();</script><script src="/bootstrap-fixture.js"></script><script>window.CRMAuth={user:{id:"fixture-user"}};</script><script src="/form-drafts.js"></script><script>document.getElementById("edit_db_id").value="fixture-record";document.getElementById("edit_name").value='+JSON.stringify(url.searchParams.has('changed')?'Изменено коллегой':'Исходный дилер')+';window.fixtureModal=new bootstrap.Modal(document.getElementById("edit-modal"));fixtureModal.show();</script>';
   res.setHeader('Content-Type','text/html;charset=utf-8');return res.end(html.replace('</head>','<link rel="stylesheet" href="/ui-motion.css"></head>').replace('</body>',scripts+'</body>'));
  }
  const file=url.pathname==='/bootstrap-fixture.js'?require.resolve('bootstrap/dist/js/bootstrap.bundle.min.js'):path.resolve(root,'.'+url.pathname);
  if(!file.startsWith(root+path.sep)&&url.pathname!=='/bootstrap-fixture.js')throw Error();
  res.setHeader('Content-Type',file.endsWith('.css')?'text/css':file.endsWith('.js')?'text/javascript':'application/octet-stream');res.end(await fs.readFile(file));
 }catch{res.statusCode=404;res.end();}});
 await new Promise(resolve=>app.listen(0,'127.0.0.1',resolve));const base='http://127.0.0.1:'+app.address().port;let browser;
 try{
  browser=await chromium.launch({executablePath:process.env.CRM_CHROME||'/usr/bin/google-chrome',headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
  for(const width of [390,1366])for(const theme of ['light','dark']){
   const context=await browser.newContext({viewport:{width,height:900},reducedMotion:'reduce'});
   await context.addInitScript(theme=>document.addEventListener('DOMContentLoaded',()=>{document.documentElement.dataset.crmTheme=theme;}),theme);
   await context.route('**/*',route=>{
    const url=new URL(route.request().url());if(url.origin===base)return route.continue();
    if(url.hostname==='cdn.jsdelivr.net'&&url.pathname.includes('/bootstrap@')&&url.pathname.endsWith('/bootstrap.min.css'))return route.fulfill({path:require.resolve('bootstrap/dist/css/bootstrap.min.css'),contentType:'text/css'});
    if(url.hostname==='cdn.jsdelivr.net'&&url.pathname.includes('/bootstrap-icons@')){
     const asset=url.pathname.split('/font/')[1];if(asset)return route.fulfill({path:path.join(path.dirname(require.resolve('bootstrap-icons/package.json')),'font',asset)});
    }
    return route.abort();
   });
   const page=await context.newPage(),errors=[];let permitClose=false;
   page.on('pageerror',e=>errors.push(e.message));page.on('dialog',dialog=>dialog.type()==='beforeunload'||permitClose?dialog.accept():dialog.dismiss());
   await page.goto(base);await page.waitForSelector('#edit-modal.show');await page.evaluate(theme=>document.documentElement.dataset.crmTheme=theme,theme);
   await page.locator('#edit_name').fill('Мой несохранённый ввод');await page.waitForSelector('.crm-draft-notice');
   const notice=await page.locator('.crm-draft-notice').boundingBox();assert.ok(notice.x>=0&&notice.x+notice.width<=width+1);
   await page.locator('#edit-modal [data-bs-dismiss="modal"]').first().click();assert.equal(await page.locator('#edit-modal').isVisible(),true);
   permitClose=true;await page.locator('#edit-modal [data-bs-dismiss="modal"]').first().click();await page.waitForSelector('#edit-modal',{state:'hidden'});
   await page.reload();await page.waitForSelector('#edit-modal.show');
   await page.getByRole('button',{name:'Восстановить',exact:true}).click();assert.equal(await page.locator('#edit_name').inputValue(),'Мой несохранённый ввод');assert.equal(await page.locator('#edit_db_id').inputValue(),'fixture-record');
   await page.goto(base+'/?changed=1');await page.waitForSelector('#edit-modal.show');
   await page.getByRole('button',{name:'Восстановить',exact:true}).click();assert.equal(await page.locator('#edit_name').inputValue(),'Изменено коллегой');assert.match(await page.locator('.crm-draft-notice').textContent(),/Данные изменились/);
   await page.getByRole('button',{name:'Показать черновик',exact:true}).click();assert.match(await page.locator('.crm-draft-review textarea').inputValue(),/Мой несохранённый ввод/);
   if(process.env.CRM_UI_SCREENSHOTS){await fs.mkdir(process.env.CRM_UI_SCREENSHOTS,{recursive:true});await page.screenshot({path:path.join(process.env.CRM_UI_SCREENSHOTS,'draft-guard-'+width+'-'+theme+'.png')});}
   await page.evaluate(()=>{CRMFormDrafts.saved(document.getElementById('edit-dealer-form'));fixtureModal.hide();});await page.waitForSelector('#edit-modal',{state:'hidden'});assert.equal(await page.evaluate(()=>sessionStorage.length),0);
   assert.deepEqual(errors,[]);console.log('Draft guard verified: '+width+' / '+theme);await context.close();
  }
 }finally{if(browser)await browser.close();await new Promise(resolve=>app.close(resolve));}
});
