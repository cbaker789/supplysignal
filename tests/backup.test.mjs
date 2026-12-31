import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { backupLocal, restoreLocal } from '../scripts/backup.mjs';
import { acquireDataLock } from '../scripts/data-lock.mjs';
test('full backup and restore preserves workspace, accounts, documents and revokes sessions',async t=>{
 const root=await mkdtemp(join(tmpdir(),'supplysignal-backup-'));t.after(()=>rm(root,{recursive:true,force:true}));const data=join(root,'data'),backup=join(root,'backup');await mkdir(join(data,'objects'),{recursive:true});
 const db=new DatabaseSync(join(data,'supplysignal.sqlite'));db.exec(readFileSync('drizzle/0000_workspace.sql','utf8').replaceAll('--> statement-breakpoint',''));db.exec(readFileSync('scripts/accounts.sql','utf8'));db.prepare('INSERT INTO accounts VALUES (?,?,?,?,?)').run('owner','owner@example.com','Owner','test-hash',1);db.prepare('INSERT INTO workspaces VALUES (?,?,?,?)').run('owner',JSON.stringify({orders:[{id:'P1::1'}]}),4,'today');db.prepare('INSERT INTO account_sessions VALUES (?,?,?)').run('test-session','owner',999999);
 db.prepare('INSERT INTO documents VALUES (?,?,?,?,?,?,?)').run('doc','owner','source.txt','text/plain',8,'owner/doc','today');db.close();const object=Buffer.from('owner/doc').toString('hex');await writeFile(join(data,'objects',object),'evidence');
 const release=acquireDataLock(data);await assert.rejects(()=>backupLocal(data,backup),/Stop/);release();
 await backupLocal(data,backup);const edit=new DatabaseSync(join(data,'supplysignal.sqlite'));edit.exec('DELETE FROM workspaces');edit.close();await writeFile(join(data,'objects',object),'changed');
 const restored=await restoreLocal(data,backup);const result=new DatabaseSync(join(data,'supplysignal.sqlite'));assert.equal(result.prepare('SELECT revision FROM workspaces').get().revision,4);assert.equal(result.prepare('SELECT count(*) AS n FROM account_sessions').get().n,0);assert.equal(result.prepare('SELECT count(*) AS n FROM accounts').get().n,1);result.close();assert.equal(await readFile(join(data,'objects',object),'utf8'),'evidence');assert.equal(await readFile(join(restored.previous,'objects',object),'utf8'),'changed');
 await rm(join(backup,'objects',object));await assert.rejects(()=>restoreLocal(data,backup));assert.equal(await readFile(join(data,'objects',object),'utf8'),'evidence');
});
