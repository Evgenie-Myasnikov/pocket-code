import {useEffect,useState} from 'react';
import {request,type Connection} from './api';
import {projectChild,resultPath} from './project-path';
import {t} from './i18n';

const policy="default-src 'none'; script-src 'unsafe-inline' data:; style-src 'unsafe-inline' data:; img-src data: blob:; media-src data: blob:; font-src data:; base-uri 'none'; form-action 'none'; frame-src 'none'; object-src 'none'";
const prefix=`<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}"><meta name="referrer" content="no-referrer">`;

/** Only direct sibling assets (or descendants) are bundled. The frame never receives host URLs or credentials. */
async function buildPreview(connection:Connection,root:string,path:string,text:string,signal:AbortSignal){
  const template=document.createElement('template');
  template.innerHTML=text;
  const content=template.content;
  content.querySelectorAll('base,meta[http-equiv],iframe,object,embed').forEach(node=>node.remove());
  const folder=path.slice(0,Math.max(path.lastIndexOf('/'),path.lastIndexOf('\\')));
  const assets=content.querySelectorAll('script[src],link[rel~="stylesheet"][href],img[src]');
  let remaining=12*1024*1024,skipped=0,index=0;
  for(const node of assets){
    signal.throwIfAborted();
    const css=node.localName==='link',image=node.localName==='img',attr=css?'href':'src';
    const raw=node.getAttribute(attr)||'';
    if(raw.startsWith('data:'))continue;
    node.removeAttribute(attr);
    let relative='';
    try{relative=decodeURIComponent(raw.split(/[?#]/)[0]).replace(/^\.\//,'');}catch{/* Invalid path */}
    const allowed=image?/\.(png|jpe?g|webp|gif)$/i:css?/\.css$/i:/\.m?js$/i;
    if(!allowed.test(relative)||relative.split('/').some(part=>!part||part.startsWith('.')||/[:\\\x00-\x1f]/.test(part))||
      ++index>32||remaining<=0){skipped++;continue;}
    const asset=projectChild(folder,relative);
    if(!resultPath(root,asset)){skipped++;continue;}
    try{
      const response=await request<{text?:string;data?:string;mimeType?:string}>(connection,
        (image?'/project-artifact':'/file')+'?'+new URLSearchParams({cwd:root,path:asset}));
      if(image){
        if(!response.data||!/^image\/(png|jpeg|webp|gif)$/.test(response.mimeType||'')||(remaining-=response.data.length)<0){skipped++;continue;}
        node.setAttribute(attr,`data:${response.mimeType};base64,${response.data}`);
      }else{
        if(typeof response.text!=='string'||(remaining-=response.text.length)<0){skipped++;continue;}
        node.setAttribute(attr,`data:${css?'text/css':'text/javascript'};charset=utf-8,${encodeURIComponent(response.text)}`);
      }
    }catch{skipped++;}
  }
  return {html:prefix+template.innerHTML,skipped};
}

export function HtmlPreview({connection,root,path,text}:{connection:Connection;root:string;path:string;text:string}){
  const [preview,setPreview]=useState<{html:string;skipped:number}>(),[error,setError]=useState(false);
  useEffect(()=>{
    const controller=new AbortController();
    setPreview(undefined);setError(false);
    void buildPreview(connection,root,path,text,controller.signal)
      .then(result=>{if(!controller.signal.aborted)setPreview(result);})
      .catch(()=>{if(!controller.signal.aborted)setError(true);});
    return()=>controller.abort();
  },[connection.url,connection.token,root,path,text]);
  if(error)return <p role="alert">{t('Этот файл нельзя показать')}</p>;
  if(!preview)return <p role="status">{t('Загружаем файл…')}</p>;
  return <div className="html-preview">
    {preview.skipped>0&&<p className="muted" role="status">{t('Часть ресурсов недоступна. Предпросмотр использует локальные файлы из папки страницы.')}</p>}
    <iframe title={t('Предпросмотр HTML')} sandbox={'androidBridge' in window?'':'allow-scripts'} referrerPolicy="no-referrer" srcDoc={preview.html}/>
  </div>;
}
