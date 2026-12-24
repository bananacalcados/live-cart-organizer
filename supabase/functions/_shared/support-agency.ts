// Cliente na agência com o código da reversa recusado: regra de texto simples (espelho de public.support_agency_text_match).
// A IA não sabe a situação do contrato/cartão dos Correios, então nunca afirma que está ativo: avisa uma vez e a equipe assume.
export const AGENCY_WAIT_TEXT = "Já chamei a equipe agora 🙏 Não sai daí, em poucos minutos a gente te responde aqui.";

const normal = (text: string) => String(text || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\s+/g, " ");

const PAY = /\b(pix|cupom|desconto|pagamento|pagar|boleto|copia e cola|credito|debito|fatura|parcel\w*|instagram|login|senha)\b/;

export function agencyRefusalText(text: string): boolean {
  const t = normal(text);
  if (/\bcontrato\b.{0,40}\b(suspens|bloquead|cancelad)/.test(t) || /\bsuspens\w*.{0,25}\b(contrato|correio)/.test(t)) return true;
  if (!PAY.test(t) && (
    /\b(cartao|conta)\b.{0,40}\bsuspens/.test(t)
    || /\bsuspens\w*.{0,25}\bcartao/.test(t)
    || /\bcodigo\b.{0,80}\b(cancelad|invalid|recusad|rejeitad|suspens)/.test(t)
    || /\bcodigo\b.{0,30}\b(nao|n) (foi |e |esta |ta |esta sendo |ta sendo )?(aceit|pass|funcion|reconhec|valid)/.test(t)
    || /\b(nao|n) (\w+ )?(aceit\w*|reconhec\w*) (o |esse |este |meu |meus |os |nosso )?(codigo|qr ?code)/.test(t)
    || /\b(recus\w*|rejeit\w*) (o |esse |este |meu |os )?(codigo|qr ?code)/.test(t))) return true;
  if (/\b(nao|n) (consigo|consegui|conseguimos|estou conseguindo|to conseguindo|tou conseguindo|deixaram|deixam|deixou) (\w+ )?postar/.test(t)
    && !/\b(instagram|insta|story|stories|feed|reels?)\b/.test(t)) return true;
  return /\b(estou|to|tou|estamos|vim|fui|cheguei|aqui) (aqui |ate )?(no|nos|na|nas|ao|aos|a|em|n[oa] agencia d[oe]s?) (correio\w*|agencia)/.test(t)
    && /\b(codigo|postar|postagem|qr ?code|etiqueta|reversa)/.test(t)
    && /\b(nao|recus\w*|rejeit\w*|suspens\w*|cancel\w*|invalid\w*|erro|errad\w*|problema|bloque\w*|negad\w*|negou)\b/.test(t);
}

/** Frases que a IA está proibida de dizer: ela não tem como saber a situação do contrato. */
export function forbiddenContractClaim(text: string): boolean {
  const t = normal(text);
  return /\b(contrato|cartao)\b.{0,40}\b(esta |segue |continua |ta )?(ativo|regular|normal|em dia)\b/.test(t)
    || /\bsem (nenhuma )?(suspensao|pendencia)/.test(t)
    || /\bdo nosso lado (esta|ta) tudo (certo|ok|normal)/.test(t);
}
