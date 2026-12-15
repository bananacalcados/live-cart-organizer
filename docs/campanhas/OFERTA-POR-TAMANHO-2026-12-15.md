# Oferta por tamanho — regras fechadas (15/12/2026)

Leitura única feita às **20:04 UTC (17:04 em Brasília)**, com a loja aberta, **sem live no ar e sem disparo em andamento**. A leitura levou 22,7 s.
Nenhum preço, estoque, pedido, carrinho, oferta, disparo, trigger ou tabela foi alterado. Nenhuma rotina automática foi criada. O desconto **não está aplicado em lugar nenhum**: isto é só a conta.

> **Correção depois da leitura (revisão independente).** A revisão achou um caso que o cálculo deixava de fora: par devolvido ou venda cancelada que volta para um tamanho zerado **mais de 30 dias depois** não entrava no lote parado. Corrigido e provado. Os números abaixo são da leitura feita antes dessa correção; uma contagem leve à parte indica que **cerca de 8 variações (8 pares)** passam a entrar no lote parado. Não refiz a leitura pesada com a loja aberta; a próxima leitura já sai com eles.

## O que mudou em relação ao relatório de 12/12

- **Um cenário só:** devolução, troca e cancelamento que voltam para tamanho zerado não reiniciam o relógio (era o cenário A). O cenário B deixou de existir.
- **Lote limitado ao saldo:** 90 variações tinham lote calculado maior que o saldo atual; agora o lote para no saldo. Isso tirou **117 pares** da conta.
- **Só numeração de calçado:** 60 variações (369 pares em estoque) saíram por não ter tamanho ou ter tamanho que não é numeração. Lista completa abaixo.
- **Excesso com regra final:** alvo único de 60 dias, 10% fixo, par com menos de 30 dias de loja não entra e quem já tem lote parado fica só no lote parado. Os alvos de 90 e 120 dias e a comparação pela mediana saíram.
- **Resultado único por variação:** cada linha diz qual regra vale, quantos pares, desconto, preços e o motivo quando fica fora.
- **Base:** 2447 variações com saldo (eram 2.291 em 12/12): 1656 na Pérola e 791 no Centro.

| Medida | 12/12 (cenário A) | 15/12 |
| --- | --- | --- |
| Lote parado — variações | 1028 | 965 |
| Lote parado — pares | 2190 | 1712 |
| Lote parado — preço cheio | R$ 346.884,09 | R$ 300.211,89 |
| Lote parado — com desconto | R$ 244.107,30 | R$ 207.344,83 |
| Excesso (alvo 60) — casos que só essa regra pega | 122 variações / 362 pares | 28 variações / 51 pares |

O excesso caiu muito por um motivo só: nos últimos 30 dias houve o balanço e as entradas por etiquetas, e pela regra fechada balanço positivo conta como par recém-chegado. Veja a dúvida 1.

## Regras calculadas

**Regra 1 — lote parado.** 30 dias com saldo e sem vender criam o lote. Pares em oferta = menor valor entre (lote − vendas depois do lote) e o saldo atual. Zero seguido de saldo positivo por entrada, balanço ou ajuste reinicia o relógio; devolução, troca e cancelamento não reiniciam. Faixas: mais de 30/60/90/180 dias = 10/15/25/50%.

**Regra 2 — excesso em relação ao giro.** Saldo antigo = saldo atual − entradas de reposição dos últimos 30 dias (devolução e troca não são entrada nova). Pares em oferta = saldo antigo − venda média diária × 60, arredondado para baixo. Média diária = vendas dos últimos 90 dias ÷ 90 (ou ÷ dias de existência, marcado como parcial). Devolução não conta como venda negativa. Sem venda em 90 dias fica só na regra 1. Desconto fixo de 10%.

**Nas duas:** o preço com desconto nunca fica abaixo do custo; sem custo fica fora; só entra tamanho com numeração de calçado; quem tem lote parado ativo fica na regra 1 e não soma com o excesso. A quantidade ofertada fica registrada no resultado (`quantidade_ofertada_no_calculo`) para a etapa futura descontar a cada venda.

## Totais por regra

| Regra | Variações | Pares em oferta | Preço cheio | Com desconto | Sem foto | Data estimada |
| --- | --- | --- | --- | --- | --- | --- |
| Lote parado | 965 | 1712 | R$ 300.211,89 | R$ 207.344,83 | 449 | 512 |
| Excesso | 28 | 51 | R$ 9.694,49 | R$ 8.724,99 | 10 | 0 |
| **Total** | 993 | 1763 | R$ 309.906,38 | R$ 216.069,82 | 459 | 512 |

## Lote parado — por faixa

