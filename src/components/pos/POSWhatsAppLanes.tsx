import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Search, Sparkles, MailWarning, Clock, Radio, Headphones, CheckCircle2, CheckSquare, X, Users, History as HistoryIcon } from "lucide-react";
import { buildConversationMatcher, canSearchHistory, searchConversationsFast, type FastSearchResult } from "@/lib/chat/conversationSearch";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { LaneSection } from "@/components/chat/LaneSection";
import { ConversationLaneCard } from "@/components/chat/ConversationLaneCard";
import { TransferLaneMenu } from "@/components/chat/TransferLaneMenu";
import type { ManualChatLane } from "@/hooks/useChatConversationLanes";
import { useDebouncedSearchInput } from "@/hooks/useDebouncedSearchInput";
import type { Conversation } from "@/components/chat/ChatTypes";
import {
  CHAT_LANE_META,
  CHAT_LANE_ORDER,
  classifyConversationLane,
  laneAutoKey,
  msUntilFollowup,
  type ChatLane,
} from "@/lib/chat/conversationLanes";
import { getFinishedAtFor } from "@/lib/finishedConversationsCache";
import { AgencyLaneCards } from "@/components/pos/agency/AgencyLaneCards";

interface POSWhatsAppLanesProps {
  storeId: string;
  conversations: Conversation[];
  searchQuery: string;
  onSearchChange: (q: string) => void;
  onSelectConversation: (phone: string, whatsappNumberId?: string | null) => void;
  selectedConversationKey?: string | null;
  contactPhotos?: Record<string, string>;
  contactNames?: Record<string, string>;
  igUsernameById?: Record<string, string>;
  getAssignedName?: (conversationKey: string) => string | null;
  liveStageMap?: Record<string, { stageTitle: string; eventName?: string }>;
  hasActiveSupport?: (phone: string) => boolean;
  finishedAtByPhone?: Map<string, string>;
  /** Marcação manual da conversa (Etapa 2). */
  getManualLane?: (phone: string, whatsappNumberId?: string | null) => ChatLane | null;
  onMoveLane?: (conv: Conversation, lane: ManualChatLane) => void;
  onFinishLane?: (conv: Conversation) => void;
  onClearManualLane?: (conv: Conversation) => void;
  /** Ações em massa (seleção de vários cards). */
  onBulkMoveLane?: (convs: Conversation[], lane: ManualChatLane) => void;
  onBulkFinish?: (convs: Conversation[]) => void;
}

const LANE_ICON: Record<ChatLane, JSX.Element> = {
  new: <Sparkles className="h-3.5 w-3.5 text-emerald-500" />,
  unread: <MailWarning className="h-3.5 w-3.5 text-amber-500" />,
  followup: <Clock className="h-3.5 w-3.5 text-sky-500" />,
  live: <Radio className="h-3.5 w-3.5 text-fuchsia-500" />,
  support: <Headphones className="h-3.5 w-3.5 text-orange-500" />,
  groups: <Users className="h-3.5 w-3.5 text-violet-500" />,
  finished: <CheckCircle2 className="h-3.5 w-3.5 text-muted-foreground" />,
};

/** Quantas finalizadas mostrar (as mais recentes) para não pesar a tela. */
const FINISHED_LIMIT = 40;
/** Cards desenhados por linha antes do botão "Mostrar mais" (cada card ≈ 35 nós de DOM). */
const LANE_RENDER_LIMIT = 40;

/** Ações do card lidas via ref — funções estáveis, então os cards memoizados não re-renderizam. */
interface LaneCardActions {
  select: (conv: Conversation) => void;
  move: (conv: Conversation, lane: ManualChatLane) => void;
  finish: (conv: Conversation) => void;
  clearManual: (conv: Conversation) => void;
  toggleChecked: (key: string) => void;
}

interface LaneCardItemProps {
  convKey: string;
  conv: Conversation;
  lane: ChatLane;
  selected: boolean;
  photoUrl?: string;
  contactName?: string;
  attendantName: string | null;
  igUsername: string | null;
  liveStage: { stageTitle: string; eventName?: string } | null;
  graceMsLeft?: number;
  manualMark: boolean;
  canMove: boolean;
  canFinish: boolean;
  canClearManual: boolean;
  selectMode: boolean;
  checked: boolean;
  actions: LaneCardActions;
}

