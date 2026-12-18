import {randomUUID} from 'node:crypto';
import {mkdir,open,rename,unlink,rmdir,type FileHandle} from 'node:fs/promises';
import path from 'node:path';
import {maxMediaBytes,mediaChunkBytes,mediaType} from './chat-media.js';
import {HttpError,safeFilename} from './security.js';

export function decodeUpload(data:string) {
  // Avoid a repeated group over millions of base64 characters.
  if (data.length%4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(data)) throw new HttpError(400,'Неверный формат файла');
  return Buffer.from(data,'base64');
}

function checkedType(name:string,bytes:Buffer) {
  const mime=mediaType(name),prefix=bytes.toString('latin1',0,12);
  const valid=mime?.endsWith('/mp4') ? prefix.slice(4,8)==='ftyp'
    : mime?.endsWith('/webm') ? bytes.subarray(0,4).toString('hex')==='1a45dfa3'
    : mime==='audio/wav' ? /^(RIFF|RF64)[\s\S]{4}WAVE/.test(prefix)
    : mime==='audio/ogg' ? prefix.startsWith('OggS')
    : mime==='audio/flac' ? prefix.startsWith('fLaC')
    : mime==='audio/mpeg'||mime==='audio/aac' ? prefix.startsWith('ID3')||bytes[0]===255&&(bytes[1]&224)===224
    : false;
  if(!mime||!valid)throw new HttpError(415,'Unsupported or invalid recording. Check the file format.');
  return mime;
}

type Pending={cwd:string;name:string;total:number;offset:number;handle?:FileHandle;busy:boolean;timer?:NodeJS.Timeout};
/** The upload ID becomes usable by a job only after a complete, ordered transfer. */
export class MediaTransfers {
  private pending=new Map<string,Pending>();
  constructor(private root:string){}
  private partial(id:string){return path.join(this.root,id,'.partial');}
  private async discard(id:string,entry:Pending) {
    clearTimeout(entry.timer);
    this.pending.delete(id);
    if(!entry.handle)return;
    await entry.handle.close().catch(()=>{});
    await unlink(this.partial(id)).catch(()=>{});
    await rmdir(path.join(this.root,id)).catch(()=>{});
  }
  async cancel(cwd:string,id:string) {
    const entry=this.pending.get(id);
    if(entry&&entry.cwd===cwd&&!entry.busy)await this.discard(id,entry);
  }
  async close(){await Promise.all([...this.pending].map(([id,entry])=>this.discard(id,entry)));}
  async receive(cwd:string,body:{name:string;uploadId?:string;offset:number;total:number;chunk:string}){
    const {uploadId,offset,total}=body,name=safeFilename(body.name),data=decodeUpload(body.chunk);
    if(!mediaType(name)||name.startsWith('.')||total>maxMediaBytes||offset<0||offset>=total||
       data.length!==Math.min(total-offset,mediaChunkBytes))throw new HttpError(400,'Invalid media chunk.');
    const id=uploadId||randomUUID();
    if(!uploadId){
      if(offset!==0)throw new HttpError(400,'Missing upload ID.');
      checkedType(name,data);
      if(this.pending.size>=8)throw new HttpError(429,'Too many simultaneous media uploads.');
      this.pending.set(id,{cwd,name,total,offset:0,busy:false});
    }
    const entry=this.pending.get(id);
    if(!entry||entry.busy||entry.cwd!==cwd||entry.name!==name||entry.total!==total||entry.offset!==offset)
      throw new HttpError(409,'Upload changed or expired. Attach the recording again.');
    entry.busy=true;
    clearTimeout(entry.timer);
    try{
      if(!entry.handle){
        await mkdir(this.root,{recursive:true});
        await mkdir(path.join(this.root,id));
        entry.handle=await open(this.partial(id),'wx',0o600);
      }
      await entry.handle.writeFile(data);
      entry.offset+=data.length;
      if(entry.offset===total){
        await entry.handle.close();
        const file=path.join(this.root,id,name);
        await rename(this.partial(id),file);
        this.pending.delete(id);
        return {id,name,size:total,path:file};
      }
      entry.busy=false;
      entry.timer=setTimeout(()=>void this.discard(id,entry),10*60_000).unref();
      return {id,name,size:entry.offset};
    }catch(error){await this.discard(id,entry);throw error;}
  }
}

/** The caller resolves the authorised file before every read, including seeks. */
export async function mediaChunk(file:string,offset:number){
  const handle=await open(file,'r');
  try{
    const stat=await handle.stat(),name=path.basename(file);
    if(!stat.isFile())throw new HttpError(400,'Expected a recording file.');
    const {size,mtimeMs}=stat;
    if(size>maxMediaBytes)throw new HttpError(413,'Recording exceeds 512 MB.');
    if(!Number.isSafeInteger(offset)||offset<0||offset>=size)throw new HttpError(416,'Invalid recording offset.');
    const header=Buffer.alloc(12);
    await handle.read(header,0,header.length,0);
    const mimeType=checkedType(name,header);
    const buffer=Buffer.alloc(Math.min(size-offset,mediaChunkBytes));
    const {bytesRead}=await handle.read(buffer,0,buffer.length,offset);
    if(bytesRead!==buffer.length)throw new HttpError(409,'Recording changed while reading.');
    return {name,mimeType,size,mtimeMs,offset,data:buffer.toString('base64'),text:undefined};
  }finally{await handle.close();}
}
