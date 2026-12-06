import type {MarkdownChainScope} from './markdown-chain';
import {setCustomAccount,useCustomAccount} from './custom-account';
import {chatTitle} from './chat-title';
import {RailButton} from './RailButton';
import {RunStatusIcon,runStatusLabel} from './run-status';
import {ChatActions,type ChatActionTarget} from './ChatActions';
import {DesktopChatList} from './DesktopChatList';
import {LocalModelCard} from './LocalModelCard';
import {ScheduledTaskDialog,ScheduledTaskList,type ScheduledTask} from './ScheduledTasks';
import {PanelResizeHandle} from './PanelResizeHandle';
import './desktop-sidebar.css';
import type {BoardSelection} from './board-selection-context';
import {prepareBoardConversation,adoptBoardConversation,readBoardConversation,boardProvider} from './board-conversation';
import {boardConversationHost} from './board-conversation-host';
import './board-chat-compact.css';
import './compact-ui.css';
import {useActivity} from './useActivity';
import {useDesktopRunNotifications,type WatchedChat} from './chat-notifications';
import type {BoardNoticeTarget} from './BoardNotifications';

import {providerName} from './ActivityList';
import {useChatShortcuts} from './use-chat-shortcuts';
import {useComposerPreferences,enterSends} from './composer-preferences';
import {detailMode,setDetailMode} from './detail-mode';
import {chatCacheScope,forgetChatTranscripts,readChatCache,writeChatCache,type RemovedTranscripts} from './chat-cache';
import {DESKTOP_CACHE_SCOPE,hydrateChatFromDisk,hydrateRecentChats,prefetchChat,prewarmRecentChats} from './chat-cache-store';
import {transcriptScope} from './chat-history-cache';
import {DesktopSettings} from './DesktopSettings';
import {DesktopWorkspaces} from './DesktopWorkspaces';
import {WorkspaceIdentity} from './WorkspaceIdentity';
import {PairingRole} from './PairingRole';
import {WorkBoards,type BoardChat,type BoardRevealTarget} from './WorkBoards';
import {useProjectWorkspaces} from './project-workspaces';
import {App as SharedChat,type ChatDraft} from './App';
import {FolderDocuments} from './FolderDocuments';
import {watchWindowTheme} from './window-theme';
import {DesktopUpdates} from './DesktopUpdates';
import {ProviderConnections} from './ProviderConnections';
import {useEffect,useMemo,useRef,useState} from 'react';
import {CalendarClock,ListChecks,Home,PanelLeftClose,PanelLeftOpen,ArrowDown,BookOpen,FileText,Check,Folder,GitCompareArrows,Keyboard,MessageCirclePlus,MessageSquare,Monitor,Plus,Settings,Smartphone,X} from 'lucide-react';
import {request,type Connection} from './api';
import {loadLinkedBoard} from './board-link';
import {boardChatContext} from './board-chat-context';
import {desktopCall,watchDesktop,type DesktopState} from './desktop-bridge';
import {ConnectionStatus} from './ConnectionStatus';
import {setPrimaryHost} from './reachability';
import {hostStatusText} from './ProviderConnections';
import {useAppearance,AppearanceSettings} from './Appearance';
import {LanguageSelector} from './Language';
import {t,useLanguage} from './i18n';
import {MessageList} from './Messages';
import {Review,ChatOutputs,Subagents,DocumentLibrary} from './lazy-panels';


