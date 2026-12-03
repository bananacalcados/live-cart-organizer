import { supabase } from '@/integrations/supabase/client';

/** Etapas públicas mostradas ao cliente. */
export type ShipmentStage = 'em_separacao' | 'separado' | 'embalado' | 'enviado' | 'entregue';

export const SHIPMENT_STAGE_LABEL: Record<ShipmentStage, string> = {
  em_separacao: 'Em separação',
  separado: 'Separado',
  embalado: 'Embalado',
  enviado: 'Enviado',
  entregue: 'Entregue',
};

/** Link público do acompanhamento (nunca expõe transportadora nem código real). */
export const publicTrackingUrl = (code: string) =>
  `${window.location.origin}/rastreio/${encodeURIComponent(code)}`;

/**
 * Resolve o registro de acompanhamento do pedido, seguindo o agrupamento:
 * quando o pedido foi unificado com outro do mesmo cliente, o link é o do
 * pedido principal (envio único).
 */
async function resolveShipmentRow(saleId: string): Promise<any | null> {
  const { data } = await supabase
    .from('shipment_simulations')
    .select('id, tracking_code, real_tracking_code, incident_type, incident_at, incidents, fulfillment, merged_into_id')
    .eq('sale_id', saleId)
    .maybeSingle();
  let row = data as any;
  let guard = 0;
  while (row?.merged_into_id && guard < 5) {
    const { data: parent } = await supabase
      .from('shipment_simulations')
      .select('id, tracking_code, real_tracking_code, incident_type, incident_at, incidents, fulfillment, merged_into_id')
      .eq('id', row.merged_into_id)
      .maybeSingle();
    if (!parent) break;
    row = parent as any;
    guard += 1;
  }
  return row ?? null;
}

/** Busca o código público de acompanhamento de um pedido. */
export async function getPublicTrackingCode(saleId: string): Promise<string | null> {
  const row = await resolveShipmentRow(saleId);
  return row?.tracking_code ?? null;
}

/** Avisos manuais que a equipe pode exibir no acompanhamento do cliente. */
export type IncidentType =
  | 'extraviado'
  | 'atraso_rota'
  | 'cancelado'
  | 'greve_correios'
  | 'conferencia_endereco';

export const INCIDENT_OPTIONS: { value: IncidentType; label: string }[] = [
  { value: 'extraviado', label: 'Extraviado' },
  { value: 'atraso_rota', label: 'Atraso na rota' },
  { value: 'cancelado', label: 'Cancelado' },
  { value: 'greve_correios', label: 'Greve dos Correios' },
  { value: 'conferencia_endereco', label: 'Conferência de endereço' },
];

export type ShipmentIncident = { id: string; type: IncidentType; at: string };

const VALID_INCIDENTS = new Set(INCIDENT_OPTIONS.map((o) => o.value));

/** Lista de avisos do registro, aceitando o formato antigo de aviso único. */
export function normalizeIncidents(row: { incidents?: unknown; incident_type?: string | null; incident_at?: string | null }): ShipmentIncident[] {
  const list = Array.isArray(row.incidents) ? (row.incidents as any[]) : [];
  const out = list
    .filter((i) => i && VALID_INCIDENTS.has(i.type) && i.at)
    .map((i) => ({ id: String(i.id || `${i.type}-${i.at}`), type: i.type as IncidentType, at: String(i.at) }));
  if (!out.length && row.incident_type && VALID_INCIDENTS.has(row.incident_type as IncidentType)) {
    out.push({ id: `legacy-${row.incident_type}`, type: row.incident_type as IncidentType, at: row.incident_at || new Date().toISOString() });
  }
  return out.sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime());
}

/**
 * Grava a lista de avisos; o aviso antigo espelha o mais recente. Nunca toca
 * em código, serviço, eventos, etapa ou entrega da transportadora.
 */
export function buildShipmentIncidentsPatch(incidents: ShipmentIncident[]) {
  const sorted = [...incidents].sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime());
  const last = sorted[sorted.length - 1];
  return { incidents: sorted, incident_type: last?.type ?? null, incident_at: last?.at ?? null };
}

/** Substitui a lista de avisos do acompanhamento sem alterar o rastreio. */
export async function saveShipmentIncidents(saleId: string, incidents: ShipmentIncident[]): Promise<ShipmentIncident[]> {
  const row = await resolveShipmentRow(saleId);
  if (!row?.id) throw new Error('Acompanhamento não encontrado');
  const patch = buildShipmentIncidentsPatch(incidents);
  const { error } = await supabase.from('shipment_simulations').update(patch as any).eq('id', row.id);
  if (error) throw new Error(error.message);
  return patch.incidents;
}

