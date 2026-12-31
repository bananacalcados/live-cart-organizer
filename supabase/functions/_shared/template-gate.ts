// Porteiro único dos modelos da Meta: TODO envio de modelo passa por aqui antes de chamar /messages.
// Confere a categoria ATUAL na Meta (com troca pendente e situação) e só libera utilidade/autenticação aprovados;
// marketing só com autorização explícita daquela origem (disparo, fluxo, campanha). Dono: "trava e conferência em
// qualquer situação", porque a Meta reclassifica o modelo e cobra como marketing sem a tela saber.
import { fetchTemplateRows } from "./template-utility.ts";

export type SendKind = "massa" | "automacao" | "individual";
export interface GateOrigin { kind: string; id: string; label?: string | null }

export interface TemplateState {
  category: string | null;
  correctCategory: string | null;
  status: string | null;
  checkedAt: number; // ms
}

export interface GateResult {
  allowed: boolean;
  /** Categoria pela qual a Meta vai cobrar (troca pendente já conta). */
  category: string | null;
  status: string | null;
  reason: string;
  /** Texto para a equipe. */
  message: string;
  /** true = não foi possível consultar a Meta (não prova que o modelo mudou): tentar de novo depois. */
  retryable: boolean;
  fromCache: boolean;
  usedAuthorization: boolean;
}

export const GATE_CACHE_MS = 5 * 60_000;
export const GATE_INDIVIDUAL_FALLBACK_MS = 24 * 60 * 60_000;
const OPEN = new Set(["UTILITY", "AUTHENTICATION"]);
const up = (v: unknown) => String(v ?? "").trim().toUpperCase();
const LABEL: Record<string, string> = { MARKETING: "MARKETING", UTILITY: "UTILIDADE", AUTHENTICATION: "AUTENTICAÇÃO" };

export function normalizeSendKind(v: unknown, fallback: SendKind = "automacao"): SendKind {
  return v === "massa" || v === "automacao" || v === "individual" ? v : fallback;
}

/** Categoria que vale para cobrança: a troca pendente (correct_category) já conta. */
export function effectiveCategory(s: Pick<TemplateState, "category" | "correctCategory">): string | null {
  const cat = up(s.category) || null, correct = up(s.correctCategory);
  return correct && correct !== cat ? correct : cat;
}

/** Escolhe o modelo certo entre os de mesmo nome; idioma diferente = fica com o mais caro (não libera por engano). */
export function pickTemplateState(rows: Record<string, unknown>[], name: string, language: string, now: number): TemplateState | null {
  const same = rows.filter((t) => String(t?.name ?? "") === name);
  if (same.length === 0) return null;
  const toState = (t: Record<string, unknown>): TemplateState => ({
    category: up(t.category) || null, correctCategory: up(t.correct_category) || null, status: up(t.status) || null, checkedAt: now,
  });
  const exact = same.find((t) => String(t?.language ?? "") === language);
  if (exact) return toState(exact);
  const states = same.map(toState);
  return states.find((s) => !OPEN.has(effectiveCategory(s) || "")) ?? states.find((s) => s.status !== "APPROVED") ?? states[0];
}

