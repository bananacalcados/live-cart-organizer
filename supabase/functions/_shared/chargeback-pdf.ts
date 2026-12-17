// PDFs do chargeback (pedido, rastreio e carta de contestação). Funções puras: recebem os dados
// já carregados e devolvem os bytes. Nada aqui consulta banco ou rede, e nenhum dado é inventado:
// campo sem informação sai como "não informado".
import { PDFDocument, StandardFonts, rgb } from "npm:pdf-lib@1.17.1";

const TZ = "America/Sao_Paulo";
const INK = rgb(0.1, 0.1, 0.12);
const MUTED = rgb(0.42, 0.42, 0.46);
const LINE = rgb(0.82, 0.82, 0.85);
const GREEN = rgb(0.05, 0.45, 0.2);

export interface CbItem { name: string; variant: string; sku: string; quantity: number; unit_price: number; total: number }
export interface CbEvent { at: string; description: string; location: string; delivered?: boolean }
export interface CbAddress { name?: string; cep?: string; street?: string; number?: string; complement?: string; neighborhood?: string; city?: string; state?: string }
export interface CbCustomer { name?: string; cpf?: string; phone?: string; email?: string }
export interface CbDocData {
  case_id: string | null;
  payment_id: string | null;
  amount: number | null;
  chargeback_date: string | null;
  order_number: string | null;
  order_date: string | null;
  origin: string | null;
  seller: string | null;
  store: string | null;
  customer: CbCustomer;
  address: CbAddress | null;
  items: CbItem[];
  subtotal: number | null;
  discount: number | null;
  shipping: number | null;
  total: number | null;
  payment: { method: string | null; installments: number | null; date_approved: string | null; card_last4: string | null };
  invoice: { numero: string | null; serie: string | null; chave: string | null; data: string | null } | null;
  shipment: {
    carrier: string | null; code: string | null; service: string | null; shipped_at: string | null;
    delivered_at: string | null; delivered_location: string | null; pickup: boolean;
    receiver: { nome?: string; documento?: string; comentario?: string } | null;
    events: CbEvent[];
  } | null;
  account: { name: string | null; cnpj: string | null } | null;
}

export const brl = (n: number | null | undefined) =>
  n == null || !Number.isFinite(Number(n)) ? "não informado" : "R$ " + Number(n).toFixed(2).replace(".", ",").replace(/\B(?=(\d{3})+(?!\d))/g, ".");
export function fmtDate(iso: string | null | undefined, withTime = false): string {
  if (!iso) return "não informado";
  const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(iso) ? `${iso}T12:00:00-03:00` : iso);
  if (!Number.isFinite(d.getTime())) return "não informado";
  return d.toLocaleString("pt-BR", withTime
    ? { timeZone: TZ, day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }
    : { timeZone: TZ, day: "2-digit", month: "2-digit", year: "numeric" });
}
export function fmtCpf(v: string | null | undefined): string {
  const d = String(v || "").replace(/\D/g, "");
  if (d.length === 11) return `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6, 9)}-${d.slice(9)}`;
  if (d.length === 14) return `${d.slice(0, 2)}.${d.slice(2, 5)}.${d.slice(5, 8)}/${d.slice(8, 12)}-${d.slice(12)}`;
  return v ? String(v) : "não informado";
}
export function addressLine(a: CbAddress | null | undefined): string {
  if (!a) return "não informado";
  const street = [a.street, a.number].filter(Boolean).join(", ");
  const city = [a.city, a.state].filter(Boolean).join("/");
  const parts = [street, a.complement, a.neighborhood, city, a.cep ? `CEP ${a.cep}` : ""].filter((p) => p && String(p).trim());
  return parts.length ? parts.join(" - ") : "não informado";
}
const val = (v: unknown) => (v == null || String(v).trim() === "" ? "não informado" : String(v).trim());
// Fontes padrão do PDF usam WinAnsi: remove o que não for representável.
const safe = (s: unknown) => String(s ?? "").replace(/[\r\t]/g, " ").replace(/[^\x20-\x7E\u00A0-\u00FF\u2013\u2014\u2022\n]/g, "");

