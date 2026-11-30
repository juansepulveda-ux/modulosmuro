import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {defaultClub,evaluate,priceClub,validateClub,promoVersion} from '../lib/club.js';
import {historyForDay,previewDay} from '../lib/club-history.js';
import {makeSaleRows} from '../lib/sales.js';
import {membership,decorate,epoch} from '../lib/club-store.js';
import {coveragePage,recordRefund,applyHistory,historicalPreview,downloadBackup,savePolicy,preference,setPreference,memberPage,exportHeaders} from '../lib/club-admin.js';
import {checkout} from '../lib/club-checkout.js';
import {emptyDay,withDay,readDay} from '../lib/redis.js';
import {defaultSettings,settings} from '../lib/settings.js';
import {profileId} from '../lib/declarations.js';
import {setupEnvironment,fixtures} from './fixtures.js';
import adminApi from '../api/configuracion.js';
import customers from '../api/clientes.js';
import directory from '../api/declaraciones.js';
import auth from '../api/auth.js';
import {workbook} from '../assets/xlsx.js';
setupEnvironment();
const owner=profileId('12345678-5'), other='a'.repeat(64), date='2026-11-20';
const seller={role:'vendedor',username:'ventas'}, admin={role:'admin',username:'admin'};
const policy={...defaultClub(),enabled:true,minimum:50000,rates:{63:1000,66:1250}};
const at=new Date(Date.now()-3600000).toISOString();
const newReg=(data={})=>({id:randomUUID(),name:'Nombre igual',activities:['muro'],moduleKey:'muro:600',paid:true,payment:{at},customerId:owner,personId:'self',revision:1,...data});
const day=(...regs)=>({...emptyDay(),registrations:regs});
const original=(r,amount=40000)=>({id:randomUUID(),groupKey:'customer:'+r.customerId,at,quote:{lines:[{id:'63',code:'MEM',price:amount,name:'Muro',quantity:1,subtotal:amount,activities:['muro'],participants:['Adulto']}],total:amount},registrationIds:[r.id]});
const setup=t=>{const f=fixtures();f.install();t.after(()=>f.restore());return f;};
const seed=(f,k,v)=>f.redisCommand(['SET','demo:'+k,JSON.stringify(v)]);
const migrate=async d=>{const p=await historicalPreview(d);return applyHistory({date:d,digest:p.digest},admin);};
const basicQuote=(base,quantity=1)=>({total:base*quantity,lines:[{id:'63',price:base,subtotal:base*quantity,quantity}],unmapped:[]});
const rec=(opts={})=>({id:randomUUID(),at,source:'recorded',base:40000,paid:40000,...opts});