/** Regra pura: decide com o que se sabe do modelo. */
export function decideGate(input: {
  templateName: string; kind: SendKind; state: TemplateState | null; lookupFailed: boolean; failReason?: string;
  authorized: boolean; fromCache: boolean; now: number;
}): GateResult {
  const { templateName: n, kind, state, lookupFailed, authorized, fromCache, now } = input;
  const base = { fromCache, usedAuthorization: false };
  if (lookupFailed) {
    const cat = state ? effectiveCategory(state) : null;
    const recent = !!state && now - state.checkedAt < GATE_INDIVIDUAL_FALLBACK_MS;
    if (kind === "individual" && recent && state!.status === "APPROVED" && OPEN.has(cat || "")) {
      return { ...base, allowed: true, category: cat, status: state!.status, reason: "ultima_conferencia_24h", message: "", retryable: false, fromCache: true };
    }
    return { ...base, allowed: false, category: null, status: null, reason: `consulta_falhou${input.failReason ? `: ${input.failReason}` : ""}`, retryable: true,
      message: `Não foi possível conferir na Meta a categoria do modelo ${n}. O envio não saiu; tente de novo em alguns minutos.` };
  }
  if (!state) {
    return { ...base, allowed: false, category: null, status: null, reason: "modelo_nao_encontrado", retryable: false,
      message: `O modelo ${n} não foi encontrado na Meta para este número. O envio não saiu.` };
  }
  const cat = effectiveCategory(state), pending = !!state.correctCategory && state.correctCategory !== state.category;
  if (state.status !== "APPROVED") {
    return { ...base, allowed: false, category: cat, status: state.status, reason: `status_${state.status ?? "desconhecido"}`, retryable: false,
      message: `O modelo ${n} não está aprovado na Meta (situação: ${state.status ?? "desconhecida"}). O envio não saiu.` };
  }
  if (OPEN.has(cat || "")) return { ...base, allowed: true, category: cat, status: state.status, reason: (cat || "").toLowerCase(), message: "", retryable: false };
  if (cat === "MARKETING" && authorized) {
    return { ...base, allowed: true, category: cat, status: state.status, reason: "marketing_autorizado", message: "", retryable: false, usedAuthorization: true };
  }
  const what = cat === "MARKETING"
    ? (pending ? `O modelo ${n} vai virar MARKETING na Meta (troca de categoria pendente).` : `O modelo ${n} agora é MARKETING na Meta.`)
    : `O modelo ${n} está na categoria ${LABEL[cat || ""] || cat || "desconhecida"} na Meta.`;
  return { ...base, allowed: false, category: cat, status: state.status, reason: pending ? `troca_pendente_para_${cat}` : `categoria_${cat ?? "desconhecida"}`, retryable: false,
    message: `${what} Troque o modelo ou peça a um administrador para autorizar o envio como marketing.` };
}

// Memória curta por instância aquecida: evita ler o banco a cada mensagem no mesmo lote.
const memo = new Map<string, { at: number; state: TemplateState }>();
const MEMO_MS = 60_000;
export function __resetGateMemo() { memo.clear(); }

export interface GateInput {
  // deno-lint-ignore no-explicit-any
  supabase: any;
  whatsappNumberId: string | null | undefined;
  cred: { accessToken: string; businessAccountId: string | null | undefined };
  templateName: string;
  language: string;
  kind: SendKind;
  origin?: GateOrigin | null;
  /** Categoria que estava salva na origem (só para o aviso mostrar "era X"). */
  savedCategory?: string | null;
  fetchFn?: typeof fetch;
  now?: number;
  /** Ignora o cache e pergunta à Meta agora (resumo antes de confirmar / LIBERAR). */
  forceFresh?: boolean;
  /** Só consulta (resumo na tela): não registra aviso de bloqueio. */
  silent?: boolean;
}

