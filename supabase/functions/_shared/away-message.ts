// Mensagem automática de ausência (recesso). Config em app_settings.key = 'away_message':
// { enabled, starts_at, ends_at, text, whatsapp_number_ids[], period_key }.
// Chamada pelos webhooks de entrada (Meta e uazapi) logo depois de gravar a mensagem recebida.
// 1 vez por contato por instância por período: a linha única em whatsapp_away_message_log é a
// reserva; envio incerto nunca é repetido. Não interfere no roteador nem no agente de suporte.

export type AwayConfig = {
  enabled?: boolean;
  starts_at?: string;
  ends_at?: string;
  text?: string;
  whatsapp_number_ids?: string[];
  period_key?: string;
};

export type AwayInput = {
  phone: string;
  numberId: string | null;
  provider: "meta" | "uazapi";
  isGroup?: boolean;
  fromMe?: boolean;
  chatId?: string | null;
};

const onlyDigits = (v: unknown) => String(v ?? "").replace(/\D/g, "");

/** Chave do contato: DDD + últimos 8 dígitos (ignora 55 e o nono dígito). */
export function awayPhoneKey(phone: string): string {
  let d = onlyDigits(phone);
  if (d.length >= 12 && d.startsWith("55")) d = d.slice(2);
  if (d.length < 10) return d;
  return d.slice(0, 2) + d.slice(-8);
}

export function awayPeriodKey(cfg: AwayConfig): string {
  return cfg.period_key || `${cfg.starts_at || ""}|${cfg.ends_at || ""}`;
}

/** Motivo para não enviar, ou null quando deve enviar. Função pura. */
export function awaySkipReason(
  cfg: AwayConfig | null,
  input: AwayInput,
  teamKeys: Set<string>,
  now: number = Date.now(),
): string | null {
  if (!cfg || cfg.enabled !== true) return "disabled";
  if (!cfg.text || !cfg.text.trim()) return "no_text";
  const start = Date.parse(cfg.starts_at || "");
  const end = Date.parse(cfg.ends_at || "");
  if (!Number.isFinite(start) || !Number.isFinite(end)) return "no_period";
  if (now < start) return "not_started";
  if (now >= end) return "ended";
  if (!input.numberId || !(cfg.whatsapp_number_ids || []).includes(input.numberId)) return "instance_not_listed";
  if (input.fromMe) return "from_me";
  if (input.isGroup) return "group";
  const chat = String(input.chatId || "").toLowerCase();
  if (/@g\.us|-group|broadcast|newsletter/.test(chat)) return "not_individual";
  const digits = onlyDigits(input.phone);
  if (digits.length < 10 || digits.length > 13) return "not_a_phone";
  if (teamKeys.has(awayPhoneKey(digits))) return "team_number";
  return null;
}

let cfgCache: { at: number; cfg: AwayConfig | null } | null = null;
let teamCache: { at: number; keys: Set<string> } | null = null;

async function loadConfig(supabase: any): Promise<AwayConfig | null> {
  if (cfgCache && Date.now() - cfgCache.at < 60_000) return cfgCache.cfg;
  const { data, error } = await supabase.from("app_settings").select("value").eq("key", "away_message").maybeSingle();
  if (error) return cfgCache?.cfg ?? null;
  cfgCache = { at: Date.now(), cfg: (data?.value as AwayConfig) ?? null };
  return cfgCache.cfg;
}

async function loadTeamKeys(supabase: any): Promise<Set<string>> {
  if (teamCache && Date.now() - teamCache.at < 10 * 60_000) return teamCache.keys;
  const keys = new Set<string>();
  const add = (v: unknown) => { const k = awayPhoneKey(String(v ?? "")); if (k.length >= 10) keys.add(k); };
  const [nums, sellers, team] = await Promise.all([
    supabase.from("whatsapp_numbers_safe").select("phone_display"),
    supabase.from("pos_sellers").select("whatsapp_phone").not("whatsapp_phone", "is", null),
    supabase.from("event_team_members").select("whatsapp").not("whatsapp", "is", null),
  ]);
  for (const r of nums.data || []) add(r.phone_display);
  for (const r of sellers.data || []) add(r.whatsapp_phone);
  for (const r of team.data || []) add(r.whatsapp);
  teamCache = { at: Date.now(), keys };
  return keys;
}

