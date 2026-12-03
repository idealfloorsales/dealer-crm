'use strict';
// Real sales page and scripts, disposable API fixtures, no production credentials.
const test=require('node:test'),assert=require('node:assert/strict'),http=require('node:http'),fs=require('node:fs/promises'),path=require('node:path');
const {chromium}=require('playwright-core'),{fixture}=require('./fixtures/sales-radar');
const root=path.resolve(__dirname,'../public');
test('actual radar buttons show 7 declining, 4 critical and 10 growing dealers in desktop/mobile light/dark layouts',{timeout:120000},async()=>{
 const data=fixture(),errors=[],requests=[];
 const markupName='<img src=x onerror=alert(1)>';data.dealers[0].name=markupName;data.dealers[0].responsible='regional_regions';
 const app=http.createServer(async(req,res)=>{
  const url=new URL(req.url,'http://localhost');
  res.setHeader('Cache-Control','no-store');
  try{
   if(url.pathname.startsWith('/api/')){
    requests.push(url.pathname+url.search);res.setHeader('Content-Type','application/json');
    if(url.pathname==='/api/dealers')return res.end(JSON.stringify(data.dealers));
    if(url.pathname==='/api/sectors')return res.end('[]');
    if(url.pathname==='/api/sales'){
     const month=url.searchParams.get('month');return res.end(JSON.stringify(month?data.rows.filter(r=>r.month===month):data.rows));
    }
    res.statusCode=404;return res.end('{}');
   }
   if(url.pathname==='/sales.html'){
    let html=await fs.readFile(path.join(root,'sales.html'),'utf8');
    html=html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,'').replace(/<html\b/i,'<html data-crm-theme="'+(url.searchParams.get('theme')==='dark'?'dark':'light')+'"');
    const setup='<script src="/fixture-bootstrap.js"></script><script>const FixtureDate=Date;Date=class extends FixtureDate{constructor(...args){super(...(args.length?args:["2026-12-02T06:00:00Z"]));}static now(){return +new FixtureDate("2026-12-02T06:00:00Z");}};window.CRMAuth={ready:Promise.resolve(),user:{role:"manager"},can:()=>true};window.CRMUI={readStoredJSON:(_key,fallback)=>fallback};window.showToast=()=>{};</script><script src="/display-labels.js"></script><script src="/sales-changes.js"></script><script src="/sales-radar.js"></script><script src="/sales.js"></script>';
    res.setHeader('Content-Type','text/html;charset=utf-8');return res.end(html.replace('</body>',setup+'</body>'));
   }
   const file=url.pathname==='/fixture-bootstrap.js'?require.resolve('bootstrap/dist/js/bootstrap.bundle.min.js'):path.resolve(root,'.'+url.pathname);
   if(!file.startsWith(root+path.sep)&&url.pathname!=='/fixture-bootstrap.js'){res.statusCode=404;return res.end();}
   res.setHeader('Content-Type',file.endsWith('.css')?'text/css':file.endsWith('.js')?'text/javascript':'application/octet-stream');res.end(await fs.readFile(file));
  }catch(error){res.statusCode=404;res.end();}
 });
 await new Promise(resolve=>app.listen(0,'127.0.0.1',resolve));
 const base='http://127.0.0.1:'+app.address().port;let browser;
 try{
  browser=await chromium.launch({executablePath:process.env.CRM_CHROME||'/usr/bin/google-chrome',headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
  for(const width of [1366,390])for(const theme of ['light','dark']){
   const context=await browser.newContext({viewport:{width,height:900},colorScheme:theme,reducedMotion:'reduce'});
   await context.route('**/*',async route=>{
    const u=new URL(route.request().url());
    if(u.origin===base)return route.continue();
    if(u.hostname==='cdn.jsdelivr.net'&&u.pathname.includes('/bootstrap@')&&u.pathname.endsWith('/bootstrap.min.css'))return route.fulfill({path:require.resolve('bootstrap/dist/css/bootstrap.min.css'),contentType:'text/css'});
    return route.abort();
   });
   const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));
   await page.goto(base+'/sales.html?theme='+theme,{waitUntil:'load'});
   await page.waitForFunction(()=>document.querySelector('#save-btn')?.disabled===false);
   await page.getByRole('tab',{name:'Радар продаж'}).click();
   await page.waitForSelector('[data-radar-dealer]');
   const count=()=>page.locator('#sales-intelligence-list > [data-radar-dealer]').count();
   const button=key=>page.locator('button[data-radar-filter="'+key+'"]');
   assert.equal(await count(),26);assert.ok((await page.locator('#sales-intelligence-list').innerText()).includes('Регионы'));assert.ok(!(await page.locator('#sales-intelligence-list').innerText()).includes('regional_regions'));
   for(const [key,n] of [['all',26],['compared',22],['decline',7],['critical',4],['growth',10],['unavailable',4]]){
    assert.equal(await button(key).locator('strong').textContent(),String(n));
    await button(key).click();assert.equal(await count(),n);
    assert.equal(await button(key).getAttribute('aria-pressed'),'true');
    assert.match(await page.locator('#sales-radar-results').textContent(),new RegExp('показано '+n+' из '+n));
    const ids=await page.locator('[data-radar-dealer]').evaluateAll(nodes=>nodes.map(n=>n.dataset.radarDealer));
    assert.equal(new Set(ids).size,n);
   }
   await page.locator('#sales-radar-filter').selectOption('stable');assert.equal(await count(),3);
   await page.locator('#sales-radar-search').fill('Стабильный 1');assert.equal(await count(),1);
   await button('decline').click();assert.equal(await count(),7);assert.equal(await page.locator('#sales-radar-search').inputValue(),'');
   await page.locator('[data-radar-region]').first().click();assert.equal(await count(),7);
   await page.getByRole('button',{name:'Сбросить',exact:true}).click();assert.equal(await count(),26);assert.ok((await page.locator('#sales-intelligence-list').innerText()).includes('Регионы'));assert.ok(!(await page.locator('#sales-intelligence-list').innerText()).includes('regional_regions'));
   await button('critical').focus();await page.keyboard.press('Enter');assert.equal(await count(),4);
   const focus=await page.evaluate(()=>document.activeElement?.dataset.radarFilter);assert.equal(focus,'critical');
   const bounds=await page.locator('#sales-intelligence').boundingBox();assert.ok(bounds.x>=-2&&bounds.x+bounds.width<=width+2);
   assert.equal(await page.locator('#sales-intelligence [data-radar-task]').count(),4);
   // Values such as a markup-looking dealer name are escaped by actual page rendering.
   assert.equal(await page.locator('#sales-intelligence-list img').count(),0);
   assert.equal(await page.locator('[data-radar-dealer="'+data.dealers[0].id+'"] .sales-intelligence-dealer-title a').textContent(),markupName);
   if(process.env.CRM_UI_SCREENSHOTS){
    await fs.mkdir(process.env.CRM_UI_SCREENSHOTS,{recursive:true});
    await page.locator('#sales-radar-tab').scrollIntoViewIfNeeded();
    await page.screenshot({path:path.join(process.env.CRM_UI_SCREENSHOTS,'sales-radar-'+width+'-'+theme+'.png')});
   }
   await page.locator('#month-picker').fill('2026-10');await page.locator('#month-picker').press('Tab');
   await page.waitForFunction(()=>document.querySelector('#sales-radar-period')?.textContent.startsWith('Сравнение: август 2026'));
   assert.ok(requests.some(r=>r.includes('fromMonth=2025-08')&&r.includes('toMonth=2026-10')));
   console.log('Radar interaction verified: '+width+' / '+theme);
   await context.close();
  }
  assert.deepEqual(errors,[]);assert.ok(requests.some(r=>r.includes('fromMonth=2025-09')&&r.includes('toMonth=2026-12')));
 }finally{if(browser)await browser.close();await new Promise(resolve=>app.close(resolve));}
});
