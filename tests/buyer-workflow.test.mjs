import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyState, applyCommand, normalizeOrder, normalizeConfirmation, previewImport, receiptSummary, workMatches, documentReferenced } from '../src/core.mjs';
const csv=(quantity=10,price=5)=>`po_number,line,supplier,sku,quantity,unit_price,delivery_date\nP1,1,Acme,A,${quantity},${price},2026-12-20`;
const initial=()=>applyCommand(emptyState(),'import',{csv:csv()},'buyer');
const propose=s=>applyCommand(s,'confirmation',{id:'P1::1',confirmation:{quantity:8,price:6,deliveryDate:'2026-12-22',unit:'EA',currency:'USD',sourceId:'evidence'}},'buyer');
test('refresh preview distinguishes changes and preserves reviewed work and original baseline',()=>{
  let s=propose(initial());s.orders[0].notes='Keep this';s.orders[0].owner='assigned@example.com';s.orders[0].status='resolved';
  const p=previewImport(s,csv(12));assert.deepEqual(p.counts,{new:0,changed:1,unchanged:0});assert.deepEqual(p.lines[0].changed,['quantity']);
  const next=applyCommand(s,'import',{csv:csv(12),mode:'refresh'},'buyer');const o=next.orders[0];
  assert.equal(o.quantity,12);assert.equal(o.originalPO.quantity,10);assert.equal(o.confirmation.quantity,8);assert.equal(o.notes,'Keep this');assert.equal(o.owner,'assigned@example.com');assert.equal(o.status,'open');
  const again=applyCommand(next,'import',{csv:csv(14),mode:'refresh'},'buyer');assert.equal(again.orders[0].originalPO.quantity,10);assert.equal(again.orders[0].poHistory.length,2);assert.equal(s.orders[0].quantity,10);
  assert.deepEqual(previewImport(again,csv(14)).counts,{new:0,changed:0,unchanged:1});
});
test('mapped imports and templates persist, duplicate rows and identity changes fail atomically',()=>{
  const mapping={po_number:'order',line:'position',supplier:'vendor',sku:'part',quantity:'qty',unit_price:'price',delivery_date:'due'};
  const incoming='Order,Position,Vendor,Part,Qty,Price,Due\nP1,1,Acme,A,10,5,2026-12-20';
  let s=applyCommand(emptyState(),'import',{csv:incoming,mapping,mode:'refresh'},'buyer');assert.equal(s.orders[0].id,'P1::1');
  s=applyCommand(s,'import-template',{name:'ERP export',mapping},'buyer');assert.equal(s.importTemplates[0].mapping.po_number,'order');
  assert.throws(()=>applyCommand(s,'import',{csv:csv().replace('Acme','Other'),mode:'refresh'},'buyer'),/identity change/);
  assert.throws(()=>previewImport(s,csv()+'\nP1,1,Acme,A,10,5,2026-12-20'),/Duplicate/);assert.equal(s.orders.length,1);
});
test('decisions retain accepted commitment separately from current proposals and history',()=>{
  let s=propose(initial());s=applyCommand(s,'decision',{id:'P1::1',action:'accept',reason:'Production approved revised quantity'},'manager','2026-12-21T12:00:00Z');
  assert.equal(s.orders[0].quantity,10);assert.equal(s.orders[0].acceptedCommitment.quantity,8);assert.equal(s.orders[0].status,'resolved');
  s=applyCommand(s,'confirmation',{id:'P1::1',confirmation:{quantity:9,price:6,deliveryDate:'2026-12-23'}},'buyer');assert.equal(s.orders[0].acceptedCommitment.quantity,8);assert.equal(s.orders[0].status,'open');assert.equal(s.orders[0].confirmationHistory.length,1);assert.ok(documentReferenced(s,'evidence'));
  assert.throws(()=>applyCommand(s,'decision',{id:'P1::1',action:'close',reason:''},'buyer'),/reason/);
});
test('follow-ups, correspondence and daily views are deterministic',()=>{
  let s=initial();s=applyCommand(s,'update',{id:'P1::1',owner:'buyer@example.com',status:'open',notes:'',nextAction:'Confirm quantity',followUpDate:'2026-12-20'},'buyer');
  const o=s.orders[0],user={email:'buyer@example.com'};
  assert.ok(workMatches(o,'mine',user,'2026-12-21'));assert.ok(workMatches(o,'overdue',user,'2026-12-21'));assert.ok(workMatches(o,'unconfirmed',user,'2026-12-21'));assert.equal(workMatches(o,'mine',{},'2026-12-21'),false);
  s=applyCommand(s,'correspondence',{id:o.id,kind:'draft',body:'Please confirm',occurredOn:'2026-12-21'},'buyer','2026-12-21T12:00:00Z');assert.equal(s.orders[0].lastContact,undefined);
  s=applyCommand(s,'correspondence',{id:o.id,kind:'sent',body:'Please confirm',occurredOn:'2026-12-21'},'buyer','2026-12-21T12:00:00Z');assert.equal(s.orders[0].status,'waiting_supplier');assert.equal(s.orders[0].lastContact,'2026-12-21');assert.ok(workMatches(s.orders[0],'waiting',user));
  s=applyCommand(s,'correspondence',{id:o.id,kind:'reply',body:'Confirmed',occurredOn:'2026-12-21'},'buyer','2026-12-21T12:00:00Z');assert.equal(s.orders[0].status,'in_review');
});
test('partial receipts use accepted quantities, retain evidence and support corrections',()=>{
  let s=propose(initial());s=applyCommand(s,'decision',{id:'P1::1',action:'accept',reason:'Agreed'},'manager');
  s=applyCommand(s,'receipt',{id:'P1::1',quantity:3,receivedDate:'2026-12-20',sourceId:'packing-slip'},'receiver','2026-12-21T12:00:00Z');
  assert.equal(receiptSummary(s.orders[0]).outstanding,5);assert.ok(documentReferenced(s,'packing-slip'));
  assert.throws(()=>applyCommand(s,'receipt',{id:'P1::1',quantity:6,receivedDate:'2026-12-20'},'receiver'),/exceeds/);
  assert.throws(()=>applyCommand(s,'receipt',{id:'P1::1',quantity:1,receivedDate:'2026-12-22'},'receiver','2026-12-21T12:00:00Z'),/future/);
  s=applyCommand(s,'receipt',{id:'P1::1',quantity:5,receivedDate:'2026-12-23'},'receiver','2026-12-24T12:00:00Z');assert.deepEqual(receiptSummary(s.orders[0]),{received:8,outstanding:0,late:5,complete:true,onTimeQuantity:3});
  s=applyCommand(s,'void-receipt',{id:'P1::1',receiptId:s.orders[0].receipts[1].id,reason:'Duplicate receipt'},'receiver');assert.equal(receiptSummary(s.orders[0]).received,3);assert.equal(s.orders[0].receipts.length,2);
});
test('bulk assignment is atomic and audit history is never silently truncated',()=>{
  const s=initial();s.audit=Array.from({length:1001},(_,i)=>({id:String(i),message:'Earlier event'}));
  assert.throws(()=>applyCommand(s,'bulk-assign',{ids:['P1::1','missing'],owner:'Buyer'},'manager'),/not found/);assert.equal(s.orders[0].owner,'');
  const next=applyCommand(s,'bulk-assign',{ids:['P1::1'],owner:'Buyer'},'manager');assert.equal(next.audit.length,1002);
});

test('refresh preserves optional fields omitted by an ERP export',()=>{
  const s=initial();s.orders[0].description='Keep original description';s.orders[0].currency='EUR';
  const refreshed=applyCommand(s,'import',{csv:csv(12),mode:'refresh'},'buyer');
  assert.equal(refreshed.orders[0].description,'Keep original description');assert.equal(refreshed.orders[0].currency,'EUR');
});
