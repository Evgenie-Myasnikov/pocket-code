import {BOARD_VERSION_LIMIT} from './board-limits';
import type {CardAction} from './CardActionMenu';
import {BoardMcpStatus} from './BoardMcpStatus';
import {boardSelectionContext,type BoardSelection} from './board-selection-context';
import {boardGalleryImages} from './board-image-drag';
import {BoardPointChats,nearestCards,usePointChats} from './BoardPointChats';
import {useBoardLive} from './use-board-live';
import {boardCanvas,canvasNotes,copyCanvasCards,canvasMigrationIssues} from './board-canvas';
import {FlowBoard as Whiteboard} from './FlowBoard';
import type {Whiteboard as CanvasData} from './whiteboard-model';
import {BoardTaskRuns,taskRunChat} from './BoardTaskRuns';
import {TaskRunPanel,type NoteStatusSuggestion} from './TaskRunPanel';
import {latestRuns,taskDisplayStage,taskStageLabel,type TaskRun} from './task-run-ui';
import {useBoardGrid} from './board-grid';
import type {BoardNoticeTarget} from './BoardNotifications';
import {RepositoryBoards} from './RepositoryBoards';
import {BoardRepository} from './BoardRepository';
import {DeleteWorkspaceItem} from './DeleteWorkspaceItem';
import {boardColumnWidth,boardPlacement,columnSlot} from './board-placement';
import {BoardTaskMeta,priorityLabels} from './BoardPeople';
import {useEffect,useRef,useState,useMemo,useCallback} from 'react';
import {BoardHealth,issueText} from './BoardHealth';
import type {BoardIssue} from './board-contract';
import type {NodeMark} from './WhiteboardNode';
import {ArrowLeft,Plus,RefreshCw,Images,X,Bot,PanelTop,FolderInput,Play,Trash2,SlidersHorizontal} from 'lucide-react';
import {request,type Connection} from './api';
import {useLanguage,t} from './i18n';
import {useBackAction,useModal} from './navigation';
import {type useProjectWorkspaces} from './project-workspaces';
import type {ProjectBoard,BoardNote} from '../server/boards';
import {BoardImages} from './BoardImages';
import {BoardChecklist,BoardStatusHistory} from './BoardChecklist';
import './work-boards.css';
import './board-surfaces.css';
import './task-runs.css';
export type BoardChat={conversation?:import('./board-conversation').BoardConversationRef;resumeJobId?:string;context?:{name:string;revision:string};taskRun?:TaskRun;root:string;prompt:string;note:BoardNote;boardId:string;connectionUrl?:string;followUp?:boolean};
export type BoardRevealTarget={boardId:string;root:string;objectId:string;requestId:number};
export type BoardView=ProjectBoard&{branches:string[];error?:string;repositoryUnavailable?:boolean;repositoryFile?:string;repositoryRevision?:string;issues?:BoardIssue[];health?:import('../server/project-board').BoardHealth};
/** The open board survives switching tabs: the mobile shell unmounts this view, so the selection lives above it for the session. */
const remembered=new Map<string,BoardView>();
function DiscardChanges({onKeep,onDiscard}:{onKeep():void;onDiscard():void}){
  const dialog=useRef<HTMLElement|null>(null);useModal(dialog,true,onKeep);
  return <div className="modal-backdrop"><section ref={dialog} className="board-dialog" role="alertdialog" aria-modal="true" aria-label={t('Отменить изменения?')}><h2>{t('Отменить изменения?')}</h2><p>{t('Изменения в заметке не сохранены.')}</p><footer><button type="button" onClick={onKeep}>{t('Продолжить редактирование')}</button><button type="button" className="danger" onClick={onDiscard}>{t('Отменить изменения')}</button></footer></section></div>;
}
export function WorkBoards({connection,roots,workspaces,onChat,local=false,compactContext=false,focusTarget,onSelection,revealTarget,active=true}:{active?:boolean;revealTarget?:BoardRevealTarget|null;onSelection?(selection:BoardSelection|null):void;connection:Connection;roots:string[];workspaces:ReturnType<typeof useProjectWorkspaces>;onChat(chat:BoardChat):void;local?:boolean;compactContext?:boolean;focusTarget?:BoardNoticeTarget|null}){
  const ru=useLanguage()==='ru',l=(en:string,ruText:string)=>ru?ruText:en;
  const scope=JSON.stringify([connection.url,connection.token,Boolean(connection.desktop),connection.workspaceId||'',workspaces.selected,local]),scopeRef=useRef(scope);
  const [board,setBoardState]=useState<BoardView|null>(()=>remembered.get(scope)||null),[error,setError]=useState(''),[busy,setBusy]=useState(false),[editing,setEditing]=useState<BoardNote|null>(null),[zoom,setZoom]=useState(1);
  const setBoard=(next:BoardView|null|((old:BoardView|null)=>BoardView|null))=>setBoardState(old=>{const value=typeof next==='function'?next(old):next;if(value)remembered.set(scopeRef.current,value);else remembered.delete(scopeRef.current);return value;});
  const gridStep=useBoardGrid(),columnWidth=boardColumnWidth(gridStep);
  const [noteTab,setNoteTab]=useState<'note'|'agent'>('note'),[discard,setDiscard]=useState(false);
  const [runs,setRuns]=useState<Map<string,TaskRun>>(()=>new Map()),[taskDetail,setTaskDetail]=useState<TaskRun|null>(null);
  const [versionsOpen,setVersionsOpen]=useState(false),[gallery,setGallery]=useState(false);
  useEffect(()=>{setGallery(false);if(!board)onSelection?.(null);},[scope,board?.id]);
  useEffect(()=>{if(revealTarget&&revealTarget.root===board?.root&&revealTarget.boardId===board?.id)setGallery(false);},[revealTarget,board?.id,board?.root]);
  const [branchAction,setBranchAction]=useState<{previous?:string;name:string}|null>(null);
  const migrationIssues=board?canvasMigrationIssues(board.notes,board.canvas):[];
  const host=workspaces.catalog.host;const canEdit=!migrationIssues.length&&!board?.health?.errors&&!board?.repositoryUnavailable&&!board?.source&&!workspaces.offline&&(host||!!workspaces.workspace&&workspaces.workspace.role!=='viewer');
  const opening=useRef<{key:string;id:string}|null>(null);
  const [mcpError,setMcpError]=useState(false);
  useEffect(()=>{
    setMcpError(false);if(!active||!board?.repositoryFile||!host||board.source){opening.current=null;return;}
    const key=[connection.url,connection.token,board.root,board.id].join('|');
    if(opening.current?.key!==key)opening.current={key,id:crypto.randomUUID()};
    let alive=true;void request(connection,'/project-board/mcp',{root:board.root,opening:opening.current.id}).catch(()=>{if(alive)setMcpError(true);});
    return()=>{alive=false;};
  },[active,board?.id,board?.root,board?.repositoryFile,host,connection.url,connection.token]);
  const agentAvailable=!!board&&host&&!board.repositoryUnavailable&&!board.source;
  const lock=useRef(false),navigation=useRef(0),canvas=useRef<HTMLDivElement>(null),boardRef=useRef(board);boardRef.current=board;
  const noteArchive=useRef(new Map<string,BoardNote[]>()),archiveScope=useRef('');if(archiveScope.current!==board?.root+':'+board?.id){noteArchive.current.clear();archiveScope.current=board?.root+':'+board?.id;}
  const noteDialog=useRef<HTMLFormElement|null>(null),versionDialog=useRef<HTMLFormElement|null>(null),titleInput=useRef<HTMLInputElement>(null),origin=useRef(''),fresh=useRef(false);
  useEffect(()=>{if(scopeRef.current===scope)return;scopeRef.current=scope;navigation.current++;setBoardState(remembered.get(scope)||null);setEditing(null);setBranchAction(null);},[scope]);
  const openNote=(note:BoardNote|null,tab:'note'|'agent'='note')=>{origin.current=note?JSON.stringify(note):'';setDiscard(false);setNoteTab(tab);setEditing(note);};
  const dirty=!!editing&&canEdit&&JSON.stringify(editing)!==origin.current;
  const closeNote=()=>{if(busy)return;if(dirty)setDiscard(true);else setEditing(null);};
  useModal(noteDialog,!!editing,closeNote);
  useModal(versionDialog,!!branchAction,()=>{if(!busy)setBranchAction(null);});
  useEffect(()=>{if(editing&&fresh.current){fresh.current=false;titleInput.current?.focus({preventScroll:true});}},[editing?.id]);
  // Back walks dialog → board → gallery; dialogs register their own, higher-priority handlers.
  useBackAction(()=>{if(!boardRef.current)return false;if(gallery){setGallery(false);return true;}navigation.current++;setBoard(null);return true;},25,active&&!!board);
  useEffect(()=>{if(!focusTarget||focusTarget.connection.url!==connection.url||focusTarget.connection.token!==connection.token)return;navigation.current++;const next={...focusTarget.board,branches:(focusTarget.board as BoardView).branches||[]};setBoard(next);openNote(next.notes.find(n=>n.id===focusTarget.noteId)||null);},[focusTarget]);
  useEffect(()=>{if(!focusTarget||board?.id!==focusTarget.board.id)return;const timer=requestAnimationFrame(()=>canvas.current?.querySelector('[data-note-id="'+focusTarget.noteId+'"]')?.scrollIntoView({block:'center',inline:'center'}));return()=>cancelAnimationFrame(timer);},[board?.id,focusTarget]);
  async function run(action:(isCurrent:()=>boolean)=>Promise<void>){if(lock.current)return;const epoch=navigation.current;lock.current=true;setBusy(true);setError('');try{await action(()=>epoch===navigation.current);}catch(e){if(epoch===navigation.current)setError((e as Error).message);}finally{lock.current=false;setBusy(false);}}
  const fetchBoard=async(current:Pick<BoardView,'id'|'root'|'repositoryFile'>)=>current.repositoryFile?(await request<{board:BoardView|null}>(connection,'/project-board?root='+encodeURIComponent(current.root))).board:await request<BoardView>(connection,'/boards/'+current.id);
  async function open(id:string){if(lock.current)return;const epoch=++navigation.current;await run(async()=>{const next=board?.repositoryFile?await fetchBoard(board):await request<BoardView>(connection,'/boards/'+id);if(epoch===navigation.current&&next){setBoard(next);setEditing(null);}});void loadRuns();}
  async function loadRuns(current=boardRef.current){if(!active||!current||!host||current.source||current.repositoryUnavailable)return;const epoch=navigation.current;try{const data=await request<{runs:TaskRun[]}>(connection,'/task-runs?'+new URLSearchParams({boardId:current.id,projectPath:current.root}));if(Array.isArray(data?.runs)&&epoch===navigation.current)setRuns(latestRuns(data.runs));}catch{/* Older hosts and shared workspaces have no task runs. */}}
  const [canvasInteracting,setCanvasInteracting]=useState(false);
  const live=useBoardLive(connection,board,setBoard,!!editing||versionsOpen||!!branchAction||canvasInteracting||busy,active);
  useEffect(()=>{if(!active)return;setRuns(new Map());if(board)void loadRuns(board);},[active,board?.id,board?.root,connection.url,connection.token]);
  async function save(notes:BoardNote[],versions=board!.versions,optimistic=false,keepEditing=false,canvasData?:CanvasData){if(!board||lock.current)return false;let saved=false;const current=board;if(optimistic)setBoard({...current,notes,versions});await run(async isCurrent=>{try{const next=await request<BoardView>(connection,current.repositoryFile?'/project-board':'/boards/'+current.id,{root:current.root,repositoryRevision:current.repositoryRevision,revision:current.revision,notes,versions,...(canvasData?{canvas:canvasData}:{})});if(isCurrent()){setBoard(old=>old?.root===current.root&&old.id===current.id?{...old,...next}:old);if(!keepEditing)setEditing(null);}saved=true;void workspaces.refresh();}catch(error){if(optimistic&&isCurrent())setBoard(old=>old?.root===current.root&&old.id===current.id?current:old);throw error;}});return saved;}
  const versions=board?['',...new Set([...board.versions,...board.notes.map(n=>n.branch).filter(Boolean)])]:[];
  const versionLimitReached=(board?.versions.length||0)>=BOARD_VERSION_LIMIT,versionLimitMessage=l(`A board can have up to ${BOARD_VERSION_LIMIT} versions.`,`На доске может быть не более ${BOARD_VERSION_LIMIT} версий.`);
  async function applyStatus(noteId:string,{status,evidence}:NoteStatusSuggestion){
    if(!board||!canEdit)return false;const target=board.notes.find(n=>n.id===noteId);if(!target)return false;
    const updated={...target,status,description:evidence&&!target.description.includes(evidence)?(target.description.trim()?target.description.trimEnd()+'\n\n':'')+evidence:target.description};
    const ok=await save(board.notes.map(n=>n.id===noteId?updated:n),board.versions,false,true);
    if(ok)setEditing(old=>{if(old?.id!==noteId)return old;const next={...old,status:updated.status,description:updated.description};origin.current=JSON.stringify(next);return next;});
    return ok;
  }
  // The canvas receives stable inputs: a rebuilt board or card renderer on every parent render made each of several hundred objects render again.
  const canvasValue=useMemo(()=>board?boardCanvas(board.notes,board.canvas):undefined,[board?.notes,board?.canvas]);
  const canvasCards=useMemo(()=>board?copyCanvasCards(board.notes):[],[board?.notes]);
  const notesById=useMemo(()=>new Map((board?.notes||[]).map(n=>[n.id,n])),[board?.notes]);
  const marks=useMemo(()=>{const map=new Map<string,NodeMark>();for(const issue of board?.issues||[]){if(!issue.id)continue;const old=map.get(issue.id);if(old&&old.level==='error'&&issue.severity!=='error')continue;const same=old&&old.level===issue.severity;map.set(issue.id,{level:issue.severity,title:(same?old.title+' · ':'')+issueText(issue,ru)});}return map;},[board?.issues,ru]);
  const [reveal,setReveal]=useState<{id:string;requestId:number}|null>(null);
  const boardRoot=board?.root;
  const statusLabels={idea:l('Idea','Идея'),questions:l('Questions','Уточнение'),ready:l('Ready','Готово к работе'),working:l('Working','В работе'),review:l('Review','Проверка'),done:l('Done','Готово')};
  // Board conversations start from a point of the canvas and keep the nearest cards as their context; there is no side chat.
  const pointChats=usePointChats(connection,board);
  const [toolbarHost,setToolbarHost]=useState<HTMLElement|null>(null);
  const startChat=(point:{x:number;y:number},ids:string[]=[])=>{const cards=(canvasValue?.items||[]).filter(item=>item.kind==='card');pointChats.start(point,[...new Set([...ids.filter(id=>cards.some(card=>card.id===id)),...nearestCards(cards,point)])].slice(0,4));};
  const renderCard=useCallback((id:string)=>{const n=notesById.get(id);if(!n||!boardRoot)return null;return <><BoardTaskMeta note={n} status={statusLabels[n.status]}/><BoardImages connection={connection} root={boardRoot} images={n.images}/></>;},[notesById,boardRoot,connection,ru]);
  const project=board?board.root.split(/[\\/]/).filter(Boolean).at(-1)||board.root:'';
  const detailNote=taskDetail&&board?.notes.find(n=>n.id===taskDetail.noteId);
  if(workspaces.workspace?.me?.approval&&workspaces.workspace.me.approval!=='approved')return <section className="workspace-waiting" role="status"><h2>{workspaces.workspace.me.approval==='rejected'?l('Request declined','Заявка отклонена'):l('Waiting for host approval','Ожидание подтверждения хоста')}</h2><p>{workspaces.workspace.me.approval==='rejected'?l('Contact the host to discuss access.','Свяжитесь с хостом, чтобы обсудить доступ.'):l('Your request has been sent. The board will open automatically after approval on the PC.','Заявка отправлена. Доска откроется автоматически после подтверждения на ПК.')}</p><button onClick={()=>void workspaces.refresh()}>{l('Check status','Проверить статус')}</button></section>;
  return <section className="work-boards" aria-busy={busy}>
    {active&&board&&host&&board.repositoryFile&&!board.source&&<BoardMcpStatus connection={connection} root={board.root}/>}
    {mcpError&&<div className="board-error" role="status">{l('Board MCP could not refresh. Reopen the board to retry.','Не удалось обновить MCP доски. Откройте доску повторно.')}</div>}
    <header className="board-header" hidden={compactContext&&!board}>
      {!compactContext&&<div className={'board-header-context'+(board?' board-heading-hidden':'')}><h1>{(local?l('Board','Доска'):workspaces.workspace?.name)||l('Board','Доска')}</h1></div>}
      {board?<div className="board-header-navigation"><button className="icon-button" aria-label={gallery?l('Back to board','Назад к доске'):l('Back to boards','К доскам')} onClick={()=>{if(gallery){setGallery(false);return;}navigation.current++;setBoard(null);}}><ArrowLeft/></button><div className="board-title"><h2 title={board.name}>{board.name}</h2><small>{[project,board.source?l('Project roadmap · refresh to update','Доска проекта · обновляется по кнопке'):!Object.keys(board.versionBranches||{}).length&&board.versionSource==='planned'?l('Planned · Git not linked','План · Git не привязан'):''].filter(Boolean).join(' · ')}</small></div><div className="board-header-tools" ref={setToolbarHost} hidden={gallery}/><button className="icon-button board-gallery-toggle" aria-label={l('Board images','Изображения доски')} title={l('Board images','Изображения доски')} aria-pressed={gallery} onClick={()=>setGallery(!gallery)}><Images size={16}/></button>{!board.repositoryFile&&connection.desktop&&workspaces.catalog.canManageWorkspaces&&<BoardRepository connection={connection} boardId={board.id} roots={[board.root]} onImported={workspaces.refresh}/>}{!board.repositoryFile&&connection.desktop&&workspaces.catalog.canManageWorkspaces&&<DeleteWorkspaceItem connection={connection} kind="boards" id={board.id} name={board.name} onDeleted={async()=>{navigation.current++;setBoard(null);await workspaces.refresh();}}/>}<button className="icon-button" disabled={busy} aria-label={l('Refresh board','Обновить доску')} onClick={()=>void open(board.id)}><RefreshCw size={20}/></button></div>:null}
    </header>
    {(error||workspaces.error)&&<div role="alert" className="board-error">{error||workspaces.error}</div>}
    {live.pending&&<div className="board-git-warning" role="status">{l('Board updates are waiting until you finish editing. Conflicting saves require a refresh.','Изменения доски ожидают завершения редактирования. При конфликте сохранения обновите доску.')}</div>}
    {!!migrationIssues.length&&<div role="alert" className="board-error">{l('Legacy board has invalid references. Editing is disabled to preserve all objects and connections.','В старой доске есть повреждённые ссылки. Редактирование отключено, чтобы сохранить все объекты и связи.')} {migrationIssues.join('; ')}</div>}
    {board&&<BoardHealth connection={connection} board={board} host={host&&!board.source&&!!board.repositoryFile} onBoard={next=>setBoard(old=>old?.root===next.root&&old.id===next.id?{...old,...next}:old)} onReveal={id=>{setGallery(false);setReveal({id,requestId:Date.now()});}}/>}
    {!board?(active?<RepositoryBoards connection={connection} roots={roots} onOpen={next=>{navigation.current++;setBoard(next);setEditing(null);setZoom(1);}}/>:null):<>
      {board.error&&<p className="board-git-warning">{board.error}</p>}
      {gallery&&<section className="board-gallery" aria-label={l('Board images','Изображения доски')}>{boardGalleryImages(board.notes).length?<BoardImages connection={connection} root={board.root} images={boardGalleryImages(board.notes)}/>:<p className="board-gallery-empty">{l('No images on this board yet.','На этой доске пока нет изображений.')}</p>}</section>}
      <div className="board-canvas-stage" hidden={gallery}><Whiteboard taskTextConnection={agentAvailable&&canEdit?connection:undefined} taskTextRoot={board.root} receipt={live.receipt} onDismissReceipt={live.dismissReceipt} revealObject={reveal||(revealTarget&&revealTarget.root===board.root&&revealTarget.boardId===board.id?{id:revealTarget.objectId,requestId:revealTarget.requestId}:undefined)} marks={marks} viewConnection={active&&host&&board.repositoryFile&&board.repositoryRevision&&!board.source?{connection,root:board.root,file:board.repositoryFile,revision:board.repositoryRevision}:undefined} active={!gallery&&active} onSelection={ids=>onSelection?.(boardSelectionContext(connection,board,ids))} onInteraction={setCanvasInteracting} liveActivity={live.activity} remoteIds={live.changedIds} key={board.root+board.id} value={canvasValue} toolbarHost={toolbarHost} onChatAt={host&&!board.source?startChat:undefined} overlay={host&&!board.source&&pointChats.chats.length?<BoardPointChats connection={connection} board={board} chats={pointChats.chats} patch={pointChats.patch} remove={pointChats.remove}/>:undefined} editable={canEdit} busy={busy} cards={canvasCards} onSave={(data,copies)=>{noteArchive.current.set(JSON.stringify(canvasValue),board.notes);if(noteArchive.current.size>52)noteArchive.current.delete(noteArchive.current.keys().next().value!);return save(canvasNotes(noteArchive.current.get(JSON.stringify(data))||board.notes,data,copies),board.versions,false,true,data);}}
       onVersions={()=>setVersionsOpen(true)}
       cardActions={id=>{const n=board.notes.find(n=>n.id===id);if(!n)return [];const task=runs.get(board.id+'/'+id);return [{label:l('Card properties','Свойства карточки'),Icon:SlidersHorizontal,onSelect:()=>openNote({...n,dependencies:[...n.dependencies]})},...(agentAvailable?[{label:l('Agent','Агент'),Icon:Bot,onSelect:()=>openNote({...n},'agent')}]:[]),...(task?[{label:taskStageLabel(taskDisplayStage(task)),Icon:Play,onSelect:()=>setTaskDetail(task)}]:[])] as CardAction[];}}
       renderCard={renderCard}/></div>
      {!gallery&&board.notes.some(note=>note.images?.length)&&<div className="board-attachment-strip"><BoardImages connection={connection} root={board.root} images={boardGalleryImages(board.notes)}/></div>}
      </>}
    {versionsOpen&&board&&<div className="modal-backdrop"><section className="board-dialog" role="dialog" aria-label={l('Versions','Версии')}><button onClick={()=>setVersionsOpen(false)}>{l('Close','Закрыть')}</button><div className="wb-versions">{versions.filter(Boolean).map(v=><button key={v} disabled={!canEdit||busy} title={board.versionBranches?.[v]||l('No branch linked','Ветка не привязана')} onClick={()=>{setVersionsOpen(false);setBranchAction({previous:v,name:v});}}>{v}</button>)}{canEdit&&<button disabled={busy||versionLimitReached} title={versionLimitReached?versionLimitMessage:undefined} onClick={()=>{setVersionsOpen(false);setBranchAction({name:''});}}>{l('Add version','Добавить версию')}</button>}</div></section></div>}
    {branchAction&&board&&<div className="modal-backdrop"><form ref={versionDialog} className="board-dialog" role="dialog" aria-modal="true" aria-label={branchAction.previous?l(board.versionSource==='planned'?'Rename version':'Rename branch',board.versionSource==='planned'?'Переименовать версию':'Переименовать ветку'):l(board.versionSource==='planned'?'Create version':'Create branch',board.versionSource==='planned'?'Создать версию':'Создать ветку')} onSubmit={e=>{e.preventDefault();void run(async isCurrent=>{if(!branchAction.previous&&versionLimitReached)throw Error(versionLimitMessage);if(board.repositoryFile){const previous=branchAction.previous,name=branchAction.name.trim();if(board.versions.includes(name)&&name!==previous)throw Error(l('Version already exists','Версия уже существует'));const versions=previous?board.versions.map(v=>v===previous?name:v):[...board.versions,name];const notes=board.notes.map(n=>previous&&n.branch===previous?{...n,branch:name}:n);const next=await request<BoardView>(connection,'/project-board',{root:board.root,repositoryRevision:board.repositoryRevision,notes,versions});if(isCurrent())setBoard(next);}else{const next=await request<BoardView>(connection,'/boards/'+board.id+'/branch',{...branchAction,revision:board.revision});if(isCurrent())setBoard(next);}if(isCurrent())setBranchAction(null);void workspaces.refresh();});}}><h2>{branchAction.previous?l(board.versionSource==='planned'?'Rename this version?':'Rename this branch?',board.versionSource==='planned'?'Переименовать эту версию?':'Переименовать ветку?'):l(board.versionSource==='planned'?'Create a planned version?':'Create a branch?',board.versionSource==='planned'?'Создать плановую версию?':'Создать ветку?')}</h2><label>{l(board.versionSource==='planned'?'Version name':'Branch name',board.versionSource==='planned'?'Название версии':'Название ветки')}<input autoFocus required maxLength={200} value={branchAction.name} onChange={e=>setBranchAction({...branchAction,name:e.target.value})}/></label><p role="alert">{error}</p><footer><button type="button" disabled={busy} onClick={()=>setBranchAction(null)}>{l('Cancel','Отмена')}</button><button className="primary" disabled={busy||!branchAction.name.trim()||(!branchAction.previous&&versionLimitReached)}>{branchAction.previous?l('Rename','Переименовать'):l('Create','Создать')}</button></footer></form></div>}
    {editing&&board&&<div className="modal-backdrop board-sheet-backdrop"><form ref={noteDialog} className="board-dialog board-note-dialog" role="dialog" aria-modal="true" aria-label={l('Note details','Параметры заметки')} onSubmit={e=>{e.preventDefault();const {checklist,...rest}=editing,criteria=(checklist||[]).map(item=>({...item,text:item.text.trim()})).filter(item=>item.text);void save([...board.notes.filter(n=>n.id!==editing.id),{...rest,...(criteria.length?{checklist:criteria}:{})}]);}}>
      <header className="board-sheet-header"><h2>{l('Note','Заметка')}</h2><button type="button" className="icon-button" aria-label={t('Закрыть заметку')} onClick={closeNote}><X size={20}/></button></header>
      {agentAvailable&&<div className="board-sheet-tabs" role="tablist" aria-label={t('Разделы заметки')}>{(['note','agent'] as const).map(tab=><button key={tab} type="button" role="tab" id={'board-note-tab-'+tab} aria-controls="board-note-panel" aria-selected={noteTab===tab} tabIndex={noteTab===tab?0:-1} onClick={()=>setNoteTab(tab)} onKeyDown={e=>{if(e.key==='ArrowLeft'||e.key==='ArrowRight'){e.preventDefault();const next=tab==='note'?'agent':'note';setNoteTab(next);document.getElementById('board-note-tab-'+next)?.focus();}}}>{tab==='note'?t('Заметка'):t('Агент')}{tab==='agent'&&runs.get(board.id+'/'+editing.id)&&<span className={'task-stage-dot task-stage-'+taskDisplayStage(runs.get(board.id+'/'+editing.id)!)} aria-hidden="true"/>}</button>)}</div>}
      <div className="board-sheet-body" id="board-note-panel" role={agentAvailable?'tabpanel':undefined} aria-labelledby={agentAvailable?'board-note-tab-'+noteTab:undefined}>
      {focusTarget?.noteId===editing.id&&focusTarget.message&&<p className="board-notice-context">{focusTarget.message}</p>}
      {noteTab==='note'||!agentAvailable?<><h3>{editing.title}</h3><div className="board-dialog-row"><label>{l('Status','Статус')}<select disabled={!canEdit} value={editing.status} onChange={e=>setEditing({...editing,status:e.target.value as BoardNote['status']})}>{Object.entries(statusLabels).map(([v,label])=><option key={v} value={v}>{label}</option>)}</select></label><label>{l('Priority','Приоритет')}<select disabled={!canEdit} value={editing.priority||'normal'} onChange={e=>setEditing({...editing,priority:e.target.value as BoardNote['priority']})}>{Object.entries(priorityLabels).map(([value,text])=><option key={value} value={value}>{text[ru?1:0]}</option>)}</select></label></div>{versions.length>1&&<label>{t('Версия')}<select disabled={!canEdit} value={editing.branch||''} onChange={e=>{const {column,...slot}=columnSlot(board.notes.filter(n=>n.id!==editing.id),versions,e.target.value,gridStep);setEditing({...editing,...slot});}}>{versions.map(v=><option key={v} value={v}>{v||l('Ideas','Идеи')}</option>)}</select></label>}<BoardChecklist connection={agentAvailable?connection:undefined} cwd={board.root} context={[editing.title,editing.description].filter(Boolean).join('\n\n')} items={editing.checklist} editable={canEdit&&!busy} onChange={checklist=>setEditing(old=>old?.id===editing.id?{...old,checklist}:old)}/><BoardStatusHistory note={editing} labels={statusLabels}/><BoardImages connection={connection} root={board.root} images={editing.images} editable={canEdit&&!busy} onBusy={setBusy} onChange={images=>setEditing(old=>old?.id===editing.id?{...old,images}:old)}/></>
      :<BoardTaskRuns connection={connection} board={board} note={editing} unsaved={!board.notes.some(n=>n.id===editing.id&&JSON.stringify(n)===JSON.stringify(editing))} onNoteStatus={canEdit?suggestion=>applyStatus(editing.id,suggestion):undefined} onChat={target=>{setEditing(null);onChat(target);}}/>}
      {error&&<p role="alert">{error}</p>}
      </div>
      <footer className="board-sheet-footer"><button type="button" onClick={closeNote}>{l('Cancel','Отмена')}</button><button className="primary" disabled={busy||!canEdit||!editing.title.trim()}>{l('Save','Сохранить')}</button></footer></form></div>}
    {discard&&editing&&<DiscardChanges onKeep={()=>setDiscard(false)} onDiscard={()=>{setDiscard(false);setEditing(null);}}/>}
    {taskDetail&&board&&<TaskRunPanel connection={connection} initial={taskDetail} noteStatus={detailNote?.status} onNoteStatus={canEdit&&detailNote?suggestion=>applyStatus(detailNote.id,suggestion):undefined} onClose={()=>{setTaskDetail(null);void loadRuns();}} onChat={(value,draft)=>{const note=board.notes.find(n=>n.id===value.noteId),chat=note&&taskRunChat(connection,board,note,value,ru,draft);setTaskDetail(null);if(chat)onChat(chat);}}/>}
  </section>;
}
