// Contestação de chargeback: tudo simulado, nenhuma chamada real ao Mercado Pago ou aos Correios.
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { PDFDocument } from "npm:pdf-lib@1.17.1";
import { buildLetterPdf, buildOrderPdf, buildTrackingPdf, defaultDisputeText, type CbDocData } from "./chargeback-pdf.ts";
import { checkDisputeFiles, disputeIdempotencyKey, postDisputeDocumentation, sniffDocType, MP_DOC_MAX_BYTES } from "./mp-chargeback-dispute.ts";
import { safeFileName } from "./chargeback-files.ts";
import { correiosReceiver, saleOrigin } from "./chargeback-context.ts";

const doc: CbDocData = {
  case_id: "234000062890459000", payment_id: "188585426679", amount: 320.39, chargeback_date: "2026-12-08",
  order_number: "48357640", order_date: "2026-11-14T18:48:17Z", origin: "Live (Live de Novembro)", seller: "Jéssica", store: "Pérola",
  customer: { name: "Cliente de Teste Ação", cpf: "12345678901", phone: "5521999990000", email: "cliente@example.com" },
  address: { name: "Cliente de Teste Ação", cep: "21760090", street: "Rua Um", number: "82", complement: "", neighborhood: "Centro", city: "Rio de Janeiro", state: "RJ" },
  items: [{ name: "TENIS SAMBA LISO 02", variant: "Branco Off / 37", sku: "7897372763021", quantity: 1, unit_price: 301.22, total: 301.22 }],
  subtotal: 301.22, discount: 0, shipping: 19.17, total: 320.39,
  payment: { method: "Cartão de Crédito 4x", installments: 4, date_approved: "2026-11-14T18:48:17Z", card_last4: "1234" },
  invoice: { numero: "5310", serie: "1", chave: "3".repeat(44), data: "2026-11-15T12:00:00Z" },
  shipment: {
    carrier: "Correios PAC", code: "AP762121731BR", service: "PAC", shipped_at: "2026-11-18T19:40:23Z",
    delivered_at: "2026-11-30T21:30:15Z", delivered_location: "Rio de Janeiro/RJ", pickup: false, receiver: { nome: "MARIA" },
    events: [
      { at: "2026-11-18T19:40:23Z", description: "Objeto postado", location: "Governador Valadares/MG" },
      { at: "2026-11-30T21:30:15Z", description: "Objeto entregue ao destinatário", location: "Rio de Janeiro/RJ", delivered: true },
    ],
  },
  account: { name: "Varejo Calcados", cnpj: "16941125000156" },
};
const isPdf = (b: Uint8Array) => sniffDocType(b) === "application/pdf";
const pdfBytes = () => new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31]);

Deno.test("pedido, rastreio e carta saem como PDF válido, inclusive sem dados", async () => {
  for (const bytes of [await buildOrderPdf(doc), await buildTrackingPdf(doc), await buildLetterPdf(doc, { text: "Explicação.", customer: doc.customer, attachments: ["Carta", "Pedido"] })]) {
    assert(isPdf(bytes));
    assert((await PDFDocument.load(bytes)).getPageCount() >= 1);
  }
  const empty: CbDocData = { ...doc, items: [], address: null, invoice: null, shipment: null, account: null, customer: {}, seller: null, store: null, order_number: null, order_date: null };
  assert(isPdf(await buildOrderPdf(empty)));
  assert(isPdf(await buildTrackingPdf(empty)));
  assert(isPdf(await buildLetterPdf(empty, { text: "", customer: {}, attachments: [] })));
});

Deno.test("rastreio longo quebra em várias páginas", async () => {
  const events = Array.from({ length: 120 }, (_, i) => ({ at: new Date(Date.UTC(2026, 10, 1, i)).toISOString(), description: `Objeto em transferência ${i} — de Unidade de Tratamento para Unidade de Distribuição`, location: "São Paulo/SP" }));
  const bytes = await buildTrackingPdf({ ...doc, shipment: { ...doc.shipment!, events } });
  assert((await PDFDocument.load(bytes)).getPageCount() > 1);
});

Deno.test("modelo da explicação só cita o que existe", () => {
  const full = defaultDisputeText(doc);
  assert(full.includes("AP762121731BR") && full.includes("5310") && full.includes("30/11/2026"));
  const bare = defaultDisputeText({ ...doc, invoice: null, shipment: null });
  assert(!bare.includes("nota fiscal") && !bare.includes("rastreio") && bare.includes("Segue em anexo: o pedido."));
  assert(full.includes("a nota fiscal e o rastreio com a entrega"));
  assert(defaultDisputeText(doc, []).endsWith("Pedimos a reversão do chargeback.") && !defaultDisputeText(doc, []).includes("em anexo"));
  assert(defaultDisputeText(doc, ["Pedido do cliente"]).includes("Segue em anexo: pedido do cliente."));
  const pickup = defaultDisputeText({ ...doc, shipment: { ...doc.shipment!, pickup: true, delivered_at: null } });
  assert(pickup.includes("retirado na loja"));
});

