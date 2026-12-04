import {active,activities,capacity,usage,modulesFrom} from './bookings.js';
import {registrationWindow,assertEnrollment,expireReservations} from './operations.js';
import {cutoffInstant,declarationPeople} from './public-booking.js';
import {readDeclaration} from './customers.js';
import {uuid,ageOn} from './declarations.js';
import {settings} from './settings.js';
import {plansFor} from './github.js';
import {readDay,withDay} from './redis.js';
import {fingerprint} from './club.js';
import {tagged} from './club-history.js';
import {epoch,membership,decorate} from './club-store.js';
import {makeSaleRows,saleGroupKey} from './sales.js';
import {chileClock,fail,validDate} from './http.js';

const sameActivities=(a,b)=>a.length===b.length && a.every(x=>b.includes(x));
const overlaps=(a,b)=>a&&b&&a.start<b.end&&b.start<a.end;
export function signedParticipant(reg,doc,date) {
  if (!reg?.customerId || !uuid(reg.orderId) || !reg.personId || !doc || doc.id!==reg.declarationId ||
      doc.owner!==reg.customerId || doc.date!==date || !doc.signedAt || !Array.isArray(doc.signature) || !doc.signature.length ||
      !doc.adult || !Array.isArray(doc.children) || !Array.isArray(reg.activities) || typeof reg.moduleKey!=='string' ||
      !['self','both','minors'].includes(doc.mode)) return null;
  const person=declarationPeople(doc).find(p=>p?.id===reg.personId);
  return person?.name && validDate(person.birthDate) && person.birthDate<=date ? person : null;
}
function editor(day,modules,date,config,clock,anchor,doc) {
  const person=signedParticipant(anchor,doc,date);
  if(!person || !active(anchor) || tagged(day) || tagged(anchor))
    fail(409,'Se necesita una reserva activa y una declaración firmada de esta jornada para el participante.');
  const byKey=new Map(modules.map(m=>[m.key,m]));
  const samePerson=r=>r.customerId===anchor.customerId && r.personId===anchor.personId;
  const scope=day.registrations.filter(r=>samePerson(r)&&r.orderId===anchor.orderId&&r.declarationId===doc.id&&active(r)&&!tagged(r));
  const covered=new Set([...(day.salesPayments||[]),...(day.clubHistory?.legacy||[])].flatMap(p=>p.registrationIds||[]));
  const entries=scope.map(r=>{
    const m=byKey.get(r.moduleKey);
    let reason='';
    if(r.checkin) reason='Con check-in';
    else if(r.paid===true || covered.has(r.id) || r.payment?.saleId) reason='Pago registrado';
    else if(r.paid!==false) reason='Estado de pago por revisar';
    else if(!m || !registrationWindow(m,date,config,clock).open) reason='Horario cerrado';
    return {id:r.id,moduleKey:r.moduleKey,activities:r.activities,revision:r.revision,reason};
  });
  const editable=new Set(entries.filter(r=>!r.reason).map(r=>r.id));
  const fixed=day.registrations.filter(r=>active(r)&&!editable.has(r.id));
  const slots=modules.filter(m=>m.operational && Number.isFinite(m.end) && m.end>m.start && !day.blocks?.[m.key]?.blocked &&
    registrationWindow(m,date,config,clock).open && !fixed.some(r=>samePerson(r)&&(r.moduleKey===m.key || overlaps(m,byKey.get(r.moduleKey))))).map(m=>({
      key:m.key,type:m.type,start:m.start,end:m.end,
      free:Object.fromEntries(activities(m).map(a=>[a,Math.max(0,capacity(day,m,a)-usage({registrations:fixed},m.key,a))]))
    }));
  const token=fingerprint([anchor.orderId,person.id,entries]);
  return {person,entries,editable,slots,byKey,token};
}

