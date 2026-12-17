# Fase 2 do "Sem reposição": o par é de quem pagar primeiro

Só plano. Nada de código nem banco foi alterado. As 8 regras do dono ficam como estão.

## O que conferi hoje (leitura)

- Nenhum produto está marcado "Sem reposição" agora; a regra nasce sem efeito.
- Todo caminho que deixa o pedido pago termina gravando o pedido como pago (`is_paid` / `paid_externally`): confirmações do Mercado Pago (aviso e verificação), Appmax, Pagar.me, AustPay, PayPal, Yampi, pagamento dividido, botão PAGO, "Pago por fora", retirada na loja, pagamento na entrega recebido na Expedição. Vindi não tem função própria no projeto.
- Já existem 9 gatilhos no pedido que disparam nessa virada (PDV, cashback, follow-up, overlay, oferta por numeração). A oferta por numeração já faz algo muito parecido: trava por produto, marca "pago após lote esgotado", segura fora da Expedição e nunca derruba o pagamento.
- Conta de pares: o pedido pago da live NÃO entra na conta na hora. Ele só passa a contar quando vira venda no PDV (aí o estoque da loja baixa). Nos últimos 30 dias essa espera foi de 2 s na mediana e 45 s nos 5% piores (1.178 pedidos). Nesse intervalo o painel ainda mostra o par.
- Pix com valor fixo gerado antes: nos últimos 60 dias, 602 de 602 cobranças registradas eram Pix do Mercado Pago. Cartão é cobrado na hora, com o carrinho do momento.
- No máximo 54 carrinhos abertos numa mesma live.

## Onde a regra entra (ponto único)

Um gatilho no banco, na virada do pedido para pago, igual à fase 1. Usa a mesma definição de "pago" que já manda o pedido para o PDV, para os dois concordarem. Nenhuma função de pagamento é alterada.

```text
pedido vira pago
   |
   +- live sem produto "Sem reposição"? -> sai na hora (1 leitura pequena)
   +- pedido sem item marcado?           -> sai
   |
   +- trava por variação (modelo/cor/número), em ordem fixa
   +- conta pares que sobram
   |     sobra >= quantidade paga -> segue
   |     sobra <  quantidade paga -> marca "PAGO SEM PAR" (aviso ao dono)
   +- par zerou? tira o item dos outros carrinhos abertos da live
   +- carrinho com Pix já gerado -> fila de cancelamento do Pix
   |
   qualquer erro aqui -> pagamento confirma do mesmo jeito + aviso
```

## Conta de pares (sem contar duas vezes)

Pares que sobram = conta atual do painel (estoque da loja da live, menos o que está parado na Expedição antes do balanço) menos os pares de pedidos pagos da live que ainda não viraram venda no PDV.

- Antes de virar venda: conta pelo pedido. Depois: conta pelo estoque, e o pedido deixa de ser descontado (critério: existe venda ligada ao pedido, índice já existe).
- Pedido pago e segurado (pago sem par, oferta esgotada) continua descontado pelo pedido.
- Pedido cancelado ou estornado deixa de descontar; venda cancelada devolve o estoque. O par volta sozinho para a live; o item não volta para nenhum carrinho.
- O painel da apresentadora passa a usar essa mesma conta, então o número cai no segundo do pagamento.

## Dois pagamentos ao mesmo tempo

Trava curta por variação, só para pedidos com item marcado, dura o tempo de gravar o pagamento (milissegundos). O segundo espera o primeiro, enxerga o par já levado e vira "pago sem par". Nada é estornado. Várias variações são travadas em ordem fixa para não haver impasse. Cartão em análise não trava nem desconta nada.

## Pix já gerado

- Mercado Pago: reaproveitar o cancelador que já existe para a oferta por numeração (cancela no provedor, tenta de novo em 45 s e 90 s, sem rotina de minuto, e só diz "cancelado" com confirmação do provedor). Entra uma origem nova na mesma fila.
- Pix do AustPay e do Pagar.me, e partes de pagamento dividido: a etapa 0 confere se dá para cancelar. Se não der, vale a rede de segurança abaixo.
- Rede de segurança para todos: se chegar pagamento de uma cobrança feita com o item que já saiu (ou com valor maior que o carrinho atual), o pedido é marcado "pagou o valor antigo" e vira aviso ao dono.
- Link do carrinho continua o mesmo; ele mostra o total novo.

## O que não pode quebrar

- Follow-ups, link do carrinho e aviso de carrinho no Instagram: tirar item muda o carrinho, e isso hoje aciona essas rotinas. A remoção leva uma marca interna para não gerar mensagem nenhuma para a cliente. Conferir na etapa 0.
- Cadastro e sorteio dos 5 min: não mudam; carrinho não é cancelado pela regra.
- Cashback e frete da live: recalculam com o carrinho menor pelas regras atuais.
- Cross-sell: item de cross-sell marcado segue a mesma regra.
- Oferta por numeração: continua com a regra própria; se o mesmo par estiver nas duas, vale a mais restritiva e o aviso aparece uma vez só.
- Unificação: carrinho já unido a outro é ignorado; a remoção age no carrinho principal.
- Pagamentos para conferir: os avisos novos entram na mesma tela.
- PDV, Expedição e baixa na Pérola: sem mudança, exceto o pedido "pago sem par" (decisão 3).
- Produto não marcado: nenhuma mudança.

