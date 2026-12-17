import { useState, useEffect, useCallback, useRef, memo } from "react";
import { StockExceptionBadge } from "@/components/events/StockExceptionBadge";
import { erpOnlyItems } from "@/lib/liveProductSource";
import { registrationByOrder, eventInfoById, latestRegistrationByCustomer, successAttemptBySale, liveIncomingByPhone, expeditionBySuffix } from "@/lib/orderCardBatches";
import { Instagram, Phone, Package, Trash2, Edit2, MessageCircle, MessagesSquare, Gift, Truck, Percent, DollarSign, Wallet, ClipboardCopy, ExternalLink, UserCheck, ShoppingBag, Loader2, AlertTriangle, Store, CreditCard, CheckCircle2, Pencil, Bot, Bike, MapPin, Check } from "lucide-react";
import { DbOrder } from "@/types/database";
import { STAGES, getMissingFields } from "@/types/order";
import { useDbOrderStore } from "@/stores/dbOrderStore";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { formatDistanceToNow, format } from "date-fns";
import { ptBR } from "date-fns/locale";
import { SendWhatsAppDialog } from "./SendWhatsAppDialog";
import { WhatsAppChatDialog } from "./WhatsAppChatDialog";
import { InstagramDMChat } from "./events/InstagramDMChat";
import { OrderTagsBar } from "./events/OrderTagsBar";
import { useOpenAddIntent } from "@/lib/liveCodeOrder";

function NovoAddBadge({ eventId, orderId }: { eventId: string; orderId: string }) {
  const has = useOpenAddIntent(eventId, orderId);
  if (!has) return null;
  return <span className="mb-1 inline-block rounded bg-fuchsia-500/20 px-1.5 py-0.5 text-[10px] font-extrabold uppercase text-fuchsia-700 dark:text-fuchsia-300">Novo ADD</span>;
}
import { StorePickupWizard } from "./events/StorePickupWizard";


import { SendToPOSDialog } from "./SendToPOSDialog";
import { CustomerFichaDialog } from "./CustomerFichaDialog";
import { GatewayPaymentLookupButton } from "./GatewayPaymentLookupButton";
import { OrderFullViewDialog } from "./OrderFullViewDialog";
import { MarkOrderPaidDialog } from "./MarkOrderPaidDialog";
import { CustomerPrizeBadges } from "./prizes/CustomerPrizes";
import { PayOnDeliveryDialog } from "./PayOnDeliveryDialog";
import { useWhatsAppNumberStore } from "@/stores/whatsappNumberStore";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";


import { Order } from "@/types/order";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { Link2Off, RefreshCw, Trash, Radio, Shuffle } from "lucide-react";
import { useEventStore } from "@/stores/eventStore";
import { SelfServiceStageBadge } from "@/components/events/SelfServiceStageBadge";
import { getOrderDeletionBlock } from "@/lib/liveOrderDeletion";

interface OrderCardDbProps {
  order: DbOrder;
  onEdit: (order: DbOrder) => void;
  onDelete: (orderId: string) => Promise<boolean>;
  isDragging?: boolean;
}

// Convert DbOrder to Order for dialog compatibility
const dbOrderToOrder = (dbOrder: DbOrder): Order => {
  const instagramHandle = dbOrder.customer?.instagram_handle?.trim()
    ? (dbOrder.customer.instagram_handle.startsWith('@') ? dbOrder.customer.instagram_handle : `@${dbOrder.customer.instagram_handle}`)
    : '';

  return {
    id: dbOrder.id,
    instagramHandle,
    whatsapp: dbOrder.customer?.whatsapp,
    cartLink: dbOrder.cart_link,
    products: dbOrder.products,
    stage: dbOrder.stage as Order['stage'],
    notes: dbOrder.notes,
    createdAt: new Date(dbOrder.created_at),
    updatedAt: new Date(dbOrder.updated_at),
    hasUnreadMessages: dbOrder.has_unread_messages,
    lastCustomerMessageAt: dbOrder.last_customer_message_at ? new Date(dbOrder.last_customer_message_at) : undefined,
    lastSentMessageAt: dbOrder.last_sent_message_at ? new Date(dbOrder.last_sent_message_at) : undefined,
  };
};

