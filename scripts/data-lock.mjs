import { mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
export function acquireDataLock(directory) {
  mkdirSync(directory,{recursive:true,mode:0o700});
  const lock=join(directory,'.runtime-lock');
  try { mkdirSync(lock,{mode:0o700}); }
  catch(error) {
    if(error.code!=='EEXIST')throw error;
    let owner;try{owner=JSON.parse(readFileSync(join(lock,'owner.json'),'utf8'));}catch{throw new Error('Workspace lock is incomplete. Close SupplySignal and inspect .runtime-lock before retrying.');}
    let active=true;try{process.kill(owner.pid,0);}catch(e){if(e.code==='ESRCH')active=false;}
    if(active)throw new Error('Stop the SupplySignal server before backing up or restoring this workspace.');
    rmSync(lock,{recursive:true});mkdirSync(lock,{mode:0o700});
  }
  writeFileSync(join(lock,'owner.json'),JSON.stringify({pid:process.pid}),{mode:0o600});
  return ()=>rmSync(lock,{recursive:true,force:true});
}
