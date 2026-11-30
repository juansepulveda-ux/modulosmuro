import {redis,prefix} from './redis.js';
import {historyForDay} from './club-history.js';
import {defaultClub,evaluate,familyId,priceClub,fingerprint} from './club.js';
import {fail} from './http.js';

const key = suffix => prefix()+':club:'+suffix;
export const epoch = async () => String(await redis('GET',key('epoch')) || '0');
export async function familyRecords(owner) {
  if(!familyId(owner)) return [];
  const values=await redis('HVALS',key('family:'+owner));
  return values.flatMap(v=>JSON.parse(v));
}
export async function membership(owner,config,at=Date.now()) {
  return evaluate(await familyRecords(owner),config.club||defaultClub(),at);
}
export function familyFromRow(row) {
  const owner=row.key.startsWith('customer:')?row.key.slice(9):null;
  return familyId(owner)?owner:null;
}
export function decorate(row,member,config) {
  const policy=config.club||defaultClub();
  const quote=priceClub(row.quote,member,policy);
  const club=member?{active:member.active,base:member.base,missing:member.missing,pending:member.warnings.length}:null;
  const quoteToken=fingerprint([row.quoteToken,config.revision,club,quote]);
  const displayTotal=row.paidSummary.total===null || quote.total===null ? null : row.paidSummary.total+quote.total;
  return {...row,quote,quoteToken,displayTotal,total:row.total===null?null:displayTotal,club,clubEnabled:policy.enabled};
}
export function projection(day,date) {
  const result=new Map();
  if(!day.clubReviewNeeded && !day.clubHistory && !day.salesPayments?.some(p=>p.clubVersion===1)) return result;
  for(const r of historyForDay(day,date,null)) {
    if(!familyId(r.owner)) continue;
    if(!result.has(r.owner)) result.set(r.owner,[]);
    result.get(r.owner).push(r);
  }
  return result;
}
// All validations precede the first write. Store the source day, derived family rows,
// and the optional first-copy backup in a single Redis execution.
export const commitScript = `-- club-financial-commit-v1
if redis.call('GET',KEYS[1]) ~= ARGV[1] then return 0 end
if ARGV[3] ~= '' and (redis.call('GET',KEYS[3]) or '0') ~= ARGV[3] then return 0 end
if ARGV[4] ~= '' then
  local s=redis.call('GET',KEYS[4])
  if (s and cjson.decode(s).revision or 0) ~= tonumber(ARGV[4]) then return 0 end
end
if ARGV[5] ~= '' then
  local t=redis.call('TIME')
  if tonumber(t[1])*1000+math.floor(tonumber(t[2])/1000) >= tonumber(ARGV[5]) then return 0 end
end
for i=6,#KEYS do
  local typ=redis.call('TYPE',KEYS[i]).ok
  if typ ~= 'none' and typ ~= 'hash' then return 0 end
end
local epoch=redis.call('GET',KEYS[3]) or '0'
if not tonumber(epoch) then return 0 end
if ARGV[7] ~= '' then redis.call('SET',KEYS[5],ARGV[7],'NX') end
for i=6,#KEYS do
  if ARGV[i+2]=='' then redis.call('HDEL',KEYS[i],ARGV[6])
  else redis.call('HSET',KEYS[i],ARGV[6],ARGV[i+2]) end
end
redis.call('SET',KEYS[2],ARGV[2])
redis.call('INCR',KEYS[3])
return 1`;

export async function saveFinancial({day,date,previous,token,lock,dayKey,guard={}}) {
  const next=projection(day,date);
  const owners=[...new Set([...previous.keys(),...next.keys()])].filter(id=>JSON.stringify(previous.get(id))!==JSON.stringify(next.get(id)) || guard.reindex);
  const keys=[lock,dayKey,key('epoch'),prefix()+':settings',key('backup:'+date+':'+(guard.digest||'unused')),...owners.map(id=>key('family:'+id))];
  const ok=await redis('EVAL',commitScript,keys.length,...keys,token,JSON.stringify(day),guard.epoch??'',guard.revision??'',guard.deadline??'',date,
    guard.backup?JSON.stringify(guard.backup):'',...owners.map(id=>next.has(id)?JSON.stringify(next.get(id)):''));
  if(ok!==1) fail(409,'Cambió el pago, el acumulado o la configuración. Actualiza el detalle y concilia la venta externa antes de reintentar.');
}
