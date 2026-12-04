import {$,api,escape as esc,time,labels} from './common.js';

const endpoint='/api/inscripciones';
const products=[['muro','Muro'],['airtrail','Airtrail'],['tirolesa','Tirolesa'],['airtrail+tirolesa','Airtrail + Tirolesa']];
const money=n=>n===null?'Por revisar':new Intl.NumberFormat('es-CL',{style:'currency',currency:'CLP'}).format(n);
const productKey=list=>products.find(([key])=>key.split('+').length===list.length && key.split('+').every(a=>list.includes(a)))?.[0]||'';
const schedule=key=>time(Number(key.split(':')[1]));
let session=null;

function resetReview(s) {
  s.review=null;
  $('changeReview').hidden=true;$('storeChanges').hidden=true;$('reviewChanges').hidden=false;
  $('changeMessage').className='notice';$('changeMessage').textContent='';
}
function slotsFor(s,row) {
  const chosen=row.product.split('+');
  return s.model.slots.filter(m=>chosen.every(a=>m.free[a]>0));
}
function draw(s) {
  $('changeRows').innerHTML=s.rows.map((row,index)=>{
    const slots=slotsFor(s,row), label='Actividad '+(index+1);
    const initial=s.model.entries.find(r=>r.id===row.id);
    const keep=row.moduleKey && !slots.some(m=>m.key===row.moduleKey) && initial?.moduleKey===row.moduleKey && row.product===productKey(initial.activities);
    return `<fieldset class="schedule-line" data-line="${esc(row.id)}"><legend>${label}</legend>
      <label class="field">Actividad o combinación<select data-product>${products.map(([value,text])=>`<option value="${value}" ${row.product===value?'selected':''}>${text}</option>`).join('')}</select></label>
      <label class="field">Horario disponible<select data-slot><option value="">Seleccionar horario</option>${keep?`<option selected value="${esc(row.moduleKey)}">${schedule(row.moduleKey)} · horario actual</option>`:''}${slots.map(m=>{
        const free=Math.min(...row.product.split('+').map(a=>m.free[a]));
        const collision=s.rows.some(other=>{if(other===row || !other.moduleKey)return false;const slot=s.model.slots.find(x=>x.key===other.moduleKey);return other.moduleKey===m.key || (slot && m.start<slot.end && slot.start<m.end);});
        return `<option value="${esc(m.key)}" ${m.key===row.moduleKey?'selected':''} ${collision && m.key!==row.moduleKey?'disabled':''}>${time(m.start)}–${time(m.end)} · ${collision?'coincide con otra actividad':free+' cupo'+(free===1?'':'s')}</option>`;
      }).join('')}</select>${!slots.length&&!keep?'<small>Sin horarios disponibles para esta selección.</small>':''}</label>
      <button type="button" class="secondary small" data-remove>Quitar</button></fieldset>`;
  }).join('');
}
function busy(on) {
  $('changeFields').disabled=on;$('closeChanges').disabled=on;
  $('reviewChanges').disabled=on;$('storeChanges').disabled=on;
}
export async function openReservationChanges({anchorId,date,onSaved}) {
  const s={anchorId,date,onSaved,rows:[],requestId:crypto.randomUUID(),busy:false};session=s;
  $('changeTitle').textContent='Cambiar actividades y horarios';$('changeRows').replaceChildren();$('lockedChanges').replaceChildren();
  $('changeAge').hidden=true;$('changeAgeCheck').checked=false;
  resetReview(s);$('changeMessage').textContent='Consultando horarios y cupos…';busy(true);$('closeChanges').disabled=false;
  $('changeDialog').showModal();
  try {
    const model=await api(endpoint+'?'+new URLSearchParams({action:'sale-editor',anchorId,date}));
    if(session!==s)return;
    s.model=model;s.rows=model.entries.filter(r=>!r.reason).map(r=>({id:r.id,product:productKey(r.activities),moduleKey:r.moduleKey}));
    $('changeTitle').textContent=model.person+' · '+model.reference;
    const locked=model.entries.filter(r=>r.reason);
    $('lockedChanges').innerHTML=locked.length?`<p><strong>Actividades que se conservan</strong></p><ul>${locked.map(r=>`<li>${r.activities.map(a=>esc(labels[a]||a)).join(' + ')} · ${schedule(r.moduleKey)} · ${esc(r.reason)}</li>`).join('')}</ul>`:'';
    $('changeAge').hidden=!model.ageWarning;$('changeAgeText').textContent=model.ageWarning||'';
    draw(s);busy(false);
    const available=model.slots.some(m=>Object.values(m.free).some(n=>n>0));
    $('addChangeLine').disabled=!available;
    if(!available && !s.rows.length)$('reviewChanges').disabled=true;
    $('changeMessage').textContent=available?'':'No quedan horarios con cupo para agregar actividades a este participante.';
  }catch(e){if(session===s){$('changeMessage').textContent=e.message;$('closeChanges').disabled=false;}}
}
$('changeRows').onchange=e=>{
  const s=session,row=s?.rows.find(r=>r.id===e.target.closest('[data-line]')?.dataset.line);if(!row)return;
  if(e.target.hasAttribute('data-product')){
    row.product=e.target.value;
    if(!slotsFor(s,row).some(m=>m.key===row.moduleKey))row.moduleKey='';
  }else if(e.target.hasAttribute('data-slot'))row.moduleKey=e.target.value;
  resetReview(s);draw(s);
};
$('changeRows').onclick=e=>{
  const b=e.target.closest('[data-remove]');if(!b||!session)return;
  session.rows=session.rows.filter(r=>r.id!==b.closest('[data-line]').dataset.line);resetReview(session);draw(session);
};
$('addChangeLine').onclick=()=>{
  const s=session;if(!s?.model || s.rows.length>=42)return;
  const used=new Set(s.rows.flatMap(r=>r.product.split('+')));
  const next=products.find(([p])=>!p.includes('+')&&!used.has(p)&&slotsFor(s,{product:p}).length);
  s.rows.push({id:crypto.randomUUID(),product:next?.[0]||'muro',moduleKey:''});
  resetReview(s);draw(s);$('changeRows').lastElementChild?.querySelector('select')?.focus();
};
$('changeAgeCheck').onchange=()=>{if(session)resetReview(session);};
$('closeChanges').onclick=()=>$('changeDialog').close();
$('changeDialog').addEventListener('cancel',e=>{if(session?.busy)e.preventDefault();});
$('changeDialog').addEventListener('close',()=>{session=null;});
async function submit(save) {
  const s=session;if(!s?.model || s.busy || (save&&!s.review))return;
  if(s.rows.some(r=>!r.moduleKey)){ $('changeMessage').textContent='Selecciona un horario para cada actividad.';return;}
  const items=s.rows.map(r=>({id:r.id,moduleKey:r.moduleKey,activities:r.product.split('+')}));
  const body={date:s.date,anchorId:s.anchorId,state:s.model.state,items,ageWarningAccepted:$('changeAgeCheck').checked};
  s.busy=true;busy(true);$('changeMessage').textContent=save?'Guardando cambios…':'Revisando disponibilidad y precios…';
  try {
    if(save){
      await api(endpoint,{...body,action:'sale-edit-save',requestId:s.requestId,review:s.review});
      $('changeDialog').close();await s.onSaved();
    }else{
      const p=await api(endpoint,{...body,action:'sale-edit-preview'});s.review=p.review;
      const times=p.schedule.map(m=>`<li>${m.activities.map(a=>esc(labels[a])).join(' + ')} · ${time(m.start)}–${time(m.end)}</li>`).join('');
      $('changeReview').innerHTML=`${times?'<h3>Horarios seleccionados</h3><ul>'+times+'</ul>':''}<h3>Nuevo cobro de la familia</h3><ul>${p.lines.map(l=>`<li>${l.quantity} × ${esc(l.code)} · ${esc(l.name)} — ${money(l.subtotal)}</li>`).join('')}</ul>
        ${p.unknownPayment?'<p class="sale-warning">Esta familia tiene inscripciones antiguas con pago por verificar. Confirma su estado antes de cobrar.</p>':''}<p>Pendiente anterior: ${money(p.before)}<br>Base: ${money(p.base)} · Descuento del club: ${money(p.discount)}</p><p><strong>Total pendiente al guardar: ${money(p.after)}</strong></p>`;
      $('changeReview').hidden=false;$('reviewChanges').hidden=true;$('storeChanges').hidden=false;
      $('changeMessage').textContent='Revisa los horarios y el total antes de guardar.';
    }
  }catch(e){
    if(!save || !(e instanceof TypeError))resetReview(s);
    $('changeMessage').className='notice error';
    $('changeMessage').textContent=save && e instanceof TypeError?'Se interrumpió la conexión. Puedes reintentar el mismo guardado.':e.message;
  }
  finally{s.busy=false;if(session===s)busy(false);}
}
$('reviewChanges').onclick=()=>submit(false);
$('storeChanges').onclick=()=>submit(true);
