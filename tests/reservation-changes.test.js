import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import bookings from '../api/inscripciones.js';
import auth from '../api/auth.js';
import {emptyDay} from '../lib/redis.js';
import {defaultSettings} from '../lib/settings.js';
import {profileId} from '../lib/declarations.js';
import {fixtures,setupEnvironment,demoPlans} from './fixtures.js';

setupEnvironment();
const date='2026-11-24', now=date+'T12:00:00Z', owner=profileId('12345678-5');
async function request(handler,{cookie='',body,query={}}) {
  let status=200,result;
  const headers={};
  const req={method:body?'POST':'GET',query,body,headers:{host:'localhost',origin:'http://localhost','content-type':'application/json',cookie}};
  const res={status(n){status=n;return this;},setHeader(k,v){headers[k]=v;},json(value){result=value;}};
  await handler(req,res);return {status,body:result,headers};
}
function success(response) {
  assert.equal(response.status,200,JSON.stringify(response.body));return response.body;
}
async function scene(t) {
  const f=fixtures();f.install();t.after(()=>f.restore());
  t.mock.timers.enable({apis:['Date'],now:Date.parse(now)});
  const write=(key,data)=>f.redisCommand(['SET','demo:'+key,JSON.stringify(data)]);
  const read=key=>JSON.parse(f.redisCommand(['GET','demo:'+key]));
  for(const [type,plan] of Object.entries(demoPlans()))f.setFile('data/'+type+'/'+date+'.json',plan);
  const kid=randomUUID(),doc={id:randomUUID(),owner,date,mode:'both',signedAt:now,signature:[[[2,4],[6,8]]],
    adult:{rut:'12345678-5',name:'Andrea',birthDate:'1991-01-01'},children:[{id:kid,name:'Pedro',birthDate:'2016-06-02'}]};
  write('declaration:'+doc.id,doc);
  const anchor={id:randomUUID(),customerId:owner,personId:kid,declarationId:doc.id,orderId:randomUUID(),revision:1,
    name:'Pedro',age:10,activities:['muro'],moduleKey:'muro:600',createdAt:now,status:'active',paid:false,checkin:null,history:[]};
  const day={...emptyDay(),defaults:{muro:3,airtrail:3,tirolesa:3},registrations:[anchor]};
  const putDay=d=>write('day:'+date,d);
  const getDay=()=>read('day:'+date);
  putDay(day);
  async function login(username) {
    const r=await request(auth,{body:{username,password:'Demo123!'}});success(r);
    return r.headers['Set-Cookie'].split(';')[0];
  }
  const [reception,seller]=await Promise.all([login('demo-recepcion'),login('demo-ventas')]);
  const open=(id=anchor.id)=>request(bookings,{cookie:reception,query:{action:'sale-editor',date,anchorId:id}});
  const items=(reg=anchor)=>({id:reg.id,moduleKey:reg.moduleKey,activities:reg.activities});
  const reserve=(minute=660,activities=['tirolesa'])=>({id:randomUUID(),moduleKey:'airtrail:'+minute,activities});
  const preview=(state,selection,extra={})=>request(bookings,{cookie:reception,body:{action:'sale-edit-preview',date,anchorId:anchor.id,state,items:selection,...extra}});
  const save=(state,selection,review,requestId=randomUUID(),extra={})=>request(bookings,{cookie:reception,body:{action:'sale-edit-save',date,anchorId:anchor.id,state,items:selection,review,requestId,...extra}});
  const sales=(cookie=seller)=>request(bookings,{cookie,query:{action:'sales',date}});
  const pay=(row,cookie=seller)=>request(bookings,{cookie,body:{action:'sale-payment',date,groupKey:row.key,quoteToken:row.quoteToken,externalReference:'Caja de prueba'}});
  return {f,day,doc,anchor,read,write,getDay,putDay,open,items,reserve,preview,save,sales,pay,reception};
}

