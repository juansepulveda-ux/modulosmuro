import {epoch,familyFromRow,membership,decorate} from './club-store.js';
import {makeSaleRows,confirmSalePayment} from './sales.js';
import {settings} from './settings.js';
import {fail} from './http.js';

export async function checkout(day,modules,body,user,date,save,{shortcut=null}={}) {
  if(!['admin','vendedor'].includes(user.role)) fail(403,'Solo administración o ventas pueden confirmar pagos.');
  const prior=(day.salesPayments||[]).find(p=>p.clubToken && p.clubToken===body.quoteToken && p.groupKey===body.groupKey);
  if(prior) return {ok:true,repeated:true,paymentId:prior.id,total:prior.quote.total,count:prior.registrationIds.length};
  const version=await epoch(), config=await settings(), at=Date.now();
  const basic=makeSaleRows(day,new Map(),config).find(r=>r.key===body.groupKey);
  if(!basic) fail(409,'El grupo de cobro cambió. Actualiza la tabla.');
  const owner=familyFromRow(basic), member=owner?await membership(owner,config,at):null;
  const row=decorate(basic,member,config);
  if(shortcut) {
    const due=basic.registrations.filter(r=>r.active&&!r.paid);
    if(config.club.enabled || due.length!==1 || due[0].id!==shortcut.id || due[0].revision!==shortcut.revision)
      fail(409,'Confirma el importe familiar desde Reservas / cobros.');
  } else if(row.quoteToken!==body.quoteToken) fail(409,'Cambió el detalle del cobro. Actualiza y verifica el importe en el sistema de venta.');
  const result=confirmSalePayment(day,modules,{...body,quoteToken:basic.quoteToken},user,date,config);
  const payment=day.salesPayments.at(-1);
  Object.assign(payment,{at:new Date(at).toISOString(),quote:row.quote,clubVersion:1,clubToken:row.quoteToken,
    clubSnapshot:{name:config.club.name,enabled:config.club.enabled,minimum:config.club.minimum,days:config.club.days,previousBase:member?.base??null,activates:row.quote.activates}});
  const deadline=member?.entries.length ? Date.parse(member.entries.at(-1).at)+config.club.days*86400000 : undefined;
  await save({epoch:version,revision:config.revision,deadline});
  return {...result,total:row.quote.total};
}
