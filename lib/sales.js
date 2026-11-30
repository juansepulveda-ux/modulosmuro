import {tagged} from './club-history.js';
import {createHash,randomUUID} from 'node:crypto';
import {active,changeDay} from './bookings.js';
import {readDeclaration} from './customers.js';
import {defaultProducts,priceActivities,productActivities} from './products.js';
import {fail} from './http.js';
export const saleGroupKey=r=>r.customerId?'customer:'+r.customerId:r.orderId?'order:'+r.orderId:'registration:'+r.id;
const reference=id=>id.slice(0,8).toUpperCase();
const validInstant=value=>typeof value==='string'&&Number.isFinite(Date.parse(value));
function earliest(registrations){return registrations.map(r=>r.createdAt).filter(validInstant).sort()[0]||null;}
function personKey(r){return r.customerId&&r.personId?r.customerId+':'+r.personId:'registration:'+r.id;}
function quoteFor(registrations,products){
 const people=new Map(),lines=new Map(),unmapped=[];
 for(const r of registrations){if(!Array.isArray(r.activities)||!r.activities.length||new Set(r.activities).size!==r.activities.length||r.activities.some(a=>!productActivities.includes(a))){unmapped.push(r.name||r.id);continue;}
 const key=personKey(r);if(!people.has(key))people.set(key,{key,name:r.name,registrationIds:[],counts:{muro:0,airtrail:0,tirolesa:0}});const p=people.get(key);p.registrationIds.push(r.id);for(const a of r.activities)if(productActivities.includes(a))p.counts[a]++;}
 let total=0;
 for(const p of people.values()){
  const priced=priceActivities(p.counts,products);p.products=[];
  if(!priced){unmapped.push(p.name);continue;}total+=priced.total;
  for(const item of priced.items){p.products.push({id:item.id,code:item.code,name:item.name,price:item.price,activities:item.activities});if(!lines.has(item.id))lines.set(item.id,{...p.products.at(-1),quantity:0,subtotal:0,participants:[]});const line=lines.get(item.id);line.quantity++;line.subtotal+=item.price;line.participants.push(p.name);}
 }
 if(new Set(registrations.map(r=>r.id)).size!==registrations.length)unmapped.push('Inscripciones duplicadas');
 return {total:unmapped.length?null:total,lines:[...lines.values()],people:[...people.values()],unmapped};
}
function mergeQuotes(quotes){
 const lines=new Map();let total=0;const unmapped=[];
 for(const quote of quotes){if(quote.total===null)unmapped.push(...(quote.unmapped?.length?quote.unmapped:['Importe pendiente de revisión']));else total+=quote.total;
  for(const line of quote.lines){const key=JSON.stringify([line.id,line.code,line.price,line.activities,line.rate||0]);if(!lines.has(key))lines.set(key,{...structuredClone(line),quantity:0,subtotal:0,base:0,discount:0,participants:[]});const target=lines.get(key);target.base+=line.base??line.subtotal;target.discount+=line.discount??0;target.quantity+=line.quantity;target.subtotal+=line.subtotal;target.participants.push(...line.participants);}}
 return {lines:[...lines.values()],total:unmapped.length?null:total,unmapped};
}
export function makeSaleRows(day,documents,config){
 const groups=new Map(),products=config.products??defaultProducts();
 for(const r of day.registrations){if(tagged(day)||tagged(r))continue;const key=saleGroupKey(r);if(!groups.has(key))groups.set(key,[]);groups.get(key).push(r);}
 return [...groups].map(([key,regs])=>{
  const historical=(day.salesPayments||[]).filter(p=>!tagged(p) && (p.groupKey===key || (!p.groupKey && p.registrationIds?.length && p.registrationIds.every(id=>regs.some(r=>r.id===id)))));
  const coveredIds=new Set(historical.flatMap(p=>p.registrationIds||[]));
  const live=regs.filter(active),pending=live.filter(r=>r.paid!==true&&!coveredIds.has(r.id)),paid=live.filter(r=>r.paid===true||coveredIds.has(r.id));
  const docs=[...new Set(regs.map(r=>r.declarationId).filter(Boolean))].map(id=>documents.get(id)).filter(doc=>doc&&regs.some(r=>r.customerId===doc.owner&&r.declarationId===doc.id)).sort((a,b)=>String(b.signedAt).localeCompare(String(a.signedAt)));
  const adult=docs[0]?.adult;
  const contact=adult?{name:adult.name,rut:adult.rut,phone:adult.phone,email:adult.email}:null;
  const orders=[...new Set(regs.map(r=>r.orderId).filter(Boolean))].map(id=>({id,reference:reference(id),createdAt:earliest(regs.filter(r=>r.orderId===id))}));
  const quote=quoteFor(pending,products),allQuote=quoteFor(live,products);
  const quoteToken=createHash('sha256').update(JSON.stringify({key,settingsRevision:config.revision,registrations:pending.map(r=>[r.id,r.revision,r.moduleKey,r.activities]).sort((a,b)=>a[0].localeCompare(b[0])),quote})).digest('hex');
  const payments=historical.map(p=>{
    const overlay=day.clubHistory?.receiptDetails?.find(r=>r.id===p.id);
    const recordedTotal=p.quote?.total??p.paidAmount??p.amountPaid??p.total??p.amount??overlay?.paid??null;
    const detail=(p.quote?.lines?.length?p.quote.lines:overlay?.products||[]).map(l=>({...l,quantity:l.quantity??1,subtotal:l.subtotal??l.price,participants:l.participants||[]}));
    return {...p,documentedTotal:recordedTotal,registrationIds:p.registrationIds||[],quote:{...p.quote,total:recordedTotal??overlay?.base??null,lines:detail,unmapped:[]},current:(p.registrationIds||[]).every(id=>regs.some(r=>r.id===id&&active(r)&&r.paid===true&&r.payment?.saleId===p.id&&(!p.registrationSnapshot||p.registrationSnapshot.some(old=>old.id===r.id&&[...old.activities].sort().join(',')===[...r.activities].sort().join(',')))))};});
  const currentPayments=payments.filter(p=>p.registrationIds.some(id=>paid.some(r=>r.id===id))),covered=new Set(historical.flatMap(p=>p.registrationIds));
  const paidAmount=paid.every(r=>covered.has(r.id))&&currentPayments.every(p=>p.documentedTotal!==null)?currentPayments.reduce((sum,p)=>sum+p.documentedTotal,0):null;
  const reconstructedPaid=paid.filter(r=>!covered.has(r.id));
  const frozen=(day.clubHistory?.legacy||[]).filter(p=>p.registrationIds.some(id=>reconstructedPaid.some(r=>r.id===id)));
  const frozenIds=new Set(frozen.flatMap(p=>p.registrationIds));
  const reconstructedQuote=mergeQuotes([...frozen.map(p=>({total:p.base,unmapped:[],lines:p.products.map(product=>({...product,quantity:1,subtotal:product.price,participants:[]}))})),quoteFor(reconstructedPaid.filter(r=>!frozenIds.has(r.id)),products)]);
  const frozenCount=frozen.length;
  const hasEstimatedReceipt=currentPayments.some(p=>p.documentedTotal===null);
  const paidDetails={frozenCount,recorded:mergeQuotes(currentPayments.map(p=>p.quote)),reconstructed:reconstructedQuote,hasReconstructed:reconstructedPaid.length>0};
  const paidSummary=mergeQuotes([paidDetails.recorded,reconstructedQuote]);
  const productSummary=mergeQuotes([quote,paidSummary]);
  return {paidDetails,paidSummary,productSummary,displayTotal:productSummary.total,hasReconstructed:paidDetails.hasReconstructed||hasEstimatedReceipt,paidAmount,total:paidAmount!==null&&quote.total!==null?paidAmount+quote.total:null,key,createdAt:earliest(regs),orders,reference:orders.length?orders.map(o=>o.reference).join(' / '):'MAN-'+reference(regs[0].id),contact,contactRole:regs.some(r=>r.age<18)?'Apoderado':'Adulto',status:!live.length?'cancelled':!pending.length?'paid':paid.length?'partial':'pending',unknownPayment:pending.some(r=>r.paid===undefined),quote,allQuote,quoteToken,payments,
   registrations:regs.map(r=>({id:r.id,revision:r.revision,name:r.name,age:r.age,personId:personKey(r),moduleKey:r.moduleKey,activities:r.activities,createdAt:r.createdAt,paid:r.paid===true,unknownPayment:r.paid===undefined,active:active(r),checkinAt:r.checkin?.at||null,paymentAt:r.payment?.at||null,cancellation:r.cancellation?{at:r.cancellation.at,description:r.cancellation.description}:null,manual:!r.customerId}))};
 }).sort((a,b)=>(a.createdAt||'9999').localeCompare(b.createdAt||'9999')||a.key.localeCompare(b.key));
}
export async function saleDocuments(day){
 const ids=[...new Set(day.registrations.map(r=>r.declarationId).filter(Boolean))],docs=new Map();
 for(let i=0;i<ids.length;i+=10){const results=await Promise.all(ids.slice(i,i+10).map(async id=>[id,await readDeclaration(id)]));for(const [id,doc] of results)docs.set(id,doc);}
 return docs;
}
export function confirmSalePayment(day,modules,body,user,date,config){
 if(!['admin','vendedor'].includes(user.role))fail(403,'Solo ventas o administración pueden registrar pagos.');
 if(typeof body.groupKey!=='string'||typeof body.quoteToken!=='string')fail(400,'Referencia de cobro inválida.');
 if(typeof body.externalReference!=='string'||body.externalReference.length>120)fail(400,'La referencia de venta admite hasta 120 caracteres.');
 // Quote amounts do not depend on personal documents. Recompute while holding the day's lock.
 const row=makeSaleRows(day,new Map(),config).find(row=>row.key===body.groupKey);
 if(!row||row.status==='cancelled')fail(409,'La reserva ya no está activa. Actualiza la tabla.');
 if(row.status==='paid')fail(409,'La reserva ya figura pagada. Actualiza la tabla; no vuelvas a cobrar.');
 if(row.quoteToken!==body.quoteToken)fail(409,'La reserva o el catálogo cambió. Actualiza y revisa el detalle antes de confirmar.');
 if(row.quote.total===null)fail(409,'Falta un producto que cubra las actividades. Revisa el catálogo antes de confirmar.');
 const copy=structuredClone(day),id=randomUUID(),at=new Date().toISOString(),pending=row.registrations.filter(r=>r.active&&!r.paid && !row.payments.some(p=>p.registrationIds.includes(r.id)));
 for(const r of pending){changeDay(copy,modules,{action:'payment',id:r.id,revision:r.revision,paid:true},user,date,config);copy.registrations.find(x=>x.id===r.id).payment.saleId=id;}
 copy.salesPayments||=[];copy.salesPayments.push({id,groupKey:row.key,at,by:user.username,externalReference:body.externalReference.trim(),registrationIds:pending.map(r=>r.id),registrationSnapshot:pending.map(r=>({id:r.id,activities:[...r.activities]})),catalogRevision:config.revision,quote:structuredClone(row.quote)});
 day.registrations=copy.registrations;day.salesPayments=copy.salesPayments;return {ok:true,paymentId:id,total:row.quote.total,count:pending.length};
}