| Faixa | Variações | Pares em oferta | Preço cheio | Com desconto | Sem foto | Data estimada |
| --- | --- | --- | --- | --- | --- | --- |
| 10% | 96 | 205 | R$ 49.637,95 | R$ 44.673,95 | 12 | 7 |
| 15% | 174 | 356 | R$ 55.881,44 | R$ 47.498,69 | 87 | 75 |
| 25% | 247 | 445 | R$ 70.955,55 | R$ 53.215,55 | 100 | 96 |
| 50% | 448 | 706 | R$ 123.736,95 | R$ 61.956,64 | 250 | 334 |

## Por gênero

### Lote parado

| Gênero | Variações | Pares em oferta | Preço cheio | Com desconto | Sem foto | Data estimada |
| --- | --- | --- | --- | --- | --- | --- |
| Feminino | 538 | 1025 | R$ 195.288,76 | R$ 136.596,03 | 201 | 233 |
| Infantil | 36 | 82 | R$ 5.639,18 | R$ 3.913,28 | 36 | 28 |
| Masculino | 97 | 110 | R$ 26.788,90 | R$ 14.769,67 | 48 | 88 |
| Menino | 14 | 23 | R$ 1.999,77 | R$ 1.673,77 | 14 | 11 |
| Sem gênero | 145 | 265 | R$ 40.842,35 | R$ 32.207,68 | 50 | 59 |
| Unissex | 135 | 207 | R$ 29.652,93 | R$ 18.184,40 | 100 | 93 |

### Excesso

| Gênero | Variações | Pares em oferta | Preço cheio | Com desconto | Sem foto | Data estimada |
| --- | --- | --- | --- | --- | --- | --- |
| Feminino | 17 | 29 | R$ 5.369,71 | R$ 4.832,71 | 6 | 0 |
| Infantil | 1 | 1 | R$ 39,99 | R$ 35,99 | 1 | 0 |
| Menino | 1 | 1 | R$ 44,99 | R$ 40,49 | 1 | 0 |
| Sem gênero | 7 | 16 | R$ 3.939,84 | R$ 3.545,84 | 1 | 0 |
| Unissex | 2 | 4 | R$ 299,96 | R$ 269,96 | 1 | 0 |

## O que ficou fora, e por quê

| Motivo | Variações | Pares em estoque | Observação |
| --- | --- | --- | --- |
| Sem custo | 87 | 110 | 87 seriam lote parado e 0 excesso |
| Piso de custo sem desconto nenhum | 0 | 0 | custo igual ou acima do preço |
| Sem tamanho | 20 | 103 | 20 teriam oferta |
| Tamanho que não é numeração (não decidi) | 40 | 266 | 32 teriam oferta |
| Recém-chegado (teria excesso se os pares fossem antigos) | 108 | 598 | entrada nos últimos 30 dias |
| Gira e está dentro de 60 dias de cobertura | 352 | 766 | sem excesso |
| Ainda sem 30 dias parado e sem venda em 90 dias | 824 | 1739 | relógio correndo |
| Lote já vendido e sem venda em 90 dias | 23 | 28 | nenhuma regra pega — dúvida 3 |

Com oferta e sem foto: **459 variações** (449 do lote parado e 10 do excesso). A lista para fotografar está em `docs/campanhas/SEM-FOTO-2026-12-15.md`.
Com data estimada: **512 variações** do lote parado (o início do período veio da criação do cadastro ou do primeiro movimento, não de uma venda ou reposição comprovada).

## Caso citado: 9060 bege 34 e 35
| Tamanho | Loja | Saldo | Vendas 30/60/90 | Cobertura | Entradas 30d (balanço) | Saldo antigo | Excesso | Lote | Resultado |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 34 | Centro | 1 | 0/0/1 | 90 dias | 0 (0) | 1 | 0 | 1 | **lote parado: 1 par(es) a 10% — R$ 459,99 → R$ 413,99** |
| 34 | Perola | 18 | 1/2/5 | 324 dias | 14 (7) | 4 | 0 | 0 | sem oferta (recém-chegado) |
| 35 | Perola | 8 | 24/35/44 | 16,36 dias | 24 (9) | 0 | 0 | 0 | sem oferta (dentro da cobertura) |
- **34 na Pérola:** 18 pares e só 5 vendas em 90 dias (cobertura de 324 dias), mas 14 pares entraram nos últimos 30 dias (7 por balanço). Sobram 4 pares antigos, que cabem em 60 dias de giro: **sem oferta hoje**. Se todos os pares fossem antigos, seriam 14 em oferta.
- **35 na Pérola:** vende muito (44 em 90 dias); o saldo cobre poucos dias. Sem oferta.
- **34 no Centro:** 1 par parado há mais de 30 dias: lote parado a 10%.

