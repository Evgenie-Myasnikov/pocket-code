import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { CodexService } from '../server/codex.js';
import {boardInstructions} from '../server/board-instructions.js';
import { codexMessage, isCodexMessage } from '../server/codex-content.js';
import { userAttachmentBlocks } from '../src/user-attachments';
import { CODEX_THREAD_BUSY, CodexRequestError, type CodexRpc } from '../server/codex-rpc.js';

class FakeRpc extends EventEmitter implements CodexRpc {
  requests: { method: string; params: any }[] = [];
  responses: { id: string | number; result: any }[] = [];
  rejections: (string | number)[] = [];
  config: any = { sandbox_mode: 'danger-full-access', approval_policy: 'on-request' };
  thread: any;
  handler?: (method: string, params: any) => any;
  closed = false;
  constructor(cwd: string) { super(); this.thread = { id: 'session-1', cwd, name: 'Test chat', updatedAt: 100, historyMode: 'legacy', turns: [], status: { type: 'idle' } }; }
  async request(method: string, params: any) {
    this.requests.push({ method, params });
    const result = this.handler?.(method, params); if (result !== undefined) return result;
    if (method === 'account/read') return { account: { type: 'chatgpt' }, requiresOpenaiAuth: true };
    if (method === 'model/list') return { data: [{ model: 'test-model', displayName: 'Test model' }, { model: 'hidden', hidden: true }] };
    if (method === 'config/read') return { config: this.config };
    if (method === 'thread/list') return { data: [this.thread], nextCursor: null };
    if (['thread/read', 'thread/start', 'thread/resume'].includes(method)) return { thread: this.thread };
    if (method === 'turn/start') return { turn: { id: 'turn-1', status: 'inProgress' } };
    return {};
  }
  notify() {}
  respond(id: string | number, result: unknown) { this.responses.push({ id, result }); }
  reject(id: string | number) { this.rejections.push(id); }
  close() { this.closed = true; this.emit('disconnect', new Error('Disconnected')); }
  notification(method: string, params: object) { this.emit('notification', { method, params: { threadId: 'session-1', turnId: 'turn-1', ...params } }); }
  serverRequest(id: number, method: string, params: object = {}) { this.emit('request', { id, method, params: { threadId: 'session-1', turnId: 'turn-1', ...params } }); }
}
async function setup(t: any, approvalTimeoutMs = 1000) {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'pocket-codex-'));
  const root = path.join(temp, 'project'), outside = path.join(temp, 'outside');
  await mkdir(root); await mkdir(outside);
  const rpc = new FakeRpc(root), service = new CodexService([root], { rpcFactory: () => rpc, approvalTimeoutMs });
  t.after(async () => { service.close(); assert.ok(path.resolve(temp).startsWith(path.resolve(os.tmpdir()) + path.sep)); await rm(temp, { recursive: true, force: true }); });
  const input = { id: 'job-1', cwd: root, text: 'Test request', mode: 'default' as const, maxBudgetUsd: 1 };
  return { root, outside, rpc, service, input };
}
async function until(predicate: () => boolean) {
  for (let n = 0; n < 200; n++) { if (predicate()) return; await new Promise(resolve => setTimeout(resolve, 5)); }
  assert.fail('Condition was not reached');
}

test('a Codex file change streams native patch revisions and attributes output usage to its own resumed turn',async t=>{
  const {service,rpc,input}=await setup(t);
  const events:string[]=[];service.recordEvent=(_job,kind)=>events.push(kind);
  service.start({...input,sessionId:'session-1'});
  await until(()=>rpc.requests.some(r=>r.method==='turn/start'));
  const notify=(method:string,data:object)=>rpc.notification(method,data);
  notify('fixture/futureEvent',{});assert.ok(events.includes('fixture/futureEvent'));
  const patch=(diff:string)=>[{path:'src/example.ts',kind:{type:'update',movePath:null},diff}];
  notify('item/started',{item:{type:'fileChange',id:'patch-1',status:'inProgress',changes:patch('+const a = 1;')}});
  await until(()=>service.get(input.id).writePreviews?.[0]?.content==='+const a = 1;');
  notify('item/fileChange/patchUpdated',{itemId:'patch-1',changes:patch('+const a = 1;\n+const b = 2;')});
  await until(()=>service.get(input.id).writePreviews?.[0]?.totalLines===2);
  assert.equal(service.get(input.id).writePreviews?.[0]?.content,'+const a = 1;\n+const b = 2;');
  notify('item/completed',{item:{type:'fileChange',id:'patch-1',status:'completed',changes:patch('+const a = 1;\n+const b = 2;')}});
  await until(()=>!service.get(input.id).writePreviews?.length);
  const sample=(threadOutput:number,lastOutput:number,latest:number,threadTotal:number)=>({tokenUsage:{total:{outputTokens:threadOutput,totalTokens:threadTotal},last:{outputTokens:lastOutput,totalTokens:latest},modelContextWindow:10000}});
  notify('item/started',{item:{type:'agentMessage',id:'reply',text:'',startedAtMs:1000}});
  notify('item/completed',{item:{type:'agentMessage',id:'reply',text:'Done',startedAtMs:1000,completedAtMs:2000}});
  const first=sample(1007,7,1500,3100);
  notify('thread/tokenUsage/updated',first);notify('thread/tokenUsage/updated',first);
  await until(()=>service.get(input.id).generation?.outputTokens===7);
  assert.deepEqual(service.get(input.id).generation,{outputTokens:7,outputTokensPerSecond:7,totalTokens:3100,contextTokens:1500,contextWindow:10000});
  notify('item/started',{item:{type:'agentMessage',id:'reply2',text:'',startedAtMs:4000}});
  notify('item/completed',{item:{type:'agentMessage',id:'reply2',text:'More',startedAtMs:4000,completedAtMs:4500}});
  notify('turn/completed',{turn:{id:'turn-1',status:'completed'}});
  await until(()=>service.get(input.id).status==='done');
  notify('thread/tokenUsage/updated',{...sample(1200,100,9999,60000),turnId:'another-turn'});
  notify('thread/tokenUsage/updated',sample(1010,3,2000,4800));
  await until(()=>service.get(input.id).generation?.outputTokens===10);
  assert.deepEqual(service.get(input.id).generation,{outputTokens:10,outputTokensPerSecond:6,totalTokens:4800,contextTokens:2000,contextWindow:10000});
});

test('Codex lists beyond twenty pages and rejects a stalled listing cursor',async t=>{
 const {service,rpc}=await setup(t);
 rpc.handler=(method,params)=>{
  if(method!=='thread/list')return undefined;
  assert.ok(params.sourceKinds.includes('unknown'));
  const page=Number(params.cursor||0);
  return {data:[{...rpc.thread,id:'thread-'+page}],nextCursor:page<24?String(page+1):null};
 };
 assert.equal((await service.sessions()).length,25);
 const {service:stalled,rpc:stalledRpc}=await setup(t);
 stalledRpc.handler=method=>method==='thread/list'?{data:[],nextCursor:'same'}:undefined;
 await assert.rejects(stalled.sessions(),/incomplete/);
});

test('Codex attaches managed board MCP to new and resumed threads without replacing other settings',async t=>{
 for(const sessionId of [undefined,'session-1']){
  const {rpc,service,input,root}=await setup(t),server={command:'node',args:['board-proxy.mjs'],env:{POCKET_PORT:'4318'}};
  service.setBoardMcpConfiguration(cwd=>{assert.equal(cwd,root);return {'pocket-code-boards':server};});
  service.start({...input,sessionId});await until(()=>rpc.requests.some(r=>r.method==='turn/start'));
  const thread=rpc.requests.find(r=>r.method===(sessionId?'thread/resume':'thread/start'))!;
  assert.deepEqual(thread.params.config,{'mcp_servers.pocket-code-boards':server});service.stop(input.id);
 }
 const {rpc,service,input}=await setup(t);service.start(input);await until(()=>rpc.requests.some(r=>r.method==='turn/start'));
 assert.equal(rpc.requests.find(r=>r.method==='thread/start')!.params.config,undefined);service.stop(input.id);
});

test('active Codex follow-ups steer the exact turn once and reject a finished run',async t=>{
  const {service,rpc,input}=await setup(t);service.start(input);
  await until(()=>Boolean(service.get(input.id).turnId));
  const message={id:'followup-1',text:'Focus on tests'};
  await Promise.all([service.followup(input.id,message),service.followup(input.id,message)]);
  const requests=rpc.requests.filter(entry=>entry.method==='turn/steer');assert.equal(requests.length,1);
  assert.equal(requests[0].params.expectedTurnId,'turn-1');assert.equal(requests[0].params.clientUserMessageId,message.id);
  assert.equal(service.get(input.id).messages.filter(item=>item.id===message.id).length,1);
  rpc.notification('turn/completed',{turn:{id:'turn-1',status:'completed'}});await until(()=>service.get(input.id).status==='done');
  await assert.rejects(service.followup(input.id,{id:'late',text:'Late'}),/ended/);
});

test('board reopening refreshes the Codex tool cache only after active work finishes and preserves the conversation',async t=>{
 const {service,rpc,input,root,outside}=await setup(t);service.start(input);await until(()=>Boolean(service.get(input.id).turnId));
 service.refreshBoardMcp(outside);assert.equal(rpc.closed,false);service.refreshBoardMcp(root);service.refreshBoardMcp(root);
 assert.equal(rpc.closed,false);assert.equal(service.get(input.id).status,'running');
 rpc.notification('turn/completed',{turn:{id:'turn-1',status:'completed'}});await until(()=>service.get(input.id).status==='done');
 assert.equal(rpc.closed,true);assert.equal(service.get(input.id).sessionId,'session-1');assert.equal(service.get(input.id).messages[0].blocks[0].text,input.text);
 assert.equal(rpc.requests.some(r=>r.method==='turn/interrupt'),false);assert.equal(service.get(input.id).error,undefined);
});

test('Codex status uses existing sign-in and exposes model capabilities without account details', async t => {
  const { rpc, service } = await setup(t);
  assert.deepEqual(await service.status(), { available: true, authenticated: true, models: [{ id: 'test-model', name: 'Test model', reasoningEfforts: [], isDefault: false }] });
  assert.equal(rpc.requests[0].method, 'initialize');
  assert.deepEqual(rpc.requests.find(r => r.method === 'account/read')?.params, { refreshToken: false });
});

test('Persistent keeps one interruptible turn across clock sleeps, steering and stop',async t=>{
  const {service,rpc,input}=await setup(t);
  const model='long-running';
  rpc.handler=method=>method==='model/list'?{data:[{model,supportedReasoningEfforts:[{reasoningEffort:'persistent'}]}]}:undefined;
  service.start({...input,model,reasoningEffort:'persistent',codexAccess:'ask'});
  const job=service.get(input.id);
  await until(()=>!!job.turnId);
  const start=rpc.requests.find(r=>r.method==='turn/start')!.params;
  assert.equal(start.effort,'persistent');
  assert.equal(start.approvalPolicy,'on-request');
  assert.equal(start.sandboxPolicy.type,'workspaceWrite');
  assert.equal(service.view(job).codexPersistent,true);
  const item={type:'sleep',id:'nap',durationMs:60_000};
  const before=Date.now();
  rpc.notification('item/started',{item});
  await job.eventQueue;
  const untilMs=service.view(job).codexRestUntil!;
  assert.ok(untilMs>=before+item.durationMs && untilMs<=Date.now()+item.durationMs);
  assert.equal(job.messages.length,1);
  assert.equal(isCodexMessage(item),false);
  assert.equal(await codexMessage(item,[]),null);
  rpc.notification('item/completed',{item:{...item,id:'previous'}});
  await job.eventQueue;
  assert.equal(service.view(job).codexRestUntil,untilMs);
  await service.followup(input.id,{id:'steer',text:'Check the example now'});
  assert.equal(rpc.requests.filter(r=>r.method==='turn/start').length,1);
  assert.equal(rpc.requests.find(r=>r.method==='turn/steer')!.params.expectedTurnId,'turn-1');
  rpc.notification('item/completed',{item});
  await job.eventQueue;
  assert.equal(service.view(job).codexRestUntil,undefined);
  assert.equal(service.view(job).codexPersistent,true);
  rpc.notification('item/started',{item:{...item,id:'next'}});
  await job.eventQueue;
  service.stop(input.id);
  await until(()=>job.status==='stopped');
  assert.equal(service.view(job).codexRestUntil,undefined);
  assert.equal(service.view(job).codexPersistent,undefined);
  assert.equal(rpc.requests.filter(r=>r.method==='turn/interrupt').length,1);
});

test('Codex retains a day-long turn and ages its result from completion',async t=>{
  const {service,rpc,input}=await setup(t);
  t.mock.timers.enable({apis:['Date'],now:Date.now()});
  service.start(input);
  await until(()=>!!service.get(input.id).turnId);
  const day=86_400_000;
  t.mock.timers.tick(day+1);
  service.trimCompleted();
  assert.equal(service.get(input.id).status,'running');
  assert.equal(service.reconnectWhenIdle(),false);
  rpc.notification('turn/completed',{turn:{id:'turn-1',status:'completed'}});
  await until(()=>service.get(input.id).status==='done');
  service.trimCompleted();
  assert.equal(service.get(input.id).status,'done');
  t.mock.timers.tick(day+1);
  service.trimCompleted();
  assert.deepEqual(service.list(),[]);
});

test('Codex sends video app mentions, local audio, speed and persistent effort on the right turn',async t=>{
  const {root,service,rpc,input}=await setup(t);
  const video=path.join(root,'screen recording.MP4'),audio=path.join(root,'sample.wav');
  await writeFile(video,'synthetic');await writeFile(audio,'synthetic');
  const tier={id:'priority',name:'Fast',description:'Higher usage'};
  const model={model:'gpt-6.3-astra',inputModalities:['text','image','audio',null],serviceTiers:[tier,{id:'invalid tier'}],
    supportedReasoningEfforts:[{reasoningEffort:'persistent'}]};
  rpc.handler=(method,params)=>{
    if(method==='model/list')return {data:[model]};
    if(method==='thread/resume')return {thread:rpc.thread,model:model.model};
    if(method==='mcpServerStatus/list'){
      assert.equal(params.threadId,rpc.thread.id);assert.equal(params.connectorId,'connector_openai_video_tool');
      return {data:[{name:'codex_apps',tools:{'video_understanding.get_metadata':{},'video_understanding.video_view':{}}}]};
    }
  };
  const [choice]=(await service.status()).models;
  assert.deepEqual(choice.inputModalities,['text','image','audio']);assert.deepEqual(choice.serviceTiers,[tier]);
  const attachmentPaths=[video,audio],displayText='Find the change';
  const text=displayText+'\n\nFiles attached by the user (read these local files as needed):\n'+attachmentPaths.map(file=>JSON.stringify(file)).join('\n');
  service.start({...input,sessionId:rpc.thread.id,reasoningEffort:'persistent',serviceTier:'priority',attachmentPaths,text,displayText});
  await until(()=>!!service.get(input.id).turnId);
  await service.followup(input.id,{id:'more',text,displayText,attachmentPaths});
  const start=rpc.requests.find(r=>r.method==='turn/start')!.params,steer=rpc.requests.find(r=>r.method==='turn/steer')!.params;
  assert.equal(start.effort,'persistent');assert.equal(start.serviceTierForTurn,'priority');assert.equal(start.serviceTier,undefined);
  assert.equal(steer.expectedTurnId,'turn-1');assert.deepEqual(steer.input,start.input);
  assert.match(start.input[0].text,/\$video-understanding/);assert.ok(start.input[0].text.includes(JSON.stringify(video)));
  assert.deepEqual(start.input.slice(1),[{type:'mention',name:'video-understanding',path:'app://connector_openai_video_tool'},{type:'localAudio',path:audio}]);
  const saved=await codexMessage({type:'userMessage',id:'saved',content:start.input},[root]);
  const blocks=userAttachmentBlocks(saved!.blocks);
  assert.equal(blocks.length,3);assert.equal(blocks[0].text,displayText);
  assert.deepEqual(new Set(blocks.slice(1).map(b=>b.attachmentPath)),new Set(attachmentPaths));
  const remote=await codexMessage({type:'userMessage',id:'remote',content:[{type:'audio',url:'data:audio/wav;base64,AAAA'}]},[]);
  assert.doesNotMatch(JSON.stringify(remote),/base64/);
  const frames=await codexMessage({id:'sample',type:'mcpToolCall',server:'codex_apps',tool:'video_understanding.video_view',
    arguments:{source_ref:'temporary'},result:{content:[{type:'image',mimeType:'image/png',data:'AAAA'}]}},[]);
  assert.equal(frames?.blocks[0].type,'tool_use');
  assert.doesNotMatch(JSON.stringify(frames),/temporary|AAAA/);
});

test('missing Codex media capabilities and unadvertised speed never start inference or steer a turn',async t=>{
  const {root,outside,service,rpc,input}=await setup(t);
  const video=path.join(root,'video.webm'),audio=path.join(root,'sample.mp3'),unshared=path.join(outside,'sample.mp3');
  for(const file of [video,audio,unshared])await writeFile(file,'synthetic');
  const model='fixture';
  rpc.handler=method=>method==='model/list'?{data:[{model,inputModalities:['text','image']}]}:undefined;
  for(const [id,extra,reason] of [
    ['video',{attachmentPaths:[video]},/Video Understanding/],['audio',{attachmentPaths:[audio]},/audio input/],
    ['speed',{serviceTier:'priority'},/speed/],['outside',{attachmentPaths:[unshared]},/папок/]
  ] satisfies [string,{attachmentPaths?:string[];serviceTier?:string},RegExp][]){
    service.start({...input,id,model,...extra});
    await until(()=>service.get(id).status==='error');
    assert.match(service.get(id).error||'',reason);
    assert.equal(service.view(service.get(id)).errorCode,'codex_input_unavailable');
    assert.deepEqual(service.get(id).messages,[]);
  }
  assert.equal(rpc.requests.some(r=>r.method==='turn/start'),false);
  service.start({...input,model});
  await until(()=>!!service.get(input.id).turnId);
  await assert.rejects(service.followup(input.id,{id:'missing',text:'Listen',attachmentPaths:[audio]}),/audio input/);
  assert.equal(rpc.requests.some(r=>r.method==='turn/steer'),false);
});

test('Codex choices omit Legacy, 6.2 Astra and 6.0 without hiding other variants or newer releases', async t => {
  const {service,rpc}=await setup(t);
  rpc.handler=method=>method==='model/list'?{data:[
    {model:'gpt-6.3-astra',isDefault:true,defaultReasoningEffort:'high',supportedReasoningEfforts:[{reasoningEffort:'high'}]},
    {model:'gpt-6.2-astra'}, {model:'gpt-6.2-sol'}, {model:'gpt-6.1-terra'}, {model:'gpt-6.1-sol'},
    {model:'gpt-6'}, {model:'gpt-6-astra'}, {model:'gpt-6-sol'}, {model:'gpt-6-luna'},
    {model:'gpt-6.0'}, {model:'gpt-6.0-astra'}, {model:'gpt-6.10-astra'},
    {model:'gpt-5.6-luna',description:'Legacy fast model'}, {model:'old',displayName:'Old (Legacy)'},
    {model:'hidden',hidden:true}
  ]}:undefined;
  const {models}=await service.status();
  assert.deepEqual(models.map(model=>model.id),['gpt-6.3-astra','gpt-6.2-sol','gpt-6.1-terra','gpt-6.1-sol','gpt-6.10-astra']);
  assert.equal(models[0].isDefault,true);
  assert.equal(models[0].defaultReasoningEffort,'high');
});

test('Codex effort choices come from the current model catalog, including new levels', async t => {
  const { rpc, service } = await setup(t);
  rpc.handler = method => method === 'model/list' ? { data: [{ model: 'test-model', displayName: 'Test model', isDefault: true, defaultReasoningEffort: 'low',
    supportedReasoningEfforts: [{reasoningEffort:'low'},{reasoningEffort:'ultra'},{reasoningEffort:'ultra'}, {reasoningEffort:''}, {reasoningEffort:'bad\nvalue'}] },
    {model:'other',defaultReasoningEffort:'unavailable',supportedReasoningEfforts:[{reasoningEffort:'medium'}]}, {model:'hidden',hidden:true}] } : undefined;
  const status = await service.status();
  assert.deepEqual(status.models, [{id:'test-model',name:'Test model',isDefault:true,defaultReasoningEffort:'low',reasoningEfforts:['low','ultra']},
    {id:'other',name:'other',isDefault:false,reasoningEfforts:['medium']}]);
});

test('Codex forwards supported effort for new and resumed chats and omits an unselected effort', async t => {
  for (const sessionId of [undefined, 'session-1']) {
    const { rpc, service, input } = await setup(t);
    rpc.handler = method => method === 'model/list' ? {data:[{model:'test-model',supportedReasoningEfforts:[{reasoningEffort:'ultra'}]}]} :
      method === 'thread/start' || method === 'thread/resume' ? {thread:rpc.thread,model:'test-model'} : undefined;
    service.start({...input,sessionId,reasoningEffort:'ultra'});
    await until(()=>rpc.requests.some(request=>request.method==='turn/start'));
    const turn=rpc.requests.find(request=>request.method==='turn/start')!;
    assert.equal(turn.params.effort,'ultra');assert.equal(turn.params.reasoningEffort,undefined);
    service.stop(input.id);
  }
  const {rpc,service,input}=await setup(t);
  service.start(input);await until(()=>rpc.requests.some(request=>request.method==='turn/start'));
  assert.ok(!('effort' in rpc.requests.find(request=>request.method==='turn/start')!.params));
  assert.ok(!rpc.requests.some(request=>request.method==='model/list'),'unchanged clients do not need catalog validation');
});

test('Codex still checks the provider effort for a model saved before it left the picker',async t=>{
  const {rpc,service,input}=await setup(t);
  const model='gpt-6.2-astra';
  rpc.handler=method=>method==='model/list'?{data:[{model,supportedReasoningEfforts:[{reasoningEffort:'high'}]}]}:undefined;
  assert.deepEqual((await service.status()).models,[]);
  service.start({...input,model,reasoningEffort:'high'});
  await until(()=>!!service.get(input.id).turnId);
  assert.equal(rpc.requests.find(request=>request.method==='turn/start')!.params.effort,'high');
});

test('Codex validates effort against the effective resumed model before starting inference', async t => {
  const {rpc,service,input}=await setup(t);
  rpc.handler=method=>method==='thread/resume'?{thread:rpc.thread,model:'actual-model'}:method==='model/list'?{data:[
    {model:'picker-default',isDefault:true,supportedReasoningEfforts:[{reasoningEffort:'ultra'}]},
    {model:'actual-model',supportedReasoningEfforts:[{reasoningEffort:'medium'}]}]}:undefined;
  service.start({...input,sessionId:'session-1',reasoningEffort:'ultra'});
  await until(()=>service.get(input.id).status==='error');
  assert.match(service.get(input.id).error||'',/reasoning effort is unavailable/);
  assert.ok(!rpc.requests.some(request=>request.method==='turn/start'));
  service.start({...input,id:'job-2',sessionId:'session-1',model:'picker-default',reasoningEffort:'ultra'});
  await until(()=>rpc.requests.some(request=>request.method==='turn/start'));
  assert.equal(rpc.requests.find(request=>request.method==='turn/start')!.params.model,'picker-default','an explicit turn model takes precedence over the resumed default');
});

test('Codex lists only allowed projects and checks scope before loading history', async t => {
  const { rpc, service, root, outside } = await setup(t);
  const valid = { ...rpc.thread };
  rpc.handler = method => method === 'thread/list' ? { data: [valid, { ...valid, id: 'outside', cwd: outside }], nextCursor: null } : undefined;
  const sessions = await service.sessions(); assert.equal(sessions.length, 1); assert.equal(sessions[0].cwd, root); assert.equal(sessions[0].provider, 'codex');
  rpc.thread.cwd = outside;
  await assert.rejects(service.messages('session-1'), (error: any) => error.status === 403);
  assert.equal(rpc.requests.filter(r => r.method === 'thread/read' && r.params.includeTurns).length, 0);
});

test('all-project history includes other folders read-only without allowing resume or file access',async t=>{
 const {rpc,root,outside,input}=await setup(t);
 const service=new CodexService([root],{rpcFactory:()=>rpc,allProjectHistory:true});t.after(()=>service.close());
 const valid={...rpc.thread};rpc.handler=(method,params)=>method==='thread/list'?{data:params.cursor?[{...valid,id:'outside',cwd:outside}]:[valid],nextCursor:params.cursor?null:'page-2'}:undefined;
 const sessions=await service.sessions();assert.equal(sessions.length,2);assert.equal(sessions.find(s=>s.sessionId==='outside')?.readOnly,true);assert.equal(sessions.find(s=>s.sessionId===valid.id)?.readOnly,undefined);
 rpc.thread={...valid,cwd:outside,turns:[{items:[{id:'answer',type:'agentMessage',text:'Saved response'}]}]};
 assert.equal((await service.messages('outside')).length,1);
 service.start({...input,sessionId:'outside'});await until(()=>service.get(input.id).status==='error');
 assert.equal(rpc.requests.some(r=>r.method==='thread/resume'||r.method==='turn/start'),false);
});

test('Codex paginated history preserves rich content and excludes private reasoning', async t => {
  const { rpc, service } = await setup(t); rpc.thread.historyMode = 'paginated';
  rpc.handler = (method, params) => method === 'thread/items/list' ? params.cursor ? { data: [{ item: { id: 'a', type: 'agentMessage', text: 'Done' } }], nextCursor: null } : {
    data: [{ item: { id: 'u', type: 'userMessage', content: [{ type: 'text', text: 'Question' }] } },
      { item: { id: 'r', type: 'reasoning', summary: ['Public summary'], content: ['PRIVATE_REASONING'] } },
      { item: { id: 'tool', type: 'mcpToolCall', server: 'test', tool: 'lookup', arguments: {}, result: { content: [{ type: 'text', text: 'Found' }, { type: 'image', mimeType: 'image/png', data: 'aGVsbG8=' }] } } }], nextCursor: 'page-2' } : undefined;
  const messages = await service.messages('session-1');
  assert.equal(messages.length, 4); assert.ok(!JSON.stringify(messages).includes('PRIVATE_REASONING'));
  assert.equal(messages[2].blocks[1].type, 'tool_result'); assert.equal((messages[2].blocks[1].content as any[])[1].type, 'image');
  assert.equal(messages[3].blocks[0].text, 'Done');
});

test('Codex permits history reads while another client owns the writer, and retries only explicitly after release', async t => {
  const { rpc, service, input } = await setup(t);
  rpc.thread.historyMode = 'paginated';
  let locked = true;
  rpc.handler = method => {
    if (method === 'thread/items/list') return { data: [{ item: { id: 'saved', type: 'agentMessage', text: 'Saved history' } }], nextCursor: null };
    if (method === 'thread/resume' && locked) throw new CodexRequestError(method, { code: -32600, message: 'thread session-1 already has an active writer' });
  };
  assert.equal((await service.messages('session-1'))[0].blocks[0].text, 'Saved history');
  service.start({ ...input, sessionId: 'session-1' });
  await until(() => service.get(input.id).status === 'error');
  const rejected = service.view(service.get(input.id));
  assert.equal(rejected.errorCode, 'codex_thread_busy'); assert.equal(rejected.error, CODEX_THREAD_BUSY);
  assert.equal(rejected.messages[0].blocks[0].text, input.text);
  assert.equal(rpc.requests.some(request => request.method === 'turn/start'), false);
  assert.equal((await service.messages('session-1')).length, 1);
  locked = false;
  assert.equal(service.get(input.id).status, 'error');
  service.start({ ...input, id: 'explicit-retry', sessionId: 'session-1' });
  await until(() => Boolean(service.get('explicit-retry').turnId));
  assert.equal(rpc.requests.filter(request => request.method === 'turn/start').length, 1);
});

test('Codex request errors expose the operation but never raw config or unrecognized error bodies', () => {
  const secret = 'private-config-secret';
  for (const error of [
    new CodexRequestError('thread/read', { code: -32600, message: secret }),
    new CodexRequestError('thread/resume', { code: -32600, message: `thread ${secret} already has an active writer\n${secret}` }),
    new CodexRequestError('thread/resume', { code: -1, message: 'thread synthetic already has an active writer' }),
  ]) {
    assert.equal(error.errorCode, undefined); assert.ok(!error.message.includes(secret));
    assert.ok(!JSON.stringify(error).includes(secret)); assert.ok(error.message.includes(error.method));
  }
});

test('Codex defaults to full access with image attachments and normalized streaming', async t => {
  const { rpc, service, input, root } = await setup(t);
  const image = path.join(root, 'image.png'); await writeFile(image, 'image');
  service.start({ ...input, attachmentPaths: [image] });
  await until(() => Boolean(service.get(input.id).turnId));
  const start = rpc.requests.find(r => r.method === 'thread/start')!.params; assert.equal(start.developerInstructions,boardInstructions);
  assert.equal(start.sandbox, 'danger-full-access'); assert.equal(start.approvalPolicy, 'never'); assert.equal(start.approvalsReviewer, 'user');
  const turn = rpc.requests.find(r => r.method === 'turn/start')!.params;
  assert.deepEqual(turn.sandboxPolicy, { type: 'dangerFullAccess' }); assert.equal(turn.approvalPolicy, 'never');
  assert.equal(turn.input[1].type, 'localImage');
  rpc.notification('item/agentMessage/delta', { delta: 'Hello' });
  await until(() => service.get(input.id).partial === 'Hello');
  rpc.notification('item/completed', { item: { id: 'assistant-1', type: 'agentMessage', text: 'Hello world' } });
  rpc.notification('turn/completed', { turn: { id: 'turn-1', status: 'completed' } });
  await until(() => service.get(input.id).status === 'done');
  const view = service.view(service.get(input.id));
  assert.equal(view.partial, ''); assert.equal(view.messages[1].blocks[0].text, 'Hello world'); assert.equal(view.provider, 'codex');
  assert.equal('eventQueue' in view, false); assert.equal('pending' in view, false);
});

test('Codex Plan remains read-only with no escalation despite Full access preference', async t => {
  const { rpc, service, input } = await setup(t); rpc.config = { sandbox_mode: 'read-only', approval_policy: 'untrusted' };
  service.start({ ...input, mode: 'plan', codexAccess: 'full' }); await until(() => Boolean(service.get(input.id).turnId));
  const turn = rpc.requests.find(r => r.method === 'turn/start')!.params;
  assert.equal(turn.sandboxPolicy.type, 'readOnly'); assert.equal(turn.approvalPolicy, 'never'); assert.equal(turn.approvalsReviewer, 'user');
});

for (const access of ['ask', 'auto'] as const) test(`Codex ${access} applies to resumed threads and each turn`, async t => {
  const { rpc, service, input, root } = await setup(t);
  service.start({ ...input, sessionId: 'session-1', codexAccess: access });
  await until(() => Boolean(service.get(input.id).turnId));
  const resume = rpc.requests.find(r => r.method === 'thread/resume')!.params; assert.equal(resume.developerInstructions,boardInstructions);
  const turn = rpc.requests.find(r => r.method === 'turn/start')!.params;
  assert.equal(resume.sandbox, 'workspace-write');
  for (const params of [resume, turn]) {
    assert.equal(params.approvalPolicy, 'on-request');
    assert.equal(params.approvalsReviewer, access === 'auto' ? 'auto_review' : 'user');
  }
  assert.equal(turn.sandboxPolicy.networkAccess, false);
  assert.deepEqual(turn.sandboxPolicy.writableRoots, [root]);
});

test('Codex stops before a turn when the host applies a different access mode', async t => {
  const { rpc, service, input } = await setup(t);
  rpc.handler = method => method === 'thread/start' ? { thread: rpc.thread, approvalPolicy: 'on-request', approvalsReviewer: 'user', sandbox: { type: 'workspaceWrite' } } : undefined;
  service.start(input); await until(() => service.get(input.id).status === 'error');
  assert.match(service.get(input.id).error!, /selected access mode/);
  assert.equal(rpc.requests.some(r => r.method === 'turn/start'), false);
});

test('Codex forwards managed policy rejection without retrying a less restrictive mode', async t => {
  const { rpc, service, input } = await setup(t);
  rpc.handler = method => { if (method === 'thread/start') throw new Error('Managed policy rejects this access mode'); };
  service.start(input); await until(() => service.get(input.id).status === 'error');
  assert.equal(rpc.requests.filter(r => r.method === 'thread/start').length, 1);
  assert.equal(rpc.requests.some(r => r.method === 'turn/start'), false);
});

test('Codex refuses resume outside allowed roots and mismatched project', async t => {
  const { rpc, service, input, root, outside } = await setup(t);
  rpc.thread.cwd = outside; service.start({ ...input, sessionId: 'session-1' });
  await until(() => service.get(input.id).status === 'error');
  assert.equal(rpc.requests.some(r => r.method === 'thread/resume'), false);
  const nested = path.join(root, 'nested'); await mkdir(nested); rpc.thread.cwd = nested;
  service.start({ ...input, id: 'job-2', sessionId: 'session-1' });
  await until(() => service.get('job-2').status === 'error');
  assert.equal(rpc.requests.some(r => r.method === 'turn/start'), false);
});

test('Codex routes single-use approvals and question answers and denies unsupported grants', async t => {
  const { rpc, service, input } = await setup(t); service.start(input); await until(() => Boolean(service.get(input.id).turnId));
  rpc.serverRequest(10, 'item/commandExecution/requestApproval', { command: 'test command', availableDecisions: ['accept', 'decline'] });
  const approval = service.get(input.id).approvals[0]; service.approve(input.id, approval.id, true);
  assert.deepEqual(rpc.responses[0], { id: 10, result: { decision: 'accept' } });
  assert.throws(() => service.approve(input.id, approval.id, true), (error: any) => error.status === 409);
  rpc.serverRequest(11, 'item/tool/requestUserInput', { questions: [{ id: 'choice', question: 'Which?', options: [{ label: 'First', description: 'One' }] }] });
  const question = service.get(input.id).approvals[0]; assert.equal(question.tool, 'AskUserQuestion');
  service.approve(input.id, question.id, true, { 'Which?': 'First' });
  assert.deepEqual(rpc.responses[1], { id: 11, result: { answers: { choice: { answers: ['First'] } } } });
  rpc.serverRequest(13, 'item/tool/requestUserInput', { questions: [{ id: 'one', header:'First setting', question: 'Which?' },{id:'two',question:'Which?'}] });
  const repeated=service.get(input.id).approvals[0];
  assert.equal((repeated.input.questions as any[])[0].header,'First setting');
  service.approve(input.id,repeated.id,true,{one:'A',two:'B'});
  assert.deepEqual(rpc.responses[2],{id:13,result:{answers:{one:{answers:['A']},two:{answers:['B']}}}});
  rpc.serverRequest(12, 'item/permissions/requestApproval', { permissions: { network: { enabled: true } } });
  assert.deepEqual(rpc.rejections, [12]); assert.equal(service.get(input.id).approvals.length, 0);
});

test('Codex approval timeout fails closed and stop cancels pending approval', async t => {
  const { rpc, service, input } = await setup(t, 25); service.start(input); await until(() => Boolean(service.get(input.id).turnId));
  rpc.serverRequest(20, 'item/fileChange/requestApproval', { reason: 'Edit' });
  await until(() => rpc.responses.some(r => r.id === 20));
  assert.deepEqual(rpc.responses.find(r => r.id === 20)?.result, { decision: 'decline' });
  rpc.serverRequest(21, 'item/commandExecution/requestApproval', { command: 'Run' }); service.stop(input.id);
  await until(() => service.get(input.id).status === 'stopped');
  assert.deepEqual(rpc.responses.find(r => r.id === 21)?.result, { decision: 'decline' });
  assert.equal(rpc.requests.find(r => r.method === 'turn/interrupt')?.params.turnId, 'turn-1');
});

test('Codex permits independent chats in a project and blocks a second writer to one history',async t=>{
 const {rpc,service,input}=await setup(t);let serial=0;
 rpc.handler=(method,params)=>method==='thread/start'?{thread:{...rpc.thread,id:`parallel-${++serial}`}}:method==='turn/start'?{turn:{id:`turn-${params.threadId}`,status:'inProgress'}}:undefined;
 service.start(input);await until(()=>!!service.get(input.id).turnId);
 const second={...input,id:'independent-chat'};service.start(second);await until(()=>!!service.get(second.id).turnId);
 assert.equal(service.list().filter(job=>job.status==='running').length,2);
 assert.notEqual(service.get(input.id).sessionId,service.get(second.id).sessionId);
 assert.throws(()=>service.start({...input,id:'duplicate-history',sessionId:service.get(input.id).sessionId}),/already running/);
});

test('Codex admits independent chats past both former limits and retains a stopped job for retries',async t=>{
  const {rpc,service,input}=await setup(t);
  let serial=0;
  rpc.handler=(method,params)=>method==='thread/start'?{thread:{...rpc.thread,id:`parallel-${++serial}`}}:
    method==='turn/start'?{turn:{id:`turn-${params.threadId}`,status:'inProgress'}}:undefined;
  const requests=Array.from({length:101},(_,i)=>({...input,id:'job-'+i}));
  for(const request of requests)service.start(request);
  await until(()=>requests.every(request=>!!service.get(request.id).turnId));
  assert.equal(new Set(service.list().map(job=>job.sessionId)).size,101);
  assert.equal(service.list().filter(job=>job.status==='running').length,101);
  service.stop(input.id);
  await until(()=>service.get(input.id).status==='stopped');
  service.start({...input,id:'another'});
  await until(()=>!!service.get('another').turnId);
  assert.equal(service.start(input).status,'stopped');
  assert.equal(service.list().filter(job=>job.status==='running').length,101);
  assert.equal(rpc.requests.filter(r=>r.method==='turn/interrupt').length,1);
  assert.equal(rpc.requests.filter(r=>r.method==='turn/start').length,102);
  for(const request of requests)service.stop(request.id);
  await until(()=>requests.every(request=>service.get(request.id).status==='stopped'));
  service.trimCompleted();
  assert.equal(service.list().filter(job=>job.status==='stopped').length,90);
  assert.equal(service.get('another').status,'running');
});

test('Codex stop during turn/start waits for its ID before interrupting and releasing the history', async t => {
  const { rpc, service, input } = await setup(t);
  let resolveTurn!: (value: any) => void;
  rpc.handler = method => method === 'turn/start' ? new Promise(resolve => { resolveTurn = resolve; }) : undefined;
  service.start(input); await until(() => Boolean(resolveTurn)); service.stop(input.id);
  assert.equal(service.get(input.id).status, 'running');
  assert.throws(() => service.start({ ...input, id: 'job-2',sessionId:service.get(input.id).sessionId }), (error: any) => error.status === 409);
  resolveTurn({ turn: { id: 'late-turn', status: 'inProgress' } });
  await until(() => service.get(input.id).status === 'stopped');
  assert.equal(rpc.requests.find(r => r.method === 'turn/interrupt')?.params.turnId, 'late-turn');
});

test('Codex local image history cannot read a file outside configured project roots', async t => {
  const { root, outside } = await setup(t);
  const file = path.join(outside, 'private.png'); await writeFile(file, 'PRIVATE_BYTES');
  const message = await codexMessage({ id: 'image-1', type: 'imageView', path: file }, [root]);
  assert.equal(message?.blocks[0].type, 'text'); assert.ok(!JSON.stringify(message).includes('UFJJVkFURV9CWVRFUw=='));
});

