import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import worker from '../dist/server/index.js';
function environment(){
  const db=new DatabaseSync(':memory:');db.exec(readFileSync(new URL('../drizzle/0000_workspace.sql',import.meta.url),'utf8').replaceAll('--> statement-breakpoint',''));
  const DB={prepare(sql){const s=db.prepare(sql);let args=[];return{bind(...v){args=v;return this;},async first(){return s.get(...args)||null;},async all(){return{results:s.all(...args)};},async run(){const r=s.run(...args);return{meta:{changes:Number(r.changes)}};}};}};
  const objects=new Map();const BUCKET={async put(k,v){objects.set(k,v);},async get(k){const b=objects.get(k);return b?{body:b,arrayBuffer:async()=>b.buffer.slice(b.byteOffset,b.byteOffset+b.byteLength)}:null;},async delete(k){objects.delete(k);}};
  return{DB,BUCKET,db,objects};
}
function req(path,owner='alice',body,extra={}){
  const headers=new Headers(extra.headers);if(owner)headers.set('oai-authenticated-user-id',owner);headers.set('oai-authenticated-user-email',`${owner}@example.com`);
  if(body){headers.set('x-supplysignal','1');headers.set('content-type','application/json');}
  return new Request('https://supplysignal.example'+path,{method:body?'POST':'GET',...extra,headers,...(body?{body:JSON.stringify(body)}:{})});
}
const post=(env,owner,revision,command,payload={})=>worker.fetch(req('/api/command',owner,{revision,command,payload}),env);
test('serves application assets and rejects unauthenticated workspace access',async()=>{
  const env=environment();const home=await worker.fetch(req('/'),env);assert.equal(home.status,200);assert.match(await home.text(),/SupplySignal/);
  const script=await worker.fetch(req('/app.js'),env);assert.equal(script.status,200);assert.match(script.headers.get('content-type'),/javascript/);
  const noAuth=await worker.fetch(req('/api/bootstrap',null),env);assert.equal(noAuth.status,401);
  const hosted=await worker.fetch(req('/api/auth/session',null),env);assert.deepEqual(await hosted.json(),{mode:'hosted'});
  const localSignup=await worker.fetch(req('/api/auth/register',null,{email:'test@example.com',password:'long demo password',name:'Test'}),env);assert.equal(localSignup.status,503);
  env.db.close();
});
test('full workflow persists imports, confirmation, resolution, audit and CSV export',async()=>{
  const env=environment();let data=await(await worker.fetch(req('/api/bootstrap'),env)).json();assert.equal(data.state.orders.length,0);
  const csv='po_number,line,supplier,sku,quantity,unit_price,delivery_date\nPO-1,10,Supplier,A-1,1000,8,2027-03-12';
  data=await(await post(env,'alice',0,'import',{csv})).json();assert.equal(data.revision,1);
  data=await(await post(env,'alice',1,'confirmation',{id:'PO-1::10',confirmation:{quantity:800,price:8.6,currency:'USD',unit:'EA',deliveryDate:'2027-03-26'}})).json();assert.equal(data.orders[0].analysis.issues.length,3);
  data=await(await post(env,'alice',2,'update',{id:'PO-1::10',status:'resolved',owner:'Cal',notes:'Confirmed revised schedule.'})).json();assert.equal(data.state.audit.length,3);
  const restored=await(await worker.fetch(req('/api/bootstrap'),env)).json();assert.equal(restored.state.orders[0].status,'resolved');assert.equal(restored.revision,3);
  const exported=await worker.fetch(req('/api/export'),env);assert.match(await exported.text(),/Confirmed revised schedule/);
  env.db.close();
});
test('workspace ownership isolates data and rejects stale writes',async()=>{
  const env=environment();await post(env,'alice',0,'demo');
  const bob=await(await worker.fetch(req('/api/bootstrap','bob'),env)).json();assert.equal(bob.state.orders.length,0);
  const stale=await post(env,'alice',0,'clear');assert.equal(stale.status,409);
  const alice=await(await worker.fetch(req('/api/bootstrap','alice'),env)).json();assert.equal(alice.state.orders.length,12);env.db.close();
});
test('cross-origin writes and missing request headers are rejected',async()=>{
  const env=environment();const cross=req('/api/command','alice',{revision:0,command:'demo',payload:{}},{headers:{origin:'https://attacker.example'}});assert.equal((await worker.fetch(cross,env)).status,403);
  const missing=req('/api/command','alice',{revision:0,command:'demo',payload:{}});missing.headers.delete('x-supplysignal');assert.equal((await worker.fetch(missing,env)).status,403);env.db.close();
});
test('source uploads are private, MIME checked, and protected after attachment',async()=>{
  const env=environment();await post(env,'alice',0,'demo');
  const upload=new FormData();upload.append('file',new File(['Supplier confirmation'],'confirmation.txt',{type:'text/plain'}));
  const request=req('/api/documents','alice',undefined,{method:'POST',body:upload,headers:{'x-supplysignal':'1'}});
  const saved=await worker.fetch(request,env);assert.equal(saved.status,201);const doc=await saved.json();
  assert.equal((await worker.fetch(req('/api/documents/'+doc.id,'bob'),env)).status,404);
  assert.equal(await(await worker.fetch(req('/api/documents/'+doc.id,'alice'),env)).text(),'Supplier confirmation');
  const alice=await(await worker.fetch(req('/api/bootstrap','alice'),env)).json();const o=alice.state.orders[0];
  const attached=await post(env,'alice',1,'confirmation',{id:o.id,confirmation:{...o.confirmation,sourceId:doc.id}});assert.equal(attached.status,200);
  const del=req('/api/documents/'+doc.id,'alice',undefined,{method:'DELETE',headers:{'x-supplysignal':'1'}});assert.equal((await worker.fetch(del,env)).status,400);
  const invalid=new FormData();invalid.append('file',new File(['not a PDF'],'fake.pdf',{type:'application/pdf'}));
  assert.equal((await worker.fetch(req('/api/documents','alice',undefined,{method:'POST',body:invalid,headers:{'x-supplysignal':'1'}}),env)).status,400);env.db.close();
});
test('AI is explicitly unavailable until a service is configured',async()=>{
  const env=environment();const data=await(await worker.fetch(req('/api/bootstrap'),env)).json();assert.equal(data.capabilities.extraction,false);
  const response=await worker.fetch(req('/api/extract','alice',{id:'missing'}),env);assert.equal(response.status,503);assert.match((await response.json()).error,/not connected/);env.db.close();
});