## 30 maiores casos — lote parado
| # | Produto | Cor / tam. | Loja | Saldo | Parado há | Lote → em oferta | Desconto | Preço → com desconto | Custo | Foto | Data est. |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | 7142.101 TAMANCO MASSAGEADOR EM X MODARE - Caramelo 36 | Caramelo / 36 | Perola | 21 | 241d | 26 → **20** | 50% | R$ 129,99 → **R$ 65,00** | R$ 42,07 | sim | não |
| 2 | 8556.100 CHINELO BEIRA RIO - Preto - 35/36 | Preto / 35/36 | Centro | 15 | 244d | 15 → **15** | 50% | R$ 49,99 → **R$ 25,00** | R$ 16,37 | não | não |
| 3 | 7142.101 TAMANCO MASSAGEADOR EM X MODARE - Preto 36 | Preto / 36 | Perola | 14 | 285d | 17 → **12** | 50% | R$ 129,99 → **R$ 65,00** | R$ 42,07 | sim | não |
| 4 | D6604 SANDALIA INFANTIL DANPER ZEUS - PRETO 25 | PRETO / 25 | Perola | 12 | 138d | 12 → **12** | 25% | R$ 69,99 → **R$ 52,49** | R$ 36,01 | não | sim |
| 5 | D6604 SANDALIA INFANTIL DANPER ZEUS - café 25 | café / 25 | Perola | 12 | 138d | 12 → **12** | 25% | R$ 69,99 → **R$ 52,49** | R$ 36,01 | não | sim |
| 6 | 7142.101 TAMANCO MASSAGEADOR EM X MODARE - Caramelo 35 | Caramelo / 35 | Perola | 13 | 165d | 13 → **11** | 25% | R$ 129,99 → **R$ 97,49** | R$ 42,07 | sim | não |
| 7 | Tenis Esportivo Nike Presto | Cinza / 38 | Perola | 9 | 33d | 9 → **9** | 10% | R$ 259,99 → **R$ 233,99** | R$ 65,00 | sim | não |
| 8 | 7222.100 TAMANCO FEMININO TERAPEUTICO NAIRA - Nude 36 | Nude / 36 | Perola | 9 | 221d | 12 → **8** | 50% | R$ 159,99 → **R$ 80,00** | R$ 53,33 | sim | não |
| 9 | 7142.101 TAMANCO MASSAGEADOR EM X MODARE - Preto Camel 37 | Preto Camel / 37 | Perola | 8 | 202d | 19 → **8** | 50% | R$ 129,99 → **R$ 65,00** | R$ 42,07 | sim | não |
| 10 | 8394 Rasteira Renata Mello Soho | MARROM ESCURO / 37 | Perola | 8 | 66d | 8 → **8** | 15% | R$ 119,99 → **R$ 101,99** | R$ 36,90 | sim | não |
| 11 | 7142.101 TAMANCO MASSAGEADOR EM X MODARE - Preto Camel 36 | Preto Camel / 36 | Perola | 13 | 253d | 13 → **7** | 50% | R$ 129,99 → **R$ 65,00** | R$ 42,07 | sim | não |
| 12 | 7142.101 TAMANCO MASSAGEADOR EM X MODARE - Caramelo 34 | Caramelo / 34 | Perola | 9 | 76d | 7 → **7** | 15% | R$ 129,99 → **R$ 110,49** | R$ 42,07 | sim | sim |
| 13 | 626053 SANDALIA DE SALTO FEMININO ULTRACONFORTO THALIA - Preto - 36 | Preto / 36 | Perola | 7 | 162d | 9 → **7** | 25% | R$ 359,99 → **R$ 269,99** | R$ 123,38 | sim | não |
| 14 | 939020 TENIS FEMININO EVELYN - 36 - Mascavo | Mascavo / 36 | Centro | 7 | 166d | 7 → **7** | 25% | R$ 459,99 → **R$ 344,99** | R$ 137,41 | não | não |
| 15 | TAMANCO FEMININO TERAPEUTICO PARA JOANETE CAMILA - 41 - Marrom | Marrom / 41 | Perola | 7 | 73d | 7 → **7** | 15% | R$ 179,99 → **R$ 152,99** | R$ 63,00 | sim | não |
| 16 | TAMANCO FEMININO TERAPEUTICO PARA JOANETE CAMILA - 41 - Preto | Preto / 41 | Centro | 7 | 292d | 7 → **7** | 50% | R$ 179,99 → **R$ 90,00** | R$ 63,00 | sim | não |
| 17 | 405 TENIS FEMININO SLIP ON BANANA NATHALIA - 40 - Branco | Branco / 40 | Perola | 8 | 192d | 6 → **6** | 50% | R$ 199,99 → **R$ 100,00** | R$ 62,90 | sim | não |
| 18 | 500344 SANDALIA ULTRACONFORTO PRA FASCITE E ESPORÃO LIVIA - 41 - Preto | Preto / 41 | Centro | 6 | 293d | 6 → **6** | 50% | R$ 199,99 → **R$ 100,00** | R$ 79,91 | não | sim |
| 19 | 500344 SANDALIA ULTRACONFORTO PRA FASCITE E ESPORÃO LIVIA - 42 - Preto | Preto / 42 | Centro | 6 | 222d | 6 → **6** | 50% | R$ 199,99 → **R$ 100,00** | R$ 79,91 | não | não |
| 20 | 8394 Rasteira Renata Mello Soho | Caramelo / 37 | Perola | 6 | 68d | 6 → **6** | 15% | R$ 119,99 → **R$ 101,99** | R$ 36,90 | sim | sim |
| 21 | 8394 Rasteira Renata Mello Soho | MARROM ESCURO / 36 | Perola | 6 | 68d | 6 → **6** | 15% | R$ 119,99 → **R$ 101,99** | R$ 36,90 | sim | sim |
| 22 | 8394 Rasteira Renata Mello Soho | Caramelo / 36 | Perola | 6 | 68d | 6 → **6** | 15% | R$ 119,99 → **R$ 101,99** | R$ 36,90 | sim | sim |
| 23 | 8556.100 CHINELO BEIRA RIO - Preto - 33/34 | Preto / 33/34 | Centro | 6 | 97d | 7 → **6** | 25% | R$ 49,99 → **R$ 37,49** | R$ 16,37 | não | não |
| 24 | C0158 SANDALIA RASTEIRA JULIANA | Preto / 37 | Perola | 6 | 49d | 6 → **6** | 10% | R$ 99,99 → **R$ 89,99** | R$ 47,57 | sim | sim |
| 25 | C0158 SANDALIA RASTEIRA JULIANA | Preto / 36 | Perola | 6 | 49d | 6 → **6** | 10% | R$ 99,99 → **R$ 89,99** | R$ 47,57 | sim | sim |
| 26 | C30262 Sapatilha Anacapri Feminina Maria - Preto 37 | Preto / 37 | Perola | 6 | 45d | 6 → **6** | 10% | R$ 159,99 → **R$ 143,99** | R$ 81,71 | sim | não |
| 27 | C30761 Tenis Feminino Anacapri Sintetico Luisa - Branco camel 36 | Branco camel / 36 | Perola | 6 | 60d | 6 → **6** | 15% | R$ 279,99 → **R$ 237,99** | R$ 66,62 | sim | sim |
| 28 | Nike Importado Air Zoom - Preto 34 | Preto / 34 | Perola | 6 | 40d | 6 → **6** | 10% | R$ 299,99 → **R$ 269,99** | R$ 55,00 | sim | não |
| 29 | Nike Importado Air Zoom - Preto 35 | Preto / 35 | Perola | 6 | 54d | 10 → **6** | 10% | R$ 299,99 → **R$ 269,99** | R$ 55,00 | sim | não |
| 30 | Rasteira Confy Aurora - Nude 37 | Nude / 37 | Centro | 6 | 193d | 6 → **6** | 50% | R$ 119,99 → **R$ 60,00** | R$ 34,00 | sim | sim |

