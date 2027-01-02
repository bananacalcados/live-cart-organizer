// Fase 4b — triagem e agente de suporte por IA (modo sombra).
// A IA só sugere texto e pede ações por ferramenta; quem decide e valida é o servidor.
import { createOpenAI } from "npm:@ai-sdk/openai@4";
import { createAnthropic } from "npm:@ai-sdk/anthropic@4";
import { isClaudeModel } from "./support-ai-retry.ts";
import { jsonSchema, Output, stepCountIs, streamText, tool } from "npm:ai@7";
import { z } from "npm:zod@3";
import { createLovableAiGatewayRunIdFetch } from "./run-id.ts";
import { alreadyResolved, CONSOLIDATION_TEXT, cpfRequestAllowed, extraExchangeQuestionAnswer, isPolicyQuestion, isRefundStatusQuestion, policyAnswerText, linkText, preferredLink, publicCommentReply, silentHandoffText, type SupportFacts, waitingMinutes } from "./support-policy.ts";
import { completedRefundText, isRefundPolicyQuestion, refundPolicyAnswer, type SupportRefundConsult } from "./support-refund.ts";
import { currentCustomerText, insistsOnReturn, recentCustomerTexts, isSizeComplaint, resolveReturnFlow, returnFlowContinuation, type ReturnFlowContext, type ReturnFlowState } from "./support-return-flow.ts";
import { instagramDmHandoff } from "./instagram-support.ts";
import { correiosRefusedCode, hasDefectPhoto, isSensitiveText, mentionsDefect } from "./support-sensitivity.ts";
import { MULTI_ORDER_MAX, WHICH_ITEM_MARK, WHICH_PRODUCT_MARK, distinctItems, itemAlreadySaid, whichItemQuestion, groupByShipment, groupedLinkText, multiTrackingText, parseProductSelection, recentTrackableOrders, reportsNonReceipt, reportsOneOfManyMissing, whichProductQuestion } from "./support-multi-orders.ts";
import { AGENCY_WAIT_TEXT, agencyRefusalText } from "./support-agency.ts";
import { REVERSE_CODE_WARNING, asksForReverseCode, expiredReverseCodeText, reverseCodeDecision, strongReverseCodeInsistence, validReverseCodeText, type SupportReverseCodeContext } from "./support-reverse-code.ts";
import { activeExchangeReply, asksActiveExchangeStatus, exchangeStageLabel, OPEN_EXCHANGE_ACK_MARK, openExchangeAckText, openExchangeMessageKind, reportsAlreadyPosted, type SupportActiveExchange } from "./support-active-exchange.ts";
import { SUPPORT_IDENTIFICATION_QUESTION, SUPPORT_NAME_QUESTION_MARK } from "./support-phone.ts";

export const TRIAGE_CATEGORIES = ["venda", "troca", "devolucao", "troca_ou_devolucao_ambiguo", "rastreio", "outro_suporte", "nada"] as const;
export type TriageCategory = typeof TRIAGE_CATEGORIES[number];
export type Triage = { categoria: TriageCategory; confianca: number; justificativa: string; motivo_tamanho: boolean; facts?: SupportFacts };

export type ConvMessage = { from: "cliente" | "loja"; text: string; at: string; instance_id?: string | null; instance?: string; human?: boolean };
export type OrderItem = { item: string; produto: string; tamanho: string | null; quantidade: number };
export type OrderCtx = {
  ref: string; // P1, P2… (o id real fica só no servidor)
  data: string; canal: "online" | "loja"; status: string; entregue_em: string | null; itens: OrderItem[];
  payment_method?: string | null;
};

/** Tira CPF, telefones, e-mails e CEPs antes de mandar para o modelo. */
export function sanitizeText(t: string): string {
  return (t || "")
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, "[email]")
    .replace(/\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/g, "[cpf]")
    .replace(/\b\d{5}-?\d{3}\b/g, "[cep]")
    .replace(/\+?\d[\d\s().-]{7,}\d/g, "[numero]")
    .slice(0, 800);
}

export function firstName(name: string | null | undefined): string | null {
  const f = (name || "").trim().split(/\s+/)[0] || "";
  if (!f || /\d|@/.test(f) || !/\p{L}{2}/u.test(f)) return null;
  return f.charAt(0).toUpperCase() + f.slice(1).toLowerCase();
}

export function describeMediaText(text: string, from: "cliente" | "loja" = "cliente"): string {
  const owner = from === "cliente" ? "da cliente" : "da loja";
  return (text || "")
    .replace(/(?:📎\s*|\[)(áudio|audio)\b(?:\])?/gi, `[Mídia: áudio ${owner}; conteúdo não transcrito]`)
    .replace(/(?:📎\s*|\[)(imagem|image)\b(?:\])?/gi, `[Mídia: imagem ${owner}; conteúdo visual não analisado]`)
    .replace(/(?:📎\s*|\[)(documento|document)\b(?:\])?/gi, `[Mídia: documento ${owner}; conteúdo não lido]`)
    .replace(/(?:📎\s*|\[)(vídeo|video)\b(?:\])?/gi, `[Mídia: vídeo ${owner}; conteúdo não analisado]`);
}

export function transcript(msgs: ConvMessage[]): string {
  return msgs.map((m) => `${m.at} [${m.instance ?? "WhatsApp"}; id=${m.instance_id ?? "atual"}${m.human ? "; HUMANO" : ""}] ${m.from === "cliente" ? "CLIENTE" : "LOJA"}: ${sanitizeText(describeMediaText(m.text, m.from))}`).join("\n");
}

export const SUPPORT_AI_HISTORY_LIMIT = 40;
const OLD_SUPPORT_CONTEXT = /tro[ck]|devo|reembol|estorn|rastre|entreg|defeit|avaria|numera|tamanho|pequen|grand|apert|larg|procon|reclame|postagem|correio/i;

/** Mantém o desfecho recente e um resumo determinístico do restante, sem apagar o contexto usado pelas travas. */
export function conversationTranscript(msgs: ConvMessage[], limit = SUPPORT_AI_HISTORY_LIMIT): string {
  if (msgs.length <= limit) return transcript(msgs);
  const older = msgs.slice(0, -limit);
  const recent = msgs.slice(-limit);
  const relevant = older.filter((m) => OLD_SUPPORT_CONTEXT.test(m.text)).slice(-6);
  const media = older.filter((m) => /📎|\[(?:imagem|image|áudio|audio|document|documento|vídeo|video)\]/i.test(m.text)).length;
  const instances = [...new Set(older.map((m) => m.instance).filter(Boolean))].join(", ") || "WhatsApp";
  const summary = [
    "RESUMO DO HISTÓRICO ANTIGO (não responda a estas mensagens antigas):",
    `${older.length} mensagens entre ${older[0].at} e ${older[older.length - 1].at}; ${older.filter((m) => m.from === "cliente").length} da cliente e ${older.filter((m) => m.from === "loja").length} da loja; ${media} mídias sem conteúdo analisado; instâncias: ${instances}.`,
    relevant.length ? `Trechos antigos relacionados a suporte:\n${transcript(relevant)}` : "Sem trechos antigos adicionais de suporte.",
    "MENSAGENS RECENTES (a última é a atual):",
  ].join("\n");
  return `${summary}\n${transcript(recent)}`;
}

/** Mapeia a triagem para a intenção antiga (contador por tipo e compatibilidade). */
export function triageToIntent(c: TriageCategory): "troca" | "devolucao" | "rastreio" | "indefinido" {
  return c === "troca" ? "troca" : c === "devolucao" ? "devolucao" : c === "rastreio" ? "rastreio" : "indefinido";
}
/** Categorias que pertencem à linha SUPORTE do WhatsApp do PDV. */
export const SUPPORT_CATEGORIES: TriageCategory[] = ["troca", "devolucao", "troca_ou_devolucao_ambiguo", "rastreio", "outro_suporte"];
/** Moveria para a linha SUPORTE: triagem de suporte ou agente escalou para humano. */
export const shouldRouteSupport = (c: TriageCategory, escalated: boolean) => escalated || SUPPORT_CATEGORIES.includes(c);
export const triageIgnores = (c: TriageCategory) => c === "venda" || c === "nada";

