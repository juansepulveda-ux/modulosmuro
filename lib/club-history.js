import {familyId, fingerprint, instant, pesos} from './club.js';
import {priceActivities,productActivities} from './products.js';

export const tagged = x => x?.isTest === true || x?.test === true || x?.archived === true;
const unique = list => [...new Set(list)];
const localDay = new Intl.DateTimeFormat('en-CA',{timeZone:'America/Santiago',year:'numeric',month:'2-digit',day:'2-digit'});
function paymentTime(r) {
  if (instant(r.payment?.at)) return r.payment.at;
  const last = (r.history || []).filter(h => ['paid','undoPayment'].includes(h.action)).at(-1);
  return last?.action === 'paid' && instant(last.at) ? last.at : null;
}
function issue(id,owner,date,message,at=null,registrationIds=[]) {
  return {id,owner,date,issue:message,at:instant(at)?at:null,registrationIds};
}
function frozenLegacy(date, regs, config) {
  const {customerId:owner,personId} = regs[0], ids = regs.map(r=>r.id).sort();
  const id = 'legacy-'+fingerprint([date,owner,personId,ids]);
  const pending = message => issue(id,owner,date,message,null,ids);
  if (!familyId(owner) || !personId) return pending('Falta vínculo verificable con la familia o el participante.');
  const times = regs.map(paymentTime);
  if (times.some(t=>!t)) return pending('Falta fecha confirmada de pago.');
  if (unique(times.map(t=>localDay.format(new Date(t)))).length > 1) return pending('Pagos en fechas distintas sin desglose del pack.');
  const counts = {muro:0,airtrail:0,tirolesa:0};
  for (const r of regs) {
    if (!Array.isArray(r.activities) || !r.activities.length || unique(r.activities).length !== r.activities.length || r.activities.some(a=>!productActivities.includes(a))) return pending('Actividades incompletas o duplicadas.');
    if ((r.history||[]).some(h=>h.action==='edit' && instant(h.at) && Date.parse(h.at)>Date.parse(paymentTime(r)) && h.before?.activities && [...h.before.activities].sort().join()!==[...r.activities].sort().join())) return pending('Las actividades cambiaron después del pago.');
    if (r.quote || r.payment?.quote || r.refund || r.refunded || r.payment?.refunded) return pending('Existe un detalle o devolución fuera del formato habitual. Revisar el original.');
    r.activities.forEach(a=>counts[a]++);
  }
  const price = priceActivities(counts,config.products);
  if (!price) return pending('El catálogo no cubre las actividades.');
  const at = times.reduce((a,b)=>Date.parse(a)>Date.parse(b)?a:b);
  const amounts=regs.map(r=>unique([r.payment?.amount,r.amountPaid,r.paidAmount,r.payment?.total].filter(n=>n!=null)));
  if(amounts.some(values=>values.length>1 || values.some(n=>!pesos(n)))) return pending('Importes documentados contradictorios.');
  const documented=amounts.filter(v=>v.length);
  if(documented.length && documented.length!==regs.length) return pending('Pago parcial documentado sin desglose del resto del pack.');
  const actual=documented.length ? documented.reduce((sum,[n])=>sum+n,0) : null;
  return {id,owner,date,personId,registrationIds:ids,source:'reconstructed',baseReconstructed:actual===null,base:actual??price.total,paid:actual,discount:actual===null?null:0,
    at, paymentTimes:times, version:1, catalogRevision:config.revision,
    products:price.items.map(({id,code,name,activities,price})=>({id,code,name,activities,price})),
    inputs:regs.map(r=>({id:r.id,moduleKey:r.moduleKey,activities:r.activities,paidAt:paymentTime(r)}))};
}