test('club apagado por defecto, ejemplos no se activan y validación de porcentajes',()=>{
  assert.deepEqual(defaultClub(),{enabled:false,name:'Club de beneficios',minimum:null,days:30,rates:{},benefits:''});
  assert.throws(()=>validateClub({...defaultClub(),enabled:true},defaultSettings().products),/mínimo/);
  assert.throws(()=>validateClub({...policy,rates:{63:-3}},defaultSettings().products),/porcentajes/);
  assert.equal(priceClub(basicQuote(15000),{base:40000},defaultClub()).discount,0);
});
test('ventana exacta de 30×24 horas, extremo inclusivo, cambio de hora y umbral exacto',()=>{
  const now=Date.parse('2026-09-21T12:01:00-03:00'), start=now-30*86400000;
  const records=[start,start+1,now,now+1].map((v,i)=>rec({base:[99999,40000,10000,99999][i],paid:0,at:new Date(v).toISOString()}));
  const m=evaluate(records,policy,now);assert.equal(m.base,50000);assert.equal(m.active,true);
  assert.equal(evaluate(records,policy,now+1+30*86400000).active,false);
  assert.equal(evaluate(records,{...policy,days:1},now).base,10000);
});
test('descuento en compra activadora, importe base familiar y redondeo CLP por unidad',()=>{
  const m=evaluate([rec()],policy);const q=priceClub(basicQuote(15000),m,policy);
  assert.deepEqual([q.activates,q.base,q.discount,q.total],[true,15000,1500,13500]);
  assert.equal(priceClub(basicQuote(10000),m,policy).activates,true);
  assert.equal(priceClub(basicQuote(9999),m,policy).discount,0);
  assert.equal(priceClub(basicQuote(15,2),{active:true,base:60000},policy).discount,4);
  assert.equal(evaluate([rec(),rec({base:q.base,paid:q.total})],policy).base,55000);
});
test('paquetes por persona y día entre horarios; homónimos, impagos, pruebas y archivos',()=>{
  const a=newReg(),b=newReg({activities:['airtrail'],moduleKey:'airtrail:720'}),kid=newReg({personId:'menor'}),foreign=newReg({customerId:other}),cancelled=newReg({personId:'otro',status:'cancelled'}),arch=newReg();
  const d=day(a,b,kid,foreign,cancelled,newReg({paid:false}),newReg({isTest:true}));
  d.archives=[{registrations:[arch]}];
  const p=previewDay(d,date,defaultSettings()), rows=p.additions;
  assert.equal(rows.length,4);assert.equal(rows.find(r=>r.registrationIds.includes(a.id)).base,22400);
  assert.equal(rows.filter(r=>r.owner===owner).reduce((n,r)=>n+r.base,0),60200);
  assert.ok(rows.every(r=>r.paid===null && r.version===1));
});
test('comprobantes prevalecen; faltas de fecha, identidad y comprobante enlazado quedan pendientes',()=>{
  const a=newReg(),b=newReg({personId:'kid',payment:null}),c=newReg({customerId:null}),e=newReg({payment:{at,saleId:'perdido'},personId:'otro'});
  const d=day(a,b,c,e);d.salesPayments=[original(a,12345)];
  const p=previewDay(d,date,defaultSettings());assert.equal(p.records.filter(r=>r.issue).length,3);
  assert.equal(p.records.find(r=>r.source==='recorded').base,12345);assert.equal(p.additions.length,0);
});
test('detalles e importes ausentes se reconstruyen sin sustituir los originales',()=>{
  const a=newReg(),b=newReg({personId:'kid',activities:['airtrail']});const d=day(a,b),p1=original(a),p2=original(b);
  p1.quote={total:11000};p2.quote={};d.salesPayments=[p1,p2];
  const p=previewDay(d,date,defaultSettings());
  assert.equal(p.receiptAdditions.length,2);
  assert.deepEqual(p.receiptAdditions.map(r=>[r.base,r.paid,r.products[0].code]),[[11000,11000,'MEM'],[16900,null,'MEA']]);
  assert.deepEqual(d.salesPayments[1].quote,{});
});
test('duplicados en jornada y entre jornadas no suman, ni comprobantes mixtos archivados',()=>{
  const a=newReg(),b=newReg();let d=day(a);d.salesPayments=[original(a),original(a)];
  assert.ok(historyForDay(d,date,null).every(r=>r.issue));
  const m=evaluate([rec({registrationIds:[a.id]}),rec({registrationIds:[a.id]})],policy);
  assert.equal(m.base,0);assert.equal(m.warnings.length,2);
  const p=original(a);p.registrationIds.push(b.id);d=day(a);d.salesPayments=[p];d.archives=[{registrations:[b]}];
  assert.match(historyForDay(d,date,null)[0].issue,/mixto/);
});
test('vista previa de solo lectura, respaldo exacto, reintento, precio congelado y devolución total',async t=>{
  const f=setup(t),r=newReg(),d=day(r);seed(f,'day:'+date,d);seed(f,'declaration:immutable',{signature:['intacta']});
  const originalKeys=f.store.size,p=await historicalPreview(date);assert.equal(f.store.size,originalKeys);
  await assert.rejects(savePolicy({club:policy,revision:0},admin),/procesa/);
  await applyHistory({date,digest:p.digest},admin);const copy=await downloadBackup(date,p.digest);
  assert.deepEqual(copy.day,d);assert.ok((await applyHistory({date,digest:p.digest},admin)).repeated);
  const version=await epoch();await migrate(date);assert.equal(await epoch(),version);
  const config=await settings();config.products.find(p=>p.id==='63').price=99999;config.revision++;seed(f,'settings',config);
  await migrate(date);let m=await membership(owner,config);
  assert.deepEqual([m.base,m.reconstructed,m.paid],[18900,18900,null]);
  const frozen=(await readDay(date)).clubHistory.legacy[0];assert.equal(frozen.products[0].price,18900);assert.ok(frozen.reconstructedAt);
  const saleRow=makeSaleRows(await readDay(date),new Map(),config)[0];assert.equal(saleRow.paidSummary.total,18900);
  const body={date,purchaseId:frozen.id,reason:'NC PRUEBA',requestId:randomUUID(),expectedBase:18900,expectedPaid:null,full:true};
  await recordRefund(body,admin);assert.ok((await recordRefund(body,admin)).repeated);
  assert.equal((await membership(owner,config)).base,0);assert.equal((await readDay(date)).registrations[0].paid,true);
  assert.equal(f.redisCommand(['GET','demo:declaration:immutable']),'{"signature":["intacta"]}');
});
test('cambio después de la vista previa aborta sin aplicar',async t=>{
  const f=setup(t),d=day(newReg());seed(f,'day:'+date,d);const p=await historicalPreview(date);d.version++;seed(f,'day:'+date,d);
  await assert.rejects(applyHistory({date,digest:p.digest},admin),/cambió/);
  assert.equal((await readDay(date)).clubHistory,undefined);
});
test('anulación no devuelve dinero; reembolso parcial confirmado deduce la base y lo cobrado; archivo y restauración',async t=>{
  const f=setup(t),r=newReg({status:'cancelled'}),d=day(r),p=original(r,9000);p.quote.base=10000;p.quote.discount=1000;d.salesPayments=[p];
  seed(f,'day:'+date,d);await migrate(date);const config=await settings();
  assert.equal((await membership(owner,config)).base,10000);
  const refund={date,purchaseId:p.id,requestId:randomUUID(),reason:'NC 1',full:false,base:5000,paid:4500,expectedBase:10000,expectedPaid:9000};
  await recordRefund(refund,admin);const net=await membership(owner,config);assert.equal(net.base,5000);assert.equal(net.paid,4500);
  assert.ok((await recordRefund(refund,admin)).repeated);
  await withDay(date,async(d,save)=>{d.archives=[{registrations:d.registrations}];d.registrations=[];await save();});
  assert.equal((await membership(owner,config)).base,0);
  await withDay(date,async(d,save)=>{d.registrations=d.archives[0].registrations;d.archives[0].restoredAt=at;await save();});
  assert.equal((await membership(owner,config)).base,5000);
});
async function quoted(date,config){
  const row=makeSaleRows(await readDay(date),new Map(),config)[0];
  return decorate(row,await membership(owner,config),config);
}
const pay=(date,row)=>withDay(date,(d,save)=>checkout(d,[],{groupKey:row.key,quoteToken:row.quoteToken,externalReference:'demo',total:1},seller,date,save));
test('dos cajeros, mismo pago: recibo idéntico en reintentos y montos calculados por servidor',async t=>{
  const f=setup(t),r=newReg({paid:false}),d=day(r),config=defaultSettings();config.club={...policy,minimum:18900};
  seed(f,'settings',config);seed(f,'day:'+date,d);const row=await quoted(date,config);
  assert.equal(row.quote.activates,true);const [a,b]=await Promise.all([pay(date,row),pay(date,row)]);
  assert.equal(a.paymentId,b.paymentId);assert.equal((await readDay(date)).salesPayments.length,1);
  const m=await membership(owner,config);assert.deepEqual([m.active,m.base,m.paid],[true,18900,17010]);
});
test('dos jornadas concurrentes de la misma familia y cambios de catálogo invalidan cotizaciones',async t=>{
  const f=setup(t),config=defaultSettings();config.club={...policy,minimum:30000};seed(f,'settings',config);
  const next='2026-11-21';for(const d of [date,next])seed(f,'day:'+d,day(newReg({paid:false})));
  const [a,b]=await Promise.all([quoted(date,config),quoted(next,config)]);
  const outcomes=await Promise.allSettled([pay(date,a),pay(next,b)]);
  assert.equal(outcomes.filter(x=>x.status==='fulfilled').length,1);
  const remaining=outcomes[0].status==='rejected'?date:next;
  const revised=await quoted(remaining,config);assert.equal(revised.quote.activates,true);
  config.revision++;config.products[0].price=17000;seed(f,'settings',config);
  await assert.rejects(pay(remaining,revised),/Cambió/);
  const fresh=await quoted(remaining,config);await pay(remaining,fresh);
  const m=await membership(owner,config);assert.equal(m.base,35900);assert.equal(m.paid,34200);
});
test('preferencia separada, exportación de activos y campañas, fechas y columnas estables',async t=>{
  const f=setup(t),config=defaultSettings();config.club={...policy,minimum:100};seed(f,'settings',config);
  seed(f,'customer:'+owner,{adult:{rut:'12345678-5',name:'Adulto',email:'test@example.invalid',phone:'+56000'},children:[]});
  const r=newReg();seed(f,'day:'+date,day(r));await migrate(date);
  assert.equal((await preference(owner)).accepted,false);
  assert.deepEqual((await memberPage({consent:'1'},true)).rows,[]);
  const all=await memberPage({},true),row=all.rows[0];assert.equal(row.length,exportHeaders.length);
  assert.equal(row[10],null);assert.equal(row[11],18900);assert.equal(row[16],'No');
  const blob=workbook([{name:'Miembros activos',headers:all.headers,rows:all.rows}]);
  assert.equal(new DataView(await blob.arrayBuffer()).getUint32(0,true),0x04034b50);
  await setPreference(owner,{accepted:true,revision:0,version:promoVersion});
  assert.equal((await memberPage({consent:'1'},true)).rows[0][16],'Sí');
  await setPreference(owner,{accepted:false,revision:1,version:promoVersion});
  assert.equal((await memberPage({consent:'1'},true)).rows.length,0);
});
async function call(handler,{body,query={},cookie=''}={}){
  const req={method:body?'POST':'GET',body,query,headers:{host:'demo',origin:'http://demo','content-type':'application/json',cookie}};
  const result={};await handler(req,{status(s){result.status=s;return this;},setHeader(k,v){if(k==='Set-Cookie')result.cookie=v.split(';')[0];},json(payload){result.body=payload;}});
  return result;
}
test('sesiones de cliente y permisos reales por endpoint',async t=>{
  setup(t);
  const login=async username=>(await call(auth,{body:{username,password:'Demo123!'}})).cookie;
  const seller=await login('demo-ventas'),reception=await login('demo-recepcion');
  assert.equal((await call(customers,{query:{action:'club'}})).status,401);
  assert.equal((await call(customers,{body:{action:'club-promo',accepted:true}})).status,401);
  for(const cookie of [seller,reception]) {
    for(const action of ['club-export','club-members','club-backup','club-preview'])assert.equal((await call(adminApi,{query:{action},cookie})).status,403);
    for(const action of ['club-apply','club-settings','club-refund'])assert.equal((await call(adminApi,{body:{action},cookie})).status,403);
  }
  assert.equal((await call(directory,{query:{action:'club-family',id:owner},cookie:reception})).status,403);
  assert.equal((await call(directory,{query:{action:'club-family',id:owner},cookie:seller})).status,200);
  const session=await call(customers,{body:{action:'access',rut:'12345678-5',firstVisit:true,accessMode:'password',password:'Prueba-club-123'}});
  const own=await call(customers,{query:{action:'club',id:other},cookie:session.cookie});assert.equal(own.status,200);assert.equal(own.body.membership.entries,undefined);
});