const TRIAGE_SCHEMA = jsonSchema<Triage>({
  type: "object", additionalProperties: false,
  required: ["categoria", "confianca", "justificativa", "motivo_tamanho", "facts"],
  properties: {
    categoria: { type: "string", enum: [...TRIAGE_CATEGORIES] },
    confianca: { type: "number", description: "0 a 1" },
    justificativa: { type: "string", description: "uma frase curta" },
    motivo_tamanho: { type: "boolean", description: "a cliente cita tamanho/numeração/modelo/ficou pequeno ou grande" },
    facts: { type: "object", additionalProperties: false, required: ["originality", "danger", "selected_ref", "insisted_return", "exchange_offer_made", "same_subject_instance", "confirmed_product"], properties: {
      originality: { type: "boolean", description: "alegação ou suspeita de falsificado, réplica ou não original" },
      danger: { type: "boolean", description: "SOMENTE ameaça de Procon/advogado/Reclame Aqui/processo, contestação/chargeback no cartão, cliente agressiva/ofensiva ou pedido de indenização, na mensagem atual. Dúvida de procedimento, defeito, insatisfação ou querer devolução em vez de troca NÃO é risco" },
      selected_ref: { type: ["string", "null"], description: "P1/P2 se cliente identificou inequivocamente o pedido; null se não" },
      insisted_return: { type: "boolean", description: "insistiu na devolução depois de oferta humana de troca com link no histórico" },
      exchange_offer_made: { type: "boolean", description: "já houve oferta de troca pela loja nesse mesmo assunto, em qualquer número; não repetir oferta" },
      same_subject_instance: { type: ["string", "null"], description: "id da OUTRA instância onde HUMANO respondeu nas últimas 72h SOBRE O MESMO assunto de suporte; não inferir por saudação ou venda diferente" },
      confirmed_product: { type: ["string", "null"], description: "nome exato do produto que a cliente confirmou explicitamente após a pergunta de identificação por CPF; null antes da confirmação" },
    } },
  },
});

const TRIAGE_INSTRUCTIONS = `Você classifica conversas de WhatsApp ou Instagram Direct de uma loja de calçados. Não responda à cliente.
Leia as últimas mensagens (a mais recente é a última) e o contexto de pedidos e escolha UMA categoria:
- venda: quer comprar, preço, estoque para comprar, pagamento de compra nova.
- troca: pede explicitamente troca ou outro tamanho/modelo/cor.
- devolucao: pede explicitamente devolução/devolver, inclusive por tamanho; a oferta de troca é feita pelo agente, não altere a intenção original.
- troca_ou_devolucao_ambiguo: fala em trocar/devolver sem dar para saber qual.
- rastreio: cadê meu pedido, código/link de rastreio, não chegou, quando chega, status da entrega.
- outro_suporte: extravio, pagamento de pedido já feito, reclamação.
- nada: saudação, agradecimento, assunto sem relação.
Considere o histórico unificado e marque fatos do assunto ATUAL, não reclamações antigas já resolvidas. Indique outra instância só se uma pessoa respondeu sobre esse mesmo assunto nas últimas 72h; mensagens automáticas não contam.
Seja conservador: na dúvida entre troca e devolução use troca_ou_devolucao_ambiguo.
Responda SOMENTE com um objeto JSON válido, sem markdown, contendo categoria, confianca, justificativa, motivo_tamanho e facts com exatamente: originality, danger, selected_ref, insisted_return, exchange_offer_made, same_subject_instance, confirmed_product.`;

export type GatewayConfig = { apiKey: string; baseURL: string; timeoutMs: number; guardedFetch?: typeof fetch; anthropicApiKey?: string | null };
export type CallLog = { kind: "triagem" | "agente"; model: string; ok: boolean; error?: string; ms: number; inTok?: number; outTok?: number };

