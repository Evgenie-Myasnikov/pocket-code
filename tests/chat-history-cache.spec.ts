import {test,expect} from '@playwright/test';
import {ChatPageSync} from '../server/chat-page-sync';

test('persistent history retains older messages and synchronizes only changes',async({page})=>{
 const sync=new ChatPageSync();let messages=Array.from({length:250},(_,i)=>({id:String(i),role:'assistant' as const,blocks:[{type:'text' as const,text:'Saved reply '+i}]})),offline=false,forbidden=false;
 const responses:any[]=[];
 await page.route('**/api/sessions/cache-test/messages?*',route=>{
  if(offline)return route.abort();if(forbidden)return route.fulfill({status:403,json:{error:'Access denied'}});
  const known=new URL(route.request().url()).searchParams.get('known')||undefined,response=sync.respond('test-page',{messages,previous:null,total:messages.length},known);responses.push(response);return route.fulfill({json:response});
 });
 await page.goto(test.info().project.use.baseURL||'http://127.0.0.1:5173');
 const read=()=>page.evaluate(async()=>{const {chatHistoryRequest}=await (import('/src/'+'chat-history-cache.ts') as Promise<typeof import('../src/chat-history-cache')>);return chatHistoryRequest({url:location.origin,token:'synthetic-cache-token'},'/sessions/cache-test/messages?provider=claude&window=250','synthetic-scope');});
 expect((await read()).messages).toHaveLength(250);
 await page.reload();expect((await read()).messages).toHaveLength(250);expect(responses.at(-1).messages).toHaveLength(0);expect(responses.at(-1).unchanged).toBe(true);
 messages=[...messages.slice(1),{id:'250',role:'assistant',blocks:[{type:'text',text:'New reply'}]}];messages[12]={...messages[12],blocks:[{type:'text',text:'Edited reply'}]};
 const updated=await read();expect(updated.messages.map(m=>m.id)).toEqual(messages.map(m=>m.id));expect(updated.messages[12].blocks).toEqual(messages[12].blocks);expect(responses.at(-1).messages).toHaveLength(2);
 offline=true;expect((await read()).messages).toHaveLength(250);
 offline=false;forbidden=true;await expect(read()).rejects.toThrow();
 await page.evaluate(async()=>{const {writeHistoryView}=await (import('/src/'+'chat-history-cache.ts') as Promise<typeof import('../src/chat-history-cache')>);await writeHistoryView('synthetic-scope','claude','saved',{messages:Array.from({length:250},(_,i)=>({id:String(i),role:'assistant',blocks:[]})),window:250,fromStart:false,hasMore:null});});
 await page.reload();expect(await page.evaluate(async()=>{const {readHistoryView}=await (import('/src/'+'chat-history-cache.ts') as Promise<typeof import('../src/chat-history-cache')>);return (await readHistoryView('synthetic-scope','claude','saved'))?.messages.length;})).toBe(250);
 expect(await page.evaluate(async()=>{const {readHistoryView,clearHistoryCache}=await (import('/src/'+'chat-history-cache.ts') as Promise<typeof import('../src/chat-history-cache')>);const other=await readHistoryView('another-scope','claude','saved');await clearHistoryCache();return {other,removed:await readHistoryView('synthetic-scope','claude','saved')};})).toEqual({other:undefined,removed:undefined});
});

test('text anchors preserve the reading line after wrapping and an inserted prefix',async({page})=>{
 await page.goto(test.info().project.use.baseURL||'http://127.0.0.1:5173');
 const result=await page.evaluate(async()=>{
  const {captureTextAnchor,restoreTextAnchor}=await (import('/src/'+'chat-text-anchor.ts') as Promise<typeof import('../src/chat-text-anchor')>);
  document.body.innerHTML='<div id="scroll" style="height:220px;width:380px;overflow:auto;font:16px/24px monospace"><article></article></div>';
  const container=document.querySelector<HTMLElement>('#scroll')!,message=container.querySelector<HTMLElement>('article')!;
  message.textContent=Array.from({length:180},(_,i)=>'Unique sentence '+i+' with saved text. ').join('');container.scrollTop=840;
  const anchor=captureTextAnchor(container,message)!;container.style.width='245px';message.prepend(document.createTextNode('Inserted introduction. '));
  container.scrollTop=restoreTextAnchor(container,message,anchor)!;const restored=captureTextAnchor(container,message)!;
  return {quote:anchor.quote,restored:message.textContent!.includes(anchor.quote),drift:restoreTextAnchor(container,message,anchor)!-container.scrollTop,top:container.scrollTop};
 });
 expect(result.restored).toBe(true);expect(Math.abs(result.drift)).toBeLessThan(2);expect(result.top).toBeGreaterThan(840);
});

