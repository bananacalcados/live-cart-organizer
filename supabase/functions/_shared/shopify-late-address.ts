import { parseShopifyAddress } from "./shopify-address.ts";

export type ShopifyLateAddressPlan = {
  saleUpdates: Record<string, any>;
  customerValues: Record<string, any>;
};

const empty = (value: unknown): boolean => value === null || value === undefined
  || (typeof value === "string" && value.trim() === "");
const text = (value: unknown): string => String(value ?? "").trim();
const digits = (value: unknown): string => text(value).replace(/\D/g, "");

function noteValue(notes: any[], ...patterns: RegExp[]): string {
  for (const note of notes || []) {
    const name = String(note?.name || "");
    if (patterns.some((pattern) => pattern.test(name))) return text(note?.value);
  }
  return "";
}

function alreadyFinished(sale: any): boolean {
  const status = text(sale?.status).toLowerCase();
  const cancellation = text(sale?.status_cancelamento).toLowerCase();
  const stage = text(sale?.expedition_stage).toLowerCase();
  const expeditionStatus = text(sale?.expedition_status).toLowerCase();
  return Boolean(sale?.shipped_at || sale?.expedition_finished_at || sale?.expedition_deleted_at)
    || ["cancelled", "canceled", "refunded"].includes(status)
    || cancellation === "cancelado"
    || ["concluido", "concluded", "cancelado", "cancelled"].includes(stage)
    || ["shipped", "delivered", "concluded", "concluido", "cancelled", "cancelado"].includes(expeditionStatus);
}

export function emptyShopifyFields(current: any, desired: Record<string, any>): Record<string, any> {
  const updates: Record<string, any> = {};
  for (const [field, value] of Object.entries(desired)) {
    if (!empty(value) && empty(current?.[field])) updates[field] = value;
  }
  return updates;
}

// Só monta alterações quando a venda não tem CEP nem rua. Nenhum campo preenchido
// é substituído e nenhum cliente/venda novo é criado por esta rotina.
export function buildShopifyLateAddressPlan(sale: any, order: any): ShopifyLateAddressPlan | null {
  const address = order?.shipping_address || order?.billing_address;
  if (!address || typeof address !== "object" || alreadyFinished(sale)) return null;

  const notes = Array.isArray(order?.note_attributes) ? order.note_attributes : [];
  const parsed = parseShopifyAddress(
    address,
    noteValue(notes, /n[uú]mero/i, /^num/i),
    noteValue(notes, /complement/i),
    noteValue(notes, /bairro/i, /neighborhood/i),
  );
  const city = text(address.city) || null;
  const state = text(address.province_code || address.province) || null;
  const cep = digits(address.zip) || null;
  const values = {
    address: parsed.street,
    number: parsed.number,
    address_number: parsed.number,
    complement: parsed.complement,
    neighborhood: parsed.neighborhood,
    city,
    state,
    cep,
  };
  if (Object.values(values).every(empty)) return null;

  const currentShipping = sale?.shipping_address && typeof sale.shipping_address === "object"
    ? sale.shipping_address
    : {};
  const currentStreet = currentShipping.address || currentShipping.street;
  // A condição de entrada exige os dois ausentes; se um deles já existe, não
  // fazemos uma atualização parcial que possa misturar endereços diferentes.
  if (!empty(sale?.customer_cep) || !empty(currentStreet)) return null;

  const nextShipping = { ...currentShipping };
  for (const [field, value] of Object.entries(values)) {
    if (!empty(value) && empty(nextShipping[field])) nextShipping[field] = value;
  }

  const saleUpdates: Record<string, any> = {};
  if (JSON.stringify(nextShipping) !== JSON.stringify(currentShipping)) {
    saleUpdates.shipping_address = nextShipping;
  }
  const saleFields = emptyShopifyFields(sale, {
    customer_cep: cep,
    customer_city: city,
    customer_state: state,
  });
  Object.assign(saleUpdates, saleFields);

  return {
    saleUpdates,
    customerValues: {
      address: parsed.street,
      address_number: parsed.number,
      complement: parsed.complement,
      neighborhood: parsed.neighborhood,
      city,
      state,
      cep,
    },
  };
}

async function saleCepCouldResendMeta(supabase: any, saleId: string): Promise<boolean> {
  const { data, error } = await supabase
    .from("meta_capi_offline_log")
    .select("status, payload_summary")
    .eq("sale_id", saleId)
    .eq("event_name", "Purchase")
    .maybeSingle();
  // Falha na conferência = não arriscar o reenvio. Os demais campos ainda podem
  // ser completados; o CEP da venda fica para uma próxima execução.
  if (error) {
    console.warn("shopify late address: meta log check failed", error.message);
    return true;
  }
  return data?.status === "sent" && !data?.payload_summary?.enriched_resend_at;
}

export async function applyShopifyLateAddress(supabase: any, sale: any, order: any) {
  const plan = buildShopifyLateAddressPlan(sale, order);
  if (!plan) return { updated: false, cepDeferred: false };

  const saleUpdates = { ...plan.saleUpdates };
  let cepDeferred = false;
  if (saleUpdates.customer_cep && await saleCepCouldResendMeta(supabase, sale.id)) {
    delete saleUpdates.customer_cep;
    cepDeferred = true;
  }

  let customerUpdates: Record<string, any> = {};
  if (sale.customer_id) {
    const { data: customer, error } = await supabase
      .from("pos_customers")
      .select("id, address, address_number, complement, neighborhood, city, state, cep")
      .eq("id", sale.customer_id)
      .maybeSingle();
    if (error) throw error;
    if (customer) customerUpdates = emptyShopifyFields(customer, plan.customerValues);
  }

  if (Object.keys(saleUpdates).length) {
    const { error } = await supabase.from("pos_sales").update(saleUpdates).eq("id", sale.id);
    if (error) throw error;
  }
  if (Object.keys(customerUpdates).length) {
    const { error } = await supabase.from("pos_customers").update(customerUpdates).eq("id", sale.customer_id);
    if (error) throw error;
  }

  return {
    updated: Object.keys(saleUpdates).length > 0 || Object.keys(customerUpdates).length > 0,
    cepDeferred,
  };
}