## Maiores casos — excesso (são só 28)
| # | Produto | Cor / tam. | Loja | Saldo | Saldo antigo | Vendas 30/60/90 | Cobertura | Em oferta | Preço → com 10% | Custo | Foto |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Nike Importado Air Zoom - Preto 36 | Preto / 36 | Perola | 14 | 10 | 1/4/9 ᵖ | 140d | **4** | R$ 299,99 → **R$ 269,99** | R$ 55,00 | sim |
| 2 | Tenis Esportivo Nike Presto | Cinza / 40 | Perola | 10 | 10 | 5/8/9 | 100d | **4** | R$ 259,99 → **R$ 233,99** | R$ 65,00 | sim |
| 3 | 500344 SANDALIA ULTRACONFORTO PRA FASCITE E ESPORÃO LIVIA - 41 - Marrom | Marrom / 41 | Centro | 5 | 5 | 1/1/1 | 450d | **4** | R$ 199,99 → **R$ 179,99** | R$ 79,91 | não |
| 4 | 7222.101 TAMANCO FEMININO TERAPEUTICO MAÍRA - Preto 38 | Preto / 38 | Perola | 4 | 4 | 1/1/1 | 360d | **3** | R$ 159,99 → **R$ 143,99** | R$ 53,33 | sim |
| 5 | C30709 Tenis Feminino Anacapri Couro Napa Livia - Branco Off 36 | Branco Off / 36 | Perola | 4 | 4 | 1/1/1 ᵖ | 244d | **3** | R$ 299,99 → **R$ 269,99** | R$ 71,38 | sim |
| 6 | CHINELO HAVAIANAS BRASIL | Branco / 37 | Perola | 4 | 4 | 1/1/1 | 360d | **3** | R$ 59,99 → **R$ 53,99** | R$ 30,87 | não |
| 7 | Tenis Esportivo Nike Presto | Cinza / 41 | Perola | 11 | 8 | 5/9/9 | 110d | **2** | R$ 259,99 → **R$ 233,99** | R$ 65,00 | sim |
| 8 | 500344 SANDALIA ULTRACONFORTO PRA FASCITE E ESPORÃO LIVIA - 42 - Preto | Preto / 42 | Perola | 4 | 4 | 2/2/2 | 180d | **2** | R$ 199,99 → **R$ 179,99** | R$ 79,91 | não |
| 9 | 2140.753 SANDALIA MASCULINA DE BEBE  - 22 - Azul Marinho | Azul Marinho / 22 | Perola | 3 | 3 | 1/1/1 | 270d | **2** | R$ 69,99 → **R$ 62,99** | R$ 25,42 | não |
| 10 | 400007 PAPETE ORTOPEDICA CONFORTALE AMELIA - Terracota 37 | Terracota / 37 | Perola | 3 | 3 | 1/1/1 | 270d | **2** | R$ 239,99 → **R$ 215,99** | R$ 92,90 | não |
| 11 | 500402 TAMANCO FEMININO TERAPEUTICO PRA FASCITE JOANA - 40 - Off White | Off White / 40 | Centro | 3 | 3 | 1/1/1 | 270d | **2** | R$ 179,99 → **R$ 161,99** | R$ 70,79 | sim |
| 12 | 500402 TAMANCO FEMININO TERAPEUTICO PRA FASCITE JOANA - 41 - Marrom | Marrom / 41 | Centro | 3 | 3 | 0/0/1 | 270d | **2** | R$ 179,99 → **R$ 161,99** | R$ 70,79 | sim |
| 13 | G8239 CHINELO FEMININO GLITER GUARUJÁ - Preto 33/34 | Preto / 33/34 | Perola | 3 | 3 | 1/1/1 | 270d | **2** | R$ 49,99 → **R$ 44,99** | R$ 16,45 | não |
| 14 | Rasteira Confy Aurora - Preto 38 | Preto / 38 | Centro | 3 | 3 | 1/1/1 | 270d | **2** | R$ 119,99 → **R$ 107,99** | R$ 34,00 | sim |
| 15 | 8246.1176 SALTO FEMININO BEIRA RIO MELINA - Vermelho - 36 | Vermelho / 36 | Perola | 8 | 4 | 1/3/4 | 180d | **1** | R$ 119,99 → **R$ 107,99** | R$ 37,58 | sim |
| 16 | TENIS FEMININO NEW BALANCE 9060 BEATRIZ - Branco cinza 34 | Branco cinza / 34 | Perola | 8 | 7 | 2/7/8 | 90d | **1** | R$ 459,99 → **R$ 413,99** | R$ 90,00 | sim |
| 17 | 9091.100 BOTA CONFORTO FEMININA COURO HELENA - Preto 35 | Preto / 35 | Perola | 5 | 2 | 1/1/1 | 450d | **1** | R$ 239,99 → **R$ 215,99** | R$ 79,99 | sim |
| 18 | 500344 SANDALIA ULTRACONFORTO PRA FASCITE E ESPORÃO LIVIA - 42 - Marrom | Marrom / 42 | Perola | 3 | 2 | 1/1/1 | 270d | **1** | R$ 199,99 → **R$ 179,99** | R$ 79,91 | não |
| 19 | 7142.101 TAMANCO MASSAGEADOR EM X MODARE - Preto Camel 38 | Preto Camel / 38 | Perola | 3 | 3 | 1/1/2 | 135d | **1** | R$ 129,99 → **R$ 116,99** | R$ 42,07 | sim |
| 20 | 10071.1 SANDALIA FEMININA ORTOPEDICA LUISA - Preto 36 | Preto / 36 | Perola | 2 | 2 | 1/1/1 | 180d | **1** | R$ 159,99 → **R$ 143,99** | R$ 62,90 | sim |
| 21 | 2369.103 SANDALIA INFANTIL MOLEKINHA HELO - 31 - Branco | Branco / 31 | Perola | 2 | 2 | 1/1/1 | 180d | **1** | R$ 129,99 → **R$ 116,99** | R$ 32,27 | não |
| 22 | 5469.138 SANDÁLIA FEMININA LANA - Branco Off 35 | Branco Off / 35 | Centro | 2 | 2 | 1/1/1 | 180d | **1** | R$ 109,99 → **R$ 98,99** | R$ 38,49 | sim |
| 23 | 5469.142 PAPETE EM TIRA FEMININA MOLECA  ALICE - Nude - 37 | Nude / 37 | Centro | 2 | 2 | 0/0/1 | 180d | **1** | R$ 119,99 → **R$ 107,99** | R$ 44,35 | sim |
| 24 | 8461.90907 Salto Renata Mello Importado Carolina - Nude 36 | Nude / 36 | Perola | 2 | 2 | 1/1/1 ᵖ | 180d | **1** | R$ 199,99 → **R$ 179,99** | R$ 59,90 | sim |
| 25 | C30761 Tenis Feminino Anacapri Sintetico Luisa - Branco camel 35 | Branco camel / 35 | Perola | 2 | 2 | 1/1/1 ᵖ | 122d | **1** | R$ 279,99 → **R$ 251,99** | R$ 66,62 | sim |
| 26 | D6116SUP CHINELO INFANTIL MASC BASICO COSTURA - Preto 35/36 | Preto / 35/36 | Perola | 2 | 2 | 1/1/1 | 180d | **1** | R$ 44,99 → **R$ 40,49** | R$ 21,39 | não |
| 27 | G8305 CHINELO INFANTIL GUARUJA PETS CAPIVARA 2.5 - Nude Claro 33/34 | Nude Claro / 33/34 | Perola | 2 | 2 | 1/1/1 | 180d | **1** | R$ 39,99 → **R$ 35,99** | R$ 19,58 | não |
| 28 | Tenis Esportivo Nike Presto | Cinza / 37 | Centro | 2 | 2 | 1/1/1 | 180d | **1** | R$ 259,99 → **R$ 233,99** | R$ 65,00 | sim |

