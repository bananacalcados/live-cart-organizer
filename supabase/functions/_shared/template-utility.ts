// Trava de utilidade da campanha por tamanho: antes de enviar, pergunta à Meta a categoria ATUAL do modelo.
// Só "aprovado + utilidade, sem troca de categoria pendente" libera. Qualquer dúvida (consulta falhou, modelo
// não encontrado) barra o envio: é melhor não mandar do que mandar como marketing sem o dono saber.
export interface UtilityCheck {
  ok: boolean;
  /** Categoria que a Meta informou agora (nula quando a consulta falhou). */
  category: string | null;
  status: string | null;
  /** true = não foi possível consultar (não prova que o modelo mudou). */
  failed: boolean;
  reason: string;
}

const up = (v: unknown) => String(v ?? "").trim().toUpperCase();

/** Regra pura sobre a resposta da Meta (lista de modelos com o mesmo nome). */
export function judgeTemplateUtility(rows: unknown, name: string, language: string): UtilityCheck {
  const list = Array.isArray(rows) ? rows as Record<string, unknown>[] : null;
  if (!list) return { ok: false, category: null, status: null, failed: true, reason: "resposta_invalida" };
  const same = list.filter((t) => String(t?.name ?? "") === name);
  const tpl = same.find((t) => String(t?.language ?? "") === language) ?? (same.length === 1 ? same[0] : undefined);
  if (!tpl) return { ok: false, category: null, status: null, failed: true, reason: "modelo_nao_encontrado" };
  const category = up(tpl.category) || null, status = up(tpl.status) || null, correct = up(tpl.correct_category);
  if (category !== "UTILITY") return { ok: false, category, status, failed: false, reason: `categoria_${category ?? "desconhecida"}` };
  // A Meta avisa antes de trocar: "correct_category" diferente = troca de categoria pendente.
  if (correct && correct !== "UTILITY") return { ok: false, category: correct, status, failed: false, reason: `troca_pendente_para_${correct}` };
  if (status !== "APPROVED") return { ok: false, category, status, failed: false, reason: `status_${status ?? "desconhecido"}` };
  return { ok: true, category, status, failed: false, reason: "utilidade" };
}

export interface TemplateRowsResult { rows: Record<string, unknown>[] | null; error: string | null }

/** Leitura crua dos modelos com esse nome na Meta. Nunca lança: falha vira `error`. */
export async function fetchTemplateRows(
  cred: { accessToken: string; businessAccountId: string | null | undefined },
  name: string,
  fetchFn: typeof fetch = fetch,
): Promise<TemplateRowsResult> {
  if (!cred.accessToken || !cred.businessAccountId) return { rows: null, error: "sem_credencial" };
  const q = new URLSearchParams({ name, limit: "50", fields: "name,language,status,category,previous_category,correct_category" });
  try {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 12_000);
    const res = await fetchFn(`https://graph.facebook.com/v21.0/${cred.businessAccountId}/message_templates?${q}`, {
      headers: { Authorization: `Bearer ${cred.accessToken}` }, signal: ctl.signal,
    }).finally(() => clearTimeout(timer));
    const body = await res.json().catch(() => null) as { data?: unknown } | null;
    if (!res.ok) return { rows: null, error: `meta_http_${res.status}` };
    if (!Array.isArray(body?.data)) return { rows: null, error: "resposta_invalida" };
    return { rows: body!.data as Record<string, unknown>[], error: null };
  } catch (e) {
    return { rows: null, error: `consulta_falhou: ${String((e as Error)?.message || e).slice(0, 80)}` };
  }
}

/** Consulta a Meta (uma leitura). Nunca lança: falha vira `failed: true`. */
export async function checkTemplateUtility(
  cred: { accessToken: string; businessAccountId: string | null | undefined },
  name: string,
  language: string,
  fetchFn: typeof fetch = fetch,
): Promise<UtilityCheck> {
  const r = await fetchTemplateRows(cred, name, fetchFn);
  if (!r.rows) return { ok: false, category: null, status: null, failed: true, reason: r.error || "consulta_falhou" };
  return judgeTemplateUtility(r.rows, name, language);
}
