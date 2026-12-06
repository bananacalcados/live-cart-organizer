import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { webcrypto } from 'node:crypto';
import { orderInstagram, selfservicePhoneKey } from '../../supabase/functions/_shared/selfservice-identity';
import { resolveOrderChoice, choiceIdentity } from '../../supabase/functions/_shared/selfservice-order-choice';
import { registrationAddressFieldError } from '../../supabase/functions/_shared/registration-address';

const compiled = ts.transpileModule(readFileSync('supabase/functions/live-selfservice/index.ts', 'utf8').replace(/^import .*;\s*$/gm, ''), {compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
const event = '11111111-1111-4111-8111-111111111111';
const access = '22222222-2222-4222-8222-222222222222';
const customer = '33333333-3333-4333-8333-333333333333';
const phone = '5533999998155';
const details = {full_name:'Pessoa Teste',cpf:'52998224725',email:'pessoa@example.com',cep:'35000000',address:'Rua Teste',address_number:'10',neighborhood:'Centro',city:'GV',state:'MG'};
type Row = Record<string, any>;
function fixture(count=2) {
 const ids = Array.from({length:count},(_,i)=>`44444444-4444-4444-8444-${String(i+1).padStart(12,'0')}`);
 const tables: Record<string,Row[]> = {
  events:[{id:event,operation_mode:'whatsapp_autoatendimento',self_service_slug:'teste',whatsapp_number_id:'number'}],
  customers:[{id:customer,whatsapp:phone,instagram_handle:'pessoa_teste'}],
  orders:ids.map(id=>({id,event_id:event,customer_id:customer,phone_last4:phone.slice(-4),products:[{title:'Produto',price:100,quantity:1}],is_paid:false,paid_externally:false,stage:'incomplete_order',selfservice_cart_sent_at:null,registered_at:null})),
  live_selfservice_accesses:[{id:access,event_id:event,entered_phone:phone,confirmed_phone:phone,confirmed_phone_key:selfservicePhoneKey(phone),confirmed_number_id:'number',whatsapp_confirmed_at:'2026-12-03T20:00:00Z',registered_at:'2026-12-03T19:59:00Z',order_ids:[ids[0]],metadata:{registration_details:details}}],
  customer_registrations:[],event_leads:[],live_followup_cart_leases:[],
 };
 const messages:Row[]=[]; const reserved=new Set<string>();
 let conflict=false; let lifetime=false; let audited=true; let phaseCE=false; let handler:((r:Request)=>Promise<Response>)|undefined;
 class Query {
  filters:((r:Row)=>boolean)[]=[]; single=false; payload:Row|null=null;
  constructor(public table:string){}
  select(){return this;} eq(k:string,v:any){this.filters.push(r=>r[k]===v);return this;}
  neq(k:string,v:any){this.filters.push(r=>r[k]!==v);return this;} is(k:string,v:any){this.filters.push(r=>(r[k]??null)===v);return this;}
  not(k:string,op:string,v:any){this.filters.push(r=>op==='is'&&v===null?(r[k]??null)!==null:true);return this;}
  overlaps(k:string,v:any[]){this.filters.push(r=>Array.isArray(r[k])&&r[k].some((x:any)=>v.includes(x)));return this;}
  in(k:string,v:any[]){this.filters.push(r=>v.includes(r[k]));return this;} order(){return this;} limit(){return this;}
  maybeSingle(){this.single=true;return this;} update(p:Row){this.payload=p;return this;}
  then(resolve:any){const rows=(tables[this.table]||[]).filter(r=>this.filters.every(f=>f(r)));if(this.payload)rows.forEach(r=>Object.assign(r,this.payload));
   const data=rows.map(r=>this.table==='orders'?{...r,customer:tables.customers[0]}:{...r});return Promise.resolve({data:this.single?data[0]||null:data,error:null}).then(resolve);}
 }
 const rpc=vi.fn(async(name:string,args:Row)=>{
  if(name==='live_registration_reuse_source')return {data:{available:!conflict && !lifetime,conflict,access_id:access,details,registered_at:tables.live_selfservice_accesses[0].registered_at},error:null};
  if(name==='live_registration_lifetime_send_source')return {data:{available:lifetime && audited && !conflict,access_id:access},error:null};
  if(name==='live_registration_reuse_apply'){
   const open=tables.orders.filter(o=>!o.is_paid);
   if(conflict)return {data:{ok:true,order_ids:[]},error:null};
   open.forEach(o=>{o.registered_at='2026-12-03T19:59:00Z';tables.customer_registrations.push({order_id:o.id,...details});});
   tables.live_selfservice_accesses[0].order_ids=ids;
   return {data:{ok:true,order_ids:open.map(o=>o.id)},error:null};
  }
  if(name==='live_registration_pending_links')return {data:args.p_order_ids.filter((id:string)=>!reserved.has(id)&&!tables.orders.find(o=>o.id===id)?.selfservice_cart_sent_at),error:null};
  if(name==='live_registration_cart_enqueue'){
   if(args.p_order_ids.some((id:string)=>reserved.has(id)))return {data:false,error:null};
   args.p_order_ids.forEach((id:string)=>reserved.add(id));messages.push(args);return {data:true,error:null};
  }
  if(name==='live_registration_lifetime_cart_enqueue') {
   if (!audited || conflict || reserved.has(args.p_order_id)) return {data:false,error:null};
   reserved.add(args.p_order_id);messages.push(args);return {data:true,error:null};
  }
  if(name==='selfservice_capture_initial')return {data:{access_id:access,order_ids:tables.orders.map(o=>o.id)},error:null};
  if(name==='live_registration_lifetime_identify')return {data:phaseCE?{available:true,known:true,lifetime_registration:true,first_name:'Pessoa',delivery_address:'Rua Teste, nº ***, Centro, GV/MG',auto_send_at:'2026-12-05T20:01:00Z',auto_seconds:60}:{available:false},error:null};
  if(name==='live_registration_lifetime_cancel')return {data:phaseCE,error:null};
  if(name==='live_registration_lifetime_apply'){
   if(!phaseCE)return {data:{ok:false,reason:'not_eligible'},error:null};
   const automatic=args.p_mode==='automático';
   if(automatic && reserved.has(args.p_order_id))return {data:{ok:false,reason:'already_contacted'},error:null};
   const orderIds=automatic?[args.p_order_id]:tables.orders.map(o=>o.id);
   const delivery=args.p_alt_address||details;
   orderIds.forEach((id:string)=>{if(!tables.customer_registrations.some(r=>r.order_id===id))tables.customer_registrations.push({order_id:id,...delivery,whatsapp:phone});});
   tables.live_selfservice_accesses[0].registered_at='2026-12-05T20:00:00Z';
   if(!automatic)tables.live_selfservice_accesses[0].confirm_code=args.p_confirm_code;
   return {data:{ok:true,order_ids:orderIds,source_access_id:access,phone,details,delivery_address:'Rua Teste, nº ***, Centro, GV/MG'},error:null};
  }
  if(name==='get_event_official_whatsapp')return {data:{display:'(33) 99999-1111'},error:null};
  if(name==='live_member_rate_limit')return {data:true,error:null};
  return {data:[],error:null};
 });
 const fetch=vi.fn(async(url:string)=>{if(!url.endsWith('/selfservice-message-worker'))throw new Error('Real messages forbidden');return new Response('{}');});
 const math=Object.create(Math);math.random=()=>0;
 runInNewContext(compiled,{Deno:{env:{get:()=> 'test-only'},serve:(h:any)=>handler=h},withAccessLog:(_:string,h:any)=>h,
  createClient:()=>({from:(t:string)=>new Query(t),rpc}),isAuthorizedCron:async()=>true,resolveEventNumber:async()=>({id:'number',targetPhone:'5533999991111'}),
  normalizeBrPhone:(v:string)=>v,orderInstagram,selfservicePhoneKey,resolveOrderChoice,choiceIdentity,registrationAddressFieldError,
  loadSelfserviceAdvertising:async()=>null,ordinaryAllowed:()=>false,
  verifyAccessCode:async(_sb:any,_phone:string,code:string)=>code==='123456',
  Request,Response,Headers,URL,crypto:webcrypto,fetch,console,Math:math});
 async function request(body:Row){if(!handler)throw new Error('No handler');const response=await handler(new Request('http://localhost/test',{method:'POST',body:JSON.stringify(body)}));return {status:response.status,data:await response.json()};}
 return {ids,tables,messages,rpc,fetch,request,setConflict:()=>conflict=true,enablePhaseCE:()=>{phaseCE=true;tables.events[0].self_service_lifetime_registration_enabled=true;tables.live_selfservice_accesses[0].whatsapp_confirmed_at=null;},setLifetime:(hasAudit=true)=>{lifetime=true;audited=hasAudit;tables.live_selfservice_accesses[0].event_id='55555555-5555-4555-8555-555555555555';tables.live_selfservice_accesses[0].confirmed_number_id='old-number';}};
}
describe('cadastro reutilizado no handler real, sem provedores',()=>{
 it('confirma dois pedidos e enfileira uma mensagem com dois links',async()=>{
  const f=fixture();const {status}=await f.request({action:'confirmed',access_id:access});expect(status).toBe(200);
  expect(f.messages).toHaveLength(1);expect(f.messages[0].p_message_key).toBe(`confirm:${access}`);
  expect(f.messages[0].p_payload.order_ids).toEqual(f.ids);
  for(const id of f.ids)expect(f.messages[0].p_payload.text).toContain(`/pedido/teste/carrinho/${id.replace(/-/g,'')}`);
  expect(f.tables.customer_registrations).toHaveLength(2);
 });
 it('pedido novo agrupa todos os links pendentes com a chave original do pedido',async()=>{
  const f=fixture();await f.request({action:'send_cart',orderId:f.ids[1]});
  expect(f.messages).toHaveLength(1);expect(f.messages[0].p_payload.order_ids).toEqual(f.ids);expect(f.messages[0].p_message_key).toBe(`cart:${f.ids[1]}`);
  await f.request({action:'send_cart',orderId:f.ids[0]});expect(f.messages).toHaveLength(1);
 });
 it('não reenvia o pedido que já tinha link',async()=>{
  const f=fixture();f.tables.orders[0].selfservice_cart_sent_at='2026-12-03T20:00:00Z';await f.request({action:'send_cart',orderId:f.ids[1]});
  expect(f.messages[0].p_payload.order_ids).toEqual([f.ids[1]]);expect(f.messages[0].p_payload.text).not.toContain(f.ids[0].replace(/-/g,''));
 });
 it('todos os links já enviados não geram nenhuma resposta nova',async()=>{
  const f=fixture();f.tables.orders.forEach(o=>o.selfservice_cart_sent_at='2026-12-03T20:00:00Z');
  await f.request({action:'confirmed',access_id:access});expect(f.messages).toHaveLength(0);expect(f.fetch).not.toHaveBeenCalled();
 });
 it('retorno verificado usa o cadastro sem confirmar sozinho ou gerar link',async()=>{
  const f=fixture();f.tables.live_selfservice_accesses[0].whatsapp_confirmed_at=null;
  const {status,data}=await f.request({action:'reuse_registration',slug:'teste',phone,code:'123456',access_id:access});
  expect(status).toBe(200);expect(data.wa_url).toContain('https://wa.me/');expect(data.details).toBeUndefined();
  expect(f.tables.live_selfservice_accesses[0].whatsapp_confirmed_at).toBeNull();expect(f.messages).toHaveLength(0);expect(f.fetch).not.toHaveBeenCalled();
 });
 it('conflito confirmado pelo servidor não copia nem envia',async()=>{
  const f=fixture();f.setConflict();await f.request({action:'send_cart',orderId:f.ids[0]});expect(f.messages).toHaveLength(0);expect(f.tables.customer_registrations).toHaveLength(0);
 });
 it('um pedido mantém exatamente o texto e a chave anteriores',async()=>{
  const f=fixture(1);await f.request({action:'send_cart',orderId:f.ids[0]});
  expect(f.messages[0].p_message_key).toBe(`cart:${f.ids[0]}`);
  expect(f.messages[0].p_payload.text).toBe(`Oii @pessoa_teste, cadastro confirmado 😁\n\nSegue o link do seu carrinho:\nhttps://checkout.bananacalcados.com.br/pedido/teste/carrinho/${f.ids[0].replace(/-/g,'')}\n\n💰 *Pagando em até 20 minutos* do primeiro envio do carrinho você ganha *R$ 10,00* de cashback pra usar no próximo produto!\n\nDaqui a pouco volto pra ver se deu tudo certinho, tá bom? 😉\n\n⚠️ *ESTE É O ÚNICO WHATSAPP OFICIAL DA BANANA CALÇADOS: (33) 99999-1111. NÃO REALIZE PAGAMENTO POR NENHUM OUTRO NÚMERO.*`);
 });
 it('retorno com código errado não expõe nem reaproveita cadastro',async()=>{
  const f=fixture();const {status,data}=await f.request({action:'reuse_registration',slug:'teste',phone,code:'000000',access_id:access});
  expect(status).toBe(403);expect(data.details).toBeUndefined();expect(f.messages).toHaveLength(0);
 });
 it('cadastro de live anterior só envia após reaproveitamento auditado, pela instância atual',async()=>{
  const f=fixture(1);f.setLifetime();const {data}=await f.request({action:'send_cart',orderId:f.ids[0]});
  expect(data.sent).toBe(true);expect(f.messages).toHaveLength(1);expect(f.messages[0].p_number_id).toBe('number');
  expect(f.messages[0].p_payload.order_ids).toEqual([f.ids[0]]);
  expect(f.rpc.mock.calls.some(([name])=>name==='live_registration_reuse_apply')).toBe(false);
 });
 it('cadastro antigo sem histórico de botão não dispara nada',async()=>{
  const f=fixture(1);f.setLifetime(false);await f.request({action:'send_cart',orderId:f.ids[0]});
  expect(f.messages).toHaveLength(0);expect(f.fetch).not.toHaveBeenCalled();
 });
 it('callbacks repetidos de cadastro antigo reservam apenas um link',async()=>{
  const f=fixture(1);f.setLifetime();await f.request({action:'send_cart',orderId:f.ids[0]});const {data}=await f.request({action:'send_cart',orderId:f.ids[0]});
  expect(f.messages).toHaveLength(1);expect(data.sent).toBe(false);expect(f.fetch).toHaveBeenCalledTimes(1);
 });
 it('pedido antigo que já recebeu link não é reenviado',async()=>{
  const f=fixture(1);f.setLifetime();f.tables.orders[0].selfservice_cart_sent_at='2026-12-05T16:00:00Z';await f.request({action:'send_cart',orderId:f.ids[0]});
  expect(f.messages).toHaveLength(0);expect(f.fetch).not.toHaveBeenCalled();
 });
 it('CPF conflitante de cadastro antigo impede o envio',async()=>{
  const f=fixture(1);f.setLifetime();f.setConflict();await f.request({action:'send_cart',orderId:f.ids[0]});
  expect(f.messages).toHaveLength(0);expect(f.fetch).not.toHaveBeenCalled();
 });
 it('identificação vitalícia entrega apenas nome e endereço resumido e agenda o prazo',async()=>{
  const f=fixture(1);f.enablePhaseCE();const {status,data}=await f.request({action:'identify',slug:'teste',phone});
  expect(status).toBe(200);expect(data.lifetime_registration).toBe(true);expect(data.delivery_address).toContain('nº ***');expect(data.auto_seconds).toBe(60);
  expect(data.details).toBeNull();expect(data.cpf).toBeUndefined();expect(data.email).toBeUndefined();expect(data.delivery_address).not.toContain(details.address_number);expect(JSON.stringify(data)).not.toContain(details.cpf);expect(JSON.stringify(data)).not.toContain(details.email);
  expect(f.rpc).toHaveBeenCalledWith('live_registration_lifetime_identify',{p_access_id:access,p_phone:phone});
 });
 it('confirmação em um toque devolve só o deep link e aplica endereço alternativo',async()=>{
  const f=fixture(1);f.enablePhaseCE();
  const alt={cep:'35000001',address:'Rua Nova',address_number:'456',complement:'',neighborhood:'Centro',city:'GV',state:'MG'};
  const {status,data}=await f.request({action:'lifetime_confirm',slug:'teste',phone,access_id:access,alt_address:alt});
  expect(status).toBe(200);expect(data.wa_url).toContain(encodeURIComponent('#'));
  expect(data.details).toBeUndefined();expect(data.delivery_address).toBeUndefined();expect(JSON.stringify(data)).not.toContain(details.cpf);
  const apply=f.rpc.mock.calls.find(([name])=>name==='live_registration_lifetime_apply')?.[1];
  expect(apply.p_mode).toBe('confirmação_1_toque');expect(apply.p_alt_address).toEqual(alt);
  expect(f.tables.live_selfservice_accesses[0].whatsapp_confirmed_at).toBeNull();expect(f.messages).toHaveLength(0);
 });
 it('com o interruptor desligado a ação nova não copia nem envia',async()=>{
  const f=fixture(1);const {status}=await f.request({action:'lifetime_confirm',slug:'teste',phone,access_id:access});
  expect(status).toBe(409);expect(f.messages).toHaveLength(0);expect(f.tables.customer_registrations).toHaveLength(0);
 });
 it('envio automático usa instância atual, chave do carrinho e aviso de endereço',async()=>{
  const f=fixture(1);f.enablePhaseCE();const {data}=await f.request({action:'lifetime_auto_cart',access_id:access,orderId:f.ids[0]});
  expect(data.sent).toBe(true);expect(f.messages).toHaveLength(1);
  expect(f.messages[0].p_number_id).toBe('number');expect(f.messages[0].p_payload.order_ids).toEqual([f.ids[0]]);
  expect(f.messages[0].p_payload.text).toContain('Entrega em: Rua Teste, nº ***, Centro, GV/MG. Mudou de endereço? Me avisa aqui antes de pagar 😉');
  expect(f.fetch).toHaveBeenCalledTimes(1);expect(f.fetch.mock.calls[0][0]).toContain('/selfservice-message-worker');
 });
 it('abrir edição cancela o agendamento pelo servidor',async()=>{
  const f=fixture(1);f.enablePhaseCE();const {data}=await f.request({action:'lifetime_cancel',slug:'teste',phone,access_id:access});
  expect(data.ok).toBe(true);expect(f.rpc).toHaveBeenCalledWith('live_registration_lifetime_cancel',{p_access_id:access,p_phone:phone});
 });
});
