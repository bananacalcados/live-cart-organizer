import { supabase } from '@/integrations/supabase/client';
import {
  MANUAL_UPDATE_TYPES,
  manualUpdatePublic,
  type DeliveryAttemptReason,
  type ManualPublicEvent,
  type ManualUpdateType,
} from '../../supabase/functions/_shared/shipment-manual-updates';
import { sanitizeTyped } from '../../supabase/functions/_shared/shipment-stages';

export {
  BR_STATES,
  DELIVERY_ATTEMPT_REASONS,
  MANUAL_NOTE_MAX,
  MANUAL_UPDATE_TYPES,
  SHIPPED_METHODS,
  manualPlace,
} from '../../supabase/functions/_shared/shipment-manual-updates';
export type { DeliveryAttemptReason, ManualPublicEvent, ManualUpdateType };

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
export type IncidentType = ManualUpdateType;

/** Os cinco avisos antigos (a tela nova usa MANUAL_UPDATE_TYPES). */
export const INCIDENT_OPTIONS: { value: IncidentType; label: string }[] = [
  { value: 'extraviado', label: 'Extraviado' },
  { value: 'atraso_rota', label: 'Atraso na rota' },
  { value: 'cancelado', label: 'Cancelado' },
  { value: 'greve_correios', label: 'Greve dos Correios' },
  { value: 'conferencia_endereco', label: 'Conferência de endereço' },
];

export type ShipmentIncident = { id: string; type: IncidentType; at: string; city?: string; state?: string | null; note?: string; reason?: string };

const VALID_INCIDENTS = new Set<string>(Object.keys(MANUAL_UPDATE_TYPES));

/** Lista de avisos do registro, aceitando o formato antigo de aviso único. */
export function normalizeIncidents(row: { incidents?: unknown; incident_type?: string | null; incident_at?: string | null }): ShipmentIncident[] {
  const list = Array.isArray(row.incidents) ? (row.incidents as any[]) : [];
  const out = list
    .filter((i) => i && VALID_INCIDENTS.has(i.type) && i.at)
    .map((i) => ({
      id: String(i.id || `${i.type}-${i.at}`), type: i.type as IncidentType, at: String(i.at),
      ...(i.city ? { city: String(i.city), state: i.state ? String(i.state) : null } : {}),
      ...(i.note ? { note: String(i.note) } : {}),
      ...(i.reason ? { reason: String(i.reason) } : {}),
    }));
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

/* ───────── Atualizações manuais do acompanhamento (chat do PDV) ───────── */

/** Uma atualização lançada pela equipe. Autor e horários só existem para a equipe. */
export type ManualUpdate = {
  id: string;
  type: ManualUpdateType;
  at: string;
  city?: string | null;
  state?: string | null;
  reason?: DeliveryAttemptReason | null;
  note?: string | null;
  created_by_name?: string | null;
  created_at?: string | null;
  updated_by_name?: string | null;
  updated_at?: string | null;
};

export type ManualUpdateLog = {
  id: string;
  item_id: string | null;
  action: 'criou' | 'editou' | 'apagou' | 'confirmou_saida';
  actor_name: string;
  at: string;
  type: string | null;
  city: string | null;
  method: string | null;
};

export type ShipmentManualState = {
  shipment_id: string;
  tracking_code: string | null;
  real_tracking_code: string | null;
  fulfillment: string | null;
  has_code: boolean;
  cancelled: boolean;
  confirmed: boolean;
  /** Pedido saiu da loja: tem código real de rastreio ou a equipe confirmou a saída. */
  released: boolean;
  block_reason: 'cancelada' | 'sem_saida' | null;
  shipped_confirmation: { method: string; by_name: string; at: string } | null;
  updates: ManualUpdate[];
  cities: { city: string; state: string | null }[];
  log: ManualUpdateLog[];
};

export type ManualUpdateForm = {
  id?: string;
  type: ManualUpdateType;
  at: string;
  city?: string;
  state?: string;
  reason?: DeliveryAttemptReason | '';
  note?: string;
};

type ManualAction = 'get' | 'add' | 'edit' | 'delete' | 'confirm_shipped';

/**
 * Única porta de leitura e gravação das atualizações: o servidor confere login, tipo, data,
 * textos e a regra de saída, e mexe em UM item por vez (ninguém apaga o lançamento do outro).
 */
export async function shipmentManualAction(
  saleId: string,
  action: ManualAction,
  payload: Record<string, unknown> = {},
): Promise<ShipmentManualState | null> {
  const { data, error } = await supabase.rpc('shipment_manual_update' as any, {
    p_sale_id: saleId,
    p_action: action,
    p_payload: payload,
  } as any);
  if (error) throw new Error(error.message || 'Não foi possível salvar a atualização');
  const state = (data as unknown as ShipmentManualState | null) ?? null;
  if (state) state.updates = (state.updates || []).filter((u) => u && MANUAL_UPDATE_TYPES[u.type]);
  return state;
}

/** Tipos que a pessoa pode escolher agora: os de "pedido já saiu" só com a saída comprovada. */
export function availableManualTypes(released: boolean, keepType?: ManualUpdateType | null): ManualUpdateType[] {
  return (Object.keys(MANUAL_UPDATE_TYPES) as ManualUpdateType[]).filter(
    (type) => MANUAL_UPDATE_TYPES[type].group === 'geral' || released || type === keepType,
  );
}

/** O que impede salvar, na ordem em que a pessoa preenche; `null` quando está tudo certo. */
export function manualFormProblem(form: ManualUpdateForm, released: boolean, now = new Date(), keepType?: ManualUpdateType | null): string | null {
  const def = MANUAL_UPDATE_TYPES[form.type];
  if (!def) return 'Escolha o tipo da atualização';
  if (def.group === 'saiu' && !released && form.type !== keepType) return 'Esse tipo só vale para pedido que já saiu da loja';
  if (form.type === 'tentativa_entrega' && !form.reason) return 'Escolha o motivo da tentativa sem sucesso';
  if (def.cityRequired && !String(form.city || '').trim()) return 'Informe a cidade por onde o pedido passou';
  const date = new Date(form.at);
  if (!form.at || Number.isNaN(date.getTime())) return 'Informe a data e a hora';
  if (date.getTime() > now.getTime()) return 'A data não pode estar no futuro';
  if (String(form.note || '').trim().length > 300) return 'A observação pode ter no máximo 300 letras';
  return null;
}

/** Como a cliente vai ver: mesmo texto e mesmo filtro que a página pública usa. */
export function manualUpdatePreview(form: ManualUpdateForm, released: boolean, now = new Date()): ManualPublicEvent | null {
  const date = new Date(form.at);
  return manualUpdatePublic(
    {
      type: form.type,
      at: Number.isNaN(date.getTime()) ? now.toISOString() : date.toISOString(),
      city: released ? form.city : '',
      state: released ? form.state : '',
      reason: form.reason,
      note: form.note,
    },
    now,
    sanitizeTyped,
  );
}
