import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,rm,writeFile,readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import type {AddressInfo} from 'node:net';
import {createApp} from '../server/app';
import {Jobs} from '../server/jobs';
import {maxMediaBytes,mediaChunkBytes} from '../server/chat-media';
import {MediaTransfers} from '../server/media-transfer';

test('media transfers enforce type, signature, offset, total, cancellation and project scope',async t=>{
  const base=await mkdtemp(path.join(os.tmpdir(),'pocket-recordings-'));
  const transfers=new MediaTransfers(base);
  t.after(async()=>{await transfers.close();await rm(base,{recursive:true,force:true});});
  const bytes=Buffer.alloc(mediaChunkBytes);
  bytes.write('ftyp',4);
  const first={name:'clip.mp4',chunk:bytes.toString('base64'),offset:0,total:mediaChunkBytes+1};
  await assert.rejects(transfers.receive('a',{...first,name:'clip.txt'}),{status:400});
  await assert.rejects(transfers.receive('a',{...first,total:maxMediaBytes+1}),{status:400});
  await assert.rejects(transfers.receive('a',{...first,name:'clip.webm'}),{status:415});
  const start=await transfers.receive('a',first);
  const last={...first,chunk:'AA==',uploadId:start.id,offset:start.size};
  assert.equal(start.path,undefined);
  await assert.rejects(transfers.receive('b',last),{status:409});
  await assert.rejects(transfers.receive('a',{...last,name:'other.mp4'}),{status:409});
  await assert.rejects(transfers.receive('a',{...first,uploadId:start.id}),{status:409});
  await transfers.cancel('a',start.id);
  await assert.rejects(transfers.receive('a',last),{status:409});
  await assert.rejects(readFile(path.join(base,start.id,'.partial')),{code:'ENOENT'});
});

test('authenticated chat API uploads and previews a recording beyond 10 MB without exposing partial files',async t=>{
  const base=await mkdtemp(path.join(os.tmpdir(),'pocket-media-api-'));
  const cwd=path.join(base,'project'),uploads=path.join(base,'uploads');
  await mkdir(cwd);
  const jobs=new Jobs(),token:string=randomUUID();
  const {app,closeTaskServices}=await createApp({roots:[cwd],token,hostName:'Fixture',uploads,desktopSessionIndexes:[]},jobs,
    {listSessions:async()=>[],getSessionMessages:async()=>[]} as any);
  const server=app.listen(0,'127.0.0.1');
  await new Promise<void>(resolve=>server.once('listening',resolve));
  t.after(async()=>{jobs.close();await closeTaskServices();await new Promise<void>(resolve=>server.close(()=>resolve()));await rm(base,{recursive:true,force:true});});
  const url=`http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  const request=(endpoint:string,body?:object,auth=token)=>fetch(url+endpoint,{
    method:body?'POST':'GET',headers:{'Content-Type':'application/json',Authorization:'Bearer '+auth},body:JSON.stringify(body)
  });
  const bytes=Buffer.alloc(11*1024*1024,7);bytes.writeUInt32BE(0x1a45dfa3);bytes.write('end',bytes.length-3);
  const name='sample.webm';
  let uploadId:string|undefined;
  for(let offset=0;offset<bytes.length;offset+=mediaChunkBytes){
    const chunk=bytes.subarray(offset,offset+mediaChunkBytes).toString('base64');
    const response=await request('/uploads',{cwd,name,uploadId,offset,total:bytes.length,chunk});
    assert.equal(response.status,200);
    const result=await response.json();
    if(uploadId)assert.equal(result.id,uploadId);
    uploadId=result.id;
    if(offset===0){
      const early=await request('/jobs',{id:randomUUID(),cwd,text:'Test',provider:'claude',attachments:[uploadId]});
      assert.equal(early.status,400);
    }
  }
  const file=path.join(uploads,uploadId!,name);
  const preview=(file:string,offset:number,auth=token)=>request('/message-attachment?'+new URLSearchParams({cwd,path:file,mediaOffset:String(offset)}),undefined,auth);
  assert.equal((await preview(file,0,'wrong')).status,401);
  const parts:Buffer[]=[];
  for(let offset=0;offset<bytes.length;offset+=mediaChunkBytes){
    const response=await preview(file,offset);
    assert.equal(response.status,200);
    const result=await response.json();
    assert.equal(result.mimeType,'video/webm');assert.equal(result.size,bytes.length);assert.equal(result.offset,offset);
    parts.push(Buffer.from(result.data,'base64'));
  }
  assert.ok(Buffer.concat(parts).equals(bytes));
  assert.equal((await preview(file,bytes.length)).status,416);
  const other=path.join(base,name);await writeFile(other,bytes);
  assert.equal((await preview(other,0)).status,403);
  await writeFile(path.join(cwd,name),'<html>synthetic</html>');
  assert.equal((await preview(name,0)).status,415);
});
