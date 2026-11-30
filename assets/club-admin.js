import {$,api,escape as esc,notice} from './common.js';
import {memberHtml,money,local} from './club-view.js';
import {workbook} from './xlsx.js';
const endpoint=(action,params={})=>'/api/configuracion?'+new URLSearchParams({action,...params});
let config, members=[], preview=null, backup=null, searchVersion=0, detailVersion=0;
function download(blob,name) {
  const url=URL.createObjectURL(blob), a=document.createElement('a');
  a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),60000);
}
async function task(button,action) {
  button.disabled=true;notice('');
  try{await action();}catch(e){notice(e.message,true);}finally{button.disabled=false;}
}
for(const button of document.querySelectorAll('[data-tab]')) button.onclick=()=>{
  for(const b of document.querySelectorAll('[data-tab]')){
    const current=b===button;$(b.dataset.tab).hidden=!current;b.setAttribute('aria-pressed',String(current));
  }
  notice('');
};
function renderRules() {
  const p=config.club;
  $('clubName').value=p.name;$('clubDays').value=p.days;$('clubMinimum').value=p.minimum??'';
  $('clubBenefits').value=p.benefits;$('clubEnabled').checked=p.enabled;
  $('clubState').textContent=p.enabled?'Club activo':'Club desactivado';
  $('clubRates').innerHTML=config.products.map((product,i)=>`<label class="field">${esc(product.code)} · ${esc(product.name)} ${product.active?'':'(inactivo)'} (%)
    <input type="number" data-index="${i}" min="0" max="100" step="0.01" value="${(p.rates[product.id]||0)/100}"></label>`).join('');
}
$('clubRules').onsubmit=e=>{
  e.preventDefault();task(e.submitter,async()=>{
    const rates=Object.fromEntries([...$('clubRates').querySelectorAll('input')].map(input=>[config.products[input.dataset.index].id,Math.round(Number(input.value)*100)]));
    const club={name:$('clubName').value,minimum:$('clubMinimum').value?Number($('clubMinimum').value):null,days:Number($('clubDays').value),benefits:$('clubBenefits').value,enabled:$('clubEnabled').checked,rates};
    let coverage;
    if(club.enabled && !config.club.enabled) {
      let page={cursor:'0'};
      do{page=await api(endpoint('club-coverage',page));}while(page.cursor!=='0');
      coverage={at:page.at,mac:page.mac};
    }
    const r=await api('/api/configuracion',{action:'club-settings',revision:config.revision,club,coverage});
    config=r.config;renderRules();invalidatePreview();await search();notice('Condiciones guardadas.');
  });
};
async function pages(action,query,onPage) {
  let cursor='0',stamp='',at='';
  do {
    const p=await api(endpoint(action,{...query,cursor,stamp,at}));
    cursor=p.cursor;stamp=p.stamp;at=p.at;if(onPage(p)===false) return;
  }while(cursor!=='0');
}
function renderMembers() {
  const filter=$('memberFilter').value;
  const rows=members.filter(m=>filter==='all'||(filter==='active'&&m.active)||(filter==='inactive'&&!m.active)||(filter==='pending'&&m.pending));
  $('memberCount').textContent=rows.length+(rows.length===1?' familia':' familias');
  $('memberRows').innerHTML=rows.map(m=>`<tr><td>${esc(m.name)}<small>${esc(m.rut)}</small></td><td>${m.active?'Activa':'Inactiva'}</td><td>${money(m.base)}</td><td>${m.pending||'—'}</td><td><button class="secondary small" data-member="${esc(m.id)}">Ver cálculo</button></td></tr>`).join('')||'<tr><td colspan="5">Sin familias para este filtro.</td></tr>';
}
async function search() {
  const seq=++searchVersion, found=new Map();
  members=[];$('memberRows').replaceChildren();$('memberCount').textContent='Consultando familias…';
  await pages('club-members',{q:$('memberQ').value.trim()},p=>{
    if(seq!==searchVersion)return false;
    p.rows.forEach(m=>found.set(m.id,m));$('memberCount').textContent=found.size+' familias revisadas…';
  });
  if(seq===searchVersion){members=[...found.values()].sort((a,b)=>a.name.localeCompare(b.name,'es'));renderMembers();}
}
$('searchClub').onsubmit=e=>{e.preventDefault();task(e.submitter,search);};
$('memberFilter').onchange=renderMembers;
$('exportClub').onclick=e=>task(e.currentTarget,async()=>{
  const byRut=new Map();let headers,at;
  await pages('club-export',{consent:$('exportConsent').value},p=>{
    headers=p.headers;at=p.at;
    p.rows.forEach(row=>byRut.set(String(row[1]).replace(/[.\s-]/g,'').toUpperCase(),row));
    notice('Preparando Excel · '+byRut.size+' miembros activos');
  });
  const rows=[...byRut.values()].sort((a,b)=>a[1].localeCompare(b[1]));
  download(workbook([{name:'Miembros activos',headers,rows,numericColumns:[8,9,10,11,17]}]),'Club_miembros_activos_'+at.slice(0,10)+'.xlsx');
  notice('Excel generado con '+rows.length+' miembros activos.');
});
$('memberRows').onclick=async e=>{
  const link=e.target.closest('[data-member]');if(!link)return;
  const seq=++detailVersion;$('memberDetail').textContent='Consultando compras…';$('memberDialog').showModal();
  const member=members.find(m=>m.id===link.dataset.member);
  $('dialogTitle').textContent=(member?.name||'Ficha familiar')+' · '+(member?.rut||'');
  try{const m=await api('/api/declaraciones?'+new URLSearchParams({action:'club-family',id:link.dataset.member}));
    if(seq===detailVersion)$('memberDetail').innerHTML=memberHtml(m,true);
  }catch(e){if(seq===detailVersion)$('memberDetail').textContent=e.message;}
};
$('closeDialog').onclick=()=>$('memberDialog').close();
$('memberDialog').onclose=()=>detailVersion++;
function invalidatePreview(){preview=null;backup=null;$('historyActions').hidden=true;$('historySummary').replaceChildren();}
async function listDays(){
  invalidatePreview();let cursor='0';const dates=new Map();
  do{const p=await api(endpoint('club-dates',{cursor}));cursor=p.cursor;p.dates.forEach(d=>dates.set(d.date,d.pending));}while(cursor!=='0');
  $('historyDay').replaceChildren(...[...dates].sort(([a],[b])=>b.localeCompare(a)).map(([d,p])=>new Option(d+(p?' · Por incorporar':''),d)));
  if(!dates.size) notice('No hay jornadas registradas.');
}
$('listDays').onclick=e=>task(e.currentTarget,listDays);
$('historyDay').onchange=invalidatePreview;
async function previewSelected(){
  invalidatePreview();const date=$('historyDay').value;
  if(!date)throw Error('Carga las jornadas y selecciona una fecha.');
  const p=await api(endpoint('club-preview',{date}));
  if(date!==$('historyDay').value)return;
  preview=p;$('historyActions').hidden=false;$('downloadBackup').hidden=!p.backup;backup=p.backup||null;
  $('historySummary').innerHTML=`<h3>${esc(date)}</h3><p>${p.records.length} registros · ${p.additions} importe(s) nuevos para reconstruir · ${p.records.filter(r=>r.issue).length} pendientes.</p>`+
    p.records.map((r,i)=>`<details><summary>${esc(r.issue?'Pendiente':r.refunded?'Devuelto':r.source==='recorded'?'Comprobante':'Reconstruido')} · ${money(r.base)} · ${esc(r.id)}</summary>
      <p>${esc(r.issue||'')} ${local(r.at)} · Base ${money(r.base)} · Pagado ${money(r.paid)}.</p><p>${(r.products||[]).map(p=>esc(p.code)+' '+money(p.price)).join(' · ')}</p>
      <p>Inscripciones: ${(r.registrationIds||[]).map(esc).join(', ')}</p>${!r.issue&&!r.refunded&&r.owner?`<button class="secondary small" data-refund="${i}">Registrar devolución confirmada</button>`:''}</details>`).join('');
}
$('previewDay').onclick=e=>task(e.currentTarget,previewSelected);
$('applyDay').onclick=e=>task(e.currentTarget,async()=>{
  const p=preview;if(!p||p.date!==$('historyDay').value)throw Error('Actualiza la vista previa.');
  if(!confirm('¿Guardar el respaldo e incorporar los pagos revisados de '+p.date+'?'))return;
  const result=await api('/api/configuracion',{action:'club-apply',date:p.date,digest:p.digest});
  await previewSelected();notice(result.repeated?'La jornada ya estaba incorporada.':'Jornada respaldada y compras incorporadas.');
});
$('downloadPreview').onclick=e=>task(e.currentTarget,async()=>{
  const p=preview;
  const data=await api(endpoint('club-prebackup',{date:p.date,digest:p.digest}));
  download(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}),'Antes_del_club_'+p.date+'.json');
});
$('downloadBackup').onclick=e=>task(e.currentTarget,async()=>{
  const p=preview;
  const data=await api(endpoint('club-backup',{date:p.date,digest:backup}));
  download(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}),'Respaldo_club_'+p.date+'.json');
});
$('historySummary').onclick=e=>{
  const button=e.target.closest('[data-refund]');if(!button)return;
  task(button,async()=>{
    const p=preview,r=p.records[Number(button.dataset.refund)];
    const expectedBase=r.base-(r.refunds||[]).reduce((n,f)=>n+f.base,0);
    const expectedPaid=r.paid===null?null:r.paid-(r.refunds||[]).reduce((n,f)=>n+f.paid,0);
    const kind=prompt('Escribe TOTAL para una devolución completa o PARCIAL para devolver parte del comprobante.');
    if(!kind)return;
    const full=kind.trim().toUpperCase()==='TOTAL';
    if(!full&&kind.trim().toUpperCase()!=='PARCIAL')throw Error('Tipo de devolución inválido.');
    let base=expectedBase,paid=expectedPaid;
    if(!full){
      if(paid===null)throw Error('Para una devolución parcial se necesita el importe original documentado.');
      const rawBase=prompt('Importe base de los productos devueltos, antes del descuento (CLP).');
      const rawPaid=rawBase!==null?prompt('Importe efectivamente devuelto en el sistema externo (CLP).'):null;
      if(rawPaid===null)return;
      if(!/^\d+$/.test(rawBase)||!/^\d+$/.test(rawPaid))throw Error('Ingresa montos enteros en pesos.');
      base=Number(rawBase);paid=Number(rawPaid);
    }
    const reason=prompt('Escribe la referencia de la devolución ya efectuada en el sistema externo.');
    if(!reason?.trim())return;
    await api('/api/configuracion',{action:'club-refund',date:p.date,purchaseId:r.id,requestId:crypto.randomUUID(),reason,full,base,paid,expectedBase,expectedPaid});
    await previewSelected();notice('Devolución registrada en el cálculo del club.');
  });
};
let batchPlans=[];
$('previewBatch').onclick=e=>task(e.currentTarget,async()=>{
  batchPlans=[];$('applyBatch').hidden=true;$('batchRows').replaceChildren();
  await listDays();
  const dates=[...$('historyDay').options].filter(o=>o.textContent.includes('Por incorporar')).map(o=>o.value);
  for(const date of dates){
    const p=await api(endpoint('club-preview',{date}));
    batchPlans.push({date,digest:p.digest,added:p.additions,issues:p.records.filter(r=>r.issue).length});
    $('batchSummary').textContent='Revisadas '+batchPlans.length+' de '+dates.length+' jornadas.';
  }
  $('batchRows').innerHTML=batchPlans.map((p,i)=>`<label class="check"><input type="checkbox" data-plan="${i}" checked>${esc(p.date)} · ${p.added} importes nuevos · ${p.issues} pendientes de revisión</label>`).join('');
  $('batchSummary').textContent=dates.length?'Revisa las fechas y selecciona las que deseas incorporar.':'Todas las jornadas están incorporadas.';
  $('applyBatch').hidden=!batchPlans.length;
});
$('applyBatch').onclick=e=>task(e.currentTarget,async()=>{
  const boxes=[...$('batchRows').querySelectorAll('input:checked')];
  if(!boxes.length||!confirm('¿Guardar un respaldo e incorporar cada una de las '+boxes.length+' jornadas seleccionadas?'))return;
  let done=0;
  for(const box of boxes){
    const p=batchPlans[Number(box.dataset.plan)];
    try{await api('/api/configuracion',{action:'club-apply',date:p.date,digest:p.digest});}
    catch(err){throw Error('Se incorporaron '+done+' jornadas. Se detuvo en '+p.date+'. '+err.message);}
    box.checked=false;box.disabled=true;done++;
    $('batchSummary').textContent='Jornadas incorporadas y respaldadas: '+done+' de '+boxes.length+'.';
  }
  await listDays();await search();
});
if(await Session.ready) {
  $('clubAdmin').hidden=false;
  try{config=(await api('/api/configuracion')).config;renderRules();await search();}catch(e){notice(e.message,true);}
}
