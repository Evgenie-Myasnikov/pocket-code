import type {ChatMessage} from '../server/types';
import type {Connection} from './api';
import type {Session} from './session';
import {
  chatHistoryRequest,
  messagesByteSize,
  readHistoryView,
  writeHistoryView,
  recentTranscript,
  rememberTranscript,
  transcriptScope,
  legacyTranscriptScope,
} from './chat-history-cache';
import {INITIAL_HISTORY_WINDOW} from './chat-window';
import {readChatCache, removeChatCacheEntry, writeChatCache} from './chat-cache';

/** SHA-256('') for the local desktop bridge (empty token), available synchronously at frame 0. */
export const DESKTOP_CACHE_SCOPE = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

/** Synchronously resolve the transcript cache scope for local desktop chats without waiting for /health or subtle crypto. */
export function syncCacheScope(connection: Connection | null, knownScope = ''): string {
  if (knownScope) return knownScope;
  if (connection?.desktop && !connection.token) return DESKTOP_CACHE_SCOPE;
  return '';
}

export function resolveTranscriptScope(connection: Connection | null, knownScope: string, account?: string): string {
  const base = syncCacheScope(connection, knownScope);
  return base && connection ? transcriptScope(base, connection, account) : '';
}

/** Persist a fresh tail snapshot into RAM, IndexedDB, and quick localStorage (or evict oversized stale localStorage copies). */
export function cacheChatTail(
  scope: string,
  provider: string,
  sessionId: string,
  messages: ChatMessage[],
  window = INITIAL_HISTORY_WINDOW,
  hasMore: number | null = null,
  jobId?: string,
): Promise<void> {
  if (!scope || !sessionId || !messages.length) return Promise.resolve();
  const tail = messages.slice(-INITIAL_HISTORY_WINDOW);
  rememberTranscript(scope, provider, sessionId, messages, window, hasMore, jobId);
  if (messagesByteSize(tail) <= 1_400_000) writeChatCache(scope, provider, 'chat:' + sessionId, tail);
  else removeChatCacheEntry(scope, provider, 'chat:' + sessionId);
  return writeHistoryView(scope, provider, sessionId, {messages: tail, window, fromStart: false, hasMore});
}

/** Synchronously inspect RAM or localStorage for an instant first-frame transcript render. */
export function readInstantTranscript(
  connection: Connection | null,
  knownScope: string,
  provider: string,
  sessionId: string,
  account?: string,
): {messages: ChatMessage[]; hasMore: number | null; jobId?: string; fromRam: boolean} | null {
  const scope = resolveTranscriptScope(connection, knownScope, account);
  if (!scope || !sessionId) return null;
  const warm = recentTranscript(scope, provider, sessionId);
  if (warm?.messages.length) {
    return {messages: warm.messages.slice(-INITIAL_HISTORY_WINDOW), hasMore: warm.hasMore, jobId: warm.jobId, fromRam: true};
  }
  const legacy = legacyTranscriptScope(connection, provider, scope);
  const stored =
    readChatCache<ChatMessage[]>(scope, provider, 'chat:' + sessionId) ??
    (legacy ? readChatCache<ChatMessage[]>(legacy, provider, 'chat:' + sessionId) : null);
  if (Array.isArray(stored) && stored.length) {
    return {messages: stored.slice(-INITIAL_HISTORY_WINDOW), hasMore: null, fromRam: false};
  }
  return null;
}

const hydrating = new Set<string>();
const prefetchedAt = new Map<string, number>();
const inFlightNetwork = new Map<string, Promise<void>>();
let activePrefetches = 0;
const PREFETCH_FRESH_MS = 30_000;

/** Clear prewarm freshness markers (e.g. when clearing cache or resetting tests). */
export function resetChatPrewarmState() {
  hydrating.clear();
  prefetchedAt.clear();
  inFlightNetwork.clear();
  activePrefetches = 0;
}
if (typeof window !== 'undefined') {
  window.addEventListener('pocket-chat-cache-cleared', resetChatPrewarmState);
  window.addEventListener('pocket-chat-transcripts-removed', resetChatPrewarmState);
}

/** Hydrate a single chat from IndexedDB into RAM so subsequent clicks open synchronously in 0ms. */
export async function hydrateChatFromDisk(
  connection: Connection,
  knownScope: string,
  provider: string,
  sessionId: string,
  account?: string,
): Promise<boolean> {
  const scope = resolveTranscriptScope(connection, knownScope, account);
  if (!scope || !sessionId || sessionId.startsWith('pending-')) return false;
  if (recentTranscript(scope, provider, sessionId)?.messages.length) return true;
  const key = `${scope}|${provider}|${sessionId}`;
  if (hydrating.has(key)) return false;
  hydrating.add(key);
  try {
    const legacy = legacyTranscriptScope(connection, provider, scope);
    const view = await readHistoryView(scope, provider, sessionId, legacy, INITIAL_HISTORY_WINDOW, false);
    if (view?.messages.length) {
      rememberTranscript(scope, provider, sessionId, view.messages.slice(-INITIAL_HISTORY_WINDOW), INITIAL_HISTORY_WINDOW, view.hasMore);
      return true;
    }
    const stored =
      readChatCache<ChatMessage[]>(scope, provider, 'chat:' + sessionId) ??
      (legacy ? readChatCache<ChatMessage[]>(legacy, provider, 'chat:' + sessionId) : null);
    if (Array.isArray(stored) && stored.length) {
      rememberTranscript(scope, provider, sessionId, stored.slice(-INITIAL_HISTORY_WINDOW), INITIAL_HISTORY_WINDOW, null);
      return true;
    }
    return false;
  } catch {
    return false;
  } finally {
    hydrating.delete(key);
  }
}

/** Hydrate the top recent chats from IndexedDB into RAM right after startup (works completely offline). */
export function hydrateRecentChats(
  connection: Connection,
  knownScope: string,
  sessions: readonly Session[],
  defaultProvider: string,
  limit = 16,
): () => void {
  let cancelled = false;
  const targets = sessions.filter(s => s.sessionId && !s.sessionId.startsWith('pending-') && !s.scheduled).slice(0, limit);
  void (async () => {
    for (const s of targets) {
      if (cancelled) return;
      const lane = s.provider || defaultProvider;
      await hydrateChatFromDisk(connection, knownScope, lane, s.sessionId, lane === 'claude' ? s.account || '' : '');
      // Yield between IndexedDB reads so initial paint and clicks stay responsive.
      await new Promise<void>(resolve => setTimeout(resolve, 12));
    }
  })();
  return () => { cancelled = true; };
}

/**
 * Warm one chat into RAM (first from IndexedDB, then optionally from the local provider runtime if online).
 * Safe to call on row hover/focus or idle background prewarm: bounded concurrency and short freshness window.
 */
export async function prefetchChat(
  connection: Connection,
  knownScope: string,
  session: Session,
  defaultProvider: string,
  online: boolean,
): Promise<void> {
  if (!session.sessionId || session.sessionId.startsWith('pending-') || session.scheduled) return;
  const lane = session.provider || defaultProvider;
  const account = lane === 'claude' ? session.account || '' : '';
  const scope = resolveTranscriptScope(connection, knownScope, account);
  if (!scope) return;

  // Always hydrate from local IndexedDB first — works offline and makes the click instant.
  await hydrateChatFromDisk(connection, knownScope, lane, session.sessionId, account);
  if (!online) return;

  const key = `${scope}|${lane}|${session.sessionId}`;
  const last = prefetchedAt.get(key) || 0;
  if (Date.now() - last < PREFETCH_FRESH_MS) return;
  if (inFlightNetwork.has(key)) return inFlightNetwork.get(key);
  if (activePrefetches >= 2) return;

  activePrefetches++;
  const task = (async () => {
    try {
      const endpoint = `/sessions/${encodeURIComponent(session.sessionId)}/messages?provider=${encodeURIComponent(lane)}&window=${INITIAL_HISTORY_WINDOW}`;
      const page = await chatHistoryRequest(connection, endpoint, scope);
      if (!page.stale && page.messages.length) {
        cacheChatTail(scope, lane, session.sessionId, page.messages, INITIAL_HISTORY_WINDOW, page.previous ?? null);
        prefetchedAt.set(key, Date.now());
      }
    } catch {
      // Background prefetch failures never disturb the open chat.
    } finally {
      activePrefetches = Math.max(0, activePrefetches - 1);
      inFlightNetwork.delete(key);
    }
  })();
  inFlightNetwork.set(key, task);
  return task;
}

/** Gently warm the top uncached recent chats while online and idle so even first-ever clicks open instantly. */
export function prewarmRecentChats(
  connection: Connection,
  knownScope: string,
  sessions: readonly Session[],
  defaultProvider: string,
  online: boolean,
  limit = 6,
): () => void {
  if (!online || !sessions.length) return () => {};
  let cancelled = false;
  const targets = sessions.filter(s => s.sessionId && !s.sessionId.startsWith('pending-') && !s.scheduled).slice(0, limit);
  const timer = setTimeout(() => {
    void (async () => {
      for (const s of targets) {
        if (cancelled) return;
        const lane = s.provider || defaultProvider;
        const account = lane === 'claude' ? s.account || '' : '';
        const hasDisk = await hydrateChatFromDisk(connection, knownScope, lane, s.sessionId, account);
        if (cancelled) return;
        // Prioritize warming chats that are not yet cached on disk at all while the window is visible.
        if (!hasDisk && (typeof document === 'undefined' || document.visibilityState !== 'hidden')) {
          await prefetchChat(connection, knownScope, s, defaultProvider, true);
          await new Promise<void>(resolve => setTimeout(resolve, 180));
        }
      }
    })();
  }, 2200);
  return () => {
    cancelled = true;
    clearTimeout(timer);
  };
}
