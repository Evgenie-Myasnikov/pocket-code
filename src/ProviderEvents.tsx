import {useEffect,useState} from 'react';
import {request,type Connection} from './api';
import {useLanguage} from './i18n';
import {startVisiblePoll} from './visible-poll';
import type {ProviderEventPage} from '../server/provider-events';
import type {WorkspaceProvider} from './preferences';

export function ProviderEvents({connection,provider,jobId,sessionId,running,visible}:{
  connection:Connection;provider:WorkspaceProvider;jobId?:string;sessionId?:string;running:boolean;visible:boolean;
}){
  const ru=useLanguage()==='ru';
  const [page,setPage]=useState<ProviderEventPage>(),[before,setBefore]=useState<number>();
  const [error,setError]=useState(''),[open,setOpen]=useState(false),[retry,setRetry]=useState(0);
  useEffect(()=>{
    if(!visible||connection.workspaceId||!jobId&&!sessionId)return;
    let active=true;
    const query=new URLSearchParams({provider});
    if(before)query.set('before',String(before));
    const target=jobId?'/jobs/'+encodeURIComponent(jobId):'/sessions/'+encodeURIComponent(sessionId!);
    const stop=startVisiblePoll(async()=>{
      try{
        const next=await request<ProviderEventPage>(connection,target+'/provider-events?'+query);
        if(!active||!Array.isArray(next?.rows))return false;
        setPage(old=>old?.rows.length===next.rows.length&&old?.rows[0]?.seq===next.rows[0]?.seq&&old?.rows.at(-1)?.seq===next.rows.at(-1)?.seq?old:next);
        setError('');
      }catch(e){
        if(!active)return false;
        if((e as {status?:number}).status===404)return false;
        setError((e as Error).message);
      }
      return running&&!before;
    },open?1200:4000);
    return()=>{active=false;stop();};
  },[connection,provider,jobId,sessionId,running,visible,before,open,retry]);
  if(!page?.rows.length&&!error)return null;
  return <details className="provider-events" open={open} onToggle={e=>setOpen(e.currentTarget.open)}>
    <summary>{ru?'События провайдера':'Provider events'}</summary>
    {open&&<>
      {error&&<p role="status">{error} <button onClick={()=>setRetry(n=>n+1)}>{ru?'Повторить':'Retry'}</button></p>}
      {page?.previous!=null&&<button onClick={()=>setBefore(page.previous!)}>{ru?'Ранее':'Earlier events'}</button>}
      <ol>{page?.rows.map(row=><li key={row.seq}>
        <time dateTime={new Date(row.at).toISOString()}>{new Date(row.at).toLocaleTimeString(ru?'ru':'en-GB',{hour12:false})}</time>
        <span><code>{row.kind}</code>{row.detail&&<small>{row.detail}</small>}</span>
      </li>)}</ol>
      {before&&<button onClick={()=>setBefore(undefined)}>{ru?'К последним событиям':'Latest events'}</button>}
    </>}
  </details>;
}
