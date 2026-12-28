// Modo conversa livre do suporte (Etapa 1): regras determinísticas (humano, encerramento, aviso de IA, NF)
// e o agente que conversa usando só ferramentas de LEITURA. Nenhuma ação de risco é executada aqui.
import { jsonSchema, stepCountIs, streamText, tool } from "npm:ai@7";
import type { CallLog, ConvMessage, GatewayConfig, OrderCtx, TrackingInfo } from "./support-ai.ts";
import { conversationTranscript, parseAgentText } from "./support-ai.ts";
import { refundPolicyAnswer, type SupportRefundConsult } from "./support-refund.ts";

const norm = (t: string) => (t || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();

export const AI_DISCLOSURE = "🤖 Aqui é o atendimento automático por IA, em fase de testes, e pode errar. Se algo não fizer sentido, é só pedir para falar com a equipe.";
const DISCLOSURE_MARK = "atendimento automático por IA";

/** "quero falar com atendente/humano/pessoa" → equipe na hora. */
export function isHumanRequest(text: string): boolean {
  const t = norm(text);
  return /\b(falar|conversar|atendimento|chamar|passa[r]?|quero|preciso)\b.{0,30}\b(humano|humana|atendente|pessoa|alguem|gente de verdade|equipe|vendedora|responsavel)\b/.test(t)
    || /^\s*(atendente|humano)\s*[!?.]*$/.test(t) || /\bnao (quero|e) (falar com )?(robo|ia|bot)\b/.test(t);
}

/** Mensagem curta de encerramento ("obrigada", "ok", "deu certo"). */
export function isClosingThanks(text: string): boolean {
  const t = norm(text).replace(/[!.,\s]+$/g, "");
  if (!t || t.length > 60 || /\?|\b(mas|porem|so que|ainda|nao chegou|cade)\b/.test(t)) return false;
  return /^((muito |mt |mto )?(obrigad[oa]s?|obg|brigad[oa]|valeu|vlw|grata|grato)|ok+|okay|deu certo|perfeito|certinho|certo|blz|beleza|show|otimo|top|combinado|entendi|resolvido|tudo certo|ta bom|tá bom|ah sim)([ !.,]*(obrigad[oa]|deu certo|valeu|sim|tudo certo|ta|viu|amiga|moca|moço|moco|💕|❤️|🙏|😊|👍|🥰|😘)*)*[ 💕❤️🙏😊👍🥰😘]*$/u.test(t)
    || /^[ 👍🙏❤️💕😊🥰😘]+$/u.test(t);
}

/** Aviso de IA na 1ª mensagem do agente e de novo após 24h sem aviso. */
export function needsAiDisclosure(conv: ConvMessage[], now: number): boolean {
  const last = [...conv].reverse().find((m) => m.from !== "cliente" && m.text.includes(DISCLOSURE_MARK));
  return !last || now - Date.parse(last.at) > 864e5;
}
export function withAiDisclosure(text: string, conv: ConvMessage[], now: number, enabled = true): string {
  if (!enabled || !text.trim() || text.includes(DISCLOSURE_MARK) || !needsAiDisclosure(conv, now)) return text;
  return `${text}\n\n${AI_DISCLOSURE}`;
}

export function isInvoiceRequest(text: string): boolean {
  const t = norm(text);
  return /\b(nota fiscal|nf-?e?|danfe|nota da (compra|minha compra)|cupom fiscal)\b/.test(t) && !/\bnumeracao\b/.test(t);
}

export type InvoiceDoc = { status: string; valor_total: number | null; danfe_url: string | null };
/** Nota "reduzida" (valor da NF menor que o pago) NUNCA vai à cliente. */
export function invoiceDecision(docs: InvoiceDoc[], saleTotal: number | null):
  { kind: "enviar"; url: string } | { kind: "equipe"; motivo: "nf_reduzida" | "nf_nao_autorizada" | "nf_sem_pdf" } {
  const ok = docs.filter((d) => d.status === "authorized");
  if (!ok.length) return { kind: "equipe", motivo: "nf_nao_autorizada" };
  const doc = ok[0];
  if (saleTotal != null && doc.valor_total != null && Number(doc.valor_total) + 0.01 < Number(saleTotal)) return { kind: "equipe", motivo: "nf_reduzida" };
  if (!doc.danfe_url) return { kind: "equipe", motivo: "nf_sem_pdf" };
  return { kind: "enviar", url: doc.danfe_url };
}
export const invoiceSendText = (nome: string | null, url: string) => `${nome ? nome + ", aqui" : "Aqui"} está a nota fiscal da sua compra 😊\n${url}`;
export const invoiceCheckText = (nome: string | null) => `${nome ? nome + ", vou" : "Vou"} verificar a sua nota fiscal com a equipe e já te retorno 🙏`;
export const humanHandoffText = (nome: string | null) => `Claro${nome ? ", " + nome : ""}! Já chamei alguém da equipe para continuar com você 🙏`;

/** Coorte estável por telefone: a mesma conversa fica sempre no mesmo modo. */
export function inFreeModeCohort(phone: string, pct: number): boolean {
  if (pct <= 0) return false; if (pct >= 100) return true;
  const k = String(phone || "").replace(/\D/g, "").slice(-8) || String(phone || "");
  let h = 2166136261; for (const c of k) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); }
  return ((h >>> 0) % 100) < pct;
}