test('activación paginada comprueba el historial y la revisión del catálogo',async t=>{
  const f=setup(t);seed(f,'day:'+date,day(newReg()));
  await assert.rejects(coveragePage({}),/procesa/);await migrate(date);
  const p=await coveragePage({});assert.equal(p.cursor,'0');
  await assert.rejects(savePolicy({coverage:{at:p.at,mac:'0'.repeat(64)},club:policy,revision:0},admin),/revisión/);
  const saved=await savePolicy({coverage:p,club:policy,revision:0},admin);assert.ok(saved.config.club.enabled);
});
test('un monto antiguo documentado se conserva y se distingue del precio reconstruido',()=>{
  const r=newReg({payment:{at,amount:16000}});
  const p=previewDay(day(r),date,defaultSettings()).additions[0], m=evaluate([p],policy);
  assert.deepEqual([p.products[0].price,m.base,m.paid,m.reconstructed],[18900,16000,16000,0]);
  const partial=previewDay(day(r,newReg({activities:['airtrail']})),date,defaultSettings());
  assert.match(partial.records[0].issue,/parcial/);
});
test('cambio de autorización invalida una exportación que ya estaba en curso',async t=>{
  setup(t);const p=await memberPage({},true);
  await setPreference(owner,{accepted:true,revision:0,version:promoVersion});
  await assert.rejects(memberPage({stamp:p.stamp,at:p.at},true),/Repite/);
});
