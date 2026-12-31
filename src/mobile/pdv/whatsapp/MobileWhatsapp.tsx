import { friendlyError } from '@/lib/chat/friendlyError';
import { useEffect,useRef,useState } from 'react';
import { Link,useLocation,useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft,Search,RefreshCw,User,CheckCheck,Loader2,MoreVertical,ArrowRightLeft,ChevronDown,MessageSquarePlus } from 'lucide-react';
import { Sheet,SheetContent,SheetHeader,SheetTitle } from '@/components/ui/sheet';
import { Button } from '@/components/ui/button';
import { Select,SelectContent,SelectItem,SelectTrigger,SelectValue } from '@/components/ui/select';
import { supabase } from '@/integrations/supabase/client';
import { useCurrentUserId } from '@/hooks/useCurrentUserId';
import { CHAT_LANE_META,type ChatLane } from '@/lib/chat/conversationLanes';
import { fetchMobileConversationPage,type MobileConversation,type MobileMessage } from '@/lib/chat/mobileWhatsappReads';
import { mobileConversationKey,type AttemptPayload,type MobileSendAttempt } from '@/lib/chat/mobileSendAttempt';
import type { SendBaseParams,SendProvider } from '@/hooks/chat/useChatSender';
import { assignMobileConversation,markMobileConversationRead,moveMobileConversationLane,reopenMobileConversation,recordMobileReply } from '@/lib/chat/mobileWhatsappActions';
import { isVirtualSeller } from '@/lib/pos/virtualSellers';
import { useMobileWhatsapp } from './useMobileWhatsapp';
import { useMobileSend } from './useMobileSend';
import { MobileWhatsappMessages } from './MobileWhatsappMessages';
import { MobileWhatsappComposer } from './MobileWhatsappComposer';
import { MobileWhatsappCatalog } from './MobileWhatsappCatalog';
import { MobileWhatsappCustomer } from './MobileWhatsappCustomer';
import { MobileWhatsappReplies } from './MobileWhatsappReplies';
import { toast } from 'sonner';
import './whatsapp.css';
import { readQuotedHistory } from './quotedHistory';
import { readWhatsappSeller,saveWhatsappSeller } from './sellerSession';
import { markOpenConversation } from '@/lib/push/posMobilePush';
import { MobilePushCard } from '../MobilePushCard';
import { usePurchaseBan, usePurchaseBanBatch } from '@/hooks/usePurchaseBan';
import { PurchaseBanBanner, PurchaseBanBadge, PurchaseBanWatermark } from '@/components/chat/PurchaseBanControls';
import { MobileScheduledMessagesInline } from './MobileWhatsappSchedule';
import { ChannelLinkBar } from '@/components/chat/ChannelLinkBar';
import { getIgLink, igLinkQueryKey } from '@/lib/chat/igWhatsappLink';
import { MobileFinishSheet, MobileInstanceSheet, useLongPress } from './MobileWhatsappBulk';
import { finishConversations, markConversationsRead, summarize, toggleSelection, bulkKey, fetchContactInstances, type BulkTarget } from '@/lib/chat/mobileBulkActions';
import { MobileNewConversationSheet,type NewConversationPick } from './MobileNewConversation';
import { firstMessageMode } from '@/lib/chat/newConversation';
import { cancelPendingScheduledMessage, createScheduledMessage, listPendingScheduledMessages, updatePendingScheduledMessage } from '@/lib/chat/scheduledMessages';