export function rulesBlock(rules: { titulo: string; texto: string }[]): string {
  return rules.length ? "REGRAS DO ATENDIMENTO (siga sempre):\n" + rules.map((r) => `- ${r.titulo}: ${r.texto}`).join("\n") : "";
}

export type FreeDeps = {
  orders: OrderCtx[];
  tracking?: (ref: string) => Promise<TrackingInfo | null>;
  consultRefund?: (ref: string) => Promise<SupportRefundConsult>;
  sizesInStock: (ref: string, item: string) => Promise<unknown>;
  checkEligibility: (ref: string, tipo: "troca" | "devolucao") => Promise<unknown>;
  invoice?: (ref: string) => Promise<ReturnType<typeof invoiceDecision>>;
  credits?: () => Promise<unknown>;
  exchanges?: () => Promise<unknown>;
  /** Troca/devolução em andamento do pedido: bloqueia link novo da Central. */
  exchangeInProgress?: (ref?: string | null) => Promise<unknown>;
};
export type FreeOutcome = { text: string; tools: string[]; handoff: string | null; link?: { ref: string; tipo: "troca" | "devolucao" } | null };

export async function runFreeAgent(model: any, rules: string, nome: string | null, conv: ConvMessage[], deps: FreeDeps,
  log: (c: CallLog) => void, modelName: string, timeoutMs: number, guarded: boolean): Promise<FreeOutcome> {
  const used: string[] = []; let handoff: string | null = null; let link: FreeOutcome["link"] = null;
  const ref = (p: string) => deps.orders.find((o) => o.ref === p);
  const one = { type: "object" as const, additionalProperties: false, required: ["pedido"], properties: { pedido: { type: "string" } } };
  const none = jsonSchema<Record<string, never>>({ type: "object", additionalProperties: false, properties: {}, required: [] });
  const t = <A,>(name: string, description: string, schema: any, fn: (a: A) => Promise<unknown>) => tool({
    description, inputSchema: jsonSchema<A>(schema),
    execute: async (a: A) => { used.push(name); try { return await fn(a); } catch { return { erro: "consulta_indisponivel" }; } },
  });
  const tools = {
    pedidos: tool({ description: "Pedidos e itens da cliente (forma de pagamento, status, entrega).", inputSchema: none, execute: async () => { used.push("pedidos"); return deps.orders; } }),
    rastreio: t<{ pedido: string }>("rastreio", "Rastreio real e etapa de um pedido online.", one, async ({ pedido }) => ref(pedido) && deps.tracking ? (await deps.tracking(pedido)) ?? { erro: "sem_envio" } : { erro: "pedido_inexistente" }),
    estorno: t<{ pedido: string }>("estorno", "Status, valor, forma e data do estorno de um pedido.", one, async ({ pedido }) => ref(pedido) && deps.consultRefund ? deps.consultRefund(pedido) : { erro: "pedido_inexistente" }),
    prazo_estorno: tool({ description: "Texto oficial de prazo/forma do estorno pelos pagamentos reais.", inputSchema: none, execute: async () => { used.push("prazo_estorno"); return refundPolicyAnswer(nome, deps.orders); } }),
    elegibilidade: t<{ pedido: string; tipo: "troca" | "devolucao" }>("elegibilidade", "Prazo de troca/devolução de um pedido.", { type: "object", additionalProperties: false, required: ["pedido", "tipo"], properties: { pedido: { type: "string" }, tipo: { type: "string", enum: ["troca", "devolucao"] } } }, async ({ pedido, tipo }) => ref(pedido) ? deps.checkEligibility(pedido, tipo) : { erro: "pedido_inexistente" }),
    trocas_reversas: tool({ description: "Trocas/devoluções e reversas (código, validade, status).", inputSchema: none, execute: async () => { used.push("trocas_reversas"); return deps.exchanges ? deps.exchanges() : []; } }),
    nota_fiscal: t<{ pedido: string }>("nota_fiscal", "Se existe nota fiscal que pode ser enviada à cliente.", one, async ({ pedido }) => {
      const d = ref(pedido) && deps.invoice ? await deps.invoice(pedido) : { kind: "equipe", motivo: "nf_nao_autorizada" } as const;
      if (d.kind === "equipe") { handoff = d.motivo; return { disponivel: false, instrucao: "diga que vai verificar com a equipe" }; }
      return { disponivel: true, escreva_no_texto: d.url };
    }),
    cashback_vale: tool({ description: "Cashback e vale-troca disponíveis.", inputSchema: none, execute: async () => { used.push("cashback_vale"); return deps.credits ? deps.credits() : []; } }),
    numeracoes: t<{ pedido: string; item: string }>("numeracoes", "Numerações com estoque do produto de um item.", { type: "object", additionalProperties: false, required: ["pedido", "item"], properties: { pedido: { type: "string" }, item: { type: "string" } } }, async ({ pedido, item }) => ref(pedido) ? deps.sizesInStock(pedido, item) : { erro: "pedido_inexistente" }),
    // Gera o link oficial da Central só quando a elegibilidade (mesmas faixas do fluxo) libera; o sistema coloca o link.
    enviar_link: t<{ pedido: string; tipo: "troca" | "devolucao" }>("enviar_link", "Envia à cliente o link da Central para gerar o código de troca ou devolução. Use quando ela já quer trocar/devolver; confere o prazo antes.", { type: "object", additionalProperties: false, required: ["pedido", "tipo"], properties: { pedido: { type: "string" }, tipo: { type: "string", enum: ["troca", "devolucao"] } } }, async ({ pedido, tipo }) => {
      if (!ref(pedido)) return { erro: "pedido_inexistente" };
      if (deps.exchangeInProgress && await deps.exchangeInProgress(pedido)) { handoff = "troca_ja_aberta"; return { ok: false, instrucao: "já existe troca/devolução em andamento neste pedido: NÃO envie link; diga que vai verificar com a equipe" }; }
      const e = await deps.checkEligibility(pedido, tipo) as { elegivel?: string; motivo?: string };
      if (e?.elegivel !== "eligible") { handoff = "link_" + (e?.motivo ?? "fora_da_regra"); return { ok: false, instrucao: "diga que vai verificar com a equipe" }; }
      link = { ref: pedido, tipo };
      return { ok: true, instrucao: "escreva {{link}} no texto onde o link deve aparecer; não invente URL" };
    }),
    passar_equipe: t<{ motivo: string }>("passar_equipe", "Passa para a equipe: dado não encontrado, situação sensível ou ação de risco (estorno, exceção de prazo, reenvio).", { type: "object", additionalProperties: false, required: ["motivo"], properties: { motivo: { type: "string" } } }, async ({ motivo }) => { handoff = motivo.slice(0, 80); return { ok: true }; }),
  };
  const instructions = `Você é atendente da Banana Calçados. Converse e resolva com os DADOS REAIS das ferramentas; nunca invente prazo, valor ou status.
${rules}
- Pedidos se chamam P1, P2…; itens I1, I2…
- NUNCA execute nem prometa estorno, exceção de prazo ou reenvio por conta da loja: chame passar_equipe.
- Leia a conversa inteira: nunca pergunte o que a cliente já respondeu (ex.: "não deu no meu pé" = motivo tamanho).
- Se ela quer trocar/devolver, use enviar_link em vez de só explicar.
- Se não achar o dado, chame passar_equipe. Primeiro nome: ${nome ?? "desconhecido"}.
- Resposta curta (máx. 3 frases), direta, 1 emoji no máximo, em português.`;
  const t0 = Date.now();
  const result = streamText({
    model, instructions, tools, stopWhen: stepCountIs(12), abortSignal: AbortSignal.timeout(timeoutMs), ...(guarded ? { maxRetries: 0 } : {}),
    messages: [{ role: "user", content: `CONVERSA (a última linha é a mais recente):\n${conversationTranscript(conv)}` }],
  });
  let text = parseAgentText(await result.text);
  log({ kind: "agente", model: modelName, ok: true, ms: Date.now() - t0 });
  if (link && !text.includes("{{link}}")) text = `${text.trim()}\n{{link}}`;
  return { text, tools: used, handoff, link };
}