class Writer {
  pdf!: PDFDocument; font: any; bold: any; page: any; y = 0;
  readonly M = 48; readonly PW = 595.28; readonly PH = 841.89;
  get W() { return this.PW - this.M * 2; }
  static async create(title: string, subtitle: string) {
    const w = new Writer();
    w.pdf = await PDFDocument.create();
    w.pdf.setTitle(safe(title));
    w.font = await w.pdf.embedFont(StandardFonts.Helvetica);
    w.bold = await w.pdf.embedFont(StandardFonts.HelveticaBold);
    w.newPage();
    w.page.drawText(safe(title), { x: w.M, y: w.y - 18, size: 18, font: w.bold, color: INK });
    w.y -= 36;
    if (subtitle) { w.page.drawText(safe(subtitle), { x: w.M, y: w.y, size: 10, font: w.font, color: MUTED }); w.y -= 18; }
    w.rule();
    return w;
  }
  newPage() { this.page = this.pdf.addPage([this.PW, this.PH]); this.y = this.PH - this.M; }
  ensure(h: number) { if (this.y - h < 60) this.newPage(); }
  rule() { this.page.drawLine({ start: { x: this.M, y: this.y }, end: { x: this.M + this.W, y: this.y }, thickness: 0.7, color: LINE }); this.y -= 14; }
  wrap(text: string, f: any, size: number, maxW: number): string[] {
    const out: string[] = [];
    for (const raw of safe(text).split("\n")) {
      let line = "";
      for (const word of raw.split(/\s+/).filter(Boolean)) {
        let w = word;
        while (f.widthOfTextAtSize(w, size) > maxW && w.length > 1) {
          let cut = w.length - 1;
          while (cut > 1 && f.widthOfTextAtSize(w.slice(0, cut), size) > maxW) cut--;
          if (line) { out.push(line); line = ""; }
          out.push(w.slice(0, cut)); w = w.slice(cut);
        }
        const next = line ? `${line} ${w}` : w;
        if (f.widthOfTextAtSize(next, size) > maxW && line) { out.push(line); line = w; } else line = next;
      }
      out.push(line);
    }
    return out.length ? out : [""];
  }
  heading(t: string) {
    this.ensure(40); this.y -= 6;
    this.page.drawText(safe(t.toUpperCase()), { x: this.M, y: this.y, size: 10, font: this.bold, color: MUTED });
    this.y -= 16;
  }
  kv(label: string, value: unknown) {
    const lines = this.wrap(val(value), this.bold, 10.5, this.W - 150);
    this.ensure(lines.length * 14 + 2);
    this.page.drawText(safe(label), { x: this.M, y: this.y, size: 9.5, font: this.font, color: MUTED });
    lines.forEach((l, i) => this.page.drawText(l, { x: this.M + 150, y: this.y - i * 14, size: 10.5, font: this.bold, color: INK }));
    this.y -= lines.length * 14 + 2;
  }
  para(text: string, size = 10.5, color = INK, f = this.font) {
    for (const l of this.wrap(text, f, size, this.W)) {
      this.ensure(size + 5);
      this.page.drawText(l, { x: this.M, y: this.y, size, font: f, color });
      this.y -= size + 5;
    }
  }
  box(lines: string[]) {
    const h = lines.length * 16 + 14;
    this.ensure(h + 8);
    this.page.drawRectangle({ x: this.M, y: this.y - h + 10, width: this.W, height: h, borderColor: GREEN, borderWidth: 1.2, color: rgb(0.93, 0.98, 0.94) });
    lines.forEach((l, i) => this.page.drawText(safe(l), { x: this.M + 10, y: this.y - 6 - i * 16, size: i === 0 ? 12 : 10.5, font: i === 0 ? this.bold : this.font, color: i === 0 ? GREEN : INK }));
    this.y -= h + 8;
  }
  table(cols: Array<{ title: string; width: number; align?: "right" }>, rows: Array<{ cells: string[]; bold?: boolean }>) {
    const xs: number[] = []; let x = this.M;
    for (const c of cols) { xs.push(x); x += c.width; }
    const draw = (cells: string[], f: any, color: any, size: number) => {
      const wrapped = cells.map((c, i) => this.wrap(c, f, size, cols[i].width - 6));
      const h = Math.max(...wrapped.map((w) => w.length)) * (size + 3) + 5;
      this.ensure(h);
      wrapped.forEach((ls, i) => ls.forEach((l, j) => {
        const tx = cols[i].align === "right" ? xs[i] + cols[i].width - 6 - f.widthOfTextAtSize(l, size) : xs[i];
        this.page.drawText(l, { x: tx, y: this.y - j * (size + 3), size, font: f, color });
      }));
      this.y -= h;
    };
    draw(cols.map((c) => c.title), this.bold, MUTED, 8.5);
    this.page.drawLine({ start: { x: this.M, y: this.y + 8 }, end: { x: this.M + this.W, y: this.y + 8 }, thickness: 0.5, color: LINE });
    for (const r of rows) draw(r.cells, r.bold ? this.bold : this.font, r.bold ? GREEN : INK, 9.5);
    this.y -= 4;
  }
  async bytes(): Promise<Uint8Array> {
    const stamp = `Banana Calçados - documento gerado pelo sistema em ${fmtDate(new Date().toISOString(), true)} (horário de Brasília)`;
    const pages = this.pdf.getPages();
    pages.forEach((p: any, i: number) => {
      p.drawText(safe(stamp), { x: this.M, y: 30, size: 7.5, font: this.font, color: MUTED });
      p.drawText(`${i + 1}/${pages.length}`, { x: this.PW - this.M - 20, y: 30, size: 7.5, font: this.font, color: MUTED });
    });
    return await this.pdf.save();
  }
}

