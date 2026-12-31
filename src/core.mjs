export class AppError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}
export const DEFAULT_SETTINGS = Object.freeze({ priceTolerance: 2, dayTolerance: 0, quantityTolerance: 0 });
const validStatuses = new Set(['open', 'in_review', 'waiting_supplier', 'escalated', 'resolved']);
export function text(value, max = 200) { return String(value ?? '').trim().slice(0, max); }
export function date(value, required = true) {
  if (!value && !required) return '';
  const s = text(value, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || !Number.isFinite(Date.parse(s + 'T00:00:00Z')) || new Date(s + 'T00:00:00Z').toISOString().slice(0, 10) !== s) throw new AppError('Use a valid date in YYYY-MM-DD format.');
  return s;
}
export function number(value, name, { positive = false, optional = false } = {}) {
  if ((value === '' || value === null || value === undefined) && optional) return null;
  if (value === '' || value === null || value === undefined || typeof value === 'boolean') throw new AppError(`${name} is required.`);
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > 1e10 || (positive && n === 0)) throw new AppError(`${name} must be ${positive ? 'greater than zero' : 'zero or greater'} and within the supported range.`);
  return n;
}
export function unit(value) {
  const s = text(value || 'EA', 20).toUpperCase();
  return ['EACH', 'PCS', 'PC', 'UNIT', 'UNITS'].includes(s) ? 'EA' : s;
}
export function currency(value) {
  const s = text(value || 'USD', 3).toUpperCase();
  if (!/^[A-Z]{3}$/.test(s)) throw new AppError('Currency must be a three-letter code.');
  try { new Intl.NumberFormat('en', { style: 'currency', currency: s }).format(0); } catch { throw new AppError('Unsupported currency.'); }
  return s;
}
export function emptyState() { return { orders: [], audit: [], settings: { ...DEFAULT_SETTINGS }, demo: false }; }
export function parseCSV(input, mapping = null, requireColumns = true) {
  if (typeof input !== 'string' || input.length > 1e6) throw new AppError('CSV must be smaller than 1 MB.');
  const rows = []; let row = [], cell = '', quoted = false;
  input = input.replace(/^\uFEFF/, '');
  for (let i = 0; i < input.length; i++) {
    const c = input[i];
    if (c === '"') {
      if (quoted && input[i + 1] === '"') { cell += '"'; i++; }
      else if (!quoted && cell !== '') throw new AppError('Malformed CSV quotation.');
      else quoted = !quoted;
    } else if (c === ',' && !quoted) { row.push(cell.trim()); cell = ''; }
    else if ((c === '\n' || c === '\r') && !quoted) {
      if (c === '\r' && input[i + 1] === '\n') i++;
      row.push(cell.trim()); if (row.some(Boolean)) rows.push(row); row = []; cell = '';
    } else cell += c;
  }
  if (quoted) throw new AppError('CSV contains an unclosed quoted field.');
  row.push(cell.trim()); if (row.some(Boolean)) rows.push(row);
  if (rows.length < 2) throw new AppError('CSV needs a header and at least one order line.');
  if (rows.length > 2001) throw new AppError('Import up to 2,000 lines at a time.');
  const headers = rows.shift().map(h => h.toLowerCase().replace(/[ -]+/g, '_'));
  if (new Set(headers).size !== headers.length) throw new AppError('CSV contains duplicate column names.');
  const required = ['po_number', 'line', 'supplier', 'sku', 'quantity', 'unit_price', 'delivery_date'];
  const mappedHeaders = mapping ? Object.keys(mapping).filter(k => mapping[k]) : headers;
  for (const h of requireColumns ? required : []) if (!mappedHeaders.includes(h)) throw new AppError(`Missing CSV column: ${h}.`);
  return rows.map((r, i) => {
    if (r.length !== headers.length) throw new AppError(`CSV row ${i + 2} has ${r.length} columns; expected ${headers.length}.`);
    const raw = Object.fromEntries(headers.map((h, j) => [h, r[j]]));
    if (!mapping) return raw;
    return Object.fromEntries(Object.entries(mapping).filter(([k,v]) => v).map(([k,v]) => { if (!headers.includes(v)) throw new AppError(`Mapped column not found: ${v}.`); return [k, raw[v]]; }));
  });
}
export function normalizeOrder(r) {
  const po = text(r.po_number, 60), line = text(r.line, 30), supplier = text(r.supplier), sku = text(r.sku, 100);
  if (!po || !line || !supplier || !sku) throw new AppError('PO number, line, supplier and SKU are required.');
  return {
    id: `${po}::${line}`, po, line, supplier, sku, description: text(r.description, 300),
    quantity: number(r.quantity, 'Quantity', { positive: true }), price: number(r.unit_price, 'Unit price'),
    currency: currency(r.currency), unit: unit(r.unit), requestedDate: date(r.delivery_date),
    owner: text(r.owner, 100), status: 'open', confirmation: null, notes: '',
  };
}
export function normalizeConfirmation(c) {
  if (!c || typeof c !== 'object') throw new AppError('Confirmation details are required.');
  let schedule = [];
  if (c.schedule !== undefined && !Array.isArray(c.schedule)) throw new AppError('Delivery schedule must be a list.');
  if ((c.schedule?.length || 0) > 20) throw new AppError('A line can contain up to 20 deliveries.');
  if (c.schedule?.length) schedule = c.schedule.map(s => ({ quantity: number(s.quantity, 'Delivery quantity', { positive: true }), deliveryDate: date(s.deliveryDate) }));
  return {
    quantity: schedule.length ? number(schedule.reduce((s, d) => s + d.quantity, 0), 'Total scheduled quantity') : number(c.quantity, 'Confirmed quantity'),
    price: number(c.price, 'Confirmed unit price'), currency: currency(c.currency), unit: unit(c.unit),
    deliveryDate: schedule.length ? schedule.map(s => s.deliveryDate).sort().at(-1) : date(c.deliveryDate, false),
    shipDate: date(c.shipDate, false), schedule,
    sourceId: text(c.sourceId, 100), sourceName: text(c.sourceName || 'Manual confirmation', 200),
    sourceText: text(c.sourceText, 3000), verifiedAt: new Date().toISOString(),
  };
}
export function analyzeOrder(o, settings = DEFAULT_SETTINGS) {
  const c = o.confirmation; const issues = [];
  let priceDelta = 0, lateQuantity = 0;
  if (!c) return { issues: [], severity: 'awaiting', priceDelta: 0, lateQuantity: 0, daysLate: 0 };
  const sameUnit = unit(o.unit) === unit(c.unit), sameCurrency = o.currency === c.currency;
  if (!sameUnit) issues.push({ type: 'review', label: 'Unit mismatch', detail: `${o.unit} ordered · ${c.unit} confirmed. Confirm conversion before comparing quantities or prices.` });
  if (!sameCurrency) issues.push({ type: 'review', label: 'Currency mismatch', detail: `${o.currency} ordered · ${c.currency} confirmed. No currency conversion applied.` });
  if (sameUnit) {
    const short = o.quantity - c.quantity;
    if (Math.abs(short) > settings.quantityTolerance) issues.push({ type: 'quantity', label: short > 0 ? 'Quantity shortfall' : 'Excess quantity', detail: `${Math.abs(short).toLocaleString()} ${o.unit} ${short > 0 ? 'fewer' : 'more'} than ordered.`, value: short });
  }
  const daysLate = c.deliveryDate ? Math.round((Date.parse(c.deliveryDate) - Date.parse(o.requestedDate)) / 86400000) : 0;
  if (!c.deliveryDate) issues.push({ type: 'review', label: 'Delivery date needed', detail: c.shipDate ? `Ship date ${c.shipDate} is not a delivery commitment.` : 'Supplier has not provided a confirmed delivery date.' });
  else if (daysLate > settings.dayTolerance) {
    lateQuantity = c.schedule.length ? c.schedule.filter(s => Date.parse(s.deliveryDate) > Date.parse(o.requestedDate) + settings.dayTolerance * 86400000).reduce((s, d) => s + d.quantity, 0) : c.quantity;
    issues.push({ type: 'delay', label: 'Delivery delayed', detail: `${daysLate} days late${c.schedule.length ? ` · ${lateQuantity.toLocaleString()} ${c.unit} scheduled late` : ''}.`, value: daysLate });
  }
  if (sameUnit && sameCurrency) {
    const pct = o.price === 0 ? (c.price > 0 ? Infinity : 0) : (c.price - o.price) / o.price * 100;
    if (pct > settings.priceTolerance) {
      priceDelta = Math.round((c.price - o.price) * Math.min(c.quantity, o.quantity) * 100) / 100;
      issues.push({ type: 'price', label: 'Price increase', detail: `${Number.isFinite(pct) ? pct.toFixed(1) + '%' : 'New charge'} above PO price.`, value: pct });
    }
  }
  const critical = issues.some(i => (i.type === 'quantity' && i.value > 0) || (i.type === 'delay' && i.value >= 7));
  return { issues, severity: !issues.length ? 'clear' : critical ? 'critical' : issues.some(i => i.type === 'review' || (i.type === 'price' && i.value >= 5)) ? 'high' : 'medium', priceDelta, lateQuantity, daysLate };
}
export function analyzeAll(state) { return state.orders.map(o => ({ ...o, analysis: analyzeOrder(o, state.settings) })); }
export function applyCommand(current, command, p, actor, now = new Date().toISOString()) {
  const state = structuredClone(current); let message = '', subject = '';
  if (!p || typeof p !== 'object' || Array.isArray(p)) throw new AppError('Invalid command payload.');
  if (command === 'import') {
    const preview = previewImport(state, p.csv, p.mapping);
    if (p.mode !== 'refresh' && preview.lines.some(l => l.kind !== 'new')) throw new AppError('A PO line already exists. Choose refresh mode to preserve reviewed data while updating PO fields.');
    if (state.orders.length + preview.counts.new > 5000) throw new AppError('This pilot workspace supports up to 5,000 order lines.');
    for (const entry of preview.lines) {
      if (entry.kind === 'new') state.orders.push(entry.order);
      else if (entry.kind === 'changed') {
        const old = state.orders.find(o => o.id === entry.order.id);
        old.originalPO ||= poSnapshot(old);
        old.poHistory ||= [];
        old.poHistory.push({ at: now, actor, before: poSnapshot(old), changed: entry.changed });
        Object.assign(old, poSnapshot(entry.order));
        // Ownership and buyer decisions are not ERP fields. Re-review changed commitments.
        old.status = 'open';
      }
    }
    message = `Imported ${preview.counts.new} new, updated ${preview.counts.changed}, unchanged ${preview.counts.unchanged} purchase-order lines`; subject = 'CSV import';
  } else if (command === 'import-template') {
    const name = text(p.name, 80); if (!name) throw new AppError('Name this import template.');
    const mapping = Object.fromEntries(IMPORT_COLUMNS.map(k => [k, text(p.mapping?.[k], 120)]));
    for (const k of IMPORT_COLUMNS.slice(0, 7)) if (!mapping[k]) throw new AppError(`Map ${k} first.`);
    state.importTemplates ||= [];
    state.importTemplates = state.importTemplates.filter(t => t.name !== name);
    if (state.importTemplates.length >= 20) throw new AppError('Up to 20 import templates per workspace.');
    state.importTemplates.push({ name, mapping }); message = 'Saved import template'; subject = name;
  } else if (command === 'confirmation') {
    const order = state.orders.find(o => o.id === p.id); if (!order) throw new AppError('Order line not found.', 404);
    order.confirmationHistory ||= [];
    if (order.confirmation) order.confirmationHistory.push(structuredClone(order.confirmation));
    order.confirmation = normalizeConfirmation(p.confirmation); order.status = 'open';
    message = 'Reviewed and saved supplier confirmation'; subject = `${order.po} · ${order.sku}`;
  } else if (command === 'update') {
    const order = state.orders.find(o => o.id === p.id); if (!order) throw new AppError('Order line not found.', 404);
    if (!validStatuses.has(p.status)) throw new AppError('Choose a valid workflow status.');
    if (p.status === 'resolved' && !text(p.notes, 3000)) throw new AppError('Add a resolution reason before closing this line.');
    if (p.status === 'resolved' && order.status !== 'resolved') { order.decisions ||= []; order.decisions.push({ id: crypto.randomUUID(), action: 'close', reason: text(p.notes, 3000), actor, at: now, proposal: structuredClone(order.confirmation) }); }
    order.status = p.status; order.owner = text(p.owner, 100); order.notes = text(p.notes, 3000);
    order.nextAction = text(p.nextAction, 300); order.followUpDate = date(p.followUpDate, false);
    message = `Updated workflow to ${p.status.replace('_', ' ')}`; subject = `${order.po} · ${order.sku}`;
  } else if (command === 'bulk-assign') {
    if (!Array.isArray(p.ids) || !p.ids.length || p.ids.length > 200) throw new AppError('Select between 1 and 200 lines.');
    const owner = text(p.owner, 100); if (!owner) throw new AppError('Choose an owner.');
    for (const id of new Set(p.ids)) { const o = state.orders.find(o => o.id === id); if (!o) throw new AppError('Order line not found.', 404); o.owner = owner; }
    message = `Assigned ${new Set(p.ids).size} lines to ${owner}`; subject = 'Work queue';
  } else if (command === 'decision') {
    const o = state.orders.find(o => o.id === p.id); if (!o) throw new AppError('Order line not found.', 404);
    const reason = text(p.reason, 3000); if (!reason) throw new AppError('Record the reason for this decision.');
    const statuses = { accept: 'resolved', correction: 'waiting_supplier', escalate: 'escalated', close: 'resolved' };
    if (!statuses[p.action]) throw new AppError('Choose a valid decision.');
    if (p.action === 'accept' && !o.confirmation) throw new AppError('Review a supplier proposal before accepting it.');
    if (p.action === 'accept' && (o.unit !== o.confirmation.unit || o.currency !== o.confirmation.currency)) throw new AppError('Resolve unit and currency mismatches before accepting.');
    if (p.action === 'accept' && o.confirmation.quantity < receiptSummary(o).received) throw new AppError('The proposed quantity is below the amount already received. Correct receipts or request a revised proposal.');
    if (p.action === 'accept') o.acceptedCommitment = { ...structuredClone(o.confirmation), acceptedAt: now, acceptedBy: actor };
    o.decisions ||= []; o.decisions.push({ id: crypto.randomUUID(), action: p.action, reason, actor, at: now, proposal: structuredClone(o.confirmation) });
    o.status = statuses[p.action];
    message = { accept: 'Accepted supplier change', correction: 'Requested supplier correction', escalate: 'Escalated order line', close: 'Closed order line with reason' }[p.action]; subject = `${o.po} · ${o.sku}`;
  } else if (command === 'contact') {
    const supplier = text(p.supplier); if (!state.orders.some(o => o.supplier === supplier)) throw new AppError('Supplier not found.');
    const email = text(p.email, 254); if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new AppError('Enter a valid supplier email.');
    state.contacts ||= []; state.contacts = state.contacts.filter(c => c.supplier !== supplier);
    state.contacts.push({ supplier, name: text(p.name, 100), email, phone: text(p.phone, 50) });
    message = 'Updated supplier contact'; subject = supplier;
  } else if (command === 'correspondence') {
    const o = state.orders.find(o => o.id === p.id); if (!o) throw new AppError('Order line not found.', 404);
    if (!['draft', 'sent', 'reply', 'call'].includes(p.kind)) throw new AppError('Choose a correspondence type.');
    const body = text(p.body, 6000); if (!body) throw new AppError('Enter a message or call note.');
    const occurredOn = date(p.occurredOn || now.slice(0,10)); if (occurredOn > now.slice(0,10)) throw new AppError('Contact date cannot be in the future.');
    o.correspondence ||= []; o.correspondence.push({ id: crypto.randomUUID(), kind: p.kind, subject: text(p.subject, 200), body, occurredOn, at: now, actor });
    if (p.kind !== 'draft') o.lastContact = [o.lastContact || '', occurredOn].sort().at(-1);
    if (p.followUpDate !== undefined) o.followUpDate = date(p.followUpDate, false);
    if (p.kind === 'sent') o.status = 'waiting_supplier';
    if (p.kind === 'reply') o.status = 'in_review';
    message = `Recorded ${p.kind === 'draft' ? 'follow-up draft' : p.kind === 'sent' ? 'sent email' : p.kind === 'reply' ? 'supplier reply' : 'supplier call'}`; subject = `${o.po} · ${o.sku}`;
  } else if (command === 'receipt') {
    const o = state.orders.find(o => o.id === p.id); if (!o) throw new AppError('Order line not found.', 404);
    const quantity = number(p.quantity, 'Received quantity', { positive: true }), receivedDate = date(p.receivedDate);
    if (receivedDate > now.slice(0,10)) throw new AppError('Receipt date cannot be in the future.');
    const target = o.acceptedCommitment || o;
    if (receiptSummary(o).received + quantity > target.quantity) throw new AppError('Receipt exceeds the outstanding quantity. Review the accepted quantity first.');
    if (p.sourceId && typeof p.sourceId !== 'string') throw new AppError('Choose a valid packing slip.');
    o.receipts ||= []; o.receipts.push({ id: crypto.randomUUID(), quantity, receivedDate, reference: text(p.reference, 120), sourceId: text(p.sourceId, 100), notes: text(p.notes, 1000), actor, at: now, dueDate: target.deliveryDate || o.requestedDate });
    message = `Received ${quantity} ${o.unit}`; subject = `${o.po} · ${o.sku}`;
  } else if (command === 'void-receipt') {
    const o = state.orders.find(o => o.id === p.id), receipt = o?.receipts?.find(r => r.id === p.receiptId);
    if (!receipt || receipt.voidedAt) throw new AppError('Active receipt not found.');
    if (!text(p.reason, 1000)) throw new AppError('Give a reason for correcting this receipt.');
    receipt.voidedAt = now; receipt.voidedBy = actor; receipt.voidReason = text(p.reason, 1000);
    message = 'Voided receipt with correction reason'; subject = `${o.po} · ${o.sku}`;
  } else if (command === 'settings') {
    state.settings = { priceTolerance: number(p.priceTolerance, 'Price tolerance'), dayTolerance: number(p.dayTolerance, 'Day tolerance'), quantityTolerance: number(p.quantityTolerance, 'Quantity tolerance') };
    if (state.settings.priceTolerance > 100 || state.settings.dayTolerance > 365 || !Number.isInteger(state.settings.dayTolerance)) throw new AppError('Price tolerance must be at most 100%; day tolerance must be a whole number up to 365.');
    message = 'Updated discrepancy tolerances'; subject = 'Workspace settings';
  } else if (command === 'clear') {
    state.orders = []; state.demo = false; message = 'Cleared order lines'; subject = 'Workspace';
  } else throw new AppError('Unknown command.');
  state.audit.unshift({ id: crypto.randomUUID(), at: now, actor: text(actor, 150), message, subject });
  // Retain every event. The workspace size limit prevents writes rather than discarding history.
  return state;
}
export function csvCell(value) { let s = String(value ?? ''); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return '"' + s.replaceAll('"', '""') + '"'; }
export function exportCSV(state) {
  const headers = ['po_number', 'line', 'supplier', 'sku', 'quantity', 'unit_price', 'currency', 'unit', 'delivery_date', 'confirmed_quantity', 'confirmed_price', 'confirmed_delivery_date', 'status', 'owner', 'exceptions', 'notes', 'next_action', 'follow_up_date', 'last_contact', 'received_quantity', 'outstanding_quantity', 'accepted_quantity', 'accepted_delivery_date'];
  return [headers, ...analyzeAll(state).map(o => [o.po, o.line, o.supplier, o.sku, o.quantity, o.price, o.currency, o.unit, o.requestedDate, o.confirmation?.quantity ?? '', o.confirmation?.price ?? '', o.confirmation?.deliveryDate || '', o.status, o.owner, o.analysis.issues.map(i => i.label).join('; '), o.notes, o.nextAction || '', o.followUpDate || '', o.lastContact || '', receiptSummary(o).received, receiptSummary(o).outstanding, o.acceptedCommitment?.quantity ?? '', o.acceptedCommitment?.deliveryDate || ''])].map(r => r.map(csvCell).join(',')).join('\r\n');
}