## Avisos

- Cartão do pedido e linha do evento: selo vermelho "Par vendido para outra cliente", com item, hora e quem pagou. Qualquer funcionária marca "Ciente".
- Pago sem par / pagou valor antigo: faixa vermelha fixa no topo de Eventos e do PDV para todos, com "avise o Matthews"; para admin, botões "Já devolvi" e "O par existe, liberar". Só admin fecha. Também aparece em Admin > Pagamentos para conferir.
- Painel da apresentadora: só o número cai para 0 com cadeado. Sem pop-up, como é a regra da tela.
- Sem consulta repetida: os avisos viajam no próprio pedido, que o quadro já recebe.

## Chave de emergência

Uma configuração com três posições: desligado, só avisar, completo. Nasce em desligado. Trocar vale no pagamento seguinte, sem publicar. Em desligado a fase 1 continua igual.

## Etapas

| # | O que entra | Risco | Loja fechada? |
|---|---|---|---|
| 0 | Conferências só de leitura (lista abaixo) | nenhum | não |
| 1 | Conta nova, marcação no pedido e gatilho, tudo em "desligado"; testes em banco de teste | baixo | sim, para criar o gatilho |
| 2 | Posição "só avisar": registra o que seria removido, não remove | baixo | não |
| 3 | Telas: selos, faixa, painel usando a conta nova; publicar | baixo | não |
| 4 | Posição "completo": remoção do item e aviso de pago sem par / valor antigo | médio | sim, sem live |
| 5 | Cancelamento do Pix antigo no Mercado Pago | médio/alto | sim, sem live |
| 6 | Regras e memória atualizadas | nenhum | não |

Cada etapa é conferida antes da próxima. Etapa 2 roda pelo menos uma live inteira.

## Testes

Banco de teste (junto dos testes da fase 1): 1 par e 3 carrinhos; 2 pares e 5 carrinhos (só cai no 2º); carrinho com outros itens; carrinho que fica vazio; dois pagamentos juntos; cartão em análise; cada forma de ficar pago; item com exceção; estorno e cancelamento devolvendo o par; pago antes e depois de virar venda (sem contar duas vezes); erro forçado na remoção (pagamento confirma); live sem produto marcado (sai cedo); chave nas três posições; produto não marcado igual a hoje.
Tela: selo, "Ciente", faixa do admin, painel, total novo no link do carrinho. Nenhum pagamento real nos testes.

## Detalhes técnicos

- Gatilho BEFORE na virada para pago (marca o próprio pedido) e AFTER (remove dos outros), com `EXCEPTION WHEN OTHERS` gravando o erro no pedido; `pg_advisory_xact_lock` por evento+variação.
- Sem tabela nova: coluna jsonb no pedido para os avisos e a marca de "segurado", no padrão de `size_offer_hold`; fila de Pix reaproveita `campanha_oferta_pix_cancelamentos` com origem.
- Resolução de variação reaproveita a da fase 1; busca dos outros carrinhos usa o índice por evento.
- Etapa 0 confere: mensagens disparadas por mudança de itens; conteúdo guardado da cobrança Pix; devolução de estoque ao cancelar venda; cancelamento de Pix no AustPay/Pagar.me; retirada em outra loja (baixa em estoque diferente do contado); venda "a pagar na retirada" e baixa de estoque.

## Decisões que faltam (com minha recomendação)

1. Carrinho que fica vazio: deixar aberto, vazio, com o selo vermelho, para a equipe oferecer outro número. Recomendo isso; cancelar faria a cliente perder o prêmio/sorteio.
2. Item com "Exceção de estoque":
   - a) nunca sai sozinho (recomendo). Risco: se a equipe errou, duas pagam e vira aviso de devolução para você.
   - b) sai como os outros. Risco: o sistema desfaz o que a funcionária conferiu na mão e a venda se perde.
   - c) sai só se a exceção for de outro dia. Mais difícil de explicar para a equipe.
3. Pedido "pago sem par": segurar fora da Expedição até você decidir (recomendo), ou deixar seguir e só avisar.
4. Pagar na entrega e retirada ainda não paga: contam como par levado quando liberados para a Expedição? Recomendo que sim, porque o par sai da prateleira.
5. Carrinho pede 2 e sobra 1: baixar para 1 em vez de tirar tudo. Recomendo.
6. Aviso extra no seu WhatsApp quando houver "pago sem par". Recomendo, só nesse caso.
7. "Ciente" no selo do cartão: qualquer funcionária. Recomendo.
