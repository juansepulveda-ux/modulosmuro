import {createHash} from 'node:crypto';
import {fail} from './http.js';

export const fingerprint = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const familyId = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
export const pesos = value => Number.isSafeInteger(value) && value >= 0;
export const instant = value => typeof value === 'string' && /^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/.test(value) && Number.isFinite(Date.parse(value));
export const defaultClub = () => ({enabled:false, name:'Club de beneficios', minimum:null, days:30, rates:{}, benefits:''});
export const promoText = 'Autorizo a Muro Mallsport a enviarme promociones y beneficios por correo electrónico. Puedo retirar esta autorización desde mi ficha.';
export const promoVersion = 'club-promociones-1';

export function validateClub(input, products) {
  if (!input || typeof input.enabled !== 'boolean' || typeof input.name !== 'string' || !input.name.trim() || input.name.length > 100 ||
      typeof input.benefits !== 'string' || input.benefits.length > 3000) fail(400,'Revisa el nombre, el estado y la descripción del club.');
  if ((input.minimum !== null || input.enabled) && (!pesos(input.minimum) || input.minimum < 1)) fail(400,'Indica un mínimo positivo en pesos.');
  if (!Number.isInteger(input.days) || input.days < 1 || input.days > 3650) fail(400,'La ventana admite entre 1 y 3650 días.');
  if (!input.rates || Array.isArray(input.rates) || typeof input.rates !== 'object') fail(400,'Revisa los descuentos.');
  const rates = Object.create(null);
  for (const [id, rate] of Object.entries(input.rates)) {
    if (!products.some(p => p.id === id) || !Number.isInteger(rate) || rate < 0 || rate > 10000) fail(400,'Revisa los porcentajes por producto (0 a 100 %, hasta dos decimales).');
    rates[id] = rate; // basis points
  }
  return {enabled:input.enabled, name:input.name.trim(), minimum:input.minimum, days:input.days, benefits:input.benefits.trim(), rates};
}

// The window is (end - days * 24 h, end]. Each amount is integer CLP.
export function evaluate(records, policy, now = Date.now()) {
  const start = now - policy.days * 86400000, entries = [], warnings = [], groups = new Map(), owners = new Map();
  for (const record of records) {
    const list = groups.get(record.id) || [];
    list.push(record);
    groups.set(record.id, list);
    for (const id of new Set(record.registrationIds||[])) {
      const claims=owners.get(id)||new Set(); claims.add(record.id); owners.set(id,claims);
    }
  }
  let base = 0, reconstructed = 0, knownPaid = 0, paidComplete = true;
  for (const group of groups.values()) {
    if (group.length > 1) {
      warnings.push('Referencia repetida entre jornadas: ' + group[0].id);
      continue;
    }
    const r = group[0], ms = Date.parse(r.at);
    if (Number.isFinite(ms) && (ms <= start || ms > now)) continue;
    if (r.issue || !Number.isFinite(ms)) { warnings.push(r.date + ' · ' + r.id + ' · ' + (r.issue || 'Falta fecha de pago')); continue; }
    if ((r.registrationIds||[]).some(id=>owners.get(id).size>1)) {warnings.push('Inscripción compartida por más de una compra: '+r.id);continue;}
    const refunds=(r.refunds||[]).filter(f=>Date.parse(f.at)<=now);
    if (refunds.some(f=>f.full)) continue;
    const returnedBase=refunds.reduce((n,f)=>n+f.base,0), returnedPaid=refunds.reduce((n,f)=>n+(f.paid||0),0);
    const net={...r,base:r.base-returnedBase,paid:r.paid===null?null:r.paid-returnedPaid};
    if(net.paid!==null)net.discount=net.base-net.paid;
    if (refunds.length) net.original={base:r.base,discount:r.discount,paid:r.paid};
    if (refunds.length && net.base===0 && (net.paid===null||net.paid===0)) continue;
    entries.push(net);
    base += net.base;
    if (r.baseReconstructed ?? (r.source === 'reconstructed')) reconstructed += net.base;
    if (r.paid === null) paidComplete = false;
    else knownPaid += net.paid;
  }
  entries.sort((a,b) => Date.parse(b.at) - Date.parse(a.at) || a.id.localeCompare(b.id));
  return {active:policy.enabled && policy.minimum !== null && base >= policy.minimum,
    evaluatedAt:new Date(now).toISOString(), start:new Date(start).toISOString(), end:new Date(now).toISOString(),
    base, reconstructed, paid:paidComplete ? knownPaid : null, knownPaid, last:entries[0]?.at || null,
    missing:policy.minimum === null ? null : Math.max(0,policy.minimum-base), warnings, entries};
}

export function priceClub(quote, membership, policy) {
  if (quote.total === null) return {...quote, base:null, discount:null, activates:false};
  const qualifies = !!membership && policy.enabled && policy.minimum !== null && membership.base + quote.total >= policy.minimum;
  let discount = 0;
  const lines = quote.lines.map(line => {
    const rate = qualifies && Object.hasOwn(policy.rates,line.id) ? policy.rates[line.id] : 0;
    const reduction = Math.round(line.price * rate / 10000) * line.quantity;
    discount += reduction;
    return {...line, base:line.subtotal, rate, discount:reduction, subtotal:line.subtotal-reduction};
  });
  return {...quote, lines, base:quote.total, discount, total:quote.total-discount, activates:qualifies && !membership.active};
}
