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
- Vitest: `src/test/livePace.test.tsx` (17) e `src/test/useLivePace.test.tsx` (4).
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