ᵖ = média calculada pelo período de existência (menos de 90 dias).

## Fora por tamanho — para conferir

### Sem tamanho preenchido

| Produto | Cor | Tamanho no cadastro | Loja | Saldo | Teria oferta? |
| --- | --- | --- | --- | --- | --- |
| GPRO24C CHINELO GUARUJA ADULTO MAIS BOLSA CARAMELO LUISA - PRETO | PRETO | (vazio) | Perola | 24 | lote parado, 24 pares |
| GPRO24C CHINELO GUARUJA ADULTO MAIS BOLSA CARAMELO LUISA - CARAMELO | CARAMELO | (vazio) | Perola | 22 | lote parado, 22 pares |
| C30262 Sapatilha Anacapri Feminina Maria - | — | (vazio) | Perola | 6 | lote parado, 6 pares |
| C30262 Sapatilha Anacapri Feminina Maria - | — | (vazio) | Perola | 6 | lote parado, 6 pares |
| C30262 Sapatilha Anacapri Feminina Maria - | — | (vazio) | Perola | 6 | lote parado, 6 pares |
| C30262 Sapatilha Anacapri Feminina Maria - | — | (vazio) | Perola | 6 | lote parado, 6 pares |
| C30262 Sapatilha Anacapri Feminina Maria - | — | (vazio) | Perola | 4 | lote parado, 4 pares |
| C30262 Sapatilha Anacapri Feminina Maria - | — | (vazio) | Perola | 4 | lote parado, 4 pares |
| C30262 Sapatilha Anacapri Feminina Maria - | — | (vazio) | Perola | 4 | lote parado, 4 pares |
| C30262 Sapatilha Anacapri Feminina Maria - | — | (vazio) | Perola | 4 | lote parado, 4 pares |
| 50055.2 BOLSA MOLECA EMMA - Nude | Nude | (vazio) | Centro | 2 | lote parado, 2 pares |
| C30262 Sapatilha Anacapri Feminina Maria - | — | (vazio) | Perola | 2 | lote parado, 2 pares |
| C30262 Sapatilha Anacapri Feminina Maria - | — | (vazio) | Perola | 2 | lote parado, 2 pares |
| C30262 Sapatilha Anacapri Feminina Maria - | — | (vazio) | Perola | 2 | lote parado, 2 pares |
| C30262 Sapatilha Anacapri Feminina Maria - | — | (vazio) | Perola | 2 | lote parado, 2 pares |
| C50039 Bolsa Sacola Importada Julieta - | — | (vazio) | Perola | 2 | lote parado, 2 pares |
| C50039 Bolsa Sacola Importada Julieta - | — | (vazio) | Perola | 2 | lote parado, 2 pares |
| 50055.2 BOLSA MOLECA EMMA - Branco | Branco | (vazio) | Centro | 1 | lote parado, 1 pares |
| 50055.2 BOLSA MOLECA EMMA - Caramelo | Caramelo | (vazio) | Perola | 1 | lote parado, 1 pares |
| BOLSA FEMININA SHARPAY - Caramelo | Caramelo | (vazio) | Centro | 1 | lote parado, 1 pares |