function OrderCardDbComponent({ order, onEdit, onDelete, isDragging }: OrderCardDbProps) {
  const [showWhatsAppDialog, setShowWhatsAppDialog] = useState(false);
  const [showChatDialog, setShowChatDialog] = useState(false);
  const [showIgChatDialog, setShowIgChatDialog] = useState(false);
  const [showPOSDialog, setShowPOSDialog] = useState(false);
  const [showFichaDialog, setShowFichaDialog] = useState(false);
  const [showFullViewDialog, setShowFullViewDialog] = useState(false);
  const [showMarkPaidDialog, setShowMarkPaidDialog] = useState(false);
  const [showPayOnDeliveryDialog, setShowPayOnDeliveryDialog] = useState(false);
  const [showPickupWizard, setShowPickupWizard] = useState(false);


  const [hasRegistration, setHasRegistration] = useState(false);
  const [hasShopifyOrder, setHasShopifyOrder] = useState<boolean | null>(null);
  const [shopifyOrderName, setShopifyOrderName] = useState<string | null>(null);
  const [isCreatingShopifyOrder, setIsCreatingShopifyOrder] = useState(false);
  const [isPhysicalEvent, setIsPhysicalEvent] = useState(false);
  const [isManualRoutingEvent, setIsManualRoutingEvent] = useState(false);
  const [showUnlinkDialog, setShowUnlinkDialog] = useState(false);
  const [showDeleteDialog, setShowDeleteDialog] = useState(false);
  const [showDeleteOrderDialog, setShowDeleteOrderDialog] = useState(false);
  const [deleteBlock, setDeleteBlock] = useState<string | null>(null);
  const [checkingDelete, setCheckingDelete] = useState(false);
  const [showUndoPaidDialog, setShowUndoPaidDialog] = useState(false);
  const [undoingPaid, setUndoingPaid] = useState(false);
  const [showUpdateDialog, setShowUpdateDialog] = useState(false);
  const [showShopifyActionsDialog, setShowShopifyActionsDialog] = useState(false);
  const [exchangeReason, setExchangeReason] = useState("Troca de produto/tamanho");
  const [isConfirming, setIsConfirming] = useState(false);
  const [liveMessages, setLiveMessages] = useState<string[]>([]);
  const [togglingFreeShipping, setTogglingFreeShipping] = useState(false);
  const [togglingSedex, setTogglingSedex] = useState(false);

  const [togglingAiPause, setTogglingAiPause] = useState(false);
  const [sendingTemplate, setSendingTemplate] = useState(false);
  const [sendingIgDm, setSendingIgDm] = useState(false);

  const [sendingViaInstance, setSendingViaInstance] = useState(false);
  const [sendingWaInitial, setSendingWaInitial] = useState(false);
  const orderEvent = useEventStore((st) => st.events.find((ev) => ev.id === order.event_id));
  const waInitialReady =
    Boolean((orderEvent as any)?.wa_initial_enabled) &&
    Array.isArray((orderEvent as any)?.wa_initial_variants) &&
    ((orderEvent as any).wa_initial_variants as any[]).length > 0;
  const { numbers: waNumbers, fetchNumbers: fetchWaNumbers } = useWhatsAppNumberStore();
  const nonApiNumbers = waNumbers.filter(
    (n) => n.is_active && ['uazapi', 'wasender', 'zapi'].includes(String(n.provider || '')),
  );
  // Fallback da forma de pagamento via pos_checkout_attempts (PIX vs Cartão)
  // quando o pedido não tem payment_method_label preenchido.
  const [checkoutMethod, setCheckoutMethod] = useState<string | null>(null);
  const [checkoutInstallments, setCheckoutInstallments] = useState<number | null>(null);
  // Progresso do link de checkout: -1 = ainda não calculado, 0 = aguardando abertura,
  // 1 = Identificação, 2 = Entrega, 3 = Pagamento. Quando pago, deixamos de exibir.
  const [linkStep, setLinkStep] = useState<number>(-1);
  const { moveOrder: storeMove, updateOrder } = useDbOrderStore();

  // Calcula em que etapa do link de checkout o cliente parou (com base no que ele
  // já preencheu na ficha) e se o link chegou a ser aberto.
  const linkStepLoadedRef = useRef(false);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const reg = await registrationByOrder.load(order.id, linkStepLoadedRef.current);
        linkStepLoadedRef.current = true;
        if (cancelled) return;

        const notPlaceholder = (v?: string | null, ph?: string) =>
          !!(v && v.trim() && (!ph || v.trim().toUpperCase() !== ph.toUpperCase()));

        const hasIdentification = !!reg && notPlaceholder(reg.full_name) && notPlaceholder(reg.cpf) && notPlaceholder(reg.whatsapp);
        const hasAddress = !!reg
          && notPlaceholder(reg.cep) && reg.cep?.replace(/\D/g, "") !== "00000000"
          && notPlaceholder(reg.address, "Pendente")
          && notPlaceholder(reg.city, "Pendente")
          && notPlaceholder(reg.state);

        let step = 0;
        if (hasAddress) step = 3;
        else if (hasIdentification) step = 2;
        else if (order.checkout_started_at) step = 1;
        else step = 0;

        setLinkStep(step);
      } catch {
        if (!cancelled) setLinkStep(-1);
      }
    })();
    return () => { cancelled = true; };
  }, [order.id, order.checkout_started_at]);

  const persistShopifyVerification = useCallback((verified: boolean, orderName: string | null) => {
    if (!order.event_id) return;

    try {
      const storageKey = `shopify-verify-${order.event_id}`;
      const cached = JSON.parse(sessionStorage.getItem(storageKey) || '[]');
      const next = Array.isArray(cached)
        ? cached.filter((entry: any) => entry?.orderId !== order.id)
        : [];

      next.push({
        orderId: order.id,
        hasShopify: verified,
        shopifyOrderName: orderName || undefined,
      });

      sessionStorage.setItem(storageKey, JSON.stringify(next));
    } catch (error) {
      console.warn('Erro ao persistir verificação Shopify em cache:', error);
    }
  }, [order.event_id, order.id]);

  // Detect if order belongs to a physical-store event (auto-routes to POS; should NOT create Shopify order)
  useEffect(() => {
    if (!order.event_id) { setIsPhysicalEvent(false); setIsManualRoutingEvent(false); return; }
    let cancelled = false;
    (async () => {
      const data = await eventInfoById.load(order.event_id);
      if (cancelled) return;
      const manual = !!(data as any)?.manual_pos_routing;
      const physical = manual || (!!(data?.default_store_id) && (data?.channel ?? 'site') !== 'site');
      setIsManualRoutingEvent(manual);
      setIsPhysicalEvent(physical);
    })();
    return () => { cancelled = true; };
  }, [order.event_id]);

  const applyShopifyVerification = useCallback((verified: boolean, orderName: string | null) => {
    setHasShopifyOrder(verified);
    setShopifyOrderName(orderName);
    persistShopifyVerification(verified, orderName);
  }, [persistShopifyVerification]);

  const refreshShopifyStatus = useCallback(async () => {
    if (!order.customer_id) return;

    // Check if shopify_order_name is already persisted on the order itself
    if ((order as any).shopify_order_name) {
      applyShopifyVerification(true, (order as any).shopify_order_name);
      return;
    }

    const data = await latestRegistrationByCustomer.load(order.customer_id);

    setHasRegistration(!!data);

    if (data?.shopify_draft_order_id) {
      applyShopifyVerification(true, data.shopify_draft_order_name || null);
      return;
    }

    if (order.is_paid || order.paid_externally) {
      const phone = order.customer?.whatsapp?.replace(/\D/g, "") || "";

      if (phone.length >= 8) {
        const phoneSuffix = phone.slice(-8);
        const expeditions = await expeditionBySuffix.load(phoneSuffix);

        if (expeditions && expeditions.length > 0) {
          applyShopifyVerification(true, expeditions[0].shopify_order_name || null);
          return;
        }
      }

      for (let i = 0; i < sessionStorage.length; i++) {
        const key = sessionStorage.key(i);
        if (key?.startsWith('shopify-verify-')) {
          try {
            const results = JSON.parse(sessionStorage.getItem(key) || '[]');
            const match = results.find((r: any) => r.orderId === order.id);
            if (match) {
              setHasShopifyOrder(!!match.hasShopify);
              setShopifyOrderName(match.shopifyOrderName || null);
              return;
            }
          } catch {}
        }
      }

      applyShopifyVerification(false, null);
      return;
    }

    setHasShopifyOrder(null);
    setShopifyOrderName(null);
  }, [applyShopifyVerification, order.customer?.whatsapp, order.customer_id, order.id, order.is_paid, order.paid_externally]);

  useEffect(() => {
    void refreshShopifyStatus();
  }, [refreshShopifyStatus]);

  useEffect(() => {
    const handleShopifyOrderCreated = (event: Event) => {
      const customEvent = event as CustomEvent<{ orderId?: string; shopifyOrderName?: string | null }>;
      if (customEvent.detail?.orderId !== order.id) return;
      applyShopifyVerification(true, customEvent.detail?.shopifyOrderName || null);
      window.setTimeout(() => {
        void refreshShopifyStatus();
      }, 1500);
    };

    window.addEventListener('shopify-order-created', handleShopifyOrderCreated as EventListener);
    return () => {
      window.removeEventListener('shopify-order-created', handleShopifyOrderCreated as EventListener);
    };
  }, [applyShopifyVerification, order.id, refreshShopifyStatus]);

  // Fetch live messages the customer sent (for awaiting_confirmation display)
  useEffect(() => {
    if (order.stage !== 'awaiting_confirmation' && order.stage !== 'incomplete_order') return;
    if (!order.customer?.whatsapp) return;
    const phone = order.customer.whatsapp.replace(/\D/g, '');
    if (!phone) return;
    const fetchMessages = async () => {
      const data = await liveIncomingByPhone.load(phone);
      if (data) setLiveMessages(data.map(m => m.message).filter(Boolean));
    };
    fetchMessages();
  }, [order.stage, order.customer?.whatsapp]);

  // Fallback: descobre PIX vs Cartão (e parcelas) a partir da tentativa de
  // checkout bem-sucedida, quando o pedido pago não tem o método identificado.
  useEffect(() => {
    const isPaid = order.is_paid || order.paid_externally;
    const lbl = (order.payment_method_label || '').toLowerCase();
    const labelHasMethod = lbl.includes('pix') || lbl.includes('cart') || lbl.includes('crédito')
      || lbl.includes('credito') || lbl.includes('débito') || lbl.includes('debito');
    // Roda o fallback sempre que o método (PIX/Cartão) não puder ser extraído da label,
    // mesmo que exista uma label só com o nome do gateway (ex.: "Mercado Pago").
    if (!isPaid || labelHasMethod) {
      setCheckoutMethod(null);
      setCheckoutInstallments(null);
      return;
    }

    let cancelled = false;
    (async () => {
      const data = await successAttemptBySale.load(order.id);
      if (cancelled || !data) return;
      setCheckoutMethod(data.payment_method || null);
      const meta = (data.metadata as Record<string, unknown> | null) || {};
      const inst = Number(meta.installments ?? meta.installment ?? 0);
      setCheckoutInstallments(Number.isFinite(inst) && inst > 0 ? inst : null);
    })();
    return () => { cancelled = true; };
  }, [order.id, order.is_paid, order.paid_externally, order.payment_method_label]);



  const handleConfirmOrder = async (e: React.MouseEvent) => {
    e.stopPropagation();
    setIsConfirming(true);
    try {
      // 1. Generate payment link
      const paymentLink = `https://checkout.bananacalcados.com.br/checkout/order/${order.id}`;

      // Save link to order
      await supabase.from('orders').update({ cart_link: paymentLink }).eq('id', order.id);

      // 2. Move to "Novo Pedido"
      await storeMove(order.id, 'new');

      // 3. Fetch event's whatsapp_number_id to resolve the store (loja)
      let loja = 'centro';
      let whatsappNumberId = '';
      
      let automationEnabled = false;
      if (order.event_id) {
        const { data: eventData } = await supabase
          .from('events')
          .select('whatsapp_number_id, automation_enabled')
          .eq('id', order.event_id)
          .single();
        
        automationEnabled = eventData?.automation_enabled === true;
        
        if (eventData?.whatsapp_number_id) {
          whatsappNumberId = eventData.whatsapp_number_id;
          const { data: whatsappData } = await supabase
            .from('whatsapp_numbers_safe')
            .select('id, label, phone_display')
            .eq('id', eventData.whatsapp_number_id)
            .single();
          
          if (whatsappData) {
            // Determine loja based on label
            const labelLower = (whatsappData.label || '').toLowerCase();
            if (labelLower.includes('pérola') || labelLower.includes('perola')) {
              loja = 'perola';
            } else {
              loja = 'centro';
            }
          }
        }
      }

      // 4. Build webhook payload
      const firstProduct = order.products[0];
      const variantParts = firstProduct?.variant?.split('/').map(s => s.trim()) || [];
      const tamanho = variantParts[0] || '';
      const cor = variantParts.length > 1 ? variantParts[1] : '';

      const payload = {
        pedido_id: order.id,
        cliente_nome: order.customer?.instagram_handle || '',
        cliente_telefone: (() => {
          const raw = order.customer?.whatsapp || '';
          const digits = raw.replace(/\D/g, '');
          return digits.startsWith('55') ? digits : '55' + digits;
        })(),
        produto: order.products.map(p => `${p.quantity}x ${p.title}`).join(', '),
        tamanho,
        cor,
        valor_total: finalValue,
        link_pagamento: paymentLink,
        loja,
        automation_enabled: automationEnabled,
        customer_id: order.customer_id || '',
        instagram_handle: order.customer?.instagram_handle || '',
      };

      console.log('🚀 [WEBHOOK] Disparando para pedido:', order.id, 'automationEnabled:', automationEnabled);

      if (automationEnabled) {
        // O início da Livete já é disparado pelo move para "new".
        console.log('🤖 [LIVETE] Start handled by moveOrder for', order.id);
      } else {
        // Fallback: send to VPS webhook (legacy) via secure edge function
        // so Z-API credentials are never read in the browser.
        try {
          const webhookUrl = import.meta.env.VITE_AGENTE2_NOVO_PEDIDO || 'https://api.bananacalcados.com.br/webhook/novo-pedido';
          await supabase.functions.invoke('legacy-order-webhook', {
            body: { payload, whatsapp_number_id: whatsappNumberId, webhook_url: webhookUrl },
          });
        } catch (webhookErr) {
          console.error('🚀 [WEBHOOK] Falha ao despachar webhook legado:', webhookErr);
        }
      }

      toast.success('Pedido confirmado! Link de pagamento gerado e enviado ao Agente.');
    } catch {
      toast.error('Erro ao confirmar pedido');
    } finally {
      setIsConfirming(false);
    }
  };

  const handleCreateShopifyOrder = async (e: React.MouseEvent) => {
    e.stopPropagation();
    const erpOnly = erpOnlyItems((order.products || []) as any[]);
    if (erpOnly.length) {
      // Produto só do ERP fica só no PDV: nunca vira item avulso na Shopify.
      toast.warning(`${erpOnly.length} item(ns) só do ERP (${erpOnly.map((p: any) => p.title).join(", ")}) não vão para a Shopify. Esse pedido segue só pelo PDV.`);
      return;
    }
    setIsCreatingShopifyOrder(true);
    try {
      const { data, error } = await supabase.functions.invoke("shopify-create-order", {
        body: { orderId: order.id },
      });
      if (error) throw error;
      if (data?.error) throw new Error(data.error);

      const createdOrderName = data?.shopifyOrderName || null;
      applyShopifyVerification(true, createdOrderName);
      toast.success(`Pedido criado na Shopify! ${createdOrderName || ""}`);

      // Auto-move to "Aguardando Envio" and set delivery_method
      await storeMove(order.id, 'awaiting_shipping');
      await supabase.from('orders').update({ delivery_method: 'shipping' }).eq('id', order.id);

      window.dispatchEvent(new CustomEvent('shopify-order-created', {
        detail: { orderId: order.id, shopifyOrderName: createdOrderName }
      }));

      window.setTimeout(() => {
        void refreshShopifyStatus();
      }, 1500);
    } catch (error) {
      const msg = error instanceof Error ? error.message : "Erro ao criar pedido";
      toast.error(msg);
    } finally {
      setIsCreatingShopifyOrder(false);
    }
  };

  const performUnlinkShopify = async () => {
    try {
      const { data, error } = await supabase.functions.invoke("shopify-delete-event-order", {
        body: { orderId: order.id, mode: "unlink" },
      });
      if (error) throw error;
      if (data?.error) throw new Error(data.error);
      setHasShopifyOrder(null);
      setShopifyOrderName(null);
      sessionStorage.removeItem(`shopify-verify-${order.event_id}`);
      toast.success("Pedido desvinculado da Shopify");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Erro ao desvincular");
    }
  };

  const performDeleteShopify = async () => {
    try {
      const { data, error } = await supabase.functions.invoke("shopify-delete-event-order", {
        body: { orderId: order.id, mode: "delete" },
      });
      if (error) throw error;
      if (data?.error) throw new Error(data.error);
      setHasShopifyOrder(null);
      setShopifyOrderName(null);
      sessionStorage.removeItem(`shopify-verify-${order.event_id}`);
      toast.success("Pedido apagado da Shopify");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Erro ao apagar pedido");
    }
  };

  const performUpdateShopify = async (reason: string) => {
    setIsCreatingShopifyOrder(true);
    try {
      const { data, error } = await supabase.functions.invoke("shopify-update-event-order", {
        body: { orderId: order.id, reason },
      });
      if (error) throw error;
      if (data?.error) throw new Error(data.error);
      const newName = data?.current?.shopifyOrderName || null;
      applyShopifyVerification(true, newName);
      toast.success(`Troca registrada! Novo pedido: ${newName || ""}`);
      window.dispatchEvent(new CustomEvent('shopify-order-created', {
        detail: { orderId: order.id, shopifyOrderName: newName }
      }));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Erro ao registrar troca");
    } finally {
      setIsCreatingShopifyOrder(false);
    }
  };

  const handleMototaxi = async (e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      await storeMove(order.id, 'awaiting_mototaxi');
      await supabase.from('orders').update({ delivery_method: 'mototaxi' }).eq('id', order.id);
      toast.success('Pedido movido para Aguardando Mototaxista');
    } catch {
      toast.error('Erro ao mover pedido');
    }
  };

  const requestDeleteOrder = async () => {
    if (checkingDelete) return;
    setCheckingDelete(true);
    try {
      setDeleteBlock(await getOrderDeletionBlock(order.id));
      setShowDeleteOrderDialog(true);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Não foi possível verificar a cobrança");
    } finally {
      setCheckingDelete(false);
    }
  };

  const handlePickup = (e: React.MouseEvent) => {
    e.stopPropagation();
    setShowPickupWizard(true);
  };


  const handleMarkDelivered = async (e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      await storeMove(order.id, 'completed');
      toast.success('Pedido concluído!');
      // Send WhatsApp notification
      const phone = order.customer?.whatsapp?.replace(/\D/g, '') || '';
      if (phone) {
        const msg = order.stage === 'awaiting_pickup'
          ? `Olá ${order.customer?.instagram_handle || ''}! ✅ Seu pedido foi retirado com sucesso. Obrigado pela preferência! 🎉`
          : `Olá ${order.customer?.instagram_handle || ''}! ✅ Seu pedido foi entregue com sucesso. Obrigado pela preferência! 🎉`;
        try {
          await supabase.functions.invoke('zapi-send-message', {
            body: { phone, message: msg },
          });
        } catch (whatsErr) {
          console.error('Erro ao enviar WhatsApp de conclusão:', whatsErr);
        }
      }
    } catch {
      toast.error('Erro ao concluir pedido');
    }
  };
  
  const stage = STAGES.find((s) => s.id === order.stage);
  const totalValue = order.products.reduce(
    (sum, p) => sum + p.price * p.quantity,
    0
  );
  const totalItems = order.products.reduce((sum, p) => sum + p.quantity, 0);

  const hasUnread = order.has_unread_messages;
  
  // Missing fields for incomplete orders
  const missingFields = getMissingFields(order);
  const isIncomplete = missingFields.length > 0;

  // Auto-promote: if order is incomplete_order but all fields are filled, move to awaiting_confirmation
  useEffect(() => {
    if (order.stage === 'incomplete_order' && !isIncomplete) {
      storeMove(order.id, 'awaiting_confirmation');
    }
  }, [order.stage, isIncomplete, order.id, storeMove]);

  // Calculate discount
  const discountAmount = order.discount_type && order.discount_value
    ? order.discount_type === 'percentage'
      ? totalValue * (order.discount_value / 100)
      : order.discount_value
    : 0;
  
  const orderShippingCost = order.free_shipping ? 0 : Number(order.shipping_cost || 0);
  const finalValue = Math.max(0, totalValue - discountAmount + orderShippingCost);

  // Convert for dialogs
  const orderForDialog = dbOrderToOrder(order);

  return (
    <div
      className={`order-card relative ${isDragging ? "dragging" : ""} ${
        hasUnread ? "ring-2 ring-emerald-500 bg-emerald-500/10" : ""
      }`}
    >
      {hasUnread && (
        <span className="absolute -top-2 left-3 z-10 rounded-full bg-emerald-500 px-2 py-0.5 text-[10px] font-black uppercase tracking-wide text-white shadow">
          Não lida
        </span>
      )}

      <div className="flex items-start justify-between gap-2 mb-3">
        <div className="flex items-center gap-2">
          <div className="flex h-8 w-8 items-center justify-center rounded-full bg-primary">
            <Instagram className="h-4 w-4 text-primary-foreground" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={(e) => { e.stopPropagation(); setShowFichaDialog(true); }}
                className="font-semibold text-foreground text-sm hover:text-primary hover:underline text-left"
                title="Abrir ficha do cliente"
              >
                {order.customer?.instagram_handle}
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Etiquetas do pedido (reutilizáveis entre lives) */}
      <NovoAddBadge eventId={order.event_id} orderId={order.id} />
      <OrderTagsBar orderId={order.id} />

      {/* AI Paused indicator */}

      {order.ai_paused && (
        <div className="flex items-center gap-1.5 mb-2 px-2 py-1 bg-destructive/10 border border-destructive/30 rounded-md">
          <Bot className="h-3 w-3 text-destructive" />
          <span className="text-[10px] font-medium text-destructive">IA Pausada</span>
        </div>
      )}

      {/* Missing fields badges for incomplete orders */}
      {order.stage === 'incomplete_order' && missingFields.length > 0 && (
        <div className="flex flex-wrap gap-1 mb-2">
          {missingFields.map((field) => (
            <Badge key={field} variant="outline" className="text-[10px] bg-stage-incomplete/10 text-stage-incomplete border-stage-incomplete/40">
              ⚠️ {field}
            </Badge>
          ))}
        </div>
      )}

      {/* Badges for Registration, Paid Externally, Gift, Free Shipping, Discount */}
      <div className="flex flex-wrap gap-1 mb-3">
        <SelfServiceStageBadge
          eventId={order.event_id}
          createdAt={order.created_at}
          registeredAt={(order as any).registered_at}
          isPaid={!!order.is_paid || !!order.paid_externally}
          whatsapp={order.customer?.whatsapp}
        />
        {(order as any).origin === "catalog" && (
          <Badge variant="outline" className="text-[10px] bg-primary/10 text-primary border-primary/40">🛍️ Catálogo</Badge>
        )}
        {/* Status do link de checkout — só exibe enquanto o pedido não está pago */}
        {!order.is_paid && !order.paid_externally && linkStep >= 0 && (
          linkStep === 0 ? (
            <Badge variant="outline" className="text-[10px] bg-muted/60 text-muted-foreground border-border">
              ⏳ Aguard. abertura
            </Badge>
          ) : (
            <>
              <Badge variant="secondary" className="text-[10px] bg-stage-contacted/20 text-stage-contacted border-stage-contacted/40">
                🔗 Link aberto
              </Badge>
              <Badge variant="outline" className="text-[10px] bg-primary/10 text-primary border-primary/40">
                {linkStep === 1 ? "Etapa 1/3 · Identificação"
                  : linkStep === 2 ? "Etapa 2/3 · Entrega"
                  : "Etapa 3/3 · Pagamento"}
              </Badge>
            </>
          )
        )}
        {(order.is_paid || order.paid_externally) && hasShopifyOrder === true && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setShowShopifyActionsDialog(true);
            }}
            className="inline-flex"
          >
            <Badge
              variant="secondary"
              className="text-[10px] bg-stage-paid/20 text-stage-paid border-stage-paid/30 cursor-pointer hover:bg-stage-paid/30 inline-flex items-center"
            >
              <ShoppingBag className="h-3 w-3 mr-1" />
              {shopifyOrderName ? `Shopify ${shopifyOrderName}` : 'Na Shopify'}
            </Badge>
          </button>
        )}
        {(order as any).paid_on_site ? (
          <Badge variant="secondary" className="text-[10px] bg-stage-paid/20 text-stage-paid border-stage-paid/30">
            <ShoppingBag className="h-3 w-3 mr-1" />
            Comprou no site (sem expedição)
          </Badge>
        ) : order.paid_externally && (
          <Badge variant="secondary" className="text-[10px] bg-primary/20 text-primary border-primary/30">
            <Wallet className="h-3 w-3 mr-1" />
            Pago Externo
          </Badge>
        )}



        {order.has_gift && (
          <Badge variant="secondary" className="text-[10px] bg-accent/20 text-accent border-accent/30">
            <Gift className="h-3 w-3 mr-1" />
            Brinde{order.gift_description ? `: ${order.gift_description}` : ""}
          </Badge>
        )}
        {(order as any).is_sedex && (
          <Badge variant="secondary" className="text-[10px] bg-destructive/15 text-destructive border-destructive/40 font-bold">
            <Truck className="h-3 w-3 mr-1" />
            SEDEX
          </Badge>
        )}
        <CustomerPrizeBadges phone={order.customer?.whatsapp} />

        {order.free_shipping && (
          <Badge variant="secondary" className="text-[10px] bg-stage-paid/20 text-stage-paid border-stage-paid/30">
            <Truck className="h-3 w-3 mr-1" />
            Frete Grátis
          </Badge>
        )}
        {order.discount_value && order.discount_value > 0 && (
          <Badge variant="secondary" className="text-[10px] bg-stage-contacted/20 text-stage-contacted border-stage-contacted/30">
            {order.discount_type === 'percentage' ? (
              <>
                <Percent className="h-3 w-3 mr-1" />
                {order.discount_value}% off
              </>
            ) : (
              <>
                <DollarSign className="h-3 w-3 mr-1" />
                R${order.discount_value.toFixed(0)} off
              </>
            )}
          </Badge>
        )}
      </div>

      {/* Toggle Frete Grátis */}
      {!order.is_paid && !order.paid_externally && (
        <div className="mb-3">
          <Button
            variant={order.free_shipping ? "default" : "outline"}
            size="sm"
            className={`w-full text-xs gap-1.5 h-7 ${order.free_shipping ? 'bg-stage-paid hover:bg-stage-paid/90 text-white' : ''}`}
            disabled={togglingFreeShipping}
            onClick={async (e) => {
              e.stopPropagation();
              setTogglingFreeShipping(true);
              try {
                await updateOrder(order.id, { free_shipping: !order.free_shipping } as any);
                toast.success(order.free_shipping ? 'Frete grátis removido' : 'Frete grátis ativado!');
              } catch { toast.error('Erro ao atualizar'); }
              setTogglingFreeShipping(false);
            }}
          >
            <Truck className="h-3 w-3" />
            {order.free_shipping ? '✅ Frete Grátis Ativo' : 'Ativar Frete Grátis'}
          </Button>
        </div>
      )}

      {/* Toggle SEDEX — prioridade na Expedição */}
      <div className="mb-3">
        <Button
          variant={(order as any).is_sedex ? "default" : "outline"}
          size="sm"
          className={`w-full text-xs gap-1.5 h-7 ${(order as any).is_sedex ? 'bg-destructive hover:bg-destructive/90 text-destructive-foreground' : 'border-destructive/40 text-destructive hover:bg-destructive/10'}`}
          disabled={togglingSedex}
          onClick={async (e) => {
            e.stopPropagation();
            setTogglingSedex(true);
            try {
              const next = !(order as any).is_sedex;
              await updateOrder(order.id, { is_sedex: next } as any);
              toast.success(next ? 'Pedido marcado como SEDEX (prioridade na Expedição)' : 'SEDEX removido');
            } catch { toast.error('Erro ao atualizar'); }
            setTogglingSedex(false);
          }}
        >
          <Truck className="h-3 w-3" />
          {(order as any).is_sedex ? '⚡ SEDEX — prioridade' : 'Marcar como SEDEX'}
        </Button>
      </div>


      {/* Envio manual da MENSAGEM INICIAL configurada, via Instagram Direct */}
      {order.customer?.instagram_handle && (order.stage === 'awaiting_confirmation' || order.stage === 'incomplete_order' || order.stage === 'new' || order.stage === 'no_response') && (
        <div className="mb-3">
          <Button
            variant="outline"
            size="sm"
            className="w-full text-xs gap-1.5 h-7 border-pink-500/50 text-pink-600 hover:bg-pink-500/10"
            disabled={sendingIgDm}
            onClick={async (e) => {
              e.stopPropagation();
              setSendingIgDm(true);
              try {
                const { data, error } = await supabase.functions.invoke('livete-start-order', {
                  body: {
                    orderId: order.id,
                    fallbackCommentId: (order as any).latest_comment_id || undefined,
                    forceInstagram: true,
                    keepStage: true,
                  },
                });
                if (error) throw error;
                if ((data as any)?.error) throw new Error((data as any).error);
                toast.success('Mensagem enviada no Direct do Instagram!');
              } catch (err: any) {
                toast.error(err?.message || 'Erro ao enviar no Direct');
              } finally {
                setSendingIgDm(false);
              }
            }}
          >
            {sendingIgDm ? <Loader2 className="h-3 w-3 animate-spin" /> : <Instagram className="h-3 w-3" />}
            MANDAR MSG NO DIRECT
          </Button>
        </div>
      )}


      {/* Envio manual do template Meta configurado no evento */}
      {order.stage === 'awaiting_confirmation' && order.customer?.whatsapp && (
        <div className="mb-3">
          <Button
            variant="outline"
            size="sm"
            className="w-full text-xs gap-1.5 h-7 border-emerald-500/50 text-emerald-600 hover:bg-emerald-500/10"
            disabled={sendingTemplate}
            onClick={async (e) => {
              e.stopPropagation();
              setSendingTemplate(true);
              try {
                const { data, error } = await supabase.functions.invoke('event-order-template-send', {
                  body: { orderId: order.id },
                });
                if (error) throw error;
                if ((data as any)?.error) throw new Error((data as any).error);
                toast.success('Mensagem de template enviada!');
              } catch (err: any) {
                toast.error(err?.message || 'Erro ao enviar template');
              } finally {
                setSendingTemplate(false);
              }
            }}
          >
            {sendingTemplate ? <Loader2 className="h-3 w-3 animate-spin" /> : <MessageCircle className="h-3 w-3" />}
            ENVIAR MSG API
          </Button>
        </div>
      )}

      {/* Mensagem inicial não-API do evento (modo WhatsApp) — variações em rodízio */}
      {waInitialReady && order.customer?.whatsapp && (
        <div className="mb-3">
          <Button
            variant="outline"
            size="sm"
            className="w-full text-xs gap-1.5 h-7 border-sky-500/50 text-sky-700 hover:bg-sky-500/10"
            disabled={sendingWaInitial}
            onClick={async (e) => {
              e.stopPropagation();
              setSendingWaInitial(true);
              try {
                const { data, error } = await supabase.functions.invoke('event-order-wa-initial-send', {
                  body: { orderId: order.id },
                });
                if (error) throw error;
                if ((data as any)?.error) throw new Error((data as any).error);
                toast.success(`Mensagem inicial enviada por ${(data as any)?.via || 'uazapi'} (variação ${((data as any)?.variant_index ?? 0) + 1}/${(data as any)?.variants ?? '?'})`);
              } catch (err: any) {
                toast.error(err?.message || 'Erro ao enviar mensagem inicial');
              } finally {
                setSendingWaInitial(false);
              }
            }}
          >
            {sendingWaInitial ? <Loader2 className="h-3 w-3 animate-spin" /> : <Shuffle className="h-3 w-3" />}
            ENVIAR MSG INICIAL (UAZAPI)
          </Button>
        </div>
      )}

      {/* Mesmo template, porém enviado por uma instância NÃO-API (uazapi etc.) —
          útil para checar se o número informado na live realmente existe. */}
      {order.customer?.whatsapp && (
        <div className="mb-3">
          <DropdownMenu onOpenChange={(o) => { if (o && waNumbers.length === 0) fetchWaNumbers(); }}>
            <DropdownMenuTrigger asChild>
              <Button
                variant="outline"
                size="sm"
                className="w-full text-xs gap-1.5 h-7 border-sky-500/50 text-sky-600 hover:bg-sky-500/10"
                disabled={sendingViaInstance}
                onClick={(e) => e.stopPropagation()}
              >
                {sendingViaInstance ? <Loader2 className="h-3 w-3 animate-spin" /> : <MessagesSquare className="h-3 w-3" />}
                ENVIAR MSG SEM API
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-64" onClick={(e) => e.stopPropagation()}>
              <DropdownMenuLabel className="text-xs">Enviar pelo número (não-API)</DropdownMenuLabel>
              <DropdownMenuSeparator />
              {nonApiNumbers.length === 0 && (
                <DropdownMenuItem disabled className="text-xs">
                  Nenhuma instância não-API ativa
                </DropdownMenuItem>
              )}
              {nonApiNumbers.map((n) => (
                <DropdownMenuItem
                  key={n.id}
                  className="flex-col items-start gap-0.5 cursor-pointer"
                  onClick={async (e) => {
                    e.stopPropagation();
                    setSendingViaInstance(true);
                    try {
                      const { data, error } = await supabase.functions.invoke('event-order-template-send', {
                        body: { orderId: order.id, viaNumberId: n.id },
                      });
                      if (error) throw error;
                      if ((data as any)?.error) throw new Error((data as any).error);
                      toast.success(`Mensagem enviada por ${n.label}`);
                    } catch (err: any) {
                      toast.error(err?.message || 'Erro ao enviar pela instância');
                    } finally {
                      setSendingViaInstance(false);
                    }
                  }}
                >
                  <span className="font-medium text-sm">{n.label}</span>
                  <span className="text-xs text-muted-foreground">
                    {n.phone_display} · {n.provider}
                  </span>
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      )}

      {order.customer?.whatsapp && (
        <div className="flex items-center gap-2 mb-3">
          <a
            href={`https://wa.me/${order.customer.whatsapp.replace(/\D/g, "")}`}
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center gap-1.5 text-xs text-stage-paid hover:underline flex-1"
            onClick={(e) => e.stopPropagation()}
          >
            <Phone className="h-3 w-3" />
            {order.customer.whatsapp}
          </a>
          <Button
            variant="ghost"
            size="icon"
            className="h-6 w-6 text-stage-paid hover:text-stage-paid/80 hover:bg-stage-paid/10"
            onClick={(e) => {
              e.stopPropagation();
              const phone = order.customer?.whatsapp?.replace(/\D/g, "") || "";
              const totalVal = order.products.reduce((s, p) => s + p.price * p.quantity, 0);
              const text = order.products.length > 0
                ? `Olá! 👋\n\nSeu pedido na Live Cart:\n\n${order.products.map(p => `• ${p.quantity}x ${p.title} - R$ ${(p.price * p.quantity).toFixed(2)}`).join("\n")}\n\n💰 Total: R$ ${totalVal.toFixed(2)}`
                : `Olá! 👋 Como posso ajudar?`;
              window.open(`https://wa.me/${phone}?text=${encodeURIComponent(text)}`, "_blank");
            }}
            title="Abrir no WhatsApp Web"
          >
            <ExternalLink className="h-3.5 w-3.5" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="h-6 w-6 text-stage-paid hover:text-stage-paid/80 hover:bg-stage-paid/10"
            onClick={(e) => {
              e.stopPropagation();
              setShowWhatsAppDialog(true);
            }}
            title="Enviar mensagem via Z-API"
          >
            <MessageCircle className="h-3.5 w-3.5" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="h-6 w-6 text-stage-paid hover:text-stage-paid/80 hover:bg-stage-paid/10"
            onClick={(e) => {
              e.stopPropagation();
              setShowChatDialog(true);
            }}
            title="Abrir chat em tempo real"
          >
            <MessagesSquare className="h-3.5 w-3.5" />
          </Button>
          {order.customer?.instagram_handle && (
            <Button
              variant="ghost"
              size="icon"
              className="h-6 w-6 text-pink-500 hover:text-pink-600 hover:bg-pink-500/10"
              onClick={(e) => { e.stopPropagation(); setShowIgChatDialog(true); }}
              title="Abrir chat Instagram DM"
            >
              <Instagram className="h-3.5 w-3.5" />
            </Button>
          )}
        </div>
      )}
      {!order.customer?.whatsapp && order.customer?.instagram_handle && (
        <div className="flex items-center gap-2 mb-3">
          <Button
            variant="ghost"
            size="icon"
            className="h-6 w-6 text-pink-500 hover:text-pink-600 hover:bg-pink-500/10"
            onClick={(e) => { e.stopPropagation(); setShowIgChatDialog(true); }}
            title="Abrir chat Instagram DM"
          >
            <Instagram className="h-3.5 w-3.5" />
          </Button>
          <span className="text-xs text-muted-foreground">Apenas Instagram</span>
        </div>
      )}

      {order.products.length > 0 ? (
        <div className="space-y-2">
          <div className="flex items-center gap-1.5 text-xs text-muted-foreground mb-1">
            <Package className="h-3 w-3" />
            {totalItems} {totalItems === 1 ? "item" : "itens"}
          </div>
          <div className="space-y-1.5 max-h-24 overflow-y-auto">
            {order.products.slice(0, 3).map((product) => (
              <div
                key={product.id}
                className="flex items-center gap-2 text-xs bg-secondary/50 rounded-md p-1.5"
              >
                {product.image && (
                  <img
                    src={product.image}
                    alt={product.title}
                    className="w-8 h-8 rounded object-cover"
                  />
                )}
                <div className="flex-1 min-w-0">
                  <p className="font-medium truncate">{product.title}</p>
                  <p className="text-muted-foreground">
                    {product.quantity}x R$ {product.price.toFixed(2)}
                  </p>
                  <StockExceptionBadge exception={product.stockException} />
                </div>
              </div>
            ))}
            {order.products.length > 3 && (
              <p className="text-xs text-muted-foreground text-center">
                +{order.products.length - 3} mais
                {/* Item escondido com exceção: o selo não pode sumir do cartão. */}
                {" "}<StockExceptionBadge exception={order.products.slice(3).find((p) => p.stockException?.confirmed)?.stockException} />
              </p>
            )}
          </div>
          <div className="pt-2 border-t border-border/50 space-y-1">
            {(discountAmount > 0 || orderShippingCost > 0) && (
              <div className="flex justify-between text-xs">
                <span className="text-muted-foreground">Subtotal:</span>
                <span className="text-muted-foreground">R$ {totalValue.toFixed(2)}</span>
              </div>
            )}
            {discountAmount > 0 && (
              <div className="flex justify-between text-xs">
                <span className="text-stage-contacted">Desconto:</span>
                <span className="text-stage-contacted">-R$ {discountAmount.toFixed(2)}</span>
              </div>
            )}
            {orderShippingCost > 0 && !order.free_shipping && (
              <div className="flex justify-between text-xs">
                <span className="text-muted-foreground">Frete:</span>
                <span className="text-muted-foreground">+R$ {orderShippingCost.toFixed(2)}</span>
              </div>
            )}
            <div className="flex justify-between">
              <span className="text-sm font-medium">Total:</span>
              <span className="text-sm font-bold text-accent">
                R$ {finalValue.toFixed(2)}
              </span>
            </div>
          </div>
        </div>
      ) : (
        <div className="py-4 text-center text-xs text-muted-foreground bg-secondary/30 rounded-lg">
          Nenhum produto adicionado
        </div>
      )}

      {/* Registration link / Shopify order button */}
      {order.products.length > 0 && (
        <div className="mt-2 space-y-1.5">
          {isManualRoutingEvent ? (
            <>
              <Button
                variant="default"
                size="sm"
                className="w-full text-xs gap-1 bg-fuchsia-600 hover:bg-fuchsia-700 text-white"
                onClick={(e) => { e.stopPropagation(); setShowPOSDialog(true); }}
                disabled={!(order.is_paid || order.paid_externally)}
              >
                <Radio className="h-3 w-3" />
                {order.pos_sale_id ? "Reenviar Pedido ao PDV" : "Enviar Pedido Pago ao PDV"}
              </Button>
              <p className="text-[10px] text-center text-muted-foreground">
                {order.pos_sale_id
                  ? "Já enviado ao PDV."
                  : (order.is_paid || order.paid_externally)
                    ? "Escolha a loja e a vendedora que fez a venda."
                    : "Disponível após o pagamento."}
              </p>
            </>
          ) : isPhysicalEvent ? (
            <div className="w-full text-[11px] text-center text-muted-foreground bg-secondary/40 rounded-md py-1.5 px-2">
              Evento de loja física — pedido vai automaticamente para o PDV ao ser pago.
            </div>
          ) : hasRegistration ? null : (
            <Button
              variant="outline"
              size="sm"
              className="w-full text-xs gap-1"
              onClick={(e) => {
                e.stopPropagation();
                const url = `${window.location.origin}/register/${order.id}`;
                navigator.clipboard.writeText(url).then(
                  () => toast.success("Link de cadastro copiado!"),
                  () => {
                    window.prompt("Copie o link:", url);
                  }
                );
              }}
            >
              <ClipboardCopy className="h-3 w-3" />
              Copiar Link de Cadastro
            </Button>
           )}


          <GatewayPaymentLookupButton orderId={order.id} compact />

          {!order.is_paid && !order.paid_externally && (
            <>
              <Button
                variant="default"
                size="sm"
                className="w-full text-xs gap-1 bg-stage-paid hover:bg-stage-paid/90 text-white"
                onClick={(e) => {
                  e.stopPropagation();
                  setShowMarkPaidDialog(true);
                }}
              >
                <CheckCircle2 className="h-3 w-3" />
                PAGO
              </Button>

              {(order as any).payment_on_delivery ? (
                <div className="w-full text-[11px] text-center font-bold rounded-md py-1.5 px-2 bg-stage-awaiting-mototaxi/15 text-stage-awaiting-mototaxi border border-stage-awaiting-mototaxi/40">
                  PAGAMENTO NA ENTREGA
                  {(order as any).expected_payment_method ? ` · ${(order as any).expected_payment_method}` : ""}
                </div>
              ) : (
                <Button
                  variant="outline"
                  size="sm"
                  className="w-full text-xs gap-1 border-stage-awaiting-mototaxi/50 text-stage-awaiting-mototaxi hover:bg-stage-awaiting-mototaxi/10"
                  onClick={(e) => {
                    e.stopPropagation();
                    setShowPayOnDeliveryDialog(true);
                  }}
                >
                  <Bike className="h-3 w-3" />
                  Pagar na entrega
                </Button>
              )}

              <Button
                variant="outline"
                size="sm"
                className="w-full text-xs gap-1 border-stage-awaiting-pickup/50 text-stage-awaiting-pickup hover:bg-stage-awaiting-pickup/10"
                onClick={handlePickup}
              >
                <MapPin className="h-3 w-3" />
                Retirar na loja
              </Button>
            </>

          )}




          <Button
            variant="outline"
            size="sm"
            className="w-full text-xs gap-1"
            onClick={(e) => {
              e.stopPropagation();
              setShowFullViewDialog(true);
            }}
          >
            <Package className="h-3 w-3" />
            Ver Pedido
          </Button>




          {/* Fulfillment buttons for paid orders */}
          {(order.is_paid || order.paid_externally) && order.stage === 'paid' && (
            <div className="flex gap-1.5 mt-1.5">
              <Button
                variant="outline"
                size="sm"
                className="flex-1 text-xs gap-1 border-stage-awaiting-mototaxi/50 text-stage-awaiting-mototaxi hover:bg-stage-awaiting-mototaxi/10"
                onClick={handleMototaxi}
              >
                <Bike className="h-3 w-3" />
                Mototaxista
              </Button>
              <Button
                variant="outline"
                size="sm"
                className="flex-1 text-xs gap-1 border-stage-awaiting-pickup/50 text-stage-awaiting-pickup hover:bg-stage-awaiting-pickup/10"
                onClick={handlePickup}
              >
                <MapPin className="h-3 w-3" />
                Retirar Loja
              </Button>
            </div>
          )}

          {/* Desfazer pagamento manual (nunca disponível para confirmação de gateway) */}
          {(order.is_paid || order.paid_externally)
            && (order as any).payment_confirmed_source !== 'gateway_webhook' && (
            <Button
              variant="outline"
              size="sm"
              className="w-full text-xs gap-1 mt-1.5 border-destructive/40 text-destructive hover:bg-destructive/10"
              onClick={(e) => {
                e.stopPropagation();
                setShowUndoPaidDialog(true);
              }}
            >
              <RefreshCw className="h-3 w-3" />
              Desfazer pagamento
            </Button>
          )}
        </div>
      )}

      {/* Mark as delivered/picked up for awaiting stages */}
      {(order.stage === 'awaiting_mototaxi' || order.stage === 'awaiting_pickup') && (
        <div className="mt-2">
          <Button
            variant="default"
            size="sm"
            className="w-full text-xs gap-1 bg-stage-completed hover:bg-stage-completed/90 text-white"
            onClick={handleMarkDelivered}
          >
            <Check className="h-3 w-3" />
            {order.stage === 'awaiting_pickup' ? 'Confirmar Retirada' : 'Confirmar Entrega'}
          </Button>
        </div>
      )}

      {/* Awaiting Confirmation: live messages + action buttons */}
      {order.stage === 'awaiting_confirmation' && (
        <div className="mt-3 space-y-2">
          {liveMessages.length > 0 && (
            <div className="bg-secondary/50 rounded-lg p-2 space-y-1">
              <p className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wide">Mensagens do cliente</p>
              {liveMessages.map((msg, i) => (
                <p key={i} className="text-xs text-foreground bg-background/60 rounded px-2 py-1">
                  "{msg}"
                </p>
              ))}
            </div>
          )}
          <div className="flex gap-2">
            <Button
              variant="default"
              size="sm"
              className="flex-1 text-xs gap-1 bg-stage-paid hover:bg-stage-paid/90 text-white"
              onClick={handleConfirmOrder}
              disabled={isConfirming}
            >
              {isConfirming ? <Loader2 className="h-3 w-3 animate-spin" /> : <CheckCircle2 className="h-3 w-3" />}
              Confirmar
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="flex-1 text-xs gap-1"
              onClick={(e) => { e.stopPropagation(); onEdit(order); }}
            >
              <Pencil className="h-3 w-3" />
              Corrigir
            </Button>
          </div>
        </div>
      )}

      {order.notes && (
        <p className="mt-2 text-xs text-muted-foreground italic line-clamp-2">
          "{order.notes}"
        </p>
      )}

      {/* Action buttons: IA, Editar, Excluir */}
      <div className="mt-3 flex gap-1.5">
        <Button
          variant="outline"
          size="sm"
          className={`flex-1 text-xs gap-1 ${order.ai_paused ? 'border-destructive/50 text-destructive hover:bg-destructive/10' : ''}`}
          title={order.ai_paused ? 'Retomar IA' : 'Pausar IA'}
          disabled={togglingAiPause}
          onClick={async (e) => {
            e.stopPropagation();
            setTogglingAiPause(true);
            try {
              const newPaused = !order.ai_paused;
              const customerPhone = order.customer?.whatsapp || '';
              try {
                if (newPaused) {
                  await fetch('https://api.bananacalcados.com.br/ia/pausar', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ telefone: customerPhone, motivo: 'manual_vendedora', permanente: false }),
                  });
                } else {
                  await fetch('https://api.bananacalcados.com.br/ia/retomar', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ telefone: customerPhone }),
                  });
                }
              } catch (apiErr) {
                console.error('Erro ao chamar API externa de IA:', apiErr);
              }
              await updateOrder(order.id, {
                ai_paused: newPaused,
                ai_paused_at: newPaused ? new Date().toISOString() : null,
              } as any);
              toast.success(newPaused ? 'IA pausada para este pedido' : 'IA retomada');
            } catch { toast.error('Erro ao alterar pausa da IA'); }
            setTogglingAiPause(false);
          }}
        >
          <Bot className="h-3.5 w-3.5" />
          {order.ai_paused ? 'Retomar IA' : 'Pausar IA'}
        </Button>
        <Button
          variant="outline"
          size="sm"
          className="flex-1 text-xs gap-1"
          onClick={(e) => {
            e.stopPropagation();
            onEdit(order);
          }}
        >
          <Edit2 className="h-3.5 w-3.5" />
          Editar
        </Button>
        <Button
          variant="outline"
          size="sm"
          className="flex-1 text-xs gap-1 text-destructive hover:bg-destructive/10 border-destructive/30"
          disabled={checkingDelete}
          onClick={(e) => {
            e.stopPropagation();
            void requestDeleteOrder();
          }}
        >
          {checkingDelete ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
          Excluir
        </Button>
      </div>


      {showWhatsAppDialog && (
        <SendWhatsAppDialog
          open={showWhatsAppDialog}
          onOpenChange={setShowWhatsAppDialog}
          order={orderForDialog}
        />
      )}

      {showFichaDialog && (
        <CustomerFichaDialog
          open={showFichaDialog}
          onOpenChange={setShowFichaDialog}
          order={order}
        />
      )}

      {showFullViewDialog && (
        <OrderFullViewDialog
          open={showFullViewDialog}
          onOpenChange={setShowFullViewDialog}
          order={order}
        />
      )}

      {showMarkPaidDialog && (
        <MarkOrderPaidDialog
          open={showMarkPaidDialog}
          onOpenChange={setShowMarkPaidDialog}
          orderId={order.id}
          customerLabel={order.customer?.instagram_handle || order.customer?.whatsapp || null}
          total={finalValue}
        />
      )}

      {showPayOnDeliveryDialog && (
        <PayOnDeliveryDialog
          open={showPayOnDeliveryDialog}
          onOpenChange={setShowPayOnDeliveryDialog}
          orderId={order.id}
          customerLabel={order.customer?.instagram_handle || order.customer?.whatsapp || null}
          total={finalValue}
        />
      )}

      {showPickupWizard && (
        <StorePickupWizard
          open={showPickupWizard}
          onOpenChange={setShowPickupWizard}
          orderId={order.id}
          eventId={order.event_id}
          alreadyPaid={!!(order.is_paid || order.paid_externally)}
          customerLabel={order.customer?.instagram_handle || order.customer?.full_name || order.customer?.whatsapp || null}
          total={finalValue}
        />
      )}





      {showChatDialog && order.customer?.whatsapp && (
        <WhatsAppChatDialog
          open={showChatDialog}
          onOpenChange={setShowChatDialog}
          order={orderForDialog}
          wide
        />
      )}

      {showIgChatDialog && order.customer?.instagram_handle && (
        <InstagramDMChat
          open={showIgChatDialog}
          onOpenChange={setShowIgChatDialog}
          username={order.customer.instagram_handle}
          eventId={order.event_id}
          fallbackCommentId={order.latest_comment_id || undefined}
          orderId={order.id}
        />
      )}

      {showPOSDialog && (
        <SendToPOSDialog
          open={showPOSDialog}
          onOpenChange={setShowPOSDialog}
          order={order}
        />
      )}

      <Dialog open={showShopifyActionsDialog} onOpenChange={setShowShopifyActionsDialog}>
        <DialogContent onClick={(e) => e.stopPropagation()}>
          <DialogHeader>
            <DialogTitle>Ações do pedido na Shopify</DialogTitle>
            <DialogDescription>
              Escolha o que deseja fazer com este pedido vinculado na Shopify.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-2">
            <Button
              variant="outline"
              className="justify-start gap-2"
              disabled={isCreatingShopifyOrder}
              onClick={() => {
                setShowShopifyActionsDialog(false);
                setExchangeReason("Troca de produto/tamanho");
                setShowUpdateDialog(true);
              }}
            >
              <RefreshCw className="h-4 w-4" />
              Editar pedido
            </Button>
            <Button
              variant="outline"
              className="justify-start gap-2"
              onClick={() => {
                setShowShopifyActionsDialog(false);
                setShowUnlinkDialog(true);
              }}
            >
              <Link2Off className="h-4 w-4" />
              Desvincular
            </Button>
            <Button
              variant="destructive"
              className="justify-start gap-2"
              onClick={() => {
                setShowShopifyActionsDialog(false);
                setShowDeleteDialog(true);
              }}
            >
              <Trash className="h-4 w-4" />
              Apagar pedido da Shopify
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <AlertDialog open={showUnlinkDialog} onOpenChange={setShowUnlinkDialog}>
        <AlertDialogContent onClick={(e) => e.stopPropagation()}>
          <AlertDialogHeader>
            <AlertDialogTitle>Desvincular pedido da Shopify?</AlertDialogTitle>
            <AlertDialogDescription>
              O pedido permanece na Shopify, apenas o vínculo com este card será removido. Você poderá criar um novo pedido depois.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction onClick={() => performUnlinkShopify()}>Desvincular</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={showDeleteOrderDialog} onOpenChange={setShowDeleteOrderDialog}>
        <AlertDialogContent onClick={(e) => e.stopPropagation()}>
          <AlertDialogHeader>
            <AlertDialogTitle className={deleteBlock ? "flex items-center gap-2" : ""}>
              {deleteBlock && <AlertTriangle className="h-5 w-5 text-amber-600" />}
              {deleteBlock ? "Pedido com cobrança em aberto" : "Excluir pedido definitivamente?"}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {deleteBlock || <>
                Esta ação apaga o pedido de forma permanente e <strong>não pode ser desfeita</strong>.
                O link de pagamento já enviado ao cliente vai parar de funcionar. Só exclua se tiver certeza.
              </>}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Voltar</AlertDialogCancel>
            {deleteBlock ? (
              <AlertDialogAction
                className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                onClick={() => { void storeMove(order.id, "cancelled"); setDeleteBlock(null); }}
              >
                Cancelar pedido
              </AlertDialogAction>
            ) : (
              <AlertDialogAction
                className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                onClick={async (event) => {
                  event.preventDefault();
                  const deleted = await onDelete(order.id);
                  if (deleted) setShowDeleteOrderDialog(false);
                  else setShowDeleteOrderDialog(false);
                }}
              >
                Excluir mesmo assim
              </AlertDialogAction>
            )}
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={showUndoPaidDialog} onOpenChange={setShowUndoPaidDialog}>
        <AlertDialogContent onClick={(e) => e.stopPropagation()}>
          <AlertDialogHeader>
            <AlertDialogTitle>Desfazer pagamento deste pedido?</AlertDialogTitle>
            <AlertDialogDescription>
              O pedido volta para <strong>NOVO PEDIDO</strong> e deixa de contar como pago.
              Use apenas quando a marcação de "Pago" foi feita por engano.
              Pagamentos confirmados pelo gateway não podem ser revertidos.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={undoingPaid}>Cancelar</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={async (e) => {
                e.preventDefault();
                setUndoingPaid(true);
                try {
                  const saleId = (order as any).pos_sale_id as string | null;
                  const { error } = await supabase
                    .from("orders")
                    .update({
                      is_paid: false,
                      paid_externally: false,
                      paid_at: null,
                      payment_confirmed_source: null,
                      payment_method_label: null,
                      pos_sale_id: null,
                      paid_on_site: false,
                      stage: "new",
                    } as any)
                    .eq("id", order.id);
                  if (error) throw error;
                  if (saleId) {
                    // Cancela a venda gerada no PDV (o banco devolve os itens ao estoque)
                    await supabase
                      .from("pos_sales")
                      .update({ status: "cancelled" } as any)
                      .eq("id", saleId)
                      .neq("status", "cancelled");
                  }
                  await updateOrder(order.id, {
                    is_paid: false,
                    paid_externally: false,
                    paid_at: null,
                    stage: "new",
                  } as any);
                  toast.success("Pagamento desfeito. Pedido voltou para Novo Pedido.");
                  setShowUndoPaidDialog(false);
                } catch (err: any) {
                  toast.error(err?.message || "Não foi possível desfazer o pagamento.");
                } finally {
                  setUndoingPaid(false);
                }
              }}
            >
              {undoingPaid ? "Desfazendo..." : "Desfazer pagamento"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>



      <AlertDialog open={showDeleteDialog} onOpenChange={setShowDeleteDialog}>
        <AlertDialogContent onClick={(e) => e.stopPropagation()}>
          <AlertDialogHeader>
            <AlertDialogTitle>Apagar pedido na Shopify?</AlertDialogTitle>
            <AlertDialogDescription>
              Essa ação cancela e exclui o pedido na Shopify. Não pode ser desfeita.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => performDeleteShopify()}
            >
              Apagar definitivamente
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Dialog open={showUpdateDialog} onOpenChange={setShowUpdateDialog}>
        <DialogContent onClick={(e) => e.stopPropagation()}>
          <DialogHeader>
            <DialogTitle>Trocar produto/tamanho na Shopify</DialogTitle>
            <DialogDescription>
              O pedido atual será cancelado e um novo será criado com os dados atuais. O histórico fica salvo no card. O número do pedido na Shopify será diferente.
            </DialogDescription>
          </DialogHeader>
          <Textarea
            value={exchangeReason}
            onChange={(e) => setExchangeReason(e.target.value)}
            placeholder="Motivo da troca (opcional)"
            rows={3}
          />
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowUpdateDialog(false)}>Cancelar</Button>
            <Button
              disabled={isCreatingShopifyOrder}
              onClick={async () => {
                setShowUpdateDialog(false);
                await performUpdateShopify(exchangeReason);
              }}
            >
              {isCreatingShopifyOrder ? "Processando..." : "Confirmar troca"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

    </div>
  );
}

// Memoizado: só re-renderiza quando o pedido realmente mudou.
export const OrderCardDb = memo(OrderCardDbComponent, (prev, next) => {
  if (prev.isDragging !== next.isDragging) return false;
  if (prev.onEdit !== next.onEdit || prev.onDelete !== next.onDelete) return false;
  const a = prev.order as any;
  const b = next.order as any;
  if (a === b) return true;
  if (a?.id !== b?.id) return false;
  return JSON.stringify(a) === JSON.stringify(b);
});
