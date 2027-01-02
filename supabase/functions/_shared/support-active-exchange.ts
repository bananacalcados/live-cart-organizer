import { REVERSE_CODE_WARNING, reverseDateBR, supportTodaySaoPaulo } from "./support-reverse-code.ts";

export type SupportActiveExchange = {
  saleId: string;
  tipo: "troca" | "devolucao" | null;
  status: string;
  code: string | null;
  validUntil: string | null;
  postedAt: string | null;
  open: boolean;
  createdAt: string;
  /** Último evento do rastreio da reversa (texto dos Correios). */
  lastEvent?: string | null;
  /** Pacote da cliente já entregue na loja (rastreio da reversa). */
  deliveredAt?: string | null;
  /** Troca concluída: despacho do novo par e link público de acompanhamento. */
  replacementShippedAt?: string | null;
  replacementTrackUrl?: string | null;
  /** Origem do registro (reversa dos Correios, pedido da Central ou troca do PDV). */
  source?: "rev" | "ex" | "td";
  /** Data em que a troca do PDV foi concluída/cancelada. */
  closedAt?: string | null;
  /** Prazo do PRIMEIRO código desta mesma troca (reemissão não renova o prazo). */
  firstValidUntil?: string | null;
  /** A cliente tem pedido mais novo que esta troca e sem troca aberta. */
  newerOrderFree?: boolean;
  /** Pedido (P1, P2…) da troca em andamento. */
  ref?: string | null;
};

const fold = (s: string) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();

/** Cliente avisando que já postou/enviou o produto nos Correios. */
export function reportsAlreadyPosted(text: string): boolean {
  const t = fold(text);
  if (!t) return false;
  if (/\b(nao|ainda nao|vou|posso|consigo|preciso|quero)\b.{0,20}\b(postar|postei|enviar|enviei|mandar|mandei)\b/.test(t)) return false;
  return /\b(ja postei|acabei de postar|postei (hoje|ontem|agora|dia|o |a |no |nos )|tenis postado|produto postado|pedido postado|ja enviei|acabei de enviar|enviei (hoje|ontem|agora|dia|o |a |no |nos |pra voces|para voces)|mandei (hoje|ontem|agora|no |nos )?correio|levei (no|nos|ao|aos) correio|despachei|comprovante de postagem)\b/.test(t)
    || (/^\s*(postado|enviado|ja postei|postei)\s*[!.]*$/i.test(t));
}

/** Cliente perguntando sobre validade, prazo para postar ou status de uma troca/devolução já aberta. */
export function asksActiveExchangeStatus(text: string): boolean {
  const t = fold(text);
  if (!t) return false;
  return /\b(validade|valido ate|posso mandar|posso postar|posso levar|codigo que (voces|vcs)|ja chegou ai|ja receberam|chegou na loja|como esta minha (troca|devolucao)|status da (minha )?(troca|devolucao)|andamento da (minha )?(troca|devolucao)|quando chega o novo|quando envia(m)? o novo)\b/.test(t);
}

function isPostedStatus(status: string, postedAt: string | null): boolean {
  return !!postedAt || ["postada", "postado", "em_transito"].includes(fold(status));
}

function isReceivedStatus(status: string): boolean {
  return ["recebido", "recebido_conferencia", "entregue", "aguardando_envio"].includes(fold(status));
}

function isConcludedStatus(status: string): boolean {
  return ["concluida", "concluido"].includes(fold(status));
}

const stageRank = (r: SupportActiveExchange) =>
  isConcludedStatus(r.status) ? 3 : isReceivedStatus(r.status) || r.deliveredAt ? 2 : isPostedStatus(r.status, r.postedAt) ? 1 : 0;

/**
 * Escolhe o registro da troca em andamento e usa a etapa MAIS AVANÇADA entre as fontes do mesmo
 * pedido (reversa dos Correios, pedido da Central e troca do PDV). A etiqueta da reversa fica
 * "rótulo emitido" para sempre; sem isso a cliente ouvia "em trânsito" depois de a troca ser concluída.
 */
