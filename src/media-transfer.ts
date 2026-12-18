import {maxMediaBytes,mediaChunkBytes,mediaType} from '../server/chat-media';
import {fileBase64,request,type Connection} from './api';
import {t} from './i18n';

type Upload={id:string;name:string;size:number};
type Progress=(percent:number)=>void;
export async function uploadRecording(connection:Connection,cwd:string,file:File,progress?:Progress,signal?:AbortSignal){
  if(!file.size)throw Error(t('Запись пуста.'));
  if(file.size>maxMediaBytes)throw Error(t('Размер записи превышает 512 МБ.'));
  let uploadId:string|undefined;
  try{
    for(let offset=0;;offset+=mediaChunkBytes){
      signal?.throwIfAborted();
      const end=Math.min(file.size,offset+mediaChunkBytes);
      const chunk=await fileBase64(new File([file.slice(offset,end)],file.name));
      signal?.throwIfAborted();
      const result:Upload=await request(connection,'/uploads',{cwd,name:file.name,chunk,total:file.size,offset,uploadId});
      if(!result.id||result.size!==end||uploadId&&result.id!==uploadId)throw Error(t('Обновите хост для работы с записями.'));
      uploadId=result.id;
      if(end===file.size)return result;
      progress?.(Math.floor(100*end/file.size));
    }
  }catch(error){
    if(uploadId)void request(connection,'/uploads',{cwd,cancel:uploadId}).catch(()=>{});
    throw error;
  }
}

type Chunk={name:string;size:number;mimeType:string;mtimeMs:number;offset:number;data:string};
/** The desktop and phone bridges both use authenticated JSON. Retain binary Blob parts only. */
export async function downloadRecording(connection:Connection,cwd:string,path:string,progress?:Progress,signal?:AbortSignal){
  const endpoint=`/message-attachment?cwd=${encodeURIComponent(cwd)}&path=${encodeURIComponent(path)}`;
  const parts:Blob[]=[];
  let offset=0,revision:string|undefined;
  for(;;){
    signal?.throwIfAborted();
    const chunk:Chunk=await request(connection,endpoint+'&mediaOffset='+offset);
    signal?.throwIfAborted();
    const stamp=JSON.stringify([chunk.name,chunk.size,chunk.mtimeMs,chunk.mimeType]);
    if(revision&&revision!==stamp)throw Error(t('Запись изменилась. Откройте её заново.'));
    revision=stamp;
    if(chunk.offset!==offset||!Number.isSafeInteger(chunk.size)||chunk.size<=offset||chunk.size>maxMediaBytes||
      !mediaType(path)||mediaType(path)!==chunk.mimeType||!chunk.data||chunk.data.length>mediaChunkBytes*4/3)
      throw Error(t('Обновите хост для работы с записями.'));
    const data=atob(chunk.data);
    if(data.length!==Math.min(mediaChunkBytes,chunk.size-offset))throw Error(t('Запись изменилась. Откройте её заново.'));
    const bytes=new Uint8Array(data.length);
    for(let i=0;i<data.length;i++)bytes[i]=data.charCodeAt(i);
    parts.push(new Blob([bytes]));
    offset+=data.length;
    if(offset===chunk.size)return new File(parts,chunk.name,{type:chunk.mimeType});
    progress?.(Math.floor(100*offset/chunk.size));
  }
}