/**
 * Item memoizado: só redesenha quando algo DESTE card muda. Antes, cada clique
 * na tela (abrir/fechar conversa) redesenhava as centenas de cards de uma vez.
 */
const LaneCardItem = memo(function LaneCardItem({
  convKey, conv, lane, selected, photoUrl, contactName, attendantName, igUsername, liveStage,
  graceMsLeft, manualMark, canMove, canFinish, canClearManual, selectMode, checked, actions,
}: LaneCardItemProps) {
  const onClick = useCallback(() => actions.select(conv), [actions, conv]);
  const onToggleChecked = useCallback(() => actions.toggleChecked(convKey), [actions, convKey]);
  const onFinish = useMemo(() => (canFinish ? () => actions.finish(conv) : undefined), [actions, conv, canFinish]);
  const footerMenu = useMemo(
    () =>
      canMove && !selectMode ? (
        <TransferLaneMenu
          variant="card"
          currentLane={lane}
          hasManualMark={manualMark}
          onMove={(l) => actions.move(conv, l)}
          onFinish={canFinish ? () => actions.finish(conv) : undefined}
          onClearManual={canClearManual ? () => actions.clearManual(conv) : undefined}
        />
      ) : null,
    [actions, conv, lane, manualMark, canMove, canFinish, canClearManual, selectMode],
  );
  return (
    <ConversationLaneCard
      conv={conv}
      selected={selected}
      photoUrl={photoUrl}
      contactName={contactName}
      attendantName={attendantName}
      igUsername={igUsername}
      liveStage={liveStage}
      graceMsLeft={graceMsLeft}
      manualMark={manualMark}
      footerMenu={footerMenu}
      onFinish={selectMode ? undefined : onFinish}
      onClick={onClick}
      selectable={selectMode && !conv.isGroup}
      checked={checked}
      onToggleChecked={onToggleChecked}
    />
  );
});

/**
 * Visão em Linhas do WhatsApp do PDV: todas as etapas visíveis ao mesmo tempo.
 * Não faz consulta própria — recebe as conversas já carregadas pela tela clássica.
 */
