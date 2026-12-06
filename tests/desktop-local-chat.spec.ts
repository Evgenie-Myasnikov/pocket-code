import {expect, test} from '@playwright/test';
import {desktop} from './desktop-fixture';

const localOnly = {phoneAccess: false, activePhoneAccess: false};

test('a local-only desktop resumes history and sends a new chat without pairing', async ({page}) => {
  await desktop(page, localOnly);
  await page.getByRole('button', {name: 'Resume latest chat'}).click();
  await expect(page.getByText('The responsive layout is ready.')).toBeVisible();
  await page.getByRole('button', {name: 'New chat', exact: true}).click();
  await page.getByRole('textbox', {name: 'Message Claude', exact: true}).fill('Synthetic local chat');
  await page.getByRole('button', {name: 'Send message', exact: true}).click();
  await expect.poll(() => page.evaluate(() => (window as any).desktopCalls
    .filter((call: any) => call.action === 'write' && call.endpoint === '/jobs')
    .map((call: any) => call.data.text))).toEqual(['Synthetic local chat']);
  await expect(page.getByText('Working on your request', {exact: true})).toBeVisible();
  const paired = await page.evaluate(() => (window as any).desktopCalls.some((call: any) =>
    call.action.startsWith('pairing') || call.endpoint === '/devices/pair'));
  expect(paired).toBe(false);
});

test('a desktop with a stopped local host can start it directly from chats', async ({page}) => {
  await desktop(page, {...localOnly, online: false, statusCode: 'disconnected'});
  await page.getByRole('button', {name: 'Start local server', exact: true}).click();
  await page.getByRole('button', {name: 'Start a conversation'}).click();
  await expect(page.getByRole('textbox', {name: 'Message Claude', exact: true})).toBeVisible();
  expect(await page.evaluate(() => (window as any).desktopCalls
    .filter((call: any) => ['toggle', 'restart-host', 'pairing-role'].includes(call.action))
    .map((call: any) => call.action))).toEqual(['restart-host']);
});

test('changing optional phone access keeps an open desktop chat available', async ({page}) => {
  await desktop(page, localOnly);
  await page.getByRole('button', {name: 'Resume latest chat'}).click();
  const input = page.getByRole('textbox', {name: 'Message Claude', exact: true});
  await input.fill('Continue on this PC');
  await page.locator('.desktop-rail').getByRole('button', {name: 'Settings', exact: true}).click();
  await page.getByText('Connection and startup', {exact: true}).click();
  await page.getByRole('switch', {name: 'Allow phone access', exact: true}).check();
  await expect(page.getByRole('switch', {name: 'Allow phone access', exact: true})).toBeChecked();
  await page.getByRole('button', {name: /claude · Interface review/}).click();
  await expect(input).toHaveValue('Continue on this PC');
  await expect(page.getByRole('button', {name: 'Send message', exact: true})).toBeEnabled();
  expect(await page.evaluate(() => (window as any).desktopCalls
    .filter((call: any) => call.action === 'toggle' || call.action === 'restart-host' ||
      call.endpoint === '/runtime/stop' || (call.action === 'settings' && call.phoneAccess === true))
    .map((call: any) => call.action))).toEqual(['settings']);
});

