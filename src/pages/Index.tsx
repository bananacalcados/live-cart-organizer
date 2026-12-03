import { isWhatsAppLikeMode } from "@/lib/liveModes";
import { useState, useEffect, useMemo, useCallback } from "react";
import { MemberAreaLeadsPanel } from "@/components/events/MemberAreaLeadsPanel";
import { useNavigate, Link } from "react-router-dom";
import { EventLiveCommentsPanel } from "@/components/events/EventLiveCommentsPanel";
import { Header } from "@/components/Header";
import { KanbanBoardDb } from "@/components/KanbanBoardDb";
import { getStagesForMode } from "@/types/order";
import { OrderDialogDb } from "@/components/OrderDialogDb";
import { StatsBar } from "@/components/StatsBar";

import { OrderReportDialog } from "@/components/OrderReportDialog";

import { PrizeEligibleList } from "@/components/PrizeEligibleList";
import { EventPrizeWheelsManager } from "@/components/events/EventPrizeWheelsManager";
import { EventRafflesManager } from "@/components/events/EventRafflesManager";

import { MemberAreaLinkBanner } from "@/components/events/MemberAreaLinkBanner";

import { MetaTemplateCreator } from "@/components/MetaTemplateCreator";
import { ActiveProductBar } from "@/components/events/ActiveProductBar";
import { LiveLinksBar } from "@/components/events/LiveLinksBar";
import { EventTeamDisplay } from "@/components/events/EventTeamSelector";
import { EventStockAlerts } from "@/components/events/EventStockAlerts";
import { EventCartsPanel } from "@/components/events/EventCartsPanel";
import { EventPaymentCardsBar } from "@/components/events/EventPaymentCardsBar";
import { LiveActiveToggleButton } from "@/components/events/LiveActiveToggleButton";
import { EventPaymentNotification } from "@/components/events/EventPaymentNotification";
import { EventSetupWizard } from "@/components/events/EventSetupWizard";
import { EventInnerDashboard } from "@/components/events/EventInnerDashboard";
import { LiveAttendanceCenter } from "@/components/events/LiveAttendanceCenter";
import { EventBulkSendDialog } from "@/components/events/EventBulkSendDialog";
import { EventBulkSendsHistory } from "@/components/events/EventBulkSendsHistory";
import { useEventStore } from "@/stores/eventStore";
import { useCustomerStore } from "@/stores/customerStore";
import { useDbOrderStore } from "@/stores/dbOrderStore";
import { DbOrder } from "@/types/database";
import { OrderStage } from "@/types/order";
import { isOrderMarkedPaid } from "@/lib/orderPaymentStages";
import { fetchDbOrderById } from "@/stores/dbOrderRealtime";
import { Calendar, Search, Trophy, MessageSquare, ShoppingCart, Zap, Settings, UserPlus, Users } from "lucide-react";


import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Switch } from "@/components/ui/switch";
import { toast } from "sonner";
import { cn } from "@/lib/utils";


