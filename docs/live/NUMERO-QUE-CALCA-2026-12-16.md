# Campo "número que calça" (16/12/2026)

Decisão do Matthews ("ok, concordo"). Migração 0431; SQL em `sql/numero_que_calca.sql`.

## Ficha da cliente
- O número continua em `customers_unified.shoe_size` (já existia, 818 fichas preenchidas). Entraram `shoe_size_source` (`cliente`, `equipe`, `inferido`; vazio = número antigo sem origem) e `shoe_size_updated_at`.
- Faixa aceita: **17 a 46**, número inteiro. Base: o estoque com saldo hoje vai de 17 a 45 (adulto de 33 a 45; infantil de 17 a 32).
- Equipe edita em PDV › Clientes › editar ("Número que calça"). Só quando o número muda a origem vira "equipe"; a tela mostra a origem e a data. Números antigos fora do padrão continuam salvos enquanto ninguém mexer neles.
- Não mexido: os outros lugares que já gravavam o número (formulário de cliente na venda do PDV, assistente do WhatsApp) continuam gravando sem origem.

## Cadastro da live
- Chave por evento `events.self_service_ask_shoe_size`, **desligada em todos**. Liga em Evento › Configurar › "Perguntar o número que calça" (depois de publicar).
- Ligada: aparece "Qual número você calça? (opcional)" depois do e-mail. Em branco ou fora da faixa não mostra erro e não impede nada; o número só segue junto quando é válido.
- Servidor (`live-selfservice`, ação de cadastro): grava pela função `selfservice_save_shoe_size` depois de salvar o endereço, como "informado pela cliente". Não sobrescreve número da equipe, não regrava número igual, e uma falha na gravação não derruba o cadastro.
- Não muda: mensagem pronta com o código, vínculo do pedido, confirmação por código, link do carrinho, fila. Funciona junto com `self_service_hide_order_on_registration`.

## Provas
- `src/lib/customers/__tests__/shoeSize.test.ts` (faixa, origem da equipe, texto da origem).
- `src/test/selfServiceOrderChoiceEndpoint.test.ts`: chave desligada = respostas idênticas e nada gravado mesmo com número enviado; ligada = grava o válido, ignora inválido, falha na gravação não impede; a confirmação por código não lê a chave.
- `src/test/selfServiceHideOrderPage.test.tsx`: sem a chave a pergunta não aparece; com a chave, em branco confirma normalmente; junto com a tela sem produtos.
- `sql/numero_que_calca_PROVA.sql` (banco, dados fictícios desfeitos): 7 grupos.

## Estimativa pelas compras — primeira proposta (substituída; ver "Carga da estimativa" abaixo)
Consulta: `sql/estimar_numero_que_calca.sql`. Leitura de 16/12, vendas pagas dos últimos 24 meses:

| Grupo | Clientes |
| --- | --- |
| Com compra paga com numeração | 6.038 |
| Só 1 par adulto (fica de fora: pode ser presente) | 3.620 |
| 2 ou mais pares adultos | 2.337 |
| **Predominância clara (regra proposta)** | **1.494** |
| … dessas, sem número na ficha (seriam preenchidas) | 1.295 |
| … com número na ficha igual ao estimado | 155 |
| … com número na ficha diferente (não seriam alteradas) | 44 |
| 2+ pares sem predominância (ficam de fora) | 843 |
| Só numeração infantil (ficam de fora) | 81 |

Regra proposta: só numeração adulta 33 a 46; pelo menos 2 pares; o número mais comprado com 2 ou mais pares e 60% ou mais dos pares, sem empate e com no máximo 3 numerações diferentes; grava como "inferido" e nunca por cima de número informado pela cliente ou pela equipe. 1.078 itens vendidos não têm cliente vinculado e não entram.

## Carga da estimativa — gravada em 16/12/2026 (ok do Matthews)
Palavras dele: "Clientes que compraram somente 1 par devem sim ter o tamanho cadastrado desse par no cadastro dela. Até porque se ela disser que é outro tamanho, a equipe pode gerar pra ela outra lista de produtos naquele tamanho manualmente. O importante é ativar o cliente com o disparo."

