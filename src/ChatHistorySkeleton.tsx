import {t} from './i18n';
import './chat-motion.css';
export function ChatHistorySkeleton({desktop=false}:{desktop?:boolean}={}){const text=desktop?t('Загружаем историю…'):t('Загружаем историю с ПК…');return <div className="chat-history-skeleton" role="status" aria-label={text}><span className="sr-only">{text}</span>{[false,true,false].map((user,index)=><div key={index} className={'chat-skeleton-message'+(user?' chat-skeleton-user':'')} aria-hidden="true"><i/><div><b/><b/><b/></div></div>)}</div>;}
