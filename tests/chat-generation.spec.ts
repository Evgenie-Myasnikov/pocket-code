import {test,expect} from '@playwright/test';
import {desktop} from './desktop-fixture';
import {openChatList} from './chat-navigation';

test('switching chats ignores a late metrics read and shows only provider-reported totals',async({page})=>{
  await page.addInitScript(()=>{
    const w=window as any;
    w.testSessionGeneration=(id:string,query:URLSearchParams)=>{
      if(query.get('provider')!=='claude')return {};
      if(id==='alpha'&&!w.fetchedFirst){
        w.fetchedFirst=true;
        return new Promise(resolve=>{w.releaseMetrics=()=>resolve({generation:{outputTokens:77777}});});
      }
      if(id==='beta')return {generation:{totalTokens:15000,outputTokens:0,contextTokens:500}};
      return {generation:{outputTokens:421,outputTokensPerSecond:55,totalTokens:16200000,contextWindow:100000,contextTokens:68000}};
    };
  });
  await desktop(page);
  const alpha=page.locator('.desktop-sessions > button[data-chat-id="alpha"]'),beta=page.locator('.desktop-sessions > button[data-chat-id="beta"]');
  await alpha.click();await expect.poll(()=>page.evaluate(()=>!!(window as any).releaseMetrics)).toBe(true);
  await beta.click();await page.evaluate(()=>(window as any).releaseMetrics());
  const footer=page.getByRole('group',{name:'Token usage'});
  // the line is always there: the speed and the share of context show a zero and a dash until they are known
  await expect(footer).toHaveText('0tok/s15Ktotal tokens—% of context');await expect(footer).not.toContainText('Generated');
  await alpha.click();
  await expect(footer).toContainText('55tok/s');
  await expect(footer).toContainText('16.2Mtotal tokens');await expect(footer).toContainText('68% of context');
  if(process.env.POCKET_TOKEN_FOOTER_PREVIEW)await footer.screenshot({path:process.env.POCKET_TOKEN_FOOTER_PREVIEW});
});

test('the phone wraps generation statistics and an older unmetered chat shows the line with zeros',async({page})=>{
  await page.setViewportSize({width:360,height:800});
  const cwd='C:\\Docs\\sample';
  await page.addInitScript(()=>{sessionStorage.setItem('connection',JSON.stringify({url:'http://127.0.0.1:4319',token:'fixture-metrics'}));localStorage.setItem('pocket-code-language-v1','ru');});
  await page.route('**/api/**',route=>{
    const path=new URL(route.request().url()).pathname.replace('/api','');
    const data:Record<string,unknown>={
      '/health':{name:'Metrics',roots:[cwd],version:'0.28.63',protocol:1},'/providers':[{id:'claude',available:true}],'/jobs':[],
      '/sessions':['alpha','beta'].map((id,i)=>({sessionId:id,cwd,summary:i?'Legacy sample':'Measured sample',lastModified:2-i})),
      '/sessions/alpha/messages':{messages:[],next:null,previous:null},'/sessions/beta/messages':{messages:[],next:null,previous:null},
      '/sessions/alpha/generation':{generation:{outputTokens:10644,outputTokensPerSecond:55,totalTokens:16200000,contextTokens:68000,contextWindow:100000}},
      '/custom-providers':[],'/updates/latest':{enabled:false},
    };
    return route.fulfill(path in data?{json:data[path]}:{status:404,json:{error:'Fixture endpoint unavailable'}});
  });
  await page.goto(test.info().project.use.baseURL||'http://127.0.0.1:5173');await openChatList(page);
  await page.locator('.sidebar .session-row').filter({hasText:'Measured sample'}).click();
  const footer=page.getByRole('group',{name:'Статистика токенов'});await expect(footer).toContainText('55ток/с');
  await expect(footer).toContainText('68% контекста');expect(await footer.evaluate(e=>e.scrollWidth<=e.clientWidth)).toBe(true);
  const geometry=await footer.locator(':scope > span').evaluateAll(items=>items.map(i=>i.getBoundingClientRect().top));expect(geometry).toHaveLength(3);
  if(process.env.POCKET_TOKEN_PHONE_PREVIEW)await footer.screenshot({path:process.env.POCKET_TOKEN_PHONE_PREVIEW});
  await page.getByRole('button',{name:/К списку чатов|Назад к чатам/}).click();await page.locator('.sidebar .session-row').filter({hasText:'Legacy sample'}).click();
  await expect(footer).toHaveText('0ток/с0всего токенов—% контекста');
});

