'use strict';
// Actual Instagram markup/scripts and disposable records; never production data.
const test=require('node:test'),assert=require('node:assert/strict'),http=require('node:http'),fs=require('node:fs/promises'),path=require('node:path');
const {chromium}=require('playwright-core');
const root=path.resolve(__dirname,'../public');
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jVb0AAAAASUVORK5CYII=','base64');
function fixture(){
 const post=(id,kind,ideal,brands,extra={})=>({id,username:'shop',day:'2026-12-05',kind,ideal,brands,skus:[],namedSkus:[],url:'https://www.instagram.com/'+(kind==='story'?'stories/shop/':kind==='reel'?'reel/':'p/')+id+'/',
  visual:{status:'no_match'},competitorStatus:'complete',...extra});
 const sets=[[],[post('111111','story',true,[],{archive:{state:'stored',files:[{index:0,role:'url',video:false,url:'/api/instagram/report/media/shop/111111/0'}]}})],
  [post('222222','reel',false,['RIMI'])],[post('333333','post',true,[]),post('444444','story',false,['RIMI'])],
  [post('555555','story',false,[],{visual:{status:'queued'},competitorStatus:'queued',archive:{state:'queued'}})]];
 return {month:'2026-12',rows:sets.map((posts,i)=>({id:'dealer'+i,name:['Без публикаций','Наши сторис','Конкурент Reels','Оба бренда','Обработка'][i],
  code:'IF00'+i,city:'Астана',usernames:i?['shop'+i]:[],username:i?'shop'+i:'',displayed:[],recordedCompetitors:[],daily:[],posts,
  coverage:{total:i?1:0,checked:0,accounts:i?[{username:'shop'+i,checked:false}]:[]},previousCoverage:{total:1,checked:0}})),
  catalog:[],canReview:true,canMatrix:true,canCompetitors:true,canSales:false,canImport:false,competitorNames:['RIMI'],connection:{connected:false},stories:{configured:true,state:'completed',intervalHours:24,accounts:[]}};
}
test('Instagram publication/format filters, counters, archive viewer and layouts work in both themes and sizes',{timeout:120000},async()=>{
 const data=fixture(),requests=[],errors=[];
 const app=http.createServer(async(req,res)=>{
  try{
   const u=new URL(req.url,'http://fixture');
   if(u.pathname.startsWith('/api/')){
    requests.push({path:u.pathname,method:req.method});assert.equal(req.method,'GET');
    if(u.pathname.includes('/media/')){res.setHeader('Content-Type','image/png');return res.end(png);}
    res.setHeader('Content-Type','application/json');return res.end(JSON.stringify(data));
   }
   const file=path.resolve(root,'.'+u.pathname);if(!file.startsWith(root+path.sep))throw Error('path');
   if(u.pathname==='/instagram-report.html'){
    let html=await fs.readFile(file,'utf8');html=html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,'').replace(/<html\b/i,'<html data-crm-theme="'+u.searchParams.get('theme')+'"');
    const setup='<script>window.CRMAuth={ready:Promise.resolve(),can:()=>true};window.InstagramSalesImport={bind(){}};</script><script src="/instagram-accounts.js"></script><script src="/instagram-report.js"></script>';
    res.setHeader('Content-Type','text/html;charset=utf-8');return res.end(html.replace('</body>',setup+'</body>'));
   }
   res.setHeader('Content-Type',file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':'application/octet-stream');res.end(await fs.readFile(file));
  }catch(error){res.statusCode=500;res.end(error.message);}
 });
 await new Promise(resolve=>app.listen(0,'127.0.0.1',resolve));const base='http://127.0.0.1:'+app.address().port;let browser;
 try{
  browser=await chromium.launch({executablePath:process.env.CRM_CHROME||'/usr/bin/google-chrome',headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
  for(const width of [1366,390])for(const theme of ['light','dark']){
   const context=await browser.newContext({viewport:{width,height:900},reducedMotion:'reduce'});
   await context.route('**/*',route=>{const u=new URL(route.request().url());if(u.origin===base)return route.continue();
    if(u.pathname.endsWith('/bootstrap.min.css'))return route.fulfill({path:require.resolve('bootstrap/dist/css/bootstrap.min.css'),contentType:'text/css'});return route.abort();});
   const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));
   await page.goto(base+'/instagram-report.html?theme='+theme+'&month=2026-12');await page.waitForSelector('.ig-presence-tab');
   const count=()=>page.locator('#ig-results > details').count();assert.equal(await count(),5);
   for(const [focus,total] of [['published',4],['own',2],['rivals',2],['both',1],['queued',1]]){
    await page.locator('#ig-focus').selectOption(focus);assert.equal(await count(),total,focus);
    assert.equal(await page.locator('.ig-presence-tab[aria-pressed=true] b').textContent(),String(total));
   }
   await page.locator('#ig-focus').selectOption('archived');assert.equal(await count(),1);
   await page.locator('#ig-focus').selectOption('published');await page.locator('#ig-format').selectOption('story');assert.equal(await count(),3);
   await page.locator('#ig-focus').selectOption('own');assert.equal(await count(),1);
   assert.match(await page.locator('#ig-results').innerText(),/Наши сторис/);
   await page.locator('#ig-results > details > summary').click();await page.getByText('Все полученные материалы за месяц',{exact:true}).click();
   await page.getByRole('button',{name:'Открыть сохранённое фото'}).click();await page.waitForSelector('.ig-media-dialog img');
   await page.waitForFunction(()=>document.querySelector('.ig-media-dialog img')?.naturalWidth>0);
   assert.ok(await page.locator('.ig-media-dialog').evaluate(e=>e.getBoundingClientRect().right<=innerWidth));
   await page.locator('.ig-media-dialog').getByRole('button',{name:'Закрыть'}).click();
   await page.locator('#ig-clear-view').click();assert.equal(await count(),5);assert.equal(await page.locator('#ig-format').inputValue(),'');
   assert.ok(await page.locator('#home-instagram').evaluate(e=>e.scrollWidth<=e.clientWidth+2),'no horizontal overflow '+width+' '+theme);
   if(process.env.CRM_UI_SCREENSHOTS){await page.evaluate(()=>window.scrollTo(0,0));await fs.mkdir(process.env.CRM_UI_SCREENSHOTS,{recursive:true});await page.screenshot({path:path.join(process.env.CRM_UI_SCREENSHOTS,'instagram-automation-'+width+'-'+theme+'.png')});}
   await context.close();
  }
  assert.deepEqual(errors,[]);assert.ok(requests.some(r=>r.path.includes('/media/')));
 }finally{if(browser)await browser.close();await new Promise(resolve=>app.close(resolve));}
});
