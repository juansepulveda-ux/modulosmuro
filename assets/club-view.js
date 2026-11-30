import {escape as esc} from './common.js';
export const money=v=>v==null?'Sin dato':new Intl.NumberFormat('es-CL',{style:'currency',currency:'CLP',maximumFractionDigits:0}).format(v);
export const local=v=>v?new Date(v).toLocaleString('es-CL',{timeZone:'America/Santiago',hour12:false}):'Sin fecha';
export function memberHtml(m,detail=false) {
  const p=m.policy;
  const badge=p.enabled?(m.active?'Membresía activa':'Membresía inactiva'):'Club desactivado';
  return `<h3>${esc(p.name)}</h3><p><strong>${badge}</strong></p>
    <p>Compras computadas en los últimos ${p.days} días: <strong>${money(m.base)}</strong>.
    ${p.minimum===null?'Mínimo por configurar.':`Mínimo: ${money(p.minimum)}. Falta: ${money(m.missing)}.`}</p>
    ${m.pending?`<p>${m.pending} antecedente(s) pendiente(s) de revisión.</p>`:''}
    ${p.enabled?`<p>${esc(p.benefits)}</p><ul>${p.discounts.map(d=>`<li>${esc(d.code)} · ${esc(d.name)}: ${d.percent}%</li>`).join('')}</ul>`:''}
    ${detail?`<p>Desde ${local(m.start)} (exclusivo) hasta ${local(m.end)} (inclusivo). Base reconstruida: ${money(m.reconstructed)}. Pago documentado: ${money(m.knownPaid)}.</p>
    ${m.entries.length?`<div class="table-scroll"><table class="admin-table"><thead><tr><th>Pago (Chile)</th><th>Origen / referencia</th><th>Productos</th><th>Base computable</th><th>Descuento</th><th>Pagado</th></tr></thead><tbody>${m.entries.map(r=>`<tr><td>${local(r.at)}</td><td>${r.source==='recorded'?'Comprobante':r.baseReconstructed===false?'Monto registrado, productos reconstruidos':'Reconstruido'}<br><small>${esc(r.id)}</small></td><td>${(r.products||[]).map(p=>esc(p.code)+' × '+(p.quantity||1)).join(', ')}</td><td>${money(r.base)}${r.original?`<small>Base original ${money(r.original.base)} · devolución parcial</small>`:r.receiptReconstruction?'<small>Detalle reconstruido</small>':''}</td><td>${money(r.discount)}</td><td>${money(r.paid)}</td></tr>`).join('')}</tbody></table></div>`:'<p>Sin compras computables en el período.</p>'}
    ${m.warnings.map(w=>`<p>${esc(w)}</p>`).join('')}`:''}`;
}