test('cache partitions and deletion cover hot, durable, legacy and in-flight reads',async({page})=>{
 await page.goto(test.info().project.use.baseURL||'http://127.0.0.1:5173');
 let release!:()=>void,started!:()=>void;
 const held=new Promise<void>(resolve=>{release=resolve;}),sent=new Promise<void>(resolve=>{started=resolve;});
 let offline=false,delay=false;
 await page.route('**/api/sessions/same/messages?*',async route=>{
   if(offline)return route.abort();
   if(delay){started();await held;}
   return route.fulfill({json:{messages:[{id:'original',role:'assistant',blocks:[]}],previous:null}});
 });
 const state=await page.evaluate(async()=>{
   const cache=await import('/tests/'+'chat-cache-browser-fixture.ts') as typeof import('./chat-cache-browser-fixture');
   const {chatCacheScope,writeChatCache,readChatCache,forgetChatTranscripts}=cache;
   const connection={url:location.origin,token:'test-cache-scope',deviceId:'paired-device'},digest=await chatCacheScope(connection);
   const scope=cache.transcriptScope(digest,connection,'account-a'),otherAccount=cache.transcriptScope(digest,connection,'account-b');
   const otherHost=cache.transcriptScope(digest,{...connection,deviceId:'second-device'},'account-a');
   const message=(id:string)=>[{id,role:'assistant' as const,blocks:[]}],endpoint='/sessions/same/messages?provider=claude&window=200';
   for(const [s,p,id] of [[scope,'claude','same'],[scope,'codex','same'],[scope,'claude','different'],[otherHost,'claude','same'],[digest,'codex','legacy']]){
     const data=message(s+p+id);cache.rememberTranscript(s,p,id,data);
     await cache.writeHistoryView(s,p,id,{messages:data,window:200,fromStart:false,hasMore:null});writeChatCache(s,p,'chat:'+id,data);
     cache.savePosition(cache.positionKey(s,p,id),{top:20,window:200,fromStart:false,bottom:false});
   }
   cache.flushPositions();writeChatCache(digest,'claude','sessions',[{sessionId:'same'},{sessionId:'other'}]);
   const read=()=>cache.chatHistoryRequest(connection,endpoint,scope);
   await read();
   const legacy=(p:string)=>cache.legacyTranscriptScope(connection,p,scope);
   (window as any).cacheCheck={read,forget:()=>forgetChatTranscripts(connection,'claude',['same']),sizes:async()=>{
     const row=async(s:string,p:string,id:string)=>[!!cache.recentTranscript(s,p,id),!!await cache.readHistoryView(s,p,id),!!readChatCache(s,p,'chat:'+id),!!cache.readPosition(cache.positionKey(s,p,id))];
     return Promise.all([row(scope,'claude','same'),row(scope,'codex','same'),row(scope,'claude','different'),row(otherHost,'claude','same')]);
   },sessions:()=>readChatCache(digest,'claude','sessions')};
   const isolated=!cache.recentTranscript(otherAccount,'claude','same');
   for(let i=0;i<25;i++)cache.rememberTranscript('budget','claude','session'+i,message(String(i)));
   const evicted=!cache.recentTranscript('budget','claude','session0');
   for(const [s,p,id] of [[scope,'claude','same'],[scope,'codex','same'],[scope,'claude','different'],[otherHost,'claude','same']])cache.rememberTranscript(s,p,id,message(id));
   return {isolated,evicted,
     legacyCodex:!!await cache.readHistoryView(scope,'codex','legacy',legacy('codex')),legacyClaude:legacy('claude'),
     desktopLegacy:cache.legacyTranscriptScope({...connection,desktop:true},'codex',scope)};
 });
 expect(state).toEqual({isolated:true,evicted:true,legacyCodex:true,legacyClaude:'',desktopLegacy:''});
 delay=true;const earlier=page.evaluate(()=>(window as any).cacheCheck.read());
 await sent;await page.evaluate(()=>(window as any).cacheCheck.forget());release();await earlier;
 expect(await page.evaluate(()=>(window as any).cacheCheck.sizes())).toEqual([[false,false,false,false],[true,true,true,true],[true,true,true,true],[true,true,true,true]]);
 expect(await page.evaluate(()=>(window as any).cacheCheck.sessions())).toEqual([{sessionId:'other'}]);
 offline=true;await expect(page.evaluate(()=>(window as any).cacheCheck.read())).rejects.toThrow();
});