function provider(cfg: GatewayConfig) {
  const run = createLovableAiGatewayRunIdFetch();
  return createOpenAI({
    baseURL: `${cfg.baseURL.replace(/\/+$/, "").replace(/\/v1$/, "")}/v1`,
    apiKey: cfg.apiKey,
    headers: { "Lovable-API-Key": cfg.apiKey, "X-Lovable-AIG-SDK": "vercel-ai-sdk" },
    fetch: cfg.guardedFetch ?? run.fetch,
  });
}
/** Modelo Claude (motor reserva, chave própria) ou Lovable AI (Responses). O mesmo fetch protegido reserva/registra as duas. */
export function languageModel(cfg: GatewayConfig, model: string) {
  if (!isClaudeModel(model)) return provider(cfg).responses(model);
  if (!cfg.anthropicApiKey) throw new Error("sem_chave_claude");
  return createAnthropic({ apiKey: cfg.anthropicApiKey, ...(cfg.guardedFetch ? { fetch: cfg.guardedFetch } : {}) })(model.replace(/^anthropic\//i, ""));
}
const reasoningOpts = { store: false, forceReasoning: true, reasoningEffort: "low", reasoningSummary: "auto", include: ["reasoning.encrypted_content"] };

/** Prefer the real provider/reservation cause over the SDK's generic "No output generated". */
export function realError(cfg: GatewayConfig, e: unknown): string {
  const sdk = String((e as Error)?.message || e);
  const real = (cfg.guardedFetch as any)?.lastError?.() as string | null | undefined;
  return (real && !sdk.includes(real) ? `${real} | ${sdk}` : sdk).slice(0, 400);
}
/** O registro de tentativas lê a mensagem do erro lançado: troca pelo motivo real (reserva/HTTP), mantendo o objeto. */
export function withRealError(cfg: GatewayConfig, e: unknown): unknown {
  const msg = realError(cfg, e);
  if (e instanceof Error) { try { e.message = msg; } catch { /* somente leitura */ } return e; }
  return new Error(msg);
}

async function usage(result: any) {
  try { const u = await result.totalUsage; return { inTok: u?.inputTokens, outTok: u?.outputTokens }; } catch { return {}; }
}

const TRIAGE_TEXT_SCHEMA = z.object({
  categoria: z.enum(TRIAGE_CATEGORIES),
  confianca: z.number().min(0).max(1),
  justificativa: z.string().max(300),
  motivo_tamanho: z.boolean(),
  facts: z.object({
    originality: z.boolean(), danger: z.boolean(), selected_ref: z.string().nullable(),
    insisted_return: z.boolean(), exchange_offer_made: z.boolean(),
    same_subject_instance: z.string().nullable(), confirmed_product: z.string().nullable(),
  }).strict(),
}).strict();
const AGENT_TEXT_SCHEMA = z.string().max(4000);

const FACT_DEFAULTS = { originality: false, danger: false, selected_ref: null, insisted_return: false, exchange_offer_made: false, same_subject_instance: null, confirmed_product: null };

/** Normaliza variações inofensivas (chaves extras, null em boolean, confiança fora da faixa) antes do schema estrito. */
function normalizeTriage(raw: any): unknown {
  if (!raw || typeof raw !== "object") return raw;
  const f = raw.facts && typeof raw.facts === "object" ? raw.facts : {};
  const facts: Record<string, unknown> = {};
  for (const [k, d] of Object.entries(FACT_DEFAULTS)) {
    const v = f[k];
    facts[k] = typeof d === "boolean" ? v === true : (typeof v === "string" && v.trim() ? v : null);
  }
  const c = Number(raw.confianca);
  return {
    categoria: raw.categoria,
    confianca: Number.isFinite(c) ? Math.min(1, Math.max(0, c > 1 && c <= 100 ? c / 100 : c)) : 0,
    justificativa: String(raw.justificativa ?? "").slice(0, 300),
    motivo_tamanho: raw.motivo_tamanho === true,
    facts,
  };
}

export function parseTriageOutput(value: unknown): Triage {
  let parsed = value;
  if (typeof value === "string") {
    const text = value.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
    if (!text) throw new Error("triagem_vazia_ou_invalida");
    try { parsed = JSON.parse(text); } catch { throw new Error("triagem_vazia_ou_invalida"); }
  }
  const checked = TRIAGE_TEXT_SCHEMA.safeParse(normalizeTriage(parsed));
  if (!checked.success) throw new Error("triagem_vazia_ou_invalida");
  return checked.data;
}

export function parseAgentText(value: unknown): string {
  const checked = AGENT_TEXT_SCHEMA.safeParse(value);
  if (!checked.success) throw new Error("resposta_do_agente_invalida");
  return checked.data.trim().slice(0, 1000);
}

export async function runTriage(cfg: GatewayConfig, model: string, conv: ConvMessage[], orders: OrderCtx[], log: (c: CallLog) => void): Promise<Triage> {
  const t0 = Date.now();
  try {
    const result = streamText({
      model: languageModel(cfg, model),
      instructions: TRIAGE_INSTRUCTIONS,
      // Envia o JSON schema estrito ao gateway (sem ele o modelo inventava chaves em facts);
      // a leitura continua sendo result.text + validação Zod local. Claude recebe só a instrução de JSON.
      ...(isClaudeModel(model) ? { maxOutputTokens: 2000 } : { output: Output.object({ schema: TRIAGE_SCHEMA }) }),
      messages: [{ role: "user", content: `PEDIDOS (60 dias):\n${JSON.stringify(orders)}\n\nCONVERSA:\n${conversationTranscript(conv)}` }],
      ...(cfg.guardedFetch ? { maxRetries: 0 } : {}),
      abortSignal: AbortSignal.timeout(cfg.timeoutMs),
      providerOptions: { openai: reasoningOpts as any },
    });
    const out = parseTriageOutput(await result.text);
    log({ kind: "triagem", model, ok: true, ms: Date.now() - t0, ...(await usage(result)) });
    return out;
  } catch (e) {
    log({ kind: "triagem", model, ok: false, error: realError(cfg, e), ms: Date.now() - t0 });
    throw withRealError(cfg, e);
  }
}

/** Ferramentas: o servidor implementa e valida. */
/** Rastreio do pedido. url = página pública de rastreio (a mesma enviada na confirmação). */
export type TrackingInfo = {
  url: string | null; etapa: "em_separacao" | "separado" | "enviado" | "entregue" | "sem_envio";
  enviado_em: string | null; entregue_em: string | null; ocorrencia: boolean; dias_desde_envio: number | null;
  ultimo_evento?: string | null;
};
/** Atraso grande: enviado há mais de 15 dias sem entrega. */
export const TRACKING_LATE_DAYS = 15;
export function trackingNeedsHuman(t: TrackingInfo): string | null {
  if (t.ocorrencia) return "ocorrencia_na_entrega";
  if (t.etapa !== "sem_envio" && t.etapa !== "entregue" && !t.url) return "sem_rastreio";
  if (t.etapa === "enviado" && (t.dias_desde_envio ?? 0) > TRACKING_LATE_DAYS) return "atraso_grande";
  return null;
}
export type AgentDeps = {
  orders: OrderCtx[];
  tracking?: (ref: string) => Promise<TrackingInfo | null>;
  /** Último evento do rastreio, só para a resposta de atraso grande (independe de tracking_share_last_event). */
  trackingLastEvent?: (ref: string) => string | null;
  /** Chave do pacote físico (pedidos despachados juntos compartilham). */
  shipmentKey?: (ref: string) => string | null;
  checkEligibility: (ref: string, tipo: "troca" | "devolucao", reportedDate?: string | null, reason?: string | null, extraOpts?: { selected?: boolean }) => Promise<{ elegivel: string; motivo: string; prazo_ate: string | null; taxa?: number | null; pedido_da_cliente_em?: string | null }>;
  /** Foto real (imagem recebida) mais recente da cliente nos últimos 7 dias; texto "mandei a foto" não conta. */
  defectPhoto?: () => Promise<string | null>;
  /** Cria/reaproveita o link de pagamento do frete da troca fora do prazo (8º ao 14º dia). */
  lateFeeLink?: (ref: string) => Promise<{ url: string | null; total: number | null; paid?: boolean; motivo?: string }>;
  /** Só no acumulado autorizado pelo dono: libera o link fora do prazo quando a falha foi nossa. */
  backlogDeadlineException?: (e: { elegivel: string; motivo: string; prazo_ate?: string | null; entrega_em?: string | null }) => { ok: boolean; motivo: string };
  sizesInStock: (ref: string, item: string) => Promise<{ tamanhos: string[] } | { erro: string }>;
  offersAlreadyMade: number;
  maxOffers: number;
  consolidation?: { id: string; label: string } | null;
  publicComment?: boolean;
  supportPhone?: string | null;
  instagram?: boolean;
  instagramHandle?: string | null;
  now?: number;
  shippedAt?: (ref: string) => Promise<string | null>;
  customerReceivedDate?: (ref: string, shippedAt: string | null) => Promise<{ date: string | null; claimed: boolean }>;
  /** O contexto já validou a entrega para este pedido; não reaplicar relato genérico a outro pacote. */
  deliveryEvidenceHandled?: boolean;
  /** Reversa(s) da cliente pelo telefone: código e validade para responder recusa dos Correios. */
  reverseInfo?: () => Promise<{ codigo: string; valido_ate: string | null } | null>;
  /** Pedido e solicitação mais recentes; consulta preguiçosa só quando a cliente pede código/link. */
  reverseCode?: () => Promise<SupportReverseCodeContext | null>;
  /** Troca/devolução aberta ou com código de postagem para responder status/postagem sem aplicar fora_do_prazo. */
  activeExchange?: (ref?: string | null) => Promise<SupportActiveExchange | null>;
  /** Troca/devolução EM ANDAMENTO (aberta ou concluída há até 15 dias): com ela, nunca sai link novo da Central. */
  exchangeInProgress?: (ref?: string | null) => Promise<SupportActiveExchange | null>;
  cpfLookup?: () => Promise<{ found?: boolean; error?: string; multiple?: boolean; first_name?: string; product?: string; month?: string; confirmed?: boolean; different_phone?: boolean }>;
  consultRefund?: (ref: string) => Promise<SupportRefundConsult>;
  returnFlow?: ReturnFlowContext | null;
};
export type AgentAction = { acao: string; pedido: Record<string, unknown>; resultado: unknown };
export function agentOutcomeIsEmpty(out: Pick<AgentOutcome, "text" | "actions" | "link" | "handoff" | "tracking" | "consolidation" | "refund">): boolean {
  return !out.text.trim() && out.actions.length === 0 && !out.link && !out.handoff && !out.tracking && !out.consolidation && !out.refund;
}

export type AgentOutcome = {
  text: string; actions: AgentAction[]; policyAnswer?: boolean;
  link: { ref: string; tipo: "troca" | "devolucao" } | null;
  handoff: { motivo: string; resumo: string } | null;
  defect?: { photo: boolean; description: string; photoUrl?: string | null; awaitingApproval?: boolean };
  lateFee?: { ref: string; url: string; total: number | null } | null;
  exchangeOffered: boolean;
  tracking: { ref: string; info: TrackingInfo } | null;
  consolidation?: { id: string; label: string } | null;
  cpfDifferentPhone?: boolean;
  correiosAlert?: boolean;
  /** Atraso grande na entrega: resposta com último status + Pedido de Informação (support-late-delivery.ts). */
  lateDelivery?: boolean;
  resolved?: boolean;
  prazoPorEnvio?: boolean;
  prazoPorRecebimentoInformado?: boolean;
  publicComment?: boolean;
  refund?: SupportRefundConsult | null;
  refundPolicyAnswer?: boolean;
  returnFlowState?: ReturnFlowState | null;
  returnFlowReason?: string | null;
  returnFlowPendingLink?: "troca" | "devolucao" | null;
  reverseCodeAnswer?: "valido" | "vencido";
  activeExchangeReason?: string | null;
  identificationQuestion?: boolean;
  multiOrders?: "rastreio_varios_pedidos" | "perguntou_qual_produto";
  /** Um link por pacote físico (refs P1…); 2+ pedidos no mesmo pacote = link agrupado. */
  linkGroups?: { refs: string[]; tipo: "troca" | "devolucao" }[] | null;
};

export const CORREIOS_RETRY_MARKER = "Pode tentar postar de novo?";

/**
 * Regra do dono (28/12/2026): quem já tem troca/devolução em andamento nunca recebe link novo da Central.
 * Responde pela etapa real, confirma curto ou passa para a equipe; null = cliente pede troca de OUTRO pedido.
 */
export function openExchangeOutcome(base: AgentOutcome, nome: string | null, active: SupportActiveExchange, curText: string,
  conv: ConvMessage[], now: number, opts: { refKnown: boolean }): AgentOutcome | null {
  const kind = openExchangeMessageKind(curText);
  // Pedido NOVO de troca/devolução (outro produto, reclamação de tamanho/defeito ou "quero trocar") e existe pedido mais novo sem troca: fluxo normal decide; a trava final ainda barra link no pedido que já tem troca.
  const fresh = kind === "novo_pedido" || isSizeComplaint(curText) || mentionsDefect(curText)
    || /\b(quero|queria|gostaria|preciso|como|posso|pode|tem como|da pra)\b.{0,40}\b(trocar|troca|devolver|devolucao)\b/.test(curText.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase());
  if (!opts.refKnown && active.newerOrderFree && fresh && kind !== "audio") return null;
  const out: AgentOutcome = { ...base, link: null, linkGroups: undefined, exchangeOffered: false, returnFlowPendingLink: undefined, multiOrders: undefined, lateFee: undefined };
  const stage = exchangeStageLabel(active);
  const log = (resultado: Record<string, unknown>) => out.actions.push({ acao: "troca_ja_aberta_sem_link_novo", pedido: { pedido: active.ref ?? null, etapa: stage, tem_codigo: !!active.code }, resultado });
  if (kind === "audio" || kind === "muda_troca" || kind === "novo_pedido") {
    const motivo = kind === "audio" ? "troca_aberta_audio" : kind === "novo_pedido" ? "troca_aberta_novo_pedido_mesmo_pedido" : "troca_aberta_alteracao";
    log({ decisao: "equipe", motivo });
    out.activeExchangeReason = null;
    out.handoff = { motivo, resumo: `Já existe ${active.tipo === "devolucao" ? "devolução" : "troca"} em andamento (${stage}${active.code ? `, código ${active.code}` : ""}). ${kind === "audio" ? "Cliente mandou áudio" : `Cliente escreveu: "${curText.slice(0, 160)}"`}. Não enviar link nem código novo.` };
    // Equipe assume em silêncio (linha Em suporte); nenhuma mensagem automática com link ou código.
    out.text = "";
    return out;
  }
  if (kind === "confirmacao") {
    // Um "Anotado" por dia: repetido vira silêncio, nunca link.
    const acked = conv.some((m) => m.from !== "cliente" && m.text.includes(OPEN_EXCHANGE_ACK_MARK) && now - Date.parse(m.at) <= 864e5);
    log({ decisao: acked ? "silencio" : "confirmacao_curta" });
    out.handoff = null;
    out.activeExchangeReason = acked ? "troca_em_andamento_sem_resposta" : "troca_em_andamento_anotado";
    out.resolved = acked;
    out.text = acked ? "" : openExchangeAckText(nome);
    return out;
  }
  const reply = activeExchangeReply(nome, active, curText, now);
  log({ decisao: "status", reason: reply.reason });
  out.handoff = null;
  out.activeExchangeReason = reply.reason;
  out.text = reply.text;
  return out;
}

export async function runAgent(cfg: GatewayConfig, model: string, script: string, nome: string | null, triage: Triage,
  conv: ConvMessage[], deps: AgentDeps, log: (c: CallLog) => void, onModelCall?: () => void): Promise<AgentOutcome> {
  const o = await runAgentCore(cfg, model, script, nome, triage, conv, deps, log, onModelCall);
  // Trava final: qualquer caminho (fluxo, ferramenta da IA, link pendente) que termine em link para pedido com troca em andamento.
  const refs = [...new Set([...(o.linkGroups ?? []).flatMap((g) => g.refs), ...(o.link ? [o.link.ref] : [])])];
  if (!refs.length || !deps.exchangeInProgress) return o;
  for (const ref of refs) {
    const active = await deps.exchangeInProgress(ref);
    if (!active) continue;
    const curText = currentCustomerText(conv);
    // Mesmo pedindo outro produto: se o link cairia no pedido que já tem troca, vai para a equipe, nunca link.
    return openExchangeOutcome(o, nome, active, curText, conv, deps.now ?? Date.now(), { refKnown: true })!;
  }
  return o;
}

async function runAgentCore(cfg: GatewayConfig, model: string, script: string, nome: string | null, triage: Triage,
  conv: ConvMessage[], deps: AgentDeps, log: (c: CallLog) => void, onModelCall?: () => void): Promise<AgentOutcome> {
  const actions: AgentAction[] = [];
  const out: AgentOutcome = { text: "", actions, link: null, handoff: null, exchangeOffered: false, tracking: null };
  const rec = (acao: string, pedido: Record<string, unknown>, resultado: unknown) => { actions.push({ acao, pedido, resultado }); return resultado; };
  const refOk = (ref: string) => deps.orders.find((o) => o.ref === ref);
  const tipoSchema = { type: "string" as const, enum: ["troca", "devolucao"] };

  const now = deps.now ?? Date.now();
  // Escalar em silêncio: vai para a linha SUPORTE com resumo; texto à cliente só se ela espera há >30 min e houver algo útil.
  const handoff = (motivo: string, resumo: string): AgentOutcome => ({ ...out, text: silentHandoffText(motivo, waitingMinutes(conv, now), nome), handoff: { motivo, resumo } });
  const appendExtra = (baseText: string) => {
    const extra = extraExchangeQuestionAnswer(curText);
    if (!extra || baseText.includes("2 dias úteis")) return baseText;
    const combined = `${baseText}\n\n${extra}`;
    return combined.length <= 980 ? combined : baseText;
  };
  const alreadyAskedIdentity = conv.some((m) => m.from !== "cliente" && m.text.includes(SUPPORT_NAME_QUESTION_MARK));
  if (alreadyResolved(conv)) return { ...out, resolved: true };
  if (deps.publicComment) return { ...out, publicComment: true, text: publicCommentReply(nome, deps.supportPhone ?? null), handoff: { motivo: "comentario_publico", resumo: triage.justificativa } };
  if (deps.consolidation) return { ...out, text: CONSOLIDATION_TEXT, consolidation: deps.consolidation };
  const refundQuestion = isRefundStatusQuestion(conv);
  // Reavaliado a cada mensagem só pelo texto atual da cliente: conversa não "gruda" como sensível.
  const curText = currentCustomerText(conv);
  const sensitiveNow = isSensitiveText(curText);
  triage = { ...triage, facts: { ...(triage.facts ?? {} as SupportFacts), danger: sensitiveNow } as SupportFacts };
  if (correiosRefusedCode(curText) || agencyRefusalText(curText)) {
    // A IA não sabe a situação do contrato/cartão dos Correios: nunca afirma que está ativo; avisa e chama a equipe.
    return { ...out, correiosAlert: true, text: AGENCY_WAIT_TEXT, handoff: { motivo: "correios_recusou_codigo", resumo: triage.justificativa } };
  }
  if (sensitiveNow && !refundQuestion && !returnFlowContinuation(deps.returnFlow)) return handoff("situacao_sensivel", triage.justificativa);
  if (deps.orders.length && isRefundPolicyQuestion(conv)) {
    rec("responder_prazo_reembolso", {}, { pedidos: deps.orders.map((o) => o.ref) });
    return { ...out, refundPolicyAnswer: true, text: refundPolicyAnswer(nome, deps.orders) };
  }
  const recentCustomer = conv.filter((m) => m.from === "cliente" && now - Date.parse(m.at) <= 7 * 864e5).map((m) => m.text).concat(curText);
  const defect = recentCustomer.some(mentionsDefect);
  if (defect && ["outro_suporte", "nada", "troca_ou_devolucao_ambiguo"].includes(triage.categoria)) triage = { ...triage, categoria: insistsOnReturn(curText) ? "devolucao" : "troca" };
  // Reclamação de tamanho ("ficou pequeno/grande", "não serviu") sem falar em devolver/reembolso = pedido de troca: link direto.
  if (!defect && ["outro_suporte", "nada", "troca_ou_devolucao_ambiguo"].includes(triage.categoria) && !returnFlowContinuation(deps.returnFlow)
      && isSizeComplaint(curText)) triage = { ...triage, categoria: "troca" };
  if (defect) {
    // Para liberar 90 dias vale só imagem recebida de verdade; a frase "mandei a foto" sozinha não conta.
    const photoUrl = deps.defectPhoto ? await deps.defectPhoto() : null;
    out.defect = { photo: deps.defectPhoto ? !!photoUrl : hasDefectPhoto(recentCustomer), photoUrl, description: recentCustomer.filter(mentionsDefect).slice(-1)[0]?.slice(0, 300) ?? "" };
  }
  if (asksForReverseCode(curText) && deps.reverseCode) {
    const reverse = await deps.reverseCode();
    const decision = reverseCodeDecision(reverse, now);
    rec("consultar_reversa_mais_recente", {}, { decisao: decision, tem_codigo: !!reverse?.code });
    if (decision === "newer_order") {
      if (deps.orders.length > MULTI_ORDER_MAX) return handoff("varios_pedidos_mais_de_4", triage.justificativa);
      out.multiOrders = "perguntou_qual_produto";
      out.text = whichProductQuestion(nome, null, deps.orders);
      return out;
    }
    if (decision === "unknown") return handoff("codigo_validade_nao_confirmada", triage.justificativa);
    if (decision === "valid" && reverse?.code) {
      out.reverseCodeAnswer = "valido";
      out.text = validReverseCodeText(nome, reverse.code, reverse.validUntil);
      return out;
    }
    if (decision === "expired") {
      if (defect) return handoff("codigo_vencido_defeito", triage.justificativa);
      if (strongReverseCodeInsistence(curText)) return handoff("codigo_vencido_insistencia", triage.justificativa);
      out.reverseCodeAnswer = "vencido";
      out.text = expiredReverseCodeText(nome, reverse?.validUntil ?? null);
      return out;
    }
  }
  // Item 3: troca/devolução já aberta ou com código de postagem → informa status / confirma postagem sem aplicar fora_do_prazo.
  if (deps.activeExchange && (reportsAlreadyPosted(curText) || asksActiveExchangeStatus(curText))) {
    const active = await deps.activeExchange(triage.facts?.selected_ref ?? null);
    if (active) {
      const reply = activeExchangeReply(nome, active, curText, now);
      rec("troca_em_andamento", { status: active.status, tem_codigo: !!active.code }, { reason: reply.reason });
      out.activeExchangeReason = reply.reason;
      out.text = reply.text;
      return out;
    }
  }
  // Regra do dono (28/12/2026): troca/devolução já em andamento → nunca link novo; status, confirmação curta ou equipe.
  if (deps.exchangeInProgress && !refundQuestion && ["troca", "devolucao", "troca_ou_devolucao_ambiguo"].includes(triage.categoria)) {
    const knownRef = deps.orders.length === 1 ? deps.orders[0].ref : deps.orders.find((o) => o.ref === triage.facts?.selected_ref)?.ref ?? null;
    const active = await deps.exchangeInProgress(knownRef);
    if (active) {
      const guarded = openExchangeOutcome(out, nome, active, curText, conv, now, { refKnown: !!knownRef });
      if (guarded) return guarded;
    }
  }
  const requestDateLogged = new Set<string>();
  const checkEligibility = async (ref: string, tipo: "troca" | "devolucao", date?: string | null, extraOpts?: { selected?: boolean }) => {
    const e = await (defect
      ? (extraOpts ? deps.checkEligibility(ref, tipo, date ?? null, "defeito", extraOpts) : deps.checkEligibility(ref, tipo, date ?? null, "defeito"))
      : (extraOpts ? deps.checkEligibility(ref, tipo, date, undefined, extraOpts) : deps.checkEligibility(ref, tipo, date)));
    // O prazo valeu pela data em que a cliente pediu pela primeira vez, não pela hora desta resposta.
    if (e?.pedido_da_cliente_em && !requestDateLogged.has(`${ref}:${tipo}`)) {
      requestDateLogged.add(`${ref}:${tipo}`);
      rec("prazo_pela_data_do_pedido_da_cliente", { pedido: ref, tipo }, { data: e.pedido_da_cliente_em, elegivel: e.elegivel, motivo: e.motivo });
    }
    return e;
  };
  // Só perguntou SE pode trocar/devolver e nenhum pedido foi entregue: responde a política, sem escalar.
  if (["troca", "devolucao", "troca_ou_devolucao_ambiguo", "outro_suporte", "nada"].includes(triage.categoria) && !returnFlowContinuation(deps.returnFlow)
      && isPolicyQuestion(currentCustomerText(conv))) {
    let delivered = false;
    for (const o of deps.orders.slice(0, 8)) {
      if (o.canal !== "online") continue;
      if (o.entregue_em) { delivered = true; break; }
      const e = await checkEligibility(o.ref, "troca");
      rec("checar_elegibilidade", { pedido: o.ref, tipo: "troca" }, e);
      if (e.motivo !== "sem_data_de_entrega") { delivered = true; break; }
    }
    if (!delivered) {
      rec("responder_politica", {}, { pedidos: deps.orders.length });
      return { ...out, policyAnswer: true, text: policyAnswerText(nome, deps.orders.map((o) => o.canal === "loja" ? "loja" : "online")) };
    }
  }
  if (deps.instagram) {
    if (!deps.orders.length && deps.cpfLookup && conv.some(m => m.from === "cliente" && /\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/.test(m.text))) {
      const candidate = await deps.cpfLookup();
      rec("buscar_pedido_por_cpf", {}, candidate);
      if (candidate.found && !candidate.confirmed && candidate.first_name && candidate.product) {
        return { ...out, text: `Encontrei um pedido no nome de ${candidate.first_name}. É o do ${candidate.product} comprado em ${candidate.month}?` };
      }
      if (candidate.confirmed) out.cpfDifferentPhone = candidate.different_phone;
    }
    if (triage.categoria === "rastreio" && deps.orders.length === 1 && deps.tracking) {
      const info = await deps.tracking(deps.orders[0].ref);
      if (info && !trackingNeedsHuman(info)) {
        out.tracking = { ref: deps.orders[0].ref, info };
        rec("consultar_rastreio", { pedido: deps.orders[0].ref }, { etapa: info.etapa, tem_link: !!info.url });
        const stage = info.etapa === "entregue" ? "consta como entregue" : info.etapa === "enviado" ? "foi enviado" : info.etapa === "separado" ? "está separado" : "está em separação";
        out.text = `Achei seu pedido 😊 Ele ${stage}.${info.url ? ` Acompanhe aqui: ${info.url}` : " Assim que houver rastreio, a gente te atualiza."}`;
        return out;
      }
    }
    return { ...out, text: instagramDmHandoff(nome, deps.supportPhone, deps.instagramHandle, deps.orders.length === 0) };
  }
  if (!deps.orders.length && deps.cpfLookup) {
    const cpfAsked = conv.some((m) => m.from !== "cliente" && /Pode me passar o CPF/.test(m.text)) && /\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/.test(conv.filter(m => m.from === "cliente").map(m => m.text).join(" "));
    if (!cpfAsked && !cpfRequestAllowed(triage.categoria, conv, false)) return handoff("pedido_nao_localizado", triage.justificativa);
    const candidate = await deps.cpfLookup();
    rec("buscar_pedido_por_cpf", {}, candidate);
    // CPF mandado depois do nosso pedido: sempre responde (nunca handoff mudo).
    if (!candidate.found && candidate.error === "cpf_sem_pedido_unico" && candidate.multiple && !alreadyAskedIdentity) {
      out.identificationQuestion = true;
      out.text = `${nome ? `${nome}, ` : ""}encontrei mais de uma compra ligada a esses dados. ${SUPPORT_IDENTIFICATION_QUESTION}`;
      return out;
    }
    if (!candidate.found && candidate.error && cpfAsked) return { ...handoff(candidate.error, "CPF não confirmou identidade/pedido"), text: `${nome ? `${nome}, ` : ""}não localizei a compra por esse CPF 😕 Já passei pra nossa equipe, que vai te responder por aqui, tá bom?` };
    if (!candidate.found) return candidate.error ? handoff(candidate.error, "CPF não confirmou identidade/pedido") : { ...out, text: `${nome ? `${nome}, ` : ""}não achei sua compra por este número 😕 Pode me passar o CPF de quem fez a compra?` };
    if (!candidate.confirmed) return { ...out, text: `Encontrei um pedido no nome de ${candidate.first_name}. É o do ${candidate.product} comprado em ${candidate.month}?` };
    out.cpfDifferentPhone = candidate.different_phone;
  }
  let selected = deps.orders.length === 1 ? deps.orders[0] : deps.orders.find(o => o.ref === triage.facts?.selected_ref);
  if (deps.orders.length > 1 && !selected) {
    // Rastreio com vários pedidos: responde a situação de cada um (até 4), sem escalar.
    if (triage.categoria === "rastreio" && deps.tracking) {
      const recent = recentTrackableOrders(deps.orders, now, reportsNonReceipt(curText));
      if (!recent.length) return handoff("pedido_nao_localizado", triage.justificativa);
      if (recent.length > MULTI_ORDER_MAX) return handoff("varios_pedidos_mais_de_4", triage.justificativa);
      const rows: { order: OrderCtx; info: TrackingInfo }[] = [];
      for (const o of recent) {
        const info = await deps.tracking(o.ref);
        rec("consultar_rastreio", { pedido: o.ref }, info ? { etapa: info.etapa, tem_link: !!info.url } : { erro: "sem_dados_de_envio" });
        if (!info) return handoff("sem_dados_de_envio", triage.justificativa);
        const raw = trackingNeedsHuman(info);
        // Ainda não enviado não tem link: diz "em separação" em vez de escalar.
        const h = raw === "sem_rastreio" && (info.etapa === "em_separacao" || info.etapa === "separado") ? null : raw;
        if (h) { out.tracking = { ref: o.ref, info }; return handoff("rastreio:" + h, triage.justificativa); }
        rows.push({ order: o, info });
      }
      out.tracking = { ref: rows[0].order.ref, info: rows[0].info };
      out.multiOrders = "rastreio_varios_pedidos";
      out.text = multiTrackingText(nome, rows);
      const sharedTracking = rows.length >= 2 && !!rows[0].info.url && rows.every((r) => r.info.url === rows[0].info.url);
      if (sharedTracking && reportsOneOfManyMissing(curText)) {
        const motivo = `possivel_erro_expedicao: ${rows.length} pedidos, 1 rastreio`;
        rec("rastreio_compartilhado_sem_um_pedido", { pedidos: rows.map((r) => r.order.ref) }, { motivo });
        out.handoff = { motivo, resumo: `${rows.length} pedidos da cliente usam o mesmo rastreio e ela relatou que um não chegou.` };
      }
      return out;
    }
    // Troca/devolução com vários pedidos: uma pergunta listando os elegíveis, sem link.
    if (["troca", "devolucao", "troca_ou_devolucao_ambiguo"].includes(triage.categoria)) {
      const tipo = triage.categoria === "troca" ? "troca" : triage.categoria === "devolucao" ? "devolucao" : null;
      const listed: OrderCtx[] = [];
      for (const o of deps.orders.slice(0, 8)) {
        if (o.canal !== "online") continue;
        const e = await checkEligibility(o.ref, tipo ?? "troca", null, { selected: true });
        rec("checar_elegibilidade", { pedido: o.ref, tipo: tipo ?? "troca" }, e);
        if (e.elegivel === "eligible" || e.motivo === "sem_data_de_entrega" || String(e.motivo || "").startsWith("retirada_nao_confirmada:")) listed.push(o);
      }
      // Já perguntamos "qual destes produtos": lê as respostas dela desde a pergunta e nunca repete a pergunta.
      const askedAt = [...conv].reverse().find((m) => m.from !== "cliente" && m.text.includes(WHICH_PRODUCT_MARK))?.at;
      if (askedAt && listed.length >= 2) {
        const replies = conv.filter((m) => m.from === "cliente" && Date.parse(m.at) > Date.parse(askedAt)).map((m) => m.text);
        let picked: OrderCtx[] | "ambiguous" | null = null;
        for (const r of replies) { const p = parseProductSelection(r, listed); if (p) picked = p; }
        if (picked === "ambiguous" || !picked) return handoff("selecao_produto_nao_entendida", triage.justificativa);
        if (picked.length >= 2) {
          if (!tipo) return handoff("varios_produtos_sem_tipo", triage.justificativa);
          const groups = groupByShipment(picked, deps.shipmentKey ?? (() => null));
          if (groups.length > MULTI_ORDER_MAX) return handoff("varios_pedidos_mais_de_4", triage.justificativa);
          rec("preparar_link_por_envio", { pedidos: picked.map((o) => o.ref), tipo }, { envios: groups.map((g) => g.map((o) => o.ref)) });
          out.linkGroups = groups.map((g) => ({ refs: g.map((o) => o.ref), tipo }));
          out.link = { ref: picked[0].ref, tipo };
          out.text = appendExtra(groupedLinkText(nome, tipo, groups));
          return out;
        }
        listed.splice(0, listed.length, picked[0]);
      }
      if (listed.length === 1) {
        // Só um elegível: segue o fluxo normal com ele.
        triage = { ...triage, facts: { ...(triage.facts ?? {} as SupportFacts), selected_ref: listed[0].ref } as SupportFacts };
      } else if (listed.length >= 2 && listed.length <= MULTI_ORDER_MAX) {
        out.multiOrders = "perguntou_qual_produto";
        out.text = appendExtra(whichProductQuestion(nome, tipo, listed));
        return out;
      } else {
        if (!alreadyAskedIdentity) {
          out.identificationQuestion = true;
          out.text = `${nome ? `${nome}, ` : ""}encontrei mais de um pedido neste número. ${SUPPORT_IDENTIFICATION_QUESTION}`;
          return out;
        }
        return handoff("varios_pedidos_sem_identificacao", triage.justificativa);
      }
    } else {
      if (!alreadyAskedIdentity) {
        out.identificationQuestion = true;
        out.text = `${nome ? `${nome}, ` : ""}encontrei mais de um pedido neste número. ${SUPPORT_IDENTIFICATION_QUESTION}`;
        return out;
      }
      return handoff("varios_pedidos_sem_identificacao", triage.justificativa);
    }
  }
  if (!selected) selected = deps.orders.find(o => o.ref === triage.facts?.selected_ref);
  // Cliente aceitou a troca com frete por conta dela (8º ao 14º dia): manda o link do frete; a Central só abre depois de pago.
  if (selected?.canal === "online" && lateFeeAccepted(conv)) {
    const e = await checkEligibility(selected.ref, "troca");
    rec("checar_elegibilidade", { pedido: selected.ref, tipo: "troca" }, e);
    if (e.elegivel === "paid_shipping") {
      if (!deps.lateFeeLink) return handoff("troca_frete_cliente_sem_link", triage.justificativa);
      const fee = await deps.lateFeeLink(selected.ref);
      rec("link_frete_troca", { pedido: selected.ref }, { ok: !!fee.url, total: fee.total, motivo: fee.motivo ?? null });
      if (!fee.url) return handoff(fee.motivo ? `frete_troca:${fee.motivo}` : "frete_troca_falhou", triage.justificativa);
      out.lateFee = { ref: selected.ref, url: fee.url, total: fee.total };
      out.text = lateFeeLinkText(nome, fee.total, fee.url);
      return out;
    }
  }
  const returnStep = refundQuestion ? null : resolveReturnFlow({
    category: triage.categoria, text: currentCustomerText(conv), nome,
    flow: deps.returnFlow, offersAlreadyMade: deps.offersAlreadyMade, maxOffers: deps.maxOffers,
    originality: !!triage.facts?.originality,
    history: recentCustomerTexts(conv, deps.now ?? Date.now()),
  });
  if (returnStep?.kind === "handoff") return handoff(returnStep.motive, triage.justificativa);
  const wanted = refundQuestion ? null : returnStep?.kind === "link" ? returnStep.linkType : preferredLink(triage.categoria, triage.facts ?? {}, deps.offersAlreadyMade);
  const explicitlySelected = Boolean(triage.facts?.selected_ref);
  const eligibilityWithEvidence = async (ref: string, tipo: "troca" | "devolucao") => {
    let eligibility = explicitlySelected ? await checkEligibility(ref, tipo, undefined, { selected: true }) : await checkEligibility(ref, tipo);
    rec("checar_elegibilidade", { pedido: ref, tipo }, eligibility);
    if (eligibility.elegivel === "eligible" || eligibility.motivo !== "sem_data_de_entrega" || !deps.shippedAt) return { eligibility, askReceivedDate: false };
    if (deps.deliveryEvidenceHandled) return { eligibility, askReceivedDate: false };
    const shipped = await deps.shippedAt(ref);
    if (shipped && deps.customerReceivedDate) {
      const reported = await deps.customerReceivedDate(ref, shipped);
      if (reported.date) {
        eligibility = await checkEligibility(ref, tipo, reported.date);
        rec("data_recebimento_informada", { pedido: ref }, { data: reported.date, elegibilidade: eligibility });
        if (eligibility.elegivel === "eligible") out.prazoPorRecebimentoInformado = true;
        return { eligibility, askReceivedDate: false };
      }
      if (!reported.claimed) return { eligibility, askReceivedDate: true };
    }
    return { eligibility, askReceivedDate: false };
  };
  if (returnStep) {
    out.returnFlowState = returnStep.state;
    out.returnFlowReason = returnStep.reason;
  }
  // Regra do dono (21/12/2026): dentro do prazo o link da reversa sai PRIMEIRO; motivo, numeração e oferta de troca vêm depois.
  const sinceMs = now - 14 * 864e5;
  const centralLinkSent = conv.some((m) => m.from !== "cliente" && /\/central\/(troca|devolucao)\//.test(m.text) && Date.parse(m.at) >= sinceMs);
  // Pedido com vários itens sem a cliente ter dito qual: pergunta curta, uma vez só; qualquer resposta libera o link.
  const askWhichItem = (order: OrderCtx, tipo: "troca" | "devolucao"): boolean => {
    const items = distinctItems(order);
    if (items.length < 2 || items.length > 6) return false;
    if (conv.some((m) => m.from !== "cliente" && m.text.includes(WHICH_ITEM_MARK))) return false;
    if (itemAlreadySaid(conv.filter((m) => m.from === "cliente" && Date.parse(m.at) >= sinceMs).map((m) => m.text), order)) return false;
    rec("perguntar_qual_item", { pedido: order.ref, tipo }, { itens: items.length });
    out.returnFlowState = deps.returnFlow?.state ?? returnStep?.state ?? (tipo === "troca" ? "troca_aceita" : "devolucao_confirmada");
    out.returnFlowPendingLink = tipo;
    out.text = whichItemQuestion(nome, tipo, order);
    return true;
  };
  if (returnStep?.kind === "text") {
    if (selected?.canal === "online") {
      const checked = await eligibilityWithEvidence(selected.ref, "devolucao");
      if (checked.askReceivedDate) {
        out.text = `${nome ? `${nome}, ` : ""}para eu confirmar o prazo, você lembra em qual dia recebeu o pedido? Pode me passar a data, por favor?`;
        return out;
      }
      if (checked.eligibility.elegivel !== "eligible") return handoff(checked.eligibility.motivo, triage.justificativa);
      if (!centralLinkSent) {
        if (askWhichItem(selected, "devolucao")) return out;
        out.link = { ref: selected.ref, tipo: "devolucao" };
        out.exchangeOffered = returnStep.state === "troca_oferecida";
        rec("preparar_link", { pedido: selected.ref, tipo: "devolucao" }, { ok: true, link_antes_da_conversa: true });
        rec(returnStep.state === "troca_oferecida" ? "oferecer_troca_depois_do_link" : "perguntar_motivo_depois_do_link", {}, { ok: true });
        const follow = returnStep.text.replace(/^Entendi[^.]*\.\s*/, "").replace(/^./, (c) => c.toLowerCase());
        out.text = `${linkText("devolucao", nome, false, false)}\n\n${returnStep.state === "troca_oferecida" ? "E se preferir trocar: " : "Enquanto isso, "}${follow}`;
        return out;
      }
    }
    out.exchangeOffered = returnStep.state === "troca_oferecida";
    out.text = returnStep.text;
    rec(returnStep.state === "troca_oferecida" ? "oferecer_troca_sem_link" : "perguntar_motivo_devolucao", {}, { ok: true });
    return out;
  }
  if (selected?.canal === "online" && wanted) {
    const checked = await eligibilityWithEvidence(selected.ref, wanted);
    if (checked.askReceivedDate) {
      if (returnStep?.kind === "link") {
        out.returnFlowState = deps.returnFlow?.state ?? returnStep.state;
        out.returnFlowPendingLink = wanted;
      }
      out.text = `${nome ? `${nome}, ` : ""}para eu confirmar o prazo, você lembra em qual dia recebeu o pedido? Pode me passar a data, por favor?`;
      return out;
    }
    const backlogException = checked.eligibility.elegivel !== "eligible" && deps.backlogDeadlineException ? deps.backlogDeadlineException(checked.eligibility as any) : null;
    if (backlogException) rec("excecao_prazo_acumulado", { pedido: selected.ref, tipo: wanted }, backlogException);
    if (checked.eligibility.elegivel !== "eligible" && !backlogException?.ok) {
      const e = checked.eligibility;
      // Defeito fora dos 7 dias: sem foto real, pede a foto; com foto, vai para a equipe aprovar ("Defeito confirmado").
      if (e.motivo === "defeito_aguardando_aprovacao") {
        if (!out.defect?.photo) {
          rec("pedir_foto_defeito", { pedido: selected.ref }, { ok: true });
          out.text = defectPhotoRequestText(nome);
          return out;
        }
        if (out.defect) out.defect.awaitingApproval = true;
        return handoff("defeito_aguardando_aprovacao", triage.justificativa);
      }
      // Troca do 8º ao 14º dia: oferece só a troca, com frete por conta da cliente.
      if (e.elegivel === "paid_shipping" && wanted === "troca") {
        rec("oferecer_troca_frete_cliente", { pedido: selected.ref }, { taxa: e.taxa ?? null });
        out.text = lateFeeOfferText(nome, e.taxa ?? null);
        return out;
      }
      if (e.motivo === "fora_do_prazo_14d" || e.motivo === "fora_do_prazo") {
        // Item 3: fora_do_prazo só vale para pedido NOVO de troca; se já existe troca/devolução aberta ou código, informa status.
        if (deps.activeExchange) {
          const active = await deps.activeExchange(selected.ref);
          if (active && (active.open || active.code)) {
            const reply = activeExchangeReply(nome, active, curText, now);
            rec("troca_em_andamento", { pedido: selected.ref, status: active.status, tem_codigo: !!active.code }, { reason: reply.reason });
            out.activeExchangeReason = reply.reason;
            out.text = reply.text;
            return out;
          }
        }
        const h = handoff(e.motivo, triage.justificativa);
        return { ...h, text: closedDeadlineText(nome) };
      }
      return handoff(e.motivo, triage.justificativa);
    }
    if (!centralLinkSent && askWhichItem(selected, wanted)) return out;
    out.link = { ref: selected.ref, tipo: wanted };
    out.exchangeOffered = false;
    rec("preparar_link", { pedido: selected.ref, tipo: wanted }, { ok: true });
    out.text = appendExtra(returnStep?.kind === "link" ? returnStep.text : linkText(wanted, nome, !!triage.facts?.originality, false));
    if (out.defect && !out.defect.photo) out.text += " Se puder, me manda também uma foto do defeito 📸";
    return out;
  }

  const tools = {
    buscar_pedido_por_cpf: tool({
      description: "Consulta o CPF detectado pelo servidor na conversa, sem receber nem revelar os dígitos. Antes de confirmar identidade devolve apenas primeiro nome, produto e mês.",
      inputSchema: jsonSchema<Record<string, never>>({ type: "object", additionalProperties: false, properties: {}, required: [] }),
      execute: async () => rec("buscar_pedido_por_cpf", {}, deps.cpfLookup ? await deps.cpfLookup() : { error: "indisponivel" }),
    }),
    buscar_pedidos: tool({
      description: "Lista os pedidos da cliente dos últimos 60 dias (encontrados pelo telefone da conversa).",
      inputSchema: jsonSchema<Record<string, never>>({ type: "object", additionalProperties: false, properties: {}, required: [] }),
      execute: async () => rec("buscar_pedidos", {}, deps.orders),
    }),
    checar_elegibilidade: tool({
      description: "Confere se um pedido está no prazo para troca ou devolução.",
      inputSchema: jsonSchema<{ pedido: string; tipo: "troca" | "devolucao" }>({ type: "object", additionalProperties: false, required: ["pedido", "tipo"], properties: { pedido: { type: "string" }, tipo: tipoSchema } }),
      execute: async ({ pedido, tipo }) => {
        if (!refOk(pedido)) return rec("checar_elegibilidade", { pedido, tipo }, { erro: "pedido_inexistente" });
        return rec("checar_elegibilidade", { pedido, tipo }, await checkEligibility(pedido, tipo));
      },
    }),
    consultar_numeracoes: tool({
      description: "Numerações com estoque do mesmo produto de um item do pedido.",
      inputSchema: jsonSchema<{ pedido: string; item: string }>({ type: "object", additionalProperties: false, required: ["pedido", "item"], properties: { pedido: { type: "string" }, item: { type: "string", description: "código do item, ex.: I1" } } }),
      execute: async ({ pedido, item }) => rec("consultar_numeracoes", { pedido, item }, refOk(pedido) ? await deps.sizesInStock(pedido, item) : { erro: "pedido_inexistente" }),
    }),
    registrar_oferta_troca: tool({
      description: "Chame ANTES de oferecer a troca. Se voltar permitido=false, não ofereça de novo: siga com a devolução.",
      inputSchema: jsonSchema<Record<string, never>>({ type: "object", additionalProperties: false, properties: {}, required: [] }),
      execute: async () => {
        const permitido = deps.offersAlreadyMade < deps.maxOffers && !out.exchangeOffered;
        if (permitido) out.exchangeOffered = true;
        return rec("registrar_oferta_troca", {}, { permitido, ofertas_feitas: deps.offersAlreadyMade });
      },
    }),
    preparar_link: tool({
      description: "Prepara o link da Central para a cliente registrar a troca ou devolução. Só funciona para pedido online elegível.",
      inputSchema: jsonSchema<{ pedido: string; tipo: "troca" | "devolucao" }>({ type: "object", additionalProperties: false, required: ["pedido", "tipo"], properties: { pedido: { type: "string" }, tipo: tipoSchema } }),
      execute: async ({ pedido, tipo }) => {
        const o = refOk(pedido);
        if (!o) return rec("preparar_link", { pedido, tipo }, { ok: false, motivo: "pedido_inexistente" });
        if (o.canal !== "online") return rec("preparar_link", { pedido, tipo }, { ok: false, motivo: "compra_na_loja_troca_presencial" });
        if (out.link) return rec("preparar_link", { pedido, tipo }, { ok: false, motivo: "link_ja_preparado" });
        const checked = await eligibilityWithEvidence(pedido, tipo);
        if (checked.askReceivedDate) return rec("preparar_link", { pedido, tipo }, { ok: false, motivo: "informar_data_recebimento", instrucao: "pergunte em qual dia a cliente recebeu o pedido" });
        if (checked.eligibility.elegivel !== "eligible") return rec("preparar_link", { pedido, tipo }, { ok: false, motivo: checked.eligibility.motivo, instrucao: "escale para humano" });
        out.link = { ref: pedido, tipo };
        return rec("preparar_link", { pedido, tipo }, { ok: true, escreva_no_texto: "{{link}}" });
      },
    }),
    consultar_rastreio: tool({
      description: "Rastreio de um pedido ONLINE: etapa da expedição, data de envio e link de rastreio. Se a cliente tiver vários pedidos online e não disse qual, pergunte antes.",
      inputSchema: jsonSchema<{ pedido: string }>({ type: "object", additionalProperties: false, required: ["pedido"], properties: { pedido: { type: "string" } } }),
      execute: async ({ pedido }) => {
        const o = refOk(pedido);
        if (!o) return rec("consultar_rastreio", { pedido }, { erro: "pedido_inexistente" });
        if (o.canal !== "online") return rec("consultar_rastreio", { pedido }, { erro: "compra_na_loja_sem_envio" });
        const info = deps.tracking ? await deps.tracking(pedido) : null;
        if (!info) return rec("consultar_rastreio", { pedido }, { erro: "sem_dados_de_envio", instrucao: "escale para humano" });
        out.tracking = { ref: pedido, info };
        const humano = trackingNeedsHuman(info);
        const { url: _u, ...semUrl } = info;
        return rec("consultar_rastreio", { pedido }, {
          ...semUrl, tem_link: !!info.url,
          ...(info.url ? { escreva_no_texto: "{{rastreio}}" } : {}),
          ...(humano ? { instrucao: `escale para humano (${humano})` } : {}),
          regra: "não invente prazo de entrega; diga só a etapa e a data de envio",
        });
      },
    }),
    consultar_estorno: tool({
      description: "Consulta o estorno real de um pedido. Se concluído, reenvia o comprovante pelo envio padrão; pendente/falhou exige humano.",
      inputSchema: jsonSchema<{ pedido: string }>({ type: "object", additionalProperties: false, required: ["pedido"], properties: { pedido: { type: "string" } } }),
      execute: async ({ pedido }) => {
        if (!refOk(pedido) || !deps.consultRefund) return rec("consultar_estorno", { pedido }, { erro: "pedido_inexistente" });
        const result = await deps.consultRefund(pedido);
        if (result.status === "concluido" && result.receiptSent) out.refund = result;
        else out.handoff = { motivo: `estorno_${result.status}`, resumo: result.error || `Consulta de estorno: ${result.status}` };
        return rec("consultar_estorno", { pedido }, result);
      },
    }),
    escalar_humano: tool({
      description: "Passa a conversa para uma pessoa da equipe, com um resumo curto.",
      inputSchema: jsonSchema<{ motivo: string; resumo: string }>({ type: "object", additionalProperties: false, required: ["motivo", "resumo"], properties: { motivo: { type: "string" }, resumo: { type: "string" } } }),
      execute: async ({ motivo, resumo }) => { out.handoff = { motivo: motivo.slice(0, 120), resumo: resumo.slice(0, 500) }; return rec("escalar_humano", { motivo }, { ok: true }); },
    }),
  };

  const instructions = `${script}

CONTEXTO DO SISTEMA (não invente nada além disso):
- Primeiro nome da cliente: ${nome ?? "desconhecido (não use nome)"}
- Triagem: ${triage.categoria} (confiança ${triage.confianca.toFixed(2)}; motivo de tamanho: ${triage.motivo_tamanho ? "sim" : "não"})
- Ofertas de troca já feitas nesta conversa: ${deps.offersAlreadyMade} de no máximo ${deps.maxOffers}
- Rastreio (cadê meu pedido, não chegou, quando chega): use consultar_rastreio e escreva {{rastreio}} onde vai o link; resposta curta. Sem envio ainda: diga a etapa, sem inventar prazo. Vários pedidos online e ela não disse qual: pergunte qual. Sem rastreio, atraso grande ou extravio: escale para humano.
- perguntas de estorno: usar a ferramenta consultar_estorno; nunca prometer prazo além do texto padrão
- Se a cliente pedir troca/devolução e fizer outra pergunta na mesma mensagem (ex.: se chega até o Natal ou outra data), responda às duas usando os prazos do sistema (envio do novo par em até 2 dias úteis após chegar e conferir na loja + prazo dos Correios/transportadora), sem nunca prometer data exata.
- Use as ferramentas para pedidos, prazos e numerações. Os pedidos se chamam P1, P2…; itens I1, I2…
- Responda apenas com a próxima mensagem para a cliente, em português. Chame pelo primeiro nome, frase calorosa e curta, terminando com uma pergunta quando fizer sentido. Se escalar para humano, não escreva nada para a cliente (o sistema decide).`;

  const t0 = Date.now();
  try {
    onModelCall?.();
    const result = streamText({
      model: languageModel(cfg, model),
      instructions,
      ...(isClaudeModel(model) ? { maxOutputTokens: 4000 } : {}),
      messages: [{ role: "user", content: `CONVERSA (a última linha é a mais recente):\n${conversationTranscript(conv)}` }],
      tools,
      ...(cfg.guardedFetch ? { maxRetries: 0 } : {}),
      // O SDK executa as ferramentas e sempre faz a chamada final de texto antes de encerrar.
      stopWhen: stepCountIs(50),
      abortSignal: AbortSignal.timeout(cfg.timeoutMs),
      providerOptions: { openai: reasoningOpts as any },
    });
    out.text = parseAgentText(await result.text);
    log({ kind: "agente", model, ok: true, ms: Date.now() - t0, ...(await usage(result)) });
    if (out.refund && !out.handoff) out.text = completedRefundText(nome, out.refund);
    if (out.handoff) { out.text = silentHandoffText(out.handoff.motivo, waitingMinutes(conv, now), nome); return out; }
    // Vazio sem nenhuma ação é falha da tentativa: o chamador tenta o modelo alternativo.
    if (!out.text && agentOutcomeIsEmpty(out)) throw new Error("No output generated. Check the stream for errors.");
    if (!out.text) { out.handoff = { motivo: "ia_sem_resposta", resumo: triage.justificativa }; return out; }
    if (out.link && !out.text.includes("{{link}}")) out.text += "\n{{link}}";
    if (!out.link) out.text = out.text.replaceAll("{{link}}", "").trim();
    // O link de rastreio é colocado pelo sistema, nunca digitado pela IA.
    const trackUrl = out.tracking?.info.url;
    out.text = trackUrl ? out.text.replace(/\{\{rastreio\}\}[.,;:!?]*/g, trackUrl) : out.text.replaceAll("{{rastreio}}", "").trim();
    return out;
  } catch (e) {
    log({ kind: "agente", model, ok: false, error: realError(cfg, e), ms: Date.now() - t0 });
    throw withRealError(cfg, e);
  }
}

/** Decisão final é do sistema, a partir das ações validadas. */
export function finalDecision(o: Pick<AgentOutcome, "link" | "handoff"> & { tracking?: AgentOutcome["tracking"]; consolidation?: AgentOutcome["consolidation"]; resolved?: boolean; policyAnswer?: boolean; refundPolicyAnswer?: boolean; prazoPorEnvio?: boolean; prazoPorRecebimentoInformado?: boolean; reverseCodeAnswer?: AgentOutcome["reverseCodeAnswer"]; activeExchangeReason?: AgentOutcome["activeExchangeReason"]; identificationQuestion?: AgentOutcome["identificationQuestion"]; multiOrders?: AgentOutcome["multiOrders"]; linkGroups?: AgentOutcome["linkGroups"] }, orders: OrderCtx[]): { decision: string; reason: string } {
  if (o.resolved) return { decision: "nada", reason: o.activeExchangeReason ?? "caso_ja_resolvido" };
  // Atraso grande nunca fica em silêncio: a resposta vai para a cliente e o caso segue para a equipe (linha de suporte).
  if ((o as { lateDelivery?: boolean }).lateDelivery) return { decision: "conversa", reason: "ia_escalou:atraso_grande" };
  if (o.refundPolicyAnswer) return { decision: "conversa", reason: "prazo_reembolso_respondido" };
  if (o.policyAnswer) return { decision: "conversa", reason: "politica_troca_respondida" };
  if (o.activeExchangeReason) return { decision: "conversa", reason: o.activeExchangeReason };
  if (o.identificationQuestion) return { decision: "conversa", reason: "identidade_confirmar_nome" };
  if (o.consolidation) return { decision: "consolidar_em_outra_instancia", reason: "atendimento_humano_mesmo_assunto:" + o.consolidation.id };
  if (o.reverseCodeAnswer) return { decision: "conversa", reason: o.reverseCodeAnswer === "valido" ? "codigo_postagem_valido_reenviado" : "codigo_postagem_vencido_sem_reemissao" };
  if (o.handoff?.motivo.startsWith("possivel_erro_expedicao:") && o.tracking) return { decision: "conversa", reason: o.handoff.motivo };
  if (o.handoff) return { decision: "fila", reason: "ia_escalou:" + o.handoff.motivo };
  if (o.linkGroups?.length) return { decision: "enviar_link", reason: o.linkGroups.length > 1 ? "links_por_envio" : o.linkGroups[0].refs.length > 1 ? "link_agrupado_envio" : "um_pedido_elegivel" };
  if (o.link) return { decision: "enviar_link", reason: o.prazoPorRecebimentoInformado ? "prazo_pela_data_informada_pela_cliente" : o.prazoPorEnvio ? "prazo_garantido_pela_data_de_envio" : "um_pedido_elegivel" };
  if (o.multiOrders) return { decision: "conversa", reason: o.multiOrders };
  if (o.tracking) {
    const h = trackingNeedsHuman(o.tracking.info);
    if (h) return { decision: "fila", reason: "rastreio:" + h };
    return { decision: "conversa", reason: "rastreio_" + o.tracking.info.etapa };
  }
  if (orders.length && orders.every((x) => x.canal === "loja")) return { decision: "presencial", reason: "compra_na_loja" };
  return { decision: "conversa", reason: "ia_conversando" };
}

export const LATE_FEE_MARKER = "frete por sua conta";
const brl = (v: number | null) => v == null ? "" : ` (R$ ${v.toFixed(2).replace(".", ",")})`;
export function lateFeeOfferText(nome: string | null, taxa: number | null): string {
  return `${nome ? `${nome}, ` : ""}o prazo normal de troca é de 7 dias depois do recebimento e o seu pedido já passou disso 😕 Mas ainda dá pra fazer a TROCA com o ${LATE_FEE_MARKER}${brl(taxa)}, que cobre a devolução e o envio do novo par. Quer seguir assim?`;
}
export function lateFeeLinkText(nome: string | null, total: number | null, url: string): string {
  return `Combinado${nome ? `, ${nome}` : ""}! Segue o link para pagar o frete da troca${brl(total)}: ${url}\nAssim que pagar, me avisa aqui que eu te mando o link para registrar a troca 😊`;
}
export function defectPhotoRequestText(nome: string | null): string {
  return `${nome ? `${nome}, ` : ""}sinto muito pelo defeito 😕 Me manda uma foto mostrando o defeito, por favor? Com a foto, nossa equipe confere e libera a troca/devolução pra você.`;
}
/** A última mensagem da loja ofereceu a troca com frete pago e a resposta atual da cliente é um "sim". */
export function lateFeeAccepted(conv: ConvMessage[]): boolean {
  const lastStore = [...conv].reverse().find((m) => m.from === "loja");
  if (!lastStore || !lastStore.text.includes(LATE_FEE_MARKER)) return false;
  const after = conv.filter((m) => m.from === "cliente" && m.at > lastStore.at).map((m) => m.text).join(" ");
  const t = after.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  if (!t.trim() || /\b(nao|nem|depois|vou pensar)\b/.test(t)) return false;
  return /\b(sim|quero|pode|aceito|ok|beleza|bora|vamos|manda|claro|fechado|isso|pode ser)\b/.test(t);
}
export function closedDeadlineText(nome: string | null): string {
  return `${nome ? `${nome}, ` : ""}o prazo para troca/devolução desse pedido já encerrou 😕 Vou passar seu caso para a nossa equipe, que te responde por aqui.`;
}
