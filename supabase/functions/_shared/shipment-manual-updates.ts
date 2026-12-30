// Atualizações manuais do acompanhamento do pedido (lançadas pela equipe no chat do PDV).
// Módulo sem dependências: a página pública (servidor) e a prévia da tela usam os MESMOS textos.
// Linguagem simples, sem citar transportadora. Autor e histórico nunca saem daqui para a cliente.

export type ManualUpdateGroup = 'saiu' | 'geral';

export type ManualUpdateType =
  | 'passou_cidade' | 'correcao_rota' | 'tentativa_entrega' | 'atraso_rota' | 'extraviado' | 'avaria' | 'voltando_loja' | 'greve_correios'
  | 'atraso_separacao' | 'produto_reposicao' | 'erro_envio' | 'conferencia_endereco' | 'cancelado';

export type DeliveryAttemptReason = 'ausente' | 'endereco_errado' | 'recusado' | 'outro';

type Def = { label: string; group: ManualUpdateGroup; title: string; detail: string; cityRequired?: boolean };

/** `saiu` exige que o pedido tenha saído da loja; `geral` vale em qualquer situação e não tem cidade. */
export const MANUAL_UPDATE_TYPES: Record<ManualUpdateType, Def> = {
  passou_cidade: { label: 'Passou por uma cidade', group: 'saiu', cityRequired: true, title: 'Pedido a caminho', detail: 'Seu pedido passou por aqui e continua a caminho.' },
  correcao_rota: { label: 'Correção de rota', group: 'saiu', title: 'Correção de rota', detail: 'Seu pedido foi para a unidade errada e já está sendo reencaminhado.' },
  tentativa_entrega: { label: 'Tentativa de entrega sem sucesso', group: 'saiu', title: 'Tentativa de entrega sem sucesso', detail: 'O entregador tentou entregar e não conseguiu. Vai ter nova tentativa.' },
  atraso_rota: { label: 'Atraso na rota', group: 'saiu', title: 'Atraso na rota', detail: 'A rota do seu pedido sofreu um atraso. Ele segue a caminho.' },
  extraviado: { label: 'Extraviado', group: 'saiu', title: 'Pedido em verificação', detail: 'Estamos localizando seu pedido junto ao transporte. Já estamos cuidando disso.' },
  avaria: { label: 'Avaria', group: 'saiu', title: 'Pedido com avaria', detail: 'A embalagem do seu pedido sofreu um dano no caminho. Já estamos resolvendo com você.' },
  voltando_loja: { label: 'Voltando para a loja', group: 'saiu', title: 'Pedido voltando para a loja', detail: 'Seu pedido está voltando para a nossa loja. Fale com a gente para combinar o novo envio.' },
  greve_correios: { label: 'Greve / paralisação', group: 'saiu', title: 'Atraso por paralisação', detail: 'Há uma paralisação afetando as entregas na região. Seu pedido segue na fila.' },
  atraso_separacao: { label: 'Atraso na separação', group: 'geral', title: 'Atraso na separação', detail: 'A separação do seu pedido está demorando um pouco mais que o normal. Já estamos cuidando disso.' },
  produto_reposicao: { label: 'Produto em reposição', group: 'geral', title: 'Produto em reposição', detail: 'Um item do seu pedido está chegando no nosso estoque. Assim que chegar, a gente envia.' },
  erro_envio: { label: 'Erro no envio (vamos corrigir)', group: 'geral', title: 'Erro no envio', detail: 'Tivemos um erro no envio do seu pedido e já estamos corrigindo.' },
  conferencia_endereco: { label: 'Conferência de endereço', group: 'geral', title: 'Conferência de endereço', detail: 'Precisamos confirmar seu endereço para concluir a entrega. Fale com a gente.' },
  cancelado: { label: 'Cancelado', group: 'geral', title: 'Envio cancelado', detail: 'O envio deste pedido foi cancelado. Fale com a gente.' },
};