function customerBlock(w: Writer, c: CbCustomer, address: CbAddress | null) {
  w.heading("Cliente");
  w.kv("Nome", c.name); w.kv("CPF", c.cpf ? fmtCpf(c.cpf) : null); w.kv("Telefone", c.phone); w.kv("E-mail", c.email);
  w.heading("Endereço de entrega");
  if (address?.name && address.name !== c.name) w.kv("Destinatário", address.name);
  w.kv("Endereço", addressLine(address));
}
function paymentBlock(w: Writer, d: CbDocData) {
  w.heading("Pagamento");
  w.kv("Forma de pagamento", d.payment.method);
  if (d.payment.installments) w.kv("Parcelas", `${d.payment.installments}x`);
  if (d.payment.card_last4) w.kv("Cartão (final)", d.payment.card_last4);
  w.kv("Aprovado em", d.payment.date_approved ? fmtDate(d.payment.date_approved, true) : null);
  w.kv("ID do pagamento (Mercado Pago)", d.payment_id);
}

/** Pedido do cliente: itens, valores, dados do cliente, endereço, data e ID do pagamento. */
export async function buildOrderPdf(d: CbDocData): Promise<Uint8Array> {
  const w = await Writer.create("Pedido do cliente", `Pedido ${val(d.order_number)} - ${fmtDate(d.order_date, true)}`);
  w.heading("Pedido");
  w.kv("Número do pedido", d.order_number); w.kv("Data da compra", fmtDate(d.order_date, true));
  w.kv("Origem da venda", d.origin);
  if (d.seller) w.kv("Vendedora", d.seller);
  if (d.store) w.kv("Loja", d.store);
  customerBlock(w, d.customer, d.address);
  w.heading("Itens");
  if (d.items.length === 0) w.para("Itens não informados.", 10, MUTED);
  else w.table(
    [{ title: "PRODUTO", width: 245 }, { title: "VARIAÇÃO", width: 100 }, { title: "QTD", width: 34, align: "right" }, { title: "UNITÁRIO", width: 60, align: "right" }, { title: "TOTAL", width: 60, align: "right" }],
    d.items.map((i) => ({ cells: [i.name + (i.sku ? ` (${i.sku})` : ""), i.variant || "-", String(i.quantity), brl(i.unit_price), brl(i.total)] })),
  );
  w.heading("Valores");
  if (d.subtotal != null) w.kv("Produtos", brl(d.subtotal));
  if (d.discount) w.kv("Desconto", brl(d.discount));
  if (d.shipping != null) w.kv("Frete", brl(d.shipping));
  w.kv("Total da compra", brl(d.total));
  paymentBlock(w, d);
  if (d.invoice?.numero) { w.heading("Nota fiscal"); w.kv("Número / série", `${d.invoice.numero} / ${val(d.invoice.serie)}`); w.kv("Chave de acesso", d.invoice.chave); }
  return await w.bytes();
}