import {shareSnapshot} from './chat-snapshot';
import {startVisiblePoll} from './visible-poll';
import {useChatErasures} from './use-chat-erasures';
import {useBackNavigation,useModal} from './navigation';
import type {JobView} from '../server/types';
import type {BoardLink,Session} from './session';
type Provider='claude'|'codex'|'copilot'|'gemini';
type LaneMap<T>=Record<Provider,T[]>;
const chatLanes:Provider[]=['claude','codex','copilot','gemini'];
const readCachedLane=(lane:Provider)=>(readChatCache<Session[]>('desktop-local',lane,'sessions')||[]).map(item=>({...item,provider:lane}));
const initialSessions=():LaneMap<Session>=>({claude:readCachedLane('claude'),codex:readCachedLane('codex'),copilot:readCachedLane('copilot'),gemini:readCachedLane('gemini')});
const emptyJobs=():LaneMap<JobView>=>({claude:[],codex:[],copilot:[],gemini:[]});
const connection:Connection={url:'http://127.0.0.1:4318',token:'',desktop:true};
const initial:DesktopState={online:false,busy:false,status:'',startup:false,autoReconnect:true,internet:true,addresses:[],jira:false};
const name=(path:string)=>path.split(/[\\/]/).filter(Boolean).at(-1)||path;
// Native shells report fixed English statuses; the window shows them in the selected language.
const bridgeAvailable=()=>typeof window!=='undefined'&&!!(window as unknown as {chrome?:{webview?:unknown}}).chrome?.webview;
function saved(key:string,fallback:string){try{return localStorage.getItem('pocket-desktop-'+key)||fallback;}catch{return fallback;}}
function persist(key:string,value:string){try{localStorage.setItem('pocket-desktop-'+key,value);}catch{}}
// The conversation keeps at least 480px; the rail stays readable at 220px.
const railLimits=(width:number)=>Math.round(Math.min(Math.max(width,220),Math.max(220,Math.min(560,window.innerWidth-480))));
function RailResizer({width,onChange}:{width:number|null;onChange:(width:number|null)=>void}){
  const ru=useLanguage()==='ru';
  const current=()=>width??(document.querySelector('.desktop-rail') as HTMLElement|null)?.getBoundingClientRect().width??290;
  const commit=(next:number|null)=>{onChange(next);persist('rail-width',next===null?'':String(next));};
  return <PanelResizeHandle className="desktop-rail-resizer" label={ru?'Ширина боковой панели':'Sidebar width'} hint={ru?'Перетащите, чтобы изменить ширину. Двойной щелчок — по умолчанию.':'Drag to resize. Double-click to reset.'} axis="x" current={current} limits={()=>({min:220,max:railLimits(560)})} onChange={onChange} onCommit={commit} onReset={()=>commit(null)}/>;
}
function BoardChatDivider(){
 const ru=useLanguage()==='ru',ref=useRef<HTMLDivElement>(null),[axis,setAxis]=useState<'x'|'y'>(()=>window.innerWidth<=1000?'y':'x'),[extent,setExtent]=useState(0),[size,setSize]=useState(0),value=useRef(0),total=useRef(0),direction=useRef<'x'|'y'>(axis);
 const limits=()=>({min:Math.min(direction.current==='x'?360:220,total.current*.4),max:Math.max(0,total.current-Math.min(direction.current==='x'?340:300,total.current*.45))});
 const apply=(next:number)=>{const {min,max}=limits();value.current=Math.round(Math.max(min,Math.min(max,next)));setSize(value.current);ref.current?.closest<HTMLElement>('.desktop-main')?.style.setProperty('--board-pane-size',value.current+'px');};
 const commit=(next:number)=>{apply(next);persist('board-chat-'+direction.current,String(total.current?value.current/total.current:.58));};
 useEffect(()=>{const main=ref.current!.closest<HTMLElement>('.desktop-main')!,query=matchMedia('(max-width:1000px)');const fit=()=>{direction.current=query.matches?'y':'x';setAxis(direction.current);const rect=main.getBoundingClientRect();total.current=direction.current==='x'?rect.width:rect.height;setExtent(total.current);const fallback=direction.current==='x'?.58:.5,ratio=Number(saved('board-chat-'+direction.current,String(fallback)));apply(total.current*(Number.isFinite(ratio)&&ratio>0&&ratio<1?ratio:fallback));};const observer=new ResizeObserver(fit);observer.observe(main);query.addEventListener('change',fit);fit();return()=>{observer.disconnect();query.removeEventListener('change',fit);main.style.removeProperty('--board-pane-size');};},[]);
 return <div ref={ref} className="desktop-board-divider"><PanelResizeHandle className="desktop-board-resizer" label={ru?'Размер чата доски':'Board chat size'} hint={ru?'Перетащите границу. Стрелки — размер, Home или двойной щелчок — по умолчанию.':'Drag the divider. Arrow keys resize; Home or double-click resets.'} axis={axis} current={()=>size||value.current} limits={()=>extent?limits():{min:0,max:0}} onChange={apply} onCommit={commit} onReset={()=>{persist('board-chat-'+direction.current,'');apply(total.current*(direction.current==='x'?.58:.5));}}/></div>;
}
export function DesktopApp(){
  useEffect(watchWindowTheme,[]);
  useChatShortcuts(true);
  const [railWidth,setRailWidth]=useState<number|null>(()=>{const value=Number(saved('rail-width',''));return value>0?railLimits(value):null;});
  useEffect(()=>{if(railWidth===null)return;const fit=()=>setRailWidth(width=>width===null?null:railLimits(width));window.addEventListener('resize',fit);return()=>window.removeEventListener('resize',fit);},[railWidth===null]);
  useBackNavigation();
  const language=useLanguage(),appearance=useAppearance(),label=(en:string,ru:string)=>language==='ru'?ru:en;
  const [state,setState]=useState(initial),[error,setError]=useState(''),[deleteError,setDeleteError]=useState(''),[page,setPage]=useState<'tasks'|'work'|'workspace'|'chats'|'rules'|'changelog'|'settings'>('chats');
  // Re-selecting Settings (or Ctrl+,) returns to the settings root instead of keeping the last subsection.
  const [settingsNonce,setSettingsNonce]=useState(0),[settingsInitial,setSettingsInitial]=useState('index');
  useEffect(()=>{const key=(event:KeyboardEvent)=>{if((event.ctrlKey||event.metaKey)&&!event.altKey&&event.key===','){event.preventDefault();setSettingsNonce(value=>value+1);setPage('settings');}};document.addEventListener('keydown',key);return()=>document.removeEventListener('keydown',key);},[]);
  const [provider,setProvider]=useState<Provider>(()=>{const value=saved('provider','claude');return value==='codex'||value==='copilot'||value==='gemini'?value:'claude';});
  const [scheduleEditor,setScheduleEditor]=useState<ScheduledTask|'new'|null>(null);
  const [chatAction,setChatAction]=useState<ChatActionTarget|null>(null),[attachedProjects,setAttachedProjects]=useState<string[]>([]);
  // Set right before a provider switch that must keep the chat on screen: a chat of another provider opened from the list, or the provider chosen inside a new chat.
  const keepChat=useRef(false);
  const [project,setProject]=useState(''),[sessionsByLane,setSessionsByLane]=useState<LaneMap<Session>>(initialSessions),[projects,setProjects]=useState<string[]>(()=>readChatCache<string[]>('desktop-local','all','projects')||[]),[jobsByLane,setJobsByLane]=useState<LaneMap<JobView>>(emptyJobs);
  const jobsFetchedAt=useRef<Record<Provider,number>>({claude:0,codex:0,copilot:0,gemini:0});
  const projectSpaces=useProjectWorkspaces(state.online?connection:null);
  const [noticeTarget,setNoticeTarget]=useState<BoardNoticeTarget|null>(null);
  const [localBoards,setLocalBoards]=useState(true);
  const [boardSelection,setBoardSelection]=useState<BoardSelection|null>(null),[boardReveal,setBoardReveal]=useState<BoardRevealTarget|null>(null);
  const [boardChat,setBoardChat]=useState<BoardChat|undefined>(),[docDraft,setDocDraft]=useState(''),[docRoot,setDocRoot]=useState('');
  const [creating,setCreating]=useState(false);
  // The chat view is rebuilt only for New chat; a chat it creates itself keeps the same view, so its first turn does not flash.
  const [chatInstance,setChatInstance]=useState(0);
  const activity=useActivity(state.online?connection:null);
  useChatErasures(state.online?connection:null);
  const [railCollapsed,setRailCollapsed]=useState(()=>{try{return localStorage.getItem('pocket-desktop-sidebar-collapsed-v1')==='true';}catch{return false;}});
  function collapseRail(value:boolean){setRailCollapsed(value);try{localStorage.setItem('pocket-desktop-sidebar-collapsed-v1',String(value));}catch{}}
  const [taskChainId,setTaskChainId]=useState<string>();
  const [taskDraft,setTaskDraft]=useState<{root:string;prompt:string}>();
  const chatDrafts=useRef(new Map<string,Map<string,ChatDraft>>());
  const [taskProject,setTaskProject]=useState<string>();
  const [linkedRoot,setLinkedRoot]=useState<string>();
  function openTasks(id?:string,owner?:MarkdownChainScope){
    setLinkedRoot(owner?.cwd);
    if(owner){if(owner.provider==='claude')setCustomAccount(owner.account||'');setProvider(owner.provider);}
    setTaskChainId(id);setPage('tasks');
  }
  function navigateRail(next:'chats'|'work'|'rules'|'changelog'|'settings'){if(next==='settings')setSettingsInitial('index');if(next==='settings'&&(page==='settings'))setSettingsNonce(value=>value+1);setPage(next);}
  const [shortcutsOpen,setShortcutsOpen]=useState(false),composerPreferences=useComposerPreferences();
  const shortcutsSheet=useRef<HTMLElement|null>(null);useModal(shortcutsSheet,shortcutsOpen,()=>setShortcutsOpen(false));
  const [notificationChat,setNotificationChat]=useState<WatchedChat|null>(null);
  const [selected,setSelected]=useState<Session|null>(null),[loading,setLoading]=useState(false),[revision,setRevision]=useState(0);
  const libraryEpoch=useRef(0);
  // The window's own host is the one the supervisor watches; a failed bridge read turns the footer amber at once.
  useEffect(()=>{if(!state.online){setPrimaryHost('',null);return;}setPrimaryHost(connection.url,()=>request(connection,'/health'));},[state.online]);
  useEffect(()=>{const unwatch=watchDesktop(setState);let active=true;void desktopCall<DesktopState>('state').then(value=>{if(active)setState(value);}).catch(e=>{if(active)setError(e.message);});return()=>{active=false;unwatch();};},[]);
  function openNotificationChat(chat:WatchedChat){
    if(!['claude','codex','copilot','gemini'].includes(chat.provider))return;
    setBoardChat(undefined);setNotificationChat(chat);setProvider(chat.provider as Provider);
    setSelected({sessionId:chat.sessionId||`pending-${chat.jobId}`,cwd:chat.cwd,summary:chat.title,lastModified:Date.now()});setCreating(false);setPage('chats');
  }
  useDesktopRunNotifications(state.online?connection:null,language,openNotificationChat,openTasks);
  useEffect(()=>{
    persist('provider',provider);
    const boardTarget=boardChat&&(boardChat.taskRun?.provider||boardChat.note.chat?.provider||(boardChat.conversation?readBoardConversation(boardChat.conversation.key)?.provider:undefined))===provider?boardChat:null;
    const alertTarget=notificationChat?.provider===provider?notificationChat:null;
    const keep=keepChat.current;keepChat.current=false;
    const scheduledTarget=selected?.scheduled&&(!selected.provider||selected.provider===provider);
    if(!boardTarget&&!alertTarget&&!keep&&!scheduledTarget){setSelected(null);setCreating(false);}
    if(!keep)setProject('');
    // A board chat open beside the board switches to this provider's chat of the same board.
    if(!boardTarget&&boardChat?.context&&!boardChat.taskRun)void openBoardChat(laneTarget(boardChat));
  },[provider]);
  // Read every provider's chat list from one stable poll (no re-fetch storm or running-dot flicker when switching chats across providers).
  useEffect(()=>{if(!state.online)return;let active=true;setLoading(true);
    const stop=startVisiblePoll(async()=>{
      const epoch=libraryEpoch.current;
      const results=await Promise.allSettled(chatLanes.map(async lane=>{const list=await request<Session[]>(connection,`/sessions?provider=${lane}`);return {lane,list};}));
      if(!active||epoch!==libraryEpoch.current)return;
      let firstErr='';
      setSessionsByLane(old=>{
        let changed=false;const next={...old};
        for(const result of results){
          if(result.status==='fulfilled'){
            const {lane,list}=result.value;
            const tagged=list.map(item=>({...item,provider:lane}));
            const shared=shareSnapshot(old[lane],tagged);
            if(shared!==old[lane]){next[lane]=shared;changed=true;}
            writeChatCache('desktop-local',lane,'sessions',list);
          }else if(!firstErr&&!(result.reason as {code?:string})?.code?.startsWith('host_')){
            firstErr=(result.reason as Error).message||'';
          }
        }
        return changed?next:old;
      });
      setError(firstErr);
      setLoading(false);
    },10000);
    return()=>{active=false;stop();};
  },[state.online,revision]);
  useEffect(()=>{if(!state.online)return;let active=true;const stop=startVisiblePoll(async()=>{try{const folders=await request<string[]>(connection,'/projects');if(active){setProjects(old=>shareSnapshot(old,folders));writeChatCache('desktop-local','all','projects',folders);}}catch{/* Session project folders remain available. */}},60000);return()=>{active=false;stop();};},[state.online,revision]);
  // Keep run states across every provider fresh without blanking them when switching chats.
  useEffect(()=>{if(!state.online)return;let active=true;
    const stop=startVisiblePoll(async()=>{
      const epoch=libraryEpoch.current;
      const results=await Promise.allSettled(chatLanes.map(async lane=>{const runs=await request<JobView[]>(connection,`/jobs?provider=${lane}`);return {lane,runs};}));
      if(!active||epoch!==libraryEpoch.current)return;
      const now=Date.now();
      setJobsByLane(old=>{
        let changed=false;const next={...old};
        for(const result of results){
          if(result.status==='fulfilled'){
            const {lane,runs}=result.value;
            jobsFetchedAt.current[lane]=now;
            const shared=shareSnapshot(old[lane],runs);
            if(shared!==old[lane]){next[lane]=shared;changed=true;}
          }
        }
        return changed?next:old;
      });
    },5000);
    return()=>{active=false;stop();};
  },[state.online,revision]);
  useEffect(()=>{if(!state.online)return;let active=true;
    const stop=startVisiblePoll(async()=>{
      if(Date.now()-jobsFetchedAt.current[provider]<900)return;
      const epoch=libraryEpoch.current;
      try{
        const runs=await request<JobView[]>(connection,`/jobs?provider=${provider}`);
        if(!active||epoch!==libraryEpoch.current)return;
        jobsFetchedAt.current[provider]=Date.now();
        setJobsByLane(old=>{const shared=shareSnapshot(old[provider],runs);return shared===old[provider]?old:{...old,[provider]:shared};});
      }catch{/* Keep the last known run state during a transient disconnect. */}
    },1200);
    return()=>{active=false;stop();};
  },[state.online,provider,revision]);
  // Custom providers share the Claude workspace; each lists only its own chats, the PC's Claude sign-in lists the rest.
  const customAccount=useCustomAccount(),account=provider==='claude'?customAccount:'';
  const currentLane=useRef(provider);
  useEffect(()=>setChatAction(null),[provider,account]);
  currentLane.current=provider;
  function removeChats(ids:string[],forgetTranscripts=true,lane:Provider=provider){
    if(!ids.length)return;
    libraryEpoch.current++;
    if(forgetTranscripts)void forgetChatTranscripts(connection,lane,ids);
    const removed=new Set(ids);
    const cached=readChatCache<Session[]>('desktop-local',lane,'sessions');
    if(cached)writeChatCache('desktop-local',lane,'sessions',cached.filter(s=>!removed.has(s.sessionId)));
    setSessionsByLane(old=>({...old,[lane]:old[lane].filter(s=>!removed.has(s.sessionId))}));
    setJobsByLane(old=>({...old,[lane]:old[lane].filter(j=>!j.sessionId||!removed.has(j.sessionId))}));
    setSelected(old=>old&&removed.has(old.sessionId)?null:old);
    if(forgetTranscripts)setRevision(value=>value+1);
  }
  useEffect(()=>{
    let live=true;
    const hostScope=chatCacheScope(connection).then(scope=>transcriptScope(scope,connection));
    async function removed(event:Event){
      const detail=(event as CustomEvent<RemovedTranscripts>).detail;
      if(!detail||detail.url!==connection.url||detail.hostScope!==await hostScope||!live)return;
      const lane=detail.provider as Provider;
      if(chatLanes.includes(lane))removeChats(detail.ids,false,lane);
    }
    window.addEventListener('pocket-chat-transcripts-removed',removed);
    return()=>{live=false;window.removeEventListener('pocket-chat-transcripts-removed',removed);};
  },[]);
  const previousAccount=useRef(account);useEffect(()=>{const accountChanged=previousAccount.current!==account;previousAccount.current=account;
    // Restoring an account must not eject a selected plan chat. Keep its task
    // account as the source of truth if the saved provider choice changes late.
    if(selected?.scheduled){if(selected.provider==='claude'&&account!==(selected.account||''))setCustomAccount(selected.account||'');return;}
    if(!accountChanged)return;if(!selected?.account&&!account||selected?.account===account)return;if(creating&&!selected)return;setSelected(null);setCreating(false);if(boardChat?.context&&!boardChat.taskRun)void openBoardChat(laneTarget(boardChat));},[account,selected]);
  const [planRuns,setPlanRuns]=useState<{sessions:Set<string>;jobs:Set<string>}>(()=>({sessions:new Set(),jobs:new Set()}));
  const allJobs=useMemo(()=>chatLanes.flatMap(lane=>jobsByLane[lane]),[jobsByLane]);
  const listJobs=useMemo(()=>{const map=new Map<string,JobView>();for(const job of [...allJobs].sort((a,b)=>b.startedAt-a.startedAt))if(job.sessionId&&!map.has(job.sessionId))map.set(job.sessionId,job);return map;},[allJobs]);
  const allFolders=useMemo(()=>Array.from(new Set([...projects,...chatLanes.flatMap(lane=>sessionsByLane[lane].map(item=>item.cwd||'').filter(Boolean))])).sort(),[projects,sessionsByLane]);
  const folders=attachedProjects;
  useEffect(()=>{if(!state.online)return;let alive=true;const load=async()=>{await request<string[]>(connection,'/chat-library/projects').then(data=>{if(alive)setAttachedProjects(data);}).catch(()=>{});};const stop=startVisiblePoll(load,60000);window.addEventListener('pocket-chat-project-added',load);return()=>{alive=false;stop();window.removeEventListener('pocket-chat-project-added',load);};},[state.online,revision]);
  // The Project page follows the chat filter, then the open chat, so both views stay on one folder.
  const projectRoot=project||selected?.cwd||allFolders[0]||'';
  const laneOf=(session:Session):Provider=>session.provider==='codex'||session.provider==='copilot'||session.provider==='gemini'||session.provider==='claude'?session.provider:provider;
  // Every provider's chats in one list, running ones first, then the most recent.
  const visible=useMemo(()=>{// A plan run's chat belongs to its task in the rail, also when the host lists it (an older host) or its job runs.
    const planned=new Set(planRuns.sessions);for(const job of allJobs)if(job.sessionId&&planRuns.jobs.has(job.id))planned.add(job.sessionId);
    const byId=new Map<string,Session>();
    for(const lane of chatLanes){
      for(const item of sessionsByLane[lane]){
        if(planned.has(item.sessionId)||byId.has(item.sessionId))continue;
        byId.set(item.sessionId,item.provider===lane?item:{...item,provider:lane});
      }
    }
    for(const job of listJobs.values()){
      if(job.taskChat||planRuns.jobs.has(job.id)||!job.sessionId||planned.has(job.sessionId)||byId.has(job.sessionId))continue;
      const lane=(job.provider==='codex'||job.provider==='copilot'||job.provider==='gemini'||job.provider==='claude'?job.provider:provider) as Provider;
      byId.set(job.sessionId,{sessionId:job.sessionId,provider:lane,cwd:job.cwd,summary:name(job.cwd),lastModified:job.startedAt,...(job.account?{account:job.account}:{})});
    }
    return [...byId.values()].sort((a,b)=>Number(listJobs.get(b.sessionId)?.status==='running')-Number(listJobs.get(a.sessionId)?.status==='running')||b.lastModified-a.lastModified);
  },[sessionsByLane,allJobs,listJobs,planRuns,provider]);
  // Hydrate recent chats from local IndexedDB into RAM immediately (works even before local providers finish booting).
  const hydratedSessions=useRef(new Set<string>());
  useEffect(()=>{
    const reset=()=>hydratedSessions.current.clear();
    window.addEventListener('pocket-chat-cache-cleared',reset);
    return()=>window.removeEventListener('pocket-chat-cache-cleared',reset);
  },[]);
  useEffect(()=>{
    const pending=visible.slice(0,16).filter(item=>{
      const key=`${item.provider||provider}:${item.account||''}:${item.sessionId}`;
      if(hydratedSessions.current.has(key))return false;
      hydratedSessions.current.add(key);
      return true;
    });
    if(!pending.length)return;
    return hydrateRecentChats(connection,DESKTOP_CACHE_SCOPE,pending,provider,pending.length);
  },[visible,provider]);
  const prewarmKey=visible.slice(0,8).map(s=>`${s.provider||provider}:${s.account||''}:${s.sessionId}:${s.lastModified}`).join('|');
  useEffect(()=>{
    if(!state.online||!visible.length)return;
    return prewarmRecentChats(connection,DESKTOP_CACHE_SCOPE,visible,provider,true,8);
  },[state.online,prewarmKey]);
  async function action(command:string,args:Record<string,unknown>={}){setError('');try{const next=await desktopCall<DesktopState>(command,args);if(next)setState(next);}catch(e){setError((e as Error).message);}}
  const laneTarget=(target:BoardChat):BoardChat=>({...target,conversation:undefined,resumeJobId:undefined,note:{...target.note,chat:undefined}});
  async function openBoardChat(target:BoardChat,prepared=false){
    try{if(!prepared)target=await prepareBoardConversation(connection,target,provider,false,boardConversationHost(connection),account);setNotificationChat(null);setDocDraft('');setBoardChat(target);setProject(target.root);if(target.taskRun)setProvider(target.taskRun.provider);if(target.note.chat){if(target.note.chat.provider!==provider)setProvider(target.note.chat.provider);setSelected({sessionId:target.note.chat.sessionId,cwd:target.root,summary:target.note.title,lastModified:Date.now(),...(target.note.chat.provider==='claude'&&account?{account}:{})});setCreating(false);}else{setSelected(null);setCreating(true);}setPage(target.context?'work':'chats');}catch{setError(label('Could not save the board chat association.','Не удалось сохранить привязку чата доски.'));}
  }
  function startChat(){if(!state.online||!projectRoot)return;setChatInstance(value=>value+1);setProject(projectRoot);setDocDraft('');setNotificationChat(null);setBoardChat(undefined);setCreating(true);setSelected(null);setPage('chats');}
  function openChat(session:Session){if(session.board?.kind==='discussion'&&state.online){void openDiscussion(session,session.board);return;}openPlainChat(session);}
  function openPlainChat(session:Session){
    const lane=laneOf(session);setNotificationChat(null);setBoardChat(undefined);
    if(lane!==provider){keepChat.current=true;setProject('');setProvider(lane);}
    setSelected(session);setCreating(false);setPage('chats');
    // Select first so an account-restoration event cannot clear the chat in the
    // gap before the plan session becomes the active selection.
    if(lane==='claude')setCustomAccount(session.account||'');
  }
  // The provider chosen inside a new chat: the new chat and its project folder stay.
  function chooseProvider(value:Provider){if(value===provider)return;keepChat.current=true;setProject(projectRoot);setProvider(value);}
  // A board discussion opened from the chat list returns to its board with the chat beside it; if the board is gone it stays a plain chat.
  async function openDiscussion(session:Session,link:BoardLink){
    const lane=laneOf(session);
    try{
      const board=await loadLinkedBoard(connection,link);
      const target:BoardChat={root:board.root,boardId:board.id,connectionUrl:connection.url,context:{name:board.name,revision:(board as {repositoryRevision?:string}).repositoryRevision||String(board.revision)},prompt:boardChatContext(board,[]),note:{id:board.id,title:board.name,description:'',owner:'',status:'idea',priority:'normal',branch:'',x:0,y:0,dependencies:[]}};
      // The chat picked from the list becomes the board's chat, so the board and the list keep one history.
      const prepared=await adoptBoardConversation(connection,target,lane,session.sessionId,boardConversationHost(connection),session.account||(lane==='claude'?account:''));
      setNotificationChat(null);setDocDraft('');if(lane!==provider){keepChat.current=true;setProvider(lane);}setBoardChat({...prepared,note:{...prepared.note,chat:{provider:boardProvider(lane),sessionId:session.sessionId}}});setProject(board.root);setSelected(session);setCreating(false);if(lane==='claude')setCustomAccount(session.account||'');
      setNoticeTarget({board,connection,noteId:'',message:'',requestId:Date.now()});setPage('work');
    }catch{openPlainChat(session);}
  }
  // Keyboard: Ctrl+N new chat, Ctrl+Tab / Ctrl+Shift+Tab next or previous chat, Ctrl+O brief or detailed transcript, Ctrl+/ the list of shortcuts.
  const shortcutActions=useRef({startChat,cycle:(_step:number)=>{}});
  shortcutActions.current={startChat,cycle:step=>{if(!visible.length)return;const index=visible.findIndex(item=>item.sessionId===selected?.sessionId);openChat(visible[index<0?(step>0?0:visible.length-1):(index+step+visible.length)%visible.length]);}};
  useEffect(()=>{const key=(event:KeyboardEvent)=>{
    if(!(event.ctrlKey||event.metaKey))return;
    // Ctrl+/ closes its own sheet but never stacks it over another dialog.
    if(event.code==='Slash'&&!event.altKey){event.preventDefault();setShortcutsOpen(open=>open?false:!document.querySelector('[aria-modal="true"]'));return;}
    if(document.querySelector('[aria-modal="true"]'))return;
    if(event.code==='KeyN'&&!event.altKey&&!event.shiftKey){event.preventDefault();shortcutActions.current.startChat();}
    else if(event.key==='Tab'&&!event.altKey){event.preventDefault();shortcutActions.current.cycle(event.shiftKey?-1:1);}
    else if(event.code==='KeyO'&&!event.altKey&&!event.shiftKey){event.preventDefault();setDetailMode(detailMode()==='brief'?'detailed':'brief');}
  };document.addEventListener('keydown',key);return()=>document.removeEventListener('keydown',key);},[]);
  const shortcuts:[string,string][]=[['Ctrl+N',label('New chat in the current project','Новый чат в текущем проекте')],['Ctrl+K',label('Search chats','Найти чат')],['Ctrl+,',label('Open Settings','Открыть настройки')],['Ctrl+Tab',label('Next chat','Следующий чат')],['Ctrl+Shift+Tab',label('Previous chat','Предыдущий чат')],['Ctrl+O',label('Brief or detailed transcript','Кратко или подробно')],['Ctrl+/',label('Show keyboard shortcuts','Показать сочетания клавиш')],['Ctrl+A',label('Select the conversation','Выделить переписку')],['Ctrl+V',label('Paste into the message','Вставить в сообщение')],
    [enterSends(composerPreferences,true)?'Enter':'Ctrl+Enter',label('Send the message (Settings → Chat)','Отправить сообщение (Настройки → Чат)')],['Shift+Enter',label('New line in the message','Новая строка в сообщении')],['↑',label('Edit the last message (empty field)','Вернуть последнее сообщение (пустое поле)')],
    ['Ctrl+Shift+D',label('Open Review','Открыть Review')],['N / P',label('Review: next or previous file','Review: следующий или предыдущий файл')],['V',label('Review: mark the file viewed','Review: отметить файл просмотренным')],['Ctrl+B',label('Review: one or two columns','Review: одна или две колонки')],['Ctrl+Shift+M',label('Access mode of the chat','Режим доступа чата')],['Ctrl+Shift+I',label('Model','Модель')],['Ctrl+Shift+E',label('Reasoning effort','Глубина рассуждений')],
    ['Esc',label('Close a panel or dialog; in a running chat, stop the agent','Закрыть панель или диалог; в работающем чате — остановить агента')]];
  const recent=visible.reduce<Session|undefined>((latest,session)=>!latest||session.lastModified>latest.lastModified?session:latest,undefined);
  const hostStarting=state.busy||state.statusCode==='starting'||state.statusCode==='preparing'||state.statusCode==='ready';
  const recoveryBar=(compact:boolean)=>!state.online&&<div className={'desktop-host-recovery'+(compact?' desktop-host-recovery-compact':'')}>
    <p role="status">{bridgeAvailable()?(hostStatusText(state)||label('Starting the local server…','Запускаем локальный сервер…')):label('Open Pocket Code for Windows to use local chats.','Откройте Pocket Code для Windows, чтобы работать с локальными чатами.')}</p>
    {bridgeAvailable()&&!hostStarting&&state!==initial&&<button className="secondary" onClick={()=>void action('restart-host')}>{label('Start local server','Запустить локальный сервер')}</button>}
    {state.logs&&<button className="text-button" onClick={()=>void action('open-logs')}>{label('Open logs folder','Открыть папку логов')}</button>}
  </div>;
  return <div className="desktop-app" style={{['--desktop-rail-width' as string]:railCollapsed?'52px':railWidth===null?'clamp(280px,calc(310px * var(--ui-scale,1)),380px)':railWidth+'px'}}>
    {page==='workspace'&&<WorkspaceIdentity connection={state.online?connection:null} value={projectSpaces}/>}
    <aside className={'desktop-rail'+(railCollapsed?' rail-collapsed':'')} aria-label={label('Sidebar','Боковая панель')}>
      {!railCollapsed&&<RailResizer width={railWidth} onChange={setRailWidth}/>}
      <nav aria-label={label('Navigation','Навигация')}>
       <RailButton className="icon-button desktop-rail-toggle" aria-label={railCollapsed?label('Expand sidebar','Развернуть панель'):label('Collapse sidebar','Свернуть панель')} title={railCollapsed?label('Expand sidebar','Развернуть панель'):label('Collapse sidebar','Свернуть панель')} aria-expanded={!railCollapsed} onClick={()=>collapseRail(!railCollapsed)}>{railCollapsed?<PanelLeftOpen size={19}/>:<PanelLeftClose size={19}/>}</RailButton>
       <RailButton className="desktop-new-chat" aria-label={label('New chat','Новый чат')} aria-keyshortcuts="Control+N" title={label('New chat (Ctrl+N)','Новый чат (Ctrl+N)')} disabled={!state.online||!projectRoot} onClick={startChat}><MessageCirclePlus aria-hidden="true" size={19}/></RailButton>
       <RailButton className={page==='tasks'?'active':''} aria-label={label('Tasks','Задачи')} title={label('Tasks','Задачи')} aria-current={page==='tasks'?'page':undefined} onClick={()=>openTasks()}><ListChecks size={18}/><span>{label('Tasks','Задачи')}</span></RailButton>
       <RailButton className={page==='work'?'active':''} aria-label={label('Board','Доска')} title={label('Board','Доска')} aria-current={page==='work'?'page':undefined} onClick={()=>navigateRail('work')}><Folder size={18}/><span>{label('Board','Доска')}</span></RailButton>
       {railCollapsed&&<div className="rail-quick-chats">{visible.slice(0,6).map((item,index)=>{
         const title=item.customTitle||chatTitle(item.summary,label('Untitled chat','Без названия'));
         const job=listJobs.get(item.sessionId);
         const status=job?.status==='running'?(job.approvals?.length?'needs_input':'running'):undefined;
         const description=status?runStatusLabel(status):undefined;
         return <RailButton key={item.sessionId} aria-label={title} aria-description={description} title={description?title+' · '+description:title} aria-pressed={page==='chats'&&selected?.sessionId===item.sessionId} onClick={()=>openChat(item)}>
           {status?<RunStatusIcon status={status} size={17}/>:<MessageSquare aria-hidden="true" size={17}/>}<small aria-hidden="true">{index+1}</small>
         </RailButton>;
       })}</div>}
       <RailButton className={page==='settings'?'active':''} aria-label={label('Settings','Настройки')} title={label('Settings','Настройки')} aria-current={page==='settings'?'page':undefined} onClick={()=>navigateRail('settings')}><Settings size={18}/><span>{label('Settings','Настройки')}</span></RailButton>
      </nav>
      <div className="desktop-rail-content">
      <div className="desktop-library" hidden={railCollapsed}>
      <DesktopChatList sessions={visible} jobs={listJobs} focusId={page==='chats'?selected?.sessionId:undefined}
        actionId={chatAction?.session.sessionId} loading={loading} online={state.online} connection={connection} provider={provider}
        onOpen={openChat}
        onHydrate={session=>{const lane=laneOf(session);void hydrateChatFromDisk(connection,DESKTOP_CACHE_SCOPE,lane,session.sessionId,lane==='claude'?session.account||'':'');}}
        onPrefetch={session=>{if(state.online)void prefetchChat(connection,DESKTOP_CACHE_SCOPE,session,provider,true);}}
        onMenu={target=>setChatAction({...target,onDeleteFailed:(session,message)=>{setDeleteError(label('Could not delete','Не удалось удалить')+' «'+(session.customTitle||session.summary||session.sessionId)+'»: '+message);setRevision(value=>value+1);}})} onCloseMenu={()=>setChatAction(null)} onDeleted={(ids,lane)=>removeChats(ids,true,lane)}
        beforeChats={<ScheduledTaskList connection={connection} online={state.online} focus={page==='chats'?selected||undefined:undefined} sessions={visible} onOpenChat={openChat} onEdit={setScheduleEditor} onRuns={setPlanRuns} onDeleted={id=>setSelected(chat=>chat?.scheduledTaskId===id?null:chat)} onNew={projectRoot?()=>setScheduleEditor('new'):undefined}/>}/></div>
      {state.online&&<LocalModelCard connection={connection} online={state.online} onOpen={()=>{setSettingsInitial('providers');setSettingsNonce(value=>value+1);setPage('settings');}}/>}
      </div>
    </aside>
    <main className={'desktop-main'+(page==='work'&&boardChat?.context&&(selected||creating)?' desktop-board-chat':'')}>{state.online&&<ConnectionStatus desktop/>}{error&&<div className="desktop-error" role="alert">{error}<button className="icon-button" aria-label={label('Dismiss','Закрыть')} onClick={()=>setError('')}><X size={16}/></button></div>}{deleteError&&<div className="desktop-error" role="alert">{deleteError}<button className="icon-button" aria-label={label('Dismiss','Закрыть')} onClick={()=>setDeleteError('')}><X size={16}/></button></div>}
    {(selected||creating||page==='tasks')&&<div className="desktop-chat-host" hidden={page!=='tasks'&&page!=='chats'&&!(page==='work'&&boardChat?.context)}>{recoveryBar(true)}<SharedChat key={chatInstance+(boardChat?':'+boardChat.boardId+':'+boardChat.note.id:'')+(boardChat?.conversation?':'+boardChat.conversation.generation:'')+(docDraft?':draft':'')} embedded={{hostOnline:state.online,tasksPage:page==='tasks'?{initialId:taskChainId,initialRoot:linkedRoot,project:taskProject}:undefined,onTaskProject:setTaskProject,onOpenTasks:openTasks,draftStore:chatDrafts.current,taskDraft,onTaskDraftUsed:()=>setTaskDraft(undefined),onProvider:chooseProvider,onDocuments:(kind,root)=>{setDocRoot(root);setPage(kind);},onOpenSettings:section=>{setSettingsInitial(section);setSettingsNonce(value=>value+1);setPage('settings');},onTaskProvider:value=>{setTaskChainId(undefined);setProvider(value);},onTaskDraft:(root,prompt)=>{if(prompt!==undefined){setTaskDraft({root,prompt});setDocDraft('');setNotificationChat(null);setBoardChat(undefined);setProject(root);setSelected(null);setCreating(true);setPage('chats');}else{if(!selected)setCreating(true);setPage(boardChat?.context?'work':'chats');}},draft:docDraft||undefined,activity,visible:page==='chats'||(page==='work'&&!!boardChat?.context),connection,provider,session:selected||undefined,cwd:selected?.cwd||projectRoot,boardSelection,boardChat,jobId:boardChat?.resumeJobId||(selected?(notificationChat?.provider===provider&&selected.sessionId===(notificationChat.sessionId||`pending-${notificationChat.jobId}`)?notificationChat.jobId:listJobs.get(selected.sessionId)?.id||selected.scheduledJobId):undefined),onRevealBoardSelection:target=>{setBoardReveal(target);setPage('work');},onNewBoardChat:target=>void openBoardChat(target,true),onBoard:target=>{setNoticeTarget(target);setPage('work');},onCreated:(session,run)=>{const lane=(run.provider||provider) as Provider;if(lane!==provider){keepChat.current=true;setProvider(lane);}setDocDraft('');setJobsByLane(old=>({...old,[lane]:[run,...old[lane].filter(j=>j.id!==run.id)]}));setSelected({...session,provider:lane});setCreating(false);},onBack:()=>{setDocDraft('');setSelected(null);setCreating(false);setBoardChat(undefined);}}}/></div>}
    {page==='tasks'?null:page==='workspace'?<DesktopWorkspaces connection={connection} value={projectSpaces} roots={allFolders} addresses={state.addresses} onBoard={()=>{setLocalBoards(false);setPage('work');}}/>:page==='work'?<div className="desktop-board-section">{boardChat?.context&&(selected||creating)&&<BoardChatDivider/>}<WorkBoards revealTarget={boardReveal} onSelection={setBoardSelection} focusTarget={noticeTarget} local connection={connection} roots={allFolders} workspaces={projectSpaces} onChat={target=>void openBoardChat(target)}/></div>:page==='chats'?(selected||creating?null:<div className="desktop-empty"><MessageSquare size={36}/><h1>{label('Chats','Чаты')}</h1>
      {state.online&&(projectRoot?<button className="primary" onClick={startChat}>{label('Start a conversation','Начать разговор')}</button>:<p>{label('Add a project folder to start a chat.','Добавьте папку проекта, чтобы начать чат.')}</p>)}
      {recoveryBar(false)}
      {recent&&<button className="secondary" aria-label={label('Resume latest chat','Продолжить последний чат')} onClick={()=>openChat(recent)}>{label('Resume latest chat','Продолжить последний чат')} · {recent.customTitle||chatTitle(recent.summary,label('Untitled chat','Без названия'))}</button>}
    </div>):(page==='rules'||page==='changelog')&&docRoot?<div className="desktop-project"><FolderDocuments connection={connection} root={docRoot} kind={page} onBack={()=>setPage('chats')} onChat={state.online?(root,prompt)=>{setNotificationChat(null);setBoardChat(undefined);setProject(root);setDocDraft(prompt);setSelected(null);setCreating(true);setPage('chats');}:undefined}/></div>:<DesktopSettings initialPage={settingsInitial} onShortcuts={()=>setShortcutsOpen(true)} roots={allFolders} key={page+':'+settingsNonce} state={state} connection={connection} appearance={appearance} action={action}/>}
    </main>
    {chatAction&&<ChatActions key={provider+chatAction.session.sessionId+chatAction.x+chatAction.y} target={chatAction} provider={laneOf(chatAction.session)} jobId={listJobs.get(chatAction.session.sessionId)?.id} managementDisabled={!state.online} connection={connection} onClose={()=>setChatAction(null)} onChanged={(session,deleted)=>{const lane=laneOf(chatAction.session);if(deleted){removeChats([session.sessionId],false,lane);return;}setSessionsByLane(old=>{const next=old[lane].map(s=>s.sessionId===session.sessionId?{...session,provider:lane}:s);writeChatCache('desktop-local',lane,'sessions',next.map(({provider:_lane,...rest})=>rest as Session));return {...old,[lane]:next};});if(selected?.sessionId===session.sessionId)setSelected({...session,provider:lane});setRevision(value=>value+1);}}/>}
    {scheduleEditor&&<ScheduledTaskDialog connection={connection} task={scheduleEditor==='new'?undefined:scheduleEditor} defaultCwd={projectRoot} folders={allFolders} onClose={()=>setScheduleEditor(null)} onManage={()=>{setScheduleEditor(null);setSettingsInitial('providers');setSettingsNonce(value=>value+1);setPage('settings');}}/>}
        {shortcutsOpen&&<div className="modal-backdrop" onClick={event=>{if(event.target===event.currentTarget)setShortcutsOpen(false);}}><section ref={shortcutsSheet} className="confirm-modal desktop-shortcuts" role="dialog" aria-modal="true" aria-label={label('Keyboard shortcuts','Сочетания клавиш')}><Keyboard size={32}/><h2>{label('Keyboard shortcuts','Сочетания клавиш')}</h2><dl>{shortcuts.map(([keys,text])=><div key={keys+text}><dt><kbd>{keys}</kbd></dt><dd>{text}</dd></div>)}</dl><button className="secondary" onClick={()=>setShortcutsOpen(false)}>{label('Close','Закрыть')}</button></section></div>}
  </div>;
}
