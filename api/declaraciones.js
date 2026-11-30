import {familyClub} from '../lib/club-admin.js';
import {send,errorResponse,fail} from '../lib/http.js';
import {getSession} from '../lib/auth.js';
import {customerSession,readDeclaration,canReadDeclaration} from '../lib/customers.js';
import {uuid} from '../lib/declarations.js';
import {listFamilies,familyDetail,familyHistory,familyBookings} from '../lib/customer-directory.js';
export default async function handler(req,res){try{
 if(req.method!=='GET')fail(405,'Método no permitido.');
 const staff=await getSession(req);
 if(req.query.action){
  if(!staff)fail(401,'Inicia sesión con tu cuenta de personal.');
  if(!['admin','vendedor'].includes(staff.role))fail(403,'Solo administración y ventas pueden consultar el directorio de familias.');
  const {action,id,cursor='0',q=''}=req.query;
  if(action==='club-family')return send(res,200,await familyClub(id,true));
  if(action==='families')return send(res,200,await listFamilies(q,cursor));
  if(action==='family')return send(res,200,await familyDetail(id));
  if(action==='history')return send(res,200,await familyHistory(id,cursor));
  if(action==='bookings')return send(res,200,await familyBookings(id,cursor));
  fail(400,'Consulta inválida.');
 }
 const customer=staff?null:await customerSession(req,false);
 if(!staff&&!customer)fail(401,'Inicia sesión para consultar una declaración.');
 if(!uuid(req.query.id))fail(400,'Identificador inválido.');
 const doc=await readDeclaration(req.query.id);
 if(!doc||(!staff&&!canReadDeclaration(doc,customer)))fail(404,'Declaración no encontrada.');
 const {owner,signedSession,...safe}=doc;return send(res,200,safe);
}catch(e){return errorResponse(res,e);}}