/** Confere e decide. Nunca lança: qualquer erro vira bloqueio com `retryable`. */
export async function checkTemplateGate(i: GateInput): Promise<GateResult> {
  const now = i.now ?? Date.now();
  const wn = i.whatsappNumberId || null;
  const key = `${wn}|${i.templateName}|${i.language}`;
  let cached: TemplateState | null = null;
  try {
    const m = memo.get(key);
    if (!i.forceFresh && m && now - m.at < MEMO_MS && now - m.state.checkedAt < GATE_CACHE_MS) cached = m.state;
    else if (wn) {
      const { data } = await i.supabase.from("meta_template_categories")
        .select("category, correct_category, status, checked_at")
        .eq("whatsapp_number_id", wn).eq("template_name", i.templateName).eq("language", i.language).maybeSingle();
      if (data) cached = { category: data.category, correctCategory: data.correct_category, status: data.status, checkedAt: Date.parse(data.checked_at) };
    }
  } catch (_e) { cached = null; }

  let state: TemplateState | null = null, fromCache = false, lookupFailed = false, failReason = "";
  if (!i.forceFresh && cached && now - cached.checkedAt < GATE_CACHE_MS) { state = cached; fromCache = true; }
  else {
    const r = await fetchTemplateRows(i.cred, i.templateName, i.fetchFn ?? fetch);
    if (!r.rows) { lookupFailed = true; failReason = r.error || ""; state = cached; }
    else {
      state = pickTemplateState(r.rows, i.templateName, i.language, now);
      if (state && wn) {
        try {
          await i.supabase.from("meta_template_categories").upsert({
            whatsapp_number_id: wn, template_name: i.templateName, language: i.language,
            category: state.category, correct_category: state.correctCategory, status: state.status, checked_at: new Date(now).toISOString(),
          }, { onConflict: "whatsapp_number_id,template_name,language" });
        } catch (_e) { /* cache é só apoio */ }
      }
    }
  }
  if (state && !lookupFailed) memo.set(key, { at: now, state });

  let authorized = false;
  const needsAuth = !lookupFailed && state && state.status === "APPROVED" && effectiveCategory(state) === "MARKETING";
  if (needsAuth && i.origin?.kind && i.origin?.id) {
    try {
      const { data } = await i.supabase.from("meta_marketing_authorizations").select("id")
        .eq("origin_kind", i.origin.kind).eq("origin_id", String(i.origin.id)).eq("template_name", i.templateName).maybeSingle();
      authorized = !!data;
    } catch (_e) { authorized = false; }
  }

  const result = decideGate({ templateName: i.templateName, kind: i.kind, state, lookupFailed, failReason, authorized, fromCache, now });
  if (!result.allowed && !i.silent) {
    try {
      await i.supabase.rpc("meta_template_gate_alert", {
        p_wn: wn, p_template: i.templateName, p_language: i.language, p_category: result.category,
        p_previous: i.savedCategory ?? (cached && !fromCache ? effectiveCategory(cached) : null),
        p_origin_kind: i.origin?.kind ?? i.kind, p_origin_id: i.origin?.id ? String(i.origin.id) : null,
        p_origin_label: i.origin?.label ?? null, p_reason: result.message,
      });
    } catch (_e) { /* aviso não pode derrubar o envio */ }
  }
  return result;
}

/** Corpo padrão de resposta quando o porteiro barra (as portas devolvem HTTP 409 com isto). */
export function gateBlockedBody(r: GateResult) {
  return { success: false, blocked: true, code: "TEMPLATE_GATE", error: r.message, reason: r.reason, category: r.category, retryable: r.retryable };
}

/**
 * Tipo de envio e origem a partir do pedido. Chamada interna (servidor) informa o tipo; sem informar = automacao (mais
 * rígido). Usuário logado é sempre individual, a não ser que a tela diga massa: o navegador só consegue endurecer
 * e nunca informa origem.
 */
export function resolveSendContext(body: Record<string, unknown> | null | undefined, internal: boolean): { kind: SendKind; origin: GateOrigin | null } {
  const raw = body?.sendKind;
  const kind: SendKind = internal ? normalizeSendKind(raw, "automacao") : (raw === "massa" ? "massa" : "individual");
  const o = body?.sendOrigin as Record<string, unknown> | undefined;
  // Origem (que carrega a autorização de marketing) só vale vinda do servidor: o navegador não pode "emprestar"
  // a autorização de outro disparo/fluxo informando o id dele.
  const origin = internal && o && typeof o.kind === "string" && o.id != null && String(o.id).trim()
    ? { kind: o.kind, id: String(o.id), label: typeof o.label === "string" ? o.label : null } : null;
  return { kind, origin };
}
