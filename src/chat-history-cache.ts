import type {ChatMessage} from '../server/types';
import {request,type Connection} from './api';

export type HistoryPage={messages:ChatMessage[];previous?:number|null;next?:number|null;start?:number;stop?:number;total?:number;revision?:string;stale?:boolean};
type WirePage=HistoryPage&{unchanged?:boolean;delta?:boolean;order?:string[]};
export type HistoryView={messages:ChatMessage[];window:number;fromStart:boolean;hasMore:number|null};
const DB='pocket-chat-history-v1',DB_BUDGET=128*1024*1024,RECORD_BUDGET=36*1024*1024,RECENT_BUDGET=96*1024*1024,RECENT_ENTRY_BUDGET=36*1024*1024;
const recent=new Map<string,{messages:ChatMessage[];bytes:number;window:number;hasMore:number|null;jobId?:string}>();
const pageMemory=new Map<string,{page:HistoryPage;bytes:number;at:number}>();
const lastWrittenView=new Map<string,{messages:ChatMessage[];window:number;fromStart:boolean;hasMore:number|null}>();
const messageSizes=new WeakMap<ChatMessage,number>();
let recentBytes=0,pageMemoryBytes=0;
const latestRequest=new Map<string,symbol>();
let opened:Promise<IDBDatabase|undefined>|undefined,epoch=0;
function database(){
 return opened??=new Promise<IDBDatabase|undefined>(resolve=>{
  try{const op=indexedDB.open(DB,1);op.onupgradeneeded=()=>{op.result.createObjectStore('data');op.result.createObjectStore('index',{keyPath:'key'});};op.onsuccess=()=>resolve(op.result);op.onerror=op.onblocked=()=>resolve(undefined);}catch{resolve(undefined);}
 });
}
async function readRecordWithMeta<T>(key:string):Promise<{value:T;at:number}|undefined>{
 try{const db=await database();if(!db)return;return await new Promise<{value:T;at:number}|undefined>(resolve=>{
  const tx=db.transaction(['data','index'],'readonly');
  let value:T|undefined,at=0;
  const dataOp=tx.objectStore('data').get(key);dataOp.onsuccess=()=>{value=dataOp.result;};
  const indexOp=tx.objectStore('index').get(key);indexOp.onsuccess=()=>{at=Number(indexOp.result?.at)||0;};
  tx.oncomplete=()=>resolve(value===undefined?undefined:{value,at});
  tx.onerror=tx.onabort=()=>resolve(undefined);
 });}catch{return;}
}
async function readRecord<T>(key:string):Promise<T|undefined>{
 return (await readRecordWithMeta<T>(key))?.value;
}
async function deleteRecord(key:string){
 const generation=epoch;
 try{const db=await database();if(!db||generation!==epoch)return;
  await new Promise<void>(resolve=>{const tx=db.transaction(['data','index'],'readwrite');tx.oncomplete=()=>resolve();tx.onerror=tx.onabort=()=>resolve();tx.objectStore('data').delete(key);tx.objectStore('index').delete(key);});
 }catch{/* Ignore cache deletion failures. */}
}
async function writeRecord(key:string,value:unknown,knownBytes?:number){
 const generation=epoch;
 try{const bytes=knownBytes??JSON.stringify(value).length*2;
  // Never leave an older frozen snapshot behind when a newer payload exceeds the record budget.
  if(bytes>RECORD_BUDGET){await deleteRecord(key);return;}
  const db=await database();if(!db||generation!==epoch)return;
  await new Promise<void>(resolve=>{const tx=db.transaction(['data','index'],'readwrite'),data=tx.objectStore('data'),index=tx.objectStore('index');tx.oncomplete=()=>resolve();tx.onerror=tx.onabort=()=>resolve();data.put(value,key);index.put({key,bytes,at:Date.now()});const all=index.getAll();all.onsuccess=()=>{const entries=all.result.sort((a,b)=>a.at-b.at);let size=entries.reduce((n,e)=>n+e.bytes,0),count=entries.length;for(const entry of entries){if(size<=DB_BUDGET&&count<=120)break;if(entry.key===key)continue;data.delete(entry.key);index.delete(entry.key);size-=entry.bytes;count--;}};});
 }catch{/* A full or disabled cache must not block the online conversation. */}
}
export async function clearHistoryCache(){epoch++;recent.clear();recentBytes=0;pageMemory.clear();pageMemoryBytes=0;lastWrittenView.clear();latestRequest.clear();try{const db=await database();if(!db)return;const tx=db.transaction(['data','index'],'readwrite');tx.objectStore('data').clear();tx.objectStore('index').clear();}catch{}}
const key=(scope:string,provider:string,id:string)=>scope+'|'+provider+'|'+id;
export function transcriptScope(scope:string,connection:Connection|null,account?:string){
 if(!scope||!connection)return '';
 // A paired device keeps its identity across tunnel, LAN, and initial host discovery.
 const host=connection.desktop?connection.hostId||connection.url:connection.deviceId||connection.hostId||connection.url;
 return scope+':transcript-v2:'+encodeURIComponent(host)+':'+encodeURIComponent(account||'');
}
/** The old key had neither an account nor a host. Only a paired, single-account provider can prove ownership. */
export function legacyTranscriptScope(connection:Connection|null,provider:string,scope:string){
 return connection?.deviceId&&!connection.desktop&&!connection.workspaceOnly&&!connection.workspaceId&&(provider==='copilot'||provider==='codex')?scope.split(':')[0]:'';
}
function messageByteSize(message:ChatMessage){
 let size=messageSizes.get(message);
 if(size===undefined){size=JSON.stringify(message).length*2+2;messageSizes.set(message,size);}
 return size;
}
/** Fast UTF-16 byte estimate using per-message WeakMap caching (avoids re-serializing large images). */
export function messagesByteSize(messages:ChatMessage[]){
 let bytes=4;
 for(const message of messages)bytes+=messageByteSize(message);
 return bytes;
}
/** Keep the newest messages that fit within the byte budget so image-heavy chats still cache their latest end. */
function fitTailToBudget(messages:ChatMessage[],maxBytes:number):{messages:ChatMessage[];bytes:number;trimmed:boolean}{
 let bytes=4,start=messages.length;
 for(let i=messages.length-1;i>=0;i--){
   const size=messageByteSize(messages[i]);
   if(start<messages.length&&bytes+size>maxBytes)break;
   bytes+=size;start=i;
 }
 if(start===0)return {messages,bytes,trimmed:false};
 return {messages:messages.slice(start),bytes,trimmed:true};
}
function dropRecent(k:string){const old=recent.get(k);if(old){recentBytes-=old.bytes;recent.delete(k);}}
function dropPageMemory(k:string){const old=pageMemory.get(k);if(old){pageMemoryBytes-=old.bytes;pageMemory.delete(k);}}
function rememberPageMemory(k:string,page:HistoryPage,at=Date.now()){
 const bytes=messagesByteSize(page.messages)+512;
 dropPageMemory(k);
 if(bytes>RECENT_ENTRY_BUDGET)return bytes;
 pageMemory.set(k,{page,bytes,at});pageMemoryBytes+=bytes;
 while(pageMemory.size>24||pageMemoryBytes>RECENT_BUDGET)dropPageMemory(pageMemory.keys().next().value!);
 return bytes;
}
function readPageMemory(k:string){
 const value=pageMemory.get(k);
 if(value){pageMemory.delete(k);pageMemory.set(k,value);}
 return value;
}
export function rememberTranscript(scope:string,provider:string,id:string,messages:ChatMessage[],window=100,hasMore:number|null=null,jobId?:string){
 if(!scope||!id)return;
 const k=key(scope,provider,'view:'+id),capped=messages.length>5000?messages.slice(-5000):messages,previous=recent.get(k);
 if(previous?.messages===capped&&previous.window===window&&previous.hasMore===hasMore&&previous.jobId===jobId)return;
 dropRecent(k);
 if(!capped.length)return;
 const fitted=fitTailToBudget(capped,RECENT_ENTRY_BUDGET);
 if(!fitted.messages.length||fitted.bytes>RECENT_ENTRY_BUDGET)return;
 recent.set(k,{messages:fitted.messages,bytes:fitted.bytes,window,hasMore,jobId});recentBytes+=fitted.bytes;
 while(recent.size>24||recentBytes>RECENT_BUDGET)dropRecent(recent.keys().next().value!);
}
export function recentTranscript(scope:string,provider:string,id:string){
 const k=key(scope,provider,'view:'+id),value=recent.get(k);
 if(value){recent.delete(k);recent.set(k,value);}
 return value;
}
export async function forgetHistorySessions(scope:string,hostPrefix:string,provider:string,ids:Set<string>){
 epoch++;
 function matches(k:string){
   const [space,engine,record]=k.split('|');
   if(engine!==provider||!record||space!==scope&&!space.startsWith(hostPrefix))return false;
   if(record.startsWith('view:'))return ids.has(record.slice(5));
   const path=/^page:\/sessions\/([^/]+)\/messages\?/.exec(record);
   return !!path&&ids.has(decodeURIComponent(path[1]));
 }
 for(const k of [...recent.keys()])if(matches(k))dropRecent(k);
 for(const k of [...pageMemory.keys()])if(matches(k))dropPageMemory(k);
 for(const k of [...lastWrittenView.keys()])if(matches(k))lastWrittenView.delete(k);
 try{const db=await database();if(!db)return false;return await new Promise<boolean>(resolve=>{
   const tx=db.transaction(['data','index'],'readwrite'),data=tx.objectStore('data'),index=tx.objectStore('index');
   const cursor=index.openKeyCursor();cursor.onsuccess=()=>{const item=cursor.result;if(!item)return;if(typeof item.key==='string'&&matches(item.key)){data.delete(item.key);index.delete(item.key);}item.continue();};
   tx.oncomplete=()=>resolve(true);tx.onabort=tx.onerror=()=>resolve(false);
 });}catch{return false;}
}
const validMessages=(value:unknown):value is ChatMessage[]=>Array.isArray(value)&&value.length<=5000&&value.every(m=>m&&typeof m.id==='string'&&Array.isArray(m.blocks));
export async function readHistoryView(scope:string,provider:string,id:string,legacyScope?:string,tailWindow=100,expectedFromStart?:boolean){
 const viewRecord='view:'+id;
 const canonical=`/sessions/${encodeURIComponent(id)}/messages?provider=${encodeURIComponent(provider)}&window=${tailWindow}`;
 const pageKey=key(scope,provider,'page:'+canonical);
 const memPage=expectedFromStart!==true?readPageMemory(pageKey):undefined;
 const [viewMeta,pageMeta]=await Promise.all([
  readRecordWithMeta<HistoryView>(key(scope,provider,viewRecord)).then(hit=>hit??(legacyScope?readRecordWithMeta<HistoryView>(key(legacyScope,provider,viewRecord)):undefined)),
  expectedFromStart===true?Promise.resolve(undefined):memPage?Promise.resolve({value:memPage.page,at:memPage.at}):readRecordWithMeta<HistoryPage>(pageKey).then(hit=>hit??(legacyScope?readRecordWithMeta<HistoryPage>(key(legacyScope,provider,'page:'+canonical)):undefined)),
 ]);
 const validView=viewMeta&&validMessages(viewMeta.value.messages)&&Number.isInteger(viewMeta.value.window)&&viewMeta.value.window>=1&&viewMeta.value.window<=5000&&typeof viewMeta.value.fromStart==='boolean'&&(expectedFromStart===undefined||viewMeta.value.fromStart===expectedFromStart)?viewMeta:undefined;
 const validPage=pageMeta&&validMessages(pageMeta.value.messages)&&pageMeta.value.messages.length?pageMeta:undefined;
 // Prefer the fresher snapshot so an older frozen view record never shadows a newer tail page.
 if(validPage&&(!validView||pageMeta!.at>=viewMeta!.at))
  return {messages:validPage.value.messages,window:tailWindow,fromStart:false,hasMore:validPage.value.previous??null};
 if(validView)return validView.value;
 return undefined;
}
export function writeHistoryView(scope:string,provider:string,id:string,view:HistoryView){
 if(!scope)return Promise.resolve();
 const k=key(scope,provider,'view:'+id),previous=lastWrittenView.get(k);
 if(previous&&previous.messages===view.messages&&previous.window===view.window&&previous.fromStart===view.fromStart&&previous.hasMore===view.hasMore)return Promise.resolve();
 const fitted=fitTailToBudget(view.messages,RECORD_BUDGET-1024);
 lastWrittenView.set(k,{messages:view.messages,window:view.window,fromStart:view.fromStart,hasMore:view.hasMore});
 return writeRecord(k,fitted.trimmed?{...view,messages:fitted.messages}:view,fitted.bytes+256);
}

