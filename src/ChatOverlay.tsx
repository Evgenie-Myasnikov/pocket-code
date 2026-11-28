import {useLayoutEffect,useRef,type ReactNode} from 'react';
import './chat-overlay.css';

/** Keep the transcript's scroll padding in sync with its floating controls. */
export function ChatOverlay({edge,enabled=true,children}:{edge:'top'|'bottom';enabled?:boolean;children:ReactNode}){
  const ref=useRef<HTMLDivElement>(null);
  useLayoutEffect(()=>{
    const element=ref.current,workspace=element?.closest<HTMLElement>('.workspace');
    if(!enabled||!element||!workspace)return;
    const property=`--chat-overlay-${edge}`;
    const transcript=workspace.querySelector<HTMLElement>(':scope > .conversation');
    const measure=()=>{
      if(!element.offsetHeight)return;
      workspace.style.setProperty(property,`${element.offsetHeight}px`);
      if(edge==='bottom'&&transcript){
        const overlap=transcript.getBoundingClientRect().bottom-element.getBoundingClientRect().top;
        workspace.style.setProperty('--chat-fade-inset',Math.max(0,overlap)+'px');
      }
    };
    measure();
    const observer=new ResizeObserver(measure);observer.observe(element);if(edge==='bottom'&&transcript)observer.observe(transcript);
    // The top band shows a hairline only once the transcript scrolls beneath it.
    const scrolled=(target:EventTarget|null)=>{if(edge==='top'&&target instanceof HTMLElement&&target.classList.contains('conversation'))element.dataset.scrolled=String(target.scrollTop>4);};
    const onScroll=(event:Event)=>scrolled(event.target);scrolled(workspace.querySelector('.conversation'));workspace.addEventListener('scroll',onScroll,true);
    return()=>{observer.disconnect();workspace.removeEventListener('scroll',onScroll,true);workspace.style.removeProperty(property);if(edge==='bottom')workspace.style.removeProperty('--chat-fade-inset');};
  },[edge,enabled]);
  return enabled?<div ref={ref} className={`chat-overlay chat-overlay-${edge}`}>{children}</div>:<>{children}</>;
}