Deno.test("limites do Mercado Pago: 10 arquivos, 10 MB no total, só JPG/PNG/PDF", () => {
  const f = (n: number, size = 1000, type = "application/pdf") => Array.from({ length: n }, (_, i) => ({ name: `a${i}.pdf`, size, type }));
  assertEquals(checkDisputeFiles(f(10)).ok, true);
  assertEquals(checkDisputeFiles(f(11)).ok, false);
  assertEquals(checkDisputeFiles([]).ok, false);
  assertEquals(checkDisputeFiles(f(2, MP_DOC_MAX_BYTES / 2)).ok, true);
  assertEquals(checkDisputeFiles(f(2, MP_DOC_MAX_BYTES / 2 + 1)).ok, false);
  assertEquals(checkDisputeFiles(f(1, 10, "image/webp")).ok, false);
  assertEquals(checkDisputeFiles(f(1, 0)).ok, false);
  assertEquals(sniffDocType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0])), "image/jpeg");
  assertEquals(sniffDocType(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), "image/png");
  assertEquals(sniffDocType(new TextEncoder().encode("<html>")), null);
});

Deno.test("envio simulado: multipart com campo file repetido e os três cabeçalhos", async () => {
  let seen: { url: string; init: RequestInit } | null = null;
  const fake = ((url: string, init: RequestInit) => {
    seen = { url, init };
    return Promise.resolve(new Response(JSON.stringify([{ type: "collector", uuid: "u1" }, { type: "collector", uuid: "u2" }]), { status: 200 }));
  }) as unknown as typeof fetch;
  const out = await postDisputeDocumentation({
    caseId: "234000062890459000", accessToken: "TOKEN-DE-TESTE", sellerId: "3420522630", idempotencyKey: disputeIdempotencyKey("abc", 0),
    files: [{ name: "01-carta.pdf", type: "application/pdf", bytes: pdfBytes() }, { name: "02-pedido.pdf", type: "application/pdf", bytes: pdfBytes() }],
    fetchImpl: fake,
  });
  assertEquals(out.kind, "sent");
  assertEquals(seen!.url, "https://api.mercadopago.com/v1/chargebacks/234000062890459000/documentation");
  const h = seen!.init.headers as Record<string, string>;
  assertEquals(h.Authorization, "Bearer TOKEN-DE-TESTE");
  assertEquals(h["X-Caller-Id"], "3420522630");
  assertEquals(h["X-Idempotency-Key"], "cb-doc-abc-0");
  assertEquals(h["Content-Type"], undefined);
  const form = seen!.init.body as FormData;
  assertEquals([...form.keys()], ["file", "file"]);
  assertEquals((form.getAll("file") as File[]).map((f) => f.name), ["01-carta.pdf", "02-pedido.pdf"]);
  assertEquals(seen!.init.method, "POST");
});

Deno.test("envio simulado: recusa definitiva, caso já enviado e resposta incerta", async () => {
  const run = (res: () => Promise<Response>) => postDisputeDocumentation({
    caseId: "1", accessToken: "t", sellerId: "2", idempotencyKey: "k", files: [{ name: "a.pdf", type: "application/pdf", bytes: pdfBytes() }],
    fetchImpl: (() => res()) as unknown as typeof fetch,
  });
  const already = await run(() => Promise.resolve(new Response(JSON.stringify({ error: "documentation_already_submitted" }), { status: 400 })));
  assert(already.kind === "rejected" && already.already_submitted);
  const bad = await run(() => Promise.resolve(new Response(JSON.stringify({ error: "missing_files" }), { status: 400 })));
  assert(bad.kind === "rejected" && !bad.already_submitted);
  assertEquals((await run(() => Promise.resolve(new Response("erro", { status: 500 })))).kind, "uncertain");
  assertEquals((await run(() => Promise.resolve(new Response("", { status: 429 })))).kind, "uncertain");
  assertEquals((await run(() => Promise.reject(new Error("rede")))).kind, "uncertain");
});

Deno.test("nome de arquivo seguro, origem da venda e recebedor dos Correios", () => {
  assertEquals(safeFileName("Print da conversa (1).PNG"), "Print-da-conversa-1-.png");
  assertEquals(safeFileName("../../etc/passwd"), "etc-passwd");
  assertEquals(saleOrigin({ event_id: "x", sale_type: "live" }, "Live de Natal"), "Live (Live de Natal)");
  assertEquals(saleOrigin({ sale_type: "online", sales_channel: "site" }, null), "Site");
  assertEquals(saleOrigin({ sale_type: "physical" }, null), "PDV (loja)");
  const payload = { objetos: [{ codObjeto: "AP762121731BR", eventos: [
    { codigo: "BDE", tipo: "20", descricao: "Carteiro não atendido", recebedor: { nome: "NINGUEM" } },
    { codigo: "BDE", tipo: "01", descricao: "Objeto entregue ao destinatário", recebedor: { nome: "MARIA SILVA", documento: "123", comentario: "" } },
  ] }] };
  assertEquals(correiosReceiver(payload, "AP762121731BR"), { nome: "MARIA SILVA", documento: "123" });
  assertEquals(correiosReceiver({ objetos: [{ codObjeto: "AP762121731BR", eventos: [{ codigo: "BDE", tipo: "01", descricao: "Objeto entregue ao destinatário" }] }] }, "AP762121731BR"), null);
});