function prepare(day,modules,date,config,clock,anchor,ctx,body,user) {
  if(ageOn(ctx.person.birthDate,date)<config.warningAge && body.ageWarningAccepted!==true)fail(400,'Confirma la alerta de edad del participante.');
  if(ctx.token!==body.state) fail(409,'La reserva cambió. Vuelve a abrir el editor para ver los cambios.');
  if(!Array.isArray(body.items) || body.items.length>42 || (!body.items.length && ctx.entries.every(e=>!e.reason)))
    fail(400,'Conserva al menos un horario para este participante.');
  const items=new Map(), known=new Set([...day.registrations,...(day.archives||[]).flatMap(a=>a.registrations||[])].map(r=>r.id));
  for(const p of day.salesPayments||[]) for(const id of p.registrationIds||[]) known.add(id);
  for(const item of body.items) {
    if(!item || !uuid(item.id) || items.has(item.id) || (known.has(item.id)&&!ctx.editable.has(item.id))) fail(409,'La selección contiene una inscripción ajena, protegida o repetida.');
    const m=ctx.byKey.get(item.moduleKey),list=item.activities;
    if(!m || !Array.isArray(list) || !list.length || new Set(list).size!==list.length || !list.every(a=>activities(m).includes(a)))
      fail(400,'Selecciona un horario compatible con las actividades.');
    items.set(item.id,{id:item.id,moduleKey:m.key,activities:activities(m).filter(a=>list.includes(a))});
  }
  const next=structuredClone(day), regs=new Map(next.registrations.map(r=>[r.id,r])), changed=new Set();
  const audit=(r,action,before)=>{r.revision=(r.revision||0)+1;r.history||=[];r.history.push({action,origin:'reservas-cobros',by:user.username,role:user.role,at:clock.now,...(before?{before}:{})});};
  for(const id of ctx.editable) {
    const r=regs.get(id), item=items.get(id);
    if(!item) {
      const before={moduleKey:r.moduleKey,activities:r.activities};
      r.status='cancelled';r.cancellation={at:clock.now,by:user.username,reason:'reservation_change',description:'Actividad retirada desde Reservas y cobros'};
      audit(r,'cancel',before);changed.add(id);
    } else if(item.moduleKey!==r.moduleKey || !sameActivities(item.activities,r.activities)){
      const before={moduleKey:r.moduleKey,activities:r.activities};
      Object.assign(r,item);audit(r,'edit',before);changed.add(id);
    }
  }
  for(const item of items.values()) if(!regs.has(item.id)) {
    const r={...item,status:'active',paid:false,checkin:null,revision:0,history:[],createdAt:clock.now,createdBy:user.username,
      name:ctx.person.name,age:ageOn(ctx.person.birthDate,date),source:'staff',declaration:true,notes:'',
      customerId:anchor.customerId,personId:anchor.personId,orderId:anchor.orderId,declarationId:anchor.declarationId};
    audit(r,'register');next.registrations.push(r);regs.set(r.id,r);changed.add(r.id);
  }
  if(!changed.size) fail(400,'Modifica al menos una actividad o un horario.');
  const changedSlots=new Set();
  for(const id of changed) {
    const prior=ctx.entries.find(e=>e.id===id);
    if(prior)changedSlots.add(prior.moduleKey);
    const r=regs.get(id);if(!active(r)) continue;
    changedSlots.add(r.moduleKey);
    const m=ctx.byKey.get(r.moduleKey);
    if(!m.operational || !Number.isFinite(m.end) || m.end<=m.start)fail(409,'El módulo seleccionado dejó de estar operativo.');
    assertEnrollment(day,m,date,config,clock);
    if(next.registrations.some(other=>other.id!==id && active(other) && other.customerId===r.customerId && other.personId===r.personId &&
       (other.moduleKey===m.key || overlaps(m,ctx.byKey.get(other.moduleKey))))) fail(409,'El participante ya tiene una actividad en ese horario. Para Airtrail y Tirolesa en el mismo módulo, selecciona ambas en una sola línea.');
    for(const a of r.activities) if(usage(next,m.key,a)>capacity(next,m,a))fail(409,'Se agotaron los cupos para '+a+' en ese horario.');
  }
  expireReservations(next,modules,date,config,clock);
  for(const item of items.values()) if(!active(regs.get(item.id)))fail(409,'Esta selección vencería inmediatamente por las reglas de cupos y pago. Elige otro horario.');
  return {next,changedSlots};
}

