import { DatabaseSync } from 'node:sqlite';
import { mkdir, cp, readFile, writeFile, rename, rm, readdir, lstat, chmod } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { resolve, join, relative, isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';
import { acquireDataLock } from './data-lock.mjs';

const inside=(parent,child)=>{const rel=relative(parent,child);return rel===''||(!isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('../'));};
async function checkDatabase(path) {
  const db=new DatabaseSync(path,{readOnly:true});
  try {
    if(db.prepare('PRAGMA integrity_check').get().integrity_check!=='ok')throw new Error('Backup database failed its integrity check.');
    for(const table of ['workspaces','documents','accounts'])if(!db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(table))throw new Error('Backup is missing required tables.');
    return db.prepare('SELECT object_key FROM documents').all().map(r=>Buffer.from(r.object_key).toString('hex'));
  }finally{db.close();}
}
async function checkObjects(directory,keys){for(const key of keys){const file=join(directory,key);const stat=await lstat(file);if(!stat.isFile()||stat.isSymbolicLink())throw new Error('A backup document is missing or invalid.');}}
async function privateFiles(directory){await chmod(directory,0o700);for(const entry of await readdir(directory,{withFileTypes:true})){const path=join(directory,entry.name);if(entry.isSymbolicLink())throw new Error('Backup directories cannot contain symbolic links.');if(entry.isDirectory())await privateFiles(path);else await chmod(path,0o600);}}
export async function backupLocal(dataDirectory,destination){
  dataDirectory=resolve(dataDirectory);destination=resolve(destination);
  if(inside(dataDirectory,destination))throw new Error('Save the backup outside the live data directory.');
  const release=acquireDataLock(dataDirectory);let created=false;
  try {
    await mkdir(destination,{mode:0o700});created=true;
    const db=new DatabaseSync(join(dataDirectory,'supplysignal.sqlite'),{readOnly:true});
    try{db.exec("VACUUM INTO '"+join(destination,'supplysignal.sqlite').replaceAll("'","''")+"'");}finally{db.close();}
    await cp(join(dataDirectory,'objects'),join(destination,'objects'),{recursive:true});
    const keys=await checkDatabase(join(destination,'supplysignal.sqlite'));await checkObjects(join(destination,'objects'),keys);
    await writeFile(join(destination,'manifest.json'),JSON.stringify({format:'supplysignal-local-backup',version:1,createdAt:new Date().toISOString(),documents:keys.length},null,2),{mode:0o600});
    await privateFiles(destination);return destination;
  }catch(error){if(created)await rm(destination,{recursive:true,force:true});throw error;}finally{release();}
}
export async function restoreLocal(dataDirectory,source){
  dataDirectory=resolve(dataDirectory);source=resolve(source);
  if(inside(dataDirectory,source)||inside(source,dataDirectory))throw new Error('Backup and live data directories must be separate.');
  const manifest=JSON.parse(await readFile(join(source,'manifest.json'),'utf8'));
  if(manifest.format!=='supplysignal-local-backup'||manifest.version!==1)throw new Error('Unsupported backup format.');
  const keys=await checkDatabase(join(source,'supplysignal.sqlite'));await checkObjects(join(source,'objects'),keys);
  const release=acquireDataLock(dataDirectory),stage=join(dataDirectory,'.restore-stage'),previous=join(dataDirectory,'restore-previous-'+Date.now());
  let staged=false;
  try{
    if(existsSync(stage))throw new Error('A previous restore staging directory exists. Inspect it before restoring again.');
    await mkdir(stage,{mode:0o700});staged=true;await cp(join(source,'supplysignal.sqlite'),join(stage,'supplysignal.sqlite'));await cp(join(source,'objects'),join(stage,'objects'),{recursive:true});await privateFiles(stage);
    const db=new DatabaseSync(join(stage,'supplysignal.sqlite'));
    try{db.exec('DELETE FROM account_sessions; DELETE FROM password_resets; DELETE FROM phone_challenges;');if(db.prepare("SELECT name FROM sqlite_master WHERE name='workspace_invites'").get())db.exec('DELETE FROM workspace_invites');}finally{db.close();}
    await mkdir(previous,{mode:0o700});
    const moved=[];const installed=[];
    try{
      for(const name of ['supplysignal.sqlite','supplysignal.sqlite-wal','supplysignal.sqlite-shm','objects'])if(existsSync(join(dataDirectory,name))){await rename(join(dataDirectory,name),join(previous,name));moved.push(name);}
      for(const name of ['supplysignal.sqlite','objects']){await rename(join(stage,name),join(dataDirectory,name));installed.push(name);}
    }catch(error){for(const name of installed)await rm(join(dataDirectory,name),{recursive:true,force:true});for(const name of moved)await rename(join(previous,name),join(dataDirectory,name));throw error;}
    return {previous};
  }finally{if(staged)await rm(stage,{recursive:true,force:true});release();}
}
if(import.meta.url===pathToFileURL(process.argv[1]||'').href){
  try{
    if(existsSync('.env.local'))process.loadEnvFile('.env.local');
    const data=resolve(process.env.SUPPLYSIGNAL_DATA_DIR||'.local'),action=process.argv[2]||'backup';
    // Also detect servers from versions that did not yet write a data lock.
    const running=await fetch(`http://127.0.0.1:${process.env.PORT||4173}/health`,{signal:AbortSignal.timeout(800)}).then(r=>r.ok).catch(()=>false);
    if(running)throw new Error('Stop the SupplySignal server before backing up or restoring.');
    if(action==='backup'){await mkdir('.backups',{recursive:true,mode:0o700});const target=process.argv[3]||join('.backups',new Date().toISOString().replaceAll(':','-'));console.log('Backup saved:',await backupLocal(data,target));}
    else if(action==='restore'&&process.argv[3])console.log('Restored. Previous data retained at:',(await restoreLocal(data,process.argv[3])).previous);
    else throw new Error('Use npm run backup -- /path/to/new-backup or npm run restore -- /path/to/backup.');
  }catch(error){console.error(error.message);process.exitCode=1;}
}