**Regra** (função `shoe_size_estimate_from_purchases`, migrações 0434/0435; SQL em `sql/numero_que_calca_estimativa.sql`):
- Pares que ficaram com a cliente nos últimos 24 meses, vendas pagas/concluídas e não canceladas, só numeração adulta 33 a 46 (um número só; "37/38" e infantil ficam de fora).
- 1 par só → o número desse par. 2 ou mais → o mais comprado. Empate → o da compra mais recente.
- Empate em que os números empatados têm a mesma data (mesma compra) **não é decidido**: a ficha fica sem número.
- Troca/devolução (registro não cancelado em `trocas_devolucoes`): o par devolvido sai da conta quando a venda original ainda conta; o par de reposição entra com a data da troca; a venda-espelho da reposição não conta em dobro. Venda original cancelada por troca/devolução já não entrava. As 119 trocas antigas do PDV (`pos_exchanges`) não têm ligação com a venda original: ali o par devolvido não pôde ser descontado; a venda de reposição conta normalmente.
- Venda ligada a ficha mesclada conta para a ficha que ficou.

**Gravação** (função `shoe_size_fill_from_purchases`, só servidor): só ficha sem número e sem origem; origem `inferido` (na tela: "Estimado pelas compras") e data. Nunca por cima de número antigo, da cliente ou da equipe. 10 lotes de até 500, sem live nem disparo no ar.

| Grupo | Fichas preenchidas |
| --- | --- |
| 1 par só | 3.305 |
| 2 ou mais, com um número mais comprado | 1.376 |
| 2 ou mais, decidido pela compra mais recente | 297 |
| **Total** | **4.978** |

Por número: 33 = 21 · 34 = 326 · 35 = 719 · 36 = 1.165 · 37 = 1.142 · 38 = 800 · 39 = 488 · 40 = 160 · 41 = 72 · 42 = 53 · 43 = 29 · 44 = 3.

Não alteradas: 277 sem número com empate sem desempate; 386 que já tinham o mesmo número; 272 com número diferente do estimado. Depois da carga: 5.796 fichas com número (4.978 estimadas + 818 antigas); 55.773 fichas ativas seguem sem número, quase todas por não terem compra paga com numeração adulta nos últimos 24 meses.

Efeito colateral: a data de "última alteração" dessas 4.978 fichas mudou para 16/12.

**Backup:** `_backup_shoe_size_estimate_fill` (ficha, número, grupo, rótulo `carga_2026-12-16`), só servidor.
**Desfazer:** `backup/numero_que_calca_estimativa_DESFAZER.sql` — limpa só o que a carga gravou e ninguém alterou depois.
**Provas:** `sql/numero_que_calca_estimativa_PROVA.sql` (migração 0436, 11 grupos, dados fictícios desfeitos).

## Rotina semanal — agendada em 16/12/2026 (ok do Matthews: "Sim, faça isso por favor")
- Agendamento `shoe-size-estimate-weekly`: **domingo às 03:55 de Brasília** (06:55 UTC), uma execução por semana. Fica 7 minutos depois da fotografia das ofertas (03:48), 18 depois do recálculo de classificação (03:37) e longe do `wa-conv-reconcile-nightly` (01:15 de Brasília).
- Chama a rotina `shoe_size_fill_weekly_run()` (migrações 0437/0438), que usa a mesma regra da carga (`shoe_size_fill_from_purchases`): só ficha **sem número**, origem "estimado"; 1 par = esse número; 2 ou mais = o mais comprado; empate = compra mais recente; empate no mesmo dia = não preenche. Quem já tem número não é recalculado.
- Lotes de 200 fichas, gravando lote a lote com 1 segundo de pausa, no máximo 15 lotes por execução (3.000 fichas; o resto fica para a semana seguinte).
- Antes de cada lote confere: disparo saindo, envio em massa da live na fila/rodando ou recálculo de classificação em execução → para e fica para o domingo seguinte (nada se perde, a rotina é cumulativa).
- Cada execução guarda o que gravou em `_backup_shoe_size_estimate_fill` com o rótulo `rotina_AAAA-MM-DD`.
- Prova: executada uma vez em 16/12 às 13:57 (sem live nem disparo): preencheu 3 fichas que ganharam compra depois da carga (rótulo `rotina_2026-12-16`), trava liberada no fim. Total estimado: 4.981.
- Desfazer: `backup/numero_que_calca_estimativa_DESFAZER.sql` (bloco da rotina: desagendar; limpar o que uma execução gravou trocando o rótulo).

## Desfazer
`sql/numero_que_calca_DESFAZER.sql` (desligar a chave) + reverter o commit e publicar de novo a função.
