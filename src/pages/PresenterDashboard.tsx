import { LiveShownProductsPanel } from "@/components/events/LiveShownProductsPanel";
import { SelfServiceStageBadge } from "@/components/events/SelfServiceStageBadge";
import { useEffect, useState, useCallback, useMemo, useRef } from "react";
import { useParams, useNavigate } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  Bell, BellRing, DollarSign, ShoppingCart, Clock, AlertTriangle,
  Eye, CheckCircle, X, Volume2, VolumeX, ArrowLeft, Users, TrendingUp, Package,
  MessageCircle, CheckCheck, MessageSquareX, Send, Target, RefreshCw
} from "lucide-react";

import { ActiveProductBar } from "@/components/events/ActiveProductBar";
import { WhatsAppChat } from "@/components/WhatsAppChat";
import { LiveInstagramComments } from "@/components/events/LiveInstagramComments";
import { OrderReportDialog } from "@/components/OrderReportDialog";
import { ThemeToggle } from "@/components/ThemeToggle";
import { isRevenuePaid, orderNetValue } from "@/lib/eventRevenue";
import { LiveLaneSection } from "@/components/events/LiveLaneSection";
import { LiveOrderIntentCards, useLiveOrderIntents } from "@/components/events/LiveOrderIntentLane";
import { isPresenterMessage } from "@/lib/presenterAlerts";
import { LivePaceBanner } from "@/components/events/LivePaceBanner";
import { useLivePace } from "@/hooks/useLivePace";
import { cleanPresenterHandle, selectPresenterCurrentOrder, type PresenterCommentOrder } from "@/lib/presenterCommentSummaries";

const PRESENTER_ORDER_COLUMNS =
  "id, event_id, customer_id, products, stage, stage_atendimento, is_paid, paid_externally, paid_at, registered_at, free_shipping, shipping_cost, discount_type, discount_value, created_at, last_customer_message_at, last_sent_message_at";


interface PresenterAlert {
  id: string;
  alert_type: string;
  message: string;
  product_title: string | null;
  customer_name: string | null;
  phone: string;
  is_read: boolean;
  created_at: string;
}

interface OrderSummary extends PresenterCommentOrder {
  customer_name: string;
  total: number;
  stage_atendimento: string;
  customerReplied: boolean;
  lastSentAt: string | null;
  lastCustomerAt: string | null;
}

const sameOrderSummary = (a: OrderSummary, b: OrderSummary) =>
  a.id === b.id && a.event_id === b.event_id && a.customer_id === b.customer_id
  && a.customer_name === b.customer_name && a.handle === b.handle && a.whatsapp === b.whatsapp
  && a.products === b.products && a.total === b.total && a.stage === b.stage
  && a.stage_atendimento === b.stage_atendimento && a.created_at === b.created_at
  && a.customerReplied === b.customerReplied && a.lastSentAt === b.lastSentAt
  && a.lastCustomerAt === b.lastCustomerAt && a.registered_at === b.registered_at
  && a.is_paid === b.is_paid && a.paid_externally === b.paid_externally && a.paid_at === b.paid_at;

const alertTypeConfig: Record<string, { label: string; color: string; icon: typeof Bell }> = {
  show_product_again: { label: "Mostrar Produto", color: "bg-blue-500/20 text-blue-400 border-blue-500/30", icon: Eye },
  new_order_unpaid: { label: "Novo Pedido", color: "bg-yellow-500/20 text-yellow-400 border-yellow-500/30", icon: ShoppingCart },
  customer_issue: { label: "Problema", color: "bg-red-500/20 text-red-400 border-red-500/30", icon: AlertTriangle },
  returning_desistente: { label: "Desistente Retornou", color: "bg-orange-500/20 text-orange-400 border-orange-500/30", icon: AlertTriangle },
  missing_whatsapp: { label: "📱 Sem WhatsApp", color: "bg-pink-500/20 text-pink-400 border-pink-500/30", icon: AlertTriangle },
  team_message: { label: "📢 Recado da Equipe", color: "bg-fuchsia-500/20 text-fuchsia-400 border-fuchsia-500/30", icon: MessageCircle },
  general: { label: "Geral", color: "bg-gray-500/20 text-gray-400 border-gray-500/30", icon: Bell },
};

