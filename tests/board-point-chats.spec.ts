import {test,expect,type Page} from '@playwright/test';
import {desktop} from './desktop-fixture';

const first='11111111-1111-4111-8111-111111111111',second='33333333-3333-4333-8333-333333333333';
async function openBoard(page:Page){
  await page.setViewportSize({width:1440,height:900});await page.addInitScript(()=>{(window as any).testPlanCatalog={providers:['claude','codex'],accounts:[],executors:[{provider:'claude',label:'Claude'},{provider:'codex',label:'Codex'},{provider:'claude',account:'44444444-4444-4444-8444-444444444444',model:'sample-local',label:'Sample local model'}]};});await desktop(page);
  await page.evaluate(({first,second})=>{
    const notes=[{id:first,title:'Synthetic near card',images:[{path:'project-boards/assets/'+'a'.repeat(64)+'.png',caption:'Sample image'}],description:'Acceptance criteria',branch:'',status:'idea',priority:'normal',x:40,y:40,dependencies:[]},
      {id:second,title:'Synthetic distant card',description:'Other criteria',branch:'',status:'idea',priority:'normal',x:3000,y:1800,dependencies:[]}];
    (window as any).projectBoardOverride={id:'22222222-2222-4222-8222-222222222222',name:'Atlas',root:'C:\\Demo\\Atlas',repositoryFile:'board-22222222-2222-4222-8222-222222222222.json',repositoryRevision:'a'.repeat(64),revision:0,versions:[],branches:[],notes,
      canvas:{version:1,items:notes.map(n=>({id:n.id,kind:'card',text:n.title,description:n.description,color:'sand',x:n.x,y:n.y,width:280,height:280})),links:[]}};
  },{first,second});
  await page.locator('.desktop-rail').getByRole('button',{name:'Board',exact:true}).click();
  await page.locator('.board-index-item').filter({has:page.locator('small').filter({hasText:/^Atlas$/})}).click();
  await expect(page.locator('.wb-card')).toHaveCount(2);
}