export function POSWhatsAppLanes({
  storeId,
  conversations,
  searchQuery,
  onSearchChange,
  onSelectConversation,
  selectedConversationKey,
  contactPhotos = {},
  contactNames = {},
  igUsernameById = {},
  getAssignedName,
  liveStageMap = {},
  hasActiveSupport,
  finishedAtByPhone,
  getManualLane,
  onMoveLane,
  onFinishLane,
  onClearManualLane,
  onBulkMoveLane,
  onBulkFinish,
}: POSWhatsAppLanesProps) {
  // Seleção em massa (chave = conversationKey). Só existe enquanto o modo está ligado.
  const [selectMode, setSelectMode] = useState(false);
  const [checked, setChecked] = useState<Set<string>>(() => new Set());
  const convKey = (conv: Conversation) => conv.conversationKey || `${conv.phone}__${conv.whatsapp_number_id || "none"}`;
  const toggleChecked = useCallback((key: string) =>
    setChecked((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    }), []);
  const exitSelectMode = () => {
    setSelectMode(false);
    setChecked(new Set());
  };
  // Disparos em massa (API) que o cliente ainda não respondeu ficam fora das
  // linhas por padrão — só poluem a fila. Meta Ads e qualquer conversa com
  // mensagem recebida continuam sempre visíveis.
  const [showSilentDispatch, setShowSilentDispatch] = useState(false);

  // Cards extras liberados por linha via "Mostrar mais".
  const [extraVisible, setExtraVisible] = useState<Partial<Record<ChatLane, number>>>({});

  // Callbacks vindos da tela-mãe mudam a cada render dela; guardamos a versão
  // mais recente numa ref e expomos um objeto de ações ESTÁVEL para os cards.
  const latestRef = useRef({ onSelectConversation, onMoveLane, onFinishLane, onClearManualLane, toggleChecked });
  latestRef.current = { onSelectConversation, onMoveLane, onFinishLane, onClearManualLane, toggleChecked };
  const actions = useMemo<LaneCardActions>(() => ({
    select: (conv) => latestRef.current.onSelectConversation(conv.phone, conv.whatsapp_number_id),
    move: (conv, lane) => latestRef.current.onMoveLane?.(conv, lane),
    finish: (conv) => latestRef.current.onFinishLane?.(conv),
    clearManual: (conv) => latestRef.current.onClearManualLane?.(conv),
    toggleChecked: (key) => latestRef.current.toggleChecked(key),
  }), []);
  // Tick de 30s só para reavaliar a janela de 5 min (sem consulta ao banco).
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(id);
  }, []);

  // Memória local: última linha "de origem" (Novas / Não lidas) por conversa,
  // usada para manter o card no lugar durante os 5 min após a nossa resposta.
  const previousLaneRef = useRef<Map<string, ChatLane>>(new Map());

  // O input responde a cada tecla localmente; o filtro das linhas (pesado) só roda
  // após uma pausa na digitação (valor `searchQuery` vindo do pai com debounce).
  const [searchInput, setSearchInput] = useDebouncedSearchInput(searchQuery, onSearchChange, 250);
  const q = searchQuery.trim().toLowerCase();

  const lanes = useMemo(() => {
    const out: Record<ChatLane, Conversation[]> = { new: [], unread: [], followup: [], live: [], support: [], groups: [], finished: [] };
    const graceLeft = new Map<string, number>();
    const manual = new Set<string>();
    const prev = previousLaneRef.current;
    const matcher = buildConversationMatcher(q);

    let hiddenDispatch = 0;
    for (const conv of conversations) {
      // Durante a busca, arquivadas aparecem (na linha Finalizadas).
      if (conv.isArchived && !matcher) continue;
      if (matcher && !matcher(conv.phone, [conv.customerName, contactNames[conv.phone]], conv.lastMessage)) continue;
      const key = conv.conversationKey || `${conv.phone}__${conv.whatsapp_number_id || "none"}`;
      if (conv.isArchived) { out.finished.push(conv); continue; }
      const manualMarkFirst = getManualLane?.(conv.phone, conv.whatsapp_number_id) || null;
      const silentDispatch =
        conv.lastIsMassDispatch === true &&
        conv.hasIncoming === false &&
        !manualMarkFirst &&
        !liveStageMap[conv.phone] &&
        !hasActiveSupport?.(conv.phone);
      if (silentDispatch && !matcher) {
        hiddenDispatch++;
        if (!showSilentDispatch) continue;
      }
      // Marcação manual vale mesmo para finalizadas: mover tira da linha Finalizadas
      // (o servidor apaga a marcação quando a conversa é finalizada de novo).
      const manualLane = getManualLane?.(conv.phone, conv.whatsapp_number_id) || null;
      if (manualLane) manual.add(key);
      // "Pedido da Live" é um marcador, não uma etapa de atendimento: seja pelo pedido
      // (liveStageMap) ou por marcação manual na linha da Live, a conversa continua
      // sendo classificada normalmente em Novas / Não lidas / Follow Up.
      const isLive = !!liveStageMap[conv.phone] || manualLane === "live";
      const effectiveManual = manualLane === "live" ? null : manualLane;
      const lane = classifyConversationLane({
        conv,
        now,
        // Pedidos da Live agora também caem nas linhas normais (Novas / Não lidas / Follow Up);
        // a linha exclusiva da Live é preenchida em paralelo, logo abaixo.
        isLive: false,
        hasSupport: !!hasActiveSupport?.(conv.phone),
        // Finalização é por instância (telefone + número de WhatsApp).
        finishedAt: getFinishedAtFor(finishedAtByPhone ?? new Map(), conv.phone, conv.whatsapp_number_id) || null,
        manualLane: effectiveManual,
        previousLane: prev.get(key) || null,
      });
      // Atualiza memória: só guardamos linhas "de origem" reais.
      if (lane === "new" || lane === "unread") prev.set(key, lane);
      else if (lane === "followup" || lane === "finished") prev.delete(key);

      const left = msUntilFollowup(conv, now);
      if (left > 0 && (lane === "new" || lane === "unread")) graceLeft.set(key, left);
      out[lane].push(conv);
      // Linha exclusiva da Live: mesma conversa aparece nas duas linhas.
      // Finalizar em qualquer uma finaliza nas duas (mesma conversa/instância).
      if (isLive && lane !== "live" && lane !== "finished" && !conv.isGroup) out.live.push(conv);


    }

    // Ordenação: Novas / Não lidas / Follow Up — mais antigas primeiro (quem espera há mais tempo);
    // demais — mais recentes primeiro.
    const asc = (a: Conversation, b: Conversation) => a.lastMessageAt.getTime() - b.lastMessageAt.getTime();
    const desc = (a: Conversation, b: Conversation) => b.lastMessageAt.getTime() - a.lastMessageAt.getTime();
    out.new.sort(asc);
    out.unread.sort(asc);
    out.followup.sort(asc);
    out.live.sort(desc);
    out.support.sort(desc);
    out.groups.sort(desc);
    out.finished.sort(desc);
    out.finished = out.finished.slice(0, FINISHED_LIMIT);
    return { out, graceLeft, manual, hiddenDispatch };
  }, [conversations, now, q, contactNames, liveStageMap, hasActiveSupport, finishedAtByPhone, getManualLane, showSilentDispatch]);

  // Etapa 3 — contadores no topo + atalhos de teclado.
  const searchRef = useRef<HTMLInputElement>(null);
  const [expandSignal, setExpandSignal] = useState<Record<ChatLane, number>>({ new: 0, unread: 0, followup: 0, live: 0, support: 0, groups: 0, finished: 0 });
  const laneDomId = (lane: ChatLane) => `pos-wa-lane-${storeId}-${lane}`;
  const jumpToLane = (lane: ChatLane) => {
    setExpandSignal((s) => ({ ...s, [lane]: s[lane] + 1 }));
    requestAnimationFrame(() => {
      document.getElementById(laneDomId(lane))?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      const typing = !!target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable);
      // Atalhos só valem com a tela de linhas em foco (sem diálogo aberto).
      if (document.querySelector('[role="dialog"][data-state="open"]')) return;
      if (e.key === "/" && !typing) {
        e.preventDefault();
        searchRef.current?.focus();
        return;
      }
      if (e.key === "Escape" && typing && target === searchRef.current) {
        onSearchChange("");
        searchRef.current?.blur();
        return;
      }
      if (typing) return;
      const idx = Number(e.key) - 1;
      if (idx >= 0 && idx < CHAT_LANE_ORDER.length) {
        e.preventDefault();
        jumpToLane(CHAT_LANE_ORDER[idx]);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storeId, onSearchChange]);

  const totalActive = CHAT_LANE_ORDER.filter((l) => l !== "finished" && l !== "groups" && l !== "live").reduce((n, l) => n + lanes.out[l].length, 0);

  // Conversas selecionadas (apenas as visíveis nas linhas, sem grupos).
  // A mesma conversa pode aparecer em duas linhas (normal + Live): deduplicamos.
  const allVisible = useMemo(() => {
    const seen = new Set<string>();
    const list: Conversation[] = [];
    for (const c of CHAT_LANE_ORDER.flatMap((l) => lanes.out[l])) {
      if (c.isGroup) continue;
      const k = convKey(c);
      if (seen.has(k)) continue;
      seen.add(k);
      list.push(c);
    }
    return list;
  }, [lanes]);

  const selectedConvs = useMemo(() => allVisible.filter((c) => checked.has(convKey(c))), [allVisible, checked]);

  // Busca no histórico completo (viva + arquivo), debounce ~400ms, descarta respostas antigas.
  const [historyResults, setHistoryResults] = useState<FastSearchResult[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const historyReqRef = useRef(0);
  useEffect(() => {
    const term = searchQuery.trim();
    const req = ++historyReqRef.current;
    if (!canSearchHistory(term)) { setHistoryResults([]); setHistoryLoading(false); return; }
    setHistoryLoading(true);
    const t = setTimeout(async () => {
      try {
        const rows = await searchConversationsFast(term);
        if (req === historyReqRef.current) setHistoryResults(rows);
      } catch (e) {
        console.error("[lanes] busca no histórico falhou", e);
        if (req === historyReqRef.current) setHistoryResults([]);
      } finally {
        if (req === historyReqRef.current) setHistoryLoading(false);
      }
    }, 400);
    return () => clearTimeout(t);
  }, [searchQuery]);
  const historyExtra = useMemo(() => {
    if (historyResults.length === 0) return [];
    const shown = new Set<string>();
    for (const lane of CHAT_LANE_ORDER) for (const c of lanes.out[lane]) shown.add(`${c.phone}__${c.whatsapp_number_id || "none"}`);
    return historyResults.filter((r) => !shown.has(`${r.phone}__${r.whatsapp_number_id || "none"}`));
  }, [historyResults, lanes]);
  const selectedFinishable = selectedConvs.filter((c) => !lanes.out.finished.includes(c));
  const canBulk = !!(onBulkMoveLane || onBulkFinish);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex flex-col gap-1.5 border-b border-border/50 bg-background/60 px-2 py-1.5">
        <div className="flex items-center gap-1.5">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              ref={searchRef}
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Buscar por nome, telefone ou mensagem…  (atalho: /)"
              className="h-8 pl-7 text-xs"
            />
          </div>
          {canBulk && (
            <Button
              type="button"
              size="sm"
              variant={selectMode ? "secondary" : "outline"}
              className="h-8 gap-1 text-xs"
              onClick={() => (selectMode ? exitSelectMode() : setSelectMode(true))}
            >
              {selectMode ? <X className="h-3.5 w-3.5" /> : <CheckSquare className="h-3.5 w-3.5" />}
              {selectMode ? "Cancelar seleção" : "Selecionar"}
            </Button>
          )}
        </div>
        {selectMode ? (
          <div className="flex flex-wrap items-center gap-1.5 rounded-md border border-primary/30 bg-primary/5 px-2 py-1.5" aria-label="Ações em massa">
            <span className="text-[11px] font-semibold text-foreground">
              {selectedConvs.length} selecionada{selectedConvs.length !== 1 ? "s" : ""}
            </span>
            <button
              type="button"
              className="text-[11px] text-primary underline-offset-2 hover:underline"
              onClick={() =>
                setChecked((prev) => (prev.size >= allVisible.length ? new Set() : new Set(allVisible.map(convKey))))
              }
            >
              {checked.size >= allVisible.length && allVisible.length > 0 ? "Limpar" : "Selecionar todas visíveis"}
            </button>
            <span className="mx-1 h-4 w-px bg-border" />
            {onBulkMoveLane && (
              <TransferLaneMenu
                variant="button"
                onMove={(l) => {
                  onBulkMoveLane(selectedConvs, l);
                  exitSelectMode();
                }}
                onFinish={onBulkFinish && selectedFinishable.length > 0 ? () => { onBulkFinish(selectedFinishable); exitSelectMode(); } : undefined}
                className={selectedConvs.length === 0 ? "pointer-events-none opacity-50" : undefined}
              />
            )}
            {onBulkFinish && (
              <Button
                type="button"
                size="sm"
                className="h-7 gap-1 text-xs"
                disabled={selectedFinishable.length === 0}
                onClick={() => {
                  onBulkFinish(selectedFinishable);
                  exitSelectMode();
                }}
              >
                <CheckCircle2 className="h-3.5 w-3.5" />
                Finalizar selecionadas{selectedFinishable.length > 0 ? ` (${selectedFinishable.length})` : ""}
              </Button>
            )}
            <span className="ml-auto text-[10px] text-muted-foreground">Clique nos cards para marcar</span>
          </div>
        ) : (
        <div className="flex flex-wrap items-center gap-1" aria-label="Contadores por linha">
          <span className="rounded-full border border-border/60 bg-muted/40 px-2 py-0.5 text-[10px] font-semibold text-muted-foreground">
            {totalActive} em atendimento
          </span>
          {lanes.hiddenDispatch > 0 && (
            <button
              type="button"
              onClick={() => setShowSilentDispatch((v) => !v)}
              className="rounded-full border border-dashed border-border/60 px-2 py-0.5 text-[10px] font-semibold text-muted-foreground hover:bg-muted/50"
              title="Disparos em massa que o cliente ainda não respondeu"
            >
              {showSilentDispatch ? "Ocultar" : "Ver"} {lanes.hiddenDispatch} disparo{lanes.hiddenDispatch !== 1 ? "s" : ""} sem resposta
            </button>
          )}
          {CHAT_LANE_ORDER.map((lane, i) => {
            const meta = CHAT_LANE_META[lane];
            const n = lanes.out[lane].length;
            return (
              <button
                key={lane}
                type="button"
                onClick={() => jumpToLane(lane)}
                title={`${meta.title} — atalho ${i + 1}`}
                className={`flex items-center gap-1 rounded-full border border-border/60 px-2 py-0.5 text-[10px] font-semibold transition-colors hover:bg-muted ${n > 0 ? meta.tone : "text-muted-foreground/60"}`}
              >
                {LANE_ICON[lane]}
                <span className="uppercase tracking-wide">{meta.title}</span>
                <span className="rounded-full bg-current/10 px-1.5 text-current">{n}</span>
                <kbd className="ml-0.5 hidden rounded border border-border/60 px-1 text-[9px] font-mono text-muted-foreground md:inline">{i + 1}</kbd>
              </button>
            );
          })}
        </div>
        )}
      </div>
      <div className="flex-1 space-y-2 overflow-y-auto p-2">
        {historyLoading && historyExtra.length === 0 && (
          <p className="px-1 text-[11px] text-muted-foreground">Buscando no histórico completo…</p>
        )}
        {historyExtra.length > 0 && (
          <div className="rounded-lg border border-border/60 bg-muted/20 p-2">
            <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-foreground">
              <HistoryIcon className="h-3.5 w-3.5" /> Histórico completo
              <span className="rounded-full bg-muted px-1.5 text-muted-foreground">{historyExtra.length}</span>
            </div>
            <div className="flex snap-x gap-2 overflow-x-auto pb-1.5">
              {historyExtra.map((r) => (
                <button
                  key={`${r.phone}__${r.whatsapp_number_id || "none"}`}
                  type="button"
                  onClick={() => onSelectConversation(r.phone, r.whatsapp_number_id)}
                  className="w-[200px] shrink-0 snap-start rounded-lg border border-border/60 bg-background px-2 py-1.5 text-left transition-colors hover:bg-muted/60"
                >
                  <div className="truncate text-xs font-semibold text-foreground">{r.sender_name || contactNames[r.phone] || r.phone}</div>
                  <div className="truncate text-[10px] text-muted-foreground">{r.phone}</div>
                  {r.last_message && <div className="truncate text-[10px] text-muted-foreground">{r.last_message}</div>}
                  <div className="mt-1 flex flex-wrap gap-1">
                    {r.instance_label && <span className="rounded bg-primary/10 px-1 text-[9px] font-semibold text-primary">{r.instance_label}</span>}
                    {r.is_finished && <span className="rounded bg-muted px-1 text-[9px] font-semibold text-muted-foreground">Finalizada</span>}
                    {r.is_archived && <span className="rounded bg-accent px-1 text-[9px] font-semibold text-accent-foreground">Arquivada</span>}
                    {r.is_dispatch_only && <span className="rounded bg-secondary px-1 text-[9px] font-semibold text-secondary-foreground">Disparo</span>}
                    {r.only_in_archive && <span className="rounded bg-muted px-1 text-[9px] font-semibold text-foreground">Só no arquivo</span>}
                  </div>
                </button>
              ))}
            </div>
          </div>
        )}
        {CHAT_LANE_ORDER.map((lane) => {
          const items = lanes.out[lane];
          const meta = CHAT_LANE_META[lane];
          const limit = LANE_RENDER_LIMIT + (extraVisible[lane] || 0);
          const visible = items.length > limit ? items.slice(0, limit) : items;
          const hiddenCount = items.length - visible.length;
          return (
            <LaneSection
              key={lane}
              id={laneDomId(lane)}
              expandSignal={expandSignal[lane]}
              storageKey={`pos-wa-lane-collapsed:${storeId}:${lane}`}
              title={meta.title}
              count={items.length}
              tone={meta.tone}
              icon={LANE_ICON[lane]}
              hint={meta.description}
            >
              {lane === "support" && <AgencyLaneCards onOpen={(a) => onSelectConversation(a.phone, a.whatsapp_number_id)} />}
              {items.length === 0 ? (
                <p className="px-1 py-1.5 text-[11px] text-muted-foreground/70">Nenhuma conversa aqui.</p>
              ) : (
                <>
                {selectMode && (() => {
                  const laneKeys = items.filter((c) => !c.isGroup).map(convKey);
                  const laneChecked = laneKeys.filter((k) => checked.has(k)).length;
                  const allLaneChecked = laneKeys.length > 0 && laneChecked === laneKeys.length;
                  if (laneKeys.length === 0) return null;
                  return (
                    <div className="mb-1 flex items-center gap-2 px-1">
                      <Button
                        type="button"
                        size="sm"
                        variant={allLaneChecked ? "secondary" : "default"}
                        className="h-7 gap-1 text-[11px]"
                        onClick={() =>
                          setChecked((prev) => {
                            const next = new Set(prev);
                            if (allLaneChecked) laneKeys.forEach((k) => next.delete(k));
                            else laneKeys.forEach((k) => next.add(k));
                            return next;
                          })
                        }
                      >
                        <CheckSquare className="h-3.5 w-3.5" />
                        {allLaneChecked ? `Desmarcar esta linha (${laneKeys.length})` : `Marcar todos desta linha (${laneKeys.length})`}
                      </Button>
                      {laneChecked > 0 && (
                        <span className="text-[10px] text-muted-foreground">
                          {laneChecked} de {laneKeys.length} marcados — clique nos cards para desmarcar
                        </span>
                      )}
                    </div>
                  );
                })()}
                <div className="flex snap-x gap-2 overflow-x-auto pb-1.5 pt-0.5">

                  {visible.map((conv) => {
                    const key = conv.conversationKey || `${conv.phone}__${conv.whatsapp_number_id || "none"}`;
                    return (
                      <LaneCardItem
                        key={key}
                        convKey={key}
                        conv={conv}
                        lane={lane}
                        selected={selectedConversationKey === key}
                        photoUrl={contactPhotos[conv.phone]}
                        contactName={contactNames[conv.phone]}
                        attendantName={getAssignedName?.(key) ?? null}
                        igUsername={conv.whatsapp_number_id ? igUsernameById[conv.whatsapp_number_id] ?? null : null}
                        liveStage={liveStageMap[conv.phone] || null}
                        graceMsLeft={lanes.graceLeft.get(key)}
                        manualMark={lanes.manual.has(key)}
                        canMove={!!onMoveLane && !conv.isGroup}
                        canFinish={!!onFinishLane && lane !== "finished" && !conv.isGroup}
                        canClearManual={!!onClearManualLane}
                        selectMode={selectMode}
                        checked={checked.has(key)}
                        actions={actions}
                      />
                    );
                  })}
                  {hiddenCount > 0 && (
                    <button
                      type="button"
                      onClick={() => setExtraVisible((s) => ({ ...s, [lane]: (s[lane] || 0) + LANE_RENDER_LIMIT }))}
                      className="flex w-[150px] shrink-0 snap-start flex-col items-center justify-center gap-1 rounded-lg border border-dashed border-border/70 bg-muted/30 px-2 py-2 text-[11px] font-semibold text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground"
                    >
                      <span className="text-base font-bold text-foreground">+{hiddenCount}</span>
                      Mostrar mais
                    </button>
                  )}
                </div>
                </>
              )}

            </LaneSection>
          );
        })}
      </div>
    </div>
  );
}
