import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeOrder, normalizeConfirmation, analyzeOrder, emptyState, applyCommand, parseCSV, exportCSV, DEFAULT_SETTINGS } from '../src/core.mjs';
import { demoState } from '../src/demo.mjs';
const order = () => normalizeOrder({ po_number:'PO-1',line:'10',supplier:'Example supplier',sku:'A-1',quantity:1000,unit_price:8,delivery_date:'2027-03-12' });
const confirmation = overrides => normalizeConfirmation({quantity:800,price:8.6,currency:'USD',unit:'EA',deliveryDate:'2027-03-26',...overrides});
test('identifies the commercial example with exact quantity, date and price differences',()=>{
  const o=order();o.confirmation=confirmation();const a=analyzeOrder(o);
  assert.equal(a.severity,'critical');assert.equal(a.daysLate,14);assert.equal(a.priceDelta,480);
  assert.deepEqual(a.issues.map(i=>i.type),['quantity','delay','price']);assert.equal(a.issues[0].value,200);
});
test('split deliveries sum commitments and count only units arriving late',()=>{
  const o=order();o.confirmation=confirmation({schedule:[{quantity:600,deliveryDate:'2027-03-12'},{quantity:400,deliveryDate:'2027-03-26'}],price:8});
  const a=analyzeOrder(o);assert.equal(o.confirmation.quantity,1000);assert.equal(a.lateQuantity,400);assert.equal(a.daysLate,14);assert.deepEqual(a.issues.map(i=>i.type),['delay']);
});
test('unit mismatches block misleading quantity and price comparisons',()=>{
  const o=order();o.confirmation=confirmation({unit:'CASE',quantity:10,price:800,deliveryDate:'2027-03-12'});const a=analyzeOrder(o);
  assert.deepEqual(a.issues.map(i=>i.type),['review']);assert.equal(a.priceDelta,0);
});
test('currency mismatches block price comparison without suppressing real delays',()=>{
  const o=order();o.confirmation=confirmation({currency:'EUR',quantity:1000});const a=analyzeOrder(o);
  assert.deepEqual(a.issues.map(i=>i.type),['review','delay']);assert.equal(a.priceDelta,0);
});
test('ship dates never become delivery promises',()=>{
  const o=order();o.confirmation=confirmation({deliveryDate:'',shipDate:'2027-03-11',quantity:1000,price:8});const a=analyzeOrder(o);
  assert.equal(a.issues[0].label,'Delivery date needed');assert.equal(a.daysLate,0);assert.equal(a.severity,'high');
});
test('zero confirmed quantity is a cancellation, not a missing value',()=>{
  const o=order();o.confirmation=confirmation({quantity:0,price:8,deliveryDate:'2027-03-12'});assert.equal(analyzeOrder(o).issues[0].value,1000);
});
test('tolerance boundaries are inclusive, and price decreases are not flagged',()=>{
  const o=order();o.confirmation=confirmation({quantity:1000,price:8,deliveryDate:'2027-03-15'});
  assert.equal(analyzeOrder(o,{...DEFAULT_SETTINGS,dayTolerance:3}).issues.length,0);
  o.confirmation.price=7;assert.equal(analyzeOrder(o,{...DEFAULT_SETTINGS,dayTolerance:3}).issues.length,0);
});
test('unit aliases normalize without inventing pack conversions',()=>{
  const o=order();o.confirmation=confirmation({unit:'pcs',quantity:1000,price:8,deliveryDate:'2027-03-12'});assert.equal(analyzeOrder(o).issues.length,0);
});
test('CSV handles BOM, escaped quotes, commas and embedded newlines',()=>{
  const csv='\uFEFFpo_number,line,supplier,sku,quantity,unit_price,delivery_date,description\r\nPO-1,10,"Example, Inc.",A-1,10,8,2027-03-12,"A ""quoted""\ncomponent"\r\n';
  const rows=parseCSV(csv);assert.equal(rows[0].supplier,'Example, Inc.');assert.equal(rows[0].description,'A "quoted"\ncomponent');assert.equal(normalizeOrder(rows[0]).quantity,10);
});
test('rejects malformed CSV, duplicate headers and impossible dates',()=>{
  assert.throws(()=>parseCSV('a,a\n1,2'),/duplicate/);assert.throws(()=>parseCSV('a\n"broken'),/unclosed/);
  assert.throws(()=>normalizeOrder({po_number:'A',line:1,supplier:'S',sku:'X',quantity:1,unit_price:1,delivery_date:'2027-02-30'}),/valid date/);
  assert.throws(()=>confirmation({quantity:-1}),/zero or greater/);assert.throws(()=>confirmation({price:''}),/required/);
});
test('imports are atomic and duplicate PO lines cannot overwrite reviewed data',()=>{
  const state=emptyState();state.orders.push(order());
  const csv='po_number,line,supplier,sku,quantity,unit_price,delivery_date\nPO-2,10,S,A,10,8,2027-03-12\nPO-1,10,Example supplier,A-1,10,8,2027-03-12';
  assert.throws(()=>applyCommand(state,'import',{csv},'buyer'),/already exists/);assert.equal(state.orders.length,1);assert.equal(state.audit.length,0);
});
test('saving a confirmation reopens resolved work and creates an audit event',()=>{
  const state=emptyState();const o=order();o.status='resolved';state.orders.push(o);
  const next=applyCommand(state,'confirmation',{id:o.id,confirmation:confirmation()},'buyer@example.com','2027-01-01T00:00:00Z');
  assert.equal(next.orders[0].status,'open');assert.equal(next.audit[0].actor,'buyer@example.com');assert.equal(next.audit[0].at,'2027-01-01T00:00:00Z');assert.equal(state.orders[0].status,'resolved');
});
test('CSV exports neutralize spreadsheet formula injection',()=>{
  const state=emptyState();const o=order();o.notes='=HYPERLINK("https://example.com")';state.orders.push(o);
  assert.match(exportCSV(state),/"'=HYPERLINK/);
});
test('demo data are explicitly synthetic, internally consistent and reproducible in shape',()=>{
  const state=demoState();assert.equal(state.demo,true);assert.equal(state.orders.length,12);assert.equal(new Set(state.orders.map(o=>o.supplier)).size,4);
  assert.ok(state.orders.filter(o=>o.confirmation).every(o=>o.confirmation.sourceText.startsWith('SYNTHETIC')));
  assert.equal(state.orders.filter(o=>!o.confirmation).length,2);
});