export function pickActiveExchange(rows: SupportActiveExchange[]): SupportActiveExchange | null {
  const sorted = rows.filter((r) => r.open || !!r.code)
    .sort((a, b) => (Number(!!b.code) - Number(!!a.code)) || b.createdAt.localeCompare(a.createdAt));
  const best = sorted[0];
  if (!best) return null;
  const peers = sorted.filter((r) => r.saleId === best.saleId
    && (r.code ? !best.code || r.code === best.code : r.createdAt >= best.createdAt));
  const top = Math.max(...peers.map(stageRank));
  if (top <= stageRank(best) && !(top === 2 && !isReceivedStatus(best.status))) return best;
  // A troca do PDV e o pedido da Central não guardam o rastreio: a postagem vem da etiqueta da reversa do mesmo pedido.
  const posted = peers.find((r) => !!r.postedAt);
  return {
    ...best, tipo: best.tipo ?? peers.find((r) => r.tipo)?.tipo ?? null,
    postedAt: best.postedAt ?? posted?.postedAt ?? null,
    lastEvent: best.lastEvent ?? posted?.lastEvent ?? peers.find((r) => !!r.lastEvent)?.lastEvent ?? null,
    deliveredAt: best.deliveredAt ?? peers.find((r) => !!r.deliveredAt)?.deliveredAt ?? null,
    status: top === 3 ? "concluida" : top === 2 ? "recebido" : best.status,
  };
}

const dayMonthBR = (iso: string) => new Date(iso).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", timeZone: "America/Sao_Paulo" });

/** Monta resposta objetiva pelos dados reais da troca/devolução em andamento, sem aplicar fora_do_prazo. */
export function activeExchangeReply(
  nome: string | null,
  ex: SupportActiveExchange,
  curText: string,
  now: number,
): { text: string; reason: string } {
  const n = nome ? `${nome}, ` : "";
  const nextStep = ex.tipo === "devolucao"
    ? "o estorno é feito em até 2 dias úteis"
    : "a gente envia o novo par em até 2 dias úteis";

  if (isConcludedStatus(ex.status)) {
    if (ex.tipo !== "devolucao" && ex.replacementShippedAt) {
      return {
        reason: "troca_em_andamento_concluida",
        text: `${n}conferi aqui e sua troca já foi concluída: o novo par foi enviado em *${dayMonthBR(ex.replacementShippedAt)}* 😊${ex.replacementTrackUrl ? ` Você acompanha a entrega por aqui: ${ex.replacementTrackUrl}` : " Precisa de alguma outra ajuda?"}`,
      };
    }
    if (ex.tipo !== "devolucao") {
      return {
        reason: "troca_em_andamento_concluida",
        text: `${n}conferi aqui e sua troca já foi conferida e liberada 😊 O novo par sai em até 2 dias úteis e o rastreio chega por aqui.`,
      };
    }
    return {
      reason: "troca_em_andamento_concluida",
      text: `${n}conferi aqui e sua devolução já consta como concluída no sistema 😊 Precisa de alguma outra ajuda?`,
    };
  }
  if (isReceivedStatus(ex.status)) {
    return {
      reason: "troca_em_andamento_recebida",
      text: `${n}conferi aqui e seu pacote já chegou na loja e está em conferência 😊 Assim que finalizar, ${nextStep}, tá bom?`,
    };
  }
  // Já postado: nunca reenvia código nem prazo de postar; informa o último status do rastreio da reversa.
  const posted = isPostedStatus(ex.status, ex.postedAt);
  const postedText = () => {
    const when = ex.postedAt ? ` do dia ${dayMonthBR(ex.postedAt)}` : "";
    const last = String(ex.lastEvent || "").replace(/\s+/g, " ").trim().slice(0, 160);
    const status = last ? ` Último status nos Correios: *${last}*.` : " Ela já consta em trânsito pra loja.";
    const after = ex.tipo === "devolucao" ? "o estorno é feito em até 2 dias úteis" : "o novo par sai em até 2 dias úteis";
    return `${n}recebemos a sua postagem${when} 😊${status} Assim que o pacote chegar na loja e for conferido, ${after}, tá bom?`;
  };
  if (reportsAlreadyPosted(curText)) {
    return {
      reason: "troca_em_andamento_postada",
      text: posted ? postedText()
        : `${n}obrigada por avisar! Anotei aqui que você já postou 😊 O rastreio dos Correios atualiza automaticamente. Assim que o pacote chegar na loja e passar pela conferência, ${nextStep}, tá bom?`,
    };
  }
  if (posted) return { reason: "troca_em_andamento_em_transito", text: postedText() };
  // Aguardando postagem com código
  if (ex.code) {
    const today = supportTodaySaoPaulo(now);
    if (ex.validUntil && ex.validUntil.slice(0, 10) < today) {
      return {
        reason: "codigo_postagem_vencido_sem_reemissao",
        text: `${n}seu código de postagem venceu em ${reverseDateBR(ex.validUntil)} 😕 Pela política da loja, depois dos 7 dias corridos não é possível gerar um novo código, independente do motivo.`,
      };
    }
    // Reemissão não renova o prazo: vale o do primeiro código desta troca; data já passada nunca é mostrada.
    const shown = ex.firstValidUntil && ex.firstValidUntil.slice(0, 10) >= today ? ex.firstValidUntil : ex.validUntil;
    const val = shown ? ` e vale até *${reverseDateBR(shown)}*` : "";
    return {
      reason: "troca_em_andamento_aguardando_postagem",
      text: `${n}tudo certo por aqui! Seu código de postagem é *${ex.code}*${val} 😊 ${shown ? "Pode postar nos Correios até essa data" : "É só levar o pacote a uma agência dos Correios"}; assim que chegar na loja e passar pela conferência, ${nextStep}.\n\n${REVERSE_CODE_WARNING}`,
    };
  }
  return {
    reason: "troca_em_andamento_aberta",
    text: `${n}conferi aqui e sua solicitação já está aberta no sistema 😊 Assim que o pacote chegar na loja e passar pela conferência, ${nextStep}, tá bom?`,
  };
}

