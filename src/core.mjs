export class AppError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}
export const DEFAULT_SETTINGS = Object.freeze({ priceTolerance: 2, dayTolerance: 0, quantityTolerance: 0 });
const validStatuses = new Set(['open', 'in_review', 'resolved']);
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
export function parseCSV(input) {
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
  for (const h of required) if (!headers.includes(h)) throw new AppError(`Missing CSV column: ${h}.`);
  return rows.map((r, i) => {
    if (r.length !== headers.length) throw new AppError(`CSV row ${i + 2} has ${r.length} columns; expected ${headers.length}.`);
    return Object.fromEntries(headers.map((h, j) => [h, r[j]]));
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
    const incoming = parseCSV(p.csv).map(normalizeOrder); const seen = new Set();
    for (const o of incoming) { if (seen.has(o.id)) throw new AppError(`Duplicate PO line: ${o.po}, line ${o.line}.`); seen.add(o.id); }
    const existing = new Map(state.orders.map(o => [o.id, o]));
    for (const o of incoming) if (existing.has(o.id)) throw new AppError(`PO ${o.po}, line ${o.line} already exists. Import new lines only to preserve reviewed confirmations.`);
    if (state.orders.length + incoming.length > 5000) throw new AppError('This pilot workspace supports up to 5,000 order lines.');
    state.orders.push(...incoming); message = `Imported ${incoming.length} purchase-order lines`; subject = 'CSV import';
  } else if (command === 'confirmation') {
    const order = state.orders.find(o => o.id === p.id); if (!order) throw new AppError('Order line not found.', 404);
    order.confirmation = normalizeConfirmation(p.confirmation); order.status = 'open';
    message = 'Reviewed and saved supplier confirmation'; subject = `${order.po} · ${order.sku}`;
  } else if (command === 'update') {
    const order = state.orders.find(o => o.id === p.id); if (!order) throw new AppError('Order line not found.', 404);
    if (!validStatuses.has(p.status)) throw new AppError('Choose a valid workflow status.');
    order.status = p.status; order.owner = text(p.owner, 100); order.notes = text(p.notes, 3000);
    message = `Updated workflow to ${p.status.replace('_', ' ')}`; subject = `${order.po} · ${order.sku}`;
  } else if (command === 'settings') {
    state.settings = { priceTolerance: number(p.priceTolerance, 'Price tolerance'), dayTolerance: number(p.dayTolerance, 'Day tolerance'), quantityTolerance: number(p.quantityTolerance, 'Quantity tolerance') };
    if (state.settings.priceTolerance > 100 || state.settings.dayTolerance > 365 || !Number.isInteger(state.settings.dayTolerance)) throw new AppError('Price tolerance must be at most 100%; day tolerance must be a whole number up to 365.');
    message = 'Updated discrepancy tolerances'; subject = 'Workspace settings';
  } else if (command === 'clear') {
    state.orders = []; state.demo = false; message = 'Cleared order lines'; subject = 'Workspace';
  } else throw new AppError('Unknown command.');
  state.audit.unshift({ id: crypto.randomUUID(), at: now, actor: text(actor, 150), message, subject });
  state.audit = state.audit.slice(0, 1000);
  return state;
}
export function csvCell(value) { let s = String(value ?? ''); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return '"' + s.replaceAll('"', '""') + '"'; }
export function exportCSV(state) {
  const headers = ['po_number', 'line', 'supplier', 'sku', 'quantity', 'unit_price', 'currency', 'unit', 'delivery_date', 'confirmed_quantity', 'confirmed_price', 'confirmed_delivery_date', 'status', 'owner', 'exceptions', 'notes'];
  return [headers, ...analyzeAll(state).map(o => [o.po, o.line, o.supplier, o.sku, o.quantity, o.price, o.currency, o.unit, o.requestedDate, o.confirmation?.quantity ?? '', o.confirmation?.price ?? '', o.confirmation?.deliveryDate || '', o.status, o.owner, o.analysis.issues.map(i => i.label).join('; '), o.notes])].map(r => r.map(csvCell).join(',')).join('\r\n');
}