test('the board has no side chat: a chat starts at a point, attaches the nearest card, collapses, survives a reload and is removed',async({page})=>{
  await openBoard(page);
  const thumb=page.locator('.wb-card').filter({hasText:'Synthetic near card'}).locator('.board-image-thumb');
  await expect(thumb).toBeEnabled();
  await thumb.click();
  await expect(page.getByRole('dialog').last()).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('.board-attachment-strip')).toHaveCount(1);
  await expect(page.locator('.board-header .whiteboard-toolbar').getByRole('button',{name:'New card',exact:true})).toBeVisible();
  await expect(page.locator('.whiteboard .whiteboard-toolbar')).toHaveCount(0);
  await expect(page.locator('.board-header').getByRole('button',{name:'Chat',exact:true})).toHaveCount(0);
  await page.locator('.react-flow__pane').click({button:'right',position:{x:420,y:150}});
  await page.getByRole('menuitem',{name:'Chat here',exact:true}).click();
  const chat=page.getByRole('region',{name:'Chat on the board'});
  await expect(chat).toBeVisible();
  await expect(chat.getByRole('list',{name:'Attached cards'})).toHaveCount(0);
  await chat.getByRole('button',{name:'Cards: 1',exact:true}).click();
  const cards=chat.getByRole('list',{name:'Attached cards'});
  await expect(cards.getByRole('listitem')).toHaveCount(1);
  await expect(cards).toContainText('Synthetic near card');
  await expect(chat.getByRole('textbox').first()).toBeVisible();
  await page.screenshot({path:'.local/board-point-chat.png'});
  const ring=(await chat.locator('.composer-submit-usage .usage-indicator svg').boundingBox())!;
  const send=(await chat.locator('.send-button').boundingBox())!;
  expect(Math.abs(ring.x+ring.width/2-send.x-send.width/2)).toBeLessThan(1);
  expect(Math.abs(ring.y+ring.height/2-send.y-send.height/2)).toBeLessThan(1);
  await chat.getByRole('button',{name:'Provider and model',exact:true}).click();
  const menu=page.getByRole('menu',{name:'Provider and model'});
  await expect(menu.getByRole('menuitem',{name:'Sample local model'})).toBeVisible();
  await menu.getByRole('menuitem',{name:'Model: Opus'}).click();
  await expect(chat.locator('.model-picker select')).toHaveValue('opus');
  await page.screenshot({path:'.local/board-point-chat-model.png'});
  const before=(await chat.boundingBox())!;
  const pane=(await page.locator('.react-flow__pane').boundingBox())!;
  await page.mouse.move(pane.x+pane.width/2,pane.y+pane.height-40);await page.mouse.wheel(0,120);
  await expect.poll(async()=>(await chat.boundingBox())!.y).toBeLessThan(before.y-60);
  await chat.getByRole('button',{name:'Collapse chat',exact:true}).click();
  await expect(chat).toHaveCount(0);
  const pin=page.getByRole('button',{name:/^Open chat: /});
  await expect(pin).toHaveText('1');
  await pin.click();
  await chat.getByRole('button',{name:/^Detach card: /}).click();
  await expect(chat.getByRole('button',{name:/^Cards: /})).toHaveCount(0);
  await chat.getByRole('button',{name:'Collapse chat',exact:true}).click();
  await expect(pin).toHaveText('');
  await page.reload();await page.locator('.desktop-rail').getByRole('button',{name:'Board',exact:true}).click();
  const tile=page.locator('.board-index-item').filter({has:page.locator('small').filter({hasText:/^Atlas$/})});if(await tile.count())await tile.click();
  await expect(pin).toBeVisible();
  await pin.click();await expect(chat).toBeVisible();
  await chat.getByRole('button',{name:'Remove chat from the board',exact:true}).click();
  await chat.getByRole('button',{name:'Remove',exact:true}).click();
  await expect(chat).toHaveCount(0);await expect(pin).toHaveCount(0);
});

test('a saved Codex model removed from the catalog stays out of the board chat and its next turn',async({page})=>{
  await page.addInitScript(()=>{
    (window as any).testProviders=[{id:'claude',available:true},{id:'codex',available:true,authenticated:true,models:[
      {id:'current',name:'Current',isDefault:true,reasoningEfforts:['high'],defaultReasoningEffort:'high'},
      {id:'gpt-6.2-astra',name:'Earlier'}
    ]}];
  });
  await openBoard(page);
  await page.locator('.react-flow__pane').click({button:'right',position:{x:420,y:150}});
  await page.getByRole('menuitem',{name:'Chat here',exact:true}).click();
  const chat=page.getByRole('region',{name:'Chat on the board'});
  const menu=chat.getByRole('button',{name:'Provider and model'});
  await menu.click();
  await page.getByRole('menuitem',{name:'Codex',exact:true}).click();
  const select=chat.locator('.model-picker select');
  await expect(select).toContainText('Earlier');
  await menu.click();
  await page.getByRole('menuitem',{name:'Model: Earlier'}).click();
  await expect(select).toHaveValue('gpt-6.2-astra');
  await page.evaluate(()=>{
    (window as any).testProviders[1].models.pop();
    window.dispatchEvent(new Event('pocket-code-providers'));
  });
  await expect(select).toHaveValue('');
  await expect(select.locator('option[value="gpt-6.2-astra"]')).toHaveCount(0);
  const input=chat.getByRole('textbox').first();
  await input.fill('Review the sample');
  await input.press('Enter');
  await expect.poll(()=>page.evaluate(()=>(window as any).desktopCalls.find((c:any)=>c.endpoint==='/jobs'&&c.action==='write')?.data))
    .toMatchObject({provider:'codex',model:'current',reasoningEffort:'high'});
});

