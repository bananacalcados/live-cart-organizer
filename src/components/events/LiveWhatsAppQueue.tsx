import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { resolveChatContacts } from "@/lib/chatContactsCache";
import { useWaMessageBroadcast } from "@/hooks/useWaMessageBroadcast";
import { CONVERSATION_LIST_REFRESH_WINDOW_MS, shouldRefreshConversationList } from "@/lib/chat/conversationListRefresh";
import { useWhatsAppNumberStore } from "@/stores/whatsappNumberStore";
import { useConversationRowsSync, conversationRowKey } from "@/lib/chat/conversationSync";
import { useWaListSyncConfig, useWaListEventSync, fullResyncMsOf, createCoalescedRunner } from "@/lib/chat/waListSync";
import { WaReconnectingNotice } from "@/components/chat/WaReconnectingNotice";
import { cn } from "@/lib/utils";
import { format, isToday } from "date-fns";
import { ptBR } from "date-fns/locale";
import { Archive, ArchiveRestore, MessageCircle, Pin, PinOff, Plus, RefreshCw, Zap } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { MultiInstanceFilter } from "@/components/chat/MultiInstanceFilter";
import { toast } from "sonner";
import type { DbOrder } from "@/types/database";


export interface LiveConversation {
  phone: string;
  lastMessage: string;
  lastMessageAt: Date;
  unreadCount: number;
  direction: string;
  whatsappNumberId: string | null;
  name?: string;
  isGroup: boolean;
  channel?: string | null;
}

export type QueueFilter = "live" | "no_order" | "all" | "archived";

interface LiveWhatsAppQueueProps {
  /** Evento atual: o arquivamento vale SÓ para a Central desta live. */
  eventId: string;
  /** Início da live: conversas com mensagem depois disso entram no filtro "Da live". */
  liveStartedAt?: string | null;
  /** Início do período do evento (data do evento) — corta conversas antigas. */
  eventPeriodStart?: string | null;
  /** Fim do período do evento (opcional). */
  eventPeriodEnd?: string | null;
  /** Pedidos do evento atual (para marcar quem já tem pedido). */
  orders: DbOrder[];
  selectedKey: string | null;
  onSelect: (conv: LiveConversation) => void;
  onCreateOrder: (conv: LiveConversation) => void;
  onQuickActions?: (conv: LiveConversation) => void;
  /** Instância configurada na live (usada como padrão do filtro). */
  defaultInstanceId?: string | null;
}


const suffix8 = (phone?: string | null) => {
  const digits = (phone || "").replace(/\D/g, "");
  return digits ? digits.slice(-8) : "";
};

/** Instâncias que NÃO devem aparecer no filtro da Central da Live. */
const HIDDEN_INSTANCE_LABELS = [
  "zoppy",
  "whats carol",
  "matthews whats",
  "ravena",
  "datacrazy",
  "banana calcados",
  "banana calçados",
];

