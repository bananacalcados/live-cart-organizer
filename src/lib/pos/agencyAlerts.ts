/** Alerta "cliente na agência e o código reverso não foi aceito" — tipos e regras puras da tela. */
export interface AgencyAlert {
  id: string;
  phone: string;
  whatsapp_number_id: string | null;
  channel: string;
  customer_name: string | null;
  excerpt: string;
  last_message: string | null;
  last_message_at: string;
  detected_at: string;
  status: "aberto" | "assumido";
  assumido_por_nome: string | null;
  assumido_em: string | null;
  instance_label: string | null;
}

export interface CorreiosIncident {
  id: string;
  opened_at: string;
  clientes: number;
}

/** Enquanto ninguém assumir, o aviso volta a aparecer neste intervalo. */
export const AGENCY_REMIND_MS = 2 * 60_000;

export const AGENCY_RESOLUTIONS = [
  { id: "novo_codigo", label: "Gerei um novo código" },
  { id: "codigo_funcionou", label: "O código funcionou na nova tentativa" },
  { id: "frenet", label: "Enviei pela Frenet" },
  { id: "cliente_desistiu", label: "Cliente foi embora / vai voltar outro dia" },
  { id: "alarme_falso", label: "Não era esse problema" },
  { id: "outro", label: "Outro" },
] as const;

export function agencyElapsedLabel(fromIso: string, now: number): string {
  const min = Math.max(0, Math.floor((now - new Date(fromIso).getTime()) / 60_000));
  if (min < 1) return "agora";
  if (min < 60) return `há ${min} min`;
  const h = Math.floor(min / 60);
  const rest = min % 60;
  return rest ? `há ${h} h ${rest} min` : `há ${h} h`;
}

/** Alerta que o aviso da tela deve mostrar agora: o mais antigo ainda sem dono e fora da pausa de 2 min. */
export function nextModalAlert(alerts: AgencyAlert[], snoozedUntil: Record<string, number>, now: number): AgencyAlert | null {
  return alerts.find((a) => a.status === "aberto" && (snoozedUntil[a.id] ?? 0) <= now) ?? null;
}

export const agencyAlertName = (a: Pick<AgencyAlert, "customer_name" | "phone">) => a.customer_name?.trim() || a.phone;
