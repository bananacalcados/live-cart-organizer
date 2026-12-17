// Carrega tudo o que a tela e os documentos do chargeback precisam (venda, itens, nota, envio).
// Só leitura: não grava em vendas, pedidos nem rastreio. Usado por mp-chargeback-panel e
// mp-chargeback-dispute, sempre com o cliente de serviço e depois da checagem de permissão.
import { findDeliveredEvent, isRealDeliveryEvent } from "./delivery-event.ts";
import { fetchFrenetEvents, mergeRealEvents, type RealEvent } from "./frenet-tracking.ts";
import { correiosTrackingRequest, normalizeCorreiosEvents } from "./correios-tracking.ts";
import { createCorreiosFetch, getCorreiosToken } from "./correios.ts";
import type { CbAddress, CbDocData, CbItem } from "./chargeback-pdf.ts";

export const CB_COLS =
  "id, source, source_order_id, source_order_name, customer_name, customer_email, customer_phone, customer_cpf, address_cep, address_number, address_street, address_neighborhood, address_city, address_state, address_complement, amount, chargeback_date, reason, status, contact_notes, pos_sale_id, order_id, customer_unified_id, blocked, blocked_at, gateway, mp_case_id, mp_payment_id, mp_account_id, mp_status, documentation_status, documentation_deadline, coverage_applied, coverage_eligible, mp_reason, mp_last_synced_at, match_status, auto_ban_id, situation, dispute_status, dispute_text, dispute_customer, dispute_files, dispute_sent_at, dispute_sent_by, dispute_response, dispute_claimed_at, dispute_attempt, created_at";
const SALE_COLS =
  "id, created_at, paid_at, total, subtotal, discount, shipping_cost, payment_method, payment_gateway, sale_type, sales_channel, event_id, seller_id, store_id, customer_name, customer_phone, customer_cpf, customer_email, shipping_address, tracking_code, tracking_carrier, shipping_carrier, tracking_url, shipped_at, is_store_pickup, tiny_order_number, source_order_id, mp_account_id, payment_details, status";
const ORDER_COLS =
  "id, created_at, paid_at, products, discount_type, discount_value, free_shipping, shipping_cost, shopify_order_name, event_id, mp_account_id, installments, payment_method_label";

export interface CbContext {
  cb: any;
  doc: CbDocData;
  sale: any | null;
  invoices: Array<{ id: string; modelo: number; numero: string | null; serie: string | null; chave: string | null; data: string | null; valor: number | null; danfe_url: string | null }>;
  /** Envio feito pelo contrato próprio dos Correios (permite consultar recebedor e AR). */
  correiosNative: boolean;
  trackingNote: string | null;
}

const str = (v: unknown) => (v == null ? "" : String(v).trim());
const num = (v: unknown) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));

export function saleOrigin(sale: any, eventName: string | null): string | null {
  if (!sale) return null;
  if (sale.event_id || sale.sale_type === "live") return eventName ? `Live (${eventName})` : "Live";
  const t = str(sale.sale_type).toLowerCase();
  const ch = str(sale.sales_channel).toLowerCase();
  if (ch === "site" || /online|site|shopify/.test(t)) return "Site";
  if (/whats|link|chat/.test(t) || /whats|chat/.test(ch)) return "WhatsApp / link de pagamento";
  return "PDV (loja)";
}

async function correiosRaw(db: any, path: string, init: RequestInit) {
  const first = await getCorreiosToken(db);
  try {
    return await createCorreiosFetch(first.settings, first.token)(path, init);
  } catch (error) {
    if (!/credenciais inválidas|401|403/i.test((error as Error).message)) throw error;
    const renewed = await getCorreiosToken(db, { force: true, settings: first.settings });
    return await createCorreiosFetch(renewed.settings, renewed.token)(path, init);
  }
}

/** Dados de quem recebeu, quando os Correios informam no evento de entrega. */
export function correiosReceiver(payload: any, code: string): { nome?: string; documento?: string; comentario?: string } | null {
  const objects = Array.isArray(payload) ? payload : Array.isArray(payload?.objetos) ? payload.objetos : payload?.codObjeto ? [payload] : [];
  const object = objects.find((o: any) => str(o?.codObjeto).toUpperCase() === code);
  for (const ev of Array.isArray(object?.eventos) ? object.eventos : []) {
    const delivered = isRealDeliveryEvent({ description: ev?.descricao, type: ev?.codigo, status: ev?.tipo }, "Correios");
    const r = ev?.recebedor;
    if (!delivered || !r || typeof r !== "object") continue;
    const out = { nome: str(r.nome), documento: str(r.documento), comentario: str(r.comentario) };
    if (out.nome || out.documento || out.comentario) return Object.fromEntries(Object.entries(out).filter(([, v]) => v)) as any;
  }
  return null;
}

