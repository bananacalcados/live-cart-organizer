import { friendlyError } from '@/lib/chat/friendlyError';
import { useEffect,useRef,useState } from 'react';
import { Camera,Video,Image,FileText,Mic,Send,ShoppingBag,Zap,X,Loader2,Paperclip,Smile,Trash2,Headphones,LayoutTemplate,Clock } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { uploadMediaToStorage } from '@/components/MediaAttachmentPicker';
import { toast } from 'sonner';
import type { AttemptPayload } from '@/lib/chat/mobileSendAttempt';
import type { MobileMessage } from '@/lib/chat/mobileWhatsappReads';
import { getMaxSizeForType,getMaxSizeLabel } from '@/constants/mediaLimits';
import { MobileMediaPreview } from './MobileMediaPreview';
import { MobileScheduleMessageSheet } from './MobileWhatsappSchedule';
import { mobileMediaKind,mediaDraftError } from './mediaDraft';
interface Props { disabled:boolean; quoted:MobileMessage|null; cancelQuote:()=>void; send:(p:AttemptPayload)=>Promise<boolean>; openCatalog:()=>void; openReplies:()=>void; openTemplates?:()=>void; schedule?:(message:string,scheduledAt:string)=>Promise<void> }
const EMOJIS='😀 😂 😍 🥰 😘 😊 😉 🙏 👍 👏 🙌 💪 ❤️ 💛 💚 💜 🔥 ✨ 🎉 🎁 👠 👡 👟 🛍️ 📦 🚚 💳 💰 ✅ ❌ ⏰ 📍 📸 😢 😅 🤩 😎 🤗 👋 💬'.split(' ');
const fmt=(s:number)=>`${Math.floor(s/60)}:${String(s%60).padStart(2,'0')}`;
export function MobileWhatsappComposer({disabled,quoted,cancelQuote,send,openCatalog,openReplies,openTemplates,schedule}:Props){
 const [text,setText]=useState('');const [file,setFile]=useState<File|null>(null);const [busy,setBusy]=useState(false);const lock=useRef(false);
 const [recording,setRecording]=useState(false);const [seconds,setSeconds]=useState(0);const recorder=useRef<MediaRecorder|null>(null);const stream=useRef<MediaStream|null>(null);const discard=useRef(false);
 const [sheet,setSheet]=useState<'attach'|'emoji'|'camera'|null>(null);const [scheduleOpen,setScheduleOpen]=useState(false);
 const image=useRef<HTMLInputElement>(null),camera=useRef<HTMLInputElement>(null),videoCamera=useRef<HTMLInputElement>(null),document=useRef<HTMLInputElement>(null),audio=useRef<HTMLInputElement>(null),field=useRef<HTMLTextAreaElement>(null);
 useEffect(()=>()=>{discard.current=true;if(recorder.current?.state==='recording')recorder.current.stop();stream.current?.getTracks().forEach(t=>t.stop());},[]);
 useEffect(()=>{if(!recording)return;setSeconds(0);const t=setInterval(()=>setSeconds(s=>s+1),1000);return()=>clearInterval(t);},[recording]);
 const pick=(f?:File)=>{if(f){const error=mediaDraftError(f);if(error){toast.error(error);return;}setFile(f);}setSheet(null);};
 const submit=async(override?:File)=>{
   const current=override||file;
   if(lock.current||disabled||(!text.trim()&&!current)||!navigator.onLine)return;
   lock.current=true;setBusy(true);
   try{
     const draft=text.trim();let url:string|null=null;let kind:string|undefined;
     if(current){kind=mobileMediaKind(current);
       if(kind!=='image'&&current.size>getMaxSizeForType(current.type))throw new Error(`Arquivo muito grande. Limite ${getMaxSizeLabel(current.type)}.`);
       url=await uploadMediaToStorage(current);if(!url)throw new Error('Arquivo não enviado.');
     }
     setText('');setFile(null);
     await send({text:draft||(kind==='audio'?'[áudio]':`[${kind}]`),mediaUrl:url||undefined,mediaType:kind,quotedMessageId:quoted?.message_id||null});cancelQuote();
   }catch(e){toast.error(friendlyError(e,'Não consegui preparar o envio.'));}finally{lock.current=false;setBusy(false);}
 };
 const startRecording=async()=>{
   try{
     if(!navigator.mediaDevices?.getUserMedia||typeof MediaRecorder==='undefined')throw new Error('Gravação indisponível neste navegador');
     stream.current=await navigator.mediaDevices.getUserMedia({audio:true});
     const mime=['audio/webm;codecs=opus','audio/mp4'].find(m=>MediaRecorder.isTypeSupported(m));
     const r=new MediaRecorder(stream.current,mime?{mimeType:mime}:undefined);const chunks:Blob[]=[];
     discard.current=false;
     r.ondataavailable=e=>{if(e.data.size)chunks.push(e.data);};
     r.onstop=()=>{setRecording(false);stream.current?.getTracks().forEach(t=>t.stop());if(discard.current)return;
       const f=new File(chunks,`audio.${r.mimeType.includes('mp4')?'m4a':'webm'}`,{type:r.mimeType});
       setFile(f);};
     recorder.current=r;r.start();setRecording(true);
   }catch(e){toast.error(friendlyError(e,'Não consegui acessar o microfone.'));}
 };
 const stopRecording=()=>{discard.current=false;if(recorder.current?.state==='recording')recorder.current.stop();};
 const cancelRecording=()=>{discard.current=true;recorder.current?.stop();};
 const hasContent=!!text.trim()||!!file;
 const attach:[typeof Camera,string,string,()=>void][]=[
   [FileText,'Documento','var(--wa-violet)',()=>document.current?.click()],[Camera,'Câmera','var(--wa-camera)',()=>setSheet('camera')],[Image,'Galeria','var(--wa-gallery)',()=>image.current?.click()],
   [Headphones,'Áudio','var(--wa-audio)',()=>audio.current?.click()],[ShoppingBag,'Catálogo','var(--wa-brand)',()=>{setSheet(null);openCatalog();}],[Zap,'Respostas rápidas','var(--wa-quick)',()=>{setSheet(null);openReplies();}],
   ...(schedule?[[Clock,'Agendar','var(--wa-template)',()=>{setSheet(null);setScheduleOpen(true);}] as [typeof Camera,string,string,()=>void]]:[]),
   ...(openTemplates?[[LayoutTemplate,'Modelos API','var(--wa-template)',()=>{setSheet(null);openTemplates();}] as [typeof Camera,string,string,()=>void]]:[]),
 ];
 return <footer className="m-wa-composer shrink-0 px-2 pt-2 pb-[max(8px,env(safe-area-inset-bottom))]">
  {(quoted||file)&&<div className="mb-1 space-y-1 rounded-2xl m-wa-surface p-2 shadow-sm">
   {quoted&&<div className="flex items-center gap-2 rounded-lg border-l-4 border-[var(--wa-brand)] m-wa-quote p-2 text-sm"><span className="min-w-0 flex-1"><strong className="block text-[var(--wa-brand)]">Respondendo a {quoted.direction==='outgoing'?'você':quoted.sender_name||'cliente'}</strong><span className="block truncate">{quoted.message}</span></span><Button type="button" variant="ghost" size="icon" className="m-wa-icon" aria-label="Cancelar resposta" onClick={cancelQuote}><X className="h-6 w-6"/></Button></div>}
   {file&&<MobileMediaPreview file={file} discard={()=>setFile(null)}/>}
  </div>}
  <div className="flex items-end gap-2">
   {recording?<div className="flex min-h-12 min-w-0 flex-1 items-center gap-2 rounded-full m-wa-surface px-2 shadow-sm"><button type="button" className="m-wa-icon text-destructive" aria-label="Cancelar gravação" onClick={cancelRecording}><Trash2 className="h-6 w-6"/></button><span className="h-3 w-3 animate-pulse rounded-full bg-red-500"/><span role="status" className="flex-1 text-base tabular-nums">{fmt(seconds)} · Gravando…</span></div>
   :<div className="flex min-h-12 min-w-0 flex-1 items-end rounded-[24px] m-wa-surface shadow-sm">
     <button type="button" className="m-wa-icon" aria-label="Emojis" onClick={()=>setSheet(sheet==='emoji'?null:'emoji')}><Smile className="h-6 w-6"/></button>
     <textarea ref={field} aria-label="Mensagem" placeholder="Mensagem" value={text} onChange={e=>setText(e.target.value)} rows={1} disabled={busy} className="max-h-32 min-h-12 min-w-0 flex-1 resize-none bg-transparent py-3 text-base outline-none placeholder:text-[var(--wa-tick)]"/>
     <button type="button" className="m-wa-icon" aria-label="Anexar" disabled={disabled||busy} onClick={()=>setSheet(sheet==='attach'?null:'attach')}><Paperclip className="h-6 w-6 -rotate-45"/></button>
     {!text.trim()&&<button type="button" className="m-wa-icon" aria-label="Tirar foto" disabled={disabled||busy} onClick={()=>camera.current?.click()}><Camera className="h-6 w-6"/></button>}
   </div>}
   {recording?<button type="button" className="m-wa-fab" aria-label="Parar e ouvir áudio" disabled={disabled} onClick={stopRecording}><Mic className="h-6 w-6"/></button>
   :hasContent?<button type="button" className="m-wa-fab" aria-label="Enviar mensagem" disabled={disabled||busy} onClick={()=>void submit()}>{busy?<Loader2 className="h-6 w-6 animate-spin"/>:<Send className="h-6 w-6"/>}</button>
   :<button type="button" className="m-wa-fab" aria-label="Gravar áudio" disabled={disabled||busy} onClick={()=>void startRecording()}><Mic className="h-6 w-6"/></button>}
  </div>
  {sheet==='attach'&&<div role="menu" aria-label="Anexar" className="mt-2 grid grid-cols-4 gap-y-4 rounded-2xl m-wa-surface p-4 shadow-lg">
   {attach.map(([Icon,label,color,run])=><button key={label} role="menuitem" type="button" className="flex flex-col items-center gap-1 text-xs text-[var(--wa-icon)]" onClick={run}><span className="flex h-14 w-14 items-center justify-center rounded-full m-wa-attachment" style={{background:color}}><Icon className="h-6 w-6"/></span>{label}</button>)}
  </div>}
  {sheet==='emoji'&&<div aria-label="Emojis" className="mt-2 grid grid-cols-8 gap-1 rounded-2xl m-wa-surface p-2 shadow-lg">{EMOJIS.map(e=><button key={e} type="button" className="h-11 text-2xl" onClick={()=>{setText(t=>t+e);field.current?.focus();}}>{e}</button>)}</div>}
  {sheet==='camera'&&<div className="mt-2 grid grid-cols-2 gap-2 rounded-2xl m-wa-surface p-3"><Button variant="ghost" className="min-h-14" onClick={()=>camera.current?.click()}><Camera className="h-6 w-6"/>Tirar foto</Button><Button variant="ghost" className="min-h-14" onClick={()=>videoCamera.current?.click()}><Video className="h-6 w-6"/>Gravar vídeo</Button></div>}
  <input ref={image} aria-label="Fotos e vídeos da galeria" type="file" accept="image/*,video/*" hidden onChange={e=>{pick(e.target.files?.[0]);e.target.value='';}}/>
  <input ref={camera} type="file" accept="image/*" capture="environment" hidden onChange={e=>{pick(e.target.files?.[0]);e.target.value='';}}/>
  <input ref={videoCamera} aria-label="Vídeo da câmera" type="file" accept="video/*" capture="environment" hidden onChange={e=>{pick(e.target.files?.[0]);e.target.value='';}}/>
  <input ref={audio} type="file" accept="audio/*" hidden onChange={e=>{pick(e.target.files?.[0]);e.target.value='';}}/>
  <input ref={document} type="file" hidden onChange={e=>{pick(e.target.files?.[0]);e.target.value='';}}/>
  {schedule&&<MobileScheduleMessageSheet open={scheduleOpen} onOpenChange={setScheduleOpen} initialText={text} quoted={Boolean(quoted)} hasMedia={Boolean(file)} onSave={async(message,scheduledAt)=>{await schedule(message,scheduledAt);setText('');cancelQuote();}}/>}
 </footer>;
}
