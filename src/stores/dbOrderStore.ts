import { create } from 'zustand';
import { saveWithStockException, StockExceptionDeclined } from '@/lib/liveNoRestock';
import { RealtimePostgresChangesPayload } from '@supabase/supabase-js';
import { supabase } from '@/integrations/supabase/client';
import { DbOrder, DbOrderProduct, DbCustomer, DiscountType } from '@/types/database';
import { OrderStage, isOrderComplete } from '@/types/order';
import { isOrderMarkedPaid, isPaidOrderStage } from '@/lib/orderPaymentStages';
import { toast } from 'sonner';
import { Json } from '@/integrations/supabase/types';
import { changedOrderIds, fetchChangedEventOrders, fetchEventOrderVersions, fetchDbOrderById, mapDbOrder, mergeDbOrder } from './dbOrderRealtime';
import { getOrderDeletionBlock } from '@/lib/liveOrderDeletion';

// Helper to convert products array to Json type
const productsToJson = (products: DbOrderProduct[]): Json => {
  return products as unknown as Json;
};

// Notify external agent when payment is confirmed
const notifyPaymentConfirmed = async (orderId: string, source: string = 'events-kanban') => {
  try {
    const { data, error } = await supabase.functions.invoke('payment-confirmed-hook', {
      body: {
        pedido_id: orderId,
        loja: 'centro',
        source,
      },
    });

    if (error) {
      throw error;
    }

    console.log(`[payment-webhook] Notified agent for order ${orderId}`, data);
  } catch (err) {
    console.error('[payment-webhook] Failed to notify agent:', err);
  }

  // Trigger Livete payment confirmation (fire-and-forget)
  supabase.functions.invoke('livete-payment-confirmation', {
    body: { orderId },
  }).catch(err => console.error('[livete-confirmation] Failed:', err));
};

interface DbOrderStore {
  orders: DbOrder[];
  isLoading: boolean;
  fetchOrdersByEvent: (eventId: string) => Promise<void>;
  createOrder: (eventId: string, customer: DbCustomer, products?: DbOrderProduct[], options?: { forceNew?: boolean }) => Promise<DbOrder | null>;
  updateOrder: (orderId: string, updates: Partial<DbOrder>) => Promise<void>;
  deleteOrder: (orderId: string) => Promise<boolean>;
  moveOrder: (orderId: string, newStage: OrderStage) => void;
  addProductToOrder: (orderId: string, product: DbOrderProduct) => Promise<void>;
  removeProductFromOrder: (orderId: string, productId: string) => Promise<void>;
  updateProductQuantity: (orderId: string, productId: string, quantity: number) => Promise<void>;
  setHasUnreadMessages: (orderId: string, hasUnread: boolean) => Promise<void>;
  setLastCustomerMessageAt: (orderId: string, timestamp: Date) => Promise<void>;
  setLastSentMessageAt: (orderId: string, timestamp: Date) => Promise<void>;
  checkNoResponseOrders: () => Promise<void>;
  findOrderByCustomerInEvent: (eventId: string, customerId: string) => DbOrder | undefined;
  findActiveOrderByCustomer: (eventId: string, customerId: string) => DbOrder | undefined;
  getUnpaidOrdersCount: (eventId?: string) => number;
  regenerateCartLink: (orderId: string) => Promise<void>;
  upsertOrderRealtime: (order: DbOrder) => void;
  removeOrderRealtime: (orderId: string) => void;
  subscribeToEventOrders: (eventId: string) => () => void;
  lockOrderEditing: (orderId: string) => void;
  unlockOrderEditing: (orderId: string) => void;
}

// Pedidos abertos no modal de edição: updates externos ficam represados
// para a tela não "piscar"/sobrescrever o que está sendo montado.
const lockedOrderIds = new Set<string>();
const pendingRealtime = new Map<string, DbOrder>();

