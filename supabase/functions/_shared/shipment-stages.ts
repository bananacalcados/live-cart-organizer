import { classifyDeliveryEvent } from './delivery-event.ts';
// Etapas públicas do acompanhamento de envio (área do cliente).
// Nunca expõe nome de transportadora nem o código real de rastreio.

export type StageKey = 'em_separacao' | 'separado' | 'embalado' | 'enviado' | 'entregue';

export type PublicEvent = {
  title: string;
  detail?: string;
  city?: string;
  state?: string;
  /** Observação da loja em texto puro (só em atualização manual). */
  note?: string;
  /** Linha lançada pela equipe: a página mostra "Atualizado pela loja". */
  manual?: boolean;
  at: string;
};

export const STAGE_ORDER: StageKey[] = ['em_separacao', 'separado', 'embalado', 'enviado', 'entregue'];

export const STAGE_LABEL: Record<StageKey, string> = {
  em_separacao: 'Pedido em separação',
  separado: 'Pedido separado',
  embalado: 'Pedido embalado',
  enviado: 'Pedido enviado',
  entregue: 'Pedido entregue',
};

export const PICKUP_LABEL: Record<StageKey, string> = {
  em_separacao: 'Pedido em separação',
  separado: 'Pedido separado',
  embalado: 'Pedido embalado',
  enviado: 'Pronto para retirada na loja',
  entregue: 'Pedido retirado',
};

export const STAGE_DETAIL: Record<StageKey, string> = {
  em_separacao: 'Seu pedido está sendo separado no nosso estoque.',
  separado: 'Todos os itens do seu pedido foram separados e conferidos.',
  embalado: 'Seu pedido foi embalado e está pronto para seguir viagem.',
  enviado: 'Seu pedido saiu do nosso centro de distribuição.',
  entregue: 'Seu pedido foi entregue.',
};

/**
 * Linhas automáticas DEPOIS de "enviado", usadas apenas enquanto o código real
 * de rastreio não foi registrado na Conferência. Servem para o cliente não ficar
 * dias olhando a mesma informação. Nunca aparecem em retirada na loja.
 */
export const POST_SHIPPED_STEPS: { days: number; title: string; detail: string }[] = [
  {
    days: 1,
    title: 'Pedido chegando em um centro de distribuição',
    detail: 'Seu pedido chegou a uma unidade de distribuição e segue para a próxima etapa.',
  },
  {
    days: 2,
    title: 'Pedido a caminho',
    detail: 'Seu pedido está a caminho da sua cidade.',
  },
];

export type IncidentType =
  | 'extraviado'
  | 'atraso_rota'
  | 'cancelado'
  | 'greve_correios'
  | 'conferencia_endereco';

/** Avisos manuais mostrados ao cliente (sem citar transportadora). */
export const INCIDENT_LABEL: Record<IncidentType, { title: string; detail: string }> = {
  extraviado: {
    title: 'Pedido em verificação',
    detail: 'Estamos localizando seu pedido junto ao transporte. Já estamos cuidando disso.',
  },
  atraso_rota: {
    title: 'Atraso na rota',
    detail: 'A rota do seu pedido sofreu um atraso. Ele segue a caminho.',
  },
  cancelado: {
    title: 'Envio cancelado',
    detail: 'O envio deste pedido foi cancelado. Fale com a gente.',
  },
  greve_correios: {
    title: 'Atraso por paralisação',
    detail: 'Há uma paralisação afetando as entregas na região. Seu pedido segue na fila.',
  },
  conferencia_endereco: {
    title: 'Conferência de endereço',
    detail: 'Precisamos confirmar seu endereço para concluir a entrega. Fale com a gente.',
  },
};

export type StageConfig = {
  em_separacao_days: number;
  separado_days: number;
  embalado_days: number;
  business_days: boolean;
};

export const DEFAULT_STAGE_CONFIG: StageConfig = {
  em_separacao_days: 1,
  separado_days: 1,
  embalado_days: 1,
  business_days: true,
};

const DAY = 86400000;

