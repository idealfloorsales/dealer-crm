'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const {dealerGroups,displayGroups,backupGroup,stockGroup,instagramGroup,catalogGroup,install}=require('../server/data-quality');
const now=new Date('2026-12-02T08:00:00Z'),a={_id:'a'.repeat(24),dealer_id:'IF123',name:'A',city:'Астана',address:'Улица',responsible:'manager',contacts:[{contactInfo:'SECRET CONTACT'}],products:['product'],latitude:51,longitude:71,instagram:'shop',visits:[{date:'2026-10-01',isCompleted:true},{date:'2026-12-04',isCompleted:true}]},b={_id:'b'.repeat(24),dealer_id:'if123',name:'B',products:['product']},c={_id:'c'.repeat(24),name:'C'};
test('quality rules distinguish missing IDs, possible branch codes and completed visits without exposing contacts',()=>{
 const g=dealerGroups([a,b,c],now);
 const find=k=>g.find(x=>x.key===k);
 assert.equal(find('dealer-codes').count,1);assert.equal(find('dealer-codes').items[0].dealers.length,2);
 assert.equal(find('dealer-fields').count,2);assert.match(find('dealer-fields').items[1].detail,/код/);
 assert.equal(find('visits').count,3);assert.match(find('visits').items[0].detail,/62 дн/);
 assert.equal(find('instagram-links').count,2);assert.ok(!JSON.stringify(g).includes('SECRET CONTACT'));
});
test('price and inspection age applies only to dealers with marked display; no inference of missing physical goods',()=>{
 const g=displayGroups([a,b,c],[{_id:a._id,latest:now}],[{_id:a._id,latest:now}],now);
 assert.equal(g[0].count,1);assert.equal(g[1].count,1);assert.equal(g[0].items[0].title,'B');
});
test('backup and import distinguish missing/failed status; Instagram deduplicates handles and flags incomplete history',()=>{
 assert.equal(backupGroup({automatic:true,lastDriveAt:now,lastRunStatus:'success'},now).count,0);
 assert.equal(backupGroup({automatic:false,lastRunStatus:'error'},now).count,3);
 assert.equal(stockGroup({importedAt:now},{configured:false},now).count,0);
 assert.equal(stockGroup(null,{configured:true,lastError:'SECRET'},now).count,3);
 assert.equal(instagramGroup([a,{...b,instagram:'shop'}],[{username:'shop',checkedAt:now,pending:false}],[{_id:'queued',n:8},{_id:'partial',n:3}],now).count,2);
});
test('admin-only read endpoint returns summary without dealer rows, caches results and reports failed groups',async()=>{
 let route,reads=0;const guard=()=>{};
 const find=rows=>({select(){return this;},limit(){return this;},maxTimeMS(){return this;},lean:async()=>rows});
 const agg=rows=>({option:async()=>rows});
 install({app:{get(path,g,handler){assert.equal(path,'/api/admin/data-quality');assert.equal(g,guard);route=handler;}},requireAdmin:guard,
 mongoose:{connection:{collection(){return {findOne:async()=>{throw Error('private error')}}}},models:{Product:{find:()=>find([{_id:'product',sku:'P',is_archived:false}])},DealerExhibitionCheck:{aggregate:()=>agg([])},InstagramPeriodScan:{find:()=>find([])},InstagramPostHistory:{aggregate:()=>agg([])}}},
 Dealer:{find(){reads++;return find([a,b]);}},DealerDisplayPrice:{aggregate:()=>agg([])},DealerCollectionDisplayPrice:{aggregate:()=>agg([])},StockImportMeta:{findOne:()=>find({importedAt:now})},gmailStockSync:{status:async()=>({configured:false})},getWorkingDealerFilter:q=>q,now:()=>now});
 const request=async query=>{const res={code:200,set(){return this;},status(code){this.code=code;return this;},json(body){this.body=body;return this;}};await route({query},res);return res;};
 const summary=await request({summary:'1'});assert.equal(summary.code,200);assert.deepEqual(summary.body.unknown,['Резервирование']);assert.equal(summary.body.groups[0].items,undefined);assert.ok(!JSON.stringify(summary.body).includes('SECRET'));
 const detail=await request({});assert.equal(detail.body.dealers,2);assert.equal(reads,1);assert.ok(detail.body.groups.some(g=>g.key==='dealer-codes'));
});
test('quality screen is admin-gated, lazy, and renders text safely',()=>{
 const js=fs.readFileSync('public/data-quality.js','utf8');new vm.Script(js);assert.match(js,/can\('can_manage_users'\)/);assert.match(js,/MutationObserver/);assert.doesNotMatch(js,/innerHTML\s*=/);
 assert.match(fs.readFileSync('public/users.html','utf8'),/id="crm-data-quality"/);assert.match(fs.readFileSync('public/index.html','utf8'),/id="quality-launch"/);
});

test('missing and archived display references are identified without altering history',()=>{
 const dealer={...a,products:['missing','archived','archived','active']};
 const before=JSON.stringify(dealer);
 const g=catalogGroup([dealer],[{_id:'archived',sku:'OLD',is_archived:true},{_id:'active',sku:'ACTIVE'}]);
 assert.equal(g.count,1);assert.match(g.items[0].detail,/Недоступных ссылок: 1/);assert.match(g.items[0].detail,/Архивных позиций: 1 \(OLD\)/);
 assert.equal(JSON.stringify(dealer),before);
});