const normalizeLabel = (v?: string | null) =>
  (v || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim();

const isHiddenInstance = (label?: string | null) => {
  const n = normalizeLabel(label);
  return HIDDEN_INSTANCE_LABELS.some((h) => n === normalizeLabel(h));
};

const pinKey = (eventId: string) => `live_center_pinned_instances_${eventId}`;

const eventDateBoundary = (value: string, endOfDay: boolean) => {
  const dateOnly = value.slice(0, 10);
  const parts = dateOnly.split("-").map(Number);
  if (parts.length === 3 && parts.every(Number.isFinite)) {
    const [year, month, day] = parts;
    return new Date(
      year,
      month - 1,
      day,
      endOfDay ? 23 : 0,
      endOfDay ? 59 : 0,
      endOfDay ? 59 : 0,
      endOfDay ? 999 : 0
    ).getTime();
  }
  const parsed = new Date(value).getTime();
  return Number.isNaN(parsed) ? null : parsed;
};

export function LiveWhatsAppQueue({
  eventId,
  liveStartedAt,
  eventPeriodStart = null,
  eventPeriodEnd = null,
  orders,
  selectedKey,
  onSelect,
  onCreateOrder,
  onQuickActions,
  defaultInstanceId = null,
}: LiveWhatsAppQueueProps) {

  const [conversations, setConversations] = useState<LiveConversation[]>([]);
  const [filter, setFilter] = useState<QueueFilter>("live");
  const [onlyEventPeriod, setOnlyEventPeriod] = useState(true);
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [archived, setArchived] = useState<Set<string>>(new Set());

  const { numbers, fetchNumbers } = useWhatsAppNumberStore();

  // Instâncias fixadas NESTE evento (persistem ao sair e voltar da aba)
  const [pinnedIds, setPinnedIds] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem(pinKey(eventId));
      if (raw) return JSON.parse(raw) as string[];
    } catch { /* ignore */ }
    return defaultInstanceId ? [defaultInstanceId] : [];
  });

  useEffect(() => {
    try {
      localStorage.setItem(pinKey(eventId), JSON.stringify(pinnedIds));
    } catch { /* ignore */ }
  }, [pinnedIds, eventId]);

  const selectableNumbers = useMemo(
    () => numbers.filter((n) => !isHiddenInstance(n.label)),
    [numbers]
  );

  useEffect(() => {
    fetchNumbers();
  }, [fetchNumbers]);


  // Conversas arquivadas SÓ nesta live
  const loadArchived = useCallback(async () => {
    const { data } = await (supabase as any)
      .from("event_archived_conversations")
      .select("phone")
      .eq("event_id", eventId);
    setArchived(new Set(((data || []) as any[]).map((r) => suffix8(r.phone))));
  }, [eventId]);

  useEffect(() => {
    loadArchived();
    // Desarquivamento automático: o banco remove o arquivamento quando o
    // cliente manda mensagem nova; aqui só refletimos a mudança na hora.
    let timer: ReturnType<typeof setTimeout> | null = null;
    const channel = supabase
      .channel(`event-archived-${eventId}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "event_archived_conversations",
          filter: `event_id=eq.${eventId}`,
        },
        () => {
          if (timer) clearTimeout(timer);
          timer = setTimeout(loadArchived, 500);
        }
      )
      .subscribe();
    return () => {
      if (timer) clearTimeout(timer);
      supabase.removeChannel(channel);
    };
  }, [loadArchived, eventId]);

  const toggleArchive = useCallback(
    async (conv: LiveConversation) => {
      const key = suffix8(conv.phone);
      const isArchived = archived.has(key);
      if (isArchived) {
        await (supabase as any)
          .from("event_archived_conversations")
          .delete()
          .eq("event_id", eventId)
          .eq("phone", conv.phone);
        setArchived((prev) => {
          const next = new Set(prev);
          next.delete(key);
          return next;
        });
        toast.success("Conversa restaurada na fila da live");
      } else {
        await (supabase as any).from("event_archived_conversations").insert({
          event_id: eventId,
          phone: conv.phone,
          whatsapp_number_id: conv.whatsappNumberId,
        });
        setArchived((prev) => new Set(prev).add(key));
        toast.success("Conversa arquivada nesta live");
      }
    },
    [archived, eventId]
  );

  const loadSeqRef = useRef(0);
  const load = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    const { data, error } = await supabase.rpc("get_conversations", {
      p_number_id: null,
      p_dispatch_only: false,
    });
    if (error) {
      console.error("[LiveWhatsAppQueue] get_conversations", error);
      setLoading(false);
      return;
    }
    const rows = (data || []) as any[];
    const convs: LiveConversation[] = rows
      .filter((r) => !r.is_dispatch_only)
      .map((r) => ({
        phone: r.phone,
        lastMessage: r.last_message || "",
        lastMessageAt: new Date(r.last_message_at),
        unreadCount: Number(r.unread_count || 0),
        direction: r.direction,
        whatsappNumberId: r.whatsapp_number_id || null,
        name: r.sender_name || undefined,
        isGroup: Boolean(r.is_group) || String(r.phone).includes("@g.us"),
        channel: r.channel || null,
      }))
      .filter((c) => !c.isGroup)
      .sort((a, b) => b.lastMessageAt.getTime() - a.lastMessageAt.getTime());

    // Instagram: só entram na fila conversas que tenham DIRECT de verdade.
    // Comentários (live, post, reel) são espelhados em whatsapp_messages com o
    // prefixo "💬 Comentário no ..." ou com referral.source_type comment/reel;
    // quem só comentou e nunca mandou Direct fica fora da fila.
    const igConversations = convs.filter((c) => c.channel === "instagram");
    const realDmKeys = new Set<string>();
    const latestRealDm = new Map<string, any>();
    for (let i = 0; i < igConversations.length; i += 100) {
      const chunk = igConversations.slice(i, i + 100);
      const phones = [...new Set(chunk.map((c) => c.phone))];
      const { data: realMessages } = await (supabase as any)
        .from("whatsapp_messages")
        .select("phone, whatsapp_number_id, message, created_at, direction, sender_name, status")
        .in("phone", phones)
        .eq("channel", "instagram")
        .not("message", "like", "💬 Comentário%")
        .gte("created_at", new Date(Date.now() - 14 * 24 * 60 * 60 * 1000).toISOString())
        .order("created_at", { ascending: false })
        .limit(5000);
      for (const row of (realMessages || []) as any[]) {
        const key = `${row.phone}::${row.whatsapp_number_id || ""}`;
        if (row.direction === "incoming") realDmKeys.add(key);
        if (!latestRealDm.has(key)) latestRealDm.set(key, row);
      }
    }
    const onlyDms = convs
      .filter((c) => c.channel !== "instagram" || realDmKeys.has(`${c.phone}::${c.whatsappNumberId || ""}`))
      .map((c) => {
        if (c.channel !== "instagram") return c;
        const latest = latestRealDm.get(`${c.phone}::${c.whatsappNumberId || ""}`);
        if (!latest) return c;
        return {
          ...c,
          lastMessage: latest.message || "",
          lastMessageAt: new Date(latest.created_at),
          direction: latest.direction,
          name: latest.sender_name || c.name,
        };
      })
      .sort((a, b) => b.lastMessageAt.getTime() - a.lastMessageAt.getTime());

    // Nomes apenas dos telefones visíveis (cache compartilhado)
    const maps = await resolveChatContacts(onlyDms.slice(0, 200).map((c) => c.phone));
    if (seq !== loadSeqRef.current) return; // resposta obsoleta
    setConversations(
      onlyDms.map((c) => ({ ...c, name: maps.names[c.phone] || c.name }))
    );
    setLoading(false);
  }, []);

  // ── Modo por evento (app_settings.wa_list_sync_mode = "event") ──────────
  // Linhas vêm da incremental (só as conversas que mudaram) e a checagem de
  // Direct real do Instagram é refeita só para as conversas cuja linha mudou.
  const listSyncCfg = useWaListSyncConfig();
  const listEventMode = listSyncCfg?.mode === "event";
  const liveRowsSync = useConversationRowsSync({
    enabled: listEventMode,
    numberId: null,
    dispatchOnly: false,
    fullResyncMs: fullResyncMsOf(listSyncCfg),
  });
  const liveRows = liveRowsSync.rows;
  const igDmCacheRef = useRef(new Map<string, { u: string; real: boolean; latest: any | null }>());
  useEffect(() => {
    if (!listEventMode || liveRows.length === 0) return;
    const seq = ++loadSeqRef.current;
    void (async () => {
      const convs = (liveRows as any[])
        .filter((r) => !r.is_dispatch_only)
        .map((r) => ({
          phone: r.phone,
          lastMessage: r.last_message || "",
          lastMessageAt: new Date(r.last_message_at),
          unreadCount: Number(r.unread_count || 0),
          direction: r.direction,
          whatsappNumberId: r.whatsapp_number_id || null,
          name: r.sender_name || undefined,
          isGroup: Boolean(r.is_group) || String(r.phone).includes("@g.us"),
          channel: r.channel || null,
          _u: String(r.updated_at || ""),
          _k: conversationRowKey(r),
        }))
        .filter((c) => !c.isGroup);
      const cache = igDmCacheRef.current;
      const keyOf = (phone: string, nid: string | null) => `${phone}::${nid || ""}`;
      const stale = convs.filter((c) => c.channel === "instagram" && cache.get(keyOf(c.phone, c.whatsappNumberId))?.u !== c._u);
      for (let i = 0; i < stale.length; i += 100) {
        const chunk = stale.slice(i, i + 100);
        const staleKeys = new Map(chunk.map((c) => [keyOf(c.phone, c.whatsappNumberId), c._u]));
        const phones = [...new Set(chunk.map((c) => c.phone))];
        const { data: realMessages, error } = await (supabase as any)
          .from("whatsapp_messages")
          .select("phone, whatsapp_number_id, message, created_at, direction, sender_name, status")
          .in("phone", phones)
          .eq("channel", "instagram")
          .not("message", "like", "💬 Comentário%")
          .gte("created_at", new Date(Date.now() - 14 * 24 * 60 * 60 * 1000).toISOString())
          .order("created_at", { ascending: false })
          .limit(5000);
        if (error) continue; // não grava cache: tenta de novo no próximo evento
        const fresh = new Map<string, { real: boolean; latest: any | null }>();
        staleKeys.forEach((_u, k) => fresh.set(k, { real: false, latest: null }));
        for (const row of (realMessages || []) as any[]) {
          const k = keyOf(row.phone, row.whatsapp_number_id);
          const e = fresh.get(k);
          if (!e) continue;
          if (row.direction === "incoming") e.real = true;
          if (!e.latest) e.latest = row;
        }
        fresh.forEach((e, k) => cache.set(k, { u: staleKeys.get(k)!, ...e }));
      }
      if (seq !== loadSeqRef.current) return;
      const onlyDms: LiveConversation[] = convs
        .filter((c) => c.channel !== "instagram" || cache.get(keyOf(c.phone, c.whatsappNumberId))?.real)
        .map(({ _u, _k, ...c }) => {
          if (c.channel !== "instagram") return c;
          const latest = cache.get(keyOf(c.phone, c.whatsappNumberId))?.latest;
          if (!latest) return c;
          return {
            ...c,
            lastMessage: latest.message || "",
            lastMessageAt: new Date(latest.created_at),
            direction: latest.direction,
            name: latest.sender_name || c.name,
          };
        })
        .sort((a, b) => b.lastMessageAt.getTime() - a.lastMessageAt.getTime());
      const maps = await resolveChatContacts(onlyDms.slice(0, 200).map((c) => c.phone));
      if (seq !== loadSeqRef.current) return;
      setConversations(onlyDms.map((c) => ({ ...c, name: maps.names[c.phone] || c.name })));
      setLoading(false);
    })();
  }, [listEventMode, liveRows]);

  // Cliques do link /zap desta live já casados com um telefone (código, tempo ou contexto)
  const [zapMatches, setZapMatches] = useState<Map<string, { method: string; hasFb: boolean }>>(new Map());
  const loadZapMatches = useCallback(async () => {
    const { data } = await (supabase as any)
      .from("live_whatsapp_clicks")
      .select("phone, match_method, fbc, fbp")
      .eq("event_id", eventId)
      .not("phone", "is", null);
    const map = new Map<string, { method: string; hasFb: boolean }>();
    for (const r of (data || []) as any[]) {
      const key = suffix8(r.phone);
      if (!key) continue;
      const prev = map.get(key);
      const next = { method: r.match_method || "context", hasFb: Boolean(r.fbc || r.fbp) };
      if (!prev || (next.hasFb && !prev.hasFb)) map.set(key, next);
    }
    setZapMatches(map);
  }, [eventId]);

  useEffect(() => {
    if (!listEventMode) load();
    loadZapMatches();
  }, [load, loadZapMatches, listEventMode]);

  useWaMessageBroadcast(() => {
    load();
    loadZapMatches();
  }, {
    debounceMs: CONVERSATION_LIST_REFRESH_WINDOW_MS,
    filter: (p) => !listEventMode && shouldRefreshConversationList(p),
  });

  // Modo por evento: incremental na hora; cliques /zap no máximo 1 a cada 4 s
  // (não afetam o aparecimento da mensagem).
  const loadZapMatchesRef = useRef(loadZapMatches);
  loadZapMatchesRef.current = loadZapMatches;
  const zapRunner = useMemo(() => createCoalescedRunner(() => loadZapMatchesRef.current(), CONVERSATION_LIST_REFRESH_WINDOW_MS), []);
  useEffect(() => () => zapRunner.dispose(), [zapRunner]);
  const { loadIncremental: liveIncremental, loadFull: liveFull } = liveRowsSync;
  useWaListEventSync({
    active: listEventMode,
    refresh: () => { zapRunner(); return liveIncremental(); },
    filter: shouldRefreshConversationList,
  });

  // Fallback quando o broadcast em tempo real não chega (ex.: websocket
  // bloqueado no preview): polling leve a cada 20s + refresh ao voltar à aba.
  useEffect(() => {
    if (listEventMode) return; // modo por evento: sem polling
    const interval = setInterval(() => {
      if (document.visibilityState === "visible") load();
    }, 20000);
    const onVisible = () => {
      if (document.visibilityState === "visible") {
        load();
        loadZapMatches();
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    return () => {
      clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
    };
  }, [load, loadZapMatches, listEventMode]);

  const orderBySuffix = useMemo(() => {
    const map = new Map<string, DbOrder>();
    for (const o of orders) {
      const key = suffix8((o as any).customer?.whatsapp);
      if (key) map.set(key, o);
    }
    return map;
  }, [orders]);

  const startedAtMs = liveStartedAt ? new Date(liveStartedAt).getTime() : null;

  // Período do evento: início no começo do dia da data do evento; fim opcional.
  const periodStartMs = useMemo(() => {
    if (!eventPeriodStart) return null;
    return eventDateBoundary(eventPeriodStart, false);
  }, [eventPeriodStart]);

  const periodEndMs = useMemo(() => {
    if (!eventPeriodEnd) return null;
    return eventDateBoundary(eventPeriodEnd, true);
  }, [eventPeriodEnd]);

  // Instâncias fixadas (vazio = todas as instâncias permitidas)
  const allowedIds = useMemo(
    () => new Set(selectableNumbers.map((n) => n.id)),
    [selectableNumbers]
  );

  const byInstance = useMemo(() => {
    const pinned = new Set(pinnedIds);
    return conversations.filter((c) => {
      if (onlyEventPeriod) {
        const t = c.lastMessageAt.getTime();
        if (periodStartMs && t < periodStartMs) return false;
        if (periodEndMs && t > periodEndMs) return false;
      }
      const id = c.whatsappNumberId;
      if (pinned.size > 0) return !!id && pinned.has(id);
      return !id || allowedIds.has(id);
    });
  }, [conversations, pinnedIds, allowedIds, onlyEventPeriod, periodStartMs, periodEndMs]);



  // "Da live": conversa identificada pelo /zap OU com atividade no período do
  // evento. O horário do botão "Ao vivo" é apenas um refinamento: não pode
  // esconder clientes que escreveram minutos antes de a transmissão ser iniciada.
  const isLiveConv = useCallback(
    (c: LiveConversation) => {
      if (zapMatches.has(suffix8(c.phone))) return true;
      const time = c.lastMessageAt.getTime();
      if (startedAtMs && time >= startedAtMs) return true;
      if (periodStartMs && time >= periodStartMs && (!periodEndMs || time <= periodEndMs)) {
        return true;
      }
      return !startedAtMs && !periodStartMs;
    },
    [zapMatches, startedAtMs, periodStartMs, periodEndMs]
  );

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    return byInstance.filter((c) => {
      const isArchived = archived.has(suffix8(c.phone));
      if (filter === "archived") {
        if (!isArchived) return false;
      } else if (isArchived) {
        return false;
      }
      const order = orderBySuffix.get(suffix8(c.phone));
      if (filter === "live" && !isLiveConv(c)) return false;
      if (filter === "no_order" && order) return false;
      if (term) {
        const hay = `${c.name || ""} ${c.phone}`.toLowerCase();
        if (!hay.includes(term)) return false;
      }
      return true;
    });
  }, [byInstance, filter, search, orderBySuffix, isLiveConv, archived]);

  const counts = useMemo(() => {
    let live = 0;
    let noOrder = 0;
    let archivedCount = 0;
    let all = 0;
    for (const c of byInstance) {
      if (archived.has(suffix8(c.phone))) {
        archivedCount++;
        continue;
      }
      all++;
      if (isLiveConv(c)) live++;
      if (!orderBySuffix.get(suffix8(c.phone))) noOrder++;
    }
    return { live, noOrder, all, archived: archivedCount };
  }, [byInstance, orderBySuffix, isLiveConv, archived]);

  const instanceLabel = (id: string | null) =>
    numbers.find((n) => n.id === id)?.label || null;


  return (
    <div className="flex h-full min-h-0 flex-col rounded-xl border border-border bg-card">
      <div className="flex items-center justify-between border-b border-border px-3 py-2">
        <span className="flex items-center gap-2 text-sm font-bold text-emerald-500">
          <MessageCircle className="h-4 w-4" /> Fila da Live
        </span>
        <WaReconnectingNotice active={listEventMode} className="ml-auto mr-1" />
        <Button variant="ghost" size="icon" className="h-7 w-7" onClick={() => (listEventMode ? liveFull() : load())}>
          <RefreshCw className="h-3.5 w-3.5" />
        </Button>
      </div>

      <div className="space-y-2 px-2 py-2">
        <div className="flex items-center gap-1">
          <MultiInstanceFilter
            numbers={selectableNumbers}
            selectedIds={pinnedIds}
            onSelectedIdsChange={setPinnedIds}
            className="h-8 flex-1 justify-start text-xs"
          />
          {pinnedIds.length > 0 ? (
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8 text-primary"
              title="Instâncias fixadas neste evento — clique para desafixar"
              onClick={() => setPinnedIds([])}
            >
              <PinOff className="h-3.5 w-3.5" />
            </Button>
          ) : (
            <span
              className="flex h-8 w-8 items-center justify-center text-muted-foreground"
              title="Selecione instâncias para fixá-las neste evento"
            >
              <Pin className="h-3.5 w-3.5" />
            </span>
          )}
        </div>
        {pinnedIds.length > 0 && (
          <p className="px-0.5 text-[10px] text-muted-foreground">
            {pinnedIds.length} instância(s) fixada(s) nesta live
          </p>
        )}

        <Input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Buscar nome ou telefone..."
          className="h-8 text-xs"
        />
        <div className="flex flex-wrap gap-1">
          {([
            ["live", `Da live (${counts.live})`],
            ["no_order", `Sem pedido (${counts.noOrder})`],
            ["all", `Todas (${counts.all})`],
            ["archived", `Arquivadas (${counts.archived})`],
          ] as [QueueFilter, string][]).map(([id, label]) => (

            <button
              key={id}
              type="button"
              onClick={() => setFilter(id)}
              className={cn(
                "rounded-full px-2.5 py-1 text-[10px] font-semibold transition-colors",
                filter === id
                  ? "bg-primary text-primary-foreground"
                  : "bg-secondary text-muted-foreground hover:text-foreground"
              )}
            >
              {label}
            </button>
          ))}
          <button
            type="button"
            onClick={() => setOnlyEventPeriod((v) => !v)}
            title="Mostrar apenas conversas dentro do período do evento"
            className={cn(
              "rounded-full px-2.5 py-1 text-[10px] font-semibold transition-colors",
              onlyEventPeriod
                ? "bg-amber-500 text-white"
                : "bg-secondary text-muted-foreground hover:text-foreground"
            )}
          >
            {onlyEventPeriod ? "Período do evento" : "Sem filtro de data"}
          </button>
        </div>

      </div>

      <div className="min-h-0 flex-1 space-y-2 overflow-y-auto px-2 pb-2">
        {loading && (
          <p className="py-6 text-center text-xs text-muted-foreground">Carregando conversas...</p>
        )}
        {!loading && filtered.length === 0 && (
          <p className="py-6 text-center text-xs text-muted-foreground">
            Nenhuma conversa neste filtro.
          </p>
        )}
        {filtered.map((c) => {
          const order = orderBySuffix.get(suffix8(c.phone));
          const key = `${c.phone}::${c.whatsappNumberId || ""}`;
          const isSelected = selectedKey === key;
          const isFromLive = !startedAtMs || c.lastMessageAt.getTime() >= startedAtMs;
          const label = instanceLabel(c.whatsappNumberId);
          const isArchived = archived.has(suffix8(c.phone));
          const zap = zapMatches.get(suffix8(c.phone));

          return (
            <button
              key={key}
              type="button"
              onClick={() => onSelect(c)}
              className={cn(
                "w-full rounded-lg border p-2 text-left transition-colors",
                isSelected
                  ? "border-primary bg-primary/10"
                  : c.direction === "incoming" && c.unreadCount > 0
                    ? "border-emerald-500/50 bg-emerald-500/5 hover:bg-emerald-500/10"
                    : "border-border hover:bg-muted/50"
              )}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="truncate text-xs font-semibold">
                  {c.name || c.phone}
                </span>
                <span className="shrink-0 text-[10px] text-muted-foreground">
                  {isToday(c.lastMessageAt)
                    ? format(c.lastMessageAt, "HH:mm", { locale: ptBR })
                    : format(c.lastMessageAt, "dd/MM", { locale: ptBR })}
                </span>
              </div>
              <p className="truncate text-[11px] text-muted-foreground">{c.lastMessage}</p>
              <div className="mt-1 flex flex-wrap items-center gap-1">
                {zap ? (
                  <span
                    className="rounded-full bg-emerald-500/20 px-2 py-0.5 text-[9px] font-semibold text-emerald-700 dark:text-emerald-300"
                    title={
                      zap.method === "code"
                        ? "Identificada pelo código do link da live"
                        : zap.method === "time"
                          ? "Casada pelo horário do clique no link da live"
                          : "Escreveu 'vim da live' (sem código)"
                    }
                  >
                    link da live{zap.hasFb ? " · ads ✓" : ""}
                  </span>
                ) : (
                  isFromLive && (
                    <span className="rounded-full bg-amber-500/20 px-2 py-0.5 text-[9px] font-semibold text-amber-600 dark:text-amber-300">
                      veio da live
                    </span>
                  )
                )}
                {order ? (
                  <span className="rounded-full bg-sky-500/20 px-2 py-0.5 text-[9px] font-semibold text-sky-600 dark:text-sky-300">
                    pedido #{String(order.id).slice(0, 6)}
                  </span>
                ) : (
                  <span className="rounded-full bg-destructive/15 px-2 py-0.5 text-[9px] font-semibold text-destructive">
                    sem pedido
                  </span>
                )}
                {c.unreadCount > 0 && (
                  <span className="rounded-full bg-emerald-500 px-2 py-0.5 text-[9px] font-bold text-white">
                    {c.unreadCount}
                  </span>
                )}
                {label && (
                  <span className="rounded-full bg-secondary px-2 py-0.5 text-[9px] text-muted-foreground">
                    {label}
                  </span>
                )}
              </div>
              <div className="mt-2 flex items-center gap-1">
                {!order && (
                  <span
                    role="button"
                    tabIndex={0}
                    onClick={(e) => {
                      e.stopPropagation();
                      onCreateOrder(c);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.stopPropagation();
                        onCreateOrder(c);
                      }
                    }}
                    className="flex flex-1 items-center justify-center gap-1 rounded bg-primary py-1 text-[11px] font-bold text-primary-foreground hover:opacity-90"
                  >
                    <Plus className="h-3 w-3" /> Criar pedido
                  </span>
                )}
                <span
                  role="button"
                  tabIndex={0}
                  title={
                    isArchived
                      ? "Restaurar conversa nesta live"
                      : "Arquivar somente na Central desta live"
                  }
                  onClick={(e) => {
                    e.stopPropagation();
                    toggleArchive(c);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.stopPropagation();
                      toggleArchive(c);
                    }
                  }}
                  className={cn(
                    "flex items-center justify-center gap-1 rounded border border-border bg-secondary py-1 text-[11px] font-semibold text-muted-foreground hover:text-foreground",
                    order ? "flex-1" : "px-2"
                  )}
                >
                  {isArchived ? (
                    <>
                      <ArchiveRestore className="h-3 w-3" /> Restaurar
                    </>
                  ) : (
                    <>
                      <Archive className="h-3 w-3" />
                      {order ? " Arquivar" : ""}
                    </>
                  )}
                </span>
                {onQuickActions && (
                  <span
                    role="button"
                    tabIndex={0}
                    title="Ações rápidas (link da área de membros, checkout, ficha, etapa, pagamento)"
                    onClick={(e) => {
                      e.stopPropagation();
                      onQuickActions(c);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.stopPropagation();
                        onQuickActions(c);
                      }
                    }}
                    className="flex items-center justify-center gap-1 rounded border border-border bg-secondary px-2 py-1 text-[11px] font-semibold text-muted-foreground hover:text-foreground"
                  >
                    <Zap className="h-3 w-3" /> Ações
                  </span>
                )}
              </div>


            </button>
          );
        })}
      </div>
    </div>
  );
}