test('while a turn runs and the provider has reported only the context, the chat total and the last reply speed stay',async({page})=>{
  await page.addInitScript(()=>{
    const w=window as any;
    w.testSessionGeneration=()=>({generation:{outputTokensPerSecond:4.1,totalTokens:17700,contextTokens:17700,contextWindow:32768}});
    w.testRuns=[{id:'run-alpha',provider:'claude',sessionId:'alpha',cwd:'C:\Demo\Atlas',status:'running',messages:[],partial:'',approvals:[],revision:1,startedAt:Date.now(),baseMessageCount:0,generation:{contextTokens:4600}}];
  });
  await desktop(page);
  await page.locator('.desktop-sessions > button[data-chat-id="alpha"]').click();
  const footer=page.getByRole('group',{name:'Token usage'});
  await expect(footer).toContainText('4.1tok/s');await expect(footer).toContainText('17.7Ktotal tokens');
  // the live count has no known window, so no share of the context is borrowed from the last turn
  await expect(footer).toContainText('—% of context');
});

test('a local model that reports no output count shows an estimated speed and total while it writes',async({page})=>{
  await page.addInitScript(()=>{
    localStorage.setItem('pocket-code-language-v1','en');localStorage.setItem('pocket-code-background-v1',JSON.stringify({enabled:false}));
    const w=window as any;w.testHistoryPage=()=>({messages:[],previous:null,next:null});
    w.testRuns=[{id:'turn-fixture',provider:'claude',sessionId:'alpha',cwd:'C:\Demo\Atlas',status:'running',startedAt:Date.now(),baseMessageCount:0,approvals:[],revision:1,partial:'',
      messages:[{id:'u',role:'user',blocks:[{type:'text',text:'Plan the features.'}]}],generation:{contextTokens:4600,contextWindow:32768,estimatedTokens:10}}];
  });
  await desktop(page);
  await page.locator('.desktop-sessions>button').first().click();
  const footer=page.getByRole('group',{name:'Token usage'});
  await expect(footer).toContainText('≈4,600total tokens');
  // the estimate grows as the model writes: the line shows an estimated speed
  for(let i=1;i<=6;i++){await page.evaluate(step=>{const run=(window as any).testRuns[0];run.generation={...run.generation,estimatedTokens:10+step*40};run.revision++;},i);await page.waitForTimeout(1000);}
  await expect(footer.locator('.chat-generation-rate b')).toHaveText(/^≈\d/);
});

test('token statistics can be hidden, stay hidden after reload and can be restored',async({page})=>{
  await desktop(page);
  const chat=page.locator('.desktop-sessions > button[data-chat-id="alpha"]');
  const footer=page.getByRole('group',{name:'Token usage'});
  async function settings(){
    await page.getByRole('button',{name:'Settings',exact:true}).click();
    const section=page.locator('.settings-index').getByRole('button',{name:'Chat',exact:true});
    if(await section.isVisible())await section.click();
    return page.getByRole('switch',{name:'Show token statistics'});
  }
  await chat.click();await expect(footer).toBeVisible();
  const toggle=await settings();await expect(toggle).toBeChecked();await toggle.uncheck();
  await chat.click();await expect(footer).toHaveCount(0);
  await page.reload();await chat.click();await expect(page.locator('.composer-area')).toBeVisible();
  await expect(footer).toHaveCount(0);
  const restored=await settings();await expect(restored).not.toBeChecked();await restored.check();
  await chat.click();await expect(footer).toBeVisible();
});