/** Teto total das etapas automáticas até "enviado": nunca mais que 3 dias úteis. */
export const MAX_STAGE_TOTAL_DAYS = 3;

/** Garante que a soma das etapas automáticas nunca passe do teto. */
export function clampStageConfig(cfg: StageConfig): StageConfig {
  const keys: (keyof StageConfig)[] = ['em_separacao_days', 'separado_days', 'embalado_days'];
  const out: StageConfig = { ...cfg };
  for (const k of keys) out[k] = Math.max(0, Math.round(Number(out[k]) || 0)) as never;
  let total = keys.reduce((s, k) => s + (out[k] as number), 0);
  // Corta do fim para o começo até caber no teto.
  for (let i = keys.length - 1; i >= 0 && total > MAX_STAGE_TOTAL_DAYS; i--) {
    const excess = total - MAX_STAGE_TOTAL_DAYS;
    const cut = Math.min(excess, out[keys[i]] as number);
    out[keys[i]] = ((out[keys[i]] as number) - cut) as never;
    total -= cut;
  }
  return out;
}

/** Soma dias úteis (ou corridos) a uma data. */
export function addDays(from: Date, days: number, businessDays: boolean): Date {
  if (!businessDays) return new Date(from.getTime() + days * DAY);
  const d = new Date(from.getTime());
  let left = Math.max(0, Math.round(days));
  while (left > 0) {
    d.setTime(d.getTime() + DAY);
    const wd = d.getUTCDay();
    if (wd !== 0 && wd !== 6) left--;
  }
  return d;
}

/** Horário "natural" determinístico, para as etapas não caírem todas no mesmo minuto. */
export function naturalTime(base: Date, code: string, index: number): string {
  let h = 0;
  const key = `${code}:${index}`;
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) >>> 0;
  const d = new Date(base);
  d.setUTCHours(12 + (h % 9), (h >> 4) % 60, (h >> 9) % 60, 0);
  return d.toISOString();
}

/**
 * Calcula até que etapa automática o pedido já chegou.
 * Regra do negócio: se o envio real não acontecer em até 3 dias úteis
 * (soma das etapas, com teto), o pedido passa a constar como "enviado"
 * automaticamente. Quando o código real chega depois, a data do "enviado"
 * continua sendo a do cronograma (a mais cedo entre as duas).
 */
export function autoStage(startedAt: Date, cfg: StageConfig, now: Date): StageKey {
  const t1 = addDays(startedAt, cfg.em_separacao_days, cfg.business_days);
  const t2 = addDays(t1, cfg.separado_days, cfg.business_days);
  const t3 = addDays(t2, cfg.embalado_days, cfg.business_days);
  if (now >= t3) return 'enviado';
  if (now >= t2) return 'embalado';
  if (now >= t1) return 'separado';
  return 'em_separacao';
}

export function stageTimes(startedAt: Date, cfg: StageConfig) {
  const t0 = startedAt;
  const t1 = addDays(t0, cfg.em_separacao_days, cfg.business_days);
  const t2 = addDays(t1, cfg.separado_days, cfg.business_days);
  const t3 = addDays(t2, cfg.embalado_days, cfg.business_days);
  return { em_separacao: t0, separado: t1, embalado: t2, enviado: t3 };
}

const CARRIER_WORDS = [
  'correios', 'sedex', 'pac', 'jadlog', 'loggi', 'total express', 'azul', 'latam',
  'braspress', 'jamef', 'tnt', 'mandae', 'frenet', 'ects', 'dhl', 'fedex', 'buslog',
  'j&t', 'jt express', 'rodonaves', 'gollog', 'sequoia', 'directlog',
];

/** Remove qualquer referência a transportadora do texto mostrado ao cliente. */
export function sanitize(text: string): string {
  let out = String(text || '');
  for (const w of CARRIER_WORDS) {
    out = out.replace(new RegExp(w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), '');
  }
  return out.replace(/\s{2,}/g, ' ').replace(/\s+([,.])/g, '$1').trim();
}