const Index = () => {
  const navigate = useNavigate();
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingOrder, setEditingOrder] = useState<DbOrder | null>(null);
  const [selectedStage, setSelectedStage] = useState<OrderStage | "all" | "unpaid">("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [wizardOpen, setWizardOpen] = useState(false);
  const [tab, setTab] = useState<string>("kanban");
  const [showDash, setShowDash] = useState(false);
  const [bulkOpen, setBulkOpen] = useState(false);
  // Quadro (kanban) minimizável — nas lives em modo WhatsApp começa minimizado
  // para dar espaço às linhas de etapas de atendimento.
  const [kanbanCollapsed, setKanbanCollapsed] = useState(false);
  
  const { currentEventId, getCurrentEvent, fetchEvents, updateEvent } = useEventStore();
  const { fetchCustomers } = useCustomerStore();
  const { orders, isLoading, fetchOrdersByEvent, checkNoResponseOrders, getUnpaidOrdersCount, subscribeToEventOrders, lockOrderEditing, unlockOrderEditing } = useDbOrderStore();

  const currentEvent = getCurrentEvent();
  const isWhatsAppMode = isWhatsAppLikeMode((currentEvent as any)?.operation_mode);
  // A Central da Live fica DESATIVADA por padrão (não monta, não faz polling).
  // Pode ser reativada manualmente pelo botão e a escolha fica salva no aparelho.
  const [attendanceEnabled, setAttendanceEnabled] = useState<boolean>(() => {
    try {
      return localStorage.getItem("live-attendance-enabled") === "1";
    } catch {
      return false;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem("live-attendance-enabled", attendanceEnabled ? "1" : "0");
    } catch {
      /* ignore */
    }
  }, [attendanceEnabled]);
  // Se a Central estiver desligada, nunca deixar a aba selecionada.
  useEffect(() => {
    if (!attendanceEnabled) setTab((t) => (t === "attendance" ? "kanban" : t));
  }, [attendanceEnabled]);
  // Na Central da Live o dashboard fica recolhido para sobrar espaço ao chat.
  const liveCompact = tab === "attendance" && !showDash;


  // Preferência de quadro minimizado por evento (salva no aparelho).
  useEffect(() => {
    if (!currentEventId) return;
    try {
      const saved = localStorage.getItem(`live-kanban-collapsed:${currentEventId}`);
      setKanbanCollapsed(saved === null ? isWhatsAppMode : saved === "1");
    } catch {
      setKanbanCollapsed(isWhatsAppMode);
    }
  }, [currentEventId, isWhatsAppMode]);

  useEffect(() => {
    if (!currentEventId) return;
    try {
      localStorage.setItem(`live-kanban-collapsed:${currentEventId}`, kanbanCollapsed ? "1" : "0");
    } catch {
      /* ignore */
    }
  }, [currentEventId, kanbanCollapsed]);




  // Fetch events on mount
  useEffect(() => {
    fetchEvents();
    fetchCustomers();
  }, [fetchEvents, fetchCustomers]);

  // Redirect to events page if no event selected
  useEffect(() => {
    if (!currentEventId) {
      navigate("/events");
    }
  }, [currentEventId, navigate]);


  // Fetch orders when event changes
  useEffect(() => {
    if (currentEventId) {
      fetchOrdersByEvent(currentEventId);
    }
  }, [currentEventId, fetchOrdersByEvent]);

  useEffect(() => {
    if (!currentEventId) return;

    const unsubscribe = subscribeToEventOrders(currentEventId);
    return unsubscribe;
  }, [currentEventId, subscribeToEventOrders]);

  // Check for no-response orders every minute
  useEffect(() => {
    const interval = setInterval(() => {
      checkNoResponseOrders();
    }, 60000);

    return () => clearInterval(interval);
  }, [checkNoResponseOrders]);

  const handleNewOrder = () => {
    setEditingOrder(null);
    setDialogOpen(true);
  };

  // Referência estável: evita redesenhar os ~130 cartões a cada atualização da tela.
  const handleEditOrder = useCallback((order: DbOrder) => {
    // Trava atualizações externas do pedido enquanto ele está aberto
    lockOrderEditing(order.id);
    setEditingOrder(order);
    setDialogOpen(true);
  }, [lockOrderEditing]);

  useEffect(() => {
    let active = true;
    const openPending = async (orderId: string) => {
      try {
        const order = await fetchDbOrderById(orderId);
        if (!active || !order) return;
        sessionStorage.removeItem("live-open-order-id");
        useEventStore.getState().setCurrentEvent(order.event_id);
        handleEditOrder(order);
      } catch {
        if (active) toast.error("Não foi possível abrir o pedido pendente");
      }
    };
    const listener = (event: Event) => {
      const orderId = (event as CustomEvent<{ orderId?: string }>).detail?.orderId;
      if (orderId) void openPending(orderId);
    };
    window.addEventListener("live-open-order", listener);
    const pending = sessionStorage.getItem("live-open-order-id");
    if (pending) void openPending(pending);
    return () => { active = false; window.removeEventListener("live-open-order", listener); };
  }, [handleEditOrder]);

  const handleOrderDialogOpenChange = (open: boolean) => {
    if (!open && editingOrder) {
      // Libera e aplica o que chegou enquanto o modal estava aberto
      unlockOrderEditing(editingOrder.id);
    }
    setDialogOpen(open);
  };

  // Filter orders by stage and search
  const filteredOrders = orders.filter((o) => {
    // Stage/unpaid filter
    if (selectedStage === "unpaid") {
      if (isOrderMarkedPaid(o)) return false;
    } else if (selectedStage !== "all") {
      if (o.stage !== selectedStage) return false;
    }
    
    if (!searchQuery.trim()) return true;
    const q = searchQuery.toLowerCase();
    const qDigits = searchQuery.replace(/\D/g, '');
    const instagram = o.customer?.instagram_handle?.toLowerCase() || '';
    const whatsapp = o.customer?.whatsapp?.replace(/\D/g, '') || '';
    return instagram.includes(q) || (qDigits && whatsapp.includes(qDigits));
  });

  const unpaidCount = getUnpaidOrdersCount(currentEventId || undefined);

  if (!currentEventId) {
    return null; // Will redirect
  }

  return (
    <div className="min-h-screen bg-background flex">
      {/* Modal de confirmação de pagamento — isolado por evento */}
      <EventPaymentNotification eventId={currentEventId} />
      {/* Main content */}
      <div className="flex-1 min-w-0 flex flex-col">
        <Header onNewOrder={handleNewOrder} />
        
        {currentEvent && (
          <div className="container py-2">
            <div className="flex items-center justify-between bg-secondary/50 rounded-lg px-4 py-2">
              <div className="flex items-center gap-3">
                <Calendar className="h-4 w-4 text-accent" />
                <span className="font-medium">{currentEvent.name}</span>
                {unpaidCount > 0 && (
                  <span className="text-sm text-stage-awaiting">
                    ({unpaidCount} não pago{unpaidCount !== 1 ? 's' : ''})
                  </span>
                )}
                <EventTeamDisplay eventId={currentEventId} />
                <div 
                  className={`flex items-center gap-2 rounded-full px-4 py-1.5 cursor-pointer transition-colors ${
                    currentEvent.automation_enabled 
                      ? 'bg-green-100 dark:bg-green-900/40 border-2 border-green-500' 
                      : 'bg-muted border-2 border-border'
                  }`}
                  onClick={async () => {
                    const newVal = !currentEvent.automation_enabled;
                    await updateEvent(currentEventId, { automation_enabled: newVal } as any);
                    toast.success(newVal ? 'Modo automatizado ativado!' : 'Modo automatizado desativado');
                  }}
                >
                  <Zap className={`h-5 w-5 ${currentEvent.automation_enabled ? 'text-green-600' : 'text-muted-foreground'}`} />
                  <span className={`text-sm font-bold ${currentEvent.automation_enabled ? 'text-green-700 dark:text-green-400' : 'text-muted-foreground'}`}>
                    {currentEvent.automation_enabled ? '⚡ AUTOMAÇÃO ATIVADA' : 'AUTOMAÇÃO DESATIVADA'}
                  </span>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <LiveActiveToggleButton eventId={currentEventId} />
                <OrderReportDialog orders={orders} eventId={currentEventId} />
                <Button
                  variant="outline"
                  size="sm"
                  className="gap-1"
                  onClick={() => setWizardOpen(true)}
                >
                  <Settings className="h-4 w-4" />
                  Configurar Live
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => navigate("/events")}
                >
                  Trocar Evento
                </Button>
              </div>
            </div>
          </div>
        )}

        {!liveCompact && (
          <div className="container pt-2">
            <StatsBar orders={orders} />
          </div>
        )}

        {!liveCompact && currentEventId && <EventInnerDashboard eventId={currentEventId} />}

        {currentEventId && currentEvent && (
          <>
            <LiveLinksBar eventId={currentEventId} />
            <ActiveProductBar eventId={currentEventId} eventName={currentEvent.name} />
          </>
        )}

        {!liveCompact && (
          <EventPaymentCardsBar
            orders={orders}
            onSelectOrder={handleEditOrder}
            lanes={isWhatsAppMode}
            eventId={currentEventId}
            search={searchQuery}
          />
        )}

        {!liveCompact && currentEventId && (
          <div className="container py-2">
            <EventStockAlerts eventId={currentEventId} />
          </div>
        )}

        <main className={cn("container flex-1", tab === "attendance" ? "py-2" : "py-6")}>
          <Tabs value={tab} onValueChange={setTab} className="w-full">


            <div className={cn("relative w-full", tab === "attendance" ? "mb-2" : "mb-3")}>
              <Search className="absolute left-4 top-1/2 -translate-y-1/2 h-5 w-5 text-muted-foreground" />
              <Input
                placeholder="Buscar por @ ou WhatsApp..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="h-12 pl-12 text-lg font-medium md:text-lg"
              />
            </div>

            <div className={cn("flex flex-wrap items-center gap-2", tab === "attendance" ? "mb-2" : "mb-4")}>

              {tab === "attendance" && (
                <Button
                  variant="outline"
                  size="sm"
                  className="h-8 text-xs"
                  onClick={() => setShowDash((v) => !v)}
                >
                  {showDash ? "Ocultar dashboard" : "Mostrar dashboard"}
                </Button>
              )}
              {(tab === "kanban" || tab === "attendance" || tab === "bulk") && currentEventId && (
                <Button
                  variant="secondary"
                  size="sm"
                  className="h-8 gap-1 text-xs"
                  onClick={() => setBulkOpen(true)}
                >
                  <Users className="h-3.5 w-3.5" />
                  Envio em massa
                </Button>
              )}
              {isWhatsAppMode && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-8 text-xs text-muted-foreground"
                  onClick={() => setAttendanceEnabled((v) => !v)}
                >
                  {attendanceEnabled ? "Desligar Central da Live" : "Ligar Central da Live"}
                </Button>
              )}
              <TabsList className="ml-auto">

                {isWhatsAppMode && attendanceEnabled && (
                  <TabsTrigger value="attendance" className="gap-1">
                    <MessageSquare className="h-3 w-3" />
                    Central da Live
                  </TabsTrigger>
                )}

                <TabsTrigger value="kanban">Pedidos</TabsTrigger>
                <TabsTrigger value="bulk" className="gap-1">
                  <Users className="h-3 w-3" />
                  Envios em massa
                </TabsTrigger>

                <TabsTrigger value="prizes" className="gap-1">
                  <Trophy className="h-3 w-3" />
                  Roleta
                </TabsTrigger>
                <TabsTrigger value="meta-templates" className="gap-1">
                  <MessageSquare className="h-3 w-3" />
                  Templates API
                </TabsTrigger>
                {currentEvent?.catalog_lead_page_id && (
                  <TabsTrigger value="carts" className="gap-1">
                    <ShoppingCart className="h-3 w-3" />
                    Carrinhos
                  </TabsTrigger>
                )}
                <TabsTrigger value="member-leads" className="gap-1">
                  <UserPlus className="h-3 w-3" />
                  Leads Área de Membros
                </TabsTrigger>
              </TabsList>


            </div>

            {isWhatsAppMode && attendanceEnabled && currentEventId && (
              <TabsContent value="attendance" className="-mx-4 md:-mx-6">
                <LiveAttendanceCenter
                  eventId={currentEventId}
                  event={currentEvent}
                  orders={filteredOrders}
                  stages={getStagesForMode((currentEvent as any)?.operation_mode)}
                  onEditOrder={handleEditOrder}
                />
              </TabsContent>
            )}

            <TabsContent value="kanban">

              
              
              <div className="flex justify-end pb-2">
                <Button
                  variant="outline"
                  size="sm"
                  className="h-8 gap-1.5 text-xs"
                  onClick={() => setKanbanCollapsed((v) => !v)}
                >
                  {kanbanCollapsed ? "Mostrar quadro de pedidos" : "Minimizar quadro de pedidos"}
                </Button>
              </div>

              {isLoading ? (
                <div className="text-center py-12 text-muted-foreground">
                  Carregando pedidos...
                </div>
              ) : kanbanCollapsed ? null : (
                <div className="overflow-x-auto">
                  <KanbanBoardDb orders={filteredOrders} onEditOrder={handleEditOrder} stages={getStagesForMode((currentEvent as any)?.operation_mode)} />
                </div>
              )}
            </TabsContent>

            <TabsContent value="bulk">
              {currentEventId && (
                <EventBulkSendsHistory eventId={currentEventId} onNew={() => setBulkOpen(true)} />
              )}
            </TabsContent>

            <TabsContent value="prizes" className="space-y-6">
              <MemberAreaLinkBanner event={currentEvent} />
              <Tabs defaultValue="wheel" className="space-y-4">
                <TabsList>
                  <TabsTrigger value="wheel">Roleta</TabsTrigger>
                  <TabsTrigger value="raffle">Sorteios</TabsTrigger>
                </TabsList>
                <TabsContent value="wheel" className="space-y-6">
                  <EventPrizeWheelsManager eventId={currentEventId} />
                  <PrizeEligibleList eventId={currentEventId} />
                </TabsContent>
                <TabsContent value="raffle">
                  <EventRafflesManager eventId={currentEventId} />
                </TabsContent>
              </Tabs>
            </TabsContent>



            <TabsContent value="meta-templates">
              <MetaTemplateCreator />
            </TabsContent>

            {currentEvent?.catalog_lead_page_id && (
              <TabsContent value="carts">
                <EventCartsPanel catalogLeadPageId={currentEvent.catalog_lead_page_id} />
              </TabsContent>
            )}

            <TabsContent value="member-leads">
              <MemberAreaLeadsPanel eventId={currentEventId} />
            </TabsContent>
          </Tabs>

        </main>

        {currentEventId && (
        <EventBulkSendDialog
          open={bulkOpen}
          onOpenChange={setBulkOpen}
          eventId={currentEventId}
          orders={orders}
          stages={getStagesForMode((currentEvent as any)?.operation_mode)}
          initialStage={selectedStage !== "all" && selectedStage !== "unpaid" ? selectedStage : null}
          onQueued={() => setTab("bulk")}
        />
      )}
      <OrderDialogDb
          open={dialogOpen}
          onOpenChange={handleOrderDialogOpenChange}
          editingOrder={editingOrder}
          eventId={currentEventId}
        />
      </div>

      {/* Fixed WhatsApp Chat Panel - Right Side (oculto na Central da Live, que já tem coluna própria) */}
      {tab !== "attendance" && (
        <div className="hidden xl:flex w-[420px] flex-shrink-0 h-screen sticky top-0">
          <EventLiveCommentsPanel eventId={currentEventId} />
        </div>
      )}

      <EventSetupWizard
        event={currentEvent as any}
        open={wizardOpen}
        onOpenChange={setWizardOpen}
        onCompleted={() => {
          setWizardOpen(false);
          fetchEvents();
        }}
      />
    </div>
  );
};

export default Index;
