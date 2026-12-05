'use strict';
// Public story media goes to the existing private CRM Drive folder. Credentials
// remain in the parent process; neither clients nor recognition children see them.
const {createHash}=require('node:crypto');
const MAX_BYTES=24*1024*1024;
const keyOf=(username,id,slide,role)=>createHash('sha256').update([username,id,slide,role].join('/')).digest('hex');
const validKey=key=>/^[a-f0-9]{64}$/.test(key||'');
async function bytes(response,max=MAX_BYTES){
    if(!response.body||Number(response.headers.get('content-length'))>max){await response.body?.cancel();throw Error('media_too_large');}
    const chunks=[];let size=0;
    for await(const chunk of response.body){size+=chunk.length;if(size>max)throw Error('media_too_large');chunks.push(chunk);}
    if(!size)throw Error('media_empty');
    return Buffer.concat(chunks,size);
}
function createMediaStore({connection,token,google}){
    const records=()=>connection.collection('instagram_media_files');
    let cached,until=0,inFlight;
    async function auth(){
        if(cached&&Date.now()<until)return cached;
        if(!inFlight)inFlight=token().then(value=>{cached=value;until=Date.now()+45*60000;return value;}).finally(()=>{inFlight=null;});
        return inFlight;
    }
    async function request(url,options={}){
        try{return await google(url,{...options,redirect:'error'});}
        catch(error){if(error.message==='GOOGLE_RECONNECT'){cached=null;until=0;}throw error;}
    }
    async function put(key,buffer,mime){
        if(!validKey(key)||!Buffer.isBuffer(buffer)||!buffer.length||buffer.length>MAX_BYTES||!/^image\/(?:jpeg|png|webp)$|^video\/mp4$/.test(mime))throw Error('invalid_media');
        const md5=createHash('md5').update(buffer).digest('hex');
        const existing=await records().findOne({_id:key});
        if(existing?.state==='stored')return {key,bytes:existing.bytes,mime:existing.mime};
        const {access,folderId}=await auth();
        if(!folderId)throw Error('GOOGLE_NOT_CONNECTED');
        const headers={Authorization:'Bearer '+access};
        // Never inherit public sharing from a changed parent folder.
        const parent=await (await request('https://www.googleapis.com/drive/v3/files/'+encodeURIComponent(folderId)+'?fields=id,shared,trashed',{headers})).json();
        if(parent.shared||parent.trashed)throw Error('GOOGLE_PERMISSION');
        let row=existing;
        if(!row?.fileId){
            const generated=await (await request('https://www.googleapis.com/drive/v3/files/generateIds?count=1&space=drive&type=files',{headers})).json();
            const fileId=generated.ids?.[0];
            if(!/^[a-zA-Z0-9_-]{5,200}$/.test(fileId||''))throw Error('media_store_error');
            try{await records().updateOne({_id:key},{$setOnInsert:{fileId,state:'uploading',createdAt:new Date()}},{upsert:true});}catch(error){if(error.code!==11000)throw error;}
            row=await records().findOne({_id:key});
        }
        const fileId=row.fileId;
        // The allocated Drive ID is saved before upload. A lost response can be
        // recovered by inspecting that exact file, without creating duplicates.
        let checked;
        try{checked=await (await request('https://www.googleapis.com/drive/v3/files/'+encodeURIComponent(fileId)+'?fields=id,size,md5Checksum,shared,trashed,mimeType',{headers})).json();}catch(_){}
        if(!checked?.id){
            const session=await request('https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id',{
                method:'POST',headers:{...headers,'Content-Type':'application/json','X-Upload-Content-Type':mime,'X-Upload-Content-Length':String(buffer.length)},
                body:JSON.stringify({id:fileId,name:'IG-'+key+(mime==='video/mp4'?'.mp4':mime==='image/png'?'.png':mime==='image/webp'?'.webp':'.jpg'),parents:[folderId],mimeType:mime})});
            const location=session.headers.get('location');
            if(!location?.startsWith('https://www.googleapis.com/upload/drive/'))throw Error('media_store_error');
            const uploaded=await request(location,{method:'PUT',headers:{...headers,'Content-Type':mime,'Content-Length':String(buffer.length)},body:buffer});
            await uploaded.arrayBuffer();
            checked=await (await request('https://www.googleapis.com/drive/v3/files/'+encodeURIComponent(fileId)+'?fields=id,size,md5Checksum,shared,trashed,mimeType',{headers})).json();
        }
        if(checked.shared||checked.trashed||Number(checked.size)!==buffer.length||checked.md5Checksum!==md5||checked.mimeType!==mime)throw Error('media_verify_failed');
        await records().updateOne({_id:key,fileId},{$set:{state:'stored',bytes:buffer.length,mime,md5,storedAt:new Date()}});
        return {key,bytes:buffer.length,mime};
    }
    async function get(key){
        if(!validKey(key))throw Error('invalid_media');
        const row=await records().findOne({_id:key,state:'stored'});
        if(!row)throw Error('media_not_found');
        const {access}=await auth(),response=await request('https://www.googleapis.com/drive/v3/files/'+encodeURIComponent(row.fileId)+'?alt=media',{headers:{Authorization:'Bearer '+access}});
        const buffer=await bytes(response);
        if(buffer.length!==row.bytes||createHash('md5').update(buffer).digest('hex')!==row.md5)throw Error('media_verify_failed');
        return {buffer,mime:row.mime};
    }
    return {put,get};
}
module.exports={createMediaStore,keyOf,validKey,bytes,MAX_BYTES};