/** Rastreio: transportadora, código, serviço e todos os eventos, com a entrega em destaque. */
export async function buildTrackingPdf(d: CbDocData): Promise<Uint8Array> {
  const s = d.shipment;
  const w = await Writer.create("Rastreio da entrega", `Pedido ${val(d.order_number)} - ${val(d.customer.name)}`);
  w.heading("Envio");
  if (!s) { w.para("Esta venda não tem envio registrado no sistema.", 10.5, MUTED); return await w.bytes(); }
  w.kv(s.pickup ? "Forma de entrega" : "Transportadora", s.carrier);
  if (!s.pickup) { w.kv("Código de rastreio", s.code); w.kv("Serviço", s.service); }
  w.kv(s.pickup ? "Retirado em" : "Enviado em", s.shipped_at ? fmtDate(s.shipped_at, true) : null);
  w.kv("Destinatário", d.address?.name || d.customer.name);
  w.kv("Endereço de entrega", addressLine(d.address));
  if (s.delivered_at) {
    const lines = [`ENTREGUE em ${fmtDate(s.delivered_at, true)} (horário de Brasília)`];
    if (s.delivered_location) lines.push(`Local: ${s.delivered_location}`);
    if (s.receiver?.nome) lines.push(`Recebido por: ${s.receiver.nome}${s.receiver.documento ? ` - documento ${s.receiver.documento}` : ""}`);
    if (s.receiver?.comentario) lines.push(`Observação da entrega: ${s.receiver.comentario}`);
    w.y -= 6; w.box(lines);
  } else if (!s.pickup) {
    w.y -= 4; w.para("A transportadora ainda não registrou a entrega deste envio.", 10.5, MUTED);
  }
  w.heading("Histórico do envio");
  if (s.events.length === 0) w.para(s.pickup ? "Retirada na loja: não há eventos de transportadora." : "A transportadora não devolveu eventos para este código.", 10, MUTED);
  else w.table(
    [{ title: "DATA E HORA", width: 105 }, { title: "LOCAL", width: 140 }, { title: "EVENTO", width: 254 }],
    s.events.map((e) => ({ cells: [fmtDate(e.at, true), e.location || "-", e.description + (e.delivered ? "  (ENTREGA)" : "")], bold: !!e.delivered })),
  );
  return await w.bytes();
}

