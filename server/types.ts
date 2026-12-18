export type SubagentView = { id: string; name: string; status: 'running' | 'completed' | 'error' | 'stopped' | 'unknown'; prompt?: string; result?: string; sessionId?: string; provider: 'claude' | 'codex' | 'copilot' | 'gemini' };
export type Block = { type: string; attachmentPath?: string; agent?: SubagentView; text?: string; name?: string; input?: unknown; content?: unknown; id?: string; tool_use_id?: string; thinking?: string; is_error?: boolean; title?: string; source?: { type?: string; media_type?: string; data?: string; url?: string; text?: string }; data?: string; mimeType?: string };
export type ChatMessage = { id: string; role: 'user' | 'assistant' | 'system'; blocks: Block[] };
/** In-flight provider-supplied file input. Content may be a bounded tail; counts describe all text received. */
export type WritePreview = {id:string;tool:'Write'|'Edit'|'Patch';path:string;content:string;totalBytes:number;totalLines:number;truncated?:boolean};
/** expiresAt 0 means the request waits until the person answers or the run stops. suggestions are the provider's own "allow such actions" rules. */
export type Approval = { id: string; tool: string; input: Record<string, unknown>; expiresAt: number; suggestions?: unknown[] };
/** How the person decided: a denial carries an optional comment for the agent; remember applies the provider's suggested rules; mode sets how an approved plan runs. */
export type ApprovalDecision = { allow: boolean; answers?: Record<string, string>; message?: string; remember?: boolean; mode?: 'default' | 'acceptEdits' };
/** A follow-up the agent has not received yet: shown in the composer queue, never in the transcript. */
export type QueuedInput = { id: string; text: string; attachments: number };
export type ActivityItem = {
  taskChat?:boolean;
  id: string; provider: 'claude' | 'codex' | 'copilot' | 'gemini'; cwd: string; sessionId?: string; title: string;
  status: 'running' | 'needs_input' | 'done' | 'error' | 'stopped'; startedAt: number; version: string;
  /** For completed jobs only: the latest assistant message that must actually be viewed before acknowledging from history. */
  resultMessageId?: string;
  action?: 'command' | 'files' | 'search' | 'agent' | 'responding' | 'tool';
};
export type GenerationMetrics={outputTokens?:number;outputTokensPerSecond?:number;totalTokens?:number;contextTokens?:number;contextWindow?:number;
  /** While a turn runs through a model that reports no output count yet (a local model behind a proxy): tokens estimated from the streamed text, about 4 characters each. Never saved. */
  estimatedTokens?:number};
export type JobView = {
  taskChat?:boolean;
  /** The active Codex turn, independent of the model preference on a connected device. */
  codexPersistent?: boolean;
  /** Expected end of an interruptible clock.sleep, cleared by the provider's completion event. */
  codexRestUntil?: number;
  generation?:GenerationMetrics;
  writePreviews?:WritePreview[];
  reasoningPreviews?:ChatMessage[];
  /** Changes whenever the transcript does; token deltas only change `partial`. */
  messagesRevision?:number;
  /** A poll that already has this transcript receives only the rest of the job. */
  messagesUnchanged?:boolean;
  pendingInputIds?:string[];
  queued?:QueuedInput[];
  /** Requests that timed out; the agent received a denial for each. */
  expiredApprovals?:{tool:string;at:number}[];
  /** Stopped to free the local model for a scheduled run on another one: not an error, the chat continues when the model is back. */
  pausedFor?:'local-model';
  /** The job that continues a paused chat in the same session. */
  resumedBy?:string;
  /** Running, but its turn waits until the local model a scheduled run swapped out is back. */
  heldFor?:'local-model';
  /** Claude's current permission mode; a running turn can change it. */
  permissionMode?:'default'|'acceptEdits'|'bypassPermissions'|'plan';
  provider?: 'claude' | 'codex' | 'copilot' | 'gemini';
  /** Custom provider whose URL and key this Claude agent task runs with. */
  account?: string;
  id: string; cwd: string; sessionId?: string; status: 'running' | 'done' | 'error' | 'stopped';
  messages: ChatMessage[]; partial: string; approvals: Approval[]; error?: string;
  errorCode?: 'codex_thread_busy' | 'codex_input_unavailable';
  cost?: number; startedAt: number; revision: number; baseMessageCount: number;
  jira?: { site: string; key: string; summary: string; url: string };
};
export function normalize(message: any): ChatMessage | null {
  // Nested SDK events belong to their own transcript, never the parent's.
  if (message.parent_tool_use_id) return null;
  if (!['user', 'assistant', 'system'].includes(message.type)) return null;
  const body = message.message;
  const content = body?.content;
  if (!content) return null;
  const blocks = typeof content === 'string' ? [{ type: 'text', text: content }] : content;
  if (!Array.isArray(blocks)) return null;
  return { id: message.uuid || crypto.randomUUID(), role: message.type, blocks: blocks.map((block: Block) => {
    if (block.type !== 'tool_use' || !['Agent', 'Task'].includes(block.name || '') || !block.id) return block;
    const input = block.input as Record<string, unknown> | undefined;
    return { type: 'subagent', id: block.id, agent: {
      id: typeof input?.resume === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(input.resume) ? input.resume : block.id,
      name: typeof input?.description === 'string' ? input.description.slice(0, 200) : typeof input?.subagent_type === 'string' ? input.subagent_type : 'Claude agent',
      prompt: typeof input?.prompt === 'string' ? input.prompt : undefined, status: 'unknown', provider: 'claude',
    } } as Block;
  }) };
}