### Tamanho preenchido, mas que não é numeração de calçado (não decidi: ficaram fora até você dizer)

| Produto | Cor | Tamanho no cadastro | Loja | Saldo | Teria oferta? |
| --- | --- | --- | --- | --- | --- |
| Broches babuches - Amarelo P | Amarelo | `P` | Perola | 198 | lote parado, 198 pares |
| A21469 CARTEIRA M B COURO NAPA DUNA - Vinho M | Vinho | `M` | Perola | 4 | lote parado, 4 pares |
| BG80720 Bolsa B Importada Luisa - Preto m | Preto | `m` | Perola | 4 | lote parado, 4 pares |
| HB50541 Bolsa B Importada Marina - Off m | Off | `m` | Perola | 4 | lote parado, 4 pares |
| HB80537 BOLSA M B COURO NAPA ISA - Marrom M | Marrom | `M` | Perola | 4 | lote parado, 4 pares |
| BL21070 CARTEIRA B COURO NAPA SERENA - Marrom M | Marrom | `M` | Perola | 3 | lote parado, 3 pares |
| HB80537 BOLSA M B COURO NAPA ISA - Preto M | Preto | `M` | Perola | 3 | lote parado, 3 pares |
| A21469 BOLSA M B COURO NAPA DUNA - Vinho M | Vinho | `M` | Perola | 2 | lote parado, 2 pares |
| BL21070 BOLSA P B COURO NAPA SERENA - Marrom m | Marrom | `m` | Perola | 2 | lote parado, 2 pares |
| BL21070 CARTEIRA B COURO NAPA SERENA - Preto M | Preto | `M` | Perola | 2 | lote parado, 2 pares |
| C50002 Bolsa Anacapri Importada Vivi - Branco Off m | Branco Off | `m` | Perola | 2 | não |
| C50002 Bolsa Anacapri Importada Vivi - Preto m | Preto | `m` | Perola | 2 | lote parado, 2 pares |
| C50016 Bolsa Sintetico Anacapri Dulce - Marrom G | Marrom | `G` | Perola | 2 | não |
| C50016 Bolsa Sintetico Anacapri Dulce - Off G | Off | `G` | Perola | 2 | não |
| C50016 Bolsa Sintetico Anacapri Dulce - Preto G | Preto | `G` | Perola | 2 | não |
| C50039 Bolsa Sacola Importada Julieta - Preto m | Preto | `m` | Perola | 2 | não |
| KT80692 BOLSA IMPORTADA B MELINA G - Marrom G | Marrom | `G` | Perola | 2 | lote parado, 2 pares |
| KT80692 BOLSA IMPORTADA B MELINA G - café G | café | `G` | Perola | 2 | lote parado, 2 pares |
| KT80692 BOLSA IMPORTADA B MELINA M - café m | café | `m` | Perola | 2 | lote parado, 2 pares |
| KT80692 BOLSA IMPORTADA B MELINA P - café P | café | `P` | Perola | 2 | lote parado, 2 pares |
| 12354 SANDALIA MASCULINA RIDER INFANTIL - Bege/Preto - 28/ | 28/ | `Bege/Preto` | Centro | 1 | lote parado, 1 pares |
| 12354 SANDALIA MASCULINA RIDER INFANTIL - Bege/azul - 28/ | 28/ | `Bege/azul` | Centro | 1 | lote parado, 1 pares |
| BL21069 BOLSA M B COURO NAPA VENETTA - Marrom M | Marrom | `M` | Centro | 1 | lote parado, 1 pares |
| BL21069 BOLSA M B COURO NAPA VENETTA - Preto M | Preto | `M` | Centro | 1 | lote parado, 1 pares |
| BL21069 BOLSA P B COURO NAPA VENETTA - Marrom P | Marrom | `P` | Perola | 1 | lote parado, 1 pares |
| BL21069 CARTEIRA B COURO NAPA VENETTA - Marrom P | Marrom | `P` | Perola | 1 | lote parado, 1 pares |
| BL21069 CARTEIRA B COURO NAPA VENETTA - Preto P | Preto | `P` | Perola | 1 | lote parado, 1 pares |
| BL21070 BOLSA P B COURO NAPA SERENA - Preto m | Preto | `m` | Perola | 1 | lote parado, 1 pares |
| BL21070 CARTEIRA B COURO NAPA SERENA - Vermelho M | Vermelho | `M` | Perola | 1 | lote parado, 1 pares |
| BLL90214 BOLSA P B SINTETICO AMBRA - Verde P | Verde | `P` | Perola | 1 | lote parado, 1 pares |
| BOLSA FEMININA AURORA - Medio - Nude | Nude | `Medio` | Centro | 1 | lote parado, 1 pares |
| BOLSA FEMININA AURORA - Medio - Preto | Preto | `Medio` | Centro | 1 | lote parado, 1 pares |
| BOLSA FEMININA TOTE BAG ALICE - Sintético - Nude | Nude | `Sintético` | Centro | 1 | lote parado, 1 pares |
| C50002 Bolsa Anacapri Importada Vivi - Marrom m | Marrom | `m` | Perola | 1 | não |
| C50039 Bolsa Sacola Importada Julieta - Off White G | Off White | `G` | Perola | 1 | lote parado, 1 pares |
| C50039.0074 Bolsa Feminina Anacapri Couro Sintetico Jaque - Preto m | Preto | `m` | Perola | 1 | não |
| HB50541 Bolsa B Importada Marina - Marrom m | Marrom | `m` | Perola | 1 | lote parado, 1 pares |
| HB50541 Bolsa B Importada Marina - Preto m | Preto | `m` | Perola | 1 | lote parado, 1 pares |
| HB50545 Bolsa Importada Miu Miu - Marrom m | Marrom | `m` | Perola | 1 | não |
| KT80692 BOLSA IMPORTADA B MELINA M - Marrom m | Marrom | `m` | Perola | 1 | lote parado, 1 pares |