const LANES:[string,string][]=[['all','Todas as linhas'],...Object.entries(CHAT_LANE_META).map(([k,v])=>[k,v.title]),['awaiting_payment','Aguardando pagamento'],['archived','Arquivadas'],['dispatch','Disparos']] as [string,string][];
const listTime=(iso:string)=>{const d=new Date(iso),now=new Date(),y=new Date();y.setDate(now.getDate()-1);if(d.toDateString()===now.toDateString())return d.toLocaleTimeString('pt-BR',{hour:'2-digit',minute:'2-digit'});if(d.toDateString()===y.toDateString())return 'Ontem';return d.toLocaleDateString('pt-BR',{day:'2-digit',month:'2-digit',year:'2-digit'});};
export function MobileWhatsapp({storeId}:{storeId:string;sellerId:string|null}){
 const [sellerId,setSellerId]=useState(()=>readWhatsappSeller(storeId));
 const [gate,setGate]=useState(()=>!readWhatsappSeller(storeId));
 const candidates=useQuery({queryKey:['m-wa-seller-gate',storeId],enabled:gate,staleTime:300000,queryFn:async()=>{
  const {data,error}=await supabase.from('pos_sellers').select('id,name,linked_user_id').eq('store_id',storeId).eq('is_active',true).order('name').limit(100);
  if(error)throw error;return (data||[]).filter(s=>!isVirtualSeller(s.name));
 }});
 useEffect(()=>{const saved=readWhatsappSeller(storeId);setSellerId(saved);setGate(!saved);},[storeId]);
 useEffect(()=>{document.body.setAttribute('data-mobile-pdv-whatsapp','');return()=>document.body.removeAttribute('data-mobile-pdv-whatsapp');},[]);
 if(gate)return <main className="m-wa-list mx-auto min-h-screen max-w-md p-4 pb-24"><h1 className="m-wa-title mb-5 text-xl font-semibold">Quem está atendendo?</h1>
  {candidates.isLoading&&<Loader2 className="animate-spin"/>}{candidates.isError&&<p role="alert">Não consegui carregar os vendedores. <Button variant="ghost" onClick={()=>void candidates.refetch()}>Atualizar</Button></p>}
  <div className="space-y-2">{candidates.data?.map(s=><Button variant="outline" key={s.id} className="min-h-14 w-full justify-start" onClick={()=>{saveWhatsappSeller(storeId,s);setSellerId(s.id);setGate(false);}}><User className="h-6 w-6"/>{s.name}</Button>)}</div>
  <Button variant="ghost" className="mt-4 min-h-12 w-full" onClick={()=>{setSellerId(null);setGate(false);}}>Pular (sem vendedor)</Button>
 </main>;
 return <MobileWhatsappScreen key={`${storeId}:${sellerId}`} storeId={storeId} sellerId={sellerId} onChangeSeller={()=>setGate(true)}/>;
}
function MobileWhatsappScreen({storeId,sellerId,onChangeSeller}:{storeId:string;sellerId:string|null;onChangeSeller:()=>void}){
 const navigate=useNavigate(),location=useLocation();const currentUserId=useCurrentUserId();
 const [term,setTerm]=useState('');const [query,setQuery]=useState('');const [numberId,setNumberId]=useState<string|null>(null);const [lane,setLane]=useState('all');const [quoted,setQuoted]=useState<MobileMessage|null>(null);
 const parts=location.pathname.replace(/^\/m\/pdv\/whatsapp\/?/,'').split('/').filter(Boolean);
 const phone=parts[0]?decodeURIComponent(parts[0]):null,routeNumber=parts[1]==='none'?null:parts[1]||null,action=parts[2]||null;
 const [chosen,setChosen]=useState<MobileConversation|null>(null);
 const [waPick,setWaPick]=useState<string|null>(null);
 const [newOpen,setNewOpen]=useState(false);
 // Conversa nova sem histórico: alvo provisório até a primeira mensagem aparecer na lista.
 const draft=useRef<MobileConversation|null>(null);
 const target=phone&&chosen?.phone===phone&&chosen.whatsapp_number_id===routeNumber?chosen:null;
 const api=useMobileWhatsapp(storeId,sellerId,query,numberId,lane,target);
 const banIdentity=target?.channel==='instagram'?{instagram_user_id:target.phone}:{phone:target?.phone};
 const purchaseBan=usePurchaseBan(banIdentity,Boolean(target));
 const banList=usePurchaseBanBatch(api.rows.map(c=>({key:mobileConversationKey(c.phone,c.whatsapp_number_id),...(c.channel==='instagram'?{instagram_user_id:c.phone}:{phone:c.phone})})));
 const {attempts,send:dispatch}=useMobileSend(api.messages);
 const [online,setOnline]=useState(navigator.onLine);const [extraBusy,setExtraBusy]=useState(false);const extraLock=useRef(false);const [routingNumber,setRoutingNumber]=useState<string|null>(null);
 const seller=useQuery({queryKey:['m-wa-seller',sellerId],enabled:!!sellerId,staleTime:300000,queryFn:async()=>{const {data,error}=await supabase.from('pos_sellers').select('id,name,linked_user_id').eq('id',sellerId||'').eq('store_id',storeId).eq('is_active',true).maybeSingle();if(error)throw error;return data;}});
 const colleagues=useQuery({queryKey:['m-wa-colleagues',storeId],enabled:action==='atendente',staleTime:300000,queryFn:async()=>{const {data,error}=await supabase.from('pos_sellers').select('id,name,linked_user_id').eq('store_id',storeId).eq('is_active',true).order('name').limit(100);if(error)throw error;return (data||[]).filter(s=>!isVirtualSeller(s.name));}});
 useEffect(()=>{const t=setTimeout(()=>setQuery(term.trim()),400);return()=>clearTimeout(t);},[term]);
 useEffect(()=>{const update=()=>setOnline(navigator.onLine);window.addEventListener('online',update);window.addEventListener('offline',update);return()=>{window.removeEventListener('online',update);window.removeEventListener('offline',update);};},[]);
 const targetKey=phone?mobileConversationKey(phone,routeNumber):'';
 // Direct: mesma busca (e mesmo cache) da barra de vínculo — 1 leitura ao abrir a conversa, nunca na lista.
 const igLink=useQuery({queryKey:igLinkQueryKey(target?.phone||''),enabled:target?.channel==='instagram',staleTime:60000,queryFn:()=>getIgLink(target!.phone,target!.customer_name)});
 const igPhone=target?.channel==='instagram'?igLink.data?.linked?.phone||null:null;
 useEffect(()=>{setQuoted(null);setRoutingNumber(null);if(!phone){setChosen(null);return;}let alive=true;
  const known=api.rows.find(c=>c.phone===phone&&c.whatsapp_number_id===routeNumber);if(known){setChosen(known);return;}
  void fetchMobileConversationPage(storeId,sellerId,phone,routeNumber,'all',0).then(rows=>{if(alive)setChosen(rows.find(c=>c.phone===phone&&c.whatsapp_number_id===routeNumber)||(draft.current?.phone===phone&&draft.current.whatsapp_number_id===routeNumber?draft.current:null));}).catch(()=>{if(alive)setChosen(null);});
  return()=>{alive=false;};
 },[targetKey,storeId,sellerId]);
 // Tell the server which chat is on screen so this device gets no push for it (only when this device has push active).
 useEffect(()=>{if(!phone)return;const mark=()=>markOpenConversation(document.hidden?null:phone,document.hidden?null:routeNumber);mark();document.addEventListener('visibilitychange',mark);return()=>{document.removeEventListener('visibilitychange',mark);markOpenConversation(null,null);};},[phone,routeNumber]);
 // Keep headers/assignment current after a message refresh without rebuilding targets every render.
 useEffect(()=>{if(!phone)return;const row=api.rows.find(c=>c.phone===phone&&c.whatsapp_number_id===routeNumber);if(row)setChosen(prev=>JSON.stringify(prev)===JSON.stringify(row)?prev:row);},[api.rows,phone,routeNumber]);
 const frame=useRef<HTMLDivElement>(null);
 useEffect(()=>{
  const viewport=window.visualViewport;const resize=()=>{frame.current?.style.setProperty('--m-wa-height',`${viewport?.height||window.innerHeight}px`);frame.current?.style.setProperty('--m-wa-top',`${viewport?.offsetTop||0}px`);};
  resize();viewport?.addEventListener('resize',resize);viewport?.addEventListener('scroll',resize);return()=>{viewport?.removeEventListener('resize',resize);viewport?.removeEventListener('scroll',resize);};
 },[phone]);
 const sendNumber=api.numbers.find(n=>n.id===(target?.whatsapp_number_id||routingNumber))||(target&&!target.whatsapp_number_id&&api.numbers.length===1?api.numbers[0]:null);
 const provider:SendProvider=sendNumber?.provider==='meta'?'meta':sendNumber?.provider==='uazapi'?'uazapi':sendNumber?.provider==='wasender'?'wasender':'zapi';
 const activeKey=target?mobileConversationKey(target.phone,sendNumber?.id||target.whatsapp_number_id):'';
 const scheduleNumberId=sendNumber?.id||target?.whatsapp_number_id||null;
 const canSchedule=Boolean(target&&sendNumber&&target.channel!=='instagram'&&target.channel!=='messenger');
 const scheduled=useQuery({queryKey:['m-wa-scheduled',target?.phone,scheduleNumberId],enabled:canSchedule,staleTime:30000,queryFn:()=>listPendingScheduledMessages(target!.phone,scheduleNumberId)});
 const refreshScheduled=()=>scheduled.refetch().catch(()=>undefined);
 const saveScheduled=async(message:string,scheduledAt:string)=>{
  if(!target||!canSchedule||!online)throw new Error('Sem internet ou instância disponível para agendar.');
  await createScheduledMessage({phone:target.phone,message,scheduledAt,whatsappNumberId:scheduleNumberId,createdBy:seller.data?.linked_user_id||currentUserId});
  await refreshScheduled();
 };
 const editScheduled=async(id:string,message:string,scheduledAt:string)=>{await updatePendingScheduledMessage(id,message,scheduledAt);await refreshScheduled();};
 const cancelScheduled=async(id:string)=>{await cancelPendingScheduledMessage(id);await refreshScheduled();};
 const isDraft=!!target&&draft.current===target&&api.messages.length===0;
 // Número oficial sem conversa: a primeira mensagem só por template aprovado (regra da Nova conversa).
 const needsTemplate=isDraft&&firstMessageMode(sendNumber?.provider,null)==='template';
 const startNew=(p:NewConversationPick)=>{setNewOpen(false);const ph=p.existingPhone||p.phone;
  if(!p.existingPhone)draft.current={phone:p.phone,whatsapp_number_id:p.numberId,last_message:'',last_message_at:new Date().toISOString(),unread_count:0,direction:'outgoing',customer_name:p.name||p.phone,is_group:false,channel:'whatsapp',lane:'new' as ChatLane,conversation_status:'open',assigned_to:null,assigned_name:null,archived:false,awaiting_payment:false};
  else draft.current=null;
  setChosen(draft.current);navigate(`/m/pdv/whatsapp/${encodeURIComponent(ph)}/${p.numberId}`);};
 const busy=attempts.some(a=>a.state==='sending'&&mobileConversationKey(a.phone,a.numberId)===activeKey);
 const open=(c:MobileConversation)=>{setChosen(c);navigate(`/m/pdv/whatsapp/${encodeURIComponent(c.phone)}/${c.whatsapp_number_id||'none'}`);};
 const baseUrl=target?`/m/pdv/whatsapp/${encodeURIComponent(target.phone)}/${target.whatsapp_number_id||'none'}`:'/m/pdv/whatsapp';
 const send=async(p:AttemptPayload,retryId?:string)=>{
  const t=target,n=sendNumber;if(!t||!n||!online){toast.error(!online?'Sem internet. Nada será enviado ao reconectar.':'Escolha a instância da conversa.');return false;}
  if(!retryId&&attempts.some(a=>!a.superseded&&a.state==='uncertain'&&a.phone===t.phone&&a.numberId===n.id&&a.text===p.text&&(a.mediaUrl||'')===(p.mediaUrl||''))){toast.error('Confira a conversa e use Reenviar na mensagem não confirmada.');return false;}
  const channel=t.channel==='instagram'?'instagram':t.channel==='messenger'?'messenger':'whatsapp';
  const params:SendBaseParams={phone:t.phone,route:{channel,provider,numberId:n.id},senderUserId:seller.data?.linked_user_id||currentUserId,senderName:seller.data?.name||null,
   hooks:{onBeforeSend:()=>reopenMobileConversation(t.phone,t.whatsapp_number_id),onAfterSend:()=>recordMobileReply(t.phone,sellerId)}};
  const ok=await dispatch(params,p,retryId);
  if(ok){
   if(!t.assigned_to){const owner=seller.data?.linked_user_id||sellerId||currentUserId;if(owner)void assignMobileConversation(t.phone,t.whatsapp_number_id,owner,seller.data?.name||null).catch(()=>undefined);}
   void api.refreshMessages();void api.refresh();
  }return ok;
 };
 const retry=(a:MobileSendAttempt)=>{if(window.confirm('A confirmação pode ter se perdido e a mensagem já pode ter chegado. Você conferiu na conversa e quer reenviar mesmo assim?'))void send(a,a.id);};
 const perform=async(run:()=>Promise<unknown>)=>{if(extraLock.current||!online)return;extraLock.current=true;setExtraBusy(true);try{await run();void api.refresh();toast.success('Atualizado.');}catch(e){toast.error(friendlyError(e,'Não consegui atualizar.'));}finally{extraLock.current=false;setExtraBusy(false);}};
 const touch=useRef<number|null>(null);const [picker,setPicker]=useState<'number'|'lane'|null>(null);
 const [selected,setSelected]=useState<BulkTarget[]>([]);const [selecting,setSelecting]=useState(false);const [finishFor,setFinishFor]=useState<BulkTarget[]|null>(null);const [bulkBusy,setBulkBusy]=useState(false);const [instanceSheet,setInstanceSheet]=useState(false);
 const longPress=useLongPress((c:MobileConversation)=>{setSelecting(true);setSelected(prev=>toggleSelection(prev,c));});
 const exitSelection=()=>{setSelecting(false);setSelected([]);};
 const runBulk=async(kind:'read'|'finish',items:BulkTarget[],reason=''):Promise<boolean>=>{
  if(!items.length||bulkBusy||!online)return false;setBulkBusy(true);
  try{const results=kind==='read'?await markConversationsRead(items):await finishConversations(items,reason,seller.data?.linked_user_id||sellerId);
   const {ok,failed}=summarize(results);
   if(failed)toast.error(`${ok} ${kind==='read'?'marcada(s) como lida(s)':'finalizada(s)'}; ${failed} falharam.`);else toast.success(`${ok} ${kind==='read'?'marcada(s) como lida(s)':'finalizada(s)'}.`);
   setSelected(prev=>prev.filter(p=>!results.some(r=>r.ok&&bulkKey(r)===bulkKey(p))));if(!failed)setSelecting(false);void api.refresh();return failed===0;
  }catch(e){toast.error(friendlyError(e,'Não consegui concluir.'));return false;}finally{setBulkBusy(false);}
 };
 const openWhatsappPhone=async(p:string)=>{try{const list=await fetchContactInstances(storeId,p);if(list.filter(i=>i.last_message_at).length>1){setWaPick(p);return;}const best=list.find(i=>i.last_message_at)||list[0];if(!best){toast.error('Nenhuma instância disponível.');return;}setChosen(null);navigate(`/m/pdv/whatsapp/${encodeURIComponent(best.phone||p)}/${best.id}`);}catch(e){toast.error(friendlyError(e,'Não consegui abrir.'));}};
 const laneOptions:[string,string][]=LANES;
 const numberLabel=numberId?api.numbers.find(n=>n.id===numberId)?.label||'Instância':'Instância';
 const laneLabel=lane==='all'||lane==='unread'?'Linha':laneOptions.find(([k])=>k===lane)?.[1]||'Linha';
 if(!phone)return <div className="m-wa-list mx-auto min-h-screen w-full max-w-md pb-24">
  <header className="sticky top-0 z-10 m-wa-surface">
   {selecting&&<div className="flex min-h-14 items-center gap-2 px-2" role="toolbar" aria-label="Seleção">
    <Button variant="ghost" size="icon" className="h-11 w-11" aria-label="Sair da seleção" onClick={exitSelection}><ArrowLeft/></Button>
    <strong className="flex-1">{selected.length} selecionada{selected.length===1?'':'s'}</strong>
    <Button variant="outline" className="h-11" disabled={!selected.length||bulkBusy||!online} onClick={()=>void runBulk('read',selected)}><CheckCheck className="mr-1 h-4 w-4"/>Marcar como lidas</Button>
    <Button className="h-11" disabled={!selected.length||bulkBusy||!online} onClick={()=>setFinishFor(selected)}>Finalizar</Button>
   </div>}
   <div className="flex min-h-14 items-center gap-1 px-2"><Button asChild variant="ghost" size="icon" className="h-11 w-11 text-[var(--wa-icon)]" aria-label="Voltar ao PDV"><Link to="/m/pdv/mais"><ArrowLeft/></Link></Button><h1 className="m-wa-title flex-1 text-[22px] font-bold">WhatsApp</h1><Button variant="ghost" size="icon" className="h-11 w-11 text-[var(--wa-icon)]" aria-label="Atualizar conversas" onClick={()=>void api.refresh()}><RefreshCw className={api.loading?'animate-spin':''}/></Button></div>
   <div className="px-3 pb-2"><label className="flex h-11 items-center gap-3 rounded-full m-wa-search px-4"><Search className="h-5 w-5 shrink-0 text-[var(--wa-icon)]"/><input className="min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-[var(--wa-tick)]" aria-label="Buscar conversa" placeholder="Pesquisar nome ou telefone" value={term} onChange={e=>setTerm(e.target.value)}/></label></div>
   <Button variant="ghost" className="mx-3 mb-2 min-h-11 max-w-[calc(100%-24px)] justify-start text-[var(--wa-brand)]" onClick={onChangeSeller}><User className="h-5 w-5"/><span className="truncate">Atendendo: {seller.data?.name||'Sem vendedor'}</span><span className="text-xs">Trocar</span></Button>
   <div className="flex gap-2 overflow-x-auto px-3 pb-2 [scrollbar-width:none]" role="toolbar" aria-label="Filtros">
    <button type="button" className="m-wa-chip" data-active={lane==='all'} onClick={()=>setLane('all')}>Todas</button>
    <button type="button" className="m-wa-chip" data-active={lane==='unread'} onClick={()=>setLane('unread')}>Não lidas</button>
    <Button variant="ghost" className="m-wa-chip" data-active={lane==='mine'} disabled={!sellerId} onClick={()=>setLane('mine')}>Minhas</Button>
    <button type="button" className="m-wa-chip" data-active={!!numberId} onClick={()=>setPicker('number')}>{numberLabel}<ChevronDown className="h-4 w-4"/></button>
    <button type="button" className="m-wa-chip" data-active={lane!=='all'&&lane!=='unread'} onClick={()=>setPicker('lane')}>{laneLabel}<ChevronDown className="h-4 w-4"/></button>
   </div>
  </header>
  <div className="px-3 pt-2"><MobilePushCard compact storeId={storeId} sellerId={sellerId}/></div>
  {!online&&<p role="status" className="m-wa-search p-3 text-sm">Sem internet. Envio indisponível.</p>}{api.error&&<p role="alert" className="p-3 text-sm text-destructive">{api.error}</p>}
  <ul onTouchStart={e=>{touch.current=e.touches[0]?.clientY||null;}} onTouchEnd={e=>{if(touch.current!==null&&e.changedTouches[0]&&e.changedTouches[0].clientY-touch.current>80&&window.scrollY===0)void api.refresh();touch.current=null;}}>
  {api.rows.map(c=>{const unread=c.unread_count>0;const ours=c.direction==='outgoing';return <li key={mobileConversationKey(c.phone,c.whatsapp_number_id)}><button type="button" className="flex w-full items-center gap-3 px-3 py-2 text-left m-wa-row" data-selected={selected.some(x=>bulkKey(x)===bulkKey(c))} aria-pressed={selecting?selected.some(x=>bulkKey(x)===bulkKey(c)):undefined} {...longPress.bind(c)} onContextMenu={e=>e.preventDefault()} onClick={()=>{if(longPress.consumed())return;if(selecting){setSelected(prev=>toggleSelection(prev,c));return;}open(c);}}>
  <span aria-hidden className="flex h-[52px] w-[52px] shrink-0 items-center justify-center rounded-full bg-[var(--wa-avatar)] text-lg font-semibold text-[var(--wa-icon)]">{selecting&&selected.some(x=>bulkKey(x)===bulkKey(c))?<CheckCheck className="h-7 w-7 text-[var(--wa-brand)]"/>:c.customer_name?.[0]?.toUpperCase()||<User className="h-7 w-7"/>}</span>
  <span className="min-w-0 flex-1 border-b border-[var(--wa-divider)] py-2"><span className="flex items-baseline justify-between gap-2"><strong className="truncate text-[17px] font-medium text-[var(--wa-text)]">{c.customer_name}</strong><time className={`shrink-0 text-xs ${unread?'font-semibold text-[var(--wa-brand)]':'text-[var(--wa-secondary)]'}`}>{listTime(c.last_message_at)}</time></span>
  <PurchaseBanBadge ban={banList.data?.find(b=>b.key===mobileConversationKey(c.phone,c.whatsapp_number_id))?.ban}/><span className="mt-0.5 flex items-center gap-2"><span className="flex min-w-0 flex-1 items-center gap-1 text-[15px] text-[var(--wa-secondary)]">{ours&&<CheckCheck className="h-4 w-4 shrink-0 text-[var(--wa-tick)]"/>}<span className="truncate">{c.last_message}</span></span>{unread&&<span aria-label={`${c.unread_count} não lidas`} className="m-wa-unread flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full px-1.5 text-xs font-semibold">{c.unread_count}</span>}</span>
  <span className="mt-1 inline-flex max-w-full items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium m-wa-seller-badge" data-assigned={!!c.assigned_to}><User className="h-3.5 w-3.5 shrink-0"/><span className="truncate">{c.assigned_name||'Sem vendedor'}</span></span>
  <span className="block truncate text-[11px] text-[var(--wa-tick)]">{CHAT_LANE_META[c.lane]?.title} · {api.numbers.find(n=>n.id===c.whatsapp_number_id)?.label||'Sem instância'}</span></span>
  </button></li>;})}
  </ul>{(api.loading||api.scopeLoading)&&<Loader2 className="mx-auto my-6 animate-spin text-[var(--wa-brand)]"/>}{!api.loading&&!api.scopeLoading&&!api.rows.length&&!api.error&&<p className="p-6 text-center text-[var(--wa-secondary)]">Nenhuma conversa encontrada.</p>}{api.hasMore&&<Button variant="outline" className="mx-3 my-4 h-12 w-[calc(100%-24px)] rounded-full" disabled={api.loading} onClick={()=>void api.refresh(true)}>Carregar mais conversas</Button>}
  <Sheet open={!!picker} onOpenChange={o=>{if(!o)setPicker(null);}}><SheetContent side="bottom" className="max-h-[80dvh] overflow-y-auto rounded-t-2xl"><SheetHeader><SheetTitle>{picker==='number'?'Instância':'Linha de atendimento'}</SheetTitle></SheetHeader><div className="mt-2">
   {(picker==='number'?[['all','Todas as instâncias'] as [string,string],...api.numbers.map(n=>[n.id,n.label] as [string,string])]:laneOptions).map(([k,label])=>{const active=picker==='number'?(numberId||'all')===k:lane===k;return <button key={k} type="button" className={`flex min-h-12 w-full items-center justify-between px-2 text-left text-base ${active?'font-semibold text-[var(--wa-brand)]':''}`} onClick={()=>{if(picker==='number')setNumberId(k==='all'?null:k);else setLane(k);setPicker(null);}}>{label}{active&&<CheckCheck className="h-5 w-5"/>}</button>;})}
  </div></SheetContent></Sheet>
  {!selecting&&<button type="button" aria-label="Nova conversa" className="fixed bottom-24 right-4 z-20 flex h-14 w-14 items-center justify-center rounded-2xl bg-[var(--wa-brand)] text-white shadow-lg" onClick={()=>setNewOpen(true)}><MessageSquarePlus className="h-6 w-6"/></button>}
  <MobileNewConversationSheet open={newOpen} numbers={api.numbers} defaultNumberId={numberId} onClose={()=>setNewOpen(false)} onPick={startNew}/>
  <MobileFinishSheet open={!!finishFor} count={finishFor?.length||0} busy={bulkBusy} onClose={()=>setFinishFor(null)} onPick={async r=>{if(finishFor&&await runBulk('finish',finishFor,r))setFinishFor(null);}}/>
 </div>;
 return <div ref={frame} className="m-wa-frame fixed inset-x-0 z-50 mx-auto flex w-full max-w-md flex-col bg-background">
  <Button variant="ghost" className="m-wa-surface h-11 shrink-0 justify-start rounded-none px-3 text-[var(--wa-brand)]" onClick={onChangeSeller}><User className="h-5 w-5"/><span className="min-w-0 truncate">Atendendo: {seller.data?.name||'Sem vendedor'}</span><span className="ml-auto text-xs">Trocar</span></Button>
  <header className="m-wa-chat-header flex h-14 shrink-0 items-center gap-1 px-1 shadow-sm"><button type="button" className="m-wa-icon" aria-label="Voltar às conversas" onClick={()=>navigate(action?baseUrl:'/m/pdv/whatsapp')}><ArrowLeft className="h-6 w-6"/></button><button type="button" className="flex min-w-0 flex-1 items-center gap-2 text-left" aria-label="Ações da cliente" onClick={()=>navigate(`${baseUrl}/cliente`)}><span aria-hidden className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--wa-avatar)] font-semibold text-[var(--wa-icon)]">{target?.customer_name?.[0]?.toUpperCase()||<User className="h-6 w-6"/>}</span><span className="min-w-0"><h1 className="truncate text-[17px] font-semibold">{target?.customer_name||'Conversa'}</h1><p className="truncate text-xs text-[var(--wa-secondary)]">{sendNumber?.label||target?.phone}</p></span></button><button type="button" className="m-wa-icon" aria-label="Atendente e linha" onClick={()=>navigate(`${baseUrl}/atendente`)}><MoreVertical className="h-6 w-6"/></button></header>
  {!online&&<p role="status" className="shrink-0 bg-muted p-2 text-sm">Sem internet. Não haverá reenvio automático.</p>}
  <PurchaseBanBanner ban={purchaseBan.ban}/>
  {target&&!action&&!target.is_group&&<div className="m-wa-surface flex shrink-0 flex-col gap-1 border-b border-[var(--wa-divider)] px-3 py-1.5">
   {target.channel!=='instagram'&&target.channel!=='messenger'&&<button type="button" className="flex min-h-9 items-center gap-2 text-left text-sm" aria-label="Trocar instância" onClick={()=>setInstanceSheet(true)}><span className="text-[var(--wa-secondary)]">Enviando por:</span><strong className="truncate text-[var(--wa-brand)]">{sendNumber?.label||'escolha a instância'}</strong><ChevronDown className="ml-auto h-4 w-4 shrink-0"/></button>}
   {target.channel!=='messenger'&&<ChannelLinkBar channel={target.channel==='instagram'?'instagram':'whatsapp'} id={target.phone} handleHint={target.channel==='instagram'?target.customer_name:null} onOpenWhatsapp={p=>void openWhatsappPhone(p)} onOpenDirect={(ig,n)=>{setChosen(null);navigate(`/m/pdv/whatsapp/${encodeURIComponent(ig)}/${n||'none'}`);}} extra={igPhone?<Button size="sm" variant="outline" className="h-8 shrink-0" onClick={()=>navigate(`${baseUrl}/cliente`)}>Ficha</Button>:null}/>}
  </div>}
  {waPick&&<MobileInstanceSheet open storeId={storeId} phone={waPick} currentId={null} onClose={()=>setWaPick(null)} onPick={i=>{const p=waPick;setWaPick(null);setChosen(null);navigate(`/m/pdv/whatsapp/${encodeURIComponent(i.phone||p)}/${i.id}`);}}/>}
  {target&&<MobileInstanceSheet open={instanceSheet} storeId={storeId} phone={target.phone} currentId={target.whatsapp_number_id} onClose={()=>setInstanceSheet(false)} onPick={i=>{setInstanceSheet(false);setChosen(null);navigate(`/m/pdv/whatsapp/${encodeURIComponent(i.phone||target.phone)}/${i.id}`);}}/>}
  {!target?<div className="p-6"><p>Conversa indisponível nesta loja ou para este atendente.</p><Button variant="outline" className="mt-4 h-12" onClick={()=>navigate('/m/pdv/whatsapp')}>Voltar à lista</Button></div>:action?<main className="min-h-0 flex-1 overflow-y-auto p-4">
   {attempts.some(a=>!a.superseded&&a.state==='uncertain'&&mobileConversationKey(a.phone,a.numberId)===activeKey)&&<Button variant="outline" className="mb-4 h-auto min-h-12 w-full whitespace-normal text-destructive" onClick={()=>navigate(baseUrl)}>Não confirmada — confira na conversa antes de reenviar</Button>}
   {action==='catalogo'?<MobileWhatsappCatalog provider={provider} send={p=>send(p)} onDone={()=>navigate(baseUrl)}/>:action==='respostas'||action==='modelos'?<MobileWhatsappReplies templates={action==='modelos'} numberId={sendNumber?.id||null} name={target.customer_name} send={p=>send(p)} onDone={()=>navigate(baseUrl)}/>:action==='atendente'?<div className="space-y-4"><h2 className="font-bold">Atendente e linha</h2><p>{target.assigned_name||'Sem atendente'}</p><Button variant="outline" className="h-12 w-full" disabled={extraBusy||!online} onClick={()=>void perform(()=>markMobileConversationRead(target.phone,target.whatsapp_number_id))}><CheckCheck className="mr-2 h-5 w-5"/>Marcar como lida</Button>{!target.is_group&&<Button variant="outline" className="h-12 w-full" disabled={extraBusy||bulkBusy||!online||target.conversation_status==='finished'} onClick={()=>setFinishFor([{phone:target.phone,whatsapp_number_id:target.whatsapp_number_id}])}>{target.conversation_status==='finished'?'Conversa finalizada':'Finalizar conversa'}</Button>}<MobileFinishSheet open={!!finishFor} count={1} busy={bulkBusy} onClose={()=>setFinishFor(null)} onPick={async r=>{if(finishFor&&await runBulk('finish',finishFor,r)){setFinishFor(null);navigate('/m/pdv/whatsapp');}}}/><Select disabled={extraBusy||!online} onValueChange={v=>void perform(()=>moveMobileConversationLane(target.phone,target.whatsapp_number_id,v as 'new'|'unread'|'followup'|'live'|'support'))}><SelectTrigger className="h-12" aria-label="Mover de linha"><SelectValue placeholder="Mover de linha"/></SelectTrigger><SelectContent>{(['new','unread','followup','live','support'] as ChatLane[]).map(k=><SelectItem key={k} value={k}>{CHAT_LANE_META[k].title}</SelectItem>)}</SelectContent></Select><h3 className="font-bold">Atribuir atendimento</h3>{colleagues.data?.map(s=><Button key={s.id} variant="outline" className="h-12 w-full justify-start" disabled={extraBusy||!online} onClick={()=>void perform(()=>assignMobileConversation(target.phone,target.whatsapp_number_id,s.linked_user_id||s.id,s.name))}><ArrowRightLeft className="mr-2 h-4 w-4"/>{s.name}</Button>)}</div>:<MobileWhatsappCustomer key={`${targetKey}:${action}:${parts[3]||''}:${igPhone||''}`} target={target} customerPhone={igPhone} action={action} saleId={parts[3]} sellerId={sellerId} sellerName={seller.data?.name||null} provider={provider} send={p=>send(p)}/>}
  </main>:<>
   {api.error&&<p role="alert" className="p-2 text-sm text-destructive">{api.error}</p>}
   {!sendNumber&&<Select value={routingNumber||undefined} onValueChange={setRoutingNumber}><SelectTrigger className="h-12" aria-label="Instância de envio"><SelectValue placeholder="Escolha a instância"/></SelectTrigger><SelectContent>{api.numbers.map(n=><SelectItem key={n.id} value={n.id}>{n.label}</SelectItem>)}</SelectContent></Select>}
   <div className="relative flex min-h-0 flex-1 flex-col"><PurchaseBanWatermark active={Boolean(purchaseBan.ban)}/><MobileWhatsappMessages key={`history:${targetKey}`} messages={api.messages} attempts={attempts.filter(a=>mobileConversationKey(a.phone,a.numberId)===activeKey)} older={api.hasOlder} loading={api.olderLoading} loadOlder={api.loadOlder} quote={setQuoted} retry={retry} onOpenContact={target.whatsapp_number_id?(ph,name)=>startNew({phone:ph,numberId:target.whatsapp_number_id as string,existingPhone:null,name:name||null}):undefined} readOriginal={id=>readQuotedHistory(target,id)} bottomContentKey={(scheduled.data||[]).map(item=>`${item.id}:${item.scheduled_at}:${item.message}`).join('|')} scheduledMessages={canSchedule?<>{scheduled.error&&<div role="alert" className="m-wa-scheduled-inline rounded-lg border border-destructive/30 bg-background p-3 text-sm"><span>Não consegui carregar os agendamentos.</span><Button type="button" variant="outline" className="mt-2 w-full" onClick={()=>void refreshScheduled()}>Tentar de novo</Button></div>}<MobileScheduledMessagesInline items={scheduled.data||[]} onEdit={editScheduled} onCancel={cancelScheduled}/></>:null}/></div>
   {needsTemplate&&<div role="status" className="m-wa-surface shrink-0 border-t border-[var(--wa-divider)] p-3 text-sm"><p>Número oficial e a pessoa ainda não falou com ele: a primeira mensagem precisa ser um template aprovado.</p><Button className="mt-2 h-12 w-full rounded-full" onClick={()=>navigate(`${baseUrl}/modelos`)}>Escolher template</Button></div>}
   {!needsTemplate&&<MobileWhatsappComposer key={targetKey} disabled={!online||busy||!sendNumber} quoted={quoted} cancelQuote={()=>setQuoted(null)} send={p=>send(p)} openCatalog={()=>navigate(`${baseUrl}/catalogo`)} openReplies={()=>navigate(`${baseUrl}/respostas`)} openTemplates={provider==='meta'?()=>navigate(`${baseUrl}/modelos`):undefined} schedule={canSchedule?saveScheduled:undefined}/>}
  </>}
 </div>;
}
