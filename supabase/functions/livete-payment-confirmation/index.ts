import { withAccessLog } from "../_shared/withAccessLog.ts";
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { grantSelfserviceCashback } from "../_shared/selfservice-cashback.ts";
import { offerHoldActive } from "../_shared/size-offer-pix.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version',
};

function typingDelay(text: string): number {
  const chars = text.length;
  const seconds = Math.max(2, Math.min(8, chars / 40));
  return Math.round(seconds * (0.8 + Math.random() * 0.4) * 1000);
}

function sleep(ms: number) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

serve(withAccessLog("livete-payment-confirmation", async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders });

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const supabaseKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const supabase = createClient(supabaseUrl, supabaseKey);

    const { orderId } = await req.json();

    if (!orderId) {
      return new Response(JSON.stringify({ error: 'orderId required' }), {
        status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    // 1. Fetch order with products
    const { data: order } = await supabase
      .from('orders')
      .select('id, products, event_id, customer_id, is_paid, stage, free_shipping, shipping_cost, discount_type, discount_value, delivery_method, size_offer_hold')
      .eq('id', orderId)
      .single();

    if (!order) {
      console.log(`[livete-payment-confirmation] Order ${orderId} not found`);
      return new Response(JSON.stringify({ handled: false, reason: 'order_not_found' }), {
        status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    // Only for event orders (live commerce)
    if (!order.event_id) {
      console.log(`[livete-payment-confirmation] Order ${orderId} is not an event order, skipping`);
      return new Response(JSON.stringify({ handled: false, reason: 'not_event_order' }), {
        status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    if (!order.is_paid && order.stage !== 'paid') return new Response(JSON.stringify({ handled: false, reason: 'not_paid' }), { headers: corsHeaders });
    // Ofertas por tamanho: pagamento que chegou depois do lote esgotado fica com a equipe (trocar ou estornar).
    // Nada de "pagamento confirmado" automático nem cashback enquanto o pedido estiver marcado.
    if (offerHoldActive((order as any).size_offer_hold)) {
      console.log(`[livete-payment-confirmation] Order ${orderId} pago após lote esgotado — confirmação automática retida`);
      return new Response(JSON.stringify({ handled: false, reason: 'size_offer_hold' }), {
        status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }
    let selfserviceCb: any;
    try { selfserviceCb = await grantSelfserviceCashback(supabase, orderId); }
    catch (error) {
      console.error('[livete-payment-confirmation] cashback verification:', String(error));
      const { data: ev } = await supabase.from('events').select('operation_mode').eq('id', order.event_id).maybeSingle();
      if (ev?.operation_mode !== 'whatsapp_autoatendimento') throw error;
      // Payment is already confirmed; inability to verify credit must not silence it.
      selfserviceCb = { applicable: true, pending: true };
    }

    // 1.5 Idempotency claim: only ONE confirmation message per order, ever.
    const { error: claimError } = selfserviceCb?.applicable ? { error: null } : await supabase
      .from('livete_payment_confirmation_sent')
      .insert({ order_id: orderId });

    if (claimError) {
      console.log(`[livete-payment-confirmation] Duplicate suppressed for order ${orderId}: ${claimError.message}`);
      return new Response(JSON.stringify({ handled: false, reason: 'already_sent' }), {
        status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    // Release the claim if we bail out before actually sending
    const releaseClaim = async () => {
      if (selfserviceCb?.applicable) return;
      await supabase.from('livete_payment_confirmation_sent').delete().eq('order_id', orderId);
    };

    // 2. Get customer phone
    const { data: customer } = await supabase
      .from('customers')
      .select('whatsapp, instagram_handle')
      .eq('id', order.customer_id)
      .single();

    if (!customer?.whatsapp) {
      console.log(`[livete-payment-confirmation] No WhatsApp for customer of order ${orderId}`);
      await releaseClaim();
      return new Response(JSON.stringify({ handled: false, reason: 'no_whatsapp' }), {
        status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const phone = customer.whatsapp.replace(/\D/g, '');
    const fullPhone = phone.startsWith('55') ? phone : `55${phone}`;

    // 3. Get customer name
    let customerName = customer.instagram_handle || '';
    if (customerName.startsWith('@')) customerName = customerName.slice(1);
    if (!customerName) customerName = 'Cliente';

    // 4. Build product confirmation list
    const products = (order.products as any[]) || [];
    if (products.length === 0) {
      console.log(`[livete-payment-confirmation] Order ${orderId} has no products`);
      await releaseClaim();
      return new Response(JSON.stringify({ handled: false, reason: 'no_products' }), {
        status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    // Produto em UMA linha por item (formato aprovado): *1. Título — Cor — Tamanho*
    const productLines = products
      .map((p: any, i: number) => {
        const desc = [p.color, p.size].filter(Boolean).join(" ") || p.variant || "";
        const qty = Number(p.quantity || 1);
        return `*${i + 1}. ${p.title || "Produto"}${desc ? ` — ${desc}` : ""}*${qty > 1 ? ` (${qty}x)` : ""}`;
      })
      .join("\n");

    // 4.5 Cashback de 10% sobre o valor REALMENTE pago (já com desconto/PIX)
    const subtotal = products.reduce(
      (s: number, p: any) => s + (Number(p.price) || 0) * (Number(p.quantity) || 1), 0);
    const discount = order.discount_type === 'percentage'
      ? subtotal * (Number(order.discount_value || 0) / 100)
      : Number(order.discount_value || 0);
    const shipping = order.free_shipping ? 0 : Number(order.shipping_cost || 0);
    const paidTotal = Math.max(0, subtotal - discount + shipping);

    const fmt = (v: number) => `R$ ${v.toFixed(2).replace('.', ',')}`;
    const phoneSuffix8 = fullPhone.slice(-8);
    let cashbackLine = '';
    try {
      if (selfserviceCb?.applicable) {
        cashbackLine = selfserviceCb.pending ? '\n\n💰 Seu cashback está em conferência.' : `\n\n💰 *Você ganhou ${fmt(Number(selfserviceCb.cashback_amount))} de cashback* para sua próxima compra acima de *${fmt(Number(selfserviceCb.min_purchase))}* em *PRODUTOS FORA DE PROMOÇÃO*. Pode usar ainda nesta live. Válido até *${new Date(selfserviceCb.expires_at).toLocaleDateString("pt-BR")}*`;
      } else {
      // Já existe cashback ativo recente? Não duplica.
      const { data: existingCb } = await supabase
        .from('internal_cashback')
        .select('coupon_code, cashback_amount, min_purchase, expires_at')
        .ilike('customer_phone', `%${phoneSuffix8}`)
        .eq('is_used', false)
        .gte('expires_at', new Date().toISOString())
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();

      let cb = existingCb;
      if (!cb) {
        const amount = Math.round(paidTotal * 0.10 * 100) / 100;
        if (amount > 0) {
          const { data: cfg } = await supabase
            .from('pos_cashback_config')
            .select('min_purchase_multiplier, validity_days, code_prefix')
            .is('store_id', null)
            .maybeSingle();
          const minPurchase = Math.round(amount * Number(cfg?.min_purchase_multiplier || 1.5) * 100) / 100;
          const expiresAt = new Date(Date.now() + Number(cfg?.validity_days || 60) * 86400 * 1000).toISOString();
          const code = `${cfg?.code_prefix || 'CB'}-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
          const { data: inserted } = await supabase
            .from('internal_cashback')
            .insert({
              coupon_code: code,
              cashback_amount: amount,
              min_purchase: minPurchase,
              customer_phone: fullPhone,
              customer_name: customerName,
              expires_at: expiresAt,
              origin_type: 'live_order',
            })
            .select('coupon_code, cashback_amount, min_purchase, expires_at')
            .maybeSingle();
          cb = inserted;
          if (!cb) {
            // Inserção ignorada pelo banco: a mesma compra já gerou cashback pelo PDV.
            const { data: again } = await supabase.from('internal_cashback')
              .select('coupon_code, cashback_amount, min_purchase, expires_at')
              .ilike('customer_phone', `%${phoneSuffix8}`).eq('is_used', false)
              .order('created_at', { ascending: false }).limit(1).maybeSingle();
            cb = again;
          }
        }
      }

      if (cb) {
        cashbackLine =
          `\n\n💰 *Você ganhou ${fmt(Number(cb.cashback_amount))} de cashback* para sua próxima compra acima de *${fmt(Number(cb.min_purchase))}* em *PRODUTOS FORA DE PROMOÇÃO*. Válido até *${new Date(cb.expires_at).toLocaleDateString("pt-BR")}*`;
      }
      }
    } catch (err) {
      console.error('[livete-payment-confirmation] cashback error:', err);
    }

    // 5. Build confirmation message (texto aprovado)
    // Link da área de acompanhamento do envio (código próprio nosso, sem citar transportadora).
    // O registro é criado a partir da VENDA no PDV (pos_sales), que guarda o
    // id do pedido da live em `source_order_id` — por isso a busca é em duas
    // etapas. Envio unificado: seguimos `merged_into_id` até o pedido principal.
    let trackingLine = '';
    try {
      let ship: any = null;
      // A venda no PDV (e o rastreio) pode nascer até ~40 s depois do pagamento
      // (ex.: pagamento marcado manualmente). Esperamos até ~48 s antes de desistir.
      for (let attempt = 0; attempt < 13 && !ship; attempt++) {
        if (attempt > 0) await new Promise((r) => setTimeout(r, 4000));
        const saleIds: string[] = [orderId];
        const { data: linkedSale } = await supabase
          .from('pos_sales')
          .select('id')
          .eq('source_order_id', orderId)
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle();
        if (linkedSale?.id) saleIds.unshift(linkedSale.id);

        for (const sid of saleIds) {
          const { data } = await supabase
            .from('shipment_simulations')
            .select('id, tracking_code, merged_into_id')
            .eq('sale_id', sid)
            .maybeSingle();
          if (data) { ship = data; break; }
        }
      }

      let guard = 0;
      while (ship?.merged_into_id && guard < 5) {
        const { data: parent } = await supabase
          .from('shipment_simulations')
          .select('id, tracking_code, merged_into_id')
          .eq('id', ship.merged_into_id)
          .maybeSingle();
        if (!parent) break;
        ship = parent;
        guard += 1;
      }
      if (ship?.tracking_code) {
        trackingLine = `\n\n🚚 *LINK DE RASTREIO DO PEDIDO:*\n\nhttps://checkout.bananacalcados.com.br/rastreio/${ship.tracking_code}`;
      }
    } catch (err) {
      console.error('[livete-payment-confirmation] tracking link error:', err);
    }

    const message = `Oi ${customerName}! Pagamento confirmado ✅\n\n` +
      `Confira seu pedido:\n\n` +
      `${productLines}` + cashbackLine + `\n\n` +
      `📦 Seu pedido seguirá para a expedição.` + trackingLine + `\n\n` +
      `Está tudo correto? Responda *SIM* para confirmar ou avise o que precisa ser corrigido 😊`;


    // 6. Resolve the WhatsApp instance to send from.
    //    Conversa = (telefone + instância): no modo WhatsApp a live pode não ter
    //    instância fixa (`events.whatsapp_number_id` vazio), então caímos para
    //    a instância onde a cliente realmente conversou conosco.
    const suffix8 = fullPhone.slice(-8);
    const { data: event } = await supabase
      .from('events')
      .select('whatsapp_number_id, operation_mode')
      .eq('id', order.event_id)
      .single();

    let sendNumberId: string | null = null;
    let resolvedVia = 'event';

    // 6a. Instância onde a cliente REALMENTE falou conosco (última mensagem
    //     RECEBIDA). Usar a última mensagem de qualquer direção fazia o envio
    //     cair numa instância Meta (disparo/automação) enquanto a conversa viva
    //     era da uazapi — o guard devolvia 409 e a confirmação não chegava.
    const { data: lastIn } = await supabase
      .from('whatsapp_messages')
      .select('whatsapp_number_id')
      .like('phone', `%${suffix8}`)
      .eq('direction', 'incoming')
      .not('whatsapp_number_id', 'is', null)
      .not('message', 'like', '💬 Comentário%')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (lastIn?.whatsapp_number_id) {
      sendNumberId = lastIn.whatsapp_number_id;
      resolvedVia = 'last_incoming';
    }

    // 6a-bis. Sem mensagem recebida: usa a última conversa (qualquer direção).
    if (!sendNumberId) {
      const { data: lastMsg } = await supabase
        .from('whatsapp_messages')
        .select('whatsapp_number_id')
        .like('phone', `%${suffix8}`)
        .not('whatsapp_number_id', 'is', null)
        .not('message', 'like', '💬 Comentário%')
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      if (lastMsg?.whatsapp_number_id) {
        sendNumberId = lastMsg.whatsapp_number_id;
        resolvedVia = 'last_conversation';
      }
    }


    // 6b. Clique no link /zap da live (atribuição explícita)
    if (!sendNumberId) {
      const { data: click } = await supabase
        .from('live_whatsapp_clicks')
        .select('whatsapp_number_id')
        .eq('event_id', order.event_id)
        .like('phone', `%${suffix8}`)
        .not('whatsapp_number_id', 'is', null)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      if (click?.whatsapp_number_id) {
        sendNumberId = click.whatsapp_number_id;
        resolvedVia = 'zap_click';
      }
    }

    // 6c. Instância fixa do evento
    if (!sendNumberId && event?.whatsapp_number_id) {
      sendNumberId = event.whatsapp_number_id;
      resolvedVia = 'event';
    }

    if (!sendNumberId) {
      console.log(`[livete-payment-confirmation] No WhatsApp number for event of order ${orderId}`);
      await releaseClaim();
      return new Response(JSON.stringify({ handled: false, reason: 'no_whatsapp_number' }), {
        status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const { data: wnData } = await supabase
      .from('whatsapp_numbers')
      .select('provider, phone_number_id, is_active, label')
      .eq('id', sendNumberId)
      .single();

    if (wnData && wnData.is_active === false && event?.whatsapp_number_id && event.whatsapp_number_id !== sendNumberId) {
      // Instância do histórico está desligada: usa a do evento.
      sendNumberId = event.whatsapp_number_id;
      resolvedVia = 'event_fallback_inactive';
    }

    let wn = wnData;
    if (resolvedVia === 'event_fallback_inactive') {
      const { data: wn2 } = await supabase
        .from('whatsapp_numbers')
        .select('provider, phone_number_id, is_active, label')
        .eq('id', sendNumberId)
        .single();
      wn = wn2;
    }
    const provider = String(wn?.provider || '');
    console.log(`[livete-payment-confirmation] order ${orderId} → instance ${sendNumberId} (${wn?.label || ''}/${provider}) via ${resolvedVia}`);

    // 6d. Modo whatsapp_autoatendimento: a confirmação entra na fila anti-spam
    //     (intervalo por instância + retry). Se a fila falhar, cai no envio
    //     direto logo abaixo — nunca em "não enviar".
    if (event?.operation_mode === 'whatsapp_autoatendimento') {
      try {
        const { error: qErr } = await supabase.rpc('selfservice_queue_enqueue', {
          p_message_key: `payconf:${orderId}`,
          p_event_id: order.event_id,
          p_order_id: orderId,
          p_kind: 'payment_confirmation',
          p_phone: fullPhone,
          p_whatsapp_number_id: sendNumberId,
          p_payload: { text: message },
        });
        if (!qErr) {
          fetch(`${supabaseUrl}/functions/v1/selfservice-message-worker`, {
            method: 'POST',
            headers: { 'Authorization': `Bearer ${supabaseKey}`, 'Content-Type': 'application/json' },
            body: '{}',
          }).catch(() => {});
          await supabase.from('orders').update({ stage_atendimento: 'aguardando_confirmacao_pedido' }).eq('id', orderId);
          await supabase.from('ai_conversation_logs').insert({
            order_id: orderId,
            phone: fullPhone,
            stage: 'aguardando_confirmacao_pedido',
            message_out: message,
            ai_decision: 'payment_confirmation_queued',
            tool_called: 'livete-payment-confirmation',
            provider: 'system',
          });
          console.log(`[livete-payment-confirmation] Queued confirmation to ${fullPhone} for order ${orderId}`);
          return new Response(JSON.stringify({ handled: true, queued: true }), {
            status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
        }
        console.error('[livete-payment-confirmation] enqueue falhou, caindo no envio direto:', qErr);
      } catch (qEx) {
        console.error('[livete-payment-confirmation] enqueue erro, caindo no envio direto:', qEx);
      }
    }

    // 7. Send with human-like delay
    await sleep(typingDelay(message));

    const headers = { 'Authorization': `Bearer ${supabaseKey}`, 'Content-Type': 'application/json' };

    const doSend = async (numberId: string, prov: string): Promise<Response> => {
      if (prov === 'meta') {
        return await fetch(`${supabaseUrl}/functions/v1/meta-whatsapp-send`, {
          method: 'POST', headers,
          body: JSON.stringify({ phone: fullPhone, message, whatsappNumberId: numberId }),
        });
      }
      const fnBase = prov === 'uazapi' ? 'uazapi' : prov === 'wasender' ? 'wasender' : 'zapi';
      return await fetch(`${supabaseUrl}/functions/v1/${fnBase}-send-message`, {
        method: 'POST', headers,
        body: JSON.stringify({ phone: fullPhone, message, whatsapp_number_id: numberId, whatsappNumberId: numberId }),
      });
    };

    let usedProvider = provider;
    let sendResp = await doSend(sendNumberId, provider);

    // 7b. Guard recusou a instância (409 INSTANCE_MISMATCH): reenvia pela
    //     instância onde a conversa realmente vive (normalmente a uazapi).
    if (sendResp.status === 409) {
      const txt = await sendResp.text().catch(() => '');
      let bound: string | null = null;
      try { bound = JSON.parse(txt)?.bound_instance || null; } catch (_e) { /* ignore */ }
      if (bound && bound !== sendNumberId) {
        const { data: wnBound } = await supabase
          .from('whatsapp_numbers')
          .select('provider, label')
          .eq('id', bound)
          .maybeSingle();
        sendNumberId = bound;
        usedProvider = String(wnBound?.provider || '');
        resolvedVia = 'guard_bound_instance';
        console.log(`[livete-payment-confirmation] retry on bound instance ${bound} (${wnBound?.label || ''}/${usedProvider})`);
        sendResp = await doSend(bound, usedProvider);
      } else {
        console.error(`[livete-payment-confirmation] send failed (409) via ${provider}: ${txt}`);
        await releaseClaim();
        return new Response(JSON.stringify({ handled: false, reason: 'send_failed', status: 409, details: txt }), {
          status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }
    }

    if (!sendResp.ok) {
      const txt = await sendResp.text().catch(() => '');
      console.error(`[livete-payment-confirmation] send failed (${sendResp.status}) via ${usedProvider}: ${txt}`);
      await releaseClaim();
      return new Response(JSON.stringify({ handled: false, reason: 'send_failed', status: sendResp.status, details: txt }), {
        status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    // O ID devolvido pelo provedor é indispensável: os webhooks de entrega e
    // leitura atualizam a mensagem por esse identificador. Sem ele, o chat fica
    // para sempre com um tique mesmo quando a cliente recebeu ou leu.
    const sendData = await sendResp.json().catch(() => ({}));
    const providerMessageId = String(
      sendData?.messageId ||
      sendData?.messageid ||
      sendData?.id ||
      sendData?.data?.messageId ||
      sendData?.data?.messageid ||
      sendData?.data?.id ||
      '',
    ) || null;

    // 8. Save outgoing message
    await supabase.from('whatsapp_messages').insert({
      phone: fullPhone,
      message,
      direction: 'outgoing',
      message_id: providerMessageId,
      status: 'sent',
      whatsapp_number_id: sendNumberId,
    });

    // 9. Update order stage to confirmation pending
    await supabase.from('orders').update({
      stage_atendimento: 'aguardando_confirmacao_pedido',
    }).eq('id', orderId);

    // 10. Log
    await supabase.from('ai_conversation_logs').insert({
      order_id: orderId,
      phone: fullPhone,
      stage: 'aguardando_confirmacao_pedido',
      message_out: message,
      ai_decision: 'payment_confirmation_sent',
      tool_called: 'livete-payment-confirmation',
      provider: 'system',
    });

    console.log(`[livete-payment-confirmation] Sent confirmation to ${fullPhone} for order ${orderId}`);

    return new Response(JSON.stringify({ handled: true }), {
      status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });

  } catch (error) {
    console.error('[livete-payment-confirmation] Error:', error);
    return new Response(JSON.stringify({ error: String(error) }), {
      status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
}));