test('recepción agrega Tirolesa a Muro del menor, revisa el pack y conserva la firma y el permiso de caja',async t=>{
  const s=await scene(t);
  const list=success(await s.sales(s.reception));assert.equal(list.canPay,false);assert.equal(list.rows[0].registrations[0].canAdjust,true);
  const model=success(await s.open());assert.equal(model.person,'Pedro');assert.ok(model.slots.some(x=>x.key==='airtrail:660'&&x.free.tirolesa===3));
  const selection=[s.items(),s.reserve()],p=success(await s.preview(model.state,selection));
  assert.deepEqual([p.before,p.base,p.discount,p.after,p.lines[0].code],[18900,22400,0,22400,'MEMT']);
  assert.deepEqual(s.getDay(),s.day);
  const id=randomUUID();
  const both=await Promise.all([s.save(model.state,selection,p.review,id),s.save(model.state,selection,p.review,id)]);
  both.forEach(success);assert.ok(both.some(r=>r.body.repeated));
  const saved=s.getDay();assert.equal(saved.registrations.length,2);
  const extra=saved.registrations[1];assert.deepEqual([extra.moduleKey,extra.personId,extra.orderId,extra.declarationId,extra.paid],['airtrail:660',s.anchor.personId,s.anchor.orderId,s.doc.id,false]);
  assert.deepEqual(s.read('declaration:'+s.doc.id),s.doc);
  const row=success(await s.sales()).rows[0];assert.equal(row.quote.total,22400);
  assert.equal((await s.pay(row,s.reception)).status,403);assert.equal(success(await s.pay(row)).total,22400);
  assert.deepEqual(new Set(s.getDay().salesPayments[0].registrationIds),new Set(selection.map(r=>r.id)));
});

test('cambia el producto y horario, quita una línea y conserva los otros integrantes y pedidos',async t=>{
  const s=await scene(t),extra={...s.anchor,id:randomUUID(),moduleKey:'airtrail:660',activities:['tirolesa']};
  const sibling={...s.anchor,id:randomUUID(),personId:'self',name:'Andrea'};
  const otherOrder={...s.anchor,id:randomUUID(),orderId:randomUUID(),moduleKey:'muro:690'};
  s.day.registrations.push(extra,sibling,otherOrder);s.putDay(s.day);
  const model=success(await s.open());assert.deepEqual(model.entries.map(e=>e.id),[s.anchor.id,extra.id]);
  const selection=[{id:extra.id,moduleKey:'airtrail:630',activities:['airtrail','tirolesa']}];
  const p=success(await s.preview(model.state,selection));
  success(await s.save(model.state,selection,p.review));
  const saved=s.getDay().registrations;
  assert.equal(saved[0].status,'cancelled');assert.equal(saved[0].cancellation.reason,'reservation_change');
  assert.deepEqual(saved[1].activities,['airtrail','tirolesa']);assert.equal(saved[1].moduleKey,'airtrail:630');
  assert.deepEqual(saved[1].history.at(-1).before,{moduleKey:'airtrail:660',activities:['tirolesa']});
  assert.deepEqual(saved.slice(2),[sibling,otherOrder]);
});

test('un pago previo queda intacto y solo la actividad adicional pasa a cobro',async t=>{
  const s=await scene(t);
  success(await s.pay(success(await s.sales()).rows[0]));
  const original=s.getDay().salesPayments[0],m=success(await s.open());
  assert.equal(m.entries[0].reason,'Pago registrado');
  assert.equal((await s.preview(m.state,[s.items(),s.reserve()])).status,409);
  const selection=[s.reserve()];const p=success(await s.preview(m.state,selection));
  assert.deepEqual([p.before,p.after,p.lines[0].code],[0,15900,'MET']);
  success(await s.save(m.state,selection,p.review));
  assert.deepEqual(s.getDay().salesPayments,[original]);assert.equal(s.getDay().registrations[0].paid,true);
  const row=success(await s.sales()).rows[0];assert.equal(row.status,'partial');
  success(await s.pay(row));const receipts=s.getDay().salesPayments;
  assert.deepEqual(receipts[0],original);assert.deepEqual(receipts[1].registrationIds,[selection[0].id]);
});

