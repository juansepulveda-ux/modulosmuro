import {tagged} from '../lib/club-history.js';
import {reservationChange,signedParticipant} from '../lib/reservation-changes.js';
import {checkout} from '../lib/club-checkout.js';
import {membership,familyFromRow,decorate} from '../lib/club-store.js';
import {salesColumnOptions} from '../lib/sales-options.js';
import {makeSaleRows,saleDocuments} from '../lib/sales.js';
import {send,errorResponse,mutation,fail,dateParam,chileClock} from '../lib/http.js';
import {requireRole} from '../lib/auth.js';
import {withDay} from '../lib/redis.js';
import {plansFor} from '../lib/github.js';
import {modulesFrom,annotate,changeDay,active} from '../lib/bookings.js';
import {operationalDay,expireReservations,moduleStates} from '../lib/operations.js';
import {settings} from '../lib/settings.js';
export default async function handler(req,res){try{
 const user=await requireRole(req,['admin','vendedor','recepcionista']);
 if(req.method==='GET'){
  const date=dateParam(req.query.date);
  if(req.query.action==='sale-editor')return send(res,200,await reservationChange('open',req.query,date,user));
  const {day,modules,config,clock}=await operationalDay(date);
  if(req.query.action==='sales'){const docs=await saleDocuments(day);
   const anchors=new Map(),seen=new Set();
   for(const r of day.registrations){
    if(date<clock.date||!active(r)||tagged(r)||!signedParticipant(r,docs.get(r.declarationId),date))continue;
    const key=JSON.stringify([r.customerId,r.personId,r.orderId,r.declarationId]);if(!seen.has(key)){anchors.set(r.id,r.orderId.slice(0,8).toUpperCase());seen.add(key);}
   }
   const rows=makeSaleRows(day,docs,config),canPay=['admin','vendedor'].includes(user.role);
   for(let i=0;i<rows.length;i+=12) await Promise.all(rows.slice(i,i+12).map(async(row,j)=>{
    const owner=familyFromRow(row),member=owner?await membership(owner,config):null;
    const priced=decorate(row,member,config);
    if(!canPay) {delete priced.club;delete priced.quoteToken;delete priced.quote.activates;for(const p of priced.payments)delete p.clubSnapshot;}
    for(const r of priced.registrations){r.canAdjust=anchors.has(r.id);if(r.canAdjust)r.editOrderRef=anchors.get(r.id);}
    rows[i+j]=priced;
   }));return send(res,200,{date,clock,columns:config.salesColumns,columnOptions:salesColumnOptions,rows,canPay});}
  return send(res,200,{date,clock,config,version:day.version,defaults:day.defaults,modules:moduleStates(day,annotate(day,modules),date,config,clock),registrations:day.registrations.filter(active),cancelled:day.registrations.filter(r=>!active(r)),user});
 }
 if(req.method!=='POST')fail(405,'Método no permitido.');mutation(req);const b=req.body||{},date=dateParam(b.date);
 if(b.action==='sale-edit-preview' || b.action==='sale-edit-save'){
  return send(res,200,await reservationChange(b.action==='sale-edit-save'?'save':'preview',b,date,user));
 }
 const config=await settings();
 const result=await withDay(date,async(day,save)=>{const modules=modulesFrom(await plansFor(date));if(expireReservations(day,modules,date,config))await save();if(b.action==='sale-payment')return checkout(day,modules,b,user,date,save);
 const existing=day.registrations.find(r=>r.id===b.id);
 if(existing?.customerId && (b.action==='payment' || (b.action==='edit' && b.paid!==undefined && b.paid!==existing.paid))) {
   if(b.action==='payment' && b.paid===true && !existing.paid) return checkout(day,modules,{groupKey:'customer:'+existing.customerId,externalReference:''},user,date,save,{shortcut:b});
   fail(409,'Gestiona los cobros familiares en Reservas / cobros. Registra por separado las devoluciones confirmadas.');
 }
 if(existing && (b.action==='payment'||b.action==='edit') && b.paid===false && existing.paid && (day.salesPayments||[]).some(p=>p.registrationIds.includes(existing.id)))
   fail(409,'Hay un comprobante. Registra la devolución del pago por separado.');
 const result=changeDay(day,modules,b,user,date,config);expireReservations(day,modules,date,config);await save();return {...result,autoCancelled:!!b.id&&day.registrations.some(r=>r.id===b.id&&r.cancellation?.reason==='unpaid_full')};});
 return send(res,200,result);
}catch(e){return errorResponse(res,e);}}
