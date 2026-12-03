'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),http=require('node:http'),fs=require('node:fs/promises'),path=require('node:path'),{chromium}=require('playwright-core');
const root=path.resolve(__dirname,'../public');
test('dealer filters actually collapse on desktop/mobile and delivery matches the other controls',{timeout:120000},async()=>{
 const app=http.createServer(async(req,res)=>{try{
  const url=new URL(req.url,'http://fixture');
  if(url.pathname==='/api/delivery-conditions'){res.setHeader('Content-Type','application/json');return res.end(JSON.stringify({items:[{id:'fixture',name:'Самовывоз · предоплата 100%',aliases:[],active:true}],canManage:false}));}
  if(url.pathname==='/'){
   let html=await fs.readFile(path.join(root,'index.html'),'utf8');html=html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,'');
   const source=await fs.readFile(path.join(root,'script.js'),'utf8'),controller=source.slice(source.indexOf('    function setDealerFiltersOpen('),source.indexOf('    function setupEventListeners('));
   assert.ok(controller.includes('function bindDealerFilters'));
   const permissions=await fs.readFile(path.join(root,'permissions.js'),'utf8'),styles=permissions.slice(permissions.indexOf('    function ensureThemeStyles()'),permissions.indexOf('    function ensureMotionStyles()'));
   const scripts='<script>'+styles+'ensureThemeStyles();window.CRMAuth={ready:Promise.resolve(),user:{id:"filter-fixture"},can:()=>true};(()=>{const dealerFilterToggle=document.getElementById("dealer-filter-toggle");let dealerFiltersInitialized=false;'+controller+'bindDealerFilters();window.filterFixture={bind:bindDealerFilters,set:setDealerFiltersOpen};})();document.getElementById("filter-city").add(new Option("Астана","astana"));document.getElementById("filter-status").replaceChildren(new Option("Рабочие дилеры","working"));document.querySelectorAll("[data-quick-count]").forEach((el,i)=>el.textContent=[130,0,3,126,126][i]);</script><script src="/delivery-conditions.js?v=fixture"></script>';
   res.setHeader('Content-Type','text/html;charset=utf-8');return res.end(html.replace('</head>','<link rel="stylesheet" href="/ui-motion.css"></head>').replace('</body>',scripts+'</body>'));
  }
  const file=path.resolve(root,'.'+url.pathname);if(!file.startsWith(root+path.sep))throw Error();
  res.setHeader('Content-Type',file.endsWith('.css')?'text/css':file.endsWith('.js')?'text/javascript':'application/octet-stream');res.end(await fs.readFile(file));
 }catch(error){res.statusCode=500;res.end(error.message);}});
 await new Promise(resolve=>app.listen(0,'127.0.0.1',resolve));const base='http://127.0.0.1:'+app.address().port;let browser;
 try{
  browser=await chromium.launch({executablePath:process.env.CRM_CHROME||'/usr/bin/google-chrome',headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
  for(const width of [390,768,1024,1280,1366,1510,1920])for(const theme of ['light','dark']){
   const context=await browser.newContext({viewport:{width,height:1000},reducedMotion:'reduce'});
   await context.addInitScript(theme=>document.addEventListener('DOMContentLoaded',()=>{document.documentElement.dataset.crmTheme=theme;}),theme);
   await context.route('**/*',route=>{
    const u=new URL(route.request().url());if(u.origin===base)return route.continue();
    if(u.hostname==='cdn.jsdelivr.net'&&u.pathname.includes('/bootstrap@')&&u.pathname.endsWith('/bootstrap.min.css'))return route.fulfill({path:require.resolve('bootstrap/dist/css/bootstrap.min.css'),contentType:'text/css'});
    if(u.hostname==='cdn.jsdelivr.net'&&u.pathname.includes('/bootstrap-icons@')){const asset=u.pathname.split('/font/')[1];if(asset)return route.fulfill({path:path.join(path.dirname(require.resolve('bootstrap-icons/package.json')),'font',asset)});}
    return route.abort();
   });
   const page=await context.newPage(),errors=[];page.on('pageerror',error=>errors.push(error.message));
   await page.goto(base,{waitUntil:'load'});await page.waitForSelector('#filter-delivery',{state:'attached'});
   await page.waitForFunction(()=>[...document.styleSheets].some(s=>s.href?.includes('delivery-conditions.css')));
   const panel=page.locator('#dealer-toolbar-filters'),toggle=page.locator('#dealer-filter-toggle');
   assert.equal(await panel.isVisible(),width>=768);assert.equal(await toggle.getAttribute('aria-expanded'),String(width>=768));
   const layout=await page.evaluate(()=>{
    const selectors=['.dealer-search-field','.dealer-quick-filters','.dealer-sort-select','.dealer-filter-toggle'];
    const boxes=selectors.map(selector=>{const el=document.querySelector('.dealer-toolbar-main > '+selector),r=el.getBoundingClientRect();return{x:r.x,y:r.y,width:r.width,height:r.height,center:r.y+r.height/2,scroll:el.scrollWidth,client:el.clientWidth};});
    return boxes;
   });
   const [search,quick,sort,filter]=layout;
   assert.ok(Math.abs(sort.center-filter.center)<1.5,'sort and Filters share a row');
   if(width>=1280){for(const box of layout)assert.ok(Math.abs(box.center-search.center)<1.5,'all four controls share the desktop top row');}
   else if(width>=768){assert.ok(Math.abs(search.center-sort.center)<1.5);assert.ok(quick.y>=search.y+search.height,'quick filters use their own tablet row');}
   else {assert.ok(quick.y>=search.y+search.height);assert.ok(sort.y>=quick.y+quick.height,'mobile sorting and Filters share the final row');}
   for(let i=0;i<layout.length;i++){
    const a=layout[i];assert.ok(a.x>=0&&a.x+a.width<=width+1,'toolbar control stays inside viewport');
    for(const b of layout.slice(i+1))assert.ok(a.x+a.width<=b.x+1||b.x+b.width<=a.x+1||a.y+a.height<=b.y+1||b.y+b.height<=a.y+1,'toolbar controls do not overlap');
   }
   if(width>=1366)assert.ok(quick.scroll<=quick.client+1,'all quick-filter chips fit on a wide desktop');

   if(width<768)await toggle.click();
   assert.equal(await panel.isVisible(),true);
   const statusGroup=await page.evaluate(()=>{
    const group=document.querySelector('#dealer-toolbar-filters .dealer-filter-field'),select=group.querySelector('select'),button=group.querySelector('button');
    const g=group.getBoundingClientRect(),s=select.getBoundingClientRect(),b=button.getBoundingClientRect(),style=getComputedStyle(select),gear=getComputedStyle(button);
    return {leftGap:s.x-g.x,rightGap:g.right-b.right,seam:s.right-b.x,selectHeight:s.height,buttonHeight:b.height,groupHeight:g.height,selectRadius:style.borderTopRightRadius,buttonRadius:gear.borderTopLeftRadius,selectBorder:style.borderRightWidth,separator:gear.borderLeftWidth};
   });
   assert.ok(Math.abs(statusGroup.leftGap-1)<.1&&Math.abs(statusGroup.rightGap-1)<.1);
   assert.ok(Math.abs(statusGroup.seam)<.1,'status and gear meet at a straight divider');
   assert.equal(statusGroup.selectHeight,statusGroup.buttonHeight);assert.equal(statusGroup.selectHeight,statusGroup.groupHeight-2);
   assert.equal(statusGroup.selectRadius,'0px');assert.equal(statusGroup.buttonRadius,'0px');assert.equal(statusGroup.selectBorder,'0px');assert.equal(statusGroup.separator,'1px');
   await page.locator('#btn-manage-statuses').evaluate(button=>button.style.display='none');
   assert.ok(await page.evaluate(()=>{const s=document.getElementById('filter-status').getBoundingClientRect(),g=document.querySelector('#dealer-toolbar-filters .dealer-filter-field').getBoundingClientRect();return Math.abs(g.right-1-s.right)<.1;}),'status fills the group when settings are hidden by permissions');
   await page.locator('#btn-manage-statuses').evaluate(button=>button.style.removeProperty('display'));
   await page.locator('#filter-city').selectOption('astana');
   await page.locator('#filter-delivery > summary').click();
   await page.locator('#filter-delivery input[type="checkbox"]').nth(1).check();
   assert.equal(await page.evaluate(()=>CRMDelivery.matches('Самовывоз · предоплата 100%')),true);assert.equal(await page.evaluate(()=>CRMDelivery.matches('Доставка')),false);
   await toggle.click();assert.equal(await panel.isVisible(),false);assert.equal(await toggle.getAttribute('aria-expanded'),'false');assert.equal(await page.locator('#filter-delivery').getAttribute('open'),null);
   await page.evaluate(()=>filterFixture.bind());assert.equal(await panel.isVisible(),false);
   await toggle.focus();await page.keyboard.press('Enter');assert.equal(await panel.isVisible(),true);
   assert.equal(await page.locator('#filter-city').inputValue(),'astana');assert.equal((await page.evaluate(()=>CRMDelivery.getFilter())).length,1);
   const styles=await page.evaluate(()=>{
    const properties=['fontSize','fontFamily','fontWeight','lineHeight','height','backgroundColor','color','borderTopColor'];
    return ['#filter-city','#filter-delivery > summary'].map(selector=>{const s=getComputedStyle(document.querySelector(selector));return Object.fromEntries(properties.map(p=>[p,s[p]]));});
   });assert.deepEqual(styles[1],styles[0]);assert.equal(await page.locator('#filter-delivery .delivery-filter-icon').count(),0);
   if(process.env.CRM_UI_SCREENSHOTS){await fs.mkdir(process.env.CRM_UI_SCREENSHOTS,{recursive:true});await page.locator('.dealer-list-toolbar').scrollIntoViewIfNeeded();await page.screenshot({path:path.join(process.env.CRM_UI_SCREENSHOTS,'dealer-filters-'+width+'-'+theme+'.png')});}
   await toggle.click();await page.setViewportSize({width:width>=768?390:1558,height:1000});assert.equal(await panel.isVisible(),false);assert.deepEqual(errors,[]);
   console.log('Dealer filters verified: '+width+' / '+theme);await context.close();
  }
 }finally{if(browser)await browser.close();await new Promise(resolve=>app.close(resolve));}
});
