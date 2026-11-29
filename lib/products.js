import {fail} from './http.js';
export const productActivities=['muro','airtrail','tirolesa'];
export const combinationKey=activities=>productActivities.filter(a=>activities.includes(a)).join('+');
export function defaultProducts(){return [
 ['63','MEM','CLASE INICIACION ESCALADA',18900,['muro']],
 ['64','MEA','CLASE INICIACION ARBORISMO',16900,['airtrail']],
 ['65','MET','CLASE INICIACION TIROLESA',15900,['tirolesa']],
 ['66','MEMA','CLASE INICIACION ESCALADA Y ARBORISMO',22400,['muro','airtrail']],
 ['67','MEMT','CLASE INICIACIÓN ESCALADA Y TIROLESA',22400,['muro','tirolesa']],
 ['68','MEMAT','CLASE INICIACION ESCALADA FULL',26900,['muro','airtrail','tirolesa']],
 ['69','MEAT','CLASE INICIACIÓN ARBORISMO Y TIROLESA',22400,['airtrail','tirolesa']]
 ].map(([id,code,name,price,activities])=>({id,code,name,price,activities,active:true}));}
export function validateProducts(input){
 if(!Array.isArray(input)||input.length>50)fail(400,'El catálogo admite hasta 50 productos.');
 const ids=new Set(),codes=new Set(),combinations=new Set();
 return input.map(p=>{
  const value={};for(const [key,max] of [['id',40],['code',40],['name',160]]){if(typeof p?.[key]!=='string'||!p[key].trim()||p[key].length>max)fail(400,'Revisa el '+key+' del producto.');value[key]=p[key].trim();}
  if(ids.has(value.id)||codes.has(value.code.toUpperCase()))fail(400,'No repitas el número ni el código de producto.');ids.add(value.id);codes.add(value.code.toUpperCase());
  if(!Number.isSafeInteger(p.price)||p.price<0||p.price>100000000)fail(400,'El precio debe ser un entero en pesos entre 0 y 100.000.000.');
  if(typeof p.active!=='boolean'||!Array.isArray(p.activities)||!p.activities.length||new Set(p.activities).size!==p.activities.length||p.activities.some(a=>!productActivities.includes(a)))fail(400,'Selecciona actividades válidas para cada producto.');
  const combo=combinationKey(p.activities);if(p.active&&combinations.has(combo))fail(400,'Deja solo un producto activo por combinación de actividades.');if(p.active)combinations.add(combo);
  return {...value,price:p.price,active:p.active,activities:productActivities.filter(a=>p.activities.includes(a))};
 });
}
// Cover each visit exactly once, never combine different participants or paid visits.
export function priceActivities(counts,products){
 const available=products.filter(p=>p.active).map(p=>({...p,vector:productActivities.map(a=>Number(p.activities.includes(a)))}));
 const memo=new Map();function solve(left){
  if(left.every(n=>n===0))return {total:0,items:[]};const key=left.join(',');if(memo.has(key))return memo.get(key);
  let best=null;for(const p of available){if(p.vector.some((v,i)=>v>left[i]))continue;const next=solve(left.map((n,i)=>n-p.vector[i]));if(!next)continue;const candidate={total:p.price+next.total,items:[p,...next.items]};if(!best||candidate.total<best.total||(candidate.total===best.total&&candidate.items.length<best.items.length))best=candidate;}
  memo.set(key,best);return best;
 }
 // Bound work on malformed or unexpectedly large historic data.
 const vector=productActivities.map(a=>counts[a]||0);if(vector.some(n=>!Number.isInteger(n)||n<0||n>60)||vector.reduce((size,n)=>size*(n+1),1)>30000)return null;
 const answer=solve(vector);return answer&&{total:answer.total,items:answer.items.map(({vector,...p})=>p)};
}