const DAY = 864e5;
const within = (iso: string | null | undefined, now: number, days: number) => !!iso && Number.isFinite(Date.parse(iso)) && now - Date.parse(iso) <= days * DAY;
const isCancelledStatus = (status: string) => ["cancelada", "cancelado", "recusado", "erro"].includes(fold(status));

/** Dias em que uma troca concluída ainda conta como "em andamento" (par novo a caminho). */
export const CONCLUDED_EXCHANGE_DAYS = 15;

/**
 * Pedidos com troca/devolução EM ANDAMENTO (regra do dono, 28/12/2026): troca do PDV não concluída nem cancelada,
 * pedido da Central aberto, reversa válida e ainda não entregue, ou troca concluída há até 15 dias.
 * A troca do PDV manda: pedido da Central e etiqueta ficam "abertos" para sempre depois de concluída/cancelada.
 */
export function salesInProgress(rows: SupportActiveExchange[], now: number): Set<string> {
  const today = supportTodaySaoPaulo(now);
  const out = new Set<string>();
  for (const saleId of new Set(rows.map((r) => r.saleId))) {
    const mine = rows.filter((r) => r.saleId === saleId);
    const td = mine.filter((r) => r.source === "td").sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
    let after = "";
    if (td) {
      if (isConcludedStatus(td.status)) {
        if (td.tipo !== "devolucao" && within(td.closedAt ?? td.createdAt, now, CONCLUDED_EXCHANGE_DAYS)) out.add(saleId);
        continue;
      }
      if (!isCancelledStatus(td.status)) { out.add(saleId); continue; }
      after = td.closedAt ?? td.createdAt;
    }
    const later = mine.filter((r) => r.source !== "td" && r.createdAt > after && !isCancelledStatus(r.status));
    const live = later.some((r) => r.source === "ex"
      ? !isConcludedStatus(r.status) && within(r.createdAt, now, 30)
      : !!r.code && (r.deliveredAt ? within(r.deliveredAt, now, CONCLUDED_EXCHANGE_DAYS)
        : r.postedAt ? within(r.postedAt, now, 45)
        : !r.validUntil || r.validUntil.slice(0, 10) >= today));
    if (live) out.add(saleId);
  }
  return out;
}

