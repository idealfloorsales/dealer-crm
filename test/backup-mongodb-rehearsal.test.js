'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const crypto=require('node:crypto');
const {mongo}=require('mongoose');
const {createArchive,verifyArchive}=require('../server/backup-archive');
const {restoreRecords}=require('../scripts/restore-backup');
const uri=process.env.CRM_FIXTURE_MONGO_URI;
test('encrypted archive restores real BSON records, unique indexes, validators and views to a new isolated MongoDB', {skip:!uri,timeout:120000},async()=>{
    // Refuse any remote URI, including the real CRM cluster.
    assert.equal(uri,'mongodb://127.0.0.1:27017','Test may only use disposable localhost MongoDB');
    const client=new mongo.MongoClient(uri,{serverSelectionTimeoutMS:15000});
    const nonce=crypto.randomBytes(8).toString('hex');
    const key=crypto.randomBytes(32),EJSON=mongo.BSON.EJSON;
    const sourceName='ideal_crm_fixture_'+nonce,destName='ideal_crm_restore_'+nonce;
    const source=client.db(sourceName),dest=client.db(destName);
    const dir=await fs.mkdtemp(path.join(os.tmpdir(),'ideal-fixture-restore-'));
    let archive,createdSource=false,usedDest=false;
    try{
        await client.connect();
        assert.equal((await source.listCollections().toArray()).length,0);
        assert.equal((await dest.listCollections().toArray()).length,0);
        const dealers=await source.createCollection('dealers',{validator:{code:{$type:'string'}}});
        createdSource=true;
        const id=new mongo.BSON.ObjectId();
        await dealers.insertOne({_id:id,code:'FIXTURE001',amount:mongo.BSON.Decimal128.fromString('123.45'),
            counter:mongo.BSON.Long.fromString('9007199254740993'),binary:new mongo.BSON.Binary(Buffer.from([1,2,3])),
            date:new Date('2026-01-01T00:00:00Z')});
        await dealers.createIndex({code:1},{name:'code_unique',unique:true});
        await source.createCollection('empty');
        await source.createCollection('dealer_codes',{viewOn:'dealers',pipeline:[{$project:{code:1}}]});
        archive=await createArchive({db:source,EJSON,key,signal:AbortSignal.timeout(60000)});
        const verified=await verifyArchive({file:archive.file,dir,EJSON,key,signal:AbortSignal.timeout(30000)});
        assert.equal(verified.counts.dealers,1);assert.equal(verified.counts.empty,0);assert.equal(verified.counts.dealer_codes,0);
        usedDest=true;
        const counts=await restoreRecords({file:verified.plaintext,db:dest,EJSON});
        assert.equal(counts.dealers,1);assert.equal(await dest.collection('empty').countDocuments(),0);
        const doc=await dest.collection('dealers').findOne({_id:id},{promoteLongs:false});
        assert.equal(doc.code,'FIXTURE001');assert.equal(doc.amount.toString(),'123.45');
        assert.equal(doc.counter.toString(),'9007199254740993');assert.equal(doc.date.toISOString(),'2026-01-01T00:00:00.000Z');
        assert.deepEqual(Buffer.from(doc.binary.value()),Buffer.from([1,2,3]));
        const indexes=await dest.collection('dealers').listIndexes().toArray();
        assert.equal(indexes.find(i=>i.name==='code_unique').unique,true);
        await assert.rejects(()=>dest.collection('dealers').insertOne({code:'FIXTURE001'}),error=>error.code===11000);
        await assert.rejects(()=>dest.collection('dealers').insertOne({code:7}),error=>error.code===121);
        assert.equal((await dest.collection('dealer_codes').findOne({_id:id})).code,'FIXTURE001');
        await assert.rejects(()=>restoreRecords({file:verified.plaintext,db:dest,EJSON}),/not empty/);
        assert.equal(await source.collection('dealers').countDocuments(),1);
    }finally{
        // Only databases with names generated in this disposable test are removed.
        if(usedDest)await dest.dropDatabase();
        if(createdSource)await source.dropDatabase();
        await client.close();
        if(archive)await archive.cleanup();
        await fs.rm(dir,{recursive:true,force:true});
    }
});