test('desktop startup with cached history never shows Connecting to the PC and recovers when host comes online', async ({page}) => {
  await page.addInitScript(() => localStorage.setItem('pocket-code-language-v1', 'en'));
  await desktop(page, localOnly);
  await page.getByRole('button', {name: /claude · Interface review/}).click();
  await expect(page.getByText('The responsive layout is ready.')).toBeVisible();

  // Reopen the window while the local host is still starting and returns host_unreachable.
  await page.addInitScript(() => {
    (window as any).__desktopBootOffline = true;
    const wv = (window as any).chrome.webview;
    const origPost = wv.postMessage.bind(wv);
    const origAdd = wv.addEventListener.bind(wv);
    const listeners: ((ev: any) => void)[] = [];
    wv.addEventListener = (t: string, fn: any) => { listeners.push(fn); return origAdd(t, fn); };
    (window as any).__bringDesktopOnline = () => {
      (window as any).__desktopBootOffline = false;
      listeners.forEach(fn => fn({data: {state: {online: true, busy: false, status: 'Pocket Code · connected', statusCode: 'connected', startup: false, autoReconnect: true, internet: true, addresses: [], jira: true, phoneAccess: false, activePhoneAccess: false}}}));
    };
    wv.postMessage = (msg: any) => {
      if ((window as any).__desktopBootOffline) {
        if (msg.action === 'state') {
          queueMicrotask(() => listeners.forEach(fn => fn({data: {id: msg.id, value: {online: false, busy: true, status: 'Starting the host / restoring connection…', statusCode: 'starting', startup: false, autoReconnect: true, internet: true, addresses: [], jira: true, phoneAccess: false, activePhoneAccess: false}}})));
          return;
        }
        if (msg.action === 'read') {
          queueMicrotask(() => listeners.forEach(fn => fn({data: {id: msg.id, error: 'The PC host is not answering.', code: 'host_unreachable'}})));
          return;
        }
      }
      return origPost(msg);
    };
  });

  await page.reload();
  const row = page.getByRole('button', {name: /claude · Interface review/});
  await expect(row).toBeVisible();
  await row.click();

  await expect(page.getByText('The responsive layout is ready.', {exact: true})).toBeVisible({timeout: 1500});
  await expect(page.getByText(/Connecting to the PC|Подключаемся к ПК|Подключение к ПК/)).toHaveCount(0);
  await expect(page.locator('.desktop-host-recovery')).toContainText('Starting the local server');

  await page.evaluate(() => (window as any).__bringDesktopOnline());
  await expect(page.locator('.desktop-host-recovery')).toHaveCount(0);
  await expect(page.getByText(/Connecting to the PC|Подключаемся к ПК|Подключение к ПК/)).toHaveCount(0);

  const input = page.getByRole('textbox', {name: 'Message Claude', exact: true});
  await input.fill('Synthetic message after startup');
  await page.getByRole('button', {name: 'Send message', exact: true}).click();
  await expect.poll(() => page.evaluate(() => (window as any).desktopCalls
    .filter((call: any) => call.action === 'write' && call.endpoint === '/jobs')
    .map((call: any) => call.data.text))).toContain('Synthetic message after startup');
});

test('desktop ConnectionStatus ignores a single connecting blip and uses local server wording when host fails', async ({page}) => {
  await page.addInitScript(() => localStorage.setItem('pocket-code-language-v1', 'en'));
  await desktop(page, localOnly);
  await page.addInitScript(() => {
    (window as any).__failReads = false;
    const wv = (window as any).chrome.webview;
    const origPost = wv.postMessage.bind(wv);
    const origAdd = wv.addEventListener.bind(wv);
    const listeners: ((ev: any) => void)[] = [];
    wv.addEventListener = (t: string, fn: any) => { listeners.push(fn); return origAdd(t, fn); };
    wv.postMessage = (msg: any) => {
      if ((window as any).__failReads && msg.action === 'read') {
        queueMicrotask(() => listeners.forEach(fn => fn({data: {id: msg.id, error: 'The PC host is not answering.', code: 'host_unreachable'}})));
        return;
      }
      return origPost(msg);
    };
  });
  await page.reload();
  await page.getByRole('button', {name: /claude · Interface review/}).click();
  await expect(page.getByText('The responsive layout is ready.')).toBeVisible();

  await page.evaluate(async () => {
    (window as any).__failReads = true;
    const mod = await import('/src/reachability.ts' as string);
    mod.reportFail('http://127.0.0.1:4318', {cause: 'host'});
  });
  await expect(page.locator('.connection-status')).toHaveCount(0);

  await page.evaluate(async () => {
    const mod = await import('/src/reachability.ts' as string);
    mod.reportFail('http://127.0.0.1:4318', {cause: 'host'});
  });
  const banner = page.locator('.desktop-main > .connection-status');
  await expect(banner).toBeVisible();
  await expect(banner).toContainText('The local server is not answering');
  await expect(banner).not.toContainText('PC is not answering');
  await expect(banner).not.toContainText('Connecting to the PC');

  await page.evaluate(() => { (window as any).__failReads = false; });
  await banner.getByRole('button', {name: 'Retry'}).click();
  await expect(banner).toHaveCount(0);
});

