import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {ProviderEvents} from '../server/provider-events';
import type {JobView} from '../server/types';

test('provider events keep wire order across bursts, session assignment, restart and erasure',async()=>{
  const root=await mkdtemp(path.join(os.tmpdir(),'provider-events-')),file=path.join(root,'events.sqlite');
  let store=new ProviderEvents(file);
  try{
    const job:Pick<JobView,'id'|'provider'|'sessionId'|'account'|'cwd'>={id:'one',provider:'claude',cwd:root,account:'custom'};
    const scope={provider:'claude',account:'custom',cwd:root,job:'one'};
    for(let i=0;i<305;i++)store.record(job,'future.event',String(i));
    assert.equal(store.page(scope).rows.at(-1)?.detail,'304');
    job.sessionId='thread';store.link(job);store.close();store=new ProviderEvents(file);
    const thread={...scope,session:'thread'};
    const details:string[]=[];let before:number|undefined;
    do{const page=store.page(thread,before);details.unshift(...page.rows.map(row=>row.detail));before=page.previous??undefined;}while(before);
    assert.deepEqual(details,Array.from({length:305},(_,i)=>String(i)));
    for(const other of [{account:''},{provider:'codex'},{session:'other'},{cwd:path.join(root,'other')}])
      assert.deepEqual(store.page({...thread,...other}).rows,[]);
    store.forget('claude','thread');assert.deepEqual(store.page(scope).rows,[]);
  }finally{store.close();await rm(root,{recursive:true,force:true});}
});
