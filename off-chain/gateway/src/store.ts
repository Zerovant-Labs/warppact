import {createHash} from 'node:crypto';
import {closeSync,openSync,readFileSync,readdirSync,rmSync,statSync,writeSync} from 'node:fs';
import {dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';

export type Row = Record<string,any>;
export type Store = {
  /** True when this handle holds the single-serving-instance lock. */
  readonly exclusive:boolean;
  /** Runs synchronous work under BEGIN IMMEDIATE; any throw rolls everything back. */
  tx<T>(work:()=>T):T;
  get(sql:string,...args:any[]):Row|undefined;
  all(sql:string,...args:any[]):Row[];
  run(sql:string,...args:any[]):number;
  close():void;
};

const defaultMigrations=fileURLToPath(new URL('../migrations/',import.meta.url));

function requirePrivateDirectory(path:string):void {
  const stat=statSync(path);
  if((stat.mode&0o077)!==0||stat.uid!==process.getuid!())throw new Error('Gateway data directory must be accessible to its owner only (mode 0700)');
}

/** One serving gateway per database. A lock left by a dead process is reclaimed. */
function acquireInstanceLock(path:string):()=>void {
  const lock=path+'.lock';
  for(let attempt=0;attempt<2;attempt++){
    try{
      const fd=openSync(lock,'wx',0o600);writeSync(fd,String(process.pid));closeSync(fd);
      return ()=>rmSync(lock,{force:true});
    }catch(error:any){
      if(error?.code!=='EEXIST')throw error;
      const pid=Number(readFileSync(lock,'utf8'));
      let alive=true;
      if(Number.isInteger(pid)&&pid>0){try{process.kill(pid,0);}catch(probe:any){alive=probe?.code!=='ESRCH';}}
      if(alive)break;
      rmSync(lock,{force:true});
    }
  }
  throw new Error(`Another gateway instance holds this database (lock file ${lock})`);
}

function migrate(db:DatabaseSync,directory:string):void {
  const files=readdirSync(directory).filter(name=>/^\d{3}-[a-z0-9-]+\.sql$/.test(name)).sort();
  db.exec('BEGIN IMMEDIATE');
  try{
    db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, sha256 TEXT NOT NULL) STRICT');
    const applied=db.prepare('SELECT version,name,sha256 FROM schema_migrations ORDER BY version').all() as Row[];
    if(applied.length>files.length)throw new Error('Database schema is newer than this gateway');
    files.forEach((name,index)=>{
      const version=index+1;
      if(Number(name.slice(0,3))!==version)throw new Error('Migration files must be numbered consecutively');
      const sql=readFileSync(`${directory}/${name}`,'utf8');
      const sha256=createHash('sha256').update(sql).digest('hex');
      const prior=applied[index];
      if(prior){
        if(prior.version!==version||prior.name!==name||prior.sha256!==sha256)throw new Error(`Applied migration was modified: ${name}`);
        return;
      }
      db.exec(sql);
      db.prepare('INSERT INTO schema_migrations(version,name,sha256) VALUES (?,?,?)').run(version,name,sha256);
    });
    db.exec('COMMIT');
  }catch(error){db.exec('ROLLBACK');throw error;}
}

export function openStore(path:string,options:{exclusive?:boolean;migrations?:string}={}):Store {
  requirePrivateDirectory(dirname(path));
  try{closeSync(openSync(path,'ax',0o600));}catch(error:any){if(error?.code!=='EEXIST')throw error;}
  const file=statSync(path);
  if((file.mode&0o077)!==0||file.uid!==process.getuid!())throw new Error('Gateway database must be accessible to its owner only (mode 0600)');
  const release=options.exclusive?acquireInstanceLock(path):()=>{};
  let db:DatabaseSync;
  try{
    db=new DatabaseSync(path);
    // synchronous=FULL makes a committed attempt durable before its bytes are handed to a broadcaster.
    db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON');
    migrate(db,options.migrations??defaultMigrations);
  }catch(error){release();throw error;}
  let inTransaction=false,closed=false;
  return {
    exclusive:options.exclusive===true,
    tx(work){
      if(inTransaction)return work();
      db.exec('BEGIN IMMEDIATE');inTransaction=true;
      try{
        const result=work();
        if(result instanceof Promise)throw new Error('Store transactions must be synchronous');
        db.exec('COMMIT');return result;
      }catch(error){db.exec('ROLLBACK');throw error;}
      finally{inTransaction=false;}
    },
    get(sql,...args){return db.prepare(sql).get(...args) as Row|undefined;},
    all(sql,...args){return db.prepare(sql).all(...args) as Row[];},
    run(sql,...args){return Number(db.prepare(sql).run(...args).changes);},
    close(){if(closed)return;closed=true;db.close();release();},
  };
}
