// Item 1 do plano de disparo (2026-12-11): retornos de mensagens de DISPARO em massa vão para a fila leve
// wa_status_queue quando app_settings.dispatch_status_mode = "batch". Sem a linha, ou com qualquer erro, devolve
// a lista intacta e o webhook segue exatamente o caminho direto de sempre. NUNCA lança exceção.
// failed nunca entra na fila: fica no caminho direto (classificação de campanha_envios), e antes dele a fila
// daquele wamid é descarregada para manter a mesma ordem de aplicação do caminho direto.

// deno-lint-ignore no-explicit-any
type Client = any;
// deno-lint-ignore no-explicit-any
type MetaStatus = any;

const MODE_TTL_MS = 60_000;
const MODE_ERROR_TTL_MS = 30_000;
let modeCache: { mode: 'direct' | 'batch'; until: number } | null = null;

export function _resetModeCacheForTests() { modeCache = null; }

export function parseDispatchStatusMode(value: unknown): 'direct' | 'batch' {
  const v = typeof value === 'string' ? value : (value && typeof value === 'object' ? (value as Record<string, unknown>).mode : null);
  return v === 'batch' ? 'batch' : 'direct';
}

export async function getDispatchStatusMode(supabase: Client, now = Date.now()): Promise<'direct' | 'batch'> {
  if (modeCache && modeCache.until > now) return modeCache.mode;
  try {
    const { data, error } = await supabase.from('app_settings').select('value').eq('key', 'dispatch_status_mode').maybeSingle();
    if (error) throw error;
    const mode = parseDispatchStatusMode(data?.value);
    modeCache = { mode, until: now + MODE_TTL_MS };
    return mode;
  } catch (_e) {
    modeCache = { mode: 'direct', until: now + MODE_ERROR_TTL_MS };
    return 'direct';
  }
}

const QUEUEABLE = new Set(['sent', 'delivered', 'read']);

/** Devolve os status que devem seguir pelo caminho direto (na ordem original). */
export async function routeStatusesForBatch(supabase: Client, statuses: MetaStatus[]): Promise<MetaStatus[]> {
  try {
    if (!Array.isArray(statuses) || statuses.length === 0) return statuses;
    if ((await getDispatchStatusMode(supabase)) !== 'batch') return statuses;

    // wamid com failed nesta requisição: tudo dele vai direto, na ordem.
    const failedIds = new Set<string>(statuses.filter((s) => s?.status === 'failed' && s?.id).map((s) => String(s.id)));
    const candidates = [...new Set<string>(statuses
      .filter((s) => s?.id && QUEUEABLE.has(s.status) && !failedIds.has(String(s.id)))
      .map((s) => String(s.id)))];

    const mass = new Set<string>();
    if (candidates.length) {
      const { data: msgs, error } = await supabase.from('whatsapp_messages')
        .select('message_id, is_mass_dispatch').in('message_id', candidates);
      if (error) throw error;
      const seen = new Map<string, { n: number; mass: boolean }>();
      for (const m of msgs || []) {
        const cur = seen.get(m.message_id) || { n: 0, mass: false };
        seen.set(m.message_id, { n: cur.n + 1, mass: m.is_mass_dispatch === true });
      }
      for (const [id, v] of seen) if (v.n === 1 && v.mass) mass.add(id);
      // status antes da mensagem existir: só entra na fila se o wamid já é de um destinatário de disparo
      const missing = candidates.filter((id) => !seen.has(id));
      if (missing.length) {
        const { data: recs, error: rErr } = await supabase.from('dispatch_recipients')
          .select('message_wamid').in('message_wamid', missing);
        if (!rErr) for (const r of recs || []) if (r.message_wamid) mass.add(r.message_wamid);
      }
    }

    const toQueue = statuses.filter((s) => s?.id && QUEUEABLE.has(s.status) && mass.has(String(s.id)));
    let direct = statuses;
    if (toQueue.length) {
      const rows = toQueue.map((s) => ({
        wamid: String(s.id),
        status: s.status,
        provider_ts: s.timestamp && Number(s.timestamp) ? new Date(Number(s.timestamp) * 1000).toISOString() : null,
      }));
      const { error: insErr } = await supabase.from('wa_status_queue').insert(rows);
      if (insErr) {
        console.error('wa_status_queue insert failed, using direct path:', insErr.message);
        return statuses;
      }
      const queued = new Set(toQueue);
      direct = statuses.filter((s) => !queued.has(s));
    }

    if (failedIds.size) {
      const { error: fErr } = await supabase.rpc('wa_status_queue_apply', { p_limit: 5000, p_wamids: [...failedIds] });
      if (fErr) console.error('wa_status_queue flush before failed:', fErr.message);
    }
    return direct;
  } catch (e) {
    console.error('routeStatusesForBatch error, using direct path:', e instanceof Error ? e.message : e);
    return statuses;
  }
}
