import type {ChatMessage} from '../server/types';

export const HISTORY_PAGE_SIZE = 100;
export const INITIAL_HISTORY_WINDOW = 200;
/** Maximum messages kept mounted in the chat transcript at once; opposite-end pages unload as the reader scrolls. */
export const MAX_DISPLAY_MESSAGES = 400;

export type PagePayload = {
  messages: ChatMessage[];
  previous?: number | null;
  next?: number | null;
  start?: number;
  stop?: number;
};

export type HistoryChunk = {
  start: number | null;
  stop: number | null;
  messages: ChatMessage[];
};

export type HistoryWindowState = {
  chunks: HistoryChunk[];
  messages: ChatMessage[];
  hasOlder: number | null;
  hasNewer: number | null;
};

export const EMPTY_HISTORY_WINDOW: HistoryWindowState = {
  chunks: [],
  messages: [],
  hasOlder: null,
  hasNewer: null,
};

function dedupe(messages: ChatMessage[]): ChatMessage[] {
  const seen = new Set<string>();
  const result: ChatMessage[] = [];
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (seen.has(message.id)) continue;
    seen.add(message.id);
    result.push(message);
  }
  return result.reverse();
}

function flatten(chunks: HistoryChunk[]): ChatMessage[] {
  return dedupe(chunks.flatMap(chunk => chunk.messages));
}

function chunkCount(chunks: HistoryChunk[]): number {
  let total = 0;
  for (const chunk of chunks) total += chunk.messages.length;
  return total;
}

/** Replace the sliding window with a single page (initial open, jump to start/latest, or live tail sync). */
export function resetHistoryWindow(page: PagePayload, fallbackStart: number | null = null): HistoryWindowState {
  const messages = dedupe(page.messages);
  const start = page.start ?? (page.previous ?? fallbackStart);
  const stop = page.stop ?? (page.next ?? (start !== null ? start + messages.length : null));
  const chunks: HistoryChunk[] = messages.length ? [{start, stop, messages}] : [];
  return {
    chunks,
    messages,
    hasOlder: page.previous ?? null,
    hasNewer: page.next ?? null,
  };
}

/** Prepend an older page at the top and unload newest page(s) from the bottom once the display cap is exceeded. */
export function prependOlderPage(
  state: HistoryWindowState,
  page: PagePayload,
  requestedEnd: number,
  maxMessages = MAX_DISPLAY_MESSAGES,
): HistoryWindowState & {trimmedBottom: boolean} {
  const pageMessages = dedupe(page.messages);
  const start = page.start ?? (page.previous ?? null);
  const stop = page.stop ?? requestedEnd;
  const chunks = pageMessages.length
    ? [{start, stop, messages: pageMessages}, ...state.chunks]
    : [...state.chunks];
  const hasOlder = page.previous ?? null;
  let hasNewer = state.hasNewer;
  let trimmedBottom = false;

  while (chunks.length > 1 && chunkCount(chunks) > maxMessages) {
    const dropped = chunks.pop()!;
    trimmedBottom = true;
    const boundary = dropped.start ?? chunks.at(-1)?.stop ?? null;
    if (boundary !== null) hasNewer = boundary;
  }

  return {
    chunks,
    messages: flatten(chunks),
    hasOlder,
    hasNewer,
    trimmedBottom,
  };
}

/** Append a newer page at the bottom and unload oldest page(s) from the top once the display cap is exceeded. */
export function appendNewerPage(
  state: HistoryWindowState,
  page: PagePayload,
  requestedOffset: number,
  maxMessages = MAX_DISPLAY_MESSAGES,
): HistoryWindowState & {trimmedTop: boolean} {
  const pageMessages = dedupe(page.messages);
  const start = page.start ?? requestedOffset;
  const stop = page.stop ?? (page.next ?? (requestedOffset + pageMessages.length));
  const chunks = pageMessages.length
    ? [...state.chunks, {start, stop, messages: pageMessages}]
    : [...state.chunks];
  let hasOlder = state.hasOlder;
  const hasNewer = page.next ?? null;
  let trimmedTop = false;

  while (chunks.length > 1 && chunkCount(chunks) > maxMessages) {
    const dropped = chunks.shift()!;
    trimmedTop = true;
    const boundary = dropped.stop ?? chunks[0]?.start ?? null;
    if (boundary !== null) hasOlder = boundary;
  }

  return {
    chunks,
    messages: flatten(chunks),
    hasOlder,
    hasNewer,
    trimmedTop,
  };
}
