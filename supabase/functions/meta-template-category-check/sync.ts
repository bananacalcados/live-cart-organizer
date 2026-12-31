// Partes puras/testáveis da conferência diária.
const up = (v: unknown) => String(v ?? "").trim().toUpperCase();

export interface UsageRow {
  origin_kind: string; origin_id: string; origin_label: string | null; whatsapp_number_id: string | null;
  template_name: string; language: string; saved_category: string | null;
}
export interface CatRow { whatsapp_number_id: string; template_name: string; language: string; category: string | null; correct_category: string | null; status: string | null }

/** Lê TODOS os modelos da conta (paginado) e grava a categoria atual de cada um para esta instância. */
export async function syncNumberCategories(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  num: { id: string; accessToken: string; businessAccountId: string | null },
  fetchFn: typeof fetch = fetch,
): Promise<{ ok: boolean; templates: number; error?: string }> {
  if (!num.accessToken || !num.businessAccountId) return { ok: false, templates: 0, error: "sem_credencial" };
  const rows: Record<string, unknown>[] = [];
  let next: string | null = `https://graph.facebook.com/v21.0/${num.businessAccountId}/message_templates?limit=200&fields=name,language,status,category,correct_category`;
  try {
    for (let page = 0; next && page < 25; page++) {
      const res: Response = await fetchFn(next, { headers: { Authorization: `Bearer ${num.accessToken}` } });
      const body = await res.json().catch(() => null) as { data?: unknown; paging?: { next?: string } } | null;
      if (!res.ok || !Array.isArray(body?.data)) return { ok: false, templates: rows.length, error: `meta_http_${res.status}` };
      rows.push(...(body!.data as Record<string, unknown>[]));
      next = body?.paging?.next || null;
    }
  } catch (e) {
    return { ok: false, templates: rows.length, error: String((e as Error)?.message || e).slice(0, 120) };
  }
  const now = new Date().toISOString();
  const seen = new Set<string>();
  const payload = rows.filter((t) => t?.name && t?.language).map((t) => ({
    whatsapp_number_id: num.id, template_name: String(t.name), language: String(t.language),
    category: up(t.category) || null, correct_category: up(t.correct_category) || null, status: up(t.status) || null, checked_at: now,
  })).filter((r) => { const k = `${r.template_name}|${r.language}`; if (seen.has(k)) return false; seen.add(k); return true; });
  for (let i = 0; i < payload.length; i += 200) {
    const { error } = await supabase.from("meta_template_categories")
      .upsert(payload.slice(i, i + 200), { onConflict: "whatsapp_number_id,template_name,language" });
    if (error) return { ok: false, templates: i, error: error.message };
  }
  return { ok: true, templates: payload.length };
}

/** Modelos em uso que o porteiro vai barrar (marketing sem autorização, troca pendente ou não aprovado). */
export function alertsForUsage(
  usage: UsageRow[], cats: CatRow[], auths: { origin_kind: string; origin_id: string; template_name: string }[],
  effective: (s: { category: string | null; correctCategory: string | null }) => string | null,
) {
  const byKey = new Map<string, CatRow[]>();
  for (const c of cats) {
    const k = `${c.whatsapp_number_id}|${c.template_name}`;
    byKey.set(k, [...(byKey.get(k) || []), c]);
  }
  const authSet = new Set(auths.map((a) => `${a.origin_kind}|${a.origin_id}|${a.template_name}`));
  const out: Record<string, unknown>[] = [];
  for (const u of usage) {
    if (!u.whatsapp_number_id || !u.template_name || u.origin_kind === "campanha_tamanho") continue; // campanha por tamanho tem trava própria
    const list = byKey.get(`${u.whatsapp_number_id}|${u.template_name}`) || [];
    const c = list.find((x) => x.language === u.language) ?? list[0];
    if (!c) continue;
    const cat = effective({ category: c.category, correctCategory: c.correct_category });
    const open = cat === "UTILITY" || cat === "AUTHENTICATION";
    const authorized = authSet.has(`${u.origin_kind}|${u.origin_id}|${u.template_name}`);
    if (c.status === "APPROVED" && (open || (cat === "MARKETING" && authorized))) continue;
    const reason = c.status !== "APPROVED"
      ? `O modelo ${u.template_name} não está aprovado na Meta (situação: ${c.status ?? "desconhecida"}).`
      : `O modelo ${u.template_name} agora é ${cat} na Meta. Troque o modelo ou autorize o envio como marketing.`;
    out.push({ p_wn: u.whatsapp_number_id, p_template: u.template_name, p_language: u.language, p_category: cat,
      p_previous: u.saved_category, p_origin_kind: u.origin_kind, p_origin_id: u.origin_id, p_origin_label: u.origin_label, p_reason: reason });
  }
  return out;
}
