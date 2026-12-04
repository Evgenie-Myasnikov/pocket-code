import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MAX_DISPLAY_MESSAGES,
  appendNewerPage,
  prependOlderPage,
  resetHistoryWindow,
} from '../src/chat-window';
import type {ChatMessage} from '../server/types';

function makeMessages(start: number, count: number): ChatMessage[] {
  return Array.from({length: count}, (_, i) => ({
    id: `msg-${start + i}`,
    role: (start + i) % 2 === 0 ? 'user' : 'assistant',
    blocks: [{type: 'text', text: `Synthetic message ${start + i}`}],
  }));
}

test('sliding window unloads newest pages when scrolling up beyond MAX_DISPLAY_MESSAGES and never hits a 5000 cap', () => {
  const total = 6200;
  let state = resetHistoryWindow({
    messages: makeMessages(total - 200, 200),
    start: total - 200,
    stop: total,
    previous: total - 200,
    next: null,
  });
  assert.equal(state.messages.length, 200);
  assert.equal(state.hasOlder, 6000);
  assert.equal(state.hasNewer, null);

  // Scroll up 55 pages (5500 messages past the tail, well beyond the old 5000 limit).
  for (let step = 0; step < 55; step++) {
    const end = state.hasOlder!;
    const start = Math.max(0, end - 100);
    state = prependOlderPage(
      state,
      {messages: makeMessages(start, end - start), start, stop: end, previous: start || null, next: end},
      end,
      MAX_DISPLAY_MESSAGES,
    );
    assert.ok(state.messages.length <= MAX_DISPLAY_MESSAGES, `mounted messages exceeded cap: ${state.messages.length}`);
  }

  assert.equal(state.hasOlder, 500);
  assert.equal(state.messages[0].id, 'msg-500');
  assert.equal(state.hasNewer, 900);
  assert.equal(state.messages.at(-1)!.id, 'msg-899');
});

test('sliding window unloads oldest pages when scrolling down and returns cleanly to the live tail', () => {
  const total = 600;
  let state = resetHistoryWindow(
    {messages: makeMessages(0, 100), start: 0, stop: 100, previous: null, next: 100},
    0,
  );
  assert.equal(state.hasOlder, null);
  assert.equal(state.hasNewer, 100);

  while (state.hasNewer !== null) {
    const offset = state.hasNewer;
    const stop = Math.min(total, offset + 100);
    state = appendNewerPage(
      state,
      {
        messages: makeMessages(offset, stop - offset),
        start: offset,
        stop,
        previous: offset || null,
        next: stop < total ? stop : null,
      },
      offset,
      MAX_DISPLAY_MESSAGES,
    );
    assert.ok(state.messages.length <= MAX_DISPLAY_MESSAGES);
  }

  assert.equal(state.hasNewer, null);
  assert.equal(state.hasOlder, 200);
  assert.equal(state.messages[0].id, 'msg-200');
  assert.equal(state.messages.at(-1)!.id, 'msg-599');
});

test('sliding window preserves exact server cursors even when normalized pages contain fewer messages than raw indices', () => {
  // Raw slice [500..600) has only 60 displayable messages after filtering; [400..500) has 50; [300..400) has 50.
  let state = resetHistoryWindow({
    messages: makeMessages(500, 60),
    start: 500,
    stop: 600,
    previous: 500,
    next: null,
  });
  state = prependOlderPage(
    state,
    {messages: makeMessages(400, 50), start: 400, stop: 500, previous: 400, next: 500},
    500,
    120,
  );
  assert.equal(state.messages.length, 110);
  assert.equal(state.hasNewer, null);

  state = prependOlderPage(
    state,
    {messages: makeMessages(300, 50), start: 300, stop: 400, previous: 300, next: 400},
    400,
    120,
  );
  // Dropped [500..600), so hasNewer must be exact raw index 500 (not 300 + 100).
  assert.equal(state.messages.length, 100);
  assert.equal(state.hasOlder, 300);
  assert.equal(state.hasNewer, 500);
});
