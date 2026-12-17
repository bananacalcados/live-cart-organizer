# Cashback não é usado em produto promocional (17/12/2026)

Decisão do Matthews: **ganhar** cashback comprando promoção pode; **usar** cashback para pagar item que já está em promoção não pode, em qualquer link/cobrança gerado pelo ERP. Carrinho misto: vale só nos itens fora de promoção.

## Chave
`app_settings.cashback_promo_block_enabled` — **ausente = desligada** (estado atual). Liga com valor `true` ou `{"enabled": true}`; desliga apagando a linha ou gravando `false`. Com ela desligada nenhum pedido muda de valor.

## Parte A — levantamento (só leitura, últimos 60 dias)
- Pedidos pagos com cashback: 299, R$ 9.311,19. Com algum item em promoção: 6 (R$ 181,40). Com a regra nova, 5 teriam o cashback reduzido, corte total de R$ 168,40 (4 eram carrinho só de promoção: R$ 117,40).
- PDV (venda por link/WhatsApp): 19 vendas pagas com cashback, R$ 714,50 — não dá para medir, o item do PDV não tem marca de promoção.
- Achado à parte (não corrigido): 31 pedidos pagos consumiram um cashback (R$ 1.040,24 no total) **sem nenhum desconto no pedido**. O pedido criado pelo código da live reserva o cashback da cliente, mas não abate o valor; quando paga, o cashback é dado como usado. Outros 21 têm desconto gravado sem o valor do cashback preenchido.

### Onde o cashback é USADO (vira desconto)
| Ponto | Como é hoje |
|---|---|
| Pedido pelo código da live / Novo Pedido (`compute_live_order_conditions`) | Qualquer item em promoção no carrinho bloqueia o cashback do pedido inteiro; sem promoção, só reserva o cashback (não abate valor — ver achado). |
| Ficha da live, botão "Abater" (`OrderCashbackBox`) | Sem nenhuma checagem de promoção. É por aqui que saíram os casos da Parte A. |
| Catálogo pós-pagamento (`live-catalog`) e vitrine (`live-catalog-public`) | Já excluíam itens marcados `promo`. |
| PDV — link pelo WhatsApp (`set_sale_cashback`) e balcão (`pos-validate-coupon`) | Sem checagem; item sem marca de promoção. |
| Loja online externa (`cashback-external`) | Só valida/baixa o cupom; o carrinho não passa pelo ERP. |
Carrinho da live, checkout público, link de pagamento, pagamento dividido e área de membros **não calculam** cashback: cobram o desconto já gravado no pedido.

Frete: o cashback nunca paga frete (abate só produtos) — continua assim.

### Onde é GERADO
Autoatendimento da live (`selfservice_grant_cashback`, 10%/5%), confirmação de pagamento da live (`livete-payment-confirmation`), venda do PDV (`automation-trigger-pos-sale`), indicação/avaliação (dobra). Nada disso mudou, fora a oferta por tamanho (abaixo).

### O que marca "item em promoção" no pedido
Não existia marca única. Passa a valer (SQL `cashback_item_promocional`, espelho em `_shared/cashback-eligible.ts`): `promo` (catálogo, vitrine, oferta por tamanho), `promotion`/`promotion_id`/`discounted` (promoção do evento, progressiva, oferta da apresentação), `size_offer` ativa, ou preço atual abaixo do preço cheio gravado (`basePrice`).

### `blocks_cashback`
Confirmado: o campo das promoções da live não decide nada. É copiado para o item no cálculo e ninguém lê. O que bloqueia no pedido pelo código é "tem item em promoção", com ou sem o campo marcado.

## Parte B — o que foi construído
- Migração 0453: funções `cashback_item_promocional`, `cashback_base_elegivel` (soma dos itens fora de promoção), `cashback_uso_permitido` (mínimo vale sobre a base; nunca passa dela), `cashback_regra_promocao_ativa`, `cashback_uso_no_pedido` (tela da equipe) e o gatilho `trg_orders_cashback_promocao` em `orders`.
- O gatilho só roda em pedido **com cashback, não pago e não cancelado**; com a chave desligada devolve a linha como veio. Ligada: reduz o cashback ao permitido, tira a diferença do desconto e solta o cashback (volta a ficar guardado) quando nada pode ser usado. Como todos os caminhos de cobrança leem o desconto do pedido, tela e cobrança batem. Falha interna nunca impede gravar o pedido.
- Ficha da live: com a chave ligada mostra a base e o aviso; o valor final é o que o servidor gravou.
- Catálogo/vitrine: com a chave ligada usam a marca única; desligada, a conta antiga. O catálogo mostra à cliente: "Seu cashback não vale para produtos em promoção. Ele continua guardado para a próxima compra." (só em carrinho do catálogo só com promoção).
- Ofertas por tamanho (independem da chave geral; chaves do evento seguem desligadas): item de oferta não aceita uso de cashback em nenhuma faixa (`campanha_oferta_desconto_base` separa cashback de cupom/prêmio; `campanha_oferta_cobranca_check` acerta antes da cobrança) e passa a gerar cashback (`campanha_oferta_cashback_base` devolve o valor pago). "Pago após lote esgotado" continua segurado. Pix e cupom/prêmio como ontem. Tela: "Acumula descontos (cupom e prêmio)".

## Não coberto / decisões abertas
- PDV (link pelo WhatsApp e balcão): sem marca de promoção no item; precisa o Matthews dizer o que é promoção no PDV.
- Pedido pelo código da live em carrinho misto: continua bloqueando o cashback inteiro (mais rígido que a regra); a equipe pode abater pela ficha.
- Pedidos em aberto com cashback (9 hoje) só são acertados quando forem gravados de novo depois de ligar a chave.
- Pix já gerado antes de o cashback sair fica com o valor antigo (área congelada; mesma situação de qualquer carrinho alterado depois do Pix).
- Cupom e prêmio em item promocional comum: sem regra (ele ainda não falou).
- Achado dos 31 cashbacks consumidos sem desconto: decisão dele.

## Provas
- `bunx vitest run src/test/cashbackEligible.test.ts src/test/liveCatalogCashback.test.ts src/test/sizeCampaign.test.ts` (verdes).
- `bash src/test/runLiveShownReappear.sh cashbackPromo.database.sql` (banco descartável): chave desligada idêntico; ligada: só promoção, misto, outro desconto preservado, mínimo, pedido pago intocado; ofertas por tamanho.
- Produção (só leitura, após aplicar): chave ausente, gatilho ativo, 0 pedidos gravados desde a mudança, 0 eventos com oferta ligada. Sem cobrança, Pix ou mensagem real.
- Revisão independente de ontem (tela Campanha por tamanho, reserva de par): 0 achados, 3 perguntas já relatadas.
