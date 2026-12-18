import {eventLabel,type EventSink} from './provider-events.js';
import type {BoardMcpConfiguration} from './board-mcp-runtime.js';
import {updatePatchPreviews,removeWritePreview} from './write-preview.js';
import {CodexTurnGeneration} from './codex-generation.js';
import { userInputBlocks } from './user-input-blocks.js';
import { randomUUID } from 'node:crypto';
import {projectBoardInstructions} from './project-rules.js';
import path from 'node:path';
import { allowedPath, HttpError } from './security.js';
import type { Approval, ChatMessage, JobView, SubagentView } from './types.js';
import { codexAgents, validAgentId } from './subagents.js';
import { codexMessage, isCodexMessage } from './codex-content.js';
import { discoverCodex, StdioCodexRpc, CodexRequestError, type CodexRpc, type RpcEnvelope } from './codex-rpc.js';
import packageJson from '../package.json';
import {Followups,type FollowupInput} from './followups.js';
import { codexPermissions, verifyCodexPermissions, type CodexAccess } from './codex-access.js';
import { normalizeCodexUsage } from './codex-usage.js';
import { codexModels } from './codex-models.js';
import { codexInput } from './codex-input.js';
import { coalesceReads } from './read-coalescer.js';

type StartInput = { id: string; cwd: string; sessionId?: string; text: string; model?: string; reasoningEffort?: string; serviceTier?: string; mode: 'default' | 'plan'; codexAccess?: CodexAccess; maxBudgetUsd: number; approvalTimeoutMs?: number; displayText?: string; baseMessageCount?: number; attachmentPaths?: string[]; jira?: JobView['jira'] };
type Pending = { finish: (allow: boolean, answers?: Record<string, string>, remember?: boolean) => void };
type CodexJob = JobView & { liveSummaries?:Map<string,string[]>; pending: Map<string, Pending>; turnId?: string; acceptingEvents: boolean; cancelled: boolean; eventQueue: Promise<void>; followups?:Followups; approvalTimeoutMs?: number; historySize?: number; finishedAt?: number; sleepId?: string };
export type CodexSession = { sessionId: string; summary: string; cwd: string; lastModified: number; gitBranch?: string; source: 'codex'; provider: 'codex'; readOnly?: boolean };
export type CodexServiceOptions = { rpcFactory?: () => CodexRpc | Promise<CodexRpc>; approvalTimeoutMs?: number; attachmentRoots?: string[]; allProjectHistory?:boolean };

/** Small history pages: one generated image is 4-5 MB inline, and a page must fit the protocol line limit. */
const CODEX_ITEM_PAGE = 20, CODEX_TURN_PAGE = 10, CODEX_LIVE_DISPLAY_BUDGET = 4_000_000;
export class CodexService {
  // A new thread can announce itself before thread/start resolves. Match that announcement
  // only once the RPC reply has confirmed both thread identity and working directory.
  private earlyThreads=new Set<string>();
  private usageByJob=new WeakMap<CodexJob,CodexTurnGeneration>();
  private modelByJob=new WeakMap<CodexJob,string>();
  async refreshAuthentication(){if(this.list().some(job=>job.status==='running'))throw new HttpError(409,'Provider is busy');const old=this.rpc;this.rpc=undefined;this.ready=undefined;old?.close();}
  async usage() { return normalizeCodexUsage(await (await this.connect()).request('account/rateLimits/read', {})); }
  private boardMcp:BoardMcpConfiguration=()=>({});
  setBoardMcpConfiguration(config:BoardMcpConfiguration){this.boardMcp=config;}
  private boardMcpRefresh=false;
  refreshBoardMcp(root:string){
    if(!this.rpc||![...this.jobs.values()].some(job=>path.resolve(job.cwd).toLowerCase()===path.resolve(root).toLowerCase()))return;
    this.boardMcpRefresh=true;this.refreshIdleBoardMcp();
  }
  private refreshIdleBoardMcp(){
    if(!this.boardMcpRefresh||this.closed||[...this.jobs.values()].some(job=>job.status==='running'))return;
    this.boardMcpRefresh=false;const rpc=this.rpc;this.rpc=undefined;this.ready=undefined;rpc?.close();
  }
  private rpc?: CodexRpc;
  private ready?: Promise<CodexRpc>;
  recordEvent?:EventSink;
  recordGeneration?:(job:JobView)=>void;
  private jobs = new Map<string, CodexJob>();
  private closed = false;
  private sessionReads = coalesceReads<string, CodexSession[]>(0, 1);
  private itemReads = coalesceReads<string, { metadata: any; items: any[] }>(0, 8);
  private messageReads = coalesceReads<string, ChatMessage[]>(0, 8);
  private pageReads = coalesceReads<string, { messages: ChatMessage[]; start: number; stop: number; previous: number | null; next: number | null }>(0, 8);
  private pageCache = new Map<string, { id: string; updatedAt: unknown; historyMode: unknown; page: { messages: ChatMessage[]; start: number; stop: number; previous: number | null; next: number | null } }>();
  private countCache = new Map<string, { updatedAt: unknown; historyMode: unknown; count: number }>();
  private invalidatePages(id?: string) {
    if (!id) { this.pageCache.clear(); this.countCache.clear(); return; }
    this.countCache.delete(id);
    for (const [key, entry] of this.pageCache) if (entry.id === id) this.pageCache.delete(key);
  }
  private hasRunningJob(id: string) {
    for (const job of this.jobs.values()) if (job.status === 'running' && job.sessionId === id) return true;
    return false;
  }
  private configuredRoots:string[];
  constructor(private roots: string[], private options: CodexServiceOptions = {}) {this.configuredRoots=[...roots];}
  /** Called only by the host after verifying its persisted task worktrees. */
  setManagedTaskRoots(roots:string[]){this.roots=[...this.configuredRoots,...roots];}
  private connect(): Promise<CodexRpc> {
    if (this.closed) return Promise.reject(new Error('Codex service is closed.'));
    if (this.ready) return this.ready;
    const ready = (async () => {
      const rpc = this.options.rpcFactory ? await this.options.rpcFactory() : new StdioCodexRpc(await discoverCodex());
      if (this.closed) { rpc.close(); throw new Error('Codex service is closed.'); }
      this.rpc = rpc;
      rpc.on('notification', (message: RpcEnvelope) => { if (this.rpc === rpc) this.notification(message); });
      rpc.on('request', (message: RpcEnvelope) => { if (this.rpc === rpc) this.serverRequest(rpc, message); });
      rpc.on('disconnect', () => {
        if (this.rpc !== rpc) return;
        this.ready = undefined; this.rpc = undefined;
        for (const job of this.jobs.values()) if (job.status === 'running') this.finish(job, job.cancelled ? 'stopped' : 'error', 'Codex disconnected. Reopen the saved chat to continue.');
      });
      try {
        await rpc.request('initialize', { clientInfo: { name: 'pocket_code', title: 'Pocket Code', version: packageJson.version }, capabilities: { experimentalApi: true } });
        if (this.closed) { rpc.close(); throw new Error('Codex service is closed.'); }
        rpc.notify('initialized'); return rpc;
      } catch (error) { rpc.close(); throw error; }
    })();
    // Discovery can fail before a transport exists; allow a later installation to retry.
    this.ready = ready;
    ready.catch(() => { if (this.ready === ready) this.ready = undefined; });
    return ready;
  }
  async status() {
    let available = false, authenticated:boolean|undefined;
    try {
      const rpc = await this.connect(); available = true;
      const account = await rpc.request('account/read', { refreshToken: false });
      if(!account||!Object.hasOwn(account,'account')&&account.requiresOpenaiAuth!==false)
        throw new Error('Codex sign-in could not be verified.');
      authenticated = Boolean(account.account) || account.requiresOpenaiAuth === false;
      const result = await rpc.request('model/list', { includeHidden: false, limit: 100 });
      const models = codexModels(result.data);
      return { available, authenticated, models, ...(!authenticated ? { error: 'Sign in to Codex on this PC, then reconnect.' } : {}) };
    } catch (error) {
      return {available,authenticated:authenticated??false,models:[],access:authenticated===undefined?'verification-failed':authenticated?'models-unavailable':'sign-in-required',
        error:error instanceof Error?error.message:'Codex is unavailable.'};
    }
  }
  private async readThread(id: string, includeTurns = false, historyOnly = false) {
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id)) throw new HttpError(400, 'Invalid Codex conversation.');
    const rpc = await this.connect(), result = await rpc.request('thread/read', { threadId: id, includeTurns });
    if (!result?.thread?.cwd) throw new HttpError(404, 'Codex conversation not found.');
    if(!(historyOnly&&this.options.allProjectHistory))await allowedPath(this.roots, result.thread.cwd, true);
    return result.thread;
  }
  async sessions(): Promise<CodexSession[]> {
    return this.sessionReads('sessions', () => this.loadSessions());
  }
  /** outsideRoots: a listed read-only chat (all project history) is erased from its own folder, which is not a shared project. */
  async eraseOriginal(id:string,cwd:string,outsideRoots=false) {
    if(this.list().some(job=>job.sessionId===id&&job.status==='running'))throw new HttpError(409,'Stop the current turn before erasing this chat.');
    const rpc=await this.connect();
    try {
      const thread=await this.readThread(id,false,outsideRoots);
      if(thread.id!==id||path.relative(cwd,thread.cwd)!=='')throw new HttpError(409,'The original chat belongs to a different project.');
      if(thread.status?.type==='active')throw new HttpError(409,'Stop the current turn before erasing this chat.');
    } catch(error){
      if(!(error instanceof CodexRequestError && error.missingThreadId===id))throw error;
    }
    try { await rpc.request('thread/delete',{threadId:id}); }
    catch(error){
      if(error instanceof CodexRequestError && error.missingThreadId===id)return;
      if(error instanceof CodexRequestError && error.code===-32601)throw new HttpError(501,'Update Codex on the PC to erase original chats.');
      throw error;
    }
  }
  forgetSession(id:string) {
    this.invalidatePages(id);
    for(const [jobId,job] of this.jobs)if(job.sessionId===id&&job.status!=='running')this.jobs.delete(jobId);
  }
  async forkBeforeMessage(id:string,messageId:string):Promise<string|undefined>{
    if(this.list().some(job=>job.sessionId===id&&job.status==='running'))throw new HttpError(409,'Stop the current turn before branching.');
    const turns=await this.branchTurns(id);
    const index=turns.findIndex((turn:any)=>(turn.items||[]).some((item:any)=>item.id===messageId&&item.type==='userMessage'));
    if(index<0)throw new HttpError(409,'The installed Codex could not resolve this message boundary. Refresh history or update Codex.');
    if(index===0)return undefined;
    const result=await(await this.connect()).request('thread/fork',{threadId:id,lastTurnId:turns[index-1].id});
    if(!result?.thread?.id||result.thread.id===id)throw new HttpError(502,'Codex did not create a separate conversation.');
    const copied=await this.branchTurns(result.thread.id);
    if(copied.length!==index||copied.at(-1)?.id!==turns[index-1].id)throw new HttpError(409,'Codex did not preserve the requested branch boundary. Update Codex before retrying.');
    return result.thread.id;
  }
  private async branchTurns(id:string):Promise<any[]>{
    const metadata=await this.readThread(id);
    if(metadata.historyMode!=='paginated')return (await this.readThread(id,true)).turns||[];
    const rpc=await this.connect(),turns:any[]=[],seen=new Set<string>();let cursor:string|null=null,bytes=0;
    for(let page=0;page<1000;page++){
      const result=await rpc.request('thread/turns/list',{threadId:id,cursor,limit:CODEX_TURN_PAGE,sortDirection:'asc',itemsView:'full'});
      if(!Array.isArray(result.data))throw new HttpError(409,'Update Codex to enable conversation branching.');
      bytes+=JSON.stringify(result.data).length;if(bytes>16000000)throw new HttpError(413,'This history is too large to branch safely.');
      turns.push(...result.data);if(!result.nextCursor)return turns;
      if(seen.has(result.nextCursor))break;seen.add(result.nextCursor);cursor=result.nextCursor;
    }
    throw new HttpError(413,'The conversation boundary could not be loaded completely.');
  }
  private async loadSessions(): Promise<CodexSession[]> {
    const rpc = await this.connect(), sessions: CodexSession[] = [], seen = new Set<string>();
    let cursor: string | null = null;
    // A bounded scan prevents an unbounded import on PCs with very large archives.
    for (let page = 0; page < 100; page++) {
      const result = await rpc.request('thread/list', { cursor, limit: 100, archived: false, sortKey: 'updated_at', sourceKinds: ['cli', 'vscode', 'appServer', 'exec', 'unknown'], modelProviders: [] });
      for (const thread of result.data || []) {
        try {
          if(typeof thread.cwd!=='string'||!thread.cwd)continue;
          let cwd=thread.cwd,readOnly=false;
          try{cwd=await allowedPath(this.roots,thread.cwd,true);}catch{if(!this.options.allProjectHistory)continue;readOnly=true;}
          if (typeof thread.id !== 'string' || seen.has(thread.id)) continue;
          seen.add(thread.id);
          sessions.push({ sessionId: thread.id, summary: String(thread.name || thread.preview || 'Codex chat').slice(0, 500), cwd,
            lastModified: Number(thread.updatedAt || thread.createdAt || 0) * 1000, gitBranch: thread.gitInfo?.branch, source: 'codex', provider: 'codex',...(readOnly?{readOnly:true}:{}) });
        } catch { /* Other projects must not become visible through this bridge. */ }
      }
      if (!result.nextCursor) break;
      if(result.nextCursor===cursor||page===99)throw new HttpError(413,'Codex chat listing is incomplete. The provider returned too many pages or a repeated cursor.');
      cursor = result.nextCursor;
    }
    return sessions.sort((a, b) => b.lastModified - a.lastModified);
  }
  private async threadItems(id: string) {
    return this.itemReads(id, () => this.loadThreadItems(id));
  }
  private async loadThreadItems(id: string) {
    const metadata = await this.readThread(id,false,true), rpc = await this.connect();
    let items: any[] = [], serializedSize = 2;
    if (metadata.historyMode === 'paginated') {
      let cursor: string | null = null;
      for (let page = 0; page < 10000 / CODEX_ITEM_PAGE; page++) {
        const result = await rpc.request('thread/items/list', { threadId: id, cursor, limit: CODEX_ITEM_PAGE, sortDirection: 'asc' });
        for (const entry of result.data || []) {
          // A generated image saved on disk is shown from that file; its inline copy only inflates the read.
          if (entry.item?.type === 'imageGeneration' && entry.item.savedPath) entry.item = { ...entry.item, result: '' };
          // Account for each item once; serializing the growing array each page
          // made large conversation reads quadratic in their history length.
          serializedSize += (JSON.stringify(entry.item) ?? 'null').length + (items.length ? 1 : 0);
          if (serializedSize > 16_000_000) throw new HttpError(413, 'This Codex conversation is too large to load on the phone.');
          items.push(entry.item);
        }
        if (!result.nextCursor) break;
        if (result.nextCursor === cursor || page === 10000 / CODEX_ITEM_PAGE - 1) throw new HttpError(413, 'This Codex conversation is too large to load on the phone.');
        cursor = result.nextCursor;
      }
    } else {
      const thread = await this.readThread(id, true,true);
      items = (thread.turns || []).flatMap((turn: any) => turn.items || []);
    }
    if (metadata.historyMode !== 'paginated' && JSON.stringify(items).length > 16_000_000) throw new HttpError(413, 'This Codex conversation is too large to load on the phone.');
    return { metadata, items };
  }
  async messages(id: string): Promise<ChatMessage[]> {
    return this.messageReads(id, () => this.loadMessages(id));
  }
  private async *historyItems(id: string, prefetched?: any) {
    const metadata = prefetched ?? await this.readThread(id, false, true);
    if (metadata.historyMode !== 'paginated') {
      const thread = await this.readThread(id, true, true);
      for (const turn of thread.turns || []) for (const item of turn.items || []) yield item;
      return;
    }
    const rpc = await this.connect(), seen = new Set<string>();
    let cursor: string | null = null;
    do {
      const result = await rpc.request('thread/items/list', { threadId: id, cursor, limit: CODEX_ITEM_PAGE, sortDirection: 'asc' });
      for (const entry of result.data || []) yield entry.item;
      cursor = result.nextCursor || null;
      if (cursor && seen.has(cursor)) throw new HttpError(502, 'Codex history pagination did not advance.');
      if (cursor) seen.add(cursor);
    } while (cursor);
  }
  async messageCount(id: string): Promise<number> {
    // Counting must not decode images or enforce a whole-conversation display limit.
    const metadata = await this.readThread(id, false, true);
    const cacheable = metadata.updatedAt != null && metadata.status?.type !== 'active' && !this.hasRunningJob(id);
    if (cacheable) {
      const hit = this.countCache.get(id);
      if (hit && hit.updatedAt === metadata.updatedAt && hit.historyMode === metadata.historyMode) {
        this.countCache.delete(id); this.countCache.set(id, hit);
        return hit.count;
      }
    }
    let count = 0;
    for await (const item of this.historyItems(id, metadata)) if (isCodexMessage(item)) count++;
    if (cacheable) {
      this.countCache.delete(id); this.countCache.set(id, { updatedAt: metadata.updatedAt, historyMode: metadata.historyMode, count });
      while (this.countCache.size > 64) this.countCache.delete(this.countCache.keys().next().value!);
    }
    return count;
  }
  async messagePage(id: string, options: { offset?: number; window?: number; end?: number; fromStart?: boolean }) {
    const cacheKey = JSON.stringify([id, options.window ?? null, options.offset ?? 0, options.end ?? null, Boolean(options.fromStart)]);
    return this.pageReads(cacheKey, async () => {
      const metadata = await this.readThread(id, false, true);
      const cacheable = metadata.updatedAt != null && metadata.status?.type !== 'active' && !this.hasRunningJob(id);
      if (cacheable) {
        const hit = this.pageCache.get(cacheKey);
        if (hit && hit.updatedAt === metadata.updatedAt && hit.historyMode === metadata.historyMode) {
          this.pageCache.delete(cacheKey); this.pageCache.set(cacheKey, hit);
          return hit.page;
        }
      }
      const tail = options.window !== undefined && !options.fromStart;
      const limit = options.window ?? 100, offset = options.offset ?? 0;
      const end = options.end ?? Infinity, budget = 12_000_000;
      const selected: { item: any; index: number; bytes: number }[] = [];
      let total = 0, bytes = 0, more = false;
      for await (const item of this.historyItems(id, metadata)) {
        if (!isCodexMessage(item)) continue;
        const index = total++;
        if (index >= end) { more = true; break; }
        if (!tail && index < offset) continue;
        const size = Buffer.byteLength(JSON.stringify(item));
        if (!tail && selected.length && (selected.length >= limit || bytes + size > budget)) { more = true; break; }
        selected.push({ item, index, bytes: size }); bytes += size;
        if (tail) while (selected.length > 1 && (selected.length > limit || bytes > budget)) bytes -= selected.shift()!.bytes;
      }
      const scannedAll = end === Infinity && (tail || !more);
      const messages: ChatMessage[] = [];
      let start = selected[0]?.index ?? Math.min(offset, total), stop = start, displayBytes = 0;
      // Tail windows keep the newest messages when local image decoding expands the payload.
      for (const entry of tail ? [...selected].reverse() : selected) {
        const message = await codexMessage(entry.item, [...this.roots, ...(this.options.attachmentRoots || [])]);
        if (!message) continue;
        const size = Buffer.byteLength(JSON.stringify(message));
        if (messages.length && displayBytes + size > budget) { more = true; break; }
        if (size > 16_000_000) throw new HttpError(413, 'A single Codex message is too large to display on the phone.');
        displayBytes += size;
        if (tail) { messages.unshift(message); start = entry.index; stop = selected[selected.length - 1].index + 1; }
        else { messages.push(message); stop = entry.index + 1; }
      }
      const page = { messages, start, stop, previous: start || null, next: !tail && stop < end && (more || stop < total) ? stop : null };
      if (cacheable) {
        this.pageCache.delete(cacheKey);
        this.pageCache.set(cacheKey, { id, updatedAt: metadata.updatedAt, historyMode: metadata.historyMode, page });
        while (this.pageCache.size > 32) this.pageCache.delete(this.pageCache.keys().next().value!);
        if (scannedAll) {
          this.countCache.delete(id); this.countCache.set(id, { updatedAt: metadata.updatedAt, historyMode: metadata.historyMode, count: total });
          while (this.countCache.size > 64) this.countCache.delete(this.countCache.keys().next().value!);
        }
      }
      return page;
    });
  }
  private async loadMessages(id: string): Promise<ChatMessage[]> {
    const { items } = await this.threadItems(id);
    const messages: ChatMessage[] = []; let size = 0;
    for (const item of items) {
      const message = await codexMessage(item, [...this.roots, ...(this.options.attachmentRoots || [])]);
      if (message) { size += JSON.stringify(message).length; if (size > 16_000_000) throw new HttpError(413, 'This Codex conversation is too large to load on the phone.'); messages.push(message); }
    }
    return messages;
  }
  private async childThread(parent: string, child: string, items: any[]) {
    if (!validAgentId(child) || child === parent) throw new HttpError(404, 'Agent does not belong to this conversation.');
    // A send/wait receiver can be a peer or ancestor: it is not sufficient proof.
    const spawned = items.some(item => item.type === 'collabAgentToolCall' && item.tool === 'spawnAgent'
      && item.senderThreadId === parent && item.receiverThreadIds?.includes(child));
    const mentioned = spawned || items.some(item => (item.type === 'subAgentActivity' && item.agentThreadId === child)
      || (item.type === 'collabAgentToolCall' && item.receiverThreadIds?.includes(child)));
    if (!mentioned) throw new HttpError(404, 'Agent does not belong to this conversation.');
    const metadata = await this.readThread(child,false,true);
    const source = metadata.source?.subAgent?.thread_spawn;
    if (source ? source.parent_thread_id !== parent : !spawned) throw new HttpError(404, 'Agent does not belong to this conversation.');
    return metadata;
  }
  async subagents(parent: string): Promise<SubagentView[]> {
    const { items } = await this.threadItems(parent), found = new Map<string, SubagentView>();
    for (const item of items) for (const agent of codexAgents(item)) {
      const previous = found.get(agent.id);
      found.set(agent.id, { ...previous, ...agent, prompt: agent.prompt || previous?.prompt, result: agent.result || previous?.result });
    }
    if (found.size > 100) throw new HttpError(413, 'Too many agents to load at once.');
    const agents: SubagentView[] = [];
    for (const agent of found.values()) {
      try {
        const thread = await this.childThread(parent, agent.id, items), source = thread.source?.subAgent?.thread_spawn;
        agent.name = source?.agent_nickname || source?.agent_path || thread.agentNickname || thread.name || agent.name;
        if (thread.status?.type === 'active') agent.status = 'running';
        if (thread.status?.type === 'systemError') agent.status = 'error';
        agents.push(agent);
      } catch (error) {
        // Out-of-scope/deleted child contexts are excluded, transport failures remain visible.
        if (!(error instanceof HttpError && [403, 404].includes(error.status))) throw error;
      }
    }
    return agents;
  }
  async subagentMessages(parent: string, child: string): Promise<ChatMessage[]> {
    const { items } = await this.threadItems(parent);
    await this.childThread(parent, child, items);
    return this.messages(child);
  }
  view(job: CodexJob): JobView {
    const { liveSummaries, pending, turnId, acceptingEvents, cancelled, eventQueue, followups, approvalTimeoutMs, finishedAt, sleepId, ...view } = job; return view;
  }
  async followup(id:string,input:FollowupInput){
    const job=this.get(id);job.followups??=new Followups();
    await job.followups.run(input,async()=>{
      if(job.status!=='running'||job.cancelled||!job.turnId||!job.acceptingEvents)throw new HttpError(409,'The active turn has ended or is not ready. Your draft is preserved.');
      const turnId=job.turnId,rpc=await this.connect();
      const parts=await codexInput(rpc,job.sessionId!,this.modelByJob.get(job),[...this.roots,...(this.options.attachmentRoots||[])],input);
      if(job.status!=='running'||job.cancelled||job.turnId!==turnId)throw new HttpError(409,'The active turn has ended. Your draft is preserved.');
      await rpc.request('turn/steer',{threadId:job.sessionId,expectedTurnId:turnId,input:parts,clientUserMessageId:input.id});
      job.messages.push({id:input.id,role:'user',blocks:userInputBlocks(input)});job.revision++;
    });
    return this.view(job);
  }
  list() { return [...this.jobs.values()].map(job => ({ ...this.view(job), messages: [], partial: '', writePreviews:undefined })); }
  get(id: string) { const job = this.jobs.get(id); if (!job) throw new HttpError(404, 'Codex job not found. Reopen the saved chat.'); return job; }
  trimCompleted() {
    // Active chats must never consume the space reserved for recent results and retries.
    const cutoff = Date.now() - 86400000;
    const completed: CodexJob[] = [];
    for (const job of this.jobs.values()) {
      if (job.status === 'running') continue;
      if ((job.finishedAt ?? job.startedAt) < cutoff) this.jobs.delete(job.id);
      else completed.push(job);
    }
    if (completed.length < 100) return;
    completed.sort((a, b) => (a.finishedAt ?? a.startedAt) - (b.finishedAt ?? b.startedAt));
    for (const job of completed.slice(0, -90)) this.jobs.delete(job.id);
  }
  start(input: StartInput): JobView {
    const existing = this.jobs.get(input.id); if (existing) return this.view(existing);
    this.trimCompleted();
    if (input.sessionId && this.hasRunningJob(input.sessionId))
      throw new HttpError(409, 'This Codex chat is already running. Send a follow-up to its active turn.');
    const job: CodexJob = { id: input.id, cwd: input.cwd, sessionId: input.sessionId, provider: 'codex', status: 'running',
      messages: [{ id: randomUUID(), role: 'user', blocks: userInputBlocks(input) }],
      partial: '', approvals: [], startedAt: Date.now(), revision: 0, baseMessageCount: input.baseMessageCount || 0, jira: input.jira,
      pending: new Map(), acceptingEvents: false, cancelled: false, eventQueue: Promise.resolve(), approvalTimeoutMs: input.approvalTimeoutMs };
    this.jobs.set(job.id, job); void this.execute(job, input); return this.view(job);
  }
  private async execute(job: CodexJob, input: StartInput) {
    try {
      const cwd = await allowedPath(this.roots, input.cwd, true), rpc = await this.connect();
      if (job.cancelled) return;
      if (input.sessionId) {
        const original = await this.readThread(input.sessionId);
        if (path.resolve(original.cwd).toLowerCase() !== cwd.toLowerCase()) throw new HttpError(409, 'Select the original project before continuing this Codex chat.');
        if (original.status?.type === 'active') throw new HttpError(409, 'This Codex chat is already active on the PC.');
      }
      const permissions = codexPermissions(input.codexAccess, input.mode, cwd);
      const { sandbox, approvalPolicy, approvalsReviewer, sandboxPolicy } = permissions;
      const boardServers=this.boardMcp(cwd);
      const startParams = { cwd, runtimeWorkspaceRoots:[cwd], ...(Object.keys(boardServers).length?{config:Object.fromEntries(Object.entries(boardServers).map(([name,value])=>["mcp_servers."+name,value]))}:{}), ...(input.model ? { model: input.model } : {}), sandbox, approvalPolicy, approvalsReviewer, developerInstructions: await projectBoardInstructions(cwd) };
      if (job.cancelled) return;
      const session = await rpc.request(input.sessionId ? 'thread/resume' : 'thread/start', input.sessionId ? { ...startParams, threadId: input.sessionId, excludeTurns: true } : startParams);
      // This host starts a shared app-server. Each thread and turn must use its own project.
      const matchesProject=(reported:unknown)=>typeof reported==='string'&&path.isAbsolute(reported)&&path.relative(cwd,reported)==='';
      if(!matchesProject(session?.thread?.cwd)||(session?.cwd!==undefined&&!matchesProject(session.cwd)))
        throw new HttpError(409,'Codex did not open the requested working directory. Check the project folder and try again.');
      verifyCodexPermissions(session, permissions);
      job.sessionId = session.thread.id; job.cwd = cwd; job.revision++;
      if(this.earlyThreads.delete(session.thread.id))this.recordEvent?.(job,'thread/started');
      if (job.cancelled) return;
      const effectiveModel = input.model || session.model;
      if(effectiveModel)this.modelByJob.set(job,effectiveModel);
      const turnInput = await codexInput(rpc,session.thread.id,effectiveModel,[...this.roots,...(this.options.attachmentRoots||[])],input).catch(error=>{
        // The runtime has not received the turn. Do not leave an apparent user message behind.
        if(!job.cancelled){job.errorCode='codex_input_unavailable';job.messages=[];job.messagesRevision=(job.messagesRevision||0)+1;}
        throw error;
      });
      if (job.cancelled) return;
      job.acceptingEvents = true;
      // Recent runtimes keep a tool environment with its own default directory, independent of thread.cwd.
      const environmentId=session.thread.environments?.[0]?.environmentId;
      const result = await rpc.request('turn/start', { threadId: job.sessionId, input: turnInput, cwd, runtimeWorkspaceRoots:[cwd],
        additionalContext:{pocket_code_previews:{kind:'application',value:
          'When delivering a video, audio file or runnable web demo, include a Markdown link to the actual output inside the project, using its relative path. Pocket Code can play MP4, WebM and audio and open a static HTML entry point such as demo/index.html with sibling assets. Link only files you created or verified. The viewer does not launch shell commands or development servers.'}},
        ...(typeof environmentId==='string' && environmentId ? {environments:[{environmentId,cwd,runtimeWorkspaceRoots:[cwd]}]} : {}),
        approvalPolicy, approvalsReviewer,
        ...(input.model ? { model: input.model } : {}), clientUserMessageId: job.messages[0].id,
        ...(input.reasoningEffort ? { effort: input.reasoningEffort } : {}),
        ...(input.serviceTier ? {serviceTierForTurn:input.serviceTier} : {}),
        sandboxPolicy });
      job.turnId = result.turn.id; job.revision++;
      if (input.reasoningEffort === 'persistent' && job.status === 'running') job.codexPersistent = true;
      if (job.cancelled) { await this.interrupt(job, rpc); this.finish(job, 'stopped'); }
      else if (result.turn.status && result.turn.status !== 'inProgress') this.completeTurn(job, result.turn);
    } catch (error) {
      if (!job.cancelled && error instanceof CodexRequestError && error.errorCode) job.errorCode = error.errorCode;
      this.finish(job, job.cancelled ? 'stopped' : 'error', error instanceof Error ? error.message : 'Could not start Codex.');
    }
  }
  private notification(message: RpcEnvelope) {
    const p = message.params;
    const threadId=p?.threadId||(message.method==='thread/started'?p?.thread?.id:undefined);
    if(typeof threadId!=='string')return;
    const usage=message.method==='thread/tokenUsage/updated',receivedAt=Date.now();
    const candidates=[...this.jobs.values()].filter(j=>j.sessionId===threadId);
    const job=candidates.find(j=>usage&&j.turnId&&j.turnId===p.turnId||
      j.status==='running'&&j.acceptingEvents&&(!j.turnId||!p.turnId||j.turnId===p.turnId));
    const owner=job||(p.turnId?candidates.find(j=>j.turnId===p.turnId):candidates.at(-1));
    if(owner)this.recordEvent?.(owner,message.method||'notification',eventLabel(p.item?.type,p.item?.status,
      p.status?.type,message.method==='error'?p.error?.message:undefined));
    else if(message.method==='thread/started'&&[...this.jobs.values()].some(j=>j.status==='running'&&!j.sessionId)){
      if(this.earlyThreads.size>=128)this.earlyThreads.delete(this.earlyThreads.values().next().value!);
      this.earlyThreads.add(threadId);
    }
    if(!job)return;
    job.eventQueue = job.eventQueue.then(async () => {
      if (job.status !== 'running' && !usage) return;
      let meter=this.usageByJob.get(job);
      if(!meter){meter=new CodexTurnGeneration();this.usageByJob.set(job,meter);}
      switch (message.method) {
        case 'turn/started': job.turnId = p.turn.id; break;
        case 'item/agentMessage/delta': job.partial += p.delta || ''; break;
        case 'item/commandExecution/outputDelta': {
          const call=job.messages.find(row=>row.id===p.itemId)?.blocks[0];
          const input=call?.input as {status?:string;output?:string;outputTruncated?:boolean}|undefined;
          if(call?.type==='tool_use'&&call.name==='Command'&&input?.status==='inProgress'&&typeof p.delta==='string'){
            const output=(input.output||'')+p.delta;
            input.output=output.slice(-16_384);
            if(output.length>16_384)input.outputTruncated=true;
          }
          break;
        }
        case 'item/reasoning/summaryTextDelta': {
          const parts=job.liveSummaries?.get(p.itemId);
          if(!parts||typeof p.delta!=='string'||!p.delta||!Number.isSafeInteger(p.summaryIndex)||p.summaryIndex<0||p.summaryIndex>parts.length)break;
          parts[p.summaryIndex]=(parts[p.summaryIndex]||'')+p.delta;
          const summary:ChatMessage={id:p.itemId,role:'assistant',blocks:[{type:'thinking',thinking:parts.join('\n\n')}]};
          const index=job.messages.findIndex(message=>message.id===summary.id);
          if(index<0)job.messages.push(summary);else job.messages[index]=summary;
          break;
        }
        case 'thread/tokenUsage/updated':
          if(typeof p.turnId==='string'&&p.turnId===job.turnId){
            job.generation=meter.update(p.tokenUsage,job.generation);
            if(job.status!=='running'&&this.jobs.get(job.id)===job)this.recordGeneration?.(this.view(job));
          }
          break;
        case 'item/fileChange/patchUpdated':
          if (!job.cancelled) updatePatchPreviews(job,p.itemId,p.changes);
          break;
        case 'item/started': case 'item/completed': {
          if (p.item?.type === 'userMessage') break; // Initial user input already appears immediately.
          if (p.item?.type === 'sleep') {
            const {id, durationMs} = p.item;
            if (message.method === 'item/started' && typeof id === 'string' && Number.isSafeInteger(durationMs) && durationMs > 0 && Number.isFinite(new Date(receivedAt + durationMs).getTime())) {
              job.sleepId = id;
              job.codexRestUntil = receivedAt + durationMs;
            } else if (message.method === 'item/completed' && job.sleepId === id) {
              delete job.sleepId;
              delete job.codexRestUntil;
            }
            break;
          }
          meter.modelItem(p.item,message.method==='item/completed',receivedAt,job.generation);
          if(message.method==='item/started'&&p.item?.type==='fileChange'&&!job.cancelled)
            updatePatchPreviews(job,p.item.id,p.item.changes);
          if(p.item?.type==='reasoning'&&typeof p.item.id==='string'){
            if(message.method==='item/started'){
              (job.liveSummaries??=new Map()).set(p.item.id,[...(p.item.summary||[])]);
            }else{
              job.liveSummaries?.delete(p.item.id);
              if(!p.item.summary?.length)job.messages=job.messages.filter(row=>row.id!==p.item.id);
            }
          }
          let snapshot=p.item;
          if(message.method==='item/completed'&&snapshot?.type==='commandExecution'&&snapshot.aggregatedOutput==null){
            const input=job.messages.find(row=>row.id===snapshot.id)?.blocks[0]?.input as {output?:string}|undefined;
            if(input?.output)snapshot={...snapshot,aggregatedOutput:input.output};
          }
          const item = await codexMessage(snapshot, [...this.roots, ...(this.options.attachmentRoots || [])], true);
          if (message.method === 'item/completed' && p.item?.type === 'fileChange') removeWritePreview(job,p.item.id);
          if (item) { const index = job.messages.findIndex(m => m.id === item.id); if (index < 0) job.messages.push(item); else job.messages[index] = item; }
          if (p.item?.type === 'agentMessage') job.partial = '';
          break;
        }
        case 'turn/completed': this.completeTurn(job, p.turn); break;
        case 'error': if (!p.willRetry) this.finish(job, 'error', p.error?.message || 'Codex could not complete this turn.'); break;
      }
      job.revision++;
      // The display limit must not stop a working agent: the live view drops its oldest messages instead.
      // Codex keeps the whole session on the PC and the chat reloads it from there after the turn.
      const messagesChanged = message.method !== 'item/agentMessage/delta' && message.method !== 'thread/tokenUsage/updated';
      if (messagesChanged || job.historySize === undefined) job.historySize = JSON.stringify(job.messages).length;
      while (job.historySize + job.partial.length > CODEX_LIVE_DISPLAY_BUDGET && job.messages.length > 1) {
        job.historySize -= JSON.stringify(job.messages.shift()).length;
        job.messagesRevision = (job.messagesRevision || 0) + 1;
      }
    }).catch(() => { void this.interrupt(job, this.rpc); this.finish(job, 'error', 'Could not read a Codex response.'); });
  }
  private completeTurn(job: CodexJob, turn: any) {
    this.finish(job, job.cancelled || turn.status === 'interrupted' ? 'stopped' : turn.status === 'failed' ? 'error' : 'done', turn.error?.message);
  }
  private finish(job: CodexJob, status: JobView['status'], error?: string) {
    job.finishedAt ??= Date.now();
    delete job.sleepId;
    delete job.codexRestUntil;
    delete job.codexPersistent;
    delete job.writePreviews;
    delete job.liveSummaries;
    job.status = status; job.acceptingEvents = false;
    this.invalidatePages(job.sessionId);
    if (status === 'error') job.error = error || 'Codex stopped with an error.';
    for (const pending of [...job.pending.values()]) pending.finish(false);
    job.revision++;
    if(this.jobs.get(job.id)===job)this.recordGeneration?.(this.view(job));
    this.refreshIdleBoardMcp();
  }
  private serverRequest(rpc: CodexRpc, request: RpcEnvelope) {
    if (request.id === undefined) return;
    const id = request.id, p = request.params || {};
    const job = [...this.jobs.values()].find(j => j.status === 'running' && j.acceptingEvents && !j.cancelled && j.sessionId === p.threadId && (!j.turnId || !p.turnId || j.turnId === p.turnId));
    if(job)this.recordEvent?.(job,request.method||'request','request');
    const approvalRequest = request.method === 'item/commandExecution/requestApproval' || request.method === 'item/fileChange/requestApproval';
    const questionRequest = request.method === 'item/tool/requestUserInput';
    if (!job || (!approvalRequest && !questionRequest)) { rpc.reject(id, 'This client does not support this request. No permission was granted.'); return; }
    const questions = Array.isArray(p.questions) ? p.questions : [];
    if (questionRequest && (!questions.length || questions.some((q: any) => q.isSecret))) { rpc.respond(id, { answers: {} }); return; }
    const approval: Approval = { id: randomUUID(), tool: questionRequest ? 'AskUserQuestion' : request.method === 'item/commandExecution/requestApproval' ? 'Codex command' : 'Codex file changes',
      input: questionRequest ? { questions: questions.map((q: any) => ({ id:q.id,header:q.header,question: q.question, options: q.options || [] })) } : {
        command: p.command, cwd: p.cwd, reason: p.reason, grantRoot: p.grantRoot,
        changes: (job.messages.find(m => m.id === p.itemId)?.blocks.find(b => b.type === 'tool_use')?.input as any)?.changes,
        permissions: p.additionalPermissions, network: p.networkApprovalContext, availableDecisions: p.availableDecisions },
      expiresAt: 0, ...(!questionRequest && Array.isArray(p.availableDecisions) && p.availableDecisions.includes('acceptForSession') ? { suggestions: [{ type: 'codexSession', destination: 'session' }] } : {}) };
    // The person's setting wins; without one a request waits until it is answered or the run stops.
    const timeout = job.approvalTimeoutMs ?? this.options.approvalTimeoutMs ?? 0;
    if (timeout > 0) approval.expiresAt = Date.now() + timeout;
    let settled = false;
    const finish = (allow: boolean, answers?: Record<string, string>, remember = false) => {
      if (settled) return; settled = true; clearTimeout(timer);
      job.pending.delete(approval.id); job.approvals = job.approvals.filter(a => a.id !== approval.id); job.revision++;
      if (questionRequest) {
        const mapped: Record<string, { answers: string[] }> = {};
        if (allow) for (const q of questions) { const answer = (answers?.[q.id]??answers?.[q.question])?.trim(); if (answer) mapped[q.id] = { answers: [answer] }; }
        rpc.respond(id, { answers: mapped });
      } else {
        // One action is approved unless the person chose "allow such" and Codex offered a session-wide decision.
        const permitted = !Array.isArray(p.availableDecisions) || p.availableDecisions.includes('accept');
        const session = remember && Array.isArray(p.availableDecisions) && p.availableDecisions.includes('acceptForSession');
        rpc.respond(id, { decision: allow && session ? 'acceptForSession' : allow && permitted ? 'accept' : 'decline' });
      }
    };
    const timer = timeout > 0 ? setTimeout(() => { (job.expiredApprovals ??= []).push({ tool: approval.tool, at: Date.now() }); finish(false); }, timeout) : undefined; timer?.unref();
    job.pending.set(approval.id, { finish }); job.approvals.push(approval); job.revision++;
  }
  approve(jobId: string, id: string, allow: boolean, answers?: Record<string, string>, decision: { remember?: boolean } = {}) {
    const pending = this.get(jobId).pending.get(id); if (!pending) throw new HttpError(409, 'This approval request has already closed.'); pending.finish(allow, answers, decision.remember);
  }
  private async interrupt(job: CodexJob, rpc?: CodexRpc) {
    if (!rpc || !job.sessionId || !job.turnId) return;
    try { await rpc.request('turn/interrupt', { threadId: job.sessionId, turnId: job.turnId }); }
    catch {
      // An unconfirmed interruption must not leave a turn running behind a "stopped" UI.
      rpc.close();
      if (job.cancelled) job.error = 'Could not confirm cancellation. The Codex connection was closed.';
    }
  }
  stop(id: string) {
    const job = this.get(id); if (job.status !== 'running') return;
    delete job.writePreviews;
    job.cancelled = true;
    for (const pending of [...job.pending.values()]) pending.finish(false);
    job.revision++;
    if (job.turnId) void this.interrupt(job, this.rpc).finally(() => this.finish(job, 'stopped'));
    else if (!job.acceptingEvents) this.finish(job, 'stopped');
    // A turn/start request in flight is interrupted as soon as its ID arrives.
  }
  /** After a Codex runtime update: drop the idle app-server so the next request starts the newest installed Codex. */
  reconnectWhenIdle(): boolean {
    if (this.closed || !this.rpc || [...this.jobs.values()].some(job => job.status === 'running')) return false;
    const rpc = this.rpc; this.rpc = undefined; this.ready = undefined; rpc.close();
    return true;
  }
  close() {
    this.closed = true;
    for (const job of this.jobs.values()) if (job.status === 'running') { job.cancelled = true; this.finish(job, 'stopped'); }
    this.rpc?.close();
  }
}
