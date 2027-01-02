// Atraso grande na entrega (enviado há mais de TRACKING_LATE_DAYS dias, sem entrega): a cliente nunca fica
// em silêncio. O agente responde com o último status e abre o Pedido de Informação nos Correios
// (um por objeto; chamado ativo é reaproveitado). Falha na abertura só muda o texto e fica registrada.

export const LATE_DELIVERY_REASON = "ia_escalou:atraso_grande";
/** 211 = "Objeto não entregue" (manual dos Correios), manifestação do tipo reclamação. */
export const LATE_PI_MOTIVO = 211;

export type LatePi = { ok: boolean; protocolo: string | null; existing: boolean; error: string | null; skipped?: string };

const clean = (v: unknown, max = 200) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
const dayMonth = (iso: string | null) => (iso && /^\d{4}-\d{2}-\d{2}/.test(iso) ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}` : null);

/** Interpreta a resposta de correios-pedido-informacao (action open). */
export function parsePiOpen(status: number, data: any): LatePi {
  const req = data?.request ?? null;
  if (status === 409 && data?.existing && req) return { ok: true, protocolo: req.protocolo ?? null, existing: true, error: null };
  if (status >= 200 && status < 300 && data?.ok === true && req?.protocolo) return { ok: true, protocolo: String(req.protocolo), existing: false, error: null };
  const error = clean(req?.error_message || data?.error || data?.message || (data?.uncertain ? "abertura incerta; consultar o chamado" : "") || `HTTP ${status}`, 300);
  return { ok: false, protocolo: null, existing: false, error };
}

/** Texto curto para a cliente. Só afirma a reclamação quando ela foi aberta de fato. */
export function lateDeliveryText(nome: string | null, t: { enviado_em: string | null; url: string | null }, lastEvent: string | null, piOpened: boolean): string {
  const n = nome ? `${nome}, ` : "";
  const last = clean(lastEvent, 160);
  const sent = dayMonth(t.enviado_em);
  const status = last ? `Último status do rastreio: *${last}*.` : `Ele foi enviado${sent ? ` em ${sent}` : ""} e ainda não consta a entrega.`;
  const team = piOpened
    ? "Nossa equipe abriu uma reclamação nos Correios e te responde por aqui em até 1 dia útil."
    : "Nossa equipe já está verificando com os Correios e te responde por aqui em até 1 dia útil.";
  return `${n}seu pedido está com atraso na entrega 😕 ${status} ${team}`;
}

/** Resumo para a fila da equipe, com o protocolo ou o erro da abertura. */
export function lateDeliverySummary(base: string | null | undefined, dias: number | null, pi: LatePi): string {
  const head = `Atraso na entrega${dias != null ? ` (${dias} dias desde o envio)` : ""}.`;
  const piText = pi.ok
    ? pi.protocolo ? `Pedido de Informação nos Correios ${pi.existing ? "já aberto" : "aberto"}: protocolo ${pi.protocolo}.` : "Pedido de Informação nos Correios já aberto (protocolo ainda não retornado; consultar o chamado)."
    : pi.skipped ? `Pedido de Informação NÃO aberto (${pi.skipped}).` : `Pedido de Informação NÃO aberto: ${pi.error || "erro não informado"}. Abrir manualmente.`;
  return [head, piText, clean(base, 400)].filter(Boolean).join(" ").slice(0, 900);
}

/** Reaproveita chamado ativo do pedido; senão abre. Nunca lança. */
export async function openLateDeliveryPi(sb: any, saleId: string | null | undefined, post: (body: unknown) => Promise<{ status: number; data: any }>): Promise<LatePi> {
  if (!saleId) return { ok: false, protocolo: null, existing: false, error: "pedido não identificado" };
  try {
    const { data: open } = await sb.from("correios_pi_requests").select("protocolo,status")
      .eq("sale_id", saleId).in("status", ["aberto", "respondido", "reativado"]).order("opened_at", { ascending: false }).limit(1).maybeSingle();
    if (open) return { ok: true, protocolo: open.protocolo ?? null, existing: true, error: null };
    const r = await post({ action: "open", sale_id: saleId, motivo_codigo: LATE_PI_MOTIVO, tipo_manifestacao: "R" });
    return parsePiOpen(r.status, r.data);
  } catch (e) {
    return { ok: false, protocolo: null, existing: false, error: clean((e as Error)?.message || e, 300) };
  }
}