test('cupos, bloqueo, combinación incompatible y cruces inclusive con otro pedido',async t=>{
  const s=await scene(t);const other={...s.anchor,id:randomUUID(),orderId:randomUUID(),moduleKey:'muro:690'};
  s.day.registrations.push(other);s.putDay(s.day);
  const m=success(await s.open());
  const clash=await s.preview(m.state,[s.items(),s.reserve(630)]);
  assert.equal(clash.status,409);assert.match(clash.body.error,/horario/);
  assert.equal((await s.preview(m.state,[s.items(),s.reserve(660)])).status,409);
  assert.equal((await s.preview(m.state,[{...s.items(),activities:['tirolesa']}])).status,400);
  assert.equal((await s.preview(m.state,[])).status,400);
  assert.equal((await s.preview(m.state,[s.items(other)])).status,409);
  s.day.registrations.pop();s.putDay(s.day);
  const selection=[s.items(),s.reserve()];const p=success(await s.preview(m.state,selection));
  s.day.blocks['airtrail:660']={blocked:true};s.putDay(s.day);
  assert.equal((await s.save(m.state,selection,p.review)).status,409);
  delete s.day.blocks['airtrail:660'];s.day.overrides['airtrail:660']={tirolesa:0};s.putDay(s.day);
  const filled=await s.save(m.state,selection,p.review);assert.equal(filled.status,409);assert.match(filled.body.error,/cupos/);
  assert.deepEqual(s.getDay(),s.day);
});

test('la vista previa caduca si cambia el horario, el estado de pago o el precio del club',async t=>{
  const s=await scene(t),m=success(await s.open()),selection=[s.items(),s.reserve()];
  const p=success(await s.preview(m.state,selection));const config=defaultSettings();config.revision++;
  config.club={...config.club,enabled:true,minimum:22400,rates:{67:1000}};s.write('settings',config);
  assert.equal((await s.save(m.state,selection,p.review)).status,409);
  const updated=success(await s.preview(m.state,selection));assert.deepEqual([updated.base,updated.discount,updated.after],[22400,2240,20160]);
  s.day.registrations[0].paid=true;s.putDay(s.day);assert.equal((await s.save(m.state,selection,updated.review)).status,409);
  s.day.registrations[0].paid=false;s.putDay(s.day);
  t.mock.timers.setTime(Date.parse(date+'T13:20:00Z'));
  const late=success(await s.open());assert.equal(late.entries[0].reason,'Horario cerrado');
  assert.equal((await s.save(m.state,selection,updated.review)).status,409);assert.deepEqual(s.getDay(),s.day);
});

test('dos familias intentan agregar el último cupo, solo una reserva lo obtiene',async t=>{
  const s=await scene(t);const doc={...s.doc,id:randomUUID(),owner:profileId('11111111-1')};
  s.write('declaration:'+doc.id,doc);
  const guest={...s.anchor,id:randomUUID(),customerId:doc.owner,orderId:randomUUID(),declarationId:doc.id};
  s.day.registrations.push(guest);s.day.defaults.tirolesa=1;s.putDay(s.day);
  const submit=async anchor=>{
    const m=success(await s.open(anchor.id)),items=[s.items(anchor),s.reserve()],args={anchorId:anchor.id};
    const p=success(await s.preview(m.state,items,args));
    return ()=>s.save(m.state,items,p.review,randomUUID(),args);
  };
  const attempts=await Promise.all([submit(s.anchor),submit(guest)]);
  const results=await Promise.all(attempts.map(go=>go()));assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
  assert.equal(s.getDay().registrations.filter(r=>r.moduleKey==='airtrail:660').length,1);
});

test('identidad y declaración de la jornada, check-in y confirmación de edad',async t=>{
  const s=await scene(t);assert.equal((await request(bookings,{query:{action:'sale-editor',date,anchorId:s.anchor.id}})).status,401);
  const key='declaration:'+s.doc.id;
  for(const altered of [{date:'2026-11-23'},{signature:[]},{owner:'otro'},{children:[]}]) {
    s.write(key,{...s.doc,...altered});
    assert.equal((await s.open()).status,409);assert.equal(success(await s.sales()).rows[0].registrations[0].canAdjust,false);
  }
  s.doc.children[0].birthDate='2023-01-15';s.write(key,s.doc);
  s.day.registrations[0].checkin={at:now,by:'recepción'};s.putDay(s.day);
  const m=success(await s.open());assert.equal(m.entries[0].reason,'Con check-in');assert.ok(m.ageWarning);
  const selection=[s.reserve()];assert.equal((await s.preview(m.state,selection)).status,400);
  const p=success(await s.preview(m.state,selection,{ageWarningAccepted:true}));
  success(await s.save(m.state,selection,p.review,randomUUID(),{ageWarningAccepted:true}));
  assert.deepEqual(s.getDay().registrations[0].checkin,{at:now,by:'recepción'});
});

test('la revisión caduca si el planificador altera la duración del horario elegido',async t=>{
  const s=await scene(t);
  const state=success(await s.open()).state,items=[s.items(),s.reserve()];
  const p=success(await s.preview(state,items));assert.deepEqual(p.schedule.map(m=>[m.start,m.end]),[[600,650],[660,700]]);
  const plan=demoPlans().airtrail;
  plan.modules.find(m=>m.start===660).end=695;
  s.f.setFile('data/airtrail/'+date+'.json',plan);
  assert.equal((await s.save(state,items,p.review)).status,409);
  assert.deepEqual(s.getDay(),s.day);
});

test('la confirmación atómica rechaza un horario que cierra durante el guardado',async t=>{
  const s=await scene(t),state=success(await s.open()).state;
  const items=[{...s.items(),moduleKey:'muro:660'}],p=success(await s.preview(state,items));
  const cutoff=Date.parse(date+'T13:20:00Z');
  t.mock.timers.setTime(cutoff-20);
  const original=globalThis.fetch;
  globalThis.fetch=async(url,opts)=>{
    if(url==='https://redis.demo.invalid' && JSON.parse(opts.body)[1]?.startsWith('-- club-financial-commit-v1'))t.mock.timers.setTime(cutoff);
    return original(url,opts);
  };
  try{
    const result=await s.save(state,items,p.review);
    assert.equal(result.status,409);assert.deepEqual(s.getDay(),s.day);
  }finally{globalThis.fetch=original;}
});

test('los controles del editor permiten agregar, seleccionar horario, revisar y guardar desde recepción',async t=>{
  const s=await scene(t);
  const {readFile}=await import('node:fs/promises');
  const html=await readFile(new URL('../reservas.html',import.meta.url),'utf8');
  const elements=new Map([...html.matchAll(/\bid="([^"]+)"/g)].map(([,id])=>[id,{
    innerHTML:'',textContent:'',className:'',disabled:false,hidden:false,open:false,
    handlers:{},replaceChildren(){this.innerHTML='';},showModal(){this.open=true;},
    addEventListener(k,fn){this.handlers[k]=fn;},close(){this.open=false;this.handlers.close?.();}
  }]));
  const el=id=>{assert.ok(elements.has(id),'Control del HTML: '+id);return elements.get(id);};
  const originalFetch=globalThis.fetch,originalDocument=globalThis.document;
  globalThis.document={getElementById:el};t.after(()=>{if(originalDocument)globalThis.document=originalDocument;else delete globalThis.document;});
  globalThis.fetch=async(url,options)=>{
    if(typeof url!=='string'||!url.startsWith('/api/'))return originalFetch(url,options);
    const params=Object.fromEntries(new URL(url,'http://localhost').searchParams);
    const r=await request(bookings,{cookie:s.reception,query:params,body:options.body&&JSON.parse(options.body)});
    return Response.json(r.body,{status:r.status});
  };
  const {openReservationChanges}=await import('../assets/reservation-changes.js');
  let updated=0;
  await openReservationChanges({date,anchorId:s.anchor.id,onSaved:async()=>{updated++;}});
  assert.equal(el('changeDialog').open,true);assert.equal(el('changeFields').disabled,false);
  el('addChangeLine').onclick();
  const ids=[...el('changeRows').innerHTML.matchAll(/data-line="([^"]+)"/g)].map(m=>m[1]);
  assert.equal(ids.length,2);
  function select(field,value){el('changeRows').onchange({target:{value,closest:()=>({dataset:{line:ids[1]}}),hasAttribute:k=>k===field}});}
  select('data-product','tirolesa');await el('reviewChanges').onclick();
  assert.match(el('changeMessage').textContent,/Selecciona un horario/);assert.equal(el('storeChanges').hidden,true);
  select('data-slot','airtrail:660');await el('reviewChanges').onclick();
  assert.match(el('changeReview').innerHTML,/MEMT/);assert.match(el('changeReview').innerHTML,/11:00–11:40/);
  assert.equal(s.getDay().registrations.length,1);assert.equal(el('storeChanges').hidden,false);
  await el('storeChanges').onclick();
  assert.equal(updated,1);assert.equal(el('changeDialog').open,false);assert.equal(s.getDay().registrations.length,2);
});