/** Prazo do primeiro código da MESMA troca: reversas do mesmo pedido criadas depois da última troca encerrada. */
export function firstCodeDeadline(rows: SupportActiveExchange[], saleId: string): string | null {
  const mine = rows.filter((r) => r.saleId === saleId);
  const closed = mine.filter((r) => r.source === "td" && (isConcludedStatus(r.status) || isCancelledStatus(r.status)) && mine.some((o) => o.source === "td" && o.createdAt > r.createdAt))
    .map((r) => r.closedAt ?? r.createdAt).sort().pop() ?? "";
  const dates = mine.filter((r) => r.source === "rev" && r.code && r.validUntil && r.createdAt > closed)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  return dates[0]?.validUntil ?? null;
}

export type OpenExchangeMessageKind = "audio" | "novo_pedido" | "muda_troca" | "confirmacao" | "status";

const hasMedia = (t: string, kinds: string) => new RegExp(`(?:📎\\s*|\\[)\\s*(?:${kinds})\\b`, "i").test(t);
const stripMedia = (t: string) => t.replace(/(?:📎\s*|\[)\s*(?:áudio|audio|imagem|image|documento|document|vídeo|video|figurinha|sticker)\b\]?/gi, " ");

/** Classifica a mensagem de quem JÁ TEM troca/devolução em andamento; nunca resulta em link novo. */
export function openExchangeMessageKind(text: string): OpenExchangeMessageKind {
  if (hasMedia(text, "áudio|audio") || /🎤/.test(text)) return "audio";
  const t = fold(stripMedia(text)).replace(/\s+/g, " ").trim();
  if (/\b(outro pedido|outra compra|outro (tenis|produto|sapato|calcado|par)|outra (sandalia|bota|sapatilha)|tambem (quero|queria|preciso|gostaria)|mais (um|uma) (troca|devolucao|par|tenis|produto))\b/.test(t)
      && /\b(troc\w*|devol\w*)\b/.test(t)) return "novo_pedido";
  if (/\b(mudar|mudanca|alterar|altera|corrigir|trocar (de|o|a|por|para|pra)|outro (numero|tamanho|modelo)|outra (cor|numeracao)|numero|numeracao|tamanho|tam|cor|modelo|diferenca|valor|preco|pagar|acertar|errad[oa]s?|veio (outro|outra|diferente)|engan\w+|pode ser|prefiro|queria (o|a|um|uma)|quero (o|a|um|uma|outro|outra)|cancelar|cancela|desist\w+|3[3-9]|4[0-4])\b/.test(t)) return "muda_troca";
  // Só cumprimento: responde a situação da troca (código/etapa), nunca link.
  if (/^(oi+e?|ola|opa|bom dia|boa tarde|boa noite|tudo bem|td bem|[!.,\s])+$/.test(t)) return "status";
  if (!t || (reportsAlreadyPosted(text) && !/\?/.test(text))) return "confirmacao";
  const asks = /\?/.test(text) || /\b(quero|queria|gostaria|preciso|pode|podem|posso|consegue|conseguem|consigo|ajuda|ajudar|favor|cade|quando|como|onde|qual|quais|manda|mandar|envia|enviar|reenvia|reenviar|troca|trocar|devolucao|devolver|estorno|reembolso|codigo|validade|prazo|vale|nao recebi|nao chegou|nao consegui|nao encontrei|nao achei|nao aceit\w+|recus\w+)\b/.test(t);
  return asks ? "status" : "confirmacao";
}

export const OPEN_EXCHANGE_ACK_MARK = "Anotado";
export const openExchangeAckText = (nome: string | null) => `Anotado${nome ? `, ${nome}` : ""}! 😊`;
/** Etapa da troca em palavras, para o resumo da equipe. */
export function exchangeStageLabel(ex: SupportActiveExchange): string {
  return isConcludedStatus(ex.status) ? (ex.replacementShippedAt ? "concluída, par novo enviado" : "concluída")
    : isReceivedStatus(ex.status) ? "pacote na loja / em conferência"
    : isPostedStatus(ex.status, ex.postedAt) ? "postada, a caminho da loja"
    : ex.code ? "código emitido, ainda não postado" : "aberta";
}