export async function reservationChange(mode,body,date,user) {
  if(!['admin','vendedor','recepcionista'].includes(user.role))fail(403,'Se requiere acceso de personal.');
  if(!uuid(body.anchorId))fail(400,'Reserva inválida.');
  if(mode==='save' && (!uuid(body.requestId) || typeof body.review!=='string'))fail(400,'Primero revisa el nuevo total.');
  const run=async(day,save)=>{
    const anchor=day.registrations.find(r=>r.id===body.anchorId);
    if(!anchor)fail(409,'La reserva ya no está disponible.');
    const replay=mode==='save' && anchor.history?.find(h=>h.action==='reservationChange'&&h.requestId===body.requestId);
    const digest=mode==='save'?fingerprint([body.anchorId,body.state,body.items,body.review,user.username]):null;
    if(replay){if(replay.digest!==digest)fail(409,'La referencia ya corresponde a otro cambio.');return {ok:true,repeated:true};}
    if(!uuid(anchor.declarationId))fail(409,'La reserva carece de declaración vinculada.');
    const [config,plans,doc]=await Promise.all([settings(),plansFor(date),readDeclaration(anchor.declarationId)]);
    const modules=modulesFrom(plans),working=structuredClone(day),clock=chileClock();
    if(date<clock.date)fail(409,'La jornada de esta reserva ya terminó.');
    expireReservations(working,modules,date,config,clock);
    const current=working.registrations.find(r=>r.id===anchor.id);
    const ctx=editor(working,modules,date,config,clock,current,doc);
    if(mode==='open')return {person:ctx.person.name,reference:anchor.orderId.slice(0,8).toUpperCase(),entries:ctx.entries,slots:ctx.slots,state:ctx.token,ageWarning:ageOn(ctx.person.birthDate,date)<config.warningAge?'Confirmo que revisé la edad del participante (menor de '+config.warningAge+' años).':''};
    const {next,changedSlots}=prepare(working,modules,date,config,clock,current,ctx,body,user);
    const version=await epoch(),member=await membership(anchor.customerId,config,Date.parse(clock.now));
    const group=saleGroupKey(anchor);
    const price=d=>decorate(makeSaleRows(d,new Map(),config).find(r=>r.key===group),member,config);
    const before=price(working),after=price(next);
    if(after.quote.total===null)fail(409,'El catálogo no permite calcular el total. Revisa los productos con administración.');
    const schedule=body.items.map(item=>{
      const {start,end}=ctx.byKey.get(item.moduleKey);
      return {...item,start,end};
    });
    const review=fingerprint([ctx.token,schedule,before.quoteToken,after.quoteToken]);
    if(mode==='preview')return {before:before.quote.total,after:after.quote.total,base:after.quote.base,discount:after.quote.discount,unknownPayment:after.unknownPayment,
      lines:after.quote.lines.map(({code,name,quantity,subtotal})=>({code,name,quantity,subtotal})),schedule,review};
    if(body.review!==review)fail(409,'Cambió la reserva, el precio o el descuento. Vuelve a revisar el total.');
    const auditAnchor=next.registrations.find(r=>r.id===anchor.id);
    auditAnchor.history||=[];auditAnchor.history.push({action:'reservationChange',at:clock.now,by:user.username,role:user.role,requestId:body.requestId,digest});
    day.registrations=next.registrations;
    // The Redis commit must also precede the enrollment cutoff of every changed slot.
    const cutoffs=[...changedSlots].map(key=>{
      const m=ctx.byKey.get(key), limit=Math.min(m.end,m.start+(config.allowLate?config.lateMinutes:0));
      return cutoffInstant(date,limit,clock);
    });
    if(cutoffs.some(t=>!Number.isFinite(t)))fail(409,'Revisa el horario del módulo antes de guardar.');
    if(member.entries.length)cutoffs.push(Date.parse(member.entries.at(-1).at)+config.club.days*86400000);
    await save({epoch:version,revision:config.revision,deadline:Math.min(...cutoffs)});
    return {ok:true,total:after.quote.total};
  };
  return mode==='save'?withDay(date,run):run(await readDay(date));
}