export type AwayDeps = {
  fetchFn?: typeof fetch;
  now?: number;
  config?: AwayConfig | null;
  teamKeys?: Set<string>;
  baseUrl?: string;
  serviceKey?: string;
};

/** Nunca lança: qualquer erro é registrado e o webhook segue. */
export async function maybeSendAwayMessage(supabase: any, input: AwayInput, deps: AwayDeps = {}): Promise<string> {
  try {
    const cfg = deps.config !== undefined ? deps.config : await loadConfig(supabase);
    // Saída barata antes de qualquer outra consulta.
    const early = awaySkipReason(cfg, input, new Set(), deps.now);
    if (early) return early;
    const teamKeys = deps.teamKeys ?? (await loadTeamKeys(supabase));
    const reason = awaySkipReason(cfg, input, teamKeys, deps.now);
    if (reason) return reason;

    const text = cfg!.text!.trim();
    const numberId = input.numberId!;
    const phoneKey = awayPhoneKey(input.phone);
    const periodKey = awayPeriodKey(cfg!);

    // Reserva atômica: a linha única garante 1 envio por contato/instância/período.
    const { data: claim, error: claimErr } = await supabase
      .from("whatsapp_away_message_log")
      .upsert(
        { whatsapp_number_id: numberId, phone_key: phoneKey, phone: input.phone, period_key: periodKey, status: "sending" },
        { onConflict: "whatsapp_number_id,phone_key,period_key", ignoreDuplicates: true },
      )
      .select("id");
    if (claimErr) { console.error("[away-message] reserva falhou:", claimErr.message); return "claim_error"; }
    const logId = claim?.[0]?.id;
    if (!logId) return "already_sent";

    // Grava a saída antes do envio: o eco da uazapi casa com esta linha e não duplica no chat.
    const { data: msgRow } = await supabase.from("whatsapp_messages").insert({
      phone: input.phone, message: text, direction: "outgoing", status: "sent",
      is_group: false, whatsapp_number_id: numberId, channel: "whatsapp",
    }).select("id").maybeSingle();

    const base = deps.baseUrl ?? Deno.env.get("SUPABASE_URL")!;
    const key = deps.serviceKey ?? Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const doFetch = deps.fetchFn ?? fetch;
    let ok = false, messageId: string | null = null, errText: string | null = null;
    try {
      const res = input.provider === "meta"
        ? await doFetch(`${base}/functions/v1/meta-whatsapp-send`, {
            method: "POST",
            headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
            body: JSON.stringify({ phone: input.phone, message: text, whatsappNumberId: numberId }),
          })
        : await doFetch(`${base}/functions/v1/uazapi-send-message`, {
            method: "POST",
            headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", "x-force-instance": "true" },
            body: JSON.stringify({ phone: input.phone, message: text, whatsapp_number_id: numberId }),
          });
      const body = await res.text();
      ok = res.ok;
      if (ok) { try { messageId = JSON.parse(body)?.messageId || null; } catch { /* sem id */ } }
      else errText = `[${res.status}] ${body.slice(0, 500)}`;
    } catch (e) {
      errText = `envio incerto: ${(e as Error).message}`;
    }

    await supabase.from("whatsapp_away_message_log").update({
      status: ok ? "sent" : "failed", error: errText, message_id: messageId, sent_at: ok ? new Date().toISOString() : null,
    }).eq("id", logId);
    if (msgRow?.id) {
      if (ok) { if (messageId) await supabase.from("whatsapp_messages").update({ message_id: messageId }).eq("id", msgRow.id).is("message_id", null); }
      else await supabase.from("whatsapp_messages").update({ status: "failed" }).eq("id", msgRow.id);
    }
    if (!ok) console.error(`[away-message] falha ${input.provider} ${numberId}: ${errText}`);
    return ok ? "sent" : "failed";
  } catch (e) {
    console.error("[away-message] erro:", (e as Error).message);
    return "error";
  }
}
