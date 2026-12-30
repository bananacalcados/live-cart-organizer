# Live — aviso para trocar de produto, grade e cores por número (30/12/2026)

Pedido do Matthews. Feito com live no ar: no servidor só entrou o que fica parado até a tela nova ser publicada.

## O que a apresentadora passa a ver (depois de publicar)
- **Faixa "Ritmo da apresentação"** acima de "Produtos da live": modelo no ar, há quantos minutos, quantas cores já mostrou e quantos pedidos o modelo teve.
- **Relógio por modelo, não por cor.** Começa na primeira cor do modelo. Marcar outra cor do mesmo modelo não zera. Zera quando ela marca cor de outro modelo. "Parar apresentação" encerra a contagem.
- **Aviso flutuante no topo da tela** (fica à vista mesmo rolando os comentários):
  - sem nenhum pedido: amarelo aos 4 min ("Há 4 min no <modelo> sem pedido. Prepare a troca."), vermelho aos 6 min ("... Troque de produto.");
  - já teve pedido e parou: amarelo com 6 min desde o último pedido, vermelho com 10 min ("Último pedido do <modelo> foi há X min. Troque de produto.").
  - some sozinho quando chega pedido ou quando ela troca de modelo.
- **O que conta como pedido:** comentário com CÓDIGO de qualquer cor do modelo + NÚMERO (o mesmo que alimenta o "Por código"), ou pedido criado com item do modelo. Comentário comum não conta.
- **Grade ao marcar:** a faixa mostra os números com par da cor marcada. Com menos de 4 números: "Poucos números: só 35 e 39. Mostre só se pedirem." Não bloqueia marcar.
- **Botão "Cores no número":** ela toca no número e vê só as cores que têm par, com o código de cada cor. Dá para buscar outro modelo pelo código ou pelo nome.

## Sem chave por evento
Vale em toda live, sempre. Existe só a configuração GERAL de administrador (aba "Ritmo da apresentação" do evento → "Tempos dos avisos"): os quatro tempos, o limite de "poucos números", o som e um desligar de emergência. Ligado por padrão.

## Som
O painel da apresentadora já tinha um apito para recados, mas ele está **desligado em todo o sistema** porque vazava na live pelo OBS. Segui o mesmo padrão: o aviso de troca é só visual. Existe a opção "som curto e baixo no aviso vermelho" na configuração geral, **desligada por padrão**.

## Resumo no fim da live
Aba **"Ritmo da apresentação"** na tela do evento (só leitura, uma consulta ao abrir e no botão Atualizar): por modelo — tempo no ar, cores, pedidos, tempo até o 1º pedido, minutos depois do aviso vermelho; totais da live, com "em produto sem pedido"; e a lista de cada aviso mostrado (hora, modelo, se trocou e em quanto tempo).
- "Pedidos" do resumo = o maior entre comentários com código+número e carrinhos criados com o modelo (para não contar duas vezes o mesmo pedido).
- Só existe registro das lives feitas com a tela nova.

## Consultas
- Painel da apresentadora: **1 leitura ao abrir e 1 a cada marcação de cor** (`live_pace_sync`). Nenhuma consulta por tempo. O relógio é local (a cada 10 s, parado com a aba oculta) e usa os comentários e pedidos que o painel já recebe.
- 1 gravação leve por aviso mostrado. 1 leitura por busca em "Cores no número" (o modelo no ar não consulta).
- Marcando pela tela do evento (sem o painel da apresentadora aberto), a mesma leitura roda uma vez por marcação, para o resumo não ficar sem registro.

## Onde está
- Banco: migração `0536_live_pace_model_sessions` — tabela `live_model_sessions` e funções `live_pace_sync`, `live_pace_alert`, `live_model_lookup`, `live_pace_summary`. Sem gatilho: nada roda sozinho.
- Tela: `src/lib/livePace.ts`, `src/hooks/useLivePace.ts`, `src/components/events/LivePaceBanner.tsx`, `LivePaceSummary.tsx`; ligados em `PresenterDashboard`, `LiveShownProductsPanel` (só acrescenta) e `EventInnerDashboard`.
- Não mudou: criação de pedido, carrinho, cadastro, link do carrinho, overlay, sorteio e a marcação de produto.

## Testes
- Banco descartável: `nix shell nixpkgs#postgresql_16 -c bash src/test/runLiveShownReappear.sh livePace.database.sql`.
- Vitest: `src/test/livePace.test.tsx` (23) e `src/test/useLivePace.test.tsx` (8).
- Conferido com dados reais só em leitura: grade do modelo T279/T280.
- **Não testado:** o painel aberto no navegador durante uma live. Nenhum pedido ou comentário de teste foi criado.

## Para conferir na próxima live
1. A faixa aparece ao marcar a primeira cor, com o modelo certo.
2. Marcar outra cor do mesmo modelo: o tempo continua.
3. Sem pedido: amarelo aos 4 min, vermelho aos 6 min; chega comentário com código+número e o aviso some.
4. Os números com par da cor batem com o que está na prateleira.
5. "Cores no número" responde certo para dois ou três números.
6. Depois da live, a aba "Ritmo da apresentação" lista os modelos e os avisos.

## Limites conhecidos
- O comentário é reconhecido na tela pela mesma regra do servidor (letra + 3 dígitos e número de 33 a 44); um comentário que o servidor aceitaria por outro caminho pode não zerar o aviso na hora, mas o pedido criado zera.
- Números com par vêm do estoque da loja de onde a live vende; não descontam carrinho ainda não pago.