// Reserve every referenced enrollment before considering a legacy flag, even on an invalid receipt.
export function historyForDay(day,date,config,{preview=false}={}) {
  if(tagged(day))return [];
  const registrations=day.registrations||[], archived=new Set((day.archives||[]).filter(a=>!a.restoredAt).flatMap(a=>a.registrations.map(r=>r.id)));
  const regMap=new Map(), dupRegs=new Set(), records=[], covered=new Set(), counts=new Map(), receiptIds=new Map();
  for (const r of registrations) { if(regMap.has(r.id)) dupRegs.add(r.id); regMap.set(r.id,r); if(tagged(r)) archived.add(r.id); }
  const receipts=day.salesPayments||[];
  for (const p of receipts) {
    receiptIds.set(p.id,(receiptIds.get(p.id)||0)+1);
    for (const id of unique(p.registrationIds||[])) {covered.add(id);counts.set(id,(counts.get(id)||0)+1);}
  }
  function add(record) {
    const ids=record.registrationIds||[];
    if (ids.length && ids.every(id=>archived.has(id))) return;
    if (ids.some(id=>archived.has(id))) record={...record,issue:'Comprobante mixto con inscripciones archivadas. Revisar desglose.'};
    const refunds=(day.clubRefunds||[]).filter(r=>r.purchaseId===record.id);
    const refunded=refunds.find(f=>f.full) || null;
    records.push(refunds.length ? {...record,refunds,refunded} : record);
  }
  for (const p of receipts) {
    if (tagged(p)) continue;
    const ids=p.registrationIds||[], linked=unique(ids.map(id=>regMap.get(id)?.customerId));
    const owner=p.groupKey?.startsWith('customer:')?p.groupKey.slice(9):linked.length===1?linked[0]:null;
    const error=msg=>add(issue(p.id,owner,date,msg,p.at,ids));
    if (!p.id || receiptIds.get(p.id)>1 || !ids.length || ids.length!==unique(ids).length ||
        ids.some(id=>counts.get(id)>1 || dupRegs.has(id))) {error('Comprobante duplicado o con inscripciones en conflicto.');continue;}
    if (!familyId(owner) || ids.some(id=>!archived.has(id) && regMap.get(id)?.customerId!==owner)) {error('Falta vínculo verificable entre comprobante e inscripciones.');continue;}
    const saved=day.clubHistory?.receiptDetails?.find(r=>r.id===p.id);
    if(saved){add(saved);continue;}
    const totals=unique([p.quote?.total,p.paidAmount,p.amountPaid,p.total,p.amount].filter(n=>n!=null));
    if(totals.length>1 || totals.some(n=>!pesos(n))) {error('Importes contradictorios en el comprobante.');continue;}
    const paid=totals[0]??null, discount=p.quote?.discount??0, base=p.quote?.base??(paid===null?null:paid+discount);
    if(p.refund || p.refunded || p.refundedAmount){error('Devolución anterior sin desglose conciliado.');continue;}
    if(preview && instant(p.at) && (!p.quote?.lines?.length || paid===null)) {
      const people=new Map(), components=[];
      for(const id of ids){const r=regMap.get(id);if(!r)continue;const key=r.personId||r.id;if(!people.has(key))people.set(key,[]);people.get(key).push({...r,activities:p.registrationSnapshot?.find(x=>x.id===id)?.activities??r.activities,payment:{...r.payment,at:p.at}});}
      for(const rs of people.values()) components.push(frozenLegacy(date,rs,config));
      if(components.length && components.every(r=>!r.issue) && ids.every(id=>regMap.has(id)) && pesos(discount)){
        const originalLines=p.quote?.lines;
        let inferred=components.reduce((n,c)=>n+c.base,0);
        if(originalLines?.length){
          if(!originalLines.every(l=>pesos(l.subtotal) && Number.isSafeInteger(l.quantity) && l.quantity>0)){error('El detalle original requiere conciliación.');continue;}
          inferred=originalLines.reduce((n,l)=>n+l.subtotal,0)+discount;
        }
        const inferredBase=base??inferred;
        if(!pesos(inferredBase) || (paid!==null && inferredBase!==paid+discount)){error('Diferencia entre base y pago documentados.');continue;}
        add({id:p.id,owner,date,registrationIds:ids,source:paid===null?'reconstructed':'recorded',at:p.at,base:inferredBase,
          discount:paid===null?null:discount,paid,products:originalLines?.length?originalLines:components.flatMap(c=>c.products),
          receiptReconstruction:true,version:1,catalogRevision:config.revision,inputs:components.flatMap(c=>c.inputs)});
        continue;
      }
    }
    if (!instant(p.at) || !pesos(paid) || !pesos(base) || !pesos(discount) || paid+discount!==base) {error('Falta fecha o hay importes incompletos en el comprobante.');continue;}

    add({id:p.id,owner,date,registrationIds:ids,source:'recorded',at:p.at,base,discount,paid,products:p.quote.lines||[]});
  }
  const frozen=day.clubHistory?.legacy||[];
  for(const r of frozen) {
    const overlap=r.registrationIds.some(id=>covered.has(id));
    r.registrationIds.forEach(id=>covered.add(id));
    if(!overlap) add(r);
    else add(issue(r.id,r.owner,date,'Reconstrucción superpuesta con un comprobante. Revisar.',r.at,r.registrationIds));
  }
  const groups=new Map();
  for (const r of registrations) {
    if (r.paid!==true || covered.has(r.id) || archived.has(r.id)) continue;
    const key=JSON.stringify([r.customerId||null,r.personId||r.id]);
    if(!groups.has(key)) groups.set(key,[]);
    groups.get(key).push(r);
  }
  for(const regs of groups.values()) {
    const r=regs[0],ids=regs.map(r=>r.id);
    let message;
    if (ids.some(id=>!id||dupRegs.has(id))) message='ID de inscripción ausente o duplicado.';
    else if(receipts.some(p=>!p.registrationIds?.length && (!p.groupKey || p.groupKey==='customer:'+r.customerId))) message='Comprobante sin inscripciones identificadas en esta jornada.';
    else if(frozen.some(f=>f.personId===r.personId && f.owner===r.customerId)) message='Hay una reconstrucción previa del mismo participante y día. Conciliar las inscripciones adicionales.';
    else if(regs.some(r=>r.payment?.saleId)) message='Se menciona un comprobante que falta.';
    else if(!preview) {
      const known=day.clubHistory?.pending?.find(p=>p.registrationIds?.length===ids.length && ids.every(id=>p.registrationIds.includes(id)));
      message=known?.issue||'Pago antiguo pendiente de reconstrucción.';
    }
    if(message) add(issue('reg-'+(r.id||'?'),r.customerId,date,message,paymentTime(r),ids));
    else add(frozenLegacy(date,regs,config));
  }
  return records;
}

export function previewDay(day,date,config) {
  const records=historyForDay(day,date,config,{preview:true});
  const previous=new Set((day.clubHistory?.legacy||[]).map(r=>r.id));
  const additions=records.filter(r=>r.source==='reconstructed' && !r.receiptReconstruction && !r.issue && !previous.has(r.id));
  const digest=fingerprint([date,day.version,config.revision,records]);
  const receiptAdditions=records.filter(r=>r.receiptReconstruction && !day.clubHistory?.receiptDetails?.some(s=>s.id===r.id));
  return {date,digest,records,additions,receiptAdditions};
}
