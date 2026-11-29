import {salesColumnOptions} from '../lib/sales-options.js';
import {makeSaleRows,saleDocuments,confirmSalePayment} from '../lib/sales.js';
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
  const date=dateParam(req.query.date),{day,modules,config,clock}=await operationalDay(date);
  if(req.query.action==='sales'){const docs=await saleDocuments(day);return send(res,200,{date,clock,columns:config.salesColumns,columnOptions:salesColumnOptions,rows:makeSaleRows(day,docs,config),canPay:['admin','vendedor'].includes(user.role)});}
  return send(res,200,{date,clock,config,version:day.version,defaults:day.defaults,modules:moduleStates(day,annotate(day,modules),date,config,clock),registrations:day.registrations.filter(active),cancelled:day.registrations.filter(r=>!active(r)),user});
 }
 if(req.method!=='POST')fail(405,'Método no permitido.');mutation(req);const b=req.body||{},date=dateParam(b.date),config=await settings();
 const result=await withDay(date,async(day,save)=>{const modules=modulesFrom(await plansFor(date));if(expireReservations(day,modules,date,config))await save();if(b.action==='sale-payment'){const result=confirmSalePayment(day,modules,b,user,date,await settings());await save();return result;}const result=changeDay(day,modules,b,user,date,config);expireReservations(day,modules,date,config);await save();return {...result,autoCancelled:!!b.id&&day.registrations.some(r=>r.id===b.id&&r.cancellation?.reason==='unpaid_full')};});
 return send(res,200,result);
}catch(e){return errorResponse(res,e);}}