// Coorte da conversa livre (support_settings.free_mode_pct): a resposta livre só substitui o texto do fluxo
// quando o fluxo não tem ação automática nem caso protegido; ações existentes e travas continuam valendo.
const PROTECTED_HANDOFF = /troca_aberta|sensiv|sensív|humano|atendente|equipe_pedida|nf_|correios|comentario|estorno|defeito|chargeback|procon|juridic|advog|agress|indeniz|ameaca/i;
export function freeModeReplaces(o: {
  link?: unknown; linkGroups?: unknown[] | null; tracking?: unknown; refundPolicyAnswer?: boolean; policyAnswer?: boolean;
  consolidation?: unknown; resolved?: boolean; defect?: unknown; correiosAlert?: boolean; publicComment?: boolean;
  multiOrders?: unknown; lateFee?: unknown; returnFlowPendingLink?: unknown; reverseCodeAnswer?: unknown; activeExchangeReason?: unknown; handoff?: { motivo: string } | null;
}, free: { text: string; handoff: string | null } | null): boolean {
  if (!free || free.handoff || !free.text?.trim()) return false;
  if (o.link || o.linkGroups?.length || o.tracking || o.refundPolicyAnswer || o.policyAnswer || o.consolidation || o.resolved
    || o.defect || o.correiosAlert || o.publicComment || o.multiOrders || o.lateFee || o.returnFlowPendingLink || o.reverseCodeAnswer || o.activeExchangeReason) return false;
  return !o.handoff || !PROTECTED_HANDOFF.test(o.handoff.motivo);
}
