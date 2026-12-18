import { useState, useEffect, useRef, useCallback } from "react";
import { format } from "date-fns";
import {
  CalendarIcon, Sparkles, Loader2, Play, Upload, Link as LinkIcon, Variable, Save, FileText,
  Mic, Square, Send, ShoppingBag, Image as ImageIcon, Trash2, Search, Plus, GripVertical,
  ChevronUp, ChevronDown, Type, BarChart3, RefreshCw
} from "lucide-react";
import { cn } from "@/lib/utils";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Calendar } from "@/components/ui/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Label } from "@/components/ui/label";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { toast } from "sonner";
import { WhatsAppFormattingToolbar } from "./WhatsAppFormattingToolbar";
import { type ShopifyProduct } from "@/lib/shopify";
import { fetchMarketingProducts, erpMasterFromId } from "@/lib/marketing/erpMarketing";
import { erpMasterOf, getProductSource } from "@/lib/liveProductSource";
import { resolveSendableImage, whatsappSendCandidates } from "@/lib/whatsapp/erpProductPhotos";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Switch } from "@/components/ui/switch";
import { Separator } from "@/components/ui/separator";
import { VipLinkBlockControls, VipDayLock, VIP_LINK_PLACEHOLDER, type VipLinkMode, type VipLinkProduct } from "./VipLinkControls";
import { appendDraftMedia, removeDraftMedia } from "@/lib/marketing/draftMediaCaption";
import { getOfficialProductUrl } from "@/lib/marketing/officialProductUrl";
import { GroupSendRoutingPanel } from "./GroupSendRoutingPanel";

export interface MediaItem {
  url: string;
  caption: string;
}

export interface MessageBlock {
  id: string;
  type: 'text' | 'image' | 'video' | 'audio' | 'document' | 'poll' | 'contact';
  content: string;
  mediaItems: MediaItem[];
  mediaUrl: string;
  pollOptions: string[];
  pollMaxOptions: number;
  /** Cartão de contato (só para blocos do tipo 'contact'). */
  contactName?: string;
  contactPhone?: string;
  /** Envia o link SEM a miniatura de prévia (só para blocos de texto). */
  disableLinkPreview?: boolean;
  /** Link de Atendimento VIP (texto/imagem/vídeo). */
  vipLinkMode?: VipLinkMode;
  vipLinkProduct?: VipLinkProduct | null;
  /** Descrição da mídia que falta subir (blocos de mídia em rascunho). */
  mediaBrief?: string;
}

export interface ScheduledMessageData {
  groupInstanceOverrides?: Record<string, string>;
  // Legacy single-message fields (kept for backward compat)
  messageType: string;
  messageContent: string;
  mediaUrl: string;
  mediaItems: MediaItem[];
  pollOptions: string[];
  pollMaxOptions: number;
  scheduledAt: Date | null;
  scheduledTime: string;
  sendSpeed: string;
  mentionAll: boolean;
  // New multi-block
  blocks?: MessageBlock[];
}

interface EditingMessage {
  group_instance_overrides?: Record<string, string> | null;
  id: string;
  message_type: string;
  message_content: string | null;
  media_url: string | null;
  poll_options: any;
  poll_max_options?: number | null;
  scheduled_at: string | null;
  send_speed: string;
  disable_link_preview?: boolean | null;
  contact_name?: string | null;
  contact_phone?: string | null;
  vip_link_mode?: string | null;
  vip_link_product?: any;
  message_group_id?: string | null;
  block_order?: number | null;
  created_by?: string | null;
  draft_batch?: string | null;
  media_brief?: string | null;
  status?: string | null;
}

interface MessageTemplate {
  id: string;
  name: string;
  message_type: string;
  message_content: string | null;
  media_url: string | null;
  poll_options: any;
}

interface ScheduledMessageFormProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSubmit: (data: ScheduledMessageData) => Promise<void>;
  onSendNow?: (data: ScheduledMessageData) => Promise<void>;
  /** Salva como rascunho (status 'draft') — permite faltar mídia/horário. */
  onSaveDraft?: (data: ScheduledMessageData) => Promise<void>;
  editingMessage?: EditingMessage | null;
  /** Todos os blocos da mensagem em edição (mesmo message_group_id), ordenados por block_order. */
  editingGroupMessages?: EditingMessage[] | null;
  onUpdate?: (id: string, data: ScheduledMessageData) => Promise<void>;
  /** Salva a mensagem INTEIRA (todos os blocos do grupo) preservando ids e metadados. */
  onUpdateGroup?: (anchorId: string, data: ScheduledMessageData) => Promise<void>;
  campaignId?: string;
  targetGroups?: string[];
  fallbackNumberId?: string | null;
  otherCampaigns?: { id: string; name: string }[];
  onScheduleToCampaign?: (data: ScheduledMessageData, targetCampaignId: string) => Promise<void>;
}

// {{link_atendimento}} não entra aqui: o botão do bloco (VipLinkBlockControls)
// só aparece quando o bloco tem link de atendimento, e a validação bloqueia o
// uso da variável em bloco sem link.
const VARIABLES = [
  { name: "nome_grupo", label: "Nome do Grupo" },
  { name: "data_hoje", label: "Data de Hoje" },
  { name: "horario", label: "Horário Atual" },
];

const BLOCK_TYPE_LABELS: Record<string, { icon: string; label: string }> = {
  text: { icon: "📝", label: "Texto" },
  image: { icon: "🖼️", label: "Imagem" },
  video: { icon: "🎬", label: "Vídeo" },
  audio: { icon: "🎵", label: "Áudio" },
  document: { icon: "📄", label: "Documento" },
  poll: { icon: "📊", label: "Enquete" },
  contact: { icon: "👤", label: "Contato" },
};

function generateId() {
  return Math.random().toString(36).slice(2, 10);
}

function createBlock(type: MessageBlock['type']): MessageBlock {
  return {
    id: generateId(),
    type,
    content: '',
    mediaItems: [],
    mediaUrl: '',
    pollOptions: type === 'poll' ? ['', ''] : [],
    pollMaxOptions: 1,
    contactName: '',
    contactPhone: '',
    disableLinkPreview: false,
    vipLinkMode: 'none',
    vipLinkProduct: null,
    mediaBrief: '',
  };
}

