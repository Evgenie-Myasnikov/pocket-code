import {useEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {FileAudio,FileVideo,X} from 'lucide-react';
import {mediaType} from '../server/chat-media';
import type {Connection} from './api';
import {downloadRecording} from './media-transfer';
import {useModal} from './navigation';
import {t} from './i18n';

type Source={file?:File;path?:string;connection?:Connection|null;cwd?:string;title:string};
export function RecordingButton(props:Source & {draft?:boolean}){
  const [open,setOpen]=useState(false);
  const video=mediaType(props.path||props.title)?.startsWith('video/');
  const Icon=video?FileVideo:FileAudio;
  return <>
    <button type="button" className={props.draft?'attachment-action recording-preview':'message-attachment'}
      aria-label={t('Открыть {0}',props.title)} title={props.title} onClick={()=>setOpen(true)}>
      <Icon size={24}/>{!props.draft&&<span>{props.title}</span>}
    </button>
    {open&&createPortal(<Player {...props} video={video} close={()=>setOpen(false)}/>,document.body)}
  </>;
}

function Player({title,file,path,connection,cwd,video,close}:Source & {video?:boolean;close():void}){
  const ref=useRef<HTMLElement>(null);
  useModal(ref,true,close);
  return <section ref={ref} className="attachment-document-viewer recording-viewer" role="dialog" aria-modal="true" aria-label={title}>
    <header><strong>{title}</strong><button className="icon-button" aria-label={t('Закрыть')} onClick={close}><X size={24}/></button></header>
    <RecordingPlayer {...{title,file,path,connection,cwd,video}}/>
  </section>;
}

export function RecordingPlayer({title,file,path,connection,cwd,video}:Source & {video?:boolean}){
  const [src,setSrc]=useState(''),[error,setError]=useState(''),[percent,setPercent]=useState(0);
  useEffect(()=>{
    const controller=new AbortController(),signal=controller.signal;
    let url='';
    setError('');setSrc('');setPercent(0);
    async function load(){
      if(!file&&(!connection||!cwd||!path))throw Error(t('Запись недоступна на подключённом ПК.'));
      const recording=file||await downloadRecording(connection!,cwd!,path!,setPercent,signal);
      if(signal.aborted)return;
      url=URL.createObjectURL(recording);
      setSrc(url);
    }
    // A cancelled mount must not start a second multi-megabyte read.
    const timer=setTimeout(()=>void load().catch(reason=>{if(!signal.aborted)setError(t(reason.message));}),0);
    return()=>{clearTimeout(timer);controller.abort();if(url)URL.revokeObjectURL(url);};
  },[file,path,cwd,connection?.url,connection?.token]);
  const failed=()=>setError(t('Не удалось воспроизвести запись. Проверьте файл и поддержку кодека на устройстве.'));
  return <div className="recording-player">{error?<p role="alert">{error}</p>:!src?<p role="status">{t('Загрузка записи… {0}%',percent)}</p>
      :video?<video controls playsInline tabIndex={0} src={src} aria-label={title} onError={failed}/>
        :<audio controls tabIndex={0} src={src} aria-label={title} onError={failed}/>}</div>;
}