export function mergeHistoryDelta(cached:HistoryPage|undefined,wire:WirePage):HistoryPage|undefined{
 if(wire.unchanged)return cached?{...cached,revision:wire.revision}:undefined;
 if(!wire.delta)return wire;
 if(!cached||!Array.isArray(wire.order))return;
 const messages=new Map([...cached.messages,...wire.messages].map(message=>[message.id,message]));
 if(wire.order.some(id=>!messages.has(id)))return;
 return {...wire,messages:wire.order.map(id=>messages.get(id)!)};
}

/** Revisions cover content edits, removals and ordering, so timestamps never discard changes. */
export async function chatHistoryRequest(connection:Connection,endpoint:string,scope:string,onCached?:(page:HistoryPage)=>void):Promise<HistoryPage>{
 const generation=epoch,url=new URL(endpoint,'https://cache.invalid');url.searchParams.delete('known');url.searchParams.sort();const canonical=url.pathname+'?'+url.searchParams;
 const provider=url.searchParams.get('provider')||'claude',cacheKey=key(scope,provider,'page:'+canonical),ticket=Symbol();
 latestRequest.set(cacheKey,ticket);
 const legacy=legacyTranscriptScope(connection,provider,scope);
 const mem=scope?readPageMemory(cacheKey):undefined;
 const storedMeta=mem?{value:mem.page,at:mem.at}:(scope?await readRecordWithMeta<HistoryPage>(cacheKey):undefined)??(legacy&&legacy!==scope?await readRecordWithMeta<HistoryPage>(key(legacy,provider,'page:'+canonical)):undefined);
 const stored=storedMeta?.value;
 const cached=generation===epoch&&stored&&validMessages(stored.messages)?stored:undefined;
 if(cached&&scope&&!mem)rememberPageMemory(cacheKey,cached,storedMeta!.at);
 if(cached)onCached?.(cached);
 try{
  const known=cached?.revision&&/^[a-f0-9]{64}$/.test(cached.revision)?'&known='+cached.revision:'';
  let wire=await request<WirePage>(connection,endpoint+known),merged=mergeHistoryDelta(cached,wire);
  if(!merged){wire=await request<WirePage>(connection,endpoint);merged=mergeHistoryDelta(undefined,wire);}
  if(!merged||!Array.isArray(merged.messages))throw Error('Invalid history synchronization response');
  const page:HistoryPage={messages:merged.messages,previous:merged.previous,next:merged.next,start:merged.start,stop:merged.stop,total:merged.total,revision:merged.revision};
  if(scope&&generation===epoch&&latestRequest.get(cacheKey)===ticket){
   const bytes=rememberPageMemory(cacheKey,page);
   // Skip rewriting identical large transcripts on unchanged polls or switches.
   if(!wire.unchanged||!cached)await writeRecord(cacheKey,page,bytes);
  }
  return page;
 }catch(error){const status=(error as {status?:number}).status;if(generation===epoch&&cached&&(!status||status>=500))return {...cached,stale:true};throw error;}
 finally{if(latestRequest.get(cacheKey)===ticket)latestRequest.delete(cacheKey);}
}
