// Dados pessoais do checkout por link do PDV.
// A tela salva em payment_details; estas funções espelham apenas valores válidos
// nas colunas da venda e, após o pagamento, na ficha transacional do cliente.

export const POS_SALE_PROGRESSION_SELECT = "status, subtotal, discount, payment_details";

export function loadPosSaleProgression(supabase: any, saleId: string) {
  return supabase.from("pos_sales").select(POS_SALE_PROGRESSION_SELECT).eq("id", saleId).maybeSingle();
}

export function posSaleTotalWithShipping(
  sale: { discount?: number | string | null },
  items: Array<{ unit_price?: number | string | null; quantity?: number | string | null }>,
  shipping: unknown,
) {
  const subtotal = (items || []).reduce((sum, item) => sum + Number(item.unit_price || 0) * Number(item.quantity || 0), 0);
  const freight = Math.max(0, Number(shipping) || 0);
  return Math.round((subtotal - Number(sale.discount || 0) + freight) * 100) / 100;
}

export interface PosCheckoutCustomer {
  name: string;
  cpf: string;
  email: string;
  phone: string;
  cep: string;
  address: string;
  addressNumber: string;
  complement: string;
  neighborhood: string;
  city: string;
  state: string;
}

const digits = (value: unknown) => String(value ?? "").replace(/\D/g, "");
const text = (value: unknown, max = 160) => typeof value === "string" ? value.trim().slice(0, max) : "";
const firstText = (max: number, ...values: unknown[]) => {
  for (const value of values) {
    const found = text(value, max);
    if (found) return found;
  }
  return "";
};

function validCpf(value: unknown): string {
  const cpf = digits(value);
  if (cpf.length !== 11 || /^(\d)\1{10}$/.test(cpf)) return "";
  for (let t = 9; t <= 10; t++) {
    let sum = 0;
    for (let i = 0; i < t; i++) sum += Number(cpf[i]) * (t + 1 - i);
    const check = (sum * 10) % 11 % 10;
    if (check !== Number(cpf[t])) return "";
  }
  return cpf;
}

function validEmail(value: unknown): string {
  const email = text(value, 254);
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : "";
}

function validPhone(value: unknown): string {
  const phone = digits(value);
  return phone.length >= 10 && phone.length <= 13 ? phone : "";
}

function validCep(value: unknown): string {
  const cep = digits(value);
  return cep.length === 8 ? cep : "";
}

function validState(value: unknown): string {
  const state = text(value, 2).toUpperCase();
  return /^[A-Z]{2}$/.test(state) ? state : "";
}

export function checkoutCustomerFromSale(sale: any): PosCheckoutCustomer {
  const pd = (sale?.payment_details && typeof sale.payment_details === "object") ? sale.payment_details : {};
  const addr = (sale?.shipping_address && typeof sale.shipping_address === "object") ? sale.shipping_address : {};
  return {
    name: firstText(120, pd.customer_name, sale?.customer_name),
    cpf: validCpf(firstText(20, pd.customer_cpf, sale?.customer_cpf)),
    email: validEmail(firstText(254, pd.customer_email, sale?.customer_email)),
    phone: validPhone(firstText(30, pd.customer_phone, sale?.customer_phone)),
    cep: validCep(firstText(20, pd.customer_cep, sale?.customer_cep, addr.cep, addr.zip, addr.zip_code)),
    address: firstText(160, pd.customer_address, addr.address, addr.address1, addr.logradouro, addr.street),
    addressNumber: firstText(30, pd.customer_address_number, addr.number, addr.numero, addr.street_number),
    complement: firstText(100, pd.customer_complement, addr.complement, addr.complemento),
    neighborhood: firstText(100, pd.customer_neighborhood, addr.neighborhood, addr.bairro),
    city: firstText(100, pd.customer_city, sale?.customer_city, addr.city, addr.cidade),
    state: validState(firstText(2, pd.customer_state, sale?.customer_state, addr.state, addr.uf, addr.province_code)),
  };
}