export type ShipmentTrackingInfo = {
  trackingCode: string;
  realTrackingCode: string | null;
  incidentType: IncidentType | null;
  incidentAt: string | null;
  incidents: ShipmentIncident[];
  fulfillment: string | null;
};

/** Valor aceito pelo campo de data/hora, no fuso de quem está editando. */
export function toIncidentInputValue(value?: string | null, now = new Date()): string {
  const date = value ? new Date(value) : now;
  if (Number.isNaN(date.getTime())) return "";
  const pad = (part: number) => String(part).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Converte a data escolhida sem permitir um aviso datado no futuro. */
export function incidentInputToIso(value: string, now = new Date()): string {
  const date = new Date(value);
  if (!value || Number.isNaN(date.getTime())) throw new Error("Informe uma data válida para o aviso");
  if (date.getTime() > now.getTime()) throw new Error("A data do aviso não pode estar no futuro");
  return date.toISOString();
}

/**
 * O aviso manual é isolado do rastreio: esta atualização nunca pode tocar em
 * código, serviço, eventos, etapa ou entrega da transportadora.
 */
export function buildShipmentIncidentPatch(
  type: IncidentType | null,
  incidentAt?: string,
  now = new Date(),
): { incident_type: IncidentType | null; incident_at: string | null } {
  return {
    incident_type: type,
    incident_at: type ? incidentInputToIso(incidentAt ?? now.toISOString(), now) : null,
  };
}

/** Dados do acompanhamento de um pedido (código público + aviso ativo). */
export async function getShipmentTracking(saleId: string): Promise<ShipmentTrackingInfo | null> {
  const row = await resolveShipmentRow(saleId);
  if (!row?.tracking_code) return null;
  return {
    trackingCode: row.tracking_code,
    realTrackingCode: row.real_tracking_code ?? null,
    incidentType: (row.incident_type as IncidentType) || null,
    incidentAt: row.incident_at ?? null,
    incidents: normalizeIncidents(row),
    fulfillment: row.fulfillment ?? null,
  };
}

/** Marca, remove ou muda a data do aviso sem alterar nenhum dado do rastreio. */
export async function setShipmentIncident(
  saleId: string,
  type: IncidentType | null,
  incidentAt?: string,
): Promise<void> {
  const row = await resolveShipmentRow(saleId);
  if (!row?.id) return;
  const { error } = await supabase
    .from('shipment_simulations')
    .update(buildShipmentIncidentPatch(type, incidentAt) as any)
    .eq('id', row.id);
  if (error) throw new Error(error.message);
}

/**
 * Registra o código real da transportadora no acompanhamento do pedido.
 * Ao fazer isso, todas as etapas anteriores são dadas como concluídas e o
 * cliente passa a ver "Pedido enviado", mesmo que o prazo automático ainda
 * não tivesse sido atingido. A partir daí, o link passa a ser alimentado
 * pelos eventos reais recebidos da transportadora.
 */
export async function attachRealTracking(params: {
  saleIds: string[];
  realCode: string;
  carrier?: string | null;
}): Promise<void> {
  const code = params.realCode.trim();
  if (!code || !params.saleIds.length) return;
  const now = new Date().toISOString();

  // inclui o registro principal quando o pedido faz parte de um envio unificado
  const masterIds = new Set<string>();
  for (const saleId of params.saleIds) {
    const master = await resolveShipmentRow(saleId);
    if (master?.id) masterIds.add(master.id);
  }

  const { data: rows } = await supabase
    .from('shipment_simulations')
    .select('id, stage_history')
    .or(
      `sale_id.in.(${params.saleIds.join(',')})${masterIds.size ? `,id.in.(${[...masterIds].join(',')})` : ''}`,
    );



  for (const row of (rows ?? []) as any[]) {
    // NÃO carimbar separação/separado/embalado com "agora": essas etapas são
    // calculadas a partir da data do pagamento pela página pública. Carimbar
    // aqui fazia um pedido pago dia 19 aparecer "em separação" no dia do envio.
    const history = { ...((row.stage_history as Record<string, string>) || {}) };
    history.enviado = history.enviado || now;
    await supabase
      .from('shipment_simulations')
      .update({
        stage: 'enviado',
        stage_history: history,
        real_tracking_code: code,
        real_carrier: params.carrier || null,
      } as any)
      .eq('id', row.id);
  }
}