export default function PresenterDashboard() {
  const { eventId } = useParams<{ eventId: string }>();
  const navigate = useNavigate();
  const [alerts, setAlerts] = useState<PresenterAlert[]>([]);
  const [orders, setOrders] = useState<OrderSummary[]>([]);
  const ordersRef = useRef(orders);
  ordersRef.current = orders;
  const [metrics, setMetrics] = useState({ totalPaid: 0, totalRevenue: 0, avgTicket: 0, pendingCount: 0 });
  const [teamMessage, setTeamMessage] = useState<PresenterAlert | null>(null);
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [eventName, setEventName] = useState("");
  const [chatOrder, setChatOrder] = useState<OrderSummary | null>(null);
  const [chatOrderless, setChatOrderless] = useState(false);
  const [noClickLeads, setNoClickLeads] = useState<{ id: string; name: string | null; instagram: string | null; phone: string | null; created_at: string }[]>([]);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const orderHandles = useMemo(
    () => new Set(
      orders
        .map((order) => order.customer_name.replace(/^@+/, "").trim().toLowerCase())
        .filter((handle) => handle && handle !== "cliente"),
    ),
    [orders],
  );
  // Quem já PAGOU sai da linha PEDIDOS (carrinho pago não precisa mais de cobrança).
  const paidHandles = useMemo(
    () => new Set(
      orders
        .filter((order) => order.is_paid)
        .map((order) => order.customer_name.replace(/^@+/, "").trim().toLowerCase())
        .filter((handle) => handle && handle !== "cliente"),
    ),
    [orders],
  );
  const orderIntents = useLiveOrderIntents(eventId, orderHandles, { keepWithOrder: true, paidHandles });
  // Aviso de troca de produto: usa os comentários e pedidos que o painel já recebe; sem consulta repetida.
  const pace = useLivePace(eventId, orderIntents.comments, orders);

  const suffix8 = (p?: string | null) => {
    const d = (p || "").replace(/\D/g, "");
    return d.length >= 8 ? d.slice(-8) : "";
  };

  // Create audio element for notifications
  useEffect(() => {
    const audio = new Audio("data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEARKwAAIhYAQACABAAZGF0YQAAAAA=");
    audioRef.current = audio;
    // Use Web Audio API for a simple notification beep
    return () => { audioRef.current = null; };
  }, []);

  const playNotificationSound = useCallback(() => {
    return; // apitos desligados em todo o sistema (vazavam na live pelo OBS)
    if (!soundEnabled) return;
    try {
      const ctx = new AudioContext();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.frequency.value = 880;
      osc.type = "sine";
      gain.gain.setValueAtTime(0.3, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.5);
      osc.start(ctx.currentTime);
      osc.stop(ctx.currentTime + 0.5);
    } catch {}
  }, [soundEnabled]);

  // Load event info
  useEffect(() => {
    if (!eventId) return;
    supabase.from("events").select("name").eq("id", eventId).single().then(({ data }) => {
      if (data) setEventName(data.name);
    });
  }, [eventId]);

  // Load alerts
  const loadAlerts = useCallback(async () => {
    if (!eventId) return;
    const { data } = await supabase
      .from("livete_presenter_alerts")
      .select("id, alert_type, message, product_title, customer_name, phone, is_read, created_at")
      .eq("event_id", eventId)
      .eq("alert_type", "team_message")
      .order("created_at", { ascending: false })
      .limit(50);
    if (data) setAlerts(prev => {
      const next = data as PresenterAlert[];
      return JSON.stringify(prev) === JSON.stringify(next) ? prev : next;
    });
  }, [eventId]);

  // Load orders and metrics
  // Linhas cruas + clientes ficam em refs: a carga completa roda só na abertura
  // (e no botão Recarregar); o tempo real troca só o pedido que mudou.
  const rawOrdersRef = useRef<any[]>([]);
  const customerMapRef = useRef(new Map<string, { name: string | null; whatsapp: string | null }>());

  const recomputeOrders = useCallback(() => {
    const ordersData = rawOrdersRef.current;
    const customerMap = customerMapRef.current;
    const mapped: OrderSummary[] = ordersData.map(o => {
      const products = (o.products as any[]) || [];
      const subtotal = orderNetValue(o as any);

      const cust = customerMap.get(o.customer_id);
      const lastSent = o.last_sent_message_at as string | null;
      const lastCustomer = o.last_customer_message_at as string | null;
      return {
        id: o.id,
        event_id: o.event_id,
        customer_id: o.customer_id || null,
        customer_name: cust?.name || "Cliente",
        handle: cleanPresenterHandle(cust?.name),
        whatsapp: cust?.whatsapp || null,
        products,
        total: subtotal,
        stage: o.stage,
        stage_atendimento: o.stage_atendimento || "",
        created_at: o.created_at,
        customerReplied: !!lastCustomer && !!lastSent && new Date(lastCustomer) > new Date(lastSent),
        lastSentAt: lastSent,
        lastCustomerAt: lastCustomer,
        registered_at: o.registered_at || null,
        is_paid: !!o.is_paid || !!o.paid_externally,
        paid_externally: !!o.paid_externally,
        paid_at: o.paid_at || null,
      };
    });

    setOrders((previous) => {
      const previousById = new Map(previous.map((order) => [order.id, order]));
      const next = mapped.map((order) => {
        const old = previousById.get(order.id);
        return old && sameOrderSummary(old, order) ? old : order;
      });
      return next.length === previous.length && next.every((order, index) => order === previous[index]) ? previous : next;
    });

    // Metrics (padronizado: cancelados fora, desconto aplicado, mesmo critério de pago)
    const paidOrders = ordersData.filter((o) => isRevenuePaid(o as any));
    const totalRevenue = paidOrders.reduce((s, o) => s + orderNetValue(o as any), 0);
    const pendingOrders = ordersData.filter((o) => !isRevenuePaid(o as any) && o.stage !== "cancelled");

    setMetrics({
      totalPaid: paidOrders.length,
      totalRevenue,
      avgTicket: paidOrders.length > 0 ? totalRevenue / paidOrders.length : 0,
      pendingCount: pendingOrders.length,
    });
  }, []);

  const loadCustomers = useCallback(async (ids: string[]) => {
    const missing = [...new Set(ids.filter((id) => id && !customerMapRef.current.has(id)))];
    if (!missing.length) return;
    const { data: customers } = await supabase
      .from("customers")
      .select("id, instagram_handle, whatsapp")
      .in("id", missing);
    (customers || []).forEach((c) => customerMapRef.current.set(c.id, { name: c.instagram_handle, whatsapp: c.whatsapp }));
  }, []);

  const loadOrders = useCallback(async () => {
    if (!eventId) return;
    const { data: ordersData } = await supabase
      .from("orders")
      .select(PRESENTER_ORDER_COLUMNS)
      .eq("event_id", eventId)
      .order("created_at", { ascending: false });

    if (!ordersData) return;
    rawOrdersRef.current = ordersData as any[];
    customerMapRef.current = new Map();
    await loadCustomers(ordersData.map((o: any) => o.customer_id));
    recomputeOrders();
  }, [eventId, loadCustomers, recomputeOrders]);

  // Atualiza um único pedido vindo do tempo real (sem recarregar a lista).
  const applyOrderChange = useCallback(async (payload: any) => {
    const id = (payload.new as any)?.id || (payload.old as any)?.id;
    if (!id) return;
    if (payload.eventType === "DELETE") {
      rawOrdersRef.current = rawOrdersRef.current.filter((o) => o.id !== id);
      recomputeOrders();
      return;
    }
    const { data: row } = await supabase
      .from("orders")
      .select(PRESENTER_ORDER_COLUMNS)
      .eq("id", id)
      .maybeSingle();
    if (!row) {
      rawOrdersRef.current = rawOrdersRef.current.filter((o) => o.id !== id);
    } else if ((row as any).event_id !== eventId) {
      rawOrdersRef.current = rawOrdersRef.current.filter((o) => o.id !== id);
    } else {
      await loadCustomers([(row as any).customer_id]);
      const rest = rawOrdersRef.current.filter((o) => o.id !== id);
      rawOrdersRef.current = [row as any, ...rest].sort(
        (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime(),
      );
    }
    recomputeOrders();
  }, [eventId, loadCustomers, recomputeOrders]);

  // Leads da live que AINDA NÃO clicaram no botão de redirecionamento do WhatsApp (/zap)
  const loadNoClickLeads = useCallback(async () => {
    if (!eventId) return;
    // Base = PEDIDOS desta live (não cancelados e ainda não pagos)
    const [{ data: ordersData }, { data: clicks }] = await Promise.all([
      supabase
        .from("orders")
        .select("id, customer_id, stage, is_paid, paid_externally, paid_at, created_at")
        .eq("event_id", eventId)
        .order("created_at", { ascending: false })
        .limit(1000),
      (supabase as any)
        .from("live_whatsapp_clicks")
        .select("entered_phone, phone, real_phone")
        .eq("event_id", eventId)
        .limit(5000),
    ]);
    const { data: ssAccesses } = await (supabase as any)
      .from("live_selfservice_accesses")
      .select("entered_phone")
      .eq("event_id", eventId)
      .limit(5000);
    const clicked = new Set<string>();
    for (const a of (ssAccesses || []) as any[]) {
      const s = suffix8(a.entered_phone);
      if (s) clicked.add(s);
    }
    for (const c of (clicks || []) as any[]) {
      for (const p of [c.entered_phone, c.phone, c.real_phone]) {
        const s = suffix8(p);
        if (s) clicked.add(s);
      }
    }
    const open = ((ordersData || []) as any[]).filter(
      (o) => o.stage !== "cancelled" && !isRevenuePaid(o as any),
    );
    const custIds = [...new Set(open.map((o) => o.customer_id).filter(Boolean))];
    const { data: customers } = custIds.length
      ? await supabase.from("customers").select("id, instagram_handle, whatsapp").in("id", custIds)
      : { data: [] as any[] };
    const cmap = new Map(((customers || []) as any[]).map((c) => [c.id, c]));
    const seen = new Set<string>();
    const filtered: any[] = [];
    for (const o of open) {
      const c: any = cmap.get(o.customer_id);
      const s = suffix8(c?.whatsapp);
      if (s && clicked.has(s)) continue;
      const key = o.customer_id || o.id;
      if (seen.has(key)) continue;
      seen.add(key);
      filtered.push({
        id: o.id,
        name: null,
        instagram: c?.instagram_handle ? String(c.instagram_handle).replace(/^@+/, "") : null,
        phone: c?.whatsapp || null,
        created_at: o.created_at,
      });
    }
    setNoClickLeads(filtered);
  }, [eventId]);

  useEffect(() => {
    loadAlerts();
    loadOrders();
    loadNoClickLeads();
  }, [loadAlerts, loadOrders, loadNoClickLeads]);

  // Atualiza os cards quando alguém clica no link /zap (só cliques deste evento;
  // recargas agrupadas em no máximo 1 a cada 10 s). O feed postgres_changes não
  // entrega eventos neste projeto — o aviso chega pelo BROADCAST do trigger
  // (mesmo tópico usado pelo painel principal), com polling leve de reserva.
  useEffect(() => {
    if (!eventId) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const schedule = () => {
      if (timer) return;
      timer = setTimeout(() => { timer = null; void loadNoClickLeads(); }, 10_000);
    };
    const channel = supabase
      .channel(`presenter-zap-clicks-${eventId}`)
      .on("postgres_changes", {
        event: "*",
        schema: "public",
        table: "live_whatsapp_clicks",
        filter: `event_id=eq.${eventId}`,
      }, schedule)
      .on("postgres_changes", {
        event: "*",
        schema: "public",
        table: "event_leads",
        filter: `event_id=eq.${eventId}`,
      }, schedule)
      .subscribe();
    const broadcast = supabase
      .channel(`live_clicks_${eventId}`)
      .on("broadcast", { event: "live_click" }, schedule)
      .subscribe();
    const poll = setInterval(() => {
      if (document.visibilityState === "visible") void loadNoClickLeads();
    }, 60_000);
    const onVisible = () => {
      if (document.visibilityState === "visible") void loadNoClickLeads();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      if (timer) clearTimeout(timer);
      clearInterval(poll);
      document.removeEventListener("visibilitychange", onVisible);
      supabase.removeChannel(channel);
      supabase.removeChannel(broadcast);
    };
  }, [eventId, loadNoClickLeads]);

  // Realtime subscription for alerts
  useEffect(() => {
    if (!eventId) return;
    const channel = supabase
      .channel(`presenter-alerts-${eventId}`)
      .on("postgres_changes", {
        event: "INSERT",
        schema: "public",
        table: "livete_presenter_alerts",
        filter: `event_id=eq.${eventId}`,
      }, (payload) => {
        const newAlert = payload.new as PresenterAlert;
        if (!isPresenterMessage(newAlert)) return;
        setAlerts(prev => [newAlert, ...prev].slice(0, 50));
        playNotificationSound();
        setTeamMessage(newAlert);
      })
      .subscribe();

    return () => { supabase.removeChannel(channel); };
  }, [eventId, playNotificationSound]);

  // Realtime for orders: troca só o pedido que mudou (carga completa só na abertura / botão Recarregar).
  // Pedido novo/pago/cancelado também muda a linha "Ainda não clicaram" — recarga agrupada (máx. 1 a cada 10 s).
  useEffect(() => {
    if (!eventId) return;
    let leadsTimer: ReturnType<typeof setTimeout> | null = null;
    const scheduleLeads = () => {
      if (leadsTimer) return;
      leadsTimer = setTimeout(() => { leadsTimer = null; void loadNoClickLeads(); }, 10_000);
    };
    const channel = supabase
      .channel(`presenter-orders-${eventId}`)
      .on("postgres_changes", {
        event: "*",
        schema: "public",
        table: "orders",
        filter: `event_id=eq.${eventId}`,
      }, (payload) => {
        void applyOrderChange(payload);
        scheduleLeads();
      })
      .subscribe();

    return () => { if (leadsTimer) clearTimeout(leadsTimer); supabase.removeChannel(channel); };
  }, [eventId, applyOrderChange, loadNoClickLeads]);

  const markAsRead = async (alertId: string) => {
    await supabase.from("livete_presenter_alerts").update({ is_read: true }).eq("id", alertId);
    setAlerts(prev => prev.map(a => a.id === alertId ? { ...a, is_read: true } : a));
  };

  const dismissAlert = async (alertId: string) => {
    setAlerts(prev => prev.filter(a => a.id !== alertId));
    await supabase.from("livete_presenter_alerts").update({ is_read: true }).eq("id", alertId);
  };

  const unreadCount = alerts.filter(a => !a.is_read).length;
  const pendingPaymentOrders = orders.filter(o => o.stage !== "cancelled" && o.stage !== "paid" && o.stage_atendimento !== "pago");

  const formatTime = (iso: string) => {
    const d = new Date(iso);
    return d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
  };

  const stageLabel = (stage: string) => {
    const map: Record<string, string> = {
      endereco: "📍 Endereço",
      confirmar_endereco: "✅ Confirmar End.",
      dados_pessoais: "👤 Dados",
      forma_pagamento: "💳 Pagamento",
      aguardando_pix: "⏳ Aguard. PIX",
      aguardando_cartao: "💳 Aguard. Cartão",
      aguardando_boleto: "📄 Aguard. Boleto",
      aguardando_pagamento_loja: "🏪 Pagar na Loja",
      pago: "✅ Pago",
      cancelado: "❌ Cancelado",
    };
    return map[stage] || stage;
  };

  const openCommentOrder = useCallback((orderId: string) => {
    const order = selectPresenterCurrentOrder(ordersRef.current, eventId, "", orderId);
    if (order) {
      setChatOrderless(false);
      setChatOrder(order);
    }
  }, [eventId]);

  const openCommentWhatsApp = useCallback(({ handle, whatsapp, orderId }: { handle: string; whatsapp: string; orderId?: string }) => {
    const selected = selectPresenterCurrentOrder(ordersRef.current, eventId, handle, orderId);
    if (selected) {
      setChatOrderless(false);
      setChatOrder(selected);
      return;
    }
    const now = new Date().toISOString();
    setChatOrderless(true);
    setChatOrder({
      id: `instagram-${handle}`,
      event_id: eventId || "",
      customer_id: null,
      customer_name: handle,
      handle: cleanPresenterHandle(handle),
      whatsapp,
      products: [],
      total: 0,
      stage: "pre_sale",
      stage_atendimento: "",
      created_at: now,
      customerReplied: false,
      lastSentAt: null,
      lastCustomerAt: null,
      registered_at: null,
      is_paid: false,
      paid_externally: false,
      paid_at: null,
    });
  }, [eventId]);

  return (
    <div className="presenter-no-blink min-h-screen bg-muted/40 dark:bg-background text-foreground flex">
      {/* Main content */}
      <div className="flex-1 p-4 md:p-6 overflow-y-auto">
      {/* Header */}
      <div className="flex items-center justify-between mb-6">
        <div className="flex items-center gap-3">
          <Button variant="ghost" size="icon" onClick={() => navigate("/events")} className="text-foreground hover:bg-muted">
            <ArrowLeft className="h-5 w-5" />
          </Button>
          <div>
            <h1 className="text-xl md:text-2xl font-bold">🎬 Painel da Apresentadora</h1>
            <p className="text-sm text-muted-foreground">{eventName || "Carregando..."}</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <ThemeToggle />
          <Button
            variant="ghost"
            size="icon"
            title="Recarregar pedidos"
            onClick={() => { void loadOrders(); void loadNoClickLeads(); }}
            className="text-foreground hover:bg-muted"
          >
            <RefreshCw className="h-5 w-5" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            onClick={() => setSoundEnabled(!soundEnabled)}
            className="text-foreground hover:bg-muted"
          >
            {soundEnabled ? <Volume2 className="h-5 w-5" /> : <VolumeX className="h-5 w-5" />}
          </Button>
          {unreadCount > 0 && (
            <Badge className="bg-destructive text-destructive-foreground animate-pulse text-lg px-3 py-1">
              <BellRing className="h-4 w-4 mr-1" /> {unreadCount}
            </Badge>
          )}
        </div>
      </div>

      {/* Metrics Bar */}
      <div className="grid grid-cols-2 md:grid-cols-5 gap-3 mb-6">
        <Card className="bg-green-600 border-green-700 dark:bg-green-900/30 dark:border-green-700/50 shadow-md">
          <CardContent className="p-4 flex items-center gap-3">
            <DollarSign className="h-8 w-8 text-white dark:text-green-400" />
            <div>
              <p className="text-xs font-semibold text-green-50 dark:text-green-300">Faturamento</p>
              <p className="text-xl font-bold text-white dark:text-green-100">R$ {metrics.totalRevenue.toFixed(0)}</p>
            </div>
          </CardContent>
        </Card>
        <Card className="bg-blue-600 border-blue-700 dark:bg-blue-900/30 dark:border-blue-700/50 shadow-md">
          <CardContent className="p-4 flex items-center gap-3">
            <CheckCircle className="h-8 w-8 text-white dark:text-blue-400" />
            <div>
              <p className="text-xs font-semibold text-blue-50 dark:text-blue-300">Pedidos Pagos</p>
              <p className="text-xl font-bold text-white dark:text-blue-100">{metrics.totalPaid}</p>
            </div>
          </CardContent>
        </Card>
        <Card className="bg-purple-600 border-purple-700 dark:bg-purple-900/30 dark:border-purple-700/50 shadow-md">
          <CardContent className="p-4 flex items-center gap-3">
            <TrendingUp className="h-8 w-8 text-white dark:text-purple-400" />
            <div>
              <p className="text-xs font-semibold text-purple-50 dark:text-purple-300">Ticket Médio</p>
              <p className="text-xl font-bold text-white dark:text-purple-100">R$ {metrics.avgTicket.toFixed(0)}</p>
            </div>
          </CardContent>
        </Card>
        <Card className="bg-amber-500 border-amber-600 dark:bg-yellow-900/30 dark:border-yellow-700/50 shadow-md">
          <CardContent className="p-4 flex items-center gap-3">
            <Clock className="h-8 w-8 text-white dark:text-yellow-400" />
            <div>
              <p className="text-xs font-semibold text-amber-50 dark:text-yellow-300">Aguardando</p>
              <p className="text-xl font-bold text-white dark:text-yellow-100">{metrics.pendingCount}</p>
            </div>
          </CardContent>
        </Card>
        <OrderReportDialog
          orders={orders as any}
          eventId={eventId}
          trigger={(
            <Card className="bg-rose-600 border-rose-700 dark:bg-rose-900/30 dark:border-rose-700/50 shadow-md cursor-pointer hover:bg-rose-700 dark:hover:bg-rose-900/50 transition-colors">
              <CardContent className="p-4 flex items-center gap-3">
                <Target className="h-8 w-8 text-white dark:text-rose-400" />
                <div>
                  <p className="text-xs font-semibold text-rose-50 dark:text-rose-300">Grades · Foco</p>
                  <p className="text-xl font-bold text-white dark:text-rose-100">Abrir</p>
                </div>
              </CardContent>
            </Card>
          )}
        />
      </div>


      {/* Cards fixos: clientes que ainda NÃO clicaram no botão do WhatsApp */}
      <div className="mb-6 rounded-2xl border-2 border-amber-500 bg-zinc-950 p-3 shadow-lg">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2 px-1">
          <div className="flex items-center gap-2">
            <span className="h-2.5 w-2.5 shrink-0 animate-pulse rounded-full bg-amber-500" />
            <h2 className="text-sm font-bold uppercase tracking-widest text-zinc-400 md:text-base">
              Ainda não clicaram no WhatsApp
            </h2>
          </div>
          <span className="rounded-full border border-amber-500/20 bg-amber-500/10 px-2.5 py-0.5 text-xs font-black text-amber-500">
            {noClickLeads.length} PENDENTES
          </span>
        </div>
        <p className="mb-2 px-1 text-[10px] text-zinc-500">
          Chame pelo @ no ar e peça para clicar no botão para finalizar a compra
        </p>
        {noClickLeads.length === 0 ? (
          <p className="py-2 text-center text-xs font-semibold text-emerald-400">
            Todas as clientes da live já clicaram no botão do WhatsApp 🎉
          </p>
        ) : (
          <div className="grid grid-cols-2 gap-2 md:grid-cols-4 lg:grid-cols-6">
            {noClickLeads.map((lead) => (
              <div
                key={lead.id}
                className="flex flex-col items-center justify-center rounded-lg border-b-4 border-amber-600 bg-amber-400 px-2 py-1.5 shadow transition-transform hover:scale-[1.03]"
              >
                <span className="mb-0.5 w-full truncate text-center text-[8px] font-black uppercase tracking-tight text-amber-900/80">
                  {formatTime(lead.created_at)}
                  {lead.instagram && lead.name ? ` · ${lead.name.split(" ")[0]}` : ""}
                </span>
                <span className="w-full truncate text-center text-base font-black tracking-tight text-black md:text-lg xl:text-xl">
                  {lead.instagram
                    ? `@${lead.instagram.replace(/^@/, "")}`
                    : (lead.name || "Sem nome").toUpperCase()}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      {eventId && (
        <div className="mb-6 border-y border-border bg-card px-3 py-2 shadow-sm">
          <LiveLaneSection
            id="presenter-order-intents"
            eventId={eventId}
            title="PEDIDOS"
            count={orderIntents.cards.length}
            tone="text-amber-500"
            icon={<ShoppingCart className="h-4 w-4 text-amber-500" />}
          >
            <LiveOrderIntentCards
              eventId={eventId}
              cards={orderIntents.cards}
              loading={orderIntents.loading}
              onReload={orderIntents.reload}
              onDismiss={orderIntents.dismiss}
            />
          </LiveLaneSection>
        </div>
      )}

      {eventId && <LivePaceBanner eventId={eventId} pace={pace} />}

      {/* Produtos em exibição — acima dos comentários */}
      {eventId && (
        <Card className="mb-6 bg-muted-foreground/5 border-muted-foreground/15">
          <CardContent className="p-4">
            <h2 className="text-lg font-bold mb-3 flex items-center gap-2">
              <Package className="h-5 w-5 text-primary" /> Produtos da live
            </h2>
            <LiveShownProductsPanel eventId={eventId} showAvailablePairs onCurrentChange={pace.onCurrentChange} reloadKey={pace.reloadKey} />
          </CardContent>
        </Card>
      )}

      {/* Comentários da Live — logo abaixo da linha de pedidos */}
      <Card className="mb-6 bg-muted-foreground/5 border-muted-foreground/15">
        <CardContent className="p-4">
          <LiveInstagramComments
            eventId={eventId!}
            currentEventName={eventName}
            currentOrders={orders}
            onOpenOrder={openCommentOrder}
            onOpenWhatsApp={openCommentWhatsApp}
          />
        </CardContent>
      </Card>



      <Tabs defaultValue="live" className="flex-1">
        <TabsList className="mb-4 bg-muted-foreground/10">
          <TabsTrigger value="live" className="gap-1 data-[state=active]:bg-primary/20">
            <Bell className="h-4 w-4" /> Alertas & Pedidos
          </TabsTrigger>
          <TabsTrigger value="catalog" className="gap-1 data-[state=active]:bg-primary/20">
            <Package className="h-4 w-4" /> Catálogo da Live
          </TabsTrigger>
        </TabsList>


        <TabsContent value="live">

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Alerts Column */}
            <div>
              <div className="flex items-center gap-2 mb-3">
                <Bell className="h-5 w-5 text-primary" />
                <h2 className="text-lg font-bold">Alertas</h2>
                {unreadCount > 0 && (
                  <Badge variant="destructive">{unreadCount} novos</Badge>
                )}
              </div>
              <ScrollArea className="h-[calc(100vh-380px)]">
                <div className="space-y-3 pr-2">
                  {alerts.length === 0 && (
                    <Card className="bg-muted-foreground/10 border-muted-foreground/20">
                      <CardContent className="p-6 text-center text-muted-foreground">
                        Nenhum recado da equipe.
                      </CardContent>
                    </Card>
                  )}
                  {alerts.map(alert => {
                    const config = alertTypeConfig[alert.alert_type] || alertTypeConfig.general;
                    const Icon = config.icon;
                    return (
                      <Card
                        key={alert.id}
                        className={`border transition-all ${
                          !alert.is_read
                            ? "bg-primary/10 border-primary/40 shadow-lg shadow-primary/10"
                            : "bg-muted-foreground/5 border-muted-foreground/15"
                        }`}
                      >
                        <CardContent className="p-3">
                          <div className="flex items-start justify-between gap-2">
                            <div className="flex items-start gap-2 flex-1">
                              <div className={`p-1.5 rounded-lg border ${config.color} mt-0.5`}>
                                <Icon className="h-4 w-4" />
                              </div>
                              <div className="flex-1 min-w-0">
                                <div className="flex items-center gap-2 mb-1">
                                  <Badge variant="outline" className={`text-[10px] ${config.color}`}>
                                    {config.label}
                                  </Badge>
                                  <span className="text-[10px] text-muted-foreground">{formatTime(alert.created_at)}</span>
                                </div>
                                <p className="text-sm font-medium">{alert.message}</p>
                                {alert.product_title && (
                                  <p className="text-xs text-muted-foreground mt-1">🏷️ {alert.product_title}</p>
                                )}
                                {alert.customer_name && (
                                  <p className="text-xs text-muted-foreground">👤 {alert.customer_name}</p>
                                )}
                              </div>
                            </div>
                            <div className="flex gap-1">
                              {!alert.is_read && (
                                <Button variant="ghost" size="icon" className="h-7 w-7 text-primary hover:bg-primary/20" onClick={() => markAsRead(alert.id)}>
                                  <CheckCircle className="h-4 w-4" />
                                </Button>
                              )}
                              <Button variant="ghost" size="icon" className="h-7 w-7 text-muted-foreground hover:bg-destructive/20 hover:text-destructive" onClick={() => dismissAlert(alert.id)}>
                                <X className="h-4 w-4" />
                              </Button>
                            </div>
                          </div>
                        </CardContent>
                      </Card>
                    );
                  })}
                </div>
              </ScrollArea>
            </div>

            {/* Pending Orders Column */}
            <div>
              <div className="flex items-center gap-2 mb-3">
                <Users className="h-5 w-5 text-primary" />
                <h2 className="text-lg font-bold">Pedidos Pendentes</h2>
                <Badge className="bg-yellow-600">{pendingPaymentOrders.length}</Badge>
              </div>
              <ScrollArea className="h-[calc(100vh-380px)]">
                <div className="space-y-2 pr-2">
                  {pendingPaymentOrders.length === 0 && (
                    <Card className="bg-muted-foreground/10 border-muted-foreground/20">
                      <CardContent className="p-6 text-center text-muted-foreground">
                        Nenhum pedido pendente 🎉
                      </CardContent>
                    </Card>
                  )}
                  {pendingPaymentOrders.map(order => {
                    const replyStatus = !order.lastSentAt
                      ? "not_sent"
                      : order.customerReplied
                        ? "replied"
                        : "awaiting";
                    return (
                    <Card key={order.id} className="bg-muted-foreground/5 border-muted-foreground/15 hover:bg-muted-foreground/10 transition-colors">
                      <CardContent className="p-3">
                        <div className="flex items-center justify-between mb-1">
                          <span className="font-bold text-base text-yellow-400">@{order.customer_name}</span>
                          <span className="text-[10px] text-muted-foreground">{formatTime(order.created_at)}</span>
                        </div>
                        <div className="flex items-center justify-between">
                          <div className="flex items-center gap-2">
                            <Badge variant="outline" className="text-[10px]">
                              {stageLabel(order.stage_atendimento || order.stage)}
                            </Badge>
                            <SelfServiceStageBadge
                              eventId={eventId}
                              createdAt={order.created_at}
                              registeredAt={order.registered_at}
                              isPaid={order.is_paid}
                              whatsapp={order.whatsapp}
                            />
                            <span className="text-xs text-muted-foreground">
                              {order.products.length} item(s)
                            </span>
                          </div>
                          <span className="font-bold text-sm text-primary">
                            R$ {order.total.toFixed(2)}
                          </span>
                        </div>

                        {/* Reply status + WhatsApp button */}
                        <div className="flex items-center justify-between mt-2">
                          <div className="flex items-center gap-1.5">
                            {replyStatus === "replied" && (
                              <Badge className="bg-green-600/20 text-green-400 border-green-600/30 text-[10px] gap-1">
                                <CheckCheck className="h-3 w-3" /> Respondeu
                              </Badge>
                            )}
                            {replyStatus === "awaiting" && (
                              <Badge className="bg-orange-600/20 text-orange-400 border-orange-600/30 text-[10px] gap-1">
                                <Send className="h-3 w-3" /> Aguardando resposta
                              </Badge>
                            )}
                            {replyStatus === "not_sent" && (
                              <Badge className="bg-zinc-600/20 text-zinc-400 border-zinc-600/30 text-[10px] gap-1">
                                <MessageSquareX className="h-3 w-3" /> Não contatada
                              </Badge>
                            )}
                          </div>
                          {order.whatsapp && (
                            <Button
                              variant="ghost"
                              size="sm"
                              className="h-7 text-[10px] text-green-400 hover:bg-green-500/20 gap-1 px-2"
                              onClick={() => { setChatOrderless(false); setChatOrder(order); }}
                            >
                              <MessageCircle className="h-3.5 w-3.5" />
                              Ver conversa
                            </Button>
                          )}
                        </div>

                        {order.products.length > 0 && (
                          <p className="text-[10px] text-muted-foreground mt-1 truncate">
                            {order.products.map((p: any) => p.title).join(", ")}
                          </p>
                        )}
                      </CardContent>
                    </Card>
                    );
                  })}
                </div>
              </ScrollArea>
            </div>
          </div>
        </TabsContent>




        <TabsContent value="catalog">
          <div className="space-y-4">
            <Card className="bg-muted-foreground/5 border-muted-foreground/15">
              <CardContent className="p-4">
                <p className="text-sm text-muted-foreground mb-4">
                  Gerencie os produtos do catálogo da live diretamente daqui. Adicione, remova e destaque produtos em tempo real.
                </p>
                <ActiveProductBar eventId={eventId!} eventName={eventName} />
              </CardContent>
            </Card>
          </div>
        </TabsContent>
      </Tabs>
      </div>


      {/* Recado da equipe */}
      <Dialog open={!!teamMessage} onOpenChange={(open) => !open && setTeamMessage(null)}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle className="text-xl">📢 Recado da Equipe</DialogTitle>
          </DialogHeader>
          <p className="text-lg whitespace-pre-wrap leading-relaxed">{teamMessage?.message}</p>
          <Button
            className="w-full h-12 text-base font-bold"
            onClick={() => {
              if (teamMessage?.id) void markAsRead(teamMessage.id);
              setTeamMessage(null);
            }}
          >
            Entendi
          </Button>
        </DialogContent>
      </Dialog>

      {/* WhatsApp Chat Dialog */}
      <Dialog open={!!chatOrder} onOpenChange={(open) => !open && setChatOrder(null)}>
        <DialogContent className="max-w-md h-[600px] p-0 overflow-hidden gap-0 border-0 bg-transparent shadow-2xl">
          {chatOrder?.whatsapp && (
            <WhatsAppChat
              key={chatOrder.id}
              orderless={chatOrderless}
              order={{
                id: chatOrder.id,
                instagramHandle: chatOrder.customer_name,
                whatsapp: chatOrder.whatsapp,
                products: chatOrder.products,
                stage: chatOrder.stage,
              } as any}
              onBack={() => setChatOrder(null)}
            />
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