test('a point chat restores its own draft after collapse and sends the attached card snapshot',async({page})=>{
  await openBoard(page);
  await page.locator('.react-flow__pane').click({button:'right',position:{x:420,y:150}});
  await page.getByRole('menuitem',{name:'Chat here',exact:true}).click();
  const chat=page.getByRole('region',{name:'Chat on the board'}),input=chat.getByRole('textbox').first();
  expect((await input.boundingBox())!.width).toBeGreaterThan(160);
  await chat.getByRole('button',{name:'Provider and model'}).click();
  await page.getByRole('menuitem',{name:'Model: Opus'}).click();
  await input.fill('Review this card');
  await chat.getByRole('button',{name:'Collapse chat'}).click();
  await page.getByRole('button',{name:/^Open chat:/}).click();
  await expect(input).toHaveValue('Review this card');
  await input.press('Enter');
  await expect.poll(()=>page.evaluate(()=>(window as any).desktopCalls.filter((c:any)=>c.endpoint==='/jobs'&&c.action==='write').length)).toBe(1);
  expect(await page.evaluate(()=>(window as any).desktopCalls.find((c:any)=>c.endpoint==='/jobs'&&c.action==='write').data.model)).toBe('opus');
  const snapshot=await page.evaluate(()=>{
    const calls=(window as any).desktopCalls;
    const file=calls.find((c:any)=>c.endpoint==='/uploads'&&c.data.name==='Board selection.txt');
    return file?atob(file.data.base64):'';
  });
  expect(snapshot).toContain('Synthetic near card');
  expect(snapshot).not.toContain('Synthetic distant card');
});

test('a chat opened near the bottom right has its header and input inside the canvas',async({page})=>{
  await page.addInitScript(()=>localStorage.setItem('pocket-code-composer',JSON.stringify({showTokenStats:false})));
  await openBoard(page);
  const pane=page.locator('.react-flow__pane'),bounds=(await pane.boundingBox())!;
  await pane.click({button:'right',position:{x:bounds.width-40,y:bounds.height-64}});
  await page.getByRole('menuitem',{name:'Chat here',exact:true}).click();
  const chat=page.getByRole('region',{name:'Chat on the board'});
  await expect(chat.getByRole('textbox').first()).toBeVisible();
  await expect(chat.getByRole('group',{name:'Token usage'})).toHaveCount(0);
  const box=(await chat.boundingBox())!;
  expect(box.x+box.width).toBeLessThanOrEqual(bounds.x+bounds.width+1);
  expect(box.y+box.height).toBeLessThanOrEqual(bounds.y+bounds.height+1);
});

test('collapsing a point chat before the provider assigns a session keeps the running turn',async({page})=>{
  await openBoard(page);
  await page.evaluate(()=>{(window as any).delaySessionId=true;});
  await page.locator('.react-flow__pane').click({button:'right',position:{x:420,y:150}});
  await page.getByRole('menuitem',{name:'Chat here',exact:true}).click();
  const chat=page.getByRole('region',{name:'Chat on the board'}),input=chat.getByRole('textbox').first();
  await input.fill('Inspect the card');await input.press('Enter');
  await expect(chat.locator('header strong')).toHaveText('Inspect the card');
  await chat.getByRole('button',{name:'Collapse chat'}).click();
  await page.evaluate(()=>{
    const run=(window as any).testRuns[0];
    run.sessionId='point-session';run.messages=[{id:'answer',role:'assistant',blocks:[{type:'text',text:'Card inspected.'}]}];
    run.revision++;
  });
  await page.getByRole('button',{name:/^Open chat:/}).click();
  await expect(chat.locator('.conversation-inner')).toContainText('Card inspected.');
  await expect.poll(()=>page.evaluate(()=>Object.keys(localStorage).filter(k=>k.startsWith('pocket.boardPointChats:')).flatMap(k=>JSON.parse(localStorage.getItem(k)!)).map(c=>c.session?.sessionId))).toContain('point-session');
});