test('LimitAlert Details in desktop chat opens Desktop Settings Providers', async ({page}) => {
  await page.addInitScript(() => {
    localStorage.setItem('pocket-code-language-v1', 'en');
    (window as any).testUsage = {
      claude: {
        ordinaryUsageAllowed: true,
        buckets: [{id: 'session', name: 'Session', windows: [{id: 'primary', usedPercent: 92, remainingPercent: 8, windowDurationMins: 300, resetsAt: Math.floor(Date.now() / 1000) + 3600}]}]
      }
    };
  });
  await desktop(page, localOnly);
  await page.getByRole('button', {name: 'New chat', exact: true}).click();
  const alert = page.locator('.limit-alert');
  await expect(alert).toBeVisible({timeout: 10000});
  await alert.getByRole('button', {name: 'Details', exact: true}).click();
  await expect(page.locator('.desktop-settings .settings-detail > h2')).toHaveText('Providers');
});

test('long chat slides its display window without overflowing DOM or hitting a 5000 limit', async ({page}) => {
  await page.addInitScript(() => {
    localStorage.setItem('pocket-code-language-v1', 'en');
    const total = 650;
    const all = Array.from({length: total}, (_, i) => ({
      id: `m-${i}`,
      role: i % 2 === 0 ? 'user' : 'assistant',
      blocks: [{type: 'text', text: `Synthetic line ${i}`}]
    }));
    (window as any).testHistoryPage = (url: URL) => {
      const size = Number(url.searchParams.get('window') || 100);
      const offset = Number(url.searchParams.get('offset') || 0);
      const endParam = url.searchParams.get('end');
      const available = endParam === null ? total : Math.min(Number(endParam), total);
      const fromStart = url.searchParams.get('from') === 'start';
      const start = fromStart ? Math.min(offset, available) : Math.max(0, available - size);
      const stop = fromStart ? Math.min(start + size, available) : available;
      return {
        messages: all.slice(start, stop),
        start,
        stop,
        previous: start || null,
        next: fromStart && stop < available ? stop : null,
        total
      };
    };
  });
  await desktop(page, localOnly);
  await page.getByRole('button', {name: /claude · Interface review/}).click();
  await expect(page.getByText('Synthetic line 649', {exact: true})).toBeVisible();

  const scroller = page.locator('.conversation');
  const scrollUp = async () => {
    await scroller.evaluate(el => {
      el.scrollTop = 100;
      el.dispatchEvent(new Event('scroll'));
      el.scrollTop = 0;
      el.dispatchEvent(new Event('scroll'));
    });
  };

  // Initial 100 (550..649) -> scroll up 3 times to trigger bottom trimming (250..549).
  await scrollUp();
  await expect(page.locator('[data-message-id="m-450"]')).toHaveCount(1);
  await scrollUp();
  await expect(page.locator('[data-message-id="m-350"]')).toHaveCount(1);
  await scrollUp();
  await expect(page.locator('[data-message-id="m-250"]')).toHaveCount(1);

  // Newest messages (550..649) were unloaded to keep DOM bounded <= 300.
  await expect(page.locator('[data-message-id="m-649"]')).toHaveCount(0);
  const mountedAfterUp = await page.locator('.conversation-inner > article.message').count();
  expect(mountedAfterUp).toBeLessThanOrEqual(300);
  await expect(page.getByText('Newer messages below · scroll down')).toBeVisible();
  await expect(page.getByText(/Display limit reached|Достигнут предел окна/)).toHaveCount(0);

  // Scroll down to load newer messages back and unload oldest ones.
  await scroller.evaluate(el => {
    el.scrollTop = Math.max(0, el.scrollHeight - el.clientHeight - 200);
    el.dispatchEvent(new Event('scroll'));
    el.scrollTop = el.scrollHeight;
    el.dispatchEvent(new Event('scroll'));
  });
  await expect(page.locator('[data-message-id="m-649"]')).toHaveCount(1);
  const mountedAfterDown = await page.locator('.conversation-inner > article.message').count();
  expect(mountedAfterDown).toBeLessThanOrEqual(300);

  // Jump straight back to the latest message.
  await scrollUp();
  await expect(page.getByRole('button', {name: /Jump to latest messages/})).toBeVisible();
  await page.getByRole('button', {name: /Jump to latest messages/}).click();
  await expect(page.locator('[data-message-id="m-649"]')).toHaveCount(1);
  await expect(page.getByText('Newer messages below · scroll down')).toHaveCount(0);
});

