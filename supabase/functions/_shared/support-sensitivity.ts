// Classificação determinística (regra do dono): só ameaça jurídica, contestação no cartão, agressão ou indenização é "sensível".
const normal = (v: string) => (v || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

export function isSensitiveText(text: string): boolean {
  const s = normal(text);
  return /\b(procon|advogad\w*|reclame ?aqui|processo judicial|processar|vou processar|justica|juizado|pequenas causas|acao judicial|consumidor\.gov)/.test(s)
    || /\b(chargeback|contestar|contestacao|contestei|estornar no cartao|cancelar no cartao|abrir disputa)\b/.test(s)
    || /\b(indeniza\w*|danos? morais?|ressarcimento por danos)/.test(s)
    || /\b(porra|caralho|merda|vagabund\w*|ladr(ao|oes|a|as)|golpist\w*|safad\w*|filh[oa] da puta|fdp|pqp|vsf|vai se f\w*|lixo de loja|bando de)\b/.test(s);
}

export function mentionsDefect(text: string): boolean {
  return /\b(defeito\w*|avaria\w*|danificad\w*|quebrad\w*|descol\w*|rasgad\w*|furad\w*|soltando|soltou|manchad\w*|desfiad\w*)/.test(normal(text));
}

export function correiosRefusedCode(text: string): boolean {
  const s = normal(text);
  if (!/\b(correio\w*|agencia|postar|postagem|reversa|codigo|qr ?code|etiqueta)\b/.test(s)) return false;
  return /\b(recus\w*|nao aceit\w*|suspens\w*|nao pag\w*|codigo (esta |ta )?(errad\w*|invalid\w*)|errad\w*|invalid\w*|nao reconhec\w*|pendencia|bloquead\w*|nao consegui postar|nao (esta|estava|ta|era) corret\w*|incorret\w*|nao (deu|da) certo|nao funcion\w*)/.test(s);
}

export function hasDefectPhoto(texts: string[]): boolean {
  return texts.some((t) => /\[(imagem|foto|image|video)|\b(segue (a )?foto|mandei (a )?foto|enviei (a )?foto)/i.test(t || ""));
}