export const IMPORT_COLUMNS = ['po_number','line','supplier','sku','quantity','unit_price','delivery_date','description','currency','unit','owner'];
const PO_FIELDS = ['po','line','supplier','sku','description','quantity','price','currency','unit','requestedDate'];
export function poSnapshot(order) { return Object.fromEntries(PO_FIELDS.map(k => [k, order[k]])); }
export function previewImport(state, csv, mapping = null) {
  const seen = new Set(), existing = new Map(state.orders.map(o => [o.id, o]));
  const incoming = parseCSV(csv, mapping).map(row => {
    const previous = existing.get(`${text(row.po_number,60)}::${text(row.line,30)}`);
    const preserved = previous ? { description: previous.description, currency: previous.currency, unit: previous.unit } : {};
    return normalizeOrder({ ...preserved, ...row });
  });
  const counts = { new: 0, changed: 0, unchanged: 0 };
  const lines = incoming.map(order => {
    if (seen.has(order.id)) throw new AppError(`Duplicate PO line: ${order.po}, line ${order.line}.`); seen.add(order.id);
    const previous = existing.get(order.id);
    if (previous && ['supplier','sku','unit','currency'].some(k => previous[k] !== order[k])) throw new AppError(`${order.po}, line ${order.line}: supplier, SKU, unit or currency changed. Review this identity change separately before importing.`);
    const changed = previous ? PO_FIELDS.filter(k => previous[k] !== order[k]) : [];
    const kind = previous ? changed.length ? 'changed' : 'unchanged' : 'new'; counts[kind]++;
    return { order, kind, changed, previous: previous ? poSnapshot(previous) : null };
  });
  return { counts, lines };
}
export function receiptSummary(order) {
  const receipts = (order.receipts || []).filter(r => !r.voidedAt);
  const received = receipts.reduce((sum, r) => sum + r.quantity, 0);
  const target = order.acceptedCommitment?.quantity ?? order.quantity;
  const late = receipts.filter(r => r.receivedDate > (r.dueDate || order.requestedDate)).reduce((sum,r) => sum + r.quantity, 0);
  return { received, outstanding: Math.max(0, target - received), late, complete: received >= target, onTimeQuantity: received - late };
}
export function workMatches(order, view, user, today = new Date().toISOString().slice(0,10)) {
  const active = order.status !== 'resolved';
  if (view === 'mine') return active && Boolean(order.owner) && [user?.email,user?.name].filter(Boolean).some(v => v.toLowerCase() === order.owner.toLowerCase());
  if (view === 'overdue') return active && Boolean(order.followUpDate) && order.followUpDate < today;
  if (view === 'unconfirmed') return !order.confirmation && active && order.requestedDate <= new Date(Date.parse(today+'T00:00:00Z') + 7 * 86400000).toISOString().slice(0,10);
  if (view === 'waiting') return order.status === 'waiting_supplier';
  if (view === 'receiving') return receiptSummary(order).outstanding > 0;
  return active;
}
export function documentReferenced(state, id) {
  return state.orders.some(o => [o.confirmation, o.acceptedCommitment, ...(o.confirmationHistory || []), ...(o.decisions || []).map(d => d.proposal), ...(o.receipts || [])].some(c => c?.sourceId === id));
}