test('Codex accepts explicitly configured upload storage without exposing it as a project', async t => {
  const { root, outside, rpc, input } = await setup(t);
  const service = new CodexService([root], { rpcFactory: () => rpc, attachmentRoots: [outside] });
  t.after(() => service.close());
  const image = path.join(outside, 'uploaded.png'), document = path.join(outside, 'notes.txt');
  await writeFile(image, 'image'); await writeFile(document, 'Notes');
  service.start({ ...input, codexAccess: 'ask', attachmentPaths: [image, document] }); await until(() => Boolean(service.get(input.id).turnId));
  const params = rpc.requests.find(r => r.method === 'turn/start')!.params;
  assert.equal(params.input[1].path, image); assert.ok(params.input[2].text.includes(document));
  assert.deepEqual(params.sandboxPolicy.writableRoots, [root]);
  rpc.thread.cwd = outside;
  assert.deepEqual(await service.sessions(), []);
  await assert.rejects(service.messages('session-1'), (error: any) => error.status === 403);
});

test('Codex displays inline conversation and generated raster images without permitting SVG', async () => {
  const data = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB';
  const user = await codexMessage({ id: 'user-image', type: 'userMessage', content: [{ type: 'image', url: `data:image/png;base64,${data}` }] }, []);
  const generated = await codexMessage({ id: 'generated-image', type: 'imageGeneration', result: data, status: 'completed' }, []);
  const unsafe = await codexMessage({ id: 'svg', type: 'userMessage', content: [{ type: 'image', url: 'data:image/svg+xml;base64,PHN2Zz4=' }] }, []);
  assert.equal(user?.blocks[0].source?.media_type, 'image/png'); assert.equal(generated?.blocks[0].type, 'image');
  assert.equal(unsafe?.blocks[0].type, 'text');
});


