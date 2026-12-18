import {useEffect,useRef,useState} from 'react';
import {Infinity as InfinityIcon} from 'lucide-react';
import {t} from './i18n';
import './effort-picker.css';

export type {ProviderModel as EffortModel} from '../server/provider-model';
import type {ProviderModel as EffortModel} from '../server/provider-model';
type Choices=Record<string,string>;
const storageKey='pocket-code-codex-effort-v1';
function load(storageKey:string):Choices{
  try{
    const saved:unknown=JSON.parse(localStorage.getItem(storageKey)||'{}');
    if(!saved||typeof saved!=='object'||Array.isArray(saved))return{};
    return Object.fromEntries(Object.entries(saved).filter(([key,value])=>key.length<=200&&typeof value==='string'&&value.length<=40));
  }catch{return{};}
}
function persist(value:Choices,storageKey:string){try{localStorage.setItem(storageKey,JSON.stringify(value));}catch{/* Keep this choice for the current session. */}}

/** Resolve against the current advertised model before exposing an effort to send(). */
export function useCodexEffort(models:EffortModel[]|undefined,model:string,provider:'codex'|'claude'='codex'){
  const key=provider==='codex'?storageKey:'pocket-code-claude-effort-v1';
  const [choices,setChoices]=useState<Choices>(()=>load(key));
  const previousEffort=useRef(new Map<string,string>());
  const effective=model?models?.find(item=>item.id===model):models?.find(item=>item.isDefault)||(models?.length===1?models[0]:undefined);
  const options=[...new Set((effective?.reasoningEfforts||[]).filter(value=>typeof value==='string'&&value.length>0&&value.length<=40))];
  const id=effective?.id||'',stored=Object.hasOwn(choices,id)?choices[id]:'';
  const value=options.includes(stored)?stored:'';
  const signature=JSON.stringify(options);
  useEffect(()=>{
    if(!id||!stored||value)return;
    setChoices(previous=>{const next={...previous};delete next[id];persist(next,key);return next;});
  },[id,stored,value,signature]);
  const onChange=(nextValue:string)=>{
    if(!id||nextValue&&!options.includes(nextValue))return;
    if(nextValue==='persistent'&&value!=='persistent')previousEffort.current.set(id,value);
    setChoices(previous=>{
      const next={...previous};
      if(nextValue)Object.defineProperty(next,id,{value:nextValue,enumerable:true,writable:true,configurable:true});else delete next[id];
      persist(next,key);return next;
    });
  };
  const defaultValue=effective?.defaultReasoningEffort&&options.includes(effective.defaultReasoningEffort)?effective.defaultReasoningEffort:undefined;
  const persistent=provider==='codex'&&(value||defaultValue)==='persistent';
  const ordinary=options.find(option=>option!=='persistent');
  const togglePersistent=provider==='codex'&&options.includes('persistent')&&ordinary?()=>{
    if(!persistent){onChange('persistent');return;}
    const previous=previousEffort.current.get(id);
    // Without a catalog default, omitting effort on resume can inherit Persistent from the thread.
    const reset=defaultValue&&defaultValue!=='persistent'?'':ordinary;
    onChange(previous&&options.includes(previous)?previous:reset);
  }:undefined;
  return{value,options,defaultValue,modelId:id,onChange,persistent,togglePersistent};
}

export function PersistentHint(){
  return <p className="persistent-hint" role="status"><strong>{t('Длительная работа')}</strong> · {t('До 24 ч на задачу. Не давайте ПК уснуть. Лимит может закончиться быстрее.')}</p>;
}

function label(value:string){
  if(value==='persistent')return 'Persistent';
  const names:Record<string,string>={none:'Без рассуждений',minimal:'Минимальная',low:'Низкая',medium:'Средняя',high:'Высокая',xhigh:'Очень высокая',max:'Максимальная',ultra:'Ультра'};
  return Object.hasOwn(names,value)?t(names[value]):value;
}
export function EffortPicker({value,options,defaultValue,onChange,persistent,togglePersistent,disabled=false,provider='Codex',disabledHint}:ReturnType<typeof useCodexEffort>&{disabled?:boolean;provider?:string;disabledHint?:string}){
  if(!options.length)return null;
  const name=t('Глубина рассуждений {0}',provider);
  const hint=t('Persistent — длительная работа Codex до 24 часов');
  return <><select className="effort-picker" aria-label={name} title={disabled&&disabledHint?disabledHint:name} value={value||defaultValue||''} disabled={disabled} onChange={event=>onChange(event.target.value)}>
    {!defaultValue&&<option value="">{t('По умолчанию')}</option>}
    {options.map(option=><option key={option} value={option} title={option==='persistent'?hint:undefined}>{label(option)}</option>)}
  </select>
  {togglePersistent&&<button type="button" className="persistent-toggle" aria-label={hint} aria-pressed={persistent}
    title={disabled&&disabledHint?disabledHint:hint} onClick={togglePersistent} disabled={disabled}>
    <InfinityIcon size={19} aria-hidden="true"/>
  </button>}</>;
}
