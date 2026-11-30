import {$,api} from './common.js';
import {memberHtml} from './club-view.js';
let promo;
export async function showCustomerClub(){
  const box=$('customerClub'),status=$('clubClientStatus');
  try{
    const data=await api('/api/clientes?action=club');
    promo=data.promo;
    $('myClub').innerHTML=memberHtml(data.membership);
    $('promoText').textContent=promo.text;
    $('promoAccepted').checked=promo.accepted;
    $('savePromo').disabled=false;status.textContent='';
  }catch(e){status.textContent=e.message;}
  box.hidden=false;
}
$('savePromo').onclick=async()=>{
  $('savePromo').disabled=true;
  try{
    promo=await api('/api/clientes',{action:'club-promo',accepted:$('promoAccepted').checked,revision:promo.revision,version:promo.version});
    $('clubClientStatus').textContent=promo.accepted?'Autorización guardada.':'Preferencia guardada. Promociones desactivadas.';
  }catch(e){await showCustomerClub();$('clubClientStatus').textContent=e.message;}
  finally{$('savePromo').disabled=!promo;}
};
