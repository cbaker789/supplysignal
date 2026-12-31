import { emptyState, normalizeOrder, normalizeConfirmation } from './core.mjs';
export function demoState() {
  const state = emptyState(); state.demo = true;
  const today = new Date(); today.setUTCHours(0, 0, 0, 0);
  const d = offset => new Date(today.getTime() + offset * 86400000).toISOString().slice(0, 10);
  const rows = [
    ['10482', '10', 'Northstar Components', 'BRG-6205', 'Sealed ball bearing · 25 mm', 1000, 8, 7, 800, 8.60, 21, 'Maya Chen'],
    ['10482', '20', 'Northstar Components', 'BRG-6306', 'Deep groove bearing · 30 mm', 500, 12.50, 7, 500, 12.50, 7, 'Maya Chen'],
    ['10491', '10', 'Apex Industrial', 'VLV-204', 'Brass ball valve · ½ inch', 240, 24.75, 4, 240, 24.75, 14, 'Jordan Ellis'],
    ['10503', '10', 'Meridian Fasteners', 'BLT-M12', 'Hex bolt · M12 × 60', 5000, .42, 9, 5000, .48, 9, 'Maya Chen'],
    ['10507', '10', 'Pacific Motion', 'MTR-750', 'Three-phase motor · 750 W', 36, 285, 12, 36, 285, 12, 'Alex Rivera'],
    ['10512', '10', 'Apex Industrial', 'FLT-110', 'Hydraulic return filter', 300, 18.40, 5, 180, 18.40, 5, 'Jordan Ellis'],
    ['10518', '10', 'Meridian Fasteners', 'NUT-M16', 'Lock nut · M16', 8000, .28, 14, null, null, null, 'Maya Chen'],
    ['10523', '10', 'Pacific Motion', 'BELT-A42', 'Industrial V-belt · A42', 160, 9.80, 8, 160, 9.80, 11, 'Alex Rivera'],
    ['10531', '10', 'Northstar Components', 'SEA-045', 'Rotary shaft seal · 45 mm', 600, 3.15, 11, 600, 3.15, 11, 'Maya Chen'],
    ['10536', '10', 'Apex Industrial', 'HSE-038', 'Hydraulic hose · ⅜ inch', 120, 32, 6, null, null, null, 'Jordan Ellis'],
    ['10539', '10', 'Pacific Motion', 'CPL-028', 'Flexible shaft coupling', 80, 46, 15, 80, 46, 15, 'Alex Rivera'],
    ['10544', '10', 'Meridian Fasteners', 'WSH-M10', 'Flat washer · M10', 12000, .06, 10, 12, .06, 10, 'Maya Chen'],
  ];
  state.orders = rows.map((r, i) => {
    const [po, line, supplier, sku, description, quantity, price, requested, cq, cp, cd, owner] = r;
    const o = normalizeOrder({ po_number: `PO-${po}`, line, supplier, sku, description, quantity, unit_price: price, currency: 'USD', unit: 'EA', delivery_date: d(requested), owner });
    if (cq !== null) o.confirmation = normalizeConfirmation({ quantity: cq, price: cp, deliveryDate: d(cd), currency: 'USD', unit: i === 11 ? 'CASE' : 'EA', sourceName: `${supplier.split(' ')[0].toLowerCase()}_confirmation_${po}.pdf`, sourceText: `SYNTHETIC EXAMPLE — ${supplier}\nOrder: PO-${po} / Line ${line}\nPart: ${sku}\nConfirmed quantity: ${cq} ${i === 11 ? 'CASE' : 'EA'}\nUnit price: USD ${cp.toFixed(2)}\nDelivery: ${d(cd)}\n${i === 0 ? 'Balance unavailable. Revised delivery due to capacity constraints.' : 'Thank you for your order.'}` });
    if (i === 7) { o.status = 'in_review'; o.notes = 'Requested an earlier delivery slot. Waiting for the supplier response.'; }
    if (i === 8) o.status = 'resolved';
    return o;
  });
  state.audit = [{ id: crypto.randomUUID(), at: new Date().toISOString(), actor: 'SupplySignal', message: 'Loaded synthetic sample workspace', subject: '12 purchase-order lines · 4 suppliers' }];
  return state;
}