/** Carta de contestação: é onde vão o texto e os dados do cliente, já que a API só aceita arquivos. */
export async function buildLetterPdf(d: CbDocData, input: { text: string; customer: CbCustomer & { address?: string }; attachments: string[] }): Promise<Uint8Array> {
  const w = await Writer.create("Carta de contestação de chargeback", `Caso ${val(d.case_id)} - pagamento ${val(d.payment_id)}`);
  w.heading("Loja");
  w.kv("Loja", "Banana Calçados");
  w.kv("Conta Mercado Pago", d.account?.name);
  w.kv("CNPJ/CPF da conta", d.account?.cnpj ? fmtCpf(d.account.cnpj) : null);
  w.heading("Contestação");
  w.kv("Número do caso", d.case_id); w.kv("ID do pagamento", d.payment_id);
  w.kv("Valor contestado", brl(d.amount)); w.kv("Data do chargeback", fmtDate(d.chargeback_date));
  w.heading("Dados do cliente (confirmados pela loja)");
  w.kv("Nome", input.customer.name); w.kv("CPF", input.customer.cpf ? fmtCpf(input.customer.cpf) : null);
  w.kv("Telefone", input.customer.phone); w.kv("E-mail", input.customer.email);
  w.kv("Endereço de entrega", input.customer.address || addressLine(d.address));
  w.heading("Pedido e pagamento");
  w.kv("Número do pedido", d.order_number); w.kv("Data da compra", fmtDate(d.order_date, true));
  w.kv("Origem da venda", d.origin); w.kv("Total da compra", brl(d.total));
  w.kv("Forma de pagamento", d.payment.method);
  w.kv("Pagamento aprovado em", d.payment.date_approved ? fmtDate(d.payment.date_approved, true) : null);
  if (d.items.length) w.kv("Itens", d.items.map((i) => `${i.quantity}x ${i.name}${i.variant ? ` (${i.variant})` : ""}`).join("; "));
  if (d.invoice?.numero) w.kv("Nota fiscal", `nº ${d.invoice.numero}, série ${val(d.invoice.serie)}${d.invoice.chave ? ` - chave ${d.invoice.chave}` : ""}`);
  w.heading("Entrega");
  const s = d.shipment;
  if (!s) w.para("Sem envio registrado no sistema.", 10.5, MUTED);
  else {
    w.kv(s.pickup ? "Forma de entrega" : "Transportadora", s.carrier);
    if (!s.pickup) w.kv("Código de rastreio", s.code);
    w.kv(s.pickup ? "Retirado em" : "Enviado em", s.shipped_at ? fmtDate(s.shipped_at, true) : null);
    w.kv("Entregue em", s.delivered_at ? `${fmtDate(s.delivered_at, true)}${s.delivered_location ? ` - ${s.delivered_location}` : ""}` : "entrega ainda não registrada pela transportadora");
    if (s.receiver?.nome) w.kv("Recebido por", s.receiver.nome);
  }
  w.heading("Explicação do caso");
  w.para(input.text.trim() || "não informado");
  w.heading("Documentos anexados");
  input.attachments.forEach((a, i) => w.para(`${i + 1}. ${a}`, 10));
  return await w.bytes();
}

/** Modelo inicial (editável) da explicação. Só cita o que existe nos dados. */
export function defaultDisputeText(d: CbDocData, attached?: string[]): string {
  const s = d.shipment;
  const parts: string[] = [];
  parts.push(`A compra foi feita em nome de ${val(d.customer.name)}${d.customer.cpf ? `, CPF ${fmtCpf(d.customer.cpf)}` : ""}, em ${fmtDate(d.order_date)}, no valor de ${brl(d.total ?? d.amount)}${d.origin ? `, pelo canal ${d.origin}` : ""}.`);
  if (d.payment.method) parts.push(`O pagamento foi feito por ${d.payment.method}${d.payment_id ? ` (pagamento Mercado Pago ${d.payment_id})` : ""}.`);
  if (s?.pickup) parts.push(`O produto foi retirado na loja${s.shipped_at ? ` em ${fmtDate(s.shipped_at)}` : ""}.`);
  else if (s?.delivered_at) parts.push(`O produto foi entregue no endereço informado pela cliente (${addressLine(d.address)}) em ${fmtDate(s.delivered_at)}, conforme o rastreio ${val(s.code)} da ${val(s.carrier)}.`);
  else if (s?.code) parts.push(`O produto foi enviado para o endereço informado pela cliente (${addressLine(d.address)})${s.shipped_at ? ` em ${fmtDate(s.shipped_at)}` : ""}, com o rastreio ${s.code} da ${val(s.carrier)}.`);
  if (d.invoice?.numero) parts.push(`A venda tem a nota fiscal nº ${d.invoice.numero}${d.invoice.serie ? `, série ${d.invoice.serie}` : ""}.`);
  // A frase dos anexos cita só o que realmente vai (lista real) ou o que os dados permitem gerar.
  const docs = attached
    ? attached.map((a) => a.toLowerCase())
    : ["o pedido", d.invoice?.numero ? "a nota fiscal" : "", s && !s.pickup && s.code ? (s.delivered_at ? "o rastreio com a entrega" : "o rastreio do envio") : ""].filter(Boolean);
  const list = docs.length > 1 ? `${docs.slice(0, -1).join(", ")} e ${docs[docs.length - 1]}` : docs[0];
  parts.push(`${list ? `${docs.length > 1 ? "Seguem" : "Segue"} em anexo: ${list}. ` : ""}Pedimos a reversão do chargeback.`);
  return parts.join("\n\n");
}
