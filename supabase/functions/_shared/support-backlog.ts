// Acumulado de 10–15/12/2026 (ordem do dono): só vale quando o agente é chamado com backlog=true por chamada interna.
// Não muda a regra permanente de prazo.
export type BacklogMsg = { from: "cliente" | "loja"; at: string; human?: boolean };
export type BacklogEligibility = { elegivel: string; motivo: string; prazo_ate?: string | null; entrega_em?: string | null };

export const BACKLOG_APOLOGY = "Desculpa a demora em te responder!";
export const BACKLOG_RULE = "ATENÇÃO: esta cliente ficou dias sem resposta por falha nossa. Comece com UMA frase curta de desculpas pela demora e vá direto ao que ela precisa, lendo a conversa inteira (todos os números). Não prometa nada que você não possa conferir.";

export function withBacklogApology(text: string): string {
  if (!text?.trim() || /descul|perd[ãa]o/i.test(text)) return text;
  return `${BACKLOG_APOLOGY} ${text}`;
}

/** Fora do prazo com falha nossa: a cliente procurou a loja entre a entrega e o fim do prazo e nenhuma atendente respondeu depois disso. */
export function backlogDeadlineException(conv: BacklogMsg[], e: BacklogEligibility): { ok: boolean; motivo: string } {
  const late = e.motivo === "fora_do_prazo" || e.motivo === "fora_do_prazo_14d" || e.elegivel === "paid_shipping";
  if (!late) return { ok: false, motivo: "nao_e_caso_de_prazo" };
  if (!e.prazo_ate || !e.entrega_em) return { ok: false, motivo: "sem_data_para_conferir" };
  const start = Date.parse(e.entrega_em);
  const end = Date.parse(`${String(e.prazo_ate).slice(0, 10)}T23:59:59-03:00`);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return { ok: false, motivo: "sem_data_para_conferir" };
  const first = conv.filter((m) => m.from === "cliente").map((m) => Date.parse(m.at)).filter((t) => t >= start && t <= end).sort((a, b) => a - b)[0];
  if (first === undefined) return { ok: false, motivo: "primeiro_contato_depois_do_prazo" };
  if (conv.some((m) => m.from === "loja" && m.human && Date.parse(m.at) > first)) return { ok: false, motivo: "atendente_ja_respondeu" };
  return { ok: true, motivo: `procurou a loja em ${new Date(first).toISOString().slice(0, 10)}, dentro do prazo (até ${String(e.prazo_ate).slice(0, 10)}), e ficou sem resposta` };
}