/**
 * Mesmo filtro, para texto digitado pela equipe (observação e cidade das atualizações manuais):
 * tira o nome da transportadora só quando é a palavra inteira, para não estragar "pacote",
 * "Pacajus" ou "tênis azul". A tradução dos eventos reais continua usando `sanitize`.
 */
export function sanitizeTyped(text: string): string {
  let out = String(text || '');
  for (const w of CARRIER_WORDS) {
    const word = w === 'azul' ? 'azul (?:cargo|express)' : w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    out = out.replace(new RegExp(`(?<![\\p{L}\\p{N}])${word}(?![\\p{L}\\p{N}])`, 'giu'), '');
  }
  return out.replace(/\s{2,}/g, ' ').replace(/\s+([,.])/g, '$1').trim();
}

/**
 * Traduz um evento real da transportadora para a linguagem do nosso acompanhamento.
 * "Objeto postado" nunca aparece como postagem — o cliente já viu "Pedido enviado".
 * Retorna null quando o evento não deve ser mostrado.
 */
export function translateRealEvent(
  description: string,
  fulfillment: string,
  ev?: { type?: string | null; status?: string | null },
): { title: string; detail?: string; terminal?: boolean } | null {
  const t = String(description || '').toLowerCase();
  const kind = classifyDeliveryEvent({ description, type: ev?.type, status: ev?.status });

  if (kind === 'awaiting_pickup') {
    return {
      title: 'Aguardando retirada na agência',
      detail: 'Os Correios não conseguiram entregar e o pedido está esperando você retirar na agência. Fale com a gente se precisar de ajuda.',
    };
  }
  if (kind === 'failed_attempt') {
    const last = /ultima tentativa|última tentativa/.test(t);
    const address = /endere[cç]o (insuficiente|inexistente|incorreto|incompleto)/.test(t);
    return {
      title: 'Tentativa de entrega sem sucesso',
      detail: address
        ? 'Os Correios não conseguiram entregar por um problema no endereço. Fale com a gente para conferir.'
        : last
          ? 'Os Correios tentaram entregar pela última vez e não conseguiram. Fale com a gente para combinar a retirada.'
          : 'Os Correios tentaram entregar e não conseguiram. Eles vão tentar de novo.',
    };
  }
  if (kind === 'returning') {
    return { title: 'Pedido em retorno', detail: 'Seu pedido está retornando. Fale com a gente.' };
  }
  if (kind === 'delivered') {
    return {
      title: fulfillment === 'pickup' ? 'Pedido retirado' : 'Pedido entregue',
      detail: 'Seu pedido foi entregue.',
      terminal: true,
    };
  }
  // Jadlog usa "EM ROTA" imediatamente antes da entrega; é saída do entregador.
  if (/saiu para entrega|em rota(?: de entrega)?|out for delivery/.test(t)) {
    return { title: 'Saiu para entrega', detail: 'Seu pedido está com o entregador.' };
  }
  if (/aguardando retirada|disponível para retirada|aguardando ser retirado/.test(t)) {
    return { title: 'Aguardando retirada', detail: 'Seu pedido está disponível para retirada.' };
  }
  if (/tentativa|não foi possível entregar|destinatário ausente|ausente/.test(t)) {
    return { title: 'Tentativa de entrega', detail: 'Não foi possível entregar. Uma nova tentativa será feita.' };
  }
  if (/devolv|retorno|reversa/.test(t)) {
    return { title: 'Pedido em retorno', detail: 'Seu pedido está retornando. Fale com a gente.' };
  }
  if (/postado|postagem|coletado|coleta|recebido pelo|posted/.test(t)) {
    return { title: 'Pedido em trânsito', detail: 'Seu pedido foi recebido na unidade de distribuição.' };
  }
  if (/trânsito|transito|encaminhado|transferência|in transit|unidade/.test(t)) {
    return { title: 'Pedido em trânsito', detail: 'Seu pedido está a caminho da sua cidade.' };
  }
  if (/fiscaliza|alfând|aduane|tributo/.test(t)) {
    return { title: 'Pedido em trânsito', detail: 'Seu pedido está em conferência de rotina.' };
  }
  return { title: 'Pedido em trânsito' };
}
