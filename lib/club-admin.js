import {profileId} from './declarations.js';
import {defaultClub,validateClub,promoVersion,promoText,fingerprint,pesos} from './club.js';
import {membership,epoch} from './club-store.js';
import {previewDay,historyForDay} from './club-history.js';
import {settings,defaultSettings,withRecord} from './settings.js';
import {redis,prefix,readDay,withDay} from './redis.js';
import {directoryId,listFamilies} from './customer-directory.js';
import {allDayDates,localDateTime,scanPage} from './reporting.js';
import {fail,dateParam} from './http.js';
import {randomUUID,createHmac,timingSafeEqual} from 'node:crypto';

const prefKey=id=>'club:promo:'+id;
const blankPromo=()=>({revision:0,accepted:false,history:[]});
export async function preference(id) {
  const raw=await redis('GET',prefix()+':'+prefKey(id));
  const p=raw?JSON.parse(raw):blankPromo();
  return {accepted:p.accepted===true,revision:p.revision,text:promoText,version:promoVersion};
}
export async function setPreference(id,b) {
  if(typeof b.accepted!=='boolean'||b.version!==promoVersion) fail(400,'Revisa la autorización promocional.');
  return withRecord(prefKey(id),blankPromo(),async(p,save)=>{
    if(p.revision!==b.revision) fail(409,'Tu preferencia cambió. Recarga para verla.');
    if(p.accepted!==b.accepted) {
      p.history.push({accepted:b.accepted,at:new Date().toISOString(),version:promoVersion,text:promoText,owner:id});
      p.accepted=b.accepted;p.revision++;await save(p,true);
    }
    return {accepted:p.accepted,revision:p.revision,text:promoText,version:promoVersion};
  });
}
export function publicPolicy(config) {
  const club=config.club||defaultClub();
  return {enabled:club.enabled,name:club.name,minimum:club.minimum,days:club.days,benefits:club.benefits,
    discounts:config.products.filter(p=>p.active && club.rates[p.id]>0).map(p=>({code:p.code,name:p.name,percent:club.rates[p.id]/100}))};
}
export async function familyClub(id,detail=false) {
  directoryId(id);
  const config=await settings(), m=await membership(id,config), policy=publicPolicy(config);
  const {entries,warnings,...summary}=m;
  return {policy,...summary,pending:warnings.length,...(detail?{entries,warnings}:{})};
}
export const exportHeaders=['nombre','rut','correo','telefono','estado_membresia','evaluado_utc','inicio_exclusivo_utc','fin_inclusivo_utc','minimo_clp','acumulado_base_clp','pagado_efectivo_clp','base_reconstruida_clp','advertencias','ultima_compra_utc','beneficios','descuentos','autorizacion_promocional','pagado_documentado_parcial_clp','evaluado_santiago'];
export async function memberPage(q,exporting=false) {
  const config=await settings(), policy=publicPolicy(config), version=await epoch();
  const at=q.at?Date.parse(q.at):Date.now();
  if(!Number.isFinite(at)||at>Date.now()+1000||Date.now()-at>3600000) fail(400,'Vuelve a iniciar la consulta para evaluar datos actuales.');
  const stamp=version+'.'+config.revision;
  if(q.stamp && q.stamp!==stamp) fail(409,'Cambió el historial o el catálogo. Repite la consulta.');
  const list=await listFamilies(exporting?'':q.q||'',q.cursor||'0'), rows=[];
  for(let i=0;i<list.families.length;i+=8) {
    const batch=await Promise.all(list.families.slice(i,i+8).map(async f=>{
      let valid=false;
      try{valid=profileId(f.adult.rut)===f.id;}catch{}
      if(!valid) return exporting?null:{id:f.id,name:f.adult.name,rut:f.adult.rut,active:false,pending:1,base:0,accepted:false};
      const [m,p]=await Promise.all([membership(f.id,config,at),preference(f.id)]);
      const warnings=[...m.warnings];
      if(m.paid===null) warnings.push('Hay importes reconstruidos sin total efectivamente pagado documentado.');
      if(!exporting) return {id:f.id,name:f.adult.name,rut:f.adult.rut,active:m.active,pending:m.warnings.length,base:m.base,accepted:p.accepted};
      if(!m.active || (q.consent==='1'&&!p.accepted)) return null;
      return [f.adult.name,f.adult.rut,f.adult.email,f.adult.phone,'Activa',m.evaluatedAt,m.start,m.end,policy.minimum,m.base,m.paid,m.reconstructed,warnings.join(' | '),m.last,policy.benefits,policy.discounts.map(p=>p.code+' '+p.percent+'%').join(' | '),p.accepted?'Sí':'No',m.knownPaid,localDateTime(m.evaluatedAt)];
    }));
    rows.push(...batch.filter(Boolean));
  }
  if(await epoch()!==version || (await settings()).revision!==config.revision) fail(409,'Cambió el historial. Vuelve a consultar.');
  return {cursor:list.cursor,at:new Date(at).toISOString(),stamp,rows,...(exporting?{headers:exportHeaders}:{})};
}
function needImport(day) {
  if(day.isTest===true || day.test===true || day.archived===true)return false;
  const history=day.clubHistory;
  const knownReceipts=new Set(history?.importedReceiptIds||[]);
  const receipts=day.salesPayments||[];
  if(receipts.some(p=>p.clubVersion!==1 && !knownReceipts.has(p.id))) return true;
  const covered=new Set([...receipts,...(history?.legacy||[]),...(history?.pending||[])].flatMap(p=>p.registrationIds||[]));
  return (day.registrations||[]).some(r=>r.paid===true && !r.isTest && !r.test && !r.archived && !covered.has(r.id));
}
function signCoverage(cursor,at,stamp) {
  return createHmac('sha256',process.env.AUTH_SECRET).update(JSON.stringify(['club-history-coverage',cursor,at,stamp])).digest('hex');
}
async function coverageStamp(){const [v,c]=await Promise.all([epoch(),settings()]);return v+'.'+c.revision;}
function validCoverage(proof,cursor,stamp) {
  if(!proof || typeof proof.mac!=='string' || !/^[a-f0-9]{64}$/.test(proof.mac) || !Number.isSafeInteger(proof.at) || Date.now()-proof.at>1800000 || proof.at>Date.now()) return false;
  return timingSafeEqual(Buffer.from(proof.mac,'hex'),Buffer.from(signCoverage(cursor,proof.at,stamp),'hex'));
}
export async function coveragePage(q) {
  const cursor=q.cursor||'0', stamp=await coverageStamp();
  const at=cursor==='0'?Date.now():Number(q.at);
  if(cursor!=='0' && !validCoverage({at,mac:q.mac},cursor,stamp))fail(409,'Cambió el historial durante la revisión. Reintenta la activación.');
  const page=await historicalDates(cursor);
  const open=page.dates.find(d=>d.pending);
  if(open)fail(409,'Primero revisa y procesa el historial de '+open.date+'. Usa Reconstrucción de pagos.');
  if(await coverageStamp()!==stamp)fail(409,'Cambió el historial durante la revisión. Reintenta la activación.');
  return {cursor:page.cursor,at,mac:signCoverage(page.cursor==='0'?'finished':page.cursor,at,stamp)};
}
export async function savePolicy(b,user) {
  const config=await settings(), policy=validateClub(b.club,config.products);
  if(policy.enabled && !config.club.enabled) {
    if(b.coverage){
      if(!validCoverage(b.coverage,'finished',await coverageStamp()))fail(409,'La revisión del historial venció. Reintenta la activación.');
    } else {
    const days=await allDayDates({from:'0000',to:'9999'});
    for(let i=0;i<days.length;i+=10) {
      const batch=days.slice(i,i+10), data=await Promise.all(batch.map(readDay)), ix=data.findIndex(needImport);
      if(ix>=0) fail(409,'Primero revisa y procesa el historial de '+batch[ix]+'. Usa Reconstrucción de pagos.');
    }
  }
  }
  return withRecord('settings',defaultSettings(),async(current,save)=>{
    if(current.revision!==b.revision) fail(409,'La configuración cambió. Recarga la página.');
    const next={...current,club:policy,revision:current.revision+1,updatedBy:user.username,updatedAt:new Date().toISOString()};
    await save(next);return {ok:true,config:next};
  });
}
function describePreview(p) {
  return {date:p.date,digest:p.digest,additions:p.additions.length+p.receiptAdditions.length,
    records:p.records.map(({id,owner,source,at,base,discount,paid,issue,registrationIds,products,refunds,refunded})=>({id,owner,source,at,base,discount,paid,issue,registrationIds,products,refunds,refunded}))};
}
export async function historicalPreview(date) {
  dateParam(date);
  const [day,config]=await Promise.all([readDay(date),settings()]);
  return {...describePreview(previewDay(day,date,config)),backup:day.clubHistory?.lastDigest||null};
}
export async function historicalDates(cursor) {
  const page=await scanPage('day',cursor||'0');
  const dates=await Promise.all(page.keys.map(async k=>{const date=k.slice(-10),day=await readDay(date);return {date,pending:needImport(day)};}));
  return {dates,cursor:page.cursor};
}
export async function applyHistory(b,user) {
  const date=dateParam(b.date);
  if(typeof b.digest!=='string'||!/^[a-f0-9]{64}$/.test(b.digest)) fail(400,'Primero genera la vista previa.');
  return withDay(date,async(day,save)=>{
    if(day.clubHistory?.lastDigest===b.digest) return {ok:true,repeated:true};
    const config=await settings(), p=previewDay(day,date,config);
    if(p.digest!==b.digest) fail(409,'La jornada o el catálogo cambió. Genera otra vista previa.');
    if(day.clubHistory && !p.additions.length && !p.receiptAdditions.length && day.clubHistory.projectionDigest===historyDigest(p.records)) return {ok:true,repeated:true};
    const backup={schema:1,date,at:new Date().toISOString(),by:user.username,day:structuredClone(day),catalog:config.products,catalogRevision:config.revision};
    const at=backup.at, previous=day.clubHistory?.legacy||[];
    day.clubHistory={version:1,lastDigest:b.digest,at,by:user.username,projectionDigest:historyDigest(p.records),
      importedReceiptIds:(day.salesPayments||[]).map(p=>p.id),pending:p.records.filter(r=>r.issue),receiptDetails:[...(day.clubHistory?.receiptDetails||[]),...p.receiptAdditions.map(r=>({...r,reconstructedAt:at,reconstructedBy:user.username}))],
      legacy:[...previous,...p.additions.map(r=>({...r,reconstructedAt:at,reconstructedBy:user.username}))]};
    await save({revision:config.revision,backup,digest:b.digest,reindex:true});
    return {ok:true,added:p.additions.length+p.receiptAdditions.length,backup:b.digest};
  });
}
const historyDigest=records=>fingerprint(records.map(({reconstructedAt,reconstructedBy,...r})=>r));
export async function previewBackup(date,digest,user) {
  dateParam(date);
  const [day,config]=await Promise.all([readDay(date),settings()]);
  if(previewDay(day,date,config).digest!==digest) fail(409,'Cambió la vista previa. Actualiza la jornada antes de descargar el respaldo.');
  return {schema:1,date,at:new Date().toISOString(),by:user.username,day,catalog:config.products,catalogRevision:config.revision};
}
export async function downloadBackup(date,digest) {
  dateParam(date);
  if(!/^[a-f0-9]{64}$/.test(digest||'')) fail(400,'Respaldo inválido.');
  const raw=await redis('GET',prefix()+':club:backup:'+date+':'+digest);
  if(!raw) fail(404,'No se encontró el respaldo.');
  return JSON.parse(raw);
}
export async function recordRefund(b,user) {
  const date=dateParam(b.date);
  if(typeof b.reason!=='string'||!b.reason.trim()||b.reason.length>200||typeof b.requestId!=='string'||!/^[0-9a-f-]{36}$/.test(b.requestId)) fail(400,'Indica la referencia de la devolución.');
  return withDay(date,async(day,save)=>{
    const prior=(day.clubRefunds||[]).find(r=>r.requestId===b.requestId);
    if(prior){if(prior.purchaseId!==b.purchaseId || prior.reason!==b.reason.trim() || (b.full!==true && (prior.base!==b.base || prior.paid!==b.paid)))fail(409,'Referencia reutilizada.');return {ok:true,repeated:true};}
    const record=historyForDay(day,date,null).find(r=>r.id===b.purchaseId);
    if(!record || record.issue || record.refunded) fail(409,'La compra cambió o ya tiene una devolución.');
    const previous=record.refunds||[];
    const remainingBase=record.base-previous.reduce((n,r)=>n+r.base,0);
    const remainingPaid=record.paid===null?null:record.paid-previous.reduce((n,r)=>n+r.paid,0);
    if(b.expectedBase!==remainingBase||b.expectedPaid!==remainingPaid) fail(409,'La compra cambió. Revisa el saldo antes de confirmar.');
    const full=b.full===true;
    const base=full?remainingBase:b.base, paid=full?remainingPaid:b.paid;
    if(!full && (remainingPaid===null || !pesos(base)||!pesos(paid)||(!base&&!paid)||base>remainingBase||paid>remainingPaid||paid>base||remainingPaid-paid>remainingBase-base))
      fail(400,'Revisa la base devuelta y los pesos efectivamente reembolsados frente al comprobante.');
    day.clubRefunds||=[];
    day.clubRefunds.push({id:randomUUID(),requestId:b.requestId,purchaseId:record.id,at:new Date().toISOString(),by:user.username,reason:b.reason.trim(),full:full||(base===remainingBase&&paid===remainingPaid),base,paid});
    await save({});return {ok:true};
  });
}
