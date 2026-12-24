CREATE OR REPLACE FUNCTION public.support_agency_text_match(p text)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path TO 'public' AS $$
  SELECT t ~ '\mcontrato\M.{0,40}\m(suspens|bloquead|cancelad)'
      OR t ~ '\msuspens\w*.{0,25}\m(contrato|correio)'
      OR ( NOT pay AND (
             t ~ '\m(cartao|conta)\M.{0,40}\msuspens'
          OR t ~ '\msuspens\w*.{0,25}\mcartao'
          OR t ~ '\mcodigo\M.{0,80}\m(cancelad|invalid|recusad|rejeitad|suspens)'
          OR t ~ '\mcodigo\M.{0,30}\m(nao|n) (foi |e |esta |ta |esta sendo |ta sendo )?(aceit|pass|funcion|reconhec|valid)'
          OR t ~ '\m(nao|n) (\w+ )?(aceit\w*|reconhec\w*) (o |esse |este |meu |meus |os |nosso )?(codigo|qr ?code)'
          OR t ~ '\m(recus\w*|rejeit\w*) (o |esse |este |meu |os )?(codigo|qr ?code)' ) )
      OR ( t ~ '\m(nao|n) (consigo|consegui|conseguimos|estou conseguindo|to conseguindo|tou conseguindo|deixaram|deixam|deixou) (\w+ )?postar'
           AND t !~ '\m(instagram|insta|story|stories|feed|reels?)\M' )
      OR ( t ~ '\m(estou|to|tou|estamos|vim|fui|cheguei|aqui) (aqui |ate )?(no|nos|na|nas|ao|aos|a|em|n[oa] agencia d[oe]s?) (correio\w*|agencia)'
           AND t ~ '\m(codigo|postar|postagem|qr ?code|etiqueta|reversa)'
           AND t ~ '\m(nao|recus\w*|rejeit\w*|suspens\w*|cancel\w*|invalid\w*|erro|errad\w*|problema|bloque\w*|negad\w*|negou)\M' )
  FROM (SELECT t, t ~ '\m(pix|cupom|desconto|pagamento|pagar|boleto|copia e cola|credito|debito|fatura|parcel\w*|instagram|login|senha)\M' AS pay
          FROM (SELECT public.support_normalize_text(p) t) x) y
$$;