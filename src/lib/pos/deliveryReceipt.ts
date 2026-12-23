// Comprovante de recebimento (Expedição): retirada na loja e entrega por mototaxista.
// Meia folha A4, com os dados da cliente e do pedido e o campo de assinatura.
import { supabase } from "@/integrations/supabase/client";
import { formatCpf } from "@/lib/cpfUtils";

export type DeliveryReceiptKind = "retirada" | "mototaxi";
export const DELIVERY_RECEIPT_BUCKET = "delivery-receipts";

const plain = (value?: string | null) =>
  String(value || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

/** Só retirada na loja e mototaxista geram comprovante; a forma de envio escolhida manda. */
export function deliveryReceiptKind(order: any, carrierOverride?: string | null): DeliveryReceiptKind | null {
  const carrier = plain(carrierOverride ?? order?.shipping_carrier);
  if (carrier.includes("moto")) return "mototaxi";
  if (carrier.includes("retirad") || carrier.includes("pickup")) return "retirada";
  if (carrier) return null;
  const method = plain(order?.delivery_method);
  if (method.includes("moto")) return "mototaxi";
  if (order?.is_store_pickup || method.includes("retirad") || method.includes("pickup")) return "retirada";
  return null;
}

export interface DeliveryReceiptItem { name: string; detail?: string; quantity: number; total: number }
export interface DeliveryReceiptData {
  kind: DeliveryReceiptKind;
  storeName?: string | null;
  orderCode: string;
  orderDate?: string | null;
  deliveryDate?: string | null;
  customerName?: string | null;
  customerCpf?: string | null;
  customerPhone?: string | null;
  address?: string | null;
  courierName?: string | null;
  payment?: string | null;
  items: DeliveryReceiptItem[];
  total: number;
}

const brl = (v: number) => Number(v || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const esc = (s?: string | null) =>
  String(s || "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c] as string));
const day = (iso?: string | null) => {
  const d = iso ? new Date(iso) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" }) : "";
};

function addressLine(addr: any): string {
  if (!addr) return "";
  if (typeof addr === "string") return addr;
  const street = [addr.address || addr.street, addr.number || addr.address_number].filter(Boolean).join(", ");
  const cep = String(addr.cep || addr.zip_code || addr.zip || "").replace(/\D/g, "");
  return [street, addr.complement, addr.neighborhood, [addr.city, addr.state].filter(Boolean).join("/"),
    cep.length === 8 ? `CEP ${cep.slice(0, 5)}-${cep.slice(5)}` : ""]
    .filter(Boolean).join(" — ");
}

const PAYMENT_LABEL: Record<string, string> = {
  pix: "Pix", credit_card: "Cartão de crédito", debit_card: "Cartão de débito", cash: "Dinheiro", dinheiro: "Dinheiro",
  credito: "Cartão de crédito", debito: "Cartão de débito", boleto: "Boleto", crediario: "Crediário",
};

/** Monta os dados do comprovante a partir do cartão da Expedição (envio unificado soma os pedidos do grupo). */
export function deliveryReceiptFromOrder(
  order: any,
  kind: DeliveryReceiptKind,
  opts: { storeName?: string | null; courierName?: string | null; deliveryDate?: string | null } = {},
): DeliveryReceiptData {
  const items: DeliveryReceiptItem[] = (order.items || []).map((it: any) => {
    const quantity = Number(it.expedition_total_qty ?? it.quantity) || 0;
    const unit = Number(it.unit_price) || 0;
    return {
      name: it.product_name || "Produto",
      detail: [it.variant_name, it.size ? `nº ${it.size}` : "", it.sku ? `cód. ${it.sku}` : ""].filter(Boolean).join(" · "),
      quantity,
      total: Number(it.total_price) && quantity === Number(it.quantity) ? Number(it.total_price) : unit * quantity,
    };
  });
  const waiting = order.payment_on_delivery && !order.delivery_payment_received_at;
  const method = order.delivery_payment_method || order.payment_method || order.expected_payment_method || "";
  const methodLabel = PAYMENT_LABEL[String(method).toLowerCase()] || method;
  return {
    kind,
    storeName: opts.storeName || order.pickup_store_name || order.store_name || null,
    orderCode: String(order.id || "").slice(0, 8).toUpperCase(),
    orderDate: order.paid_at || order.created_at,
    deliveryDate: opts.deliveryDate || order.expedition_finished_at || new Date().toISOString(),
    customerName: order.customer_name,
    customerCpf: order.customer_cpf,
    customerPhone: order.resolved_phone || order.customer_phone,
    // o endereço entra nos dois modelos: é a prova de que a cliente se cadastrou
    address: addressLine(order.shipping_address) || null,
    courierName: kind === "mototaxi" ? opts.courierName ?? order.courier_name : null,
    payment: waiting ? `A receber na entrega${methodLabel ? ` (${methodLabel})` : ""}` : methodLabel ? `Pago — ${methodLabel}` : "Pago",
    items,
    total: Number(order.total) || 0,
  };
}

export function buildDeliveryReceiptHtml(d: DeliveryReceiptData): string {
  const pickup = d.kind === "retirada";
  const title = pickup ? "COMPROVANTE DE RETIRADA NA LOJA" : "COMPROVANTE DE ENTREGA — MOTOTAXISTA";
  const verb = pickup ? "retirei na loja" : "recebi do entregador";
  const small = d.items.length > 5;
  const rows = d.items.map((i) => `<tr><td>${esc(i.name)}${i.detail ? `<span class="d"> · ${esc(i.detail)}</span>` : ""}</td><td class="c">${i.quantity}</td><td class="r">${brl(i.total)}</td></tr>`).join("");
  const cpf = d.customerCpf ? formatCpf(d.customerCpf) : "";
  const blank = '<span class="blank"></span>';
  return `<!DOCTYPE html>
<html lang="pt-BR"><head><meta charset="utf-8" />
<title>Comprovante ${esc(d.orderCode)} - ${esc(d.customerName) || "Cliente"}</title>
<style>
  @page { size: A4 portrait; margin: 0; }
  * { font-family: Arial, Helvetica, sans-serif; box-sizing: border-box; }
  body { margin: 0; color: #111; }
  .half { min-height: 148mm; padding: 9mm 12mm 6mm; border-bottom: 1px dashed #777; font-size: ${small ? "10px" : "11.5px"}; display: flex; flex-direction: column; }
  .top { display: flex; justify-content: space-between; align-items: flex-end; border-bottom: 2px solid #111; padding-bottom: 4px; }
  .brand { font-size: 16px; font-weight: 800; }
  .title { font-size: 13px; font-weight: 800; text-align: right; }
  .grid { display: grid; grid-template-columns: 1.4fr 1fr; gap: 2px 14px; margin: 6px 0; }
  .grid b { font-weight: 700; }
  .full { grid-column: 1 / -1; }
  .blank { display: inline-block; width: 42mm; border-bottom: 1px solid #111; }
  .blank.wide { width: 140mm; }
  table { width: 100%; border-collapse: collapse; }
  th, td { text-align: left; padding: ${small ? "1.5px" : "3px"} 4px; border-bottom: 1px solid #ccc; }
  th { font-size: 10px; text-transform: uppercase; border-bottom: 1px solid #111; }
  .c { text-align: center; width: 12mm; } .r { text-align: right; width: 26mm; white-space: nowrap; }
  .d { color: #444; }
  .tot td { font-weight: 800; border-bottom: 0; font-size: 12.5px; }
  .decl { margin-top: 6px; line-height: 1.35; }
  .sign { margin-top: auto; padding-top: 12mm; display: grid; grid-template-columns: 1.5fr 1fr; gap: 10mm; }
  .line { border-top: 1px solid #111; padding-top: 2px; font-size: 10px; text-align: center; }
  .cut { text-align: center; font-size: 9px; color: #777; padding-top: 2px; }
</style></head>
<body>
<div class="half">
  <div class="top">
    <div><div class="brand">Banana Calçados</div>${d.storeName ? `<div>${esc(d.storeName)}</div>` : ""}</div>
    <div class="title">${title}<div style="font-weight:400;font-size:11px">Pedido nº ${esc(d.orderCode)}</div></div>
  </div>
  <div class="grid">
    <div><b>Cliente:</b> ${esc(d.customerName) || blank}</div>
    <div><b>CPF:</b> ${esc(cpf) || blank}</div>
    <div><b>Telefone:</b> ${esc(d.customerPhone) || "—"}</div>
    <div><b>Data do pedido:</b> ${day(d.orderDate) || "—"}</div>
    <div><b>${pickup ? "Data da retirada" : "Data da entrega"}:</b> ${day(d.deliveryDate) || "___/___/______"}</div>
    <div><b>Pagamento:</b> ${esc(d.payment) || "—"}</div>
    <div class="full"><b>${pickup ? "Endereço da cliente" : "Endereço da entrega"}:</b> ${esc(d.address) || '<span class="blank wide"></span>'}</div>
    ${!pickup ? `<div class="full"><b>Entregador:</b> ${esc(d.courierName) || blank}</div>` : ""}
  </div>
  <table>
    <thead><tr><th>Produto</th><th class="c">Qtd</th><th class="r">Valor</th></tr></thead>
    <tbody>${rows}
      <tr class="tot"><td>VALOR TOTAL DO PEDIDO</td><td></td><td class="r">${brl(d.total)}</td></tr>
    </tbody>
  </table>
  <p class="decl">Declaro que ${verb} os produtos acima, conferidos e em perfeito estado, referentes ao pedido nº ${esc(d.orderCode)}.</p>
  <div class="sign">
    <div><div class="line">Assinatura de quem recebeu</div></div>
    <div><div class="line">Data: ____/____/________</div></div>
    <div><div class="line">Nome legível (se não for a própria cliente)</div></div>
    <div><div class="line">CPF ou RG de quem recebeu</div></div>
  </div>
</div>
<div class="cut">✂ recorte aqui — meia folha A4</div>
</body></html>`;
}

/** Imprime sem abrir aba nova, para não depender de permissão de pop-up depois de finalizar. */
/**
 * Imprime o comprovante. No computador usa um quadro escondido; no celular (ownWindow) abre o comprovante
 * numa aba própria, porque o navegador do celular imprimiria a tela inteira do PDV em vez do comprovante.
 * Com ownWindow, chame a partir de um toque da pessoa (senão o navegador bloqueia a aba).
 */
export function printDeliveryReceipt(data: DeliveryReceiptData, options: { ownWindow?: boolean } = {}): void {
  if (options.ownWindow) {
    const tab = window.open("", "_blank");
    if (!tab) throw new Error("O navegador bloqueou a aba do comprovante. Libere as janelas deste site e toque de novo.");
    tab.document.open();
    tab.document.write(buildDeliveryReceiptHtml(data));
    tab.document.close();
    setTimeout(() => { tab.focus(); tab.print(); }, 300);
    return;
  }
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0;";
  document.body.appendChild(frame);
  const doc = frame.contentWindow?.document;
  if (!doc || !frame.contentWindow) { frame.remove(); throw new Error("Não foi possível abrir a impressão"); }
  doc.open();
  doc.write(buildDeliveryReceiptHtml(data));
  doc.close();
  const win = frame.contentWindow;
  setTimeout(() => {
    win.focus();
    win.print();
    setTimeout(() => frame.remove(), 60_000);
  }, 150);
}

/** Envia a foto do comprovante assinado e liga às vendas do envio. Devolve o caminho salvo. */
export async function attachSignedReceipt(saleIds: string[], file: File): Promise<string> {
  if (!saleIds.length) throw new Error("Pedido não identificado");
  if (file.size > 10 * 1024 * 1024) throw new Error("Arquivo maior que 10 MB");
  if (!/^image\/|^application\/pdf$/.test(file.type)) throw new Error("Envie uma foto ou PDF");
  const ext = (file.name.split(".").pop() || "jpg").toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 5) || "jpg";
  const path = `${saleIds[0]}/${Date.now()}.${ext}`;
  const { error: uploadError } = await supabase.storage.from(DELIVERY_RECEIPT_BUCKET).upload(path, file, { contentType: file.type });
  if (uploadError) throw new Error(uploadError.message);
  const { error } = await supabase.rpc("expedition_set_delivery_receipt", { p_sale_ids: saleIds, p_path: path });
  if (error) throw new Error(error.message);
  return path;
}

export async function signedReceiptUrl(path: string): Promise<string> {
  const { data, error } = await supabase.storage.from(DELIVERY_RECEIPT_BUCKET).createSignedUrl(path, 300);
  if (error || !data?.signedUrl) throw new Error(error?.message || "Não foi possível abrir o comprovante");
  return data.signedUrl;
}
