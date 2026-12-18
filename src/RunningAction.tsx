import {useEffect,useRef,useState} from 'react';
import type {JobView} from '../server/types';
import {useLanguage} from './i18n';
import {toolActivity} from './tool-activity';
import './running-action.css';

/** m:ss (or h:mm:ss) with tabular digits, so "slow" is distinguishable from "stuck". */
export function elapsed(ms:number){const total=Math.max(0,Math.floor(ms/1000)),h=Math.floor(total/3600),m=Math.floor(total%3600/60),s=String(total%60).padStart(2,'0');return h?`${h}:${String(m).padStart(2,'0')}:${s}`:`${m}:${s}`;}
/** One status line above the composer: what the agent does, for how long, and when it last showed activity. */
export function RunningAction({job,stopping=false,stopHint=false,lostAt}:{job:JobView;stopping?:boolean;stopHint?:boolean;lostAt?:number}){
 const ru=useLanguage()==='ru',[now,setNow]=useState(()=>Date.now());
 useEffect(()=>{const timer=setInterval(()=>setNow(Date.now()),1000);return()=>clearInterval(timer);},[]);
 // Any new revision is activity; a long silence over the network is shown instead of an endless shimmer.
 const activity=useRef({revision:job.revision,partial:job.partial.length,at:Date.now()});
 if(activity.current.revision!==job.revision||activity.current.partial!==job.partial.length)activity.current={revision:job.revision,partial:job.partial.length,at:Date.now()};
 const quiet=Math.floor((now-activity.current.at)/1000);
 const restUntil=job.codexRestUntil;
 let label=ru?'Обдумывает ответ':'Thinking';
 if(stopping)label=ru?'Останавливаю…':'Stopping…';
 else if(job.approvals.length)label=job.approvals.some(item=>item.tool==='AskUserQuestion')?(ru?'Ждёт вашего ответа':'Waiting for your answer'):(ru?'Ждёт вашего решения':'Waiting for your decision');
 else if(restUntil){
  const wake=new Date(restUntil).toLocaleTimeString(ru?'ru-RU':'en-US',{hour:'2-digit',minute:'2-digit',second:'2-digit'});
  label=now<restUntil?(ru?`Пауза до ${wake}`:`Resting until ${wake}`):(ru?'Ожидает продолжения':'Waiting to resume');
 }
 else if(job.partial)label=ru?'Пишет ответ':'Writing a response';
 else if(job.codexPersistent)label=ru?'В работе':'Working';
 else {
  const blocks=job.messages.flatMap(message=>message.blocks);
  const last=blocks.reverse().find(block=>['tool_use','codexItem','subagent','thinking','text'].includes(block.type));
  if(last?.type==='subagent')label=last.agent?.name|| (ru?'Запускает субагента':'Running a subagent');
  else if(last?.type==='text')label=ru?'Готовит следующий шаг':'Preparing the next step';
  else if(last&&['tool_use','codexItem'].includes(last.type)){
   const activity=toolActivity(last,undefined,true);
   label=activity.command||(last.type==='tool_use'&&last.name?activity.title:(activity.kind==='edit'?(ru?'Изменяет файлы':'Editing files'):(ru?'Выполняет действие':'Running an action')));
  }
 }
 // Without contact the run is not shown as alive: no shimmer, no ticking timer, the age of the last confirmed state instead.
 if(lostAt!==undefined){const ago=Math.max(0,Math.floor((now-lostAt)/1000));return <div className="running-action run-unknown" data-unknown><span role="status" title={ru?'Статус неизвестен':'Status unknown'}>{ru?'Статус неизвестен':'Status unknown'}</span><span className="running-action-quiet">{ru?`последнее обновление ${ago} с назад`:`last update ${ago}s ago`}</span></div>;}
 return <div className="running-action" data-stopping={stopping||undefined}>
  {job.codexPersistent&&<strong>∞ Persistent</strong>}
  <span role="status" className={job.approvals.length||stopping||restUntil?'':'action-shimmer'} title={label}>{label}</span><time className="running-action-time" aria-hidden="true">{elapsed(now-job.startedAt)}</time>
  {quiet>=20&&!job.approvals.length&&!restUntil&&<span className="running-action-quiet">{ru?`последняя активность ${quiet} с назад`:`last activity ${quiet}s ago`}</span>}
  {stopHint&&!stopping&&<kbd className="running-action-hint">{ru?'Esc — остановить':'Esc to stop'}</kbd>}</div>;
}