## Provas com dados fictícios — tudo desfeito

A prova (`docs/campanhas/sql/oferta_tamanho_PROVA.sql`, migrações 0415 e 0417) rodou **42 conferências** em lojas fictícias dentro de uma operação desfeita. Conferido depois: 0 lojas e 0 produtos de teste no banco. Ela cobre:

- 1a: devolução e cancelamento em tamanho zerado não reiniciam (70 dias, não 50).
- 1a (correção da revisão): devolução que volta 40 dias depois de zerar entra no lote com os 70 dias do período; cancelamento tardio herda os 95 dias; lote que zerou por saída não volta com a quantidade antiga, só o par devolvido conta.
- 1b: lote de 5 com saldo 2 oferece 2.
- 1c: zero + entrada, balanço ou ajuste reinicia; entrada sem motivo também.
- 1d: sem tamanho, só espaços, `P` e texto ficam fora; `35/36` e `28` entram.
- 1e: faixas 31/61/91/181 dias; piso em R$ 94; piso sem desconto e sem custo ficam fora.
- 2b: grade de 2 pares com 1 venda oferece 1 par; sem venda em 90 dias fica só na regra 1.
- 2c: 10 antigos + 2 que chegaram hoje → só os 10 participam (7 em oferta, não 9); balanço positivo e transferência recebida contam como entrada nova; devolução, troca e cancelamento não contam; variação com menos de 30 dias não participa.
- 2d: período de 40 dias marcado como parcial; devolução não vira venda negativa.
- 2e: 10% fixo; piso em R$ 95; sem custo e sem margem ficam fora.
- 2f: lote parado com 4 pares + excesso de 3 → vale o lote (4 pares a 25%), sem somar; lote já vendido não impede o excesso; quantidade ofertada registrada.
- Transferência entre lojas, filtro por loja e a função antiga respondendo no mesmo formato (com `true` ela recusa, porque o cenário B acabou).