/** Só devolve campos com valor: uma etapa vazia nunca apaga o que já existe. */
export function checkoutCustomerSalePatch(customer: PosCheckoutCustomer): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  if (customer.name) patch.customer_name = customer.name;
  if (customer.phone) patch.customer_phone = customer.phone;
  if (customer.cpf) patch.customer_cpf = customer.cpf;
  if (customer.email) patch.customer_email = customer.email;
  if (customer.cep) patch.customer_cep = customer.cep;
  if (customer.city) patch.customer_city = customer.city;
  if (customer.state) patch.customer_state = customer.state;
  if (customer.cep || customer.address || customer.addressNumber || customer.complement || customer.neighborhood || customer.city || customer.state) {
    patch.shipping_address = {
      ...(customer.cep ? { cep: customer.cep } : {}),
      ...(customer.address ? { address: customer.address } : {}),
      ...(customer.addressNumber ? { number: customer.addressNumber } : {}),
      ...(customer.complement ? { complement: customer.complement } : {}),
      ...(customer.neighborhood ? { neighborhood: customer.neighborhood } : {}),
      ...(customer.city ? { city: customer.city } : {}),
      ...(customer.state ? { state: customer.state } : {}),
    };
  }
  return patch;
}

function customerRow(customer: PosCheckoutCustomer): Record<string, string> {
  const row: Record<string, string> = {};
  if (customer.name) row.name = customer.name;
  if (customer.cpf) row.cpf = customer.cpf;
  if (customer.email) row.email = customer.email;
  if (customer.phone) row.whatsapp = customer.phone;
  if (customer.cep) row.cep = customer.cep;
  if (customer.address) row.address = customer.address;
  if (customer.addressNumber) row.address_number = customer.addressNumber;
  if (customer.complement) row.complement = customer.complement;
  if (customer.neighborhood) row.neighborhood = customer.neighborhood;
  if (customer.city) row.city = customer.city;
  if (customer.state) row.state = customer.state;
  return row;
}

/**
 * Grava a ficha depois do pagamento, inclusive quando a cliente já fechou a tela.
 * A ficha já ligada à venda tem prioridade; sem ela, CPF é a identidade forte.
 * Nunca usa telefone para injetar um CPF em outra ficha.
 */
export async function persistPosCheckoutCustomer(supabase: any, sale: any) {
  const customer = checkoutCustomerFromSale(sale);
  // Venda sem CPF/e-mail/endereço não regrava ficha: evita trocar um nome já
  // conhecido por "Cliente" ou por um identificador antigo do link.
  if (!customer.cpf && !customer.email && !customer.cep && !customer.address) {
    return { customerId: sale?.customer_id || null, saved: false, reason: "no_customer_data" };
  }

  let customerId: string | null = sale?.customer_id || null;
  let current: any = null;
  if (customerId) {
    const { data, error } = await supabase.from("pos_customers").select("id, cpf").eq("id", customerId).maybeSingle();
    if (error) throw error;
    current = data;
    if (!data) customerId = null;
  }
  if (!customerId && customer.cpf) {
    const { data, error } = await supabase.from("pos_customers").select("id, cpf").eq("cpf", customer.cpf).limit(1).maybeSingle();
    if (error) throw error;
    current = data;
    customerId = data?.id || null;
  }
  if (!customerId && !customer.cpf && customer.phone) {
    const { data, error } = await supabase.from("pos_customers").select("id, cpf").eq("whatsapp", customer.phone).limit(1).maybeSingle();
    if (error) throw error;
    current = data;
    customerId = data?.id || null;
  }

  if (current?.cpf && customer.cpf && digits(current.cpf) !== customer.cpf) {
    return { customerId, saved: false, reason: "cpf_conflict" };
  }

  const row = customerRow(customer);
  if (customerId) {
    const { error } = await supabase.from("pos_customers").update(row).eq("id", customerId);
    if (error) throw error;
  } else {
    if (!customer.cpf && !customer.phone) return { customerId: null, saved: false, reason: "no_identity" };
    const { data, error } = await supabase.from("pos_customers").insert(row).select("id").single();
    if (error) throw error;
    customerId = data?.id || null;
  }
  if (!customerId) throw new Error("customer persistence returned no id");

  const { error } = await supabase.from("pos_sales").update({
    ...checkoutCustomerSalePatch(customer),
    customer_id: customerId,
  }).eq("id", sale.id);
  if (error) throw error;
  return { customerId, saved: true };
}
