// Pagamento dos pedidos do site: os atributos do checkout têm prioridade sobre
// os nomes genéricos que a Shopify envia no pedido.
export type ShopifyPayment = {
  payment_gateway: string;
  payment_method: string;
  payment_details: Record<string, unknown>;
};

const text = (value: unknown): string => String(value ?? "").trim();
const key = (value: unknown): string => text(value)
  .normalize("NFD")
  .replace(/[\u0300-\u036f]/g, "")
  .toLowerCase()
  .replace(/[^a-z0-9]/g, "");

function noteValue(notes: any[], wanted: string): string {
  for (const note of notes) {
    if (key(note?.name) === wanted) return text(note?.value);
  }
  return "";
}

// Espelha public._norm_concrete_gateway, mas nunca deixa AustPay/Rinne entrar
// por esta integração: o site não usa esse gateway.
export function normalizeShopifyGateway(value: unknown): string {
  const g = key(value);
  if (g === "mercadopago" || g === "mp" || g.startsWith("mercado")) return "mercadopago";
  if (g === "pagarme" || g === "pagar") return "pagarme";
  if (g === "appmax") return "appmax";
  if (g === "vindi") return "vindi";
  return "shopify";
}

function installmentsValue(value: string): number | null {
  if (!/^\d+(?:x)?$/i.test(value)) return null;
  const n = Number(value.replace(/x$/i, ""));
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

export function parseShopifyPayment(order: any): ShopifyPayment {
  const notes = Array.isArray(order?.note_attributes) ? order.note_attributes : [];
  const gatewayFromNote = noteValue(notes, "gateway");
  const legacyGateway = text(order?.payment_gateway_names?.[0])
    || text(order?.gateway)
    || "shopify";
  const rawGateway = gatewayFromNote || legacyGateway;
  const paymentGateway = normalizeShopifyGateway(rawGateway);

  const methodFromNote = noteValue(notes, "paymentmethod");
  const methodKey = methodFromNote.toLowerCase().replace(/[\s-]+/g, "_");
  const installments = installmentsValue(noteValue(notes, "installments"));
  let paymentMethod = legacyGateway; // comportamento anterior quando a forma não veio
  let knownMethod = "";

  if (methodKey === "pix") {
    paymentMethod = "PIX";
    knownMethod = paymentMethod;
  } else if (methodKey === "credit_card") {
    paymentMethod = installments && installments > 1
      ? `Cartão de Crédito ${installments}x`
      : "Cartão de Crédito";
    knownMethod = paymentMethod;
  }

  const paymentDetails: Record<string, unknown> = {
    gateway: paymentGateway,
    source: "site",
  };
  const transactionId = noteValue(notes, "transactionid");
  if (transactionId) paymentDetails.transaction_id = transactionId;
  if (knownMethod) paymentDetails.payment_method = knownMethod;
  else if (methodFromNote) paymentDetails.payment_method = methodFromNote;
  if (installments !== null) paymentDetails.installments = installments;

  return {
    payment_gateway: paymentGateway,
    payment_method: paymentMethod,
    payment_details: paymentDetails,
  };
}