Na leitura real também conferi, linha a linha: oferta nunca maior que o saldo, preço com desconto nunca abaixo do custo, excesso sempre a 10% e nunca junto com lote ativo. Zero violações em 2447 linhas.

## Dúvidas restantes

> **Respondidas em 15/12 à noite:** (1) balanço não conta como chegada; (2) P/M/G e textos ficam fora de vez; (3) lote antigo esgotado que para de novo forma lote novo; (4) ajuste e estorno continuam contando. O cálculo já segue isso (57 provas); os números deste relatório são de antes e serão trocados pelo `OFERTA-POR-TAMANHO-FINAL.md` na leitura final. Classificação das entradas: `CLASSIFICACAO-ENTRADAS.md`.

1. **Balanço positivo como "recém-chegado".** Segui a regra como você escreveu. Só que o balanço por etiquetas dos últimos 30 dias lançou 2107 pares como entrada, e isso zera quase todo o excesso: hoje são 28 variações / 51 pares. Se balanço **não** contasse como chegada, seriam cerca de 97 variações / 234 pares; se nenhum par fosse tratado como recém-chegado, 136 / 392. O balanço achou par que já estava na prateleira ou par novo? Você decide; daqui a 30 dias o efeito some sozinho.
2. **Tamanhos P, M, G, "Medio" e textos no lugar do tamanho** (40 variações na lista acima): ficam fora de vez ou algum entra?
3. **Lote já vendido e parado de novo:** 23 variações (28 pares) venderam todo o lote antigo, receberam pares sem zerar e estão há mais de 90 dias sem vender. Nenhuma das duas regras pega. Devem formar um lote novo?
4. **Ajustes sem classificação, estornos de lançamento e movimentos internos** (Site/Live redirecionada para a Pérola, unificação de cadastro duplicado, reserva movida) contam hoje como entrada nova, pelo lado mais cauteloso (menos oferta). Confirma?

## Limitações e desempenho

- A leitura completa levou **22,7 s** (em 12/12 foram 9 s; a base e o histórico cresceram com o balanço). É aceitável para relatório manual fora de live; **não serve para tela nem para rodar com frequência**. Antes de virar oferta de verdade, proponho gravar uma fotografia diária de madrugada, em etapa separada.
- Vendas registradas desde fev/2026; entradas e balanços desde jun/2026. Produto criado já com saldo pode não ter entrada: fica com data estimada.
- A simulação da dúvida 1 foi feita em cima desta mesma leitura; não houve segunda leitura.
- Código: `docs/campanhas/sql/oferta_tamanho.sql` (função `campanha_oferta_tamanho`; `campanha_lote_parado` virou uma casca compatível). Desfazer: `docs/campanhas/sql/lote_parado_DESFAZER.sql`.