export const DELIVERY_ATTEMPT_REASONS: Record<DeliveryAttemptReason, { label: string; detail: string }> = {
  ausente: { label: 'Ninguém em casa (ausente)', detail: 'O entregador foi até o endereço e não encontrou ninguém para receber. Vai ter nova tentativa.' },
  endereco_errado: { label: 'Endereço errado', detail: 'O entregador não conseguiu achar o endereço. Fale com a gente para conferir.' },
  recusado: { label: 'Recusado', detail: 'O pedido foi recusado no endereço. Fale com a gente.' },
  outro: { label: 'Outro motivo', detail: 'O entregador tentou entregar e não conseguiu. Vai ter nova tentativa.' },
};

export const SHIPPED_METHODS: Record<string, string> = {
  mototaxi: 'Mototáxi',
  onibus: 'Ônibus',
  entregador_proprio: 'Entregador próprio',
  transportadora_sem_codigo: 'Transportadora sem código',
  codigo_nao_lancado: 'Código ainda não lançado',
};

export const BR_STATES = ['AC', 'AL', 'AP', 'AM', 'BA', 'CE', 'DF', 'ES', 'GO', 'MA', 'MT', 'MS', 'MG', 'PA', 'PB', 'PR', 'PE', 'PI', 'RJ', 'RN', 'RS', 'RO', 'RR', 'SC', 'SP', 'SE', 'TO'];

export const MANUAL_NOTE_MAX = 300;

export type ManualUpdateInput = { type?: unknown; at?: unknown; city?: unknown; state?: unknown; reason?: unknown; note?: unknown };

export type ManualPublicEvent = { title: string; detail: string; city?: string; state?: string; note?: string; manual: true; at: string };

/** Texto puro: sem marcação, sem quebras estranhas, cortado no limite. */
const plain = (value: unknown, max: number) =>
  String(value ?? '').replace(/<[^>]*>/g, ' ').replace(/[\u0000-\u001F\u007F]+/g, ' ').replace(/\s{2,}/g, ' ').trim().slice(0, max);

/** "Cidade/UF", só a cidade quando não há UF, vazio quando não há cidade. Nunca "/ —". */
export function manualPlace(city?: string | null, state?: string | null): string {
  const c = String(city || '').trim();
  const s = String(state || '').trim();
  return c ? (s ? `${c}/${s}` : c) : '';
}

/**
 * Linha pública de uma atualização manual. Só entram tipo, data, cidade/UF, motivo e observação:
 * autor, horário de edição e qualquer outro campo guardado ficam de fora.
 * `sanitize` é o filtro que já remove nome de transportadora.
 */
export function manualUpdatePublic(item: ManualUpdateInput | null | undefined, now: Date, sanitize: (text: string) => string = (t) => t): ManualPublicEvent | null {
  const def = MANUAL_UPDATE_TYPES[String(item?.type || '') as ManualUpdateType];
  if (!def) return null;
  const when = new Date(String(item?.at || ''));
  const t = Number.isNaN(when.getTime()) ? now.getTime() : Math.min(when.getTime(), now.getTime());
  const sited = def.group === 'saiu';
  const city = sited ? sanitize(plain(item?.city, 80)) : '';
  const state = city && BR_STATES.includes(String(item?.state || '').toUpperCase()) ? String(item?.state).toUpperCase() : '';
  const reason = DELIVERY_ATTEMPT_REASONS[String(item?.reason || '') as DeliveryAttemptReason];
  const note = sanitize(plain(item?.note, MANUAL_NOTE_MAX));
  const place = manualPlace(city, state);
  let detail = def.detail;
  if (item?.type === 'tentativa_entrega' && reason) detail = reason.detail;
  if (item?.type === 'passou_cidade') detail = place ? `Seu pedido passou por ${place} e continua a caminho.` : def.detail;
  const out: ManualPublicEvent = { title: def.title, detail, manual: true, at: new Date(t).toISOString() };
  if (city) out.city = city;
  if (state) out.state = state;
  if (note) out.note = note;
  return out;
}

/** Lista guardada no envio; aceita o aviso único antigo quando a lista está vazia. */
export function manualUpdatesOf(row: { incidents?: unknown; incident_type?: unknown; incident_at?: unknown }): ManualUpdateInput[] {
  const listed = Array.isArray(row.incidents) ? (row.incidents as ManualUpdateInput[]) : [];
  if (listed.length) return listed;
  return row.incident_type ? [{ type: row.incident_type, at: row.incident_at }] : [];
}
