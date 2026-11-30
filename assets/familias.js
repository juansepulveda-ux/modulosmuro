import {memberHtml} from './club-view.js';
import {$,api,escape as esc,notice,labels,time} from './common.js';
const fmt=new Intl.DateTimeFormat('es-CL',{timeZone:'America/Santiago',dateStyle:'short',timeStyle:'short',hourCycle:'h23'});
const stamp=v=>v&&!isNaN(new Date(v))?fmt.format(new Date(v)):'Sin registro';
const birth=v=>/^\d{4}-\d{2}-\d{2}$/.test(v||'')?v.split('-').reverse().join('-'):'Sin fecha';
const endpoint=(action,params={})=>'/api/declaraciones?'+new URLSearchParams({action,...params});
let listEpoch=0,listState=null,detailEpoch=0,detail=null;
const sortLatest=(a,b)=>String(b.updatedAt||b.createdAt||'').localeCompare(String(a.updatedAt||a.createdAt||''));
function renderList(){
 const rows=[...listState.rows.values()].sort(sortLatest);
 $('familyRows').innerHTML=rows.map(f=>`<tr><td><strong>${esc(f.adult.name||'Perfil incompleto')}</strong><p class="hint">${f.hasDeclaration?'Con declaración guardada':'Sin declaración confirmada en la ficha'}</p></td><td>${esc(f.adult.rut)}</td><td class="child-list">${f.children.length?f.children.map(c=>esc(c.name)).join('<br>'):'Sin menores registrados'}</td><td>${esc(stamp(f.updatedAt||f.createdAt))}</td><td><button class="secondary small" data-family="${esc(f.id)}">Ver ficha</button></td></tr>`).join('')||'<tr><td colspan="5">'+(listState.done?'No se encontraron familias.':'Todavía no hay coincidencias en los registros revisados.')+'</td></tr>';
 $('progress').textContent=`${rows.length} ${rows.length===1?'familia encontrada':'familias encontradas'} · ${listState.done?'Consulta completa':listState.busy?'Buscando en los registros guardados…':'Carga parcial; puedes continuar'}`;
 $('stopList').hidden=!listState.busy;$('continueList').hidden=listState.done||listState.busy;
}
async function scanList(){
 if(!listState||listState.busy||listState.done)return;
 const state=listState,epoch=listEpoch;state.busy=true;state.stop=false;notice('');renderList();
 try{do{
  const r=await api(endpoint('families',{q:state.query,cursor:state.cursor}));if(epoch!==listEpoch)return;
  r.families.forEach(f=>state.rows.set(f.id,f));state.cursor=r.cursor;state.done=r.cursor==='0';renderList();
 }while(!state.done&&!state.stop);}catch(e){if(epoch===listEpoch)notice(e.message,true);}
 finally{if(epoch===listEpoch){state.busy=false;renderList();}}
}
function search(){$('stopList').disabled=false;$('stopList').textContent='Detener carga';listEpoch++;listState={query:$('search').value.trim(),cursor:'0',rows:new Map(),busy:false,done:false,stop:false};scanList();}
$('searchForm').onsubmit=e=>{e.preventDefault();search();};
$('showAll').onclick=()=>{$('search').value='';search();};
$('stopList').onclick=()=>{listState.stop=true;$('stopList').disabled=true;$('stopList').textContent='Deteniendo…';};
$('continueList').onclick=()=>{$('stopList').disabled=false;$('stopList').textContent='Detener carga';scanList();};
$('familyRows').onclick=e=>{const b=e.target.closest('[data-family]');if(b)openFamily(b.dataset.family);};
const age=(v,date)=>{if(!/^\d{4}-\d{2}-\d{2}$/.test(v||'')||v>date)return '';return Number(date.slice(0,4))-Number(v.slice(0,4))-Number(date.slice(5)<v.slice(5));};
function renderProfile(f,today){
 const a=f.adult;$('familyTitle').textContent=a.name||'Perfil incompleto';
 $('familyProfile').innerHTML=`<dl class="family-meta"><div><dt>RUT del adulto</dt><dd>${esc(a.rut)}</dd></div><div><dt>Fecha de nacimiento</dt><dd>${birth(a.birthDate)}</dd></div><div><dt>Teléfono</dt><dd>${esc(a.phone||'Sin teléfono')}</dd></div><div><dt>Correo</dt><dd>${esc(a.email||'Sin correo')}</dd></div><div><dt>Perfil creado</dt><dd>${esc(stamp(f.createdAt))}</dd></div><div><dt>Última actualización de la ficha</dt><dd>${esc(stamp(f.updatedAt))}</dd></div></dl><h3>Menores registrados en la ficha actual</h3>${f.children.length?`<ul class="family-children">${f.children.map(c=>`<li><strong>${esc(c.name)}</strong> · ${birth(c.birthDate)}${age(c.birthDate,today)!==''?' · '+age(c.birthDate,today)+' años':''}</li>`).join('')}</ul>`:'<p>Sin menores registrados en la ficha actual.</p>'}<p class="hint">Estar en esta ficha no significa estar incluido en una declaración. Comprueba el nombre en el historial de firmas.</p>`;
}
function renderHistory(){
 const s=detail.history,rows=[...s.rows.values()].sort((a,b)=>String(b.signedAt).localeCompare(String(a.signedAt)));
 $('historyRows').innerHTML=rows.map(d=>`<article class="family-card ${d.date===detail.today?'today-signature':''}"><h3>Firmada el ${esc(stamp(d.signedAt))}</h3>${d.date===detail.today?'<span class="family-tag good">Firmada hoy · Chile</span>':''}<p>Firmante: <strong>${esc(d.adult.name)}</strong> · ${esc(d.adult.rut)}</p><p><strong>Personas incluidas en esta declaración:</strong></p><ul>${d.mode==='self'||d.mode==='both'?`<li>${esc(d.adult.name)} (adulto participante)</li>`:''}${d.children.map(c=>`<li>${esc(c.name)} · Nacimiento: ${birth(c.birthDate)}</li>`).join('')}</ul><a class="button secondary small" href="/declaracion-registro?id=${encodeURIComponent(d.id)}" target="_blank" rel="noopener">Ver declaración firmada</a><p class="hint">Puedes imprimir o guardar como PDF desde la declaración.</p></article>`).join('')||(s.done?'<p>No se encontraron declaraciones firmadas para esta familia.</p>':'');
 $('historyProgress').textContent=`${rows.length} ${rows.length===1?'declaración':'declaraciones'} · ${s.done?'Historial completo':s.busy?'Buscando firmas anteriores…':'Historial parcial'}`;
 $('historyMore').hidden=s.busy||s.done;
}
function renderBookings(){
 const s=detail.bookings,rows=[...s.rows.values()].sort((a,b)=>b.date.localeCompare(a.date)||String(b.createdAt).localeCompare(String(a.createdAt)));
 $('bookingRows').innerHTML=rows.map(r=>{const minute=Number(String(r.moduleKey).split(':')[1]);return `<article class="family-card"><h3>${esc(r.name)}</h3><p><strong>${birth(r.date)} · ${Number.isFinite(minute)?time(minute):'Sin horario'}</strong> · ${r.activities.map(a=>esc(labels[a]||a)).join(' + ')}</p><span class="family-tag ${r.status==='cancelled'?'muted':''}">${r.status==='cancelled'?'Anulada':'Activa'}</span><span class="family-tag ${r.paid?'good':'warn'}">${r.paid?'Pagado':r.paidKnown?'Pendiente de pago':'Pago sin registro'}</span>${r.archived?'<span class="family-tag muted">Archivada</span>':''}<p>Reserva: ${esc(stamp(r.createdAt))}${r.orderId?' · Ref. '+esc(r.orderId.slice(0,8).toUpperCase()):''}<br>${r.checkinAt?'Check-in: '+esc(stamp(r.checkinAt)):'Sin check-in'}</p></article>`;}).join('')||(s.done?'<p>Esta familia no tiene reservas vinculadas.</p>':'');
 $('bookingProgress').textContent=`${rows.length} ${rows.length===1?'inscripción':'inscripciones'} · ${s.done?'Consulta completa':s.busy?'Buscando reservas…':'Consulta parcial'}`;
 $('bookingMore').hidden=s.busy||s.done;
}
function detailBusy(){const busy=detail&&(detail.history.busy||detail.bookings.busy);$('stopDetail').hidden=!busy;}
async function scanDetail(kind){
 const active=detail,state=active[kind],epoch=detailEpoch;if(state.busy||state.done)return;state.busy=true;state.stop=false;
 const render=kind==='history'?renderHistory:renderBookings;render();detailBusy();
 try{do{const r=await api(endpoint(kind,{id:active.id,cursor:state.cursor}));if(epoch!==detailEpoch)return;
  const rows=kind==='history'?r.declarations:r.bookings;rows.forEach(x=>state.rows.set(kind==='history'?x.id:x.date+':'+x.id+':'+x.archived,x));state.cursor=r.cursor;state.done=r.cursor==='0';render();
 }while(!state.done&&!state.stop);}catch(e){if(epoch===detailEpoch)notice('No se completó la carga. '+e.message,true,'familyNotice');}
 finally{if(epoch===detailEpoch){state.busy=false;render();detailBusy();}}
}
async function openFamily(id){
 const epoch=++detailEpoch;detail=null;$('familyClub').replaceChildren();$('familyTitle').textContent='Cargando familia…';$('familyProfile').innerHTML='';$('historyRows').innerHTML='';$('bookingRows').innerHTML='';$('historyProgress').textContent='';$('bookingProgress').textContent='';['historyMore','bookingMore','stopDetail'].forEach(k=>$(k).hidden=true);notice('',false,'familyNotice');$('familyDialog').showModal();
 try{const r=await api(endpoint('family',{id}));if(epoch!==detailEpoch)return;const state=()=>({cursor:'0',rows:new Map(),busy:false,done:false,stop:false});detail={id,today:r.today,history:state(),bookings:state()};renderProfile(r.family,r.today);
 api(endpoint('club-family',{id})).then(m=>{if(epoch===detailEpoch)$('familyClub').innerHTML=memberHtml(m,true);}).catch(e=>{if(epoch===detailEpoch)$('familyClub').textContent=e.message;});
 scanDetail('history');scanDetail('bookings');}catch(e){if(epoch===detailEpoch)notice(e.message,true,'familyNotice');}
}
$('closeFamily').onclick=()=>$('familyDialog').close();
$('familyDialog').addEventListener('close',()=>{detailEpoch++;detail=null;});
$('stopDetail').onclick=()=>{if(detail){detail.history.stop=true;detail.bookings.stop=true;}};
$('historyMore').onclick=()=>scanDetail('history');$('bookingMore').onclick=()=>scanDetail('bookings');
try{const user=await Session.ready;if(user&&['admin','vendedor'].includes(user.role)){$('directory').hidden=false;search();}else if(user){notice('Esta página está disponible para administración y ventas.');location.replace(Session.home[user.role]);}}catch(e){notice(e.message,true);}
