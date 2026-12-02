'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createHeavyGate}=require('../server/heavy-work');
const {install}=require('../server/instagram-visual-queue');
test('backup reservation stops new visual jobs and waits for active work without cancelling it',async()=>{
 const gate=createHeavyGate(),end=gate.tryVisual();
 assert.equal(typeof end,'function');assert.equal(gate.tryVisual(),null);
 const backup=gate.reserveBackup();let ready=false;
 const wait=backup.wait().then(()=>{ready=true;});
 await Promise.resolve();assert.equal(ready,false);
 assert.equal(gate.reserveBackup(),null);assert.equal(gate.tryVisual(),null);
 end();await wait;assert.equal(ready,true);
 assert.equal(gate.tryVisual(),null);
 backup.release();const next=gate.tryVisual();assert.equal(typeof next,'function');next();
 assert.deepEqual(gate.status(),{visual:false,backup:false});
});
test('backup wait times out safely; repeated stale releases cannot unlock a new operation',async()=>{
 const gate=createHeavyGate(),end=gate.tryVisual(),old=gate.reserveBackup();
 await assert.rejects(old.wait(5),/BACKUP_VISUAL_WAIT/);old.release();
 end();const active=gate.tryVisual();end();assert.equal(gate.tryVisual(),null);
 const current=gate.reserveBackup();old.release();assert.equal(gate.reserveBackup(),null);
 active();await current.wait();assert.equal(gate.tryVisual(),null);current.release();
 const release=gate.tryVisual();assert.equal(typeof release,'function');release();
});
test('cancelling a waiting backup never permits it to start after reservation is released',async()=>{
 const gate=createHeavyGate(),end=gate.tryVisual(),backup=gate.reserveBackup();
 const waiting=backup.wait();backup.release();
 await assert.rejects(waiting,/BACKUP_BUSY/);assert.equal(gate.tryVisual(),null);
 end();const next=gate.tryVisual();assert.ok(next);next();
});
test('visual scheduler never claims media during a backup; failures release the local gate',async()=>{
 const gate=createHeavyGate(),backup=gate.reserveBackup();let claims=0;
 const history={findOneAndUpdate(){claims++;throw Error('mock db failure');}};
 const worker=install({History:history,Product:{},mongoose:{connection:{readyState:1}},gate,canRun:()=>true});
 assert.equal(await worker.tick(),false);assert.equal(claims,0);
 backup.release();await worker.tick();assert.equal(claims,1);
 const next=gate.reserveBackup();assert.ok(next);await next.wait();next.release();
});