/** Comprovante de recebimento (AR digital) dos Correios. Devolve a imagem só se a API entregar uma. */
export async function fetchCorreiosAr(db: any, code: string): Promise<{ image: { contentType: string; base64: string; dataBaixa: string | null } | null; note: string }> {
  try {
    const data = await correiosRaw(db, `/srorastro/v1/ar-digital?objetos=${encodeURIComponent(code)}`, { method: "GET", headers: { "Accept-Language": "pt-BR" } });
    const list = Array.isArray(data) ? data : data ? [data] : [];
    const hit = list.find((i: any) => str(i?.objeto).toUpperCase() === code && str(i?.imagemBase64));
    if (hit) return { image: { contentType: str(hit.contentType) || "image/jpeg", base64: str(hit.imagemBase64), dataBaixa: str(hit.dataBaixa) || null }, note: "Imagem do aviso de recebimento devolvida pelos Correios." };
    return { image: null, note: "Os Correios responderam sem imagem de aviso de recebimento para este objeto." };
  } catch (e) {
    return { image: null, note: `Os Correios não devolveram aviso de recebimento: ${str((e as Error).message).slice(0, 180)}` };
  }
}

export async function loadChargebackContext(db: any, id: string, opts: { freshTracking?: boolean } = {}): Promise<CbContext | null> {
  const { data: cb, error } = await db.from("chargebacks").select(CB_COLS).eq("id", id).maybeSingle();
  if (error) throw new Error(error.message);
  if (!cb) return null;

  const [saleRes, orderRes] = await Promise.all([
    cb.pos_sale_id ? db.from("pos_sales").select(SALE_COLS).eq("id", cb.pos_sale_id).maybeSingle() : Promise.resolve({ data: null }),
    cb.order_id ? db.from("orders").select(ORDER_COLS).eq("id", cb.order_id).maybeSingle() : Promise.resolve({ data: null }),
  ]);
  const sale = saleRes.data ?? null;
  const order = orderRes.data ?? null;
  const accountId = cb.mp_account_id || sale?.mp_account_id || order?.mp_account_id || null;
  const eventId = sale?.event_id || order?.event_id || null;
  const fiscalFilter = [cb.pos_sale_id ? `pos_sale_id.eq.${cb.pos_sale_id}` : "", cb.order_id ? `order_id.eq.${cb.order_id}` : ""].filter(Boolean).join(",");

  const none = Promise.resolve({ data: null as any });
  const [itemsRes, sellerRes, storeRes, eventRes, fiscalRes, simRes, csRes, acctRes, payRes] = await Promise.all([
    sale ? db.from("pos_sale_items").select("product_name, variant_name, size, sku, quantity, unit_price, total_price").eq("sale_id", sale.id).order("created_at") : none,
    sale?.seller_id ? db.from("pos_sellers").select("name").eq("id", sale.seller_id).maybeSingle() : none,
    sale?.store_id ? db.from("pos_stores").select("name").eq("id", sale.store_id).maybeSingle() : none,
    eventId ? db.from("events").select("name").eq("id", eventId).maybeSingle() : none,
    fiscalFilter
      ? db.from("fiscal_documents").select("id, modelo, numero, serie, chave_acesso, data_autorizacao, valor_total, danfe_url, finalidade")
          .or(fiscalFilter).eq("status", "authorized").order("modelo").order("created_at", { ascending: false }).limit(10)
      : none,
    sale ? db.from("shipment_simulations").select("real_tracking_code, real_carrier, real_events, delivered_at, real_service_code, fulfillment, posted_at").eq("sale_id", sale.id).maybeSingle() : none,
    sale ? db.from("correios_shipments").select("codigo_objeto, servico_nome, status").or(`sale_id.eq.${sale.id},sale_ids.cs.{${sale.id}}`).not("status", "in", "(cancelada,erro)").limit(1) : none,
    accountId ? db.from("mercadopago_accounts").select("name, cnpj").eq("id", accountId).maybeSingle() : none,
    db.from("chargebacks").select("pay:mp_payload->payment").eq("id", id).maybeSingle(),
  ]);

  const pay = payRes.data?.pay ?? null;
  const items: CbItem[] = (itemsRes.data || []).map((i: any) => ({
    name: str(i.product_name), variant: [str(i.variant_name), i.size && !str(i.variant_name).includes(str(i.size)) ? str(i.size) : ""].filter(Boolean).join(" / "),
    sku: str(i.sku), quantity: Number(i.quantity) || 0, unit_price: Number(i.unit_price) || 0,
    total: num(i.total_price) ?? (Number(i.unit_price) || 0) * (Number(i.quantity) || 0),
  }));
  if (items.length === 0 && Array.isArray(order?.products)) {
    for (const p of order.products) {
      const q = Number(p?.quantity) || 0, price = Number(p?.price) || 0;
      items.push({ name: str(p?.title), variant: str(p?.variant), sku: str(p?.sku), quantity: q, unit_price: price, total: q * price });
    }
  }

  const sa = sale?.shipping_address && typeof sale.shipping_address === "object" ? sale.shipping_address : null;
  const address: CbAddress | null = sa
    ? { name: str(sa.full_name), cep: str(sa.cep), street: str(sa.address), number: str(sa.number), complement: str(sa.complement), neighborhood: str(sa.neighborhood), city: str(sa.city), state: str(sa.state) }
    : (cb.address_street || cb.address_cep)
      ? { cep: str(cb.address_cep), street: str(cb.address_street), number: str(cb.address_number), complement: str(cb.address_complement), neighborhood: str(cb.address_neighborhood), city: str(cb.address_city), state: str(cb.address_state) }
      : null;

  const invoices = (fiscalRes.data || []).filter((f: any) => f.finalidade == null || Number(f.finalidade) === 1).map((f: any) => ({
    id: f.id, modelo: Number(f.modelo), numero: f.numero != null ? String(f.numero) : null, serie: f.serie != null ? String(f.serie) : null,
    chave: f.chave_acesso || null, data: f.data_autorizacao || null, valor: num(f.valor_total), danfe_url: f.danfe_url || null,
  }));
  const invoice = invoices.find((i: any) => i.modelo === 55) || invoices[0] || null;

  // Envio
  const sim = simRes.data ?? null;
  const cs = Array.isArray(csRes.data) ? csRes.data[0] : null;
  let shipment: CbDocData["shipment"] = null;
  let correiosNative = false;
  let trackingNote: string | null = null;
  if (sale) {
    const code = str(sim?.real_tracking_code) || str(sale.tracking_code);
    const carrier = str(sim?.real_carrier) || str(sale.tracking_carrier) || str(sale.shipping_carrier);
    const pickup = !!sale.is_store_pickup || /retirada/i.test(carrier);
    correiosNative = !!cs && str(cs.codigo_objeto).toUpperCase() === code.toUpperCase() && !!code;
    let events: RealEvent[] = Array.isArray(sim?.real_events) ? sim.real_events : [];
    let receiver: any = null;
    if (opts.freshTracking && code && !pickup) {
      try {
        if (correiosNative) {
          const request = correiosTrackingRequest(code);
          const raw = await correiosRaw(db, request.path, request.init);
          const fresh = normalizeCorreiosEvents(raw, code.toUpperCase());
          if (fresh.length) events = mergeRealEvents(events, fresh);
          receiver = correiosReceiver(raw, code.toUpperCase());
        } else if (!findDeliveredEvent(events, carrier)) {
          const fetched = await fetchFrenetEvents(code, sim?.real_service_code, { carrier, trackingUrl: sale.tracking_url });
          if (fetched?.events?.length) events = mergeRealEvents(events, fetched.events);
        }
      } catch (e) {
        trackingNote = `Não foi possível atualizar o rastreio agora (${str((e as Error).message).slice(0, 120)}); o documento usa o último histórico guardado.`;
      }
    }
    events = [...events].filter((e) => e?.at && e?.description).sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime());
    const delivered = findDeliveredEvent(events, carrier);
    if (code || carrier || pickup) {
      shipment = {
        carrier: carrier || null, code: code || null, service: str(cs?.servico_nome) || carrier || null,
        shipped_at: sale.shipped_at || sim?.posted_at || null,
        delivered_at: delivered?.at || sim?.delivered_at || null, delivered_location: delivered?.location || null,
        pickup, receiver,
        events: events.map((e) => ({ at: e.at, description: str(e.description), location: str(e.location), delivered: !!delivered && e === delivered })),
      };
    }
  }

  const productsTotal = items.reduce((s, i) => s + i.total, 0);
  const orderNumber = (str(cb.source_order_name) && !/^MP \d+$/.test(str(cb.source_order_name)) ? str(cb.source_order_name) : "")
    || str(sale?.tiny_order_number) || str(order?.shopify_order_name)
    || (cb.order_id || cb.pos_sale_id ? String(cb.order_id || cb.pos_sale_id).slice(0, 8).toUpperCase() : "");
  const doc: CbDocData = {
    case_id: cb.mp_case_id || null, payment_id: cb.mp_payment_id || null, amount: num(cb.amount), chargeback_date: cb.chargeback_date || null,
    order_number: orderNumber || null, order_date: sale?.paid_at || sale?.created_at || order?.paid_at || order?.created_at || null,
    origin: saleOrigin(sale, eventRes.data?.name || null) || (order ? "Live" : null),
    seller: sellerRes.data?.name || null, store: storeRes.data?.name || null,
    customer: {
      name: str(sale?.customer_name) || str(cb.customer_name), cpf: str(sale?.customer_cpf) || str(cb.customer_cpf),
      phone: str(sale?.customer_phone) || str(cb.customer_phone), email: str(sale?.customer_email) || str(cb.customer_email),
    },
    address, items,
    subtotal: sale ? num(sale.subtotal) ?? productsTotal : items.length ? productsTotal : null,
    discount: sale ? num(sale.discount) : null,
    shipping: sale ? num(sale.shipping_cost) : order ? (order.free_shipping ? 0 : num(order.shipping_cost)) : null,
    total: sale ? num(sale.total) : num(pay?.transaction_amount),
    payment: {
      method: str(sale?.payment_method) || str(order?.payment_method_label) || str(pay?.payment_method_id) || null,
      installments: num(pay?.installments) ?? num(sale?.payment_details?.installments) ?? num(order?.installments),
      date_approved: pay?.date_approved || sale?.paid_at || null,
      card_last4: str(pay?.card?.last_four_digits) || null,
    },
    invoice: invoice ? { numero: invoice.numero, serie: invoice.serie, chave: invoice.chave, data: invoice.data } : null,
    shipment,
    account: acctRes.data ? { name: acctRes.data.name || null, cnpj: acctRes.data.cnpj || null } : null,
  };
  return { cb, doc, sale, invoices, correiosNative, trackingNote };
}