test('reopening a large image-heavy chat opens instantly at the latest message without showing Loading history', async ({page}) => {
  await page.addInitScript(() => {
    localStorage.setItem('pocket-code-language-v1', 'en');
    const pad = 'A'.repeat(3_200_000);
    const payload = [
      ...Array.from({length: 20}, (_, i) => ({
        id: `intro-${i}`,
        role: 'assistant',
        blocks: [{type: 'text', text: `Synthetic opening paragraph ${i}\n\n` + 'Details. '.repeat(24)}]
      })),
      {
        id: 'heavy-img-1',
        role: 'assistant',
        blocks: [{type: 'image', source: {type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB' + pad}}]
      },
      {
        id: 'heavy-img-2',
        role: 'assistant',
        blocks: [
          {type: 'image', source: {type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB' + pad}},
          {type: 'text', text: 'Latest image-heavy reply'}
        ]
      }
    ];
    (window as any).testHistoryPage = (url: URL) => {
      if (url.pathname.includes('/alpha/')) return {messages: payload, previous: 40, next: null};
      return {messages: [{id: 'doc-1', role: 'assistant', blocks: [{type: 'text', text: 'Other chat reply'}]}], previous: null, next: null};
    };
  });
  await desktop(page, localOnly);

  // Open the >6 MB chat once and switch away immediately (without waiting for 800ms debounce).
  await page.getByRole('button', {name: /claude · Interface review/}).click();
  await expect(page.getByText('Latest image-heavy reply', {exact: true})).toBeVisible();
  await page.getByRole('button', {name: /claude · Documentation/}).click();
  await expect(page.getByText('Other chat reply', {exact: true})).toBeVisible();

  // Hold the network history refresh while reopening the heavy chat.
  await page.evaluate(() => {
    const bridge = (window as any).chrome.webview;
    const original = bridge.postMessage.bind(bridge);
    const held: any[] = [];
    bridge.postMessage = (message: any) => {
      if (message.endpoint?.includes('/alpha/messages')) { held.push(message); return; }
      original(message);
    };
    (window as any).releaseHeavy = () => held.splice(0).forEach(original);
  });

  await page.getByRole('button', {name: /claude · Interface review/}).click();
  await expect(page.getByText('Latest image-heavy reply', {exact: true})).toBeVisible({timeout: 1500});
  await expect(page.getByText(/Loading history/)).toHaveCount(0);
  await expect.poll(() => page.locator('.conversation').evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight), {timeout: 1500}).toBeLessThan(5);
  await page.evaluate(() => (window as any).releaseHeavy());
});

test('cached chats across Claude and Codex open offline and switch online without redundant /sessions polls', async ({page}) => {
  await page.addInitScript(() => {
    localStorage.setItem('pocket-code-language-v1', 'en');
    (window as any).testChatRowsBy = {
      claude: [{sessionId: 'claude-cache-1', summary: 'claude · Interface review', cwd: 'C:\\Demo\\Atlas', lastModified: 2000}],
      codex: [{sessionId: 'codex-cache-1', summary: 'codex · Build script', cwd: 'C:\\Demo\\Atlas', lastModified: 3000}],
      copilot: [],
      gemini: []
    };
    (window as any).testHistoryPage = (url: URL) => {
      if (url.pathname.includes('/codex-cache-1/')) return {messages: [{id: 'cx-1', role: 'assistant', blocks: [{type: 'text', text: 'Codex cached reply ready.'}]}], previous: null, next: null};
      return {messages: [{id: 'cl-1', role: 'assistant', blocks: [{type: 'text', text: 'Claude cached reply ready.'}]}], previous: null, next: null};
    };
  });
  await desktop(page, localOnly);

  // Open both chats once so both are saved to the local cache.
  await page.locator('.desktop-sessions button[data-chat-id="codex-cache-1"]').click();
  await expect(page.getByText('Codex cached reply ready.', {exact: true})).toBeVisible();
  await page.locator('.desktop-sessions button[data-chat-id="claude-cache-1"]').click();
  await expect(page.getByText('Claude cached reply ready.', {exact: true})).toBeVisible();

  // Wait for debounced localStorage/IndexedDB flush, then verify online cross-provider switch triggers zero extra /sessions polls.
  await page.waitForTimeout(500);
  const sessionsBeforeSwitch = await page.evaluate(() => (window as any).desktopCalls.filter((c: any) => c.action === 'read' && typeof c.endpoint === 'string' && c.endpoint.startsWith('/sessions?')).length);
  await page.locator('.desktop-sessions button[data-chat-id="codex-cache-1"]').click();
  await expect(page.getByText('Codex cached reply ready.', {exact: true})).toBeVisible();
  await page.locator('.desktop-sessions button[data-chat-id="claude-cache-1"]').click();
  await expect(page.getByText('Claude cached reply ready.', {exact: true})).toBeVisible();
  const sessionsAfterSwitch = await page.evaluate(() => (window as any).desktopCalls.filter((c: any) => c.action === 'read' && typeof c.endpoint === 'string' && c.endpoint.startsWith('/sessions?')).length);
  expect(sessionsAfterSwitch).toBe(sessionsBeforeSwitch);

  // Now reload completely offline (host stopped) and verify both cached chats open and switch with zero network reads.
  await page.addInitScript(() => {
    const wv = (window as any).chrome.webview;
    const origPost = wv.postMessage.bind(wv);
    const origAdd = wv.addEventListener.bind(wv);
    const listeners: ((ev: any) => void)[] = [];
    (window as any).__offlineReads = [] as string[];
    wv.addEventListener = (t: string, fn: any) => { listeners.push(fn); return origAdd(t, fn); };
    wv.postMessage = (msg: any) => {
      if (msg.action === 'state') {
        queueMicrotask(() => listeners.forEach(fn => fn({data: {id: msg.id, value: {online: false, busy: false, status: 'Disconnected', statusCode: 'disconnected', startup: false, autoReconnect: false, internet: false, addresses: [], jira: false, phoneAccess: false, activePhoneAccess: false}}})));
        return;
      }
      if (msg.action === 'read') {
        (window as any).__offlineReads.push(String(msg.endpoint || ''));
        queueMicrotask(() => listeners.forEach(fn => fn({data: {id: msg.id, error: 'The PC host is not answering.', code: 'host_unreachable'}})));
        return;
      }
      return origPost(msg);
    };
  });
  await page.reload();
  await page.locator('.desktop-sessions button[data-chat-id="codex-cache-1"]').click();
  await expect(page.getByText('Codex cached reply ready.', {exact: true})).toBeVisible({timeout: 1500});
  await expect(page.locator('.desktop-host-recovery.desktop-host-recovery-compact')).toBeVisible();
  await page.locator('.desktop-sessions button[data-chat-id="claude-cache-1"]').click();
  await expect(page.getByText('Claude cached reply ready.', {exact: true})).toBeVisible({timeout: 1500});
  await expect(page.getByText(/Loading history/)).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).__offlineReads)).toEqual([]);
});

test('quick sidebar search filters chats and closes cleanly on Escape', async ({page}) => {
  await page.addInitScript(() => {
    localStorage.setItem('pocket-code-language-v1', 'en');
    (window as any).testChatRowsBy = {
      claude: [
        {sessionId: 'c-1', summary: 'claude · Interface review', cwd: 'C:\\Demo\\Atlas', lastModified: 3000},
        {sessionId: 'c-2', summary: 'Beta UI layout', cwd: 'C:\\Demo\\Atlas', lastModified: 2000}
      ],
      codex: [{sessionId: 'x-1', summary: 'Gamma shader pass', cwd: 'C:\\Demo\\Atlas', lastModified: 4000}],
      copilot: [],
      gemini: []
    };
  });
  await desktop(page, localOnly);
  const rows = page.locator('.desktop-rail-content .desktop-sessions > button[data-chat-id]');
  await expect(rows).toHaveCount(3);
  await page.getByRole('button', {name: 'Search chats', exact: true}).click();
  const filter = page.getByRole('searchbox', {name: 'Filter chats', exact: true});
  await expect(filter).toBeFocused();
  await filter.fill('shader');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toHaveAttribute('data-chat-id', 'x-1');
  await filter.press('Escape');
  await expect(filter).toHaveCount(0);
  await expect(rows).toHaveCount(3);
});