test('large Codex history pages preserve every image and allow sending in the same thread', async t => {
  const { rpc, service, input, root } = await setup(t);
  const { createApp } = await import('../server/app.js');
  const { randomUUID } = await import('node:crypto');
  const sessionId = randomUUID();
  rpc.thread.id = sessionId; rpc.thread.historyMode = 'paginated';
  const data = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB' + 'A'.repeat(1_000_000);
  const items = Array.from({ length: 20 }, (_, n) => ({ id: `image-${n}`, type: 'imageGeneration', result: data, status: 'completed' }));
  rpc.handler = (method, params) => method === 'thread/items/list'
    ? { data: items.slice(Number(params.cursor || 0), Number(params.cursor || 0) + 5).map(item => ({ item })), nextCursor: Number(params.cursor || 0) + 5 < items.length ? String(Number(params.cursor || 0) + 5) : null } : undefined;
  // The old whole-history path reproduces the reported failure.
  await assert.rejects(service.messages(sessionId), (error: any) => error.status === 413);
  assert.equal(await service.messageCount(sessionId), 20);
  const runtime = await createApp({ roots: [root], uploads: path.join(root, 'uploads'), token: 't'.repeat(43), hostName: 'Fixture', desktopSessionIndexes: [], codex: service });
  const server = runtime.app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  t.after(async () => { runtime.terminals.close(); await new Promise<void>(resolve => server.close(() => resolve())); });
  const base = `http://127.0.0.1:${(server.address() as any).port}/api`;
  const request = (url: string, body?: any) => fetch(base + url, { method: body ? 'POST' : 'GET', headers: { Authorization: 'Bearer ' + 't'.repeat(43), 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const ids: string[] = []; let offset: number | null = 0;
  while (offset !== null) {
    const response = await request(`/sessions/${sessionId}/messages?provider=codex&offset=${offset}`);
    assert.equal(response.status, 200);
    const page = await response.json();
    assert.ok(Buffer.byteLength(JSON.stringify(page)) < 16_000_000);
    assert.ok(page.messages.every((m: any) => m.blocks[0].type === 'image'));
    ids.push(...page.messages.map((m: any) => m.id));
    assert.ok(page.next === null || page.next > offset);
    offset = page.next;
  }
  assert.deepEqual(ids, items.map(item => item.id));
  const latest = await (await request(`/sessions/${sessionId}/messages?provider=codex&window=500`)).json();
  assert.equal(latest.messages.at(-1).id, 'image-19'); assert.ok(latest.previous > 0);
  const id = randomUUID();
  const response = await request('/jobs', { ...input, id, provider: 'codex', sessionId, takeoverConfirmed: true });
  assert.equal(response.status, 200); assert.equal((await response.json()).baseMessageCount, 20);
  await until(() => Boolean(service.get(id).turnId));
  assert.equal(rpc.requests.find(r => r.method === 'thread/resume')?.params.excludeTurns, true);
});

test('Codex history pages retain offsets, hidden reasoning, legacy support and cursor failure checks', async t => {
  const { rpc, service } = await setup(t);
  const items = [{ id: 'hidden', type: 'reasoning', summary: [] }, ...Array.from({ length: 5 }, (_, n) => ({ id: `m${n}`, type: 'agentMessage', text: 'Synthetic' }))];
  rpc.thread.turns = [{ items }];
  assert.equal(await service.messageCount('session-1'), 5);
  const tail = await service.messagePage('session-1', { window: 2, end: 4 });
  assert.deepEqual(tail.messages.map(m => m.id), ['m2', 'm3']); assert.equal(tail.previous, 2); assert.equal(tail.next, null);
  const first = await service.messagePage('session-1', { window: 2, fromStart: true });
  assert.deepEqual(first.messages.map(m => m.id), ['m0', 'm1']); assert.equal(first.next, 2);
  assert.equal((await service.messagePage('session-1', { window: 2, end: 0 })).messages.length, 0);
  rpc.thread.historyMode = 'paginated';
  rpc.handler = method => method === 'thread/items/list' ? { data: [], nextCursor: 'loop' } : undefined;
  await assert.rejects(service.messageCount('session-1'), /did not advance/);
  await assert.rejects(service.messagePage('session-1', { offset: 0 }), /did not advance/);
});

for(const paginated of [false,true])test(`fork keeps only turns before selected message (paginated=${paginated})`,async t=>{
 const {rpc,service}=await setup(t);const turns=[{id:'t1',items:[{id:'u1',type:'userMessage'}]},{id:'t2',items:[{id:'u2',type:'userMessage'}]}];
 rpc.thread.turns=turns;rpc.thread.historyMode=paginated?'paginated':'legacy';
 rpc.handler=(method,p)=>{
  if(method==='thread/read'&&p.threadId==='fork')return{thread:{...rpc.thread,id:'fork',turns:turns.slice(0,1)}};
  if(method==='thread/turns/list')return{data:p.threadId==='fork'?turns.slice(0,1):turns,nextCursor:null};
  if(method==='thread/fork'){assert.equal(p.lastTurnId,'t1');return{thread:{id:'fork'}};}
 };
 assert.equal(await service.forkBeforeMessage('session-1','u1'),undefined);
 assert.equal(await service.forkBeforeMessage('session-1','u2'),'fork');
 assert.equal(rpc.thread.turns.length,2);
 await assert.rejects(service.forkBeforeMessage('session-1','missing'),/boundary/);
 assert.equal(rpc.requests.some(r=>/rollback|truncate|turn\/start/.test(r.method)),false);
});
test('fork rejects an older Codex that ignores the requested boundary',async t=>{
 const {rpc,service}=await setup(t);rpc.thread.turns=[{id:'t1',items:[{id:'u1',type:'userMessage'}]},{id:'t2',items:[{id:'u2',type:'userMessage'}]}];
 rpc.handler=(method,p)=>method==='thread/fork'?{thread:{id:'fork'}}:method==='thread/read'&&p.threadId==='fork'?{thread:{...rpc.thread,id:'fork'}}:undefined;
 await assert.rejects(service.forkBeforeMessage('session-1','u2'),/boundary/);
});

test('Codex sends the exact selected project and rejects an inconsistent working directory before starting a turn',async t=>{
  for(const sessionId of [undefined,'session-1']){
    for(const mismatch of ['thread','response']){
      const {service,rpc,input,outside,root}=await setup(t);
      const method=sessionId?'thread/resume':'thread/start';
      rpc.handler=(m,p)=>m===method?{thread:{...rpc.thread,cwd:mismatch==='thread'?outside:root},cwd:mismatch==='response'?outside:p.cwd}:undefined;
      service.start({...input,sessionId});await until(()=>service.get(input.id).status==='error');
      assert.equal(rpc.requests.find(r=>r.method===method)?.params.cwd,root);
      assert.match(service.get(input.id).error!,/requested working directory/);
      assert.equal(rpc.requests.some(r=>r.method==='turn/start'),false);
    }
  }
});

test('Codex binds the primary tool environment and runtime roots to the selected project for new and resumed turns',async t=>{
  for(const sessionId of [undefined,'session-1']){
    const {service,rpc,input,root,outside}=await setup(t);
    rpc.thread.environments=[{environmentId:'fixture-shell',cwd:outside,runtimeWorkspaceRoots:[outside]}];
    service.start({...input,sessionId});
    await until(()=>Boolean(service.get(input.id).turnId));
    const thread=rpc.requests.find(r=>r.method===(sessionId?'thread/resume':'thread/start'))!.params;
    const turn=rpc.requests.find(r=>r.method==='turn/start')!.params;
    assert.equal(thread.cwd,root);assert.deepEqual(thread.runtimeWorkspaceRoots,[root]);
    assert.equal(turn.cwd,root);assert.deepEqual(turn.runtimeWorkspaceRoots,[root]);
    assert.deepEqual(turn.environments,[{environmentId:'fixture-shell',cwd:root,runtimeWorkspaceRoots:[root]}]);
  }
});

test('a failed model list does not erase a confirmed sign-in, while a failed account read remains unverified',async t=>{
  const {service,rpc}=await setup(t);
  rpc.handler=method=>{if(method==='model/list')throw new Error('Synthetic catalogue error');};
  const partial=await service.status();
  assert.equal(partial.authenticated,true);assert.equal(partial.access,'models-unavailable');assert.deepEqual(partial.models,[]);
  rpc.handler=method=>{if(method==='account/read')throw new Error('Synthetic probe error');};
  const unknown=await service.status();
  assert.equal(unknown.authenticated,false);assert.equal(unknown.access,'verification-failed');
});

test('a long Codex turn trims oldest live messages instead of stopping with Display limit reached', async t => {
  const { service, rpc, input } = await setup(t);
  service.start(input);
  await until(() => Boolean(service.get(input.id).turnId));
  const threadId = service.get(input.id).sessionId!;
  const turnId = service.get(input.id).turnId!;
  const chunk = 'x'.repeat(600_000);
  for (let i = 0; i < 10; i++) {
    rpc.emit('notification', { method: 'item/completed', params: { threadId, turnId, item: { id: `big-${i}`, type: 'agentMessage', text: chunk } } });
  }
  rpc.emit('notification', { method: 'turn/completed', params: { threadId, turnId, turn: { id: turnId, status: 'completed' } } });
  await until(() => service.get(input.id).status !== 'running');
  const job = service.get(input.id);
  assert.equal(job.status, 'done');
  assert.equal(job.error, undefined);
  assert.ok(JSON.stringify(job.messages).length <= 4_000_000);
  assert.equal(job.messages.at(-1)?.id, 'big-9');
  assert.equal(rpc.requests.some(r => r.method === 'turn/interrupt'), false);
});

test('paginated Codex messagePage reuses cached pages while updatedAt is unchanged and refreshes on change', async t => {
  const { service, rpc } = await setup(t);
  rpc.thread.historyMode = 'paginated';
  rpc.thread.updatedAt = 1000;
  let itemListCalls = 0, label = 'First version';
  rpc.handler = method => {
    if (method === 'thread/items/list') {
      itemListCalls++;
      return { data: [{ item: { id: 'm1', type: 'agentMessage', text: label } }], nextCursor: null };
    }
  };
  const a = await service.messagePage('session-1', { window: 100 });
  assert.equal(a.messages[0].blocks[0].text, 'First version');
  assert.equal(itemListCalls, 1);

  const b = await service.messagePage('session-1', { window: 100 });
  assert.equal(b.messages[0].blocks[0].text, 'First version');
  assert.equal(itemListCalls, 1, 'unchanged updatedAt must not re-scan thread/items/list');

  rpc.thread.updatedAt = 2000;
  label = 'Updated version';
  const c = await service.messagePage('session-1', { window: 100 });
  assert.equal(c.messages[0].blocks[0].text, 'Updated version');
  assert.equal(itemListCalls, 2);
});

test('legacy Codex messagePage and messageCount reuse cached results while updatedAt is unchanged', async t => {
  const { service, rpc } = await setup(t);
  rpc.thread.historyMode = 'legacy';
  rpc.thread.updatedAt = 1500;
  rpc.thread.turns = [{ id: 't1', items: [{ id: 'u1', type: 'userMessage', content: [{ type: 'text', text: 'Synthetic prompt' }] }, { id: 'a1', type: 'agentMessage', text: 'First reply' }] }];
  let fullReads = 0;
  rpc.handler = (method, params) => {
    if (method === 'thread/read' && params.includeTurns) fullReads++;
  };

  const first = await service.messagePage('session-1', { window: 100 });
  assert.equal(first.messages.length, 2);
  assert.equal(fullReads, 1);

  const second = await service.messagePage('session-1', { window: 100 });
  assert.equal(second.messages.length, 2);
  assert.equal(fullReads, 1, 'cached legacy page must not re-read turns');

  const count = await service.messageCount('session-1');
  assert.equal(count, 2);
  assert.equal(fullReads, 1, 'messageCount must reuse cached count from tail messagePage');

  rpc.thread.updatedAt = 2500;
  rpc.thread.turns.push({ id: 't2', items: [{ id: 'a2', type: 'agentMessage', text: 'Second reply' }] });
  const refreshed = await service.messagePage('session-1', { window: 100 });
  assert.equal(refreshed.messages.length, 3);
  assert.equal(fullReads, 2);
});
