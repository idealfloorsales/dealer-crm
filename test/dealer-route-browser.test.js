'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),http=require('node:http'),fs=require('node:fs/promises'),path=require('node:path');
const {chromium}=require('playwright-core'),fixture=require('./fixtures/dealer-route');
test('production route dialog: mobile containment, ordering, undo, navigation and cancelled geolocation',{timeout:120000},async()=>{
 const app=http.createServer(async(req,res)=>{try{
  const url=new URL(req.url,'http://local');
  if(url.pathname==='/'){res.setHeader('Content-Type','text/html;charset=utf-8');return res.end(fixture.html());}
  if(url.pathname==='/fixture-route.js'){res.setHeader('Content-Type','text/javascript');return res.end(fixture.fixture());}
  const file=url.pathname==='/fixture-bootstrap.js'?require.resolve('bootstrap/dist/js/bootstrap.bundle.min.js'):path.resolve(fixture.root,'.'+url.pathname);
  if(!file.startsWith(fixture.root+path.sep)&&url.pathname!=='/fixture-bootstrap.js')throw Error();
  res.setHeader('Content-Type',file.endsWith('.css')?'text/css':file.endsWith('.js')?'text/javascript':'application/octet-stream');res.end(await fs.readFile(file));
 }catch{res.statusCode=404;res.end();}});
 await new Promise(resolve=>app.listen(0,'127.0.0.1',resolve));const base='http://127.0.0.1:'+app.address().port;let browser;
 try{
  browser=await chromium.launch({executablePath:process.env.CRM_CHROME||'/usr/bin/google-chrome',headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
  for(const [width,height] of [[320,740],[390,844],[844,390],[1366,900]])for(const theme of ['light','dark']){
   const context=await browser.newContext({viewport:{width,height},reducedMotion:'reduce'});
   await context.route('**/*',route=>{
    const url=new URL(route.request().url());if(url.origin===base)return route.continue();
    if(url.hostname==='cdn.jsdelivr.net'&&url.pathname.includes('/bootstrap@')&&url.pathname.endsWith('/bootstrap.min.css'))return route.fulfill({path:require.resolve('bootstrap/dist/css/bootstrap.min.css'),contentType:'text/css'});
    return route.abort();
   });
   const page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
   await page.addInitScript(()=>{
    window.geoCalls=0;Object.defineProperty(navigator,'geolocation',{value:{getCurrentPosition:(ok,fail)=>{window.geoCalls++;window.geoSuccess=ok;window.geoFail=fail;}}});
    window.open=url=>{window.navigationUrl=url;};
   });
   await page.goto(base,{waitUntil:'load'});await page.waitForSelector('#dealer-route-modal.show');
   await page.evaluate(theme=>document.documentElement.dataset.crmTheme=theme,theme);
   const modal=page.locator('#dealer-route-modal'),rows=modal.locator('[data-route-id]');assert.equal(await rows.count(),14);
   assert.equal(await page.evaluate(()=>window.geoCalls),0);
   assert.equal(await modal.locator('.dealer-route-missing-label').count(),4);
   assert.equal(await modal.locator('.dealer-route-row-main img').count(),0);
   const geometry=()=>page.evaluate(()=>{
    const rows=[...document.querySelectorAll('.dealer-route-row')];
    return rows.every((row,i)=>{
     const r=row.getBoundingClientRect();
     return [...row.querySelectorAll('button')].every(b=>{const v=b.getBoundingClientRect();return v.top>=r.top-1&&v.bottom<=r.bottom+1&&v.left>=r.left-1&&v.right<=r.right+1;})&&(!rows[i+1]||r.bottom<=rows[i+1].getBoundingClientRect().top);
    });
   });
   assert.ok(await geometry(),'buttons contained within their own rows');
   const initial=await page.evaluate(()=>routeFixture.ids());
   assert.equal(await page.locator('#dealer-route-start option[value="route-12"]').count(),0);
   await page.locator('#dealer-route-start').selectOption('route-9');
   await page.locator('#dealer-route-sort').click();
   const sorted=await page.evaluate(()=>routeFixture.ids());
   assert.equal(sorted[0],'route-9');assert.deepEqual(sorted.slice(-4),['route-0','route-4','route-8','route-12']);
   assert.deepEqual(sorted.slice().sort(),initial.slice().sort());
   assert.deepEqual(await page.evaluate(()=>JSON.parse(localStorage.getItem('dealer_route_v1'))),sorted);
   await page.locator('#dealer-route-undo').click();assert.deepEqual(await page.evaluate(()=>routeFixture.ids()),initial);
   await rows.first().locator('[data-route-action="down"]').click();
   assert.deepEqual((await page.evaluate(()=>routeFixture.ids())).slice(0,2),['route-1','route-0']);
   await page.evaluate(()=>routeFixture.reset());
   await page.locator('#dealer-route-start').selectOption('@location');await page.locator('#dealer-route-sort').click();
   await page.evaluate(()=>window.geoFail({code:1}));
   await page.waitForFunction(()=>!document.getElementById('dealer-route-sort').disabled);
   assert.match(await page.locator('#dealer-route-status').textContent(),/запрещён/);
   assert.deepEqual(await page.evaluate(()=>routeFixture.ids()),initial);
   await page.locator('#dealer-route-sort').click();
   await rows.first().locator('[data-route-action="remove"]').click();
   await page.evaluate(()=>window.geoSuccess({coords:{latitude:51.01,longitude:71.01}}));
   assert.equal((await page.evaluate(()=>routeFixture.ids())).includes('route-0'),false);
   assert.equal(await rows.count(),13);
   await page.locator('#dealer-route-start').selectOption('@location');await page.locator('#dealer-route-sort').click();
   await page.evaluate(()=>window.geoSuccess({coords:{latitude:51.009,longitude:71.01}}));
   await page.waitForFunction(()=>!document.getElementById('dealer-route-sort').disabled);
   assert.equal(await rows.count(),13);assert.ok(await geometry());
   await page.locator('#dealer-route-open').click();
   assert.match(await page.evaluate(()=>window.navigationUrl),/^https:\/\/2gis.kz\/astana\/directions\/points\//);
   const url=decodeURIComponent(await page.evaluate(()=>window.navigationUrl));assert.equal(url.split(';').length,10);
   await rows.last().scrollIntoViewIfNeeded();assert.ok(await geometry());
   const footer=await page.locator('#dealer-route-modal .modal-footer').boundingBox();
   assert.ok(footer.x>=0&&footer.x+footer.width<=width+1&&footer.y>=0&&footer.y+footer.height<=height+1,'footer fits viewport');
   if(process.env.CRM_UI_SCREENSHOTS){await fs.mkdir(process.env.CRM_UI_SCREENSHOTS,{recursive:true});await page.screenshot({path:path.join(process.env.CRM_UI_SCREENSHOTS,'dealer-route-'+width+'-'+theme+'.png')});}
   await page.locator('#dealer-route-start').selectOption('@location');await page.locator('#dealer-route-sort').click();
   const beforeClose=await page.evaluate(()=>routeFixture.ids());
   await page.locator('#dealer-route-modal [data-bs-dismiss="modal"]').click();
   await page.evaluate(()=>window.geoSuccess({coords:{latitude:51,longitude:71}}));
   assert.deepEqual(await page.evaluate(()=>routeFixture.ids()),beforeClose);
   assert.equal(await page.locator('#dealer-route-status').textContent(),'');
   await page.waitForSelector('#dealer-route-modal',{state:'hidden'});
   await page.evaluate(()=>{routeFixture.render();bootstrap.Modal.getInstance(document.getElementById('dealer-route-modal')).show();});
   await page.waitForSelector('#dealer-route-modal.show');
   await page.locator('#dealer-route-clear-modal').click();assert.equal(await rows.count(),0);
   assert.equal(await page.locator('#dealer-route-open').isDisabled(),true);assert.match(await page.locator('#dealer-route-open').textContent(),/· 0/);
   assert.deepEqual(errors,[]);console.log('Route verified: '+width+' / '+theme);await context.close();
  }
 }finally{if(browser)await browser.close();await new Promise(resolve=>app.close(resolve));}
});
