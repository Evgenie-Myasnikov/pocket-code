import type {DatabaseSync} from 'node:sqlite';
import {createRequire} from 'node:module';
import {existsSync,mkdirSync} from 'node:fs';
import path from 'node:path';
import type {JobView} from './types.js';

const requireBuiltin=createRequire(import.meta.url);

type Run=Pick<JobView,'id'|'provider'|'sessionId'|'account'|'cwd'>;
export type ProviderEventRow={seq:number;at:number;kind:string;detail:string};
export type ProviderEventPage={rows:ProviderEventRow[];previous:number|null};
export type EventSink=(job:Run,kind:string,detail?:unknown)=>void;
type Pending={job:Run;at:number;kind:string;detail:string};

// Only protocol labels and explicitly selected status or progress fields enter this private index.
// Prompts, response bodies, tool arguments, credentials and reasoning payloads stay out.
const label=(v:unknown)=>typeof v==='string'?v.replace(/[\u0000-\u001f\u007f]/g,' ').slice(0,160):'';
export function eventLabel(...parts:unknown[]){return parts.map(label).filter(Boolean).join(' · ');}
const folder=(cwd:string)=>process.platform==='win32'?path.resolve(cwd).toLowerCase():path.resolve(cwd);

export class ProviderEvents{
  private db?:DatabaseSync;
  private pending:Pending[]=[];
  private timer?:NodeJS.Timeout;
  private closed=false;
  private writeError=false;
  constructor(private file:string){}
  private database(){
    if(this.db)return this.db;
    mkdirSync(path.dirname(this.file),{recursive:true});
    const {DatabaseSync}=requireBuiltin('node:sqlite') as typeof import('node:sqlite');
    const db=new DatabaseSync(this.file);
    try{
      db.exec(`PRAGMA journal_mode=WAL;
        CREATE TABLE IF NOT EXISTS runs(provider TEXT,job TEXT,account TEXT,cwd TEXT,session TEXT,
          PRIMARY KEY(provider,job));
        CREATE INDEX IF NOT EXISTS chat_runs ON runs(provider,account,cwd,session);
        CREATE TABLE IF NOT EXISTS events(seq INTEGER PRIMARY KEY AUTOINCREMENT,provider TEXT,job TEXT,at INTEGER,kind TEXT,detail TEXT);
        CREATE INDEX IF NOT EXISTS run_events ON events(provider,job,seq);`);
    }catch(error){db.close();throw error;}
    this.db=db;return db;
  }
  private release(){this.db?.close();this.db=undefined;}
  record:EventSink=(job,kind,detail)=>{
    if(this.closed||!kind)return;
    this.pending.push({job,at:Date.now(),kind:label(kind),detail:label(detail)});
    if(!this.writeError&&this.pending.length>=256)this.flush();
    else if(!this.timer){this.timer=setTimeout(()=>this.flush(),150);this.timer.unref();}
  };
  flush(){
    clearTimeout(this.timer);this.timer=undefined;
    if(!this.pending.length)return;
    const batch=this.pending.splice(0);
    try{
      const db=this.database();
      const run=db.prepare('INSERT INTO runs VALUES(?,?,?,?,?) ON CONFLICT(provider,job) DO UPDATE SET session=coalesce(excluded.session,runs.session)');
      const event=db.prepare('INSERT INTO events(provider,job,at,kind,detail) VALUES(?,?,?,?,?)');
      db.exec('BEGIN');
      try{
        const linked=new Set<Run>();
        for(const row of batch){
          const job=row.job,provider=job.provider||'claude';
          if(!linked.has(job)){run.run(provider,job.id,job.account||'',folder(job.cwd),job.sessionId||null);linked.add(job);}
          event.run(provider,job.id,row.at,row.kind,row.detail);
        }
        db.exec('COMMIT');this.writeError=false;
      }catch(error){db.exec('ROLLBACK');throw error;}
    }catch{
      // Retry transient write failures without letting a full disk exhaust the host's memory.
      this.writeError=true;
      const lost=new Map<string,Pending>();
      for(const row of batch.slice(0,-4096)){
        const key=JSON.stringify([row.job.provider,row.job.id]);
        const previous=lost.get(key);
        const count=Number(previous?.detail||0)+(row.kind==='pocket.history_gap'?Number(row.detail):1);
        lost.set(key,{job:row.job,at:previous?.at??row.at,kind:'pocket.history_gap',detail:String(count)});
      }
      this.pending=[...lost.values(),...batch.slice(-4096)];
    }finally{this.release();}
  }
  link(job:Run){
    this.flush();
    if(!job.sessionId||this.closed||!existsSync(this.file))return;
    try{this.database().prepare('UPDATE runs SET session=? WHERE provider=? AND job=? AND session IS NOT ?')
      .run(job.sessionId,job.provider||'claude',job.id,job.sessionId);}
    catch{this.writeError=true;}finally{this.release();}
  }
  page(scope:{provider:string;account?:string;cwd:string;session?:string;job?:string},before?:number):ProviderEventPage{
    this.flush();
    if(this.writeError)throw new Error('Provider event history could not be saved.');
    if(!this.db&&!existsSync(this.file))return {rows:[],previous:null};
    const filter=scope.session?'r.session=?':'r.job=?';
    try{
      const rows=this.database().prepare(`SELECT e.seq,e.at,e.kind,e.detail FROM runs r JOIN events e
        ON r.provider=e.provider AND r.job=e.job WHERE r.provider=? AND r.account=? AND r.cwd=? AND ${filter}
        AND e.seq<? ORDER BY e.seq DESC LIMIT 51`).all(scope.provider,scope.account||'',folder(scope.cwd),scope.session||scope.job||'',before??Number.MAX_SAFE_INTEGER) as ProviderEventRow[];
      const more=rows.length>50;if(more)rows.pop();
      rows.reverse();return {rows,previous:more?rows[0].seq:null};
    }finally{this.release();}
  }
  forget(provider:string,session:string){
    this.flush();if(!this.db&&!existsSync(this.file))return;
    const db=this.database();db.exec('BEGIN');
    try{
      db.prepare('DELETE FROM events WHERE provider=? AND job IN (SELECT job FROM runs WHERE provider=? AND session=?)').run(provider,provider,session);
      db.prepare('DELETE FROM runs WHERE provider=? AND session=?').run(provider,session);
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');throw error;}finally{this.release();}
  }
  close(){this.closed=true;this.flush();this.db?.close();this.db=undefined;}
}