/** DANFE em PDF guardada no sistema. Nunca gera nota nova. */
export async function loadDanfePdf(db: any, ctx: CbContext): Promise<{ bytes: Uint8Array; numero: string | null } | { error: string }> {
  const inv = ctx.invoices.find((i) => i.modelo === 55) || ctx.invoices[0];
  if (!inv) return { error: "Esta venda não tem nota fiscal autorizada no sistema." };
  const isPdf = (b: Uint8Array) => b.length > 4 && b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46;
  if (inv.chave) {
    const { data } = await db.storage.from("fiscal-documents").download(`danfe/${inv.chave}.pdf`);
    if (data) { const bytes = new Uint8Array(await data.arrayBuffer()); if (isPdf(bytes)) return { bytes, numero: inv.numero }; }
  }
  if (inv.danfe_url && /^https:\/\//i.test(inv.danfe_url)) {
    try {
      const res = await fetch(inv.danfe_url, { signal: AbortSignal.timeout(20000) });
      if (res.ok) { const bytes = new Uint8Array(await res.arrayBuffer()); if (isPdf(bytes)) return { bytes, numero: inv.numero }; }
      else await res.text().catch(() => "");
    } catch { /* cai no aviso abaixo */ }
  }
  return { error: `A nota nº ${inv.numero ?? "-"} (${inv.modelo === 65 ? "NFC-e" : "NF-e"}) não tem o PDF guardado no sistema. Baixe a DANFE pela tela da venda e anexe manualmente.` };
}
