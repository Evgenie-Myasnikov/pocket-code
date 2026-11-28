import {test,expect} from '@playwright/test';
import {desktop} from './desktop-fixture';

test('provider events page independently of the changed files and docked diff',async({page})=>{
  await page.addInitScript(()=>{
    const w=window as any;
    w.testProviderEvents=(path:string,query:URLSearchParams)=>path.includes('/alpha/')?
      query.has('before')?{rows:[{at:1,seq:1,kind:'turn/started',detail:''}],previous:null}:
      {rows:[{at:2,seq:2,kind:'item/completed',detail:'fileChange'}],previous:2}:
      {rows:[],previous:null};
    w.branchMessages=[{id:'change',role:'assistant',blocks:[{type:'tool_use',id:'tool',name:'File changes',input:{
      status:'completed',changes:[{path:'src/layout.ts',kind:'update',diff:'@@\n-old\n+adaptive'}]}}]},
      {id:'answer',role:'assistant',blocks:[{type:'text',text:'Updated layout.'}]}];
  });
  await desktop(page);await page.locator('.desktop-sessions [data-chat-id="alpha"]').click();
  const events=page.locator('.provider-events');
  await events.locator('summary').click();await expect(events).toContainText('fileChange');
  await events.getByRole('button',{name:'Earlier events'}).click();await expect(events).toContainText('turn/started');
  await events.getByRole('button',{name:'Latest events'}).click();await expect(events).toContainText('item/completed');
  const result=page.getByRole('region',{name:'Turn result'});
  await result.getByRole('button',{name:/Files: 1/}).click();
  await result.getByRole('button',{name:'src/layout.ts'}).click();
  const side=page.locator('.chat-side-panel');await expect(side).toBeVisible();
  await expect(side.locator('.file-changes-diff')).toContainText('+adaptive');
  await side.getByRole('button',{name:'File',exact:true}).click();await expect(side).toContainText('Synthetic readme');
  await expect(events).toContainText('item/completed');
  await page.locator('.desktop-sessions [data-chat-id="beta"]').click();await expect(events).toHaveCount(0);
});