test('image-heavy chats above 5 MB stay cached in memory and IndexedDB, and newer tail pages beat stale view snapshots',async({page})=>{
 await page.goto(test.info().project.use.baseURL||'http://127.0.0.1:5173');
 const heavyBase64='iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB'+'A'.repeat(3_200_000);
 const heavyMessages=[
  {id:'img-1',role:'assistant' as const,blocks:[{type:'image' as const,source:{type:'base64',media_type:'image/png',data:heavyBase64}}]},
  {id:'img-2',role:'assistant' as const,blocks:[{type:'image' as const,source:{type:'base64',media_type:'image/png',data:heavyBase64}},{type:'text' as const,text:'Latest heavy reply'}]},
 ];
 await page.route('**/api/sessions/heavy-chat/messages?*',route=>route.fulfill({json:{messages:heavyMessages,previous:10,next:null,revision:'a'.repeat(64)}}));
 const result=await page.evaluate(async()=>{
  const cache=await import('/src/'+'chat-history-cache.ts') as typeof import('../src/chat-history-cache');
  await cache.clearHistoryCache();
  // Simulate an older frozen view snapshot from the beginning of the chat before images were added.
  await cache.writeHistoryView('heavy-scope','codex','heavy-chat',{messages:[{id:'old-start',role:'user',blocks:[{type:'text',text:'Ancient start'}]}],window:100,fromStart:false,hasMore:null});
  await new Promise(resolve=>setTimeout(resolve,25));
  // Fetch the newer >6 MB JSON (>12 MB UTF-16) tail page and remember it in RAM.
  const fetched=await cache.chatHistoryRequest({url:location.origin,token:'synthetic-heavy-token'},'/sessions/heavy-chat/messages?provider=codex&window=100','heavy-scope');
  cache.rememberTranscript('heavy-scope','codex','heavy-chat',fetched.messages,100,fetched.previous??null);
  const hot=cache.recentTranscript('heavy-scope','codex','heavy-chat');
  const durable=await cache.readHistoryView('heavy-scope','codex','heavy-chat',undefined,100,false);
  // Verify oversized transcript trims oldest messages instead of discarding the latest end.
  const huge=Array.from({length:8},(_,i)=>({id:'huge-'+i,role:'assistant' as const,blocks:[{type:'text' as const,text:'x'.repeat(2_800_000)}]}));
  cache.rememberTranscript('heavy-scope','codex','trimmed-chat',huge,100,null);
  const trimmed=cache.recentTranscript('heavy-scope','codex','trimmed-chat');
  return {
   hotIds:hot?.messages.map(m=>m.id)||[],
   durableIds:durable?.messages.map(m=>m.id)||[],
   trimmedLast:trimmed?.messages.at(-1)?.id||null,
   trimmedCount:trimmed?.messages.length||0,
   trimmedLessThanAll:(trimmed?.messages.length||0)<huge.length,
  };
 });
 expect(result).toEqual({
  hotIds:['img-1','img-2'],
  durableIds:['img-1','img-2'],
  trimmedLast:'huge-7',
  trimmedCount:expect.any(Number),
  trimmedLessThanAll:true,
 });
 expect(result.trimmedCount).toBeGreaterThan(0);
});

test('chat-cache-store hydrates IndexedDB tails into RAM offline for instant synchronous open',async({page})=>{
 await page.goto(test.info().project.use.baseURL||'http://127.0.0.1:5173');
 const saved=await page.evaluate(async()=>{
  const store=await (import('/src/'+'chat-cache-store.ts') as Promise<typeof import('../src/chat-cache-store')>);
  const cache=await (import('/src/'+'chat-history-cache.ts') as Promise<typeof import('../src/chat-history-cache')>);
  await cache.clearHistoryCache();
  const conn={url:'http://127.0.0.1:4318',token:'',desktop:true};
  const scope=store.resolveTranscriptScope(conn,store.DESKTOP_CACHE_SCOPE,'');
  const msgs=[
   {id:'u1',role:'user' as const,blocks:[{type:'text' as const,text:'Cached question'}]},
   {id:'a1',role:'assistant' as const,blocks:[{type:'text' as const,text:'Cached offline answer'}]},
  ];
  store.cacheChatTail(scope,'codex','offline-codex-1',msgs,100,12);
  await new Promise(resolve=>setTimeout(resolve,120));
  return {scopeLength:scope.length};
 });
 expect(saved.scopeLength).toBeGreaterThan(10);
 await page.reload();
 const hydrated=await page.evaluate(async()=>{
  const store=await (import('/src/'+'chat-cache-store.ts') as Promise<typeof import('../src/chat-cache-store')>);
  const conn={url:'http://127.0.0.1:4318',token:'',desktop:true};
  const ok=await store.hydrateChatFromDisk(conn,store.DESKTOP_CACHE_SCOPE,'codex','offline-codex-1','');
  const instant=store.readInstantTranscript(conn,store.DESKTOP_CACHE_SCOPE,'codex','offline-codex-1','');
  return {ok,ids:instant?.messages.map(m=>m.id)||[],fromRam:instant?.fromRam||false,hasMore:instant?.hasMore??null};
 });
 expect(hydrated).toEqual({ok:true,ids:['u1','a1'],fromRam:true,hasMore:12});
});