## Correção de 30/12 à noite (aprovada pelo Matthews)
Medido na live de 30/12: 25 carrinhos criados desde a primeira marcação e o painel mostrava 4, porque só contava pedido do modelo marcado e a marcação ficou errada ou vazia boa parte da live.

1. **Total = todos os pedidos da live**, separados em "do produto no ar" e "de outros produtos / sem produto marcado". A tabela ganhou a coluna "Fora da marcação" e uma linha para cada modelo que recebeu pedido sem ter sido marcado (tempo no ar "—", etiqueta "não foi marcado"). Um pedido = uma cliente pedindo um modelo: comentário e carrinho da mesma cliente contam uma vez. O cartão mostra também quantos carrinhos foram criados.
   - Na live de 30/12, com a regra nova: 34 pedidos (cliente + modelo), 9 do produto no ar e 25 de outros / sem marcação, 25 carrinhos.
2. **Tolerância de troca:** pedido do modelo que chega até 3 min depois de ela trocar ainda conta para o período anterior. Ajustável em "Tempos dos avisos" (`grace_after_switch`).
3. **Produto sem numeração** (bolsa, acessório, tamanho único — modelo sem nenhuma variação com número): comentário que virou pedido só com o CÓDIGO já vale. Calçado continua exigindo código + número.
4. **Aviso "marcação errada"** (faixa escura no topo do painel da apresentadora): com 2 ou mais pedidos em 3 min de um modelo que não é o marcado, ou 1 pedido sem nada marcado — "Estão pedindo o T233 (Samba Liso) e o marcado é Bolsa YSL. Marque o produto certo.", com o botão **Marcar T233 no ar** (mesma marcação manual do painel). Enquanto aparece, o amarelo/vermelho de "sem pedido" fica escondido. Some sozinho quando ela marca o certo ou quando os pedidos param. Fica registrado em "Avisos mostrados" como "Marcação errada", com o tempo até ela marcar o certo. Pedidos atrasados do modelo anterior (dentro da tolerância) não disparam o aviso.
5. **Item sem cadastro do ERP** casa pelo produto da Shopify (os 3 carrinhos do Samba "Importado 02" agora entram) e, quando o item trouxer o código da cor, também pelo código.
6. **Pedido das 15:38 "HB50664 Bolsa Yves Saint Laurent":** não era falha de casamento. Ele veio do comentário "B134", que é outro modelo (HB50664, códigos B134/B135/B136); o marcado era o BG50666 "Grande" (B140/B165/B166). Agora aparece em "de outros produtos".

Consultas: continua sem leitura por tempo. Além da leitura por marcação, o painel faz **uma leitura quando chega pedido de produto que não é o marcado**, 3 s depois do comentário e no máximo uma a cada 15 s.

Onde: migração `0539_live_pace_all_orders_and_wrong_mark` (só funções; nenhuma tabela, gatilho ou trava nova) e os mesmos arquivos da tela. Testes: banco descartável (os 10 casos de antes + tolerância, sem numeração, marcação errada, sem contar em dobro) e Vitest 31 testes.
**Não testado:** o aviso de marcação errada com o painel aberto numa live de verdade.

**Já vale sem publicar:** o resumo novo no servidor (a aba atual já mostra o total certo e as linhas dos modelos não marcados; a coluna "Fora da marcação" e os textos novos entram com a tela). **Só depois de publicar:** aviso de marcação errada com o botão, bolsa valendo só com o código na hora (sem esperar o carrinho) e o campo da tolerância.

# Campanha por tamanho — decisões da tarde (30/12)
- **Balanço conta como lançamento** só quando é a primeira entrada daquele produto e cor (nenhum movimento de estoque mais antigo em nenhuma loja, sem movimentação interna). Regra de chegada das ofertas não mudou. Migração `0537_campanha_tamanho_decisoes_tarde`.
- **Morna recebe lançamento** (regra de quem recebe disparo atualizada).
- **Botão negativo = pular esta vez** por padrão: só registra e a cliente segue no rodízio. Descadastro só por PARAR/pedido explícito, ou se a campanha escolher "descadastrar". As 127 de 23/12 e 30/12 não foram descadastradas.
- **Legenda do lançamento** já era igual à da oferta, com preço cheio: nome, cor, número, preço e "Responde EU QUERO nessa foto".
- Lançamentos hoje (janela de 15 dias, com foto, Pérola): **86 produtos, 267 pares, 8 modelos** (de manhã, sem o balanço: 21 / 57 / 3).

| Número | Produtos | Pares | Clientes (quente + morna) |
| --- | --- | --- | --- |
| 33 | 3 | 6 | 20 |
| 34 | 13 | 27 | 333 |
| 35 | 13 | 40 | 765 |
| 36 | 13 | 49 | 1.172 |
| 37 | 12 | 46 | 1.202 |
| 38 | 13 | 37 | 837 |
| 39 | 10 | 25 | 491 |
| 40 | 3 | 17 | 174 |
| 41 | 2 | 10 | 75 |
| 42 | 2 | 7 | 63 |
| 43 | 2 | 3 | 36 |

Clientes: contagem aproximada (não tira quem troca demais, cerca de 4%, nem aplica o rodízio de 15 dias). Com mínimo de 3 fotos, 41, 42 e 43 ficam fora.
