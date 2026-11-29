import {redis,prefix} from './redis.js';
import {readCustomer} from './customers.js';
import {profileId,uuid} from './declarations.js';
import {fail,chileClock} from './http.js';

const idPattern=/^[a-f0-9]{64}$/;
export function directoryId(value){if(typeof value!=='string'||!idPattern.test(value))fail(400,'Familia inválida.');return value;}
const person=p=>({id:p.id,name:p.name||'',birthDate:p.birthDate||''});
export function familySummary(p){return {id:p.id,adult:{name:p.adult?.name||'',rut:p.adult?.rut||'',birthDate:p.adult?.birthDate||'',phone:p.adult?.phone||'',email:p.adult?.email||''},children:(p.children||[]).map(person),createdAt:p.createdAt||null,updatedAt:p.updatedAt||null,hasDeclaration:!!p.lastDeclarationId};}
const fold=s=>String(s||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().trim();
export function matchesFamily(p,q){const query=fold(q);return !query||[p.adult?.name,...(p.children||[]).map(c=>c.name)].some(s=>fold(s).includes(query));}
// Read-only, bounded pages. Existing records need no migration or index rebuild.
export async function directoryScan(kind,cursor='0'){
 if(typeof cursor!=='string'||!/^\d{1,20}$/.test(cursor))fail(400,'Página inválida.');
 const stem=`${prefix()}:${kind}:`,[next,keys]=await redis('SCAN',cursor,'MATCH',stem+'*','COUNT',30);
 const valid=kind==='customer'?v=>idPattern.test(v):kind==='declaration'?uuid:v=>/^\d{4}-\d{2}-\d{2}$/.test(v);
 const unique=[...new Set(keys)].filter(k=>k.startsWith(stem)&&valid(k.slice(stem.length)));
 const records=[];
 for(let i=0;i<unique.length;i+=10){const batch=unique.slice(i,i+10);const values=await Promise.all(batch.map(k=>redis('GET',k)));for(let j=0;j<batch.length;j++)if(values[j])records.push({key:batch[j].slice(stem.length),value:JSON.parse(values[j])});}
 return {cursor:String(next),records};
}
export async function listFamilies(q='',cursor='0'){
 if(typeof q!=='string'||q.length>120)fail(400,'Usa un nombre o RUT de hasta 120 caracteres.');
 const query=q.trim();
 // A RUT lookup uses the existing stable profile key, with or without punctuation.
 if(/^[\d.\s-]+[\dkK]$/.test(query)){
  const id=profileId(query),p=await readCustomer(id);return {cursor:'0',families:p?[familySummary({...p,id})]:[],exactRut:true};
 }
 const page=await directoryScan('customer',cursor);
 return {cursor:page.cursor,families:page.records.filter(({value})=>matchesFamily(value,query)).map(({key,value})=>familySummary({...value,id:key})),exactRut:false};
}
export async function familyDetail(id){directoryId(id);const p=await readCustomer(id);if(!p)fail(404,'Familia no encontrada.');return {family:familySummary({...p,id}),today:chileClock().date};}
export async function familyHistory(id,cursor='0'){
 directoryId(id);const page=await directoryScan('declaration',cursor);
 return {cursor:page.cursor,declarations:page.records.filter(({value})=>value.owner===id).map(({key,value:d})=>({id:key,date:d.date,signedAt:d.signedAt,mode:d.mode,version:d.version,adult:{name:d.adult?.name||'',rut:d.adult?.rut||''},children:(d.children||[]).map(person)}))};
}
export async function familyBookings(id,cursor='0'){
 directoryId(id);const page=await directoryScan('day',cursor),bookings=[];
 for(const {key:date,value:day} of page.records){
  const records=[...(day.registrations||[]).map(r=>({r,archived:false})),...(day.archives||[]).filter(a=>!a.restoredAt).flatMap(a=>(a.registrations||[]).map(r=>({r,archived:true})))];
  for(const {r,archived} of records)if(r.customerId===id)bookings.push({id:r.id,date,moduleKey:r.moduleKey,name:r.name,activities:r.activities||[],status:r.status,paid:r.paid===true,paidKnown:typeof r.paid==='boolean',checkinAt:r.checkin?.at||null,createdAt:r.createdAt||null,declarationId:r.declarationId||null,orderId:r.orderId||null,archived});
 }
 return {cursor:page.cursor,bookings};
}
