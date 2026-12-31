import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { createLocalTeam } from '../scripts/local-team.mjs';
import worker from '../dist/server/index.js';
function fixture(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());db.exec(readFileSync('drizzle/0000_workspace.sql','utf8').replaceAll('--> statement-breakpoint',''));db.exec(readFileSync('scripts/accounts.sql','utf8'));
 const users=Object.fromEntries(['owner','buyer','viewer','outsider'].map(id=>[id,{id,email:id+'@example.com',name:id}]));for(const u of Object.values(users))db.prepare('INSERT INTO accounts VALUES (?,?,?,?,?)').run(u.id,u.email,u.name,'unused-test-hash',0);
 const DB={prepare(sql){const statement=db.prepare(sql);let args=[];return{bind(...v){args=v;return this;},async first(){return statement.get(...args)||null;},async all(){return{results:statement.all(...args)};},async run(){return{meta:{changes:statement.run(...args).changes}};}};}};
 let time=1000;const TEAM=createLocalTeam({db,now:()=>time}),env={DB,BUCKET:{},LOCAL_MODE:true,AUTH:{authenticate:r=>users[r.headers.get('test-user')]},TEAM};
 const call=async(user,path,body,method=body?'POST':'GET')=>worker.fetch(new Request('http://127.0.0.1:4173'+path,{method,headers:{'test-user':user,'x-supplysignal':'1','content-type':'application/json'},...(body?{body:JSON.stringify(body)}:{})}),env);
 const join=(id,role)=>{const invite=TEAM.change(users.owner,'invite',{email:users[id].email,role});TEAM.change(users[id],'accept',{token:invite.token});return invite;};
 return{db,users,TEAM,call,join,advance:()=>{time+=8*86400000;}};
}
test('invites bind to named accounts, expire, consume once, and isolate workspaces',async t=>{
 const f=fixture(t),invite=f.TEAM.change(f.users.owner,'invite',{email:f.users.buyer.email,role:'buyer'});
 assert.throws(()=>f.TEAM.change(f.users.viewer,'accept',{token:invite.token}),/another email/);
 f.TEAM.change(f.users.buyer,'accept',{token:invite.token});assert.throws(()=>f.TEAM.change(f.users.buyer,'accept',{token:invite.token}),/expired/);
 await f.call('owner','/api/command',{revision:0,command:'demo',payload:{}});
 const buyer=await(await f.call('buyer','/api/bootstrap')).json();assert.equal(buyer.orders.length,12);assert.equal(buyer.workspace.role,'buyer');
 const other=await(await f.call('outsider','/api/bootstrap')).json();assert.equal(other.orders.length,0);
 const pending=f.TEAM.change(f.users.owner,'invite',{email:f.users.viewer.email,role:'viewer'});f.advance();assert.throws(()=>f.TEAM.change(f.users.viewer,'accept',{token:pending.token}),/expired/);
});
test('server enforces viewer and buyer limits; removal revokes selected workspace access',async t=>{
 const f=fixture(t);f.join('buyer','buyer');f.join('viewer','viewer');await f.call('owner','/api/command',{revision:0,command:'demo',payload:{}});
 const current=await(await f.call('buyer','/api/bootstrap')).json(),id=current.orders[0].id;
 for(const command of ['clear','settings','demo'])assert.equal((await f.call('buyer','/api/command',{revision:1,command,payload:{}})).status,403);
 assert.equal((await f.call('buyer','/api/command',{revision:1,command:'decision',payload:{id,action:'accept',reason:'approved'}})).status,403);
 assert.equal((await f.call('viewer','/api/command',{revision:1,command:'bulk-assign',payload:{ids:[id],owner:'Viewer'}})).status,403);
 assert.equal((await f.call('viewer','/api/documents',{})).status,403);
 assert.equal((await f.call('buyer','/api/command',{revision:1,command:'bulk-assign',payload:{ids:[id],owner:'Buyer'}})).status,200);
 assert.equal((await f.call('owner','/api/command',{revision:1,command:'clear',payload:{}})).status,409);
 assert.throws(()=>f.TEAM.change(f.users.buyer,'invite',{email:'x@example.com',role:'manager'}),/Only managers/);
 f.TEAM.change(f.users.owner,'member',{id:'buyer',role:'remove'});const removed=await(await f.call('buyer','/api/bootstrap')).json();assert.equal(removed.orders.length,0);assert.equal(removed.workspace.id,'buyer');
});

test('requests stay bound to the workspace shown in their tab after another tab switches',async t=>{
 const f=fixture(t);f.join('buyer','buyer');await f.call('owner','/api/command',{revision:0,command:'demo',payload:{}});
 f.TEAM.change(f.users.buyer,'switch',{id:'buyer'});
 const shared=await(await f.call('buyer','/api/bootstrap?workspace=owner')).json();assert.equal(shared.orders.length,12);assert.equal(shared.workspace.role,'buyer');
 assert.equal((await f.call('buyer','/api/command?workspace=owner',{revision:1,command:'clear',payload:{}})).status,403);
 assert.equal((await f.call('outsider','/api/bootstrap?workspace=owner')).status,403);
 const personal=await(await f.call('buyer','/api/bootstrap')).json();assert.equal(personal.orders.length,0);
 f.TEAM.change(f.users.owner,'member',{id:'buyer',role:'remove'});
 assert.equal((await f.call('buyer','/api/bootstrap?workspace=owner')).status,403);
});