export const useDbOrderStore = create<DbOrderStore>()((set, get) => ({
  orders: [],
  isLoading: false,

  fetchOrdersByEvent: async (eventId) => {
    set({ isLoading: true });
    try {
      const { data, error } = await supabase
        .from('orders')
        .select(`
          *,
          live_comments(comment_id, created_at),
          customer:customers(*)
        `)
        .eq('event_id', eventId)
        .order('created_at', { ascending: false });

      if (error) throw error;
      
      const orders = (data || []).map((row: any) => ({
        ...mapDbOrder(row),
        latest_comment_id: Array.isArray(row.live_comments) && row.live_comments.length > 0
          ? row.live_comments
              .slice()
              .sort((a: any, b: any) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())[0]?.comment_id ?? null
          : null,
      })) as DbOrder[];

      set({ orders });
    } catch (error) {
      console.error('Error fetching orders:', error);
      toast.error('Erro ao carregar pedidos');
    } finally {
      set({ isLoading: false });
    }
  },

  createOrder: async (eventId, customer, products = [], options) => {
    try {
      // Cliente banida nunca recebe pedido/carrinho (o banco também recusa).
      const { data: banRow } = await supabase
        .from('customers').select('is_banned, ban_reason, instagram_handle').eq('id', customer.id).maybeSingle();
      if (banRow?.is_banned) {
        toast.error(`Cliente ${banRow.instagram_handle} está BANIDA: ${banRow.ban_reason || 'sem motivo'}`);
        return null;
      }
      // If no products, try to auto-fill from event's active product
      if (products.length === 0) {
        try {
          const { data: eventData } = await supabase
            .from('events')
            .select('catalog_lead_page_id, active_product_delay_seconds')
            .eq('id', eventId)
            .single();

          if (eventData?.catalog_lead_page_id) {
            const { data: page } = await supabase
              .from('catalog_lead_pages')
              .select('selected_product_ids')
              .eq('id', eventData.catalog_lead_page_id)
              .single();

            const activeIds = (page as any)?.selected_product_ids as string[] || [];
            if (activeIds.length > 0) {
              // The first product in the list is the "active" product
              // Delay logic: we trust the presenter already set it correctly
              // (the delay is handled by the bar — product changes are delayed)
              try {
                const { fetchLiveProducts: fetchShopify } = await import('@/lib/liveProductSource');
                const activeGid = activeIds[0];
                const numericId = activeGid.split('/').pop() || activeGid;
                const raw = await fetchShopify(1, `id:${numericId}`);
                if (raw.length > 0) {
                  const p = raw[0].node;
                  const firstVariant = p.variants.edges[0]?.node;
                  if (firstVariant) {
                    products = [{
                      id: crypto.randomUUID(),
                      shopifyId: firstVariant.erp ? (firstVariant.erp.shopifyLinked ? firstVariant.id : '') : p.id,
                      ...(firstVariant.erp ? { erp_variant_id: firstVariant.erp.variantId, erp_master_id: firstVariant.erp.masterId } : {}),
                      title: p.title,
                      variant: firstVariant.title || 'Default',
                      price: Number(firstVariant.price.amount),
                      compareAtPrice: firstVariant.compareAtPrice ? Number(firstVariant.compareAtPrice.amount) : undefined,
                      quantity: 1,
                      image: firstVariant.image?.url || p.images.edges[0]?.node.url || undefined,
                      sku: firstVariant.sku || undefined,
                    }];
                  }
                }
              } catch (e) {
                console.error('Error auto-filling active product:', e);
              }
            }
          }
        } catch {}
      }

      // Unpaid order of the same customer in this event → add items to it (one card per customer)
      if (!options?.forceNew) try {
        const { data: open } = await supabase
          .from('orders')
          .select(`*, customer:customers(*)`)
          .eq('event_id', eventId)
          .eq('customer_id', customer.id)
          .eq('is_paid', false)
          .is('merged_into_order_id', null)
          .neq('stage', 'cancelled')
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle();
        if (open) {
          const merged = [...((open.products as unknown as DbOrderProduct[]) || [])];
          for (const p of products) {
            const same = merged.find((m) => m.shopifyId && m.shopifyId === p.shopifyId && m.variant === p.variant);
            if (same) same.quantity = (same.quantity || 1) + (p.quantity || 1);
            else merged.push(p);
          }
          if (products.length > 0) {
            const saved = await saveWithStockException(merged, (list) => supabase.from('orders').update({ products: productsToJson(list) }).eq('id', open.id), { editing: true });
            if (saved.declined) return null;
            if (saved.error) throw saved.error;
            merged.splice(0, merged.length, ...saved.products);
          }
          const order = {
            ...open,
            products: merged,
            customer: open.customer as DbCustomer,
            discount_type: open.discount_type as DiscountType | undefined,
          } as DbOrder;
          set((state) => ({
            orders: state.orders.some((o) => o.id === order.id)
              ? state.orders.map((o) => (o.id === order.id ? order : o))
              : [order, ...state.orders],
          }));
          toast.success('Cliente já tinha pedido em aberto: itens adicionados nele');
          return order;
        }
      } catch (e) {
        console.error('Error checking open order:', e);
      }

      // Cart link will be set after insert (needs orderId for transparent checkout)

      // Shipping is now calculated dynamically at checkout — no longer applied from event config

      const { data, error, declined } = await saveWithStockException(products, (list) => supabase
        .from('orders')
        .insert({
          event_id: eventId,
          customer_id: customer.id,
          products: productsToJson(list),
          stage: 'incomplete_order',
          free_shipping: false,
          shipping_cost: 0,
        })
        .select(`
          *,
          customer:customers(*)
        `)
        .single());

      if (declined) return null;
      if (error) throw error;

      // Generate transparent checkout link using the new order ID
      const cartLink = `https://checkout.bananacalcados.com.br/checkout/order/${data.id}`;
      await supabase
        .from('orders')
        .update({ cart_link: cartLink })
        .eq('id', data.id);
      
      const order = {
        ...data,
        cart_link: cartLink,
        products: data.products as unknown as DbOrderProduct[],
        customer: data.customer as DbCustomer,
        discount_type: data.discount_type as DiscountType | undefined,
      } as DbOrder;
      
      set((state) => ({ orders: [order, ...state.orders] }));

      // Auto-tag customer with event name
      try {
        const { data: eventData } = await supabase
          .from('events')
          .select('name')
          .eq('id', eventId)
          .single();
        
        if (eventData?.name) {
          const currentTags = customer.tags || [];
          const eventTag = eventData.name;
          if (!currentTags.includes(eventTag)) {
            await supabase
              .from('customers')
              .update({ tags: [...currentTags, eventTag] })
              .eq('id', customer.id);
          }
        }
      } catch (tagError) {
        console.error('Error auto-tagging customer:', tagError);
      }

      toast.success('Pedido criado!');
      return order;
    } catch (error) {
      console.error('Error creating order:', error);
      const msg = String((error as { message?: string })?.message || '');
      toast.error(msg.includes('CLIENTE_BANIDO') ? msg.replace('CLIENTE_BANIDO: ', 'Pedido bloqueado: ') : 'Erro ao criar pedido');
      return null;
    }
  },

  updateOrder: async (orderId, updates) => {
    try {
      // Build DB updates: convert products and remove joined/non-column fields
      const { customer, id, event_id, customer_id, created_at, updated_at, ...rest } = updates as any;
      const dbUpdates: Record<string, unknown> = { ...rest };
      if (updates.products) {
        dbUpdates.products = productsToJson(updates.products);
      }

      // Sem itens na alteração (ex.: só a etapa, na volta de cancelado), a exceção marca os itens atuais do pedido.
      let baseProducts: DbOrderProduct[] = updates.products || [];
      const local = get().orders.find((o) => o.id === orderId);
      if (!updates.products && updates.stage && updates.stage !== 'cancelled' && (!local || local.stage === 'cancelled')) {
        // Itens direto do banco: a cópia da tela pode estar velha e não pode sobrescrever o carrinho.
        const { data: current } = await supabase.from('orders').select('products').eq('id', orderId).maybeSingle();
        baseProducts = (current?.products as unknown as DbOrderProduct[]) || [];
      }
      const { data, error, declined } = await saveWithStockException(baseProducts, (list) => supabase
        .from('orders')
        .update(updates.products || (list !== baseProducts && baseProducts.length > 0) ? { ...dbUpdates, products: productsToJson(list as DbOrderProduct[]) } : dbUpdates)
        .eq('id', orderId)
        .select('*')
        .maybeSingle(), { editing: true });

      if (declined) throw new StockExceptionDeclined();
      if (error) throw error;
      if (!data) {
        // O pedido não existe mais (foi excluído ou unificado em outro).
        set((state) => ({ orders: state.orders.filter((o) => o.id !== orderId) }));
        toast.error('Este pedido não existe mais (foi excluído ou unificado). Crie um novo pedido.');
        throw new Error('ORDER_NOT_FOUND');
      }

      // Check if is_paid just transitioned to true and keep stage consistent
      const prevOrder = get().orders.find((o) => o.id === orderId);
      if (data.is_paid && prevOrder && !prevOrder.is_paid) {
        notifyPaymentConfirmed(orderId, 'events-manual-confirmation');
      }

      if (data.is_paid && data.stage === 'awaiting_payment') {
        data.stage = 'paid';
      }

      set((state) => ({
        orders: state.orders.map((o) =>
          o.id === orderId
            ? {
                ...o,
                ...data,
                products: (data.products as unknown as DbOrderProduct[]) ?? o.products,
                customer: o.customer,
                discount_type: data.discount_type as DiscountType | undefined,
              }
            : o
        )
      }));

      // Notify AI if discount, shipping or products changed (fire-and-forget)
      try {
        const prevOrder = get().orders.find((o) => o.id === orderId);
        if (updates.discount_value !== undefined || updates.discount_type !== undefined) {
          supabase.functions.invoke('livete-order-updated', {
            body: { orderId, changeType: 'discount_changed' },
          });
        } else if (updates.shipping_cost !== undefined || updates.free_shipping !== undefined) {
          supabase.functions.invoke('livete-order-updated', {
            body: { orderId, changeType: 'shipping_changed' },
          });
        } else if (updates.products) {
          supabase.functions.invoke('livete-order-updated', {
            body: { orderId, changeType: 'products_changed' },
          });
        }
      } catch {}
    } catch (error) {
      // Recusa escolhida pela vendedora: o aviso de "Sem par no estoque" já apareceu.
      if (error instanceof StockExceptionDeclined) throw error;
      console.error('Error updating order:', error);
      toast.error('Erro ao atualizar pedido');
      throw error;
    }
  },

  deleteOrder: async (orderId) => {
    try {
      const block = await getOrderDeletionBlock(orderId);
      if (block) {
        toast.error(block);
        return false;
      }
      // Find order to get customer phone before deleting
      const order = get().orders.find((o) => o.id === orderId);
      
      const { error } = await supabase
        .from('orders')
        .delete()
        .eq('id', orderId);

      if (error) throw error;
      
      // Deactivate any AI session linked to this order
      try {
        if (order?.customer?.whatsapp) {
          const rawPhone = order.customer.whatsapp.replace(/\D/g, '');
          const phone = rawPhone.startsWith('55') ? rawPhone : '55' + rawPhone;
          await supabase
            .from('automation_ai_sessions')
            .update({ is_active: false, updated_at: new Date().toISOString() })
            .eq('phone', phone)
            .eq('is_active', true)
            .like('prompt', `livete_checkout:${orderId}`);
        }
      } catch (sessionErr) {
        console.error('[deleteOrder] Failed to deactivate AI session:', sessionErr);
      }
      
      set((state) => ({
        orders: state.orders.filter((o) => o.id !== orderId)
      }));
      
      toast.success('Pedido excluído!');
      return true;
    } catch (error) {
      console.error('Error deleting order:', error);
      toast.error(error instanceof Error ? error.message : 'Erro ao excluir pedido');
      return false;
    }
  },

  moveOrder: async (orderId, newStage) => {
    const order = get().orders.find((o) => o.id === orderId);
    if (!order) return;

    const previousStage = order.stage;
    const updates: Record<string, unknown> = { stage: newStage };
    const stateUpdates: Partial<DbOrder> = { stage: newStage };

    // Block reverting a payment confirmed by real gateway webhook
    const isGatewayConfirmed = (order as any).payment_confirmed_source === 'gateway_webhook';
    if (isGatewayConfirmed && newStage !== 'paid' && !isPaidOrderStage(newStage) && order.stage === 'paid') {
      toast.error('Pagamento confirmado pelo gateway — não pode ser revertido pelo Kanban.');
      return;
    }

    // If moving to paid, mark as paid (manual)
    if (newStage === 'paid' && !order.is_paid) {
      const paidAt = new Date().toISOString();
      updates.is_paid = true;
      updates.paid_at = paidAt;
      (updates as any).payment_confirmed_source = 'manual';
      stateUpdates.is_paid = true;
      stateUpdates.paid_at = paidAt;
      (stateUpdates as any).payment_confirmed_source = 'manual';
      notifyPaymentConfirmed(orderId, 'events-kanban-drag');
    }

    // If moving away from paid manually to a pre-paid stage, clear payment flags
    if (newStage !== 'paid' && !isPaidOrderStage(newStage) && order.is_paid && order.stage === 'paid') {
      updates.is_paid = false;
      updates.paid_at = null;
      (updates as any).paid_externally = false;
      (updates as any).payment_confirmed_source = null;
      stateUpdates.is_paid = false;
      stateUpdates.paid_at = undefined;
      (stateUpdates as any).paid_externally = false;
      (stateUpdates as any).payment_confirmed_source = null;
    }


    try {
      // Carrinho cancelado que volta para etapa aberta é conferido de novo: mesmo aviso e mesma exceção.
      let baseProducts = order.products || [];
      if (previousStage === 'cancelled' && newStage !== 'cancelled') {
        // Itens direto do banco: a cópia da tela pode estar velha e não pode sobrescrever o carrinho.
        const { data: current } = await supabase.from('orders').select('products').eq('id', orderId).maybeSingle();
        if (Array.isArray(current?.products)) baseProducts = current.products as unknown as DbOrderProduct[];
      }
      const saved = await saveWithStockException(baseProducts, (list) => supabase
        .from('orders')
        .update(list === baseProducts ? updates : { ...updates, products: productsToJson(list) })
        .eq('id', orderId), { editing: true });
      if (saved.declined) return;
      if (saved.error) throw saved.error;
      if (saved.products !== baseProducts) stateUpdates.products = saved.products;
      
      set((state) => ({
        orders: state.orders.map((o) => 
          o.id === orderId ? { ...o, ...stateUpdates } : o
        )
      }));

      // Nota: a MENSAGEM INICIAL via Instagram Direct ao entrar em
      // "Aguardando Confirmação" é disparada pela trigger de banco
      // trg_livete_ig_initial_dm (cobre Kanban, auto-promoção e área de membros).

      // Trigger Livete AI only when the card actually re-enters 'new'
      if (newStage === 'new' && previousStage !== 'new') {
        try {
          if (order.event_id) {
            const { data: eventData } = await supabase
              .from('events')
              .select('automation_enabled')
              .eq('id', order.event_id)
              .single();

            if (eventData?.automation_enabled) {
              supabase.functions.invoke('livete-start-order', {
                body: { orderId, fallbackCommentId: order.latest_comment_id || undefined },
              }).then(({ error: liveteErr }) => {
                if (liveteErr) console.error('🤖 [LIVETE] moveOrder error:', liveteErr);
                else console.log('🤖 [LIVETE] Triggered via moveOrder for', orderId);
              });
            }
          }
        } catch (e) {
          console.error('🤖 [LIVETE] moveOrder trigger error:', e);
        }
      }
    } catch (error) {
      console.error('Error moving order:', error);
      toast.error('Erro ao mover pedido');
    }
  },

  addProductToOrder: async (orderId, product) => {
    const order = get().orders.find((o) => o.id === orderId);
    if (!order) return;

    const existingProduct = order.products.find((p) => p.id === product.id);
    let newProducts: DbOrderProduct[];
    
    if (existingProduct) {
      newProducts = order.products.map((p) =>
        p.id === product.id ? { ...p, quantity: p.quantity + product.quantity } : p
      );
    } else {
      newProducts = [...order.products, product];
    }

    try {
      const saved = await saveWithStockException(newProducts, (list) => supabase.from('orders').update({ products: productsToJson(list) }).eq('id', orderId), { editing: true });
      if (saved.declined) return;
      if (saved.error) throw saved.error;
      const savedProducts = saved.products;
      
      set((state) => ({
        orders: state.orders.map((o) => 
          o.id === orderId ? { ...o, products: savedProducts } : o
        )
      }));

      // Notify AI about product change
      try {
        console.log(`[dbOrderStore] Notifying AI about product change for order ${orderId}`);
        supabase.functions.invoke('livete-order-updated', {
          body: { orderId, changeType: 'products_changed' },
        }).then(res => {
          console.log(`[dbOrderStore] livete-order-updated response:`, res);
        });
      } catch (e) { console.error('[dbOrderStore] livete-order-updated error:', e); }
    } catch (error) {
      console.error('Error adding product:', error);
      toast.error('Erro ao adicionar produto');
    }
  },

  removeProductFromOrder: async (orderId, productId) => {
    const order = get().orders.find((o) => o.id === orderId);
    if (!order) return;

    const newProducts = order.products.filter((p) => p.id !== productId);

    try {
      const saved = await saveWithStockException(newProducts, (list) => supabase.from('orders').update({ products: productsToJson(list) }).eq('id', orderId), { editing: true });
      if (saved.declined) return;
      if (saved.error) throw saved.error;
      const savedProducts = saved.products;
      
      set((state) => ({
        orders: state.orders.map((o) => 
          o.id === orderId ? { ...o, products: savedProducts } : o
        )
      }));

      // Notify AI about product removal (fire-and-forget)
      try {
        supabase.functions.invoke('livete-order-updated', {
          body: { orderId, changeType: 'products_changed' },
        });
      } catch {}
    } catch (error) {
      console.error('Error removing product:', error);
      toast.error('Erro ao remover produto');
    }
  },

  updateProductQuantity: async (orderId, productId, quantity) => {
    if (quantity <= 0) {
      get().removeProductFromOrder(orderId, productId);
      return;
    }

    const order = get().orders.find((o) => o.id === orderId);
    if (!order) return;

    const newProducts = order.products.map((p) =>
      p.id === productId ? { ...p, quantity } : p
    );

    try {
      const saved = await saveWithStockException(newProducts, (list) => supabase.from('orders').update({ products: productsToJson(list) }).eq('id', orderId), { editing: true });
      if (saved.declined) return;
      if (saved.error) throw saved.error;
      const savedProducts = saved.products;
      
      set((state) => ({
        orders: state.orders.map((o) => 
          o.id === orderId ? { ...o, products: savedProducts } : o
        )
      }));
    } catch (error) {
      console.error('Error updating quantity:', error);
      toast.error('Erro ao atualizar quantidade');
    }
  },

  setHasUnreadMessages: async (orderId, hasUnread) => {
    try {
      const { error } = await supabase
        .from('orders')
        .update({ has_unread_messages: hasUnread })
        .eq('id', orderId);

      if (error) throw error;
      
      set((state) => ({
        orders: state.orders.map((o) => 
          o.id === orderId ? { ...o, has_unread_messages: hasUnread } : o
        )
      }));
    } catch (error) {
      console.error('Error updating unread status:', error);
    }
  },

  setLastCustomerMessageAt: async (orderId, timestamp) => {
    try {
      const { error } = await supabase
        .from('orders')
        .update({ last_customer_message_at: timestamp.toISOString() })
        .eq('id', orderId);

      if (error) throw error;
      
      set((state) => ({
        orders: state.orders.map((o) => 
          o.id === orderId ? { ...o, last_customer_message_at: timestamp.toISOString() } : o
        )
      }));
    } catch (error) {
      console.error('Error updating last customer message:', error);
    }
  },

  setLastSentMessageAt: async (orderId, timestamp) => {
    try {
      const { error } = await supabase
        .from('orders')
        .update({ last_sent_message_at: timestamp.toISOString() })
        .eq('id', orderId);

      if (error) throw error;
      
      set((state) => ({
        orders: state.orders.map((o) => 
          o.id === orderId ? { ...o, last_sent_message_at: timestamp.toISOString() } : o
        )
      }));
    } catch (error) {
      console.error('Error updating last sent message:', error);
    }
  },

  checkNoResponseOrders: async () => {
    const now = new Date();
    const fiveMinutesAgo = new Date(now.getTime() - 5 * 60 * 1000);
    
    const ordersToUpdate = get().orders.filter((order) => {
      if (order.stage === 'incomplete_order' || order.stage === 'awaiting_confirmation' || order.stage === 'no_response' || order.stage === 'awaiting_payment' || order.stage === 'paid' || order.stage === 'shipped' || order.stage === 'cancelled' || order.stage === 'collect_next_day' || order.stage === 'awaiting_shipping' || order.stage === 'awaiting_mototaxi' || order.stage === 'awaiting_pickup' || order.stage === 'completed') {
        return false;
      }
      
      if (!order.last_sent_message_at) return false;
      
      const lastSent = new Date(order.last_sent_message_at);
      
      // Only auto-move to no_response on FIRST contact (customer never responded)
      if (!order.last_customer_message_at && lastSent < fiveMinutesAgo) {
        return true;
      }
      
      // If customer has responded at least once, do NOT auto-move anymore
      return false;
    });

    for (const order of ordersToUpdate) {
      try {
        await supabase
          .from('orders')
          .update({ stage: 'no_response' })
          .eq('id', order.id);
      } catch (error) {
        console.error('Error updating order to no_response:', error);
      }
    }

    if (ordersToUpdate.length > 0) {
      set((state) => ({
        orders: state.orders.map((o) => 
          ordersToUpdate.some((u) => u.id === o.id) 
            ? { ...o, stage: 'no_response' } 
            : o
        )
      }));
    }
  },

  findOrderByCustomerInEvent: (eventId, customerId) => {
    return get().orders.find(
      (o) => o.event_id === eventId && o.customer_id === customerId
    );
  },

  findActiveOrderByCustomer: (eventId, customerId) => {
    // Find an order that is not yet paid
    return get().orders.find(
      (o) => o.event_id === eventId && 
             o.customer_id === customerId && 
             !isOrderMarkedPaid(o)
    );
  },

  getUnpaidOrdersCount: (eventId) => {
    const orders = get().orders;
    if (eventId) {
      return orders.filter((o) => o.event_id === eventId && !isOrderMarkedPaid(o)).length;
    }
    return orders.filter((o) => !isOrderMarkedPaid(o)).length;
  },

  regenerateCartLink: async (orderId) => {
    const order = get().orders.find((o) => o.id === orderId);
    if (!order || order.products.length === 0) return;

    try {
      const cartLink = `https://checkout.bananacalcados.com.br/checkout/order/${orderId}`;

      const { error } = await supabase
        .from('orders')
        .update({ cart_link: cartLink })
        .eq('id', orderId);

      if (error) throw error;
      
      set((state) => ({
        orders: state.orders.map((o) => 
          o.id === orderId ? { ...o, cart_link: cartLink } : o
        )
      }));
      
      toast.success('Link do carrinho atualizado!');
    } catch (error) {
      console.error('Error regenerating cart link:', error);
      toast.error('Erro ao atualizar link');
    }
  },

  upsertOrderRealtime: (order) => {
    const normalizedOrder = order.is_paid && order.stage === 'awaiting_payment'
      ? { ...order, stage: 'paid' }
      : order;

    if (lockedOrderIds.has(normalizedOrder.id)) {
      pendingRealtime.set(normalizedOrder.id, normalizedOrder);
      return;
    }

    set((state) => {
      const current = state.orders.find((o) => o.id === normalizedOrder.id);
      // Nada mudou de fato → não mexe no estado (evita re-render à toa)
      if (current && JSON.stringify(current) === JSON.stringify(normalizedOrder)) {
        return state;
      }
      return { orders: mergeDbOrder(state.orders, normalizedOrder) };
    });
  },

  lockOrderEditing: (orderId) => {
    if (orderId) lockedOrderIds.add(orderId);
  },

  unlockOrderEditing: (orderId) => {
    if (!orderId) return;
    lockedOrderIds.delete(orderId);
    const pending = pendingRealtime.get(orderId);
    if (pending) {
      pendingRealtime.delete(orderId);
      get().upsertOrderRealtime(pending);
    }
  },

  removeOrderRealtime: (orderId) => {
    set((state) => ({
      orders: state.orders.filter((order) => order.id !== orderId),
    }));
  },

  subscribeToEventOrders: (eventId) => {
    let disposed = false;
    let syncing = false;
    const reconcile = async () => {
      if (disposed || syncing || document.hidden) return;
      syncing = true;
      try {
        const versions = await fetchEventOrderVersions(eventId);
        if (disposed) return;
        const current = get().orders.filter((order) => order.event_id === eventId);
        const fresh = await fetchChangedEventOrders(eventId, changedOrderIds(current, versions));
        if (disposed) return;
        for (const order of fresh) {
          const existing = get().orders.find((item) => item.id === order.id);
          get().upsertOrderRealtime({ ...existing, ...order });
        }
        const serverIds = new Set(versions.map((order) => order.id));
        for (const order of current) {
          if (!serverIds.has(order.id) && !lockedOrderIds.has(order.id)) get().removeOrderRealtime(order.id);
        }
      } catch (error) {
        console.error('Error reconciling event orders:', error);
      } finally {
        syncing = false;
      }
    };
    const interval = setInterval(reconcile, 60000);
    const onVisible = () => { if (!document.hidden) void reconcile(); };
    document.addEventListener('visibilitychange', onVisible);
    const channel = supabase
      .channel(`event-orders-${eventId}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'orders', filter: `event_id=eq.${eventId}` },
        async (payload: RealtimePostgresChangesPayload<{ id: string; event_id: string }>) => {
          try {
            if (payload.eventType === 'DELETE') {
              const deletedId = payload.old?.id;
              if (deletedId) get().removeOrderRealtime(deletedId);
              return;
            }

            const orderId = payload.new?.id;
            if (!orderId) return;

            const freshOrder = await fetchDbOrderById(orderId);
            if (freshOrder) {
              get().upsertOrderRealtime(freshOrder);
            }
          } catch (error) {
            console.error('Error syncing realtime order:', error);
          }
        }
      )
      .subscribe();

    return () => {
      disposed = true;
      clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisible);
      supabase.removeChannel(channel);
    };
  },
}));