// ─── Individual Block Editor ───
function BlockEditor({
  block, onChange, onRemove, onMoveUp, onMoveDown, isFirst, isLast, onOpenShopify, onPickShopifyForLink,
}: {
  block: MessageBlock;
  onChange: (b: MessageBlock) => void;
  onRemove: () => void;
  onMoveUp: () => void;
  onMoveDown: () => void;
  isFirst: boolean;
  isLast: boolean;
  onOpenShopify: (blockId: string) => void;
  onPickShopifyForLink: (blockId: string) => void;
}) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [isUploading, setIsUploading] = useState(false);
  const [urlInput, setUrlInput] = useState('');
  const replaceInputRef = useRef<HTMLInputElement>(null);
  const replaceIndexRef = useRef<number>(-1);
  // Audio recording state
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const [isRecording, setIsRecording] = useState(false);
  const [recordingTime, setRecordingTime] = useState(0);
  const recordingIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const [audioPreviewUrl, setAudioPreviewUrl] = useState<string | null>(null);
  // Atalhos de "nossos números" no cartão de contato
  const [ourNumbers, setOurNumbers] = useState<{ id: string; label: string; phone: string }[]>([]);

  useEffect(() => {
    if (block.type !== 'contact' || ourNumbers.length > 0) return;
    (async () => {
      const { data } = await supabase
        .from('whatsapp_numbers_safe')
        .select('id, label, phone_display, uazapi_owner, wasender_phone_number')
        .eq('is_active', true)
        .order('is_default', { ascending: false });
      const rows = (data || [])
        .map((n: any) => ({
          id: n.id as string,
          label: (n.label as string) || 'Número',
          phone: String(n.uazapi_owner || n.wasender_phone_number || n.phone_display || '').replace(/\D/g, ''),
        }))
        .filter(n => n.phone.length >= 10);
      setOurNumbers(rows);
    })();
  }, [block.type]);

  const multiMediaTypes = ['image', 'video', 'document'];
  const isMultiMedia = multiMediaTypes.includes(block.type);

  const acceptTypes: Record<string, string> = {
    image: "image/*",
    video: "video/*",
    audio: "audio/*",
    document: ".pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.csv,.zip",
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;

    const { normalizeImageOrientation } = await import('@/lib/imageOrientation');

    if (block.type === 'audio') {
      // Single audio
      const file = files[0];
      const { getMaxSizeForType, getMaxSizeLabel, getMediaTypeLabel } = await import('@/constants/mediaLimits');
      if (file.size > getMaxSizeForType(file.type)) { toast.error(`${getMediaTypeLabel(file.type)} muito grande. O limite é ${getMaxSizeLabel(file.type)}.`); return; }
      setIsUploading(true);
      try {
        const ext = file.name.split('.').pop();
        const path = `group-messages/${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`;
        const { error } = await supabase.storage.from('marketing-attachments').upload(path, file);
        if (error) throw error;
        const { data: urlData } = supabase.storage.from('marketing-attachments').getPublicUrl(path);
        onChange({ ...block, mediaUrl: urlData.publicUrl });
        toast.success("Arquivo enviado!");
      } catch { toast.error("Erro no upload"); }
      finally { setIsUploading(false); }
    } else {
      // Multi media
      const remaining = 10 - block.mediaItems.length;
      if (files.length > remaining) { toast.error(`Máximo ${remaining} arquivo(s) restante(s)`); return; }
      setIsUploading(true);
      try {
        const newItems: MediaItem[] = [];
        for (const rawFile of Array.from(files)) {
          const { getMaxSizeForType, getMaxSizeLabel, getMediaTypeLabel } = await import('@/constants/mediaLimits');
          // Normaliza EXIF para imagens (corrige fotos deitadas vindas de celulares)
          const file = await normalizeImageOrientation(rawFile);
          if (file.size > getMaxSizeForType(file.type)) { toast.error(`${file.name}: ${getMediaTypeLabel(file.type)} muito grande. O limite é ${getMaxSizeLabel(file.type)}.`); continue; }
          const ext = file.name.split('.').pop();
          const path = `group-messages/${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`;
          const { error } = await supabase.storage.from('marketing-attachments').upload(path, file, { contentType: file.type });
          if (error) continue;
          const { data: urlData } = supabase.storage.from('marketing-attachments').getPublicUrl(path);
          newItems.push({ url: urlData.publicUrl, caption: '' });
        }
        onChange(appendDraftMedia(block, newItems));
        if (newItems.length) toast.success(`${newItems.length} arquivo(s) enviado(s)!`);
      } catch { toast.error("Erro no upload"); }
      finally { setIsUploading(false); if (e.target) e.target.value = ''; }
    }
  };

  /** Substitui o arquivo de um item já enviado, mantendo posição e legenda. */
  const handleReplaceFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    const idx = replaceIndexRef.current;
    if (e.target) e.target.value = '';
    if (!file || idx < 0 || idx >= block.mediaItems.length) return;
    const { getMaxSizeForType, getMaxSizeLabel, getMediaTypeLabel } = await import('@/constants/mediaLimits');
    if (file.size > getMaxSizeForType(file.type)) { toast.error(`${getMediaTypeLabel(file.type)} muito grande. O limite é ${getMaxSizeLabel(file.type)}.`); return; }
    setIsUploading(true);
    try {
      const { normalizeImageOrientation } = await import('@/lib/imageOrientation');
      const normalized = file.type.startsWith('image/') ? await normalizeImageOrientation(file) : file;
      const ext = normalized.name.split('.').pop();
      const path = `group-messages/${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`;
      const { error } = await supabase.storage.from('marketing-attachments').upload(path, normalized, { contentType: normalized.type });
      if (error) throw error;
      const { data: urlData } = supabase.storage.from('marketing-attachments').getPublicUrl(path);
      const next = [...block.mediaItems];
      next[idx] = { ...next[idx], url: urlData.publicUrl };
      // Se o tipo do arquivo mudou (ex.: foto -> vídeo), o bloco acompanha.
      const newType = normalized.type.startsWith('image/') ? 'image' : normalized.type.startsWith('video/') ? 'video' : 'document';
      onChange({ ...block, type: newType as MessageBlock['type'], mediaItems: next });
      toast.success('Arquivo substituído!');
    } catch { toast.error("Erro no upload"); }
    finally { setIsUploading(false); }
  };

  const addUrl = () => {
    if (!urlInput.trim()) return;
    onChange(appendDraftMedia(block, [{ url: urlInput.trim(), caption: '' }]));
    setUrlInput('');
  };

  const updateCaption = (idx: number, caption: string) => {
    const next = [...block.mediaItems];
    next[idx] = { ...next[idx], caption };
    onChange({ ...block, mediaItems: next });
  };

  const removeItem = (idx: number) => {
    onChange(removeDraftMedia(block, idx));
  };

  // Audio recording
  const startRecording = useCallback(async () => {
    try {
      const { getAudioMimeType, getAudioExtension, getAudioContentType } = await import('@/lib/audioRecorder');
      const mimeType = getAudioMimeType();
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mediaRecorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
      mediaRecorderRef.current = mediaRecorder;
      audioChunksRef.current = [];
      mediaRecorder.ondataavailable = (e) => { if (e.data.size > 0) audioChunksRef.current.push(e.data); };
      mediaRecorder.onstop = () => {
        stream.getTracks().forEach(t => t.stop());
        const ct = getAudioContentType(mimeType);
        const blob = new Blob(audioChunksRef.current, { type: ct });
        if (blob.size === 0) return;
        const previewUrl = URL.createObjectURL(blob);
        setAudioPreviewUrl(previewUrl);
        toast.success("Áudio gravado!");
      };
      mediaRecorder.start();
      setIsRecording(true);
      setRecordingTime(0);
      recordingIntervalRef.current = setInterval(() => setRecordingTime(t => t + 1), 1000);
    } catch { toast.error("Permissão de microfone negada"); }
  }, []);

  const stopRecording = useCallback(() => {
    if (mediaRecorderRef.current?.state !== 'inactive') mediaRecorderRef.current?.stop();
    setIsRecording(false);
    if (recordingIntervalRef.current) { clearInterval(recordingIntervalRef.current); recordingIntervalRef.current = null; }
  }, []);

  const confirmAudio = async () => {
    if (!audioPreviewUrl) return;
    setIsUploading(true);
    try {
      const resp = await fetch(audioPreviewUrl);
      const blob = await resp.blob();
      const path = `group-messages/audio-${Date.now()}.webm`;
      const { error } = await supabase.storage.from('marketing-attachments').upload(path, blob);
      if (error) throw error;
      const { data: urlData } = supabase.storage.from('marketing-attachments').getPublicUrl(path);
      onChange({ ...block, mediaUrl: urlData.publicUrl });
      URL.revokeObjectURL(audioPreviewUrl);
      setAudioPreviewUrl(null);
      toast.success("Áudio confirmado!");
    } catch { toast.error("Erro ao enviar áudio"); }
    finally { setIsUploading(false); }
  };

  const formatRecTime = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

  const typeInfo = BLOCK_TYPE_LABELS[block.type];

  return (
    <div className="border rounded-lg bg-card relative group">
      {/* Header with drag handle and controls */}
      <div className="flex items-center gap-1 p-2 border-b bg-muted/30 rounded-t-lg">
        <GripVertical className="h-4 w-4 text-muted-foreground cursor-grab" />
        <span className="text-xs font-medium flex-1">{typeInfo.icon} {typeInfo.label}</span>
        <div className="flex items-center gap-0.5">
          <Button variant="ghost" size="icon" className="h-6 w-6" onClick={onMoveUp} disabled={isFirst}>
            <ChevronUp className="h-3.5 w-3.5" />
          </Button>
          <Button variant="ghost" size="icon" className="h-6 w-6" onClick={onMoveDown} disabled={isLast}>
            <ChevronDown className="h-3.5 w-3.5" />
          </Button>
          <Button variant="ghost" size="icon" className="h-6 w-6" onClick={onRemove}>
            <Trash2 className="h-3.5 w-3.5 text-destructive" />
          </Button>
        </div>
      </div>

      <div className="p-3 space-y-2">
        {/* ── TEXT BLOCK ── */}
        {block.type === 'text' && (
          <>
            <Textarea
              ref={textareaRef}
              value={block.content}
              onChange={e => onChange({ ...block, content: e.target.value })}
              rows={4}
              placeholder="Escreva a sua mensagem... (use Enter para quebra de linha)"
            />
            <WhatsAppFormattingToolbar value={block.content} onChange={val => onChange({ ...block, content: val })} textareaRef={textareaRef} />
            <Button variant="outline" size="sm" className="gap-1" onClick={() => onOpenShopify(block.id)}>
              <ShoppingBag className="h-3.5 w-3.5" /> Produto Shopify
            </Button>
            {/(https?:\/\/|www\.)/i.test(block.content) && (
              <div className="flex items-center justify-between rounded-md border border-border bg-muted/40 px-3 py-2">
                <div className="space-y-0.5">
                  <p className="text-xs font-medium">Sem miniatura do link</p>
                  <p className="text-[11px] text-muted-foreground">
                    Envia o link limpo, sem a prévia com imagem (igual ao "X" do WhatsApp).
                  </p>
                </div>
                <Switch
                  checked={!!block.disableLinkPreview}
                  onCheckedChange={v => onChange({ ...block, disableLinkPreview: v })}
                />
              </div>
            )}
            <VipLinkBlockControls
              mode={block.vipLinkMode || 'none'}
              product={block.vipLinkProduct || null}
              text={block.content}
              onChange={(m, p) => onChange({ ...block, vipLinkMode: m, vipLinkProduct: p })}
              onInsertPlaceholder={() => onChange({ ...block, content: block.content.includes(VIP_LINK_PLACEHOLDER) ? block.content : `${block.content}${block.content ? '\n' : ''}${VIP_LINK_PLACEHOLDER}` })}
              onPickShopify={() => onPickShopifyForLink(block.id)}
            />
          </>
        )}

        {/* ── IMAGE / VIDEO / DOCUMENT BLOCK ── */}
        {isMultiMedia && (
          <>
            <div className="flex gap-2 flex-wrap">
              <Button variant="outline" size="sm" className="gap-1"
                onClick={() => fileInputRef.current?.click()}
                disabled={isUploading || block.mediaItems.length >= 10}>
                {isUploading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
                Upload
              </Button>
              {block.type === 'image' && (
                <Button variant="outline" size="sm" className="gap-1" onClick={() => onOpenShopify(block.id)}
                  disabled={block.mediaItems.length >= 10}>
                  <ShoppingBag className="h-3.5 w-3.5" /> Shopify
                </Button>
              )}
            </div>
            <input ref={fileInputRef} type="file" accept={acceptTypes[block.type]} multiple
              onChange={handleFileUpload} className="hidden" />
            <input ref={replaceInputRef} type="file" accept="image/*,video/*,.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.csv,.zip"
              onChange={handleReplaceFile} className="hidden" />

            {/* URL add */}
            <div className="flex gap-2">
              <Input placeholder="Ou cole URL..." value={urlInput} onChange={e => setUrlInput(e.target.value)} className="flex-1 text-xs" />
              <Button variant="outline" size="sm" disabled={!urlInput.trim() || block.mediaItems.length >= 10} onClick={addUrl}>
                <Plus className="h-3.5 w-3.5" />
              </Button>
            </div>

            {/* Items list */}
            {block.mediaItems.length === 0 && (
              <div className="space-y-1">
                <Label htmlFor={`draft-caption-${block.id}`}>Legenda (vai junto com a foto)</Label>
                <Textarea id={`draft-caption-${block.id}`} ref={textareaRef}
                  placeholder="Legenda (vai junto com a foto)" value={block.content}
                  onChange={e => onChange({ ...block, content: e.target.value })}
                  rows={4} className="text-xs" />
                <WhatsAppFormattingToolbar value={block.content}
                  onChange={content => onChange({ ...block, content })} textareaRef={textareaRef} />
              </div>
            )}
            {block.mediaItems.length > 0 && (
              <div className="space-y-2 max-h-48 overflow-y-auto">
                {block.mediaItems.map((item, i) => (
                  <div key={i} className="flex gap-2 items-start border rounded p-2">
                    <div className="w-14 h-14 bg-muted rounded shrink-0 overflow-hidden flex items-center justify-center">
                      {block.type === 'image' ? (
                        <img src={item.url} alt="" className="w-full h-full object-cover" />
                      ) : block.type === 'video' ? (
                        <video src={item.url} className="w-full h-full object-cover" />
                      ) : (
                        <FileText className="h-5 w-5 text-muted-foreground" />
                      )}
                    </div>
                    <div className="flex-1 space-y-1">
                      <Textarea placeholder="Legenda..." value={item.caption}
                        onChange={e => updateCaption(i, e.target.value)} rows={2} className="text-xs" />
                      <WhatsAppFormattingToolbar value={item.caption} onChange={val => updateCaption(i, val)} />
                    </div>
                    <div className="flex flex-col gap-1 shrink-0">
                      <Button variant="ghost" size="icon" aria-label={`Trocar arquivo ${i + 1}`} title="Trocar arquivo (mantém a legenda)" className="h-6 w-6" disabled={isUploading}
                        onClick={() => { replaceIndexRef.current = i; replaceInputRef.current?.click(); }}>
                        <RefreshCw className="h-3 w-3" />
                      </Button>
                      <Button variant="ghost" size="icon" aria-label={`Remover arquivo ${i + 1}`} className="h-6 w-6" onClick={() => removeItem(i)}>
                        <Trash2 className="h-3 w-3 text-destructive" />
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            )}
            <p className="text-[10px] text-muted-foreground">{block.mediaItems.length}/10 arquivos</p>
            <Input
              placeholder="Descrição da mídia (para rascunho): ex. foto do Confort preto, fundo branco"
              value={block.mediaBrief || ''}
              onChange={e => onChange({ ...block, mediaBrief: e.target.value })}
              className="text-xs"
            />
            {(block.type === 'image' || block.type === 'video') && (
              <VipLinkBlockControls
                mode={block.vipLinkMode || 'none'}
                product={block.vipLinkProduct || null}
                text={block.mediaItems.length ? block.mediaItems[block.mediaItems.length - 1].caption : block.content}
                onChange={(m, p) => onChange({ ...block, vipLinkMode: m, vipLinkProduct: p })}
                onInsertPlaceholder={() => {
                  const last = block.mediaItems.length - 1;
                  if (last < 0) {
                    onChange({ ...block, content: block.content.includes(VIP_LINK_PLACEHOLDER) ? block.content : `${block.content}${block.content ? '\n' : ''}${VIP_LINK_PLACEHOLDER}` });
                    return;
                  }
                  const items = block.mediaItems.map((it, i) => i === last && !it.caption.includes(VIP_LINK_PLACEHOLDER)
                    ? { ...it, caption: `${it.caption}${it.caption ? '\n' : ''}${VIP_LINK_PLACEHOLDER}` } : it);
                  onChange({ ...block, mediaItems: items });
                }}
                onPickShopify={() => onPickShopifyForLink(block.id)}
              />
            )}
            {(block.vipLinkMode || 'none') !== 'none' && block.mediaItems.length > 1 && (
              <p className="text-[10px] text-muted-foreground">O link vai na legenda do último arquivo.</p>
            )}
          </>
        )}

        {/* ── AUDIO BLOCK ── */}
        {block.type === 'audio' && (
          <>
            <Input
              placeholder="Descrição da mídia (para rascunho): ex. áudio da vendedora chamando pra live"
              value={block.mediaBrief || ''}
              onChange={e => onChange({ ...block, mediaBrief: e.target.value })}
              className="text-xs"
            />
            {!block.mediaUrl && !audioPreviewUrl && !isRecording && (
              <div className="flex gap-2">
                <Button variant="outline" size="sm" className="gap-1" onClick={() => fileInputRef.current?.click()}>
                  <Upload className="h-3.5 w-3.5" /> Upload
                </Button>
                <Button variant="outline" size="sm" className="gap-1" onClick={startRecording}>
                  <Mic className="h-3.5 w-3.5" /> Gravar
                </Button>
                <input ref={fileInputRef} type="file" accept="audio/*" onChange={handleFileUpload} className="hidden" />
              </div>
            )}
            {isRecording && (
              <div className="flex items-center gap-2">
                <span className="text-xs text-destructive font-medium animate-pulse">● {formatRecTime(recordingTime)}</span>
                <Button variant="destructive" size="sm" onClick={stopRecording} className="gap-1">
                  <Square className="h-3 w-3" /> Parar
                </Button>
              </div>
            )}
            {audioPreviewUrl && (
              <div className="space-y-2">
                <audio src={audioPreviewUrl} controls className="w-full h-10" />
                <div className="flex gap-2">
                  <Button size="sm" onClick={confirmAudio} disabled={isUploading} className="gap-1 flex-1">
                    {isUploading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
                    Confirmar
                  </Button>
                  <Button size="sm" variant="destructive" onClick={() => { URL.revokeObjectURL(audioPreviewUrl); setAudioPreviewUrl(null); }}>
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </div>
            )}
            {block.mediaUrl && !audioPreviewUrl && (
              <div className="flex items-center gap-2">
                <audio src={block.mediaUrl} controls className="flex-1 h-8" />
                <Button variant="ghost" size="icon" className="h-6 w-6" onClick={() => onChange({ ...block, mediaUrl: '' })}>
                  <Trash2 className="h-3 w-3 text-destructive" />
                </Button>
              </div>
            )}
            {/* URL input */}
            {!block.mediaUrl && !audioPreviewUrl && !isRecording && (
              <Input placeholder="Ou cole URL do áudio..." value={block.mediaUrl}
                onChange={e => onChange({ ...block, mediaUrl: e.target.value })} className="text-xs" />
            )}
          </>
        )}

        {/* ── POLL BLOCK ── */}
        {block.type === 'poll' && (
          <>
            <Textarea
              value={block.content}
              onChange={e => onChange({ ...block, content: e.target.value })}
              rows={2}
              placeholder="Pergunta da enquete..."
              className="text-sm"
            />
            <div className="space-y-1">
              {block.pollOptions.map((opt, i) => (
                <div key={i} className="flex items-center gap-1">
                  <Input placeholder={`Opção ${i + 1}`} value={opt}
                    onChange={e => {
                      const next = [...block.pollOptions];
                      next[i] = e.target.value;
                      onChange({ ...block, pollOptions: next });
                    }} className="text-xs" />
                  {block.pollOptions.length > 2 && (
                    <Button variant="ghost" size="icon" className="h-7 w-7"
                      onClick={() => onChange({ ...block, pollOptions: block.pollOptions.filter((_, idx) => idx !== i) })}>
                      <Trash2 className="h-3 w-3 text-destructive" />
                    </Button>
                  )}
                </div>
              ))}
              {block.pollOptions.length < 6 && (
                <Button variant="outline" size="sm" className="text-xs" onClick={() => onChange({ ...block, pollOptions: [...block.pollOptions, ''] })}>
                  + Opção
                </Button>
              )}
            </div>
            <div className="flex items-center justify-between pt-1 border-t">
              <Label className="text-xs">Múltiplas respostas</Label>
              <Switch checked={block.pollMaxOptions === 0} onCheckedChange={v => onChange({ ...block, pollMaxOptions: v ? 0 : 1 })} />
            </div>
          </>
        )}

        {/* ── CONTACT CARD BLOCK ── */}
        {block.type === 'contact' && (
          <>
            <p className="text-[11px] text-muted-foreground">
              Envia o cartão de contato. Quem receber toca no cartão e já abre a conversa com esse número.
            </p>
            <Input
              placeholder="Nome que vai aparecer no cartão (ex.: Banana Calçados)"
              value={block.contactName || ''}
              onChange={e => onChange({ ...block, contactName: e.target.value })}
              className="text-sm"
            />
            <Input
              placeholder="Número com DDI e DDD (ex.: 5533999999999)"
              value={block.contactPhone || ''}
              onChange={e => onChange({ ...block, contactPhone: e.target.value })}
              className="text-sm"
            />
            {ourNumbers.length > 0 && (
              <div className="flex flex-wrap gap-1 pt-1">
                <span className="text-[10px] text-muted-foreground self-center mr-1">Nossos números:</span>
                {ourNumbers.map(n => (
                  <Button
                    key={n.id}
                    variant="outline"
                    size="sm"
                    className="h-6 text-[11px] px-2"
                    onClick={() => onChange({ ...block, contactName: block.contactName || n.label, contactPhone: n.phone })}
                  >
                    {n.label}
                  </Button>
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

// ─── Main Composer ───
export function ScheduledMessageForm({ open, onOpenChange, onSubmit, onSendNow, onSaveDraft, editingMessage, editingGroupMessages, onUpdate, onUpdateGroup, campaignId, targetGroups = [], fallbackNumberId = null, otherCampaigns = [], onScheduleToCampaign }: ScheduledMessageFormProps) {
  const [groupInstanceOverrides, setGroupInstanceOverrides] = useState<Record<string, string>>({});
  const [showOtherCampaigns, setShowOtherCampaigns] = useState(false);
  const [selectedOtherCampaignId, setSelectedOtherCampaignId] = useState<string | null>(null);
  const [isSchedulingOther, setIsSchedulingOther] = useState(false);
  const [blocks, setBlocks] = useState<MessageBlock[]>([createBlock('text')]);
  const [scheduledDate, setScheduledDate] = useState<Date | undefined>(new Date());
  const [scheduledTime, setScheduledTime] = useState("12:00");
  const [sendSpeed, setSendSpeed] = useState("normal");
  const [mentionAll, setMentionAll] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [aiPrompt, setAiPrompt] = useState("");
  const [isGenerating, setIsGenerating] = useState(false);
  // Templates
  const [templates, setTemplates] = useState<MessageTemplate[]>([]);
  const [showTemplates, setShowTemplates] = useState(false);
  const [templateName, setTemplateName] = useState("");
  const [showSaveTemplate, setShowSaveTemplate] = useState(false);
  // Shopify
  const [shopifyProducts, setShopifyProducts] = useState<ShopifyProduct[]>([]);
  const [shopifySearch, setShopifySearch] = useState("");
  const [isLoadingProducts, setIsLoadingProducts] = useState(false);
  const [showShopifyPicker, setShowShopifyPicker] = useState(false);
  const [shopifySendMode, setShopifySendMode] = useState<"photo_only" | "link">("photo_only");
  const [shopifyTargetBlockId, setShopifyTargetBlockId] = useState<string | null>(null);
  const [shopifyForLink, setShopifyForLink] = useState(false);
  const [dayLocked, setDayLocked] = useState(false);
  const hasVipLink = blocks.some(b => (b.vipLinkMode || 'none') !== 'none');

  // Load editing message(s). Quando editingGroupMessages vem preenchido, abre a
  // MENSAGEM INTEIRA (todos os blocos do message_group_id), preservando a ordem.
  useEffect(() => {
    const rows = (editingGroupMessages && editingGroupMessages.length > 0)
      ? [...editingGroupMessages].sort((a, b) => (a.block_order ?? 0) - (b.block_order ?? 0))
      : (editingMessage ? [editingMessage] : null);
    if (rows) {
      setGroupInstanceOverrides(rows[0].group_instance_overrides || {});
      const multiMediaTypes = ['image', 'video', 'document'];
      const loaded = rows.map(row => {
        const b = createBlock(row.message_type as MessageBlock['type']);
        b.content = row.message_content || '';
        if (multiMediaTypes.includes(row.message_type) && row.media_url) {
          b.mediaItems = [{ url: row.media_url, caption: row.message_content || '' }];
          b.content = ''; // caption is stored in mediaItems
        }
        b.mediaUrl = row.media_url || '';
        b.disableLinkPreview = !!row.disable_link_preview;
        if (row.poll_options) {
          b.pollOptions = Array.isArray(row.poll_options) ? row.poll_options : ['', ''];
        }
        if (row.poll_max_options != null) b.pollMaxOptions = row.poll_max_options;
        b.contactName = row.contact_name || '';
        b.contactPhone = row.contact_phone || '';
        b.vipLinkMode = (row.vip_link_mode as VipLinkMode) || 'none';
        b.vipLinkProduct = row.vip_link_product || null;
        b.mediaBrief = row.media_brief || '';
        return b;
      });
      setBlocks(loaded);
      setSendSpeed(rows[0].send_speed || 'normal');
      if (rows[0].scheduled_at) {
        const d = new Date(rows[0].scheduled_at);
        setScheduledDate(d);
        setScheduledTime(`${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`);
      } else {
        setScheduledDate(undefined);
        setScheduledTime('12:00');
      }
    } else {
      resetForm();
    }
  }, [editingMessage, editingGroupMessages, open]);

  useEffect(() => { if (open) fetchTemplates(); }, [open]);

  // Variáveis reais cadastradas na campanha atual
  const [campaignVarNames, setCampaignVarNames] = useState<string[]>([]);
  useEffect(() => {
    if (!open || !campaignId) return;
    supabase.from("campaign_variables").select("variable_name").eq("campaign_id", campaignId)
      .then(({ data }) => {
        const names = (data || []).map((v: any) => String(v.variable_name)).filter(Boolean).sort();
        setCampaignVarNames(prev => prev.join("|") === names.join("|") ? prev : names);
      });
  }, [open, campaignId]);

  // Ao fechar o modal, limpa o painel de "outra campanha" e o formulário (exceto edição)
  useEffect(() => {
    if (!open) {
      setShowOtherCampaigns(false);
      setSelectedOtherCampaignId(null);
      if (!editingMessage) resetForm();
    }
  }, [open]);

  const fetchTemplates = async () => {
    const { data } = await supabase.from('group_message_templates').select('*').order('created_at', { ascending: false });
    setTemplates((data || []) as MessageTemplate[]);
  };

  const resetForm = () => {
    setGroupInstanceOverrides({});
    setBlocks([createBlock('text')]);
    setAiPrompt('');
    setTemplateName('');
    setMentionAll(false);
    setScheduledDate(new Date());
    setScheduledTime('12:00');
    setSendSpeed('normal');
  };

  const addBlock = (type: MessageBlock['type']) => {
    setBlocks(prev => [...prev, createBlock(type)]);
  };

  const updateBlock = (id: string, updated: MessageBlock) => {
    setBlocks(prev => prev.map(b => b.id === id ? updated : b));
  };

  const removeBlock = (id: string) => {
    setBlocks(prev => prev.length > 1 ? prev.filter(b => b.id !== id) : prev);
  };

  const moveBlock = (idx: number, dir: -1 | 1) => {
    const target = idx + dir;
    if (target < 0 || target >= blocks.length) return;
    setBlocks(prev => {
      const next = [...prev];
      [next[idx], next[target]] = [next[target], next[idx]];
      return next;
    });
  };

  // Build submit data from blocks
  const buildData = (dateOverride?: Date, timeOverride?: string, asDraft = false): ScheduledMessageData => {
    const first = blocks[0];
    return {
      groupInstanceOverrides,
      messageType: first.type,
      messageContent: first.content,
      mediaUrl: first.mediaUrl,
      mediaItems: first.mediaItems,
      pollOptions: first.pollOptions.filter(o => o.trim()),
      pollMaxOptions: first.pollMaxOptions,
      // Rascunho sem data escolhida: scheduled_at fica nulo (nunca 'hoje' implícito).
      scheduledAt: dateOverride || scheduledDate || (asDraft ? null : new Date()),
      scheduledTime: timeOverride || scheduledTime,
      sendSpeed,
      mentionAll,
      blocks,
    };
  };

  const validate = (): boolean => {
    for (const b of blocks) {
      if (b.type === 'text' && !b.content.trim()) { toast.error("Bloco de texto vazio"); return false; }
      if (['image', 'video', 'document'].includes(b.type) && b.mediaItems.length === 0) {
        toast.error(`Bloco de ${BLOCK_TYPE_LABELS[b.type].label} sem arquivos`); return false;
      }
      if (b.type === 'audio' && !b.mediaUrl) { toast.error("Bloco de áudio sem arquivo"); return false; }
      if (b.type === 'poll' && b.pollOptions.filter(o => o.trim()).length < 2) {
        toast.error("Enquete precisa de ao menos 2 opções"); return false;
      }
      if (b.type === 'contact') {
        const digits = (b.contactPhone || '').replace(/\D/g, '');
        if (!b.contactName?.trim()) { toast.error("Informe o nome do cartão de contato"); return false; }
        if (digits.length < 10) { toast.error("Número do contato inválido (use DDI + DDD)"); return false; }
      }
      const blockText = [b.content, ...b.pollOptions, ...b.mediaItems.map(m => m.caption)].join("\n");
      if ((b.vipLinkMode || 'none') === 'none' && /\{\{\s*link[-_]atendimento\s*\}\}/i.test(blockText)) {
        toast.error("Este bloco usa {{link_atendimento}} mas está sem link de atendimento");
        return false;
      }
    }
    if (!scheduledDate) { toast.error("Selecione uma data"); return false; }
    for (const b of blocks) {
      if (b.vipLinkMode === 'product' && !b.vipLinkProduct?.title?.trim()) {
        toast.error("Link do produto: vincule um produto ou informe o nome"); return false;
      }
    }
    if (hasVipLink && !dayLocked) { toast.error("Defina a instância de atendimento do dia"); return false; }
    return true;
  };

  const handleSubmit = async () => {
    if (!validate()) return;
    setIsSaving(true);
    try {
      await onSubmit(buildData());
      toast.success("AGENDAMENTO CONFIRMADO", {
        description: "A mensagem continua aberta para agendar em outra campanha.",
      });
    } catch (e: any) { toast.error("Erro ao salvar: " + (e?.message || "desconhecido")); }
    finally { setIsSaving(false); }
  };

  const handleConfirmOtherCampaign = async () => {
    if (!onScheduleToCampaign || !selectedOtherCampaignId || !validate()) return;
    setIsSchedulingOther(true);
    try {
      const target = otherCampaigns.find(c => c.id === selectedOtherCampaignId);
      await onScheduleToCampaign(buildData(), selectedOtherCampaignId);
      toast.success("AGENDAMENTO CONFIRMADO", {
        description: target ? `Mensagem agendada na campanha ${target.name}.` : undefined,
      });
      setSelectedOtherCampaignId(null);
      setShowOtherCampaigns(false);
    } catch (e: any) { toast.error("Erro ao agendar na outra campanha: " + (e?.message || "desconhecido")); }
    finally { setIsSchedulingOther(false); }
  };

  const handleSendNow = async () => {
    if (!onSendNow || !validate()) return;
    setIsSaving(true);
    try {
      await onSendNow(buildData(new Date(), format(new Date(), 'HH:mm')));
      resetForm();
      onOpenChange(false);
    } catch { toast.error("Erro ao enviar"); }
    finally { setIsSaving(false); }
  };

  const handleUpdate = async () => {
    if (!editingMessage) return;
    // Rascunho: permite salvar sem mídia/horário (validação fica para a aprovação).
    // Só rascunho pode ser salvo sem validação; mensagem pendente (mesmo multi-bloco) é validada.
    const isGroupEdit = !!editingGroupMessages?.length;
    const isDraft = editingMessage.status === 'draft';
    if (!isDraft && !validate()) return;
    setIsSaving(true);
    try {
      if (isGroupEdit && onUpdateGroup) {
        await onUpdateGroup(editingMessage.id, buildData(undefined, undefined, isDraft));
      } else if (onUpdate) {
        await onUpdate(editingMessage.id, buildData(undefined, undefined, isDraft));
      }
      resetForm();
      onOpenChange(false);
    } catch { toast.error("Erro ao salvar"); }
    finally { setIsSaving(false); }
  };

  // Rascunho: NÃO roda validate() — pode faltar mídia, horário etc.
  const handleSaveDraft = async () => {
    if (!onSaveDraft) return;
    setIsSaving(true);
    try {
      await onSaveDraft(buildData(undefined, undefined, true));
      resetForm();
      onOpenChange(false);
      toast.success("Rascunho salvo! Ele só vai para o envio depois da aprovação.");
    } catch (e: any) { toast.error("Erro ao salvar rascunho: " + (e?.message || "desconhecido")); }
    finally { setIsSaving(false); }
  };

  // AI
  const generateAI = async () => {
    if (!aiPrompt.trim()) { toast.error("Insira um prompt"); return; }
    setIsGenerating(true);
    try {
      const res = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/ai-marketing-strategy`, {
        method: 'POST',
        headers: { 'apikey': import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt: `Gere uma mensagem para grupo WhatsApp VIP. Engajante, com emojis, máx 500 chars. Texto simples. Briefing: ${aiPrompt}`,
          mode: 'quick_copy',
        }),
      });
      const data = await res.json();
      const content = typeof data.strategy === 'string' ? data.strategy : (data.copy || '');
      if (content) {
        // Insert into first text block or create one
        const textBlockIdx = blocks.findIndex(b => b.type === 'text');
        if (textBlockIdx >= 0) {
          updateBlock(blocks[textBlockIdx].id, { ...blocks[textBlockIdx], content });
        } else {
          const nb = createBlock('text');
          nb.content = content;
          setBlocks(prev => [nb, ...prev]);
        }
        toast.success("Texto gerado!");
      } else toast.error("IA não retornou conteúdo");
    } catch { toast.error("Erro ao gerar"); }
    finally { setIsGenerating(false); }
  };

  // Templates
  const loadTemplate = (t: MessageTemplate) => {
    const b = createBlock(t.message_type as MessageBlock['type']);
    b.content = t.message_content || '';
    b.mediaUrl = t.media_url || '';
    if (t.poll_options) b.pollOptions = Array.isArray(t.poll_options) ? t.poll_options : ['', ''];
    setBlocks([b]);
    setShowTemplates(false);
    toast.success("Modelo carregado!");
  };

  const saveAsTemplate = async () => {
    if (!templateName.trim()) { toast.error("Nome obrigatório"); return; }
    const first = blocks[0];
    const { error } = await supabase.from('group_message_templates').insert({
      name: templateName.trim(),
      message_type: first.type,
      message_content: first.content || null,
      media_url: first.mediaUrl || null,
      poll_options: first.type === 'poll' ? first.pollOptions.filter(o => o.trim()) : null,
    });
    if (error) { toast.error("Erro ao salvar modelo"); return; }
    toast.success("Modelo salvo!");
    setShowSaveTemplate(false);
    setTemplateName("");
    fetchTemplates();
  };

  // Shopify
  const openShopifyForLink = (blockId: string) => {
    setShopifyForLink(true);
    setShopifyTargetBlockId(blockId);
    setShowShopifyPicker(true);
    loadShopifyProducts();
  };

  const openShopifyPicker = (blockId: string) => {
    setShopifyForLink(false);
    setShopifyTargetBlockId(blockId);
    setShowShopifyPicker(true);
    loadShopifyProducts();
  };

  const loadShopifyProducts = async (query?: string) => {
    setIsLoadingProducts(true);
    try { setShopifyProducts(await fetchMarketingProducts(50, query || undefined)); }
    catch { toast.error("Erro ao carregar produtos"); }
    finally { setIsLoadingProducts(false); }
  };

  const selectShopifyProduct = async (product: ShopifyProduct, rawImageUrl: string) => {
    // NÃO REMOVER: Shopify conserva a URL original; JPG só com Marketing ERP e procedência ERP (inclusive vinculados).
    const fromErp = !!product.node.variants && !!erpMasterOf(product);
    const jpgUrl = fromErp && (await getProductSource("product_source_marketing")) === "erp"
      ? whatsappSendCandidates(rawImageUrl)[0] || rawImageUrl
      : rawImageUrl;
    // Foto gerada por IA não tem JPG no serviço: confere e usa a cópia JPG; sem ela, mantém a foto original.
    const imageUrl = jpgUrl !== rawImageUrl ? (await resolveSendableImage(rawImageUrl, "meta")) || rawImageUrl : jpgUrl;
    const erpOnly = !!erpMasterFromId(product.node.id);
    const targetBlock = blocks.find(b => b.id === shopifyTargetBlockId);
    if (!targetBlock) return;
    const n: any = product.node;
    const linkProduct: VipLinkProduct = {
      // Produto só do ERP entra como produto avulso do link de atendimento (mesmo motor, sem Shopify).
      source: erpOnly ? 'avulso' : 'shopify', shopify_product_id: erpOnly ? null : n.id, title: n.title,
      price: n.priceRange?.minVariantPrice?.amount ?? null, image_url: imageUrl || null,
    };
    if (shopifyForLink) {
      updateBlock(targetBlock.id, { ...targetBlock, vipLinkMode: 'product', vipLinkProduct: linkProduct });
      setShowShopifyPicker(false);
      setShopifyForLink(false);
      toast.success("Produto vinculado ao link!");
      return;
    }

    if (shopifySendMode === 'photo_only') {
      if (targetBlock.type === 'image') {
        updateBlock(targetBlock.id, appendDraftMedia({ ...targetBlock, mediaBrief: n.title, vipLinkProduct: targetBlock.vipLinkProduct || linkProduct }, [{ url: imageUrl, caption: '' }]));
      } else if (targetBlock.type === 'text') {
        // Add a new image block
        const nb = createBlock('image');
        nb.mediaItems = [{ url: imageUrl, caption: '' }];
        nb.mediaBrief = n.title;
        nb.vipLinkProduct = linkProduct;
        setBlocks(prev => [...prev, nb]);
      }
    } else {
      const handle = product.node.handle;
      const link = getOfficialProductUrl(handle);
      if (!link) {
        toast.error(erpOnly
          ? "Esse produto não tem página no site. Use o Link de Atendimento com produto (leva ao WhatsApp)."
          : "Produto sem endereço válido no site oficial");
        return;
      }
      if (targetBlock.type === 'text') {
        updateBlock(targetBlock.id, { ...targetBlock, content: targetBlock.content ? `${targetBlock.content}\n${link}` : link });
      }
    }
    setShowShopifyPicker(false);
    toast.success(shopifySendMode === 'photo_only' ? "Foto adicionada!" : "Link inserido!");
  };

  // Variables - insert into first text block
  const insertVariable = (varName: string) => {
    const textBlock = blocks.find(b => b.type === 'text');
    if (!textBlock) {
      const nb = createBlock('text');
      nb.content = `{{${varName}}}`;
      setBlocks(prev => [nb, ...prev]);
    } else {
      updateBlock(textBlock.id, { ...textBlock, content: textBlock.content + `{{${varName}}}` });
    }
  };

  return (
    <>
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl w-full max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{editingMessage ? "Editar Mensagem" : "Enviar Mensagem"}</DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          {open && targetGroups.length > 0 && <GroupSendRoutingPanel groupIds={targetGroups} fallback={fallbackNumberId} overrides={groupInstanceOverrides} onChange={setGroupInstanceOverrides} />}
          {/* Templates */}
          <div className="flex gap-2">
            <Button variant="outline" size="sm" className="gap-1" onClick={() => setShowTemplates(!showTemplates)}>
              <FileText className="h-3.5 w-3.5" /> Usar Modelo
            </Button>
            <Button variant="outline" size="sm" className="gap-1" onClick={() => setShowSaveTemplate(true)}>
              <Save className="h-3.5 w-3.5" /> Salvar como Modelo
            </Button>
          </div>

          {showTemplates && templates.length > 0 && (
            <div className="border rounded-lg p-2 space-y-1 max-h-32 overflow-y-auto">
              {templates.map(t => (
                <button key={t.id} onClick={() => loadTemplate(t)}
                  className="w-full text-left text-xs p-2 rounded hover:bg-muted transition-colors">
                  <span className="font-medium">{t.name}</span>
                  <span className="text-muted-foreground ml-2">({t.message_type})</span>
                </button>
              ))}
            </div>
          )}

          {showSaveTemplate && (
            <div className="border rounded-lg p-3 space-y-2">
              <Input placeholder="Nome do modelo" value={templateName} onChange={e => setTemplateName(e.target.value)} />
              <div className="flex gap-2">
                <Button size="sm" onClick={saveAsTemplate}>Salvar</Button>
                <Button size="sm" variant="outline" onClick={() => setShowSaveTemplate(false)}>Cancelar</Button>
              </div>
            </div>
          )}

          {/* ── BLOCKS ── */}
          <div className="space-y-2">
            {blocks.map((block, idx) => (
              <BlockEditor
                key={block.id}
                block={block}
                onChange={updated => updateBlock(block.id, updated)}
                onRemove={() => removeBlock(block.id)}
                onMoveUp={() => moveBlock(idx, -1)}
                onMoveDown={() => moveBlock(idx, 1)}
                isFirst={idx === 0}
                isLast={idx === blocks.length - 1}
                onOpenShopify={openShopifyPicker}
                onPickShopifyForLink={openShopifyForLink}
              />
            ))}
          </div>

          {hasVipLink && (
            <VipDayLock
              day={scheduledDate || new Date()}
              onState={setDayLocked}
              contactPhones={blocks.filter(b => b.type === 'contact').map(b => b.contactPhone || '')}
              onUseForContacts={(phone, label) => setBlocks(prev => prev.map(b => b.type === 'contact' ? { ...b, contactPhone: phone, contactName: b.contactName || label } : b))}
            />
          )}

          {/* Add block buttons */}
          <div className="flex flex-wrap gap-1.5">
            <span className="text-[10px] text-muted-foreground self-center mr-1">+ Adicionar:</span>
            {Object.entries(BLOCK_TYPE_LABELS).map(([type, info]) => (
              <Button key={type} variant="outline" size="sm" className="h-7 text-[11px] gap-1 px-2"
                onClick={() => addBlock(type as MessageBlock['type'])}>
                {info.icon} {info.label}
              </Button>
            ))}
          </div>

          <Separator />

          {/* AI */}
          <Card className="border-dashed">
            <CardContent className="p-3 space-y-2">
              <Label className="text-xs flex items-center gap-1"><Sparkles className="h-3.5 w-3.5 text-primary" /> Gerar com IA</Label>
              <Textarea placeholder="Descreva o que quer..." value={aiPrompt} onChange={e => setAiPrompt(e.target.value)} rows={2} />
              <Button variant="outline" size="sm" onClick={generateAI} disabled={isGenerating} className="gap-1">
                {isGenerating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
                Gerar
              </Button>
            </CardContent>
          </Card>

          {/* Variables */}
          <div>
            <Label className="text-xs flex items-center gap-1 mb-1">
              <Variable className="h-3.5 w-3.5" /> Inserir Variável
            </Label>
            <div className="flex flex-wrap gap-1">
              {[...campaignVarNames.map(n => ({ name: n, label: n })), ...VARIABLES].map(v => (
                <Button key={v.name} variant="outline" size="sm" className="text-[10px] h-6 px-2"
                  onClick={() => insertVariable(v.name)}>
                  {`{{${v.name}}}`}
                </Button>
              ))}
            </div>
          </div>

          <Separator />

          {/* Date & Time */}
          <div className="flex gap-3">
            <div className="flex-1">
              <Label className="text-xs">Data</Label>
              <Popover>
                <PopoverTrigger asChild>
                  <Button variant="outline" className={cn("w-full justify-start text-left font-normal", !scheduledDate && "text-muted-foreground")}>
                    <CalendarIcon className="mr-2 h-4 w-4" />
                    {scheduledDate ? format(scheduledDate, "dd/MM/yyyy") : "Selecionar"}
                  </Button>
                </PopoverTrigger>
                <PopoverContent className="w-auto p-0" align="start">
                  <Calendar mode="single" selected={scheduledDate} onSelect={setScheduledDate} className="p-3 pointer-events-auto" />
                </PopoverContent>
              </Popover>
            </div>
            <div className="w-28">
              <Label className="text-xs">Horário</Label>
              <Input type="time" value={scheduledTime} onChange={e => setScheduledTime(e.target.value)} />
            </div>
          </div>

          {/* Speed */}
          <div>
            <Label className="text-xs">Velocidade de Envio</Label>
            <Select value={sendSpeed} onValueChange={setSendSpeed}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="slow">🐢 Lento (8-15s)</SelectItem>
                <SelectItem value="normal">⚡ Normal (3-8s)</SelectItem>
                <SelectItem value="fast">🚀 Rápido (1-3s)</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {/* Mention All */}
          <div className="flex items-center justify-between rounded-lg border border-border p-3">
            <div>
              <Label className="text-xs font-medium">📢 Marcar todos os participantes</Label>
              <p className="text-[10px] text-muted-foreground">Todos receberão notificação da mensagem</p>
            </div>
            <Switch checked={mentionAll} onCheckedChange={setMentionAll} />
          </div>
        </div>
        {/* Agendar em outra campanha */}
        {!editingMessage && showOtherCampaigns && (
          <div className="border rounded-lg p-3 space-y-2">
            <Label className="text-xs">Escolha a campanha onde deseja agendar esta mensagem</Label>
            <p className="text-[10px] text-muted-foreground">
              Será usada a mesma data e horário selecionados acima
              {scheduledDate ? ` (${format(scheduledDate, "dd/MM/yyyy")} às ${scheduledTime})` : ""}.
            </p>
            <ScrollArea className="max-h-44">
              <div className="space-y-1 pr-2">
                {otherCampaigns.length === 0 && (
                  <p className="text-xs text-muted-foreground py-2">Nenhuma outra campanha disponível.</p>
                )}
                {otherCampaigns.map(c => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => setSelectedOtherCampaignId(c.id)}
                    className={cn(
                      "w-full text-left text-xs p-2 rounded border transition-colors",
                      selectedOtherCampaignId === c.id
                        ? "border-primary bg-primary/10 font-medium"
                        : "border-border hover:bg-muted",
                    )}
                  >
                    {c.name}
                  </button>
                ))}
              </div>
            </ScrollArea>
            <div className="flex gap-2">
              {selectedOtherCampaignId && (
                <Button size="sm" onClick={handleConfirmOtherCampaign} disabled={isSchedulingOther} className="gap-1">
                  {isSchedulingOther ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CalendarIcon className="h-3.5 w-3.5" />}
                  CONFIRMAR
                </Button>
              )}
              <Button size="sm" variant="outline" onClick={() => { setShowOtherCampaigns(false); setSelectedOtherCampaignId(null); }}>
                Fechar
              </Button>
            </div>
          </div>
        )}

        <DialogFooter className="flex-col sm:flex-row gap-2">
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancelar</Button>
          {!editingMessage && onSaveDraft && (
            <Button variant="outline" onClick={handleSaveDraft} disabled={isSaving} className="gap-1">
              {isSaving ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileText className="h-4 w-4" />}
              Salvar como rascunho
            </Button>
          )}
          {!editingMessage && onSendNow && (
            <Button variant="secondary" onClick={handleSendNow} disabled={isSaving} className="gap-1">
              {isSaving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
              Enviar Agora
            </Button>
          )}
          {!editingMessage && (
            <Button variant="outline" onClick={() => setShowOtherCampaigns(v => !v)} className="gap-1">
              <CalendarIcon className="h-4 w-4" />
              Agendar em Outra Campanha
            </Button>
          )}
          <Button onClick={editingMessage ? handleUpdate : handleSubmit} disabled={isSaving} className="gap-1">
            {isSaving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />}
            {editingMessage ? "Salvar" : "Agendar"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>

    {/* Shopify Picker */}
    <Dialog open={showShopifyPicker} onOpenChange={setShowShopifyPicker}>
      <DialogContent className="max-w-2xl max-h-[80vh]">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ShoppingBag className="h-5 w-5" /> Selecionar Produto da Shopify
          </DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <div className="flex gap-2">
            <Button variant={shopifySendMode === "photo_only" ? "default" : "outline"} size="sm" className="gap-1"
              onClick={() => setShopifySendMode("photo_only")}>
              <ImageIcon className="h-3.5 w-3.5" /> Apenas Foto
            </Button>
            <Button variant={shopifySendMode === "link" ? "default" : "outline"} size="sm" className="gap-1"
              onClick={() => setShopifySendMode("link")}>
              <LinkIcon className="h-3.5 w-3.5" /> Link do Produto
            </Button>
          </div>
          <div className="relative">
            <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
            <Input placeholder="Buscar produto..." value={shopifySearch}
              onChange={e => setShopifySearch(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') loadShopifyProducts(shopifySearch); }}
              className="pl-9" />
          </div>
          <Button variant="outline" size="sm" onClick={() => loadShopifyProducts(shopifySearch)} disabled={isLoadingProducts}>
            {isLoadingProducts ? <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" /> : null} Buscar
          </Button>
          <ScrollArea className="h-[400px]">
            {isLoadingProducts ? (
              <div className="flex justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
            ) : shopifyProducts.length === 0 ? (
              <p className="text-sm text-center text-muted-foreground py-8">Nenhum produto encontrado</p>
            ) : (
              <div className="grid grid-cols-2 gap-3">
                {shopifyProducts.map(p => {
                  const images = p.node.images.edges;
                  const mainImage = images[0]?.node.url;
                  return (
                    <Card key={p.node.id} className="overflow-hidden cursor-pointer hover:ring-2 hover:ring-primary/50 transition-all">
                      <div className="space-y-2">
                        {mainImage && <img src={mainImage} alt={p.node.title} className="w-full h-32 object-cover" />}
                        <div className="p-2">
                          <p className="text-xs font-medium truncate">{p.node.title}</p>
                          <p className="text-[10px] text-muted-foreground">
                            R$ {parseFloat(p.node.priceRange.minVariantPrice.amount).toFixed(2)}
                          </p>
                          {images.length > 1 && shopifySendMode === 'photo_only' && (
                            <div className="flex gap-1 mt-1 overflow-x-auto">
                              {images.map((img, idx) => (
                                <img key={idx} src={img.node.url} alt=""
                                  className="h-10 w-10 rounded object-cover cursor-pointer border-2 border-transparent hover:border-primary transition-colors shrink-0"
                                  onClick={(e) => { e.stopPropagation(); selectShopifyProduct(p, img.node.url); }} />
                              ))}
                            </div>
                          )}
                          {(images.length <= 1 || shopifySendMode === 'link') && (
                            <Button size="sm" variant="outline" className="w-full mt-2 text-xs gap-1"
                              onClick={() => selectShopifyProduct(p, mainImage || '')}>
                              {shopifySendMode === 'photo_only' ? 'Usar Foto' : 'Inserir Link'}
                            </Button>
                          )}
                        </div>
                      </div>
                    </Card>
                  );
                })}
              </div>
            )}
          </ScrollArea>
        </div>
      </DialogContent>
    </Dialog>
    </>
  );
}
