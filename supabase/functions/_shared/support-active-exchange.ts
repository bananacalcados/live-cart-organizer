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
};

const fold = (s: string) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();

/** Cliente avisando que já postou/enviou o produto nos Correios. */
export function reportsAlreadyPosted(text: string): boolean {
  const t = fold(text);
  if (!t) return false;
  if (/\b(nao|ainda nao|vou|posso|consigo|preciso|quero)\b.{0,20}\b(postar|postei|enviar|enviei|mandar|mandei)\b/.test(t)) return false;
  return /\b(ja postei|acabei de postar|postei (hoje|ontem|agora|o |a |no |nos )|tenis postado|produto postado|pedido postado|ja enviei|acabei de enviar|enviei (hoje|ontem|agora|o |a |no |nos |pra voces|para voces)|mandei (hoje|ontem|agora|no |nos )?correio|levei (no|nos|ao|aos) correio|despachei|comprovante de postagem)\b/.test(t)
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
    return {
      reason: "troca_em_andamento_concluida",
      text: `${n}conferi aqui e sua ${ex.tipo === "devolucao" ? "devolução" : "troca"} já consta como concluída no sistema 😊 Precisa de alguma outra ajuda?`,
    };
  }
  if (isReceivedStatus(ex.status)) {
    return {
      reason: "troca_em_andamento_recebida",
      text: `${n}conferi aqui e seu pacote já chegou na loja e está em conferência 😊 Assim que finalizar, ${nextStep}, tá bom?`,
    };
  }
  if (reportsAlreadyPosted(curText)) {
    const transit = isPostedStatus(ex.status, ex.postedAt)
      ? "conferi aqui e sua postagem já consta em trânsito pra loja 😊"
      : "obrigada por avisar! Anotei aqui que você já postou 😊 O rastreio dos Correios atualiza automaticamente.";
    return {
      reason: "troca_em_andamento_postada",
      text: `${n}${transit} Assim que o pacote chegar na loja e passar pela conferência, ${nextStep}, tá bom?`,
    };
  }
  if (isPostedStatus(ex.status, ex.postedAt)) {
    return {
      reason: "troca_em_andamento_em_transito",
      text: `${n}conferi aqui e sua postagem já consta em trânsito pra loja 😊 Assim que chegar e passar pela conferência, ${nextStep}, tá bom?`,
    };
  }
  // Aguardando postagem com código
  if (ex.code) {
    const today = supportTodaySaoPaulo(now);
    if (ex.validUntil && ex.validUntil.slice(0, 10) < today) {
      return {
        reason: "codigo_postagem_vencido_sem_reemissao",
        text: `${n}seu código de postagem venceu em ${reverseDateBR(ex.validUntil)} 😕 Pela política da loja, depois dos 7 dias corridos não é possível gerar um novo código, independente do motivo.`,
      };
    }
    const val = ex.validUntil ? ` e vale até *${reverseDateBR(ex.validUntil)}*` : "";
    return {
      reason: "troca_em_andamento_aguardando_postagem",
      text: `${n}tudo certo por aqui! Seu código de postagem é *${ex.code}*${val} 😊 Pode postar nos Correios até essa data; assim que chegar na loja e passar pela conferência, ${nextStep}.\n\n${REVERSE_CODE_WARNING}`,
    };
  }
  return {
    reason: "troca_em_andamento_aberta",
    text: `${n}conferi aqui e sua solicitação já está aberta no sistema 😊 Assim que o pacote chegar na loja e passar pela conferência, ${nextStep}, tá bom?`,
  };
}