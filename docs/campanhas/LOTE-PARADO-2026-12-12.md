# Lote parado por tamanho — relatório de conferência (12/12/2026)

Relatório gerado às **07:24 UTC**. Às 07:23 UTC não havia live no ar nem disparo em andamento.
Nenhum preço, estoque, pedido, carrinho, oferta, disparo, trigger ou tabela existente foi alterado. Nenhuma rotina automática foi criada.

## O que foi construído

- Função `public.campanha_lote_parado(p_retorno_reposicao boolean, p_now timestamptz default now())`, somente leitura (`STABLE`).
- Acesso: administrador autenticado ou sistema (`service_role`). Usuário comum é barrado; anônimo não recebe execução.
- O primeiro parâmetro é obrigatório para não esconder a decisão sobre devolução/troca/cancelamento.
- Código: `docs/campanhas/sql/lote_parado.sql`. Prova: `docs/campanhas/sql/lote_parado_PROVA.sql`.
- Desfazer: aplicar `docs/campanhas/sql/lote_parado_DESFAZER.sql` (remove somente a função nova).

## Regra calculada

- Recorte: variação ativa com saldo > 0, em loja ativa e não simulada. Foram 2.291 linhas: 1.555 na Pérola e 736 no Centro; Site/Live está zerada.
- Venda: saída `movement_type=venda` em `pos_stock_adjustments`. O código confirma que Site/Live baixa da Pérola.
- O lote nasce depois de 30 completos com saldo e sem venda, com a quantidade que existia nesse instante.
- Entrada sem passar por zero não aumenta o lote. Zero seguido de nova evidência positiva reinicia o relógio.
- Vendas posteriores descontam o lote sem reiniciar a faixa. Lote zerado sai mesmo havendo pares novos.
- Faixas: mais de 30/60/90/180 dias = 10%/15%/25%/50%. O custo limita o desconto; desconto efetivo zero fica fora.
- Sem custo ou custo zero: fora e identificado como `sem_custo`.
- Foto: `product_color_photos`, pela chave `erp_photo_color_key`, com fallback para `geral`.
- Data estimada: criação do produto ou primeira evidência quando não há data comprovada de início.

## Dois cenários, sem decidir devolução pelo Matthews

**Cenário A:** devolução/troca/cancelamento **não** reinicia o relógio. **Cenário B:** reinicia.
A escolha muda **49 variações**: 4 ficam elegíveis só no A e 11 só no B.

| Medida | A: retorno não reinicia | B: retorno reinicia |
| --- | --- | --- |
| Variações elegíveis | 1028 | 1035 |
| Pares restantes nos lotes* | 2190 | 2199 |
| Valor a preço cheio* | R$ 346.884,09 | R$ 348.424,00 |
| Valor com desconto* | R$ 244.107,30 | R$ 245.316,71 |
| Elegíveis com data estimada | 570 | 553 |
| Elegíveis sem foto | 496 | 496 |
| Barradas pelo piso (desconto zero) | 0 | 0 |
| Sem custo, fora | 90 | 91 |
| Lote zerado, fora | 38 | 31 |
| Restante do lote maior que o saldo* | 90 | 89 |

\* Os totais seguem literalmente a regra “somente venda desconta o lote”. Há 90 variações no A com balanço/transferência/saída manual que deixaram o saldo atual menor que o restante calculado; precisam da decisão da dúvida 2 antes de virar oferta.

## Totais por faixa

### Cenário A

| Faixa | Variações | Pares | Preço cheio | Com desconto | Data estimada | Sem foto |
| --- | --- | --- | --- | --- | --- | --- |
| 10% | 116 | 281 | R$ 66.137,19 | R$ 59.523,19 | 37 | 28 |
| 15% | 182 | 396 | R$ 62.946,04 | R$ 53.503,54 | 82 | 98 |
| 25% | 270 | 771 | R$ 88.284,27 | R$ 66.211,77 | 108 | 110 |
| 50% | 460 | 742 | R$ 129.516,59 | R$ 64.868,80 | 343 | 260 |

### Cenário B

| Faixa | Variações | Pares | Preço cheio | Com desconto | Data estimada | Sem foto |
| --- | --- | --- | --- | --- | --- | --- |
| 10% | 116 | 283 | R$ 66.327,17 | R$ 59.694,17 | 24 | 27 |
| 15% | 183 | 397 | R$ 63.206,03 | R$ 53.724,53 | 81 | 98 |
| 25% | 276 | 777 | R$ 89.374,21 | R$ 67.029,21 | 105 | 111 |
| 50% | 460 | 742 | R$ 129.516,59 | R$ 64.868,80 | 343 | 260 |

## Totais por gênero

### Cenário A

| Gênero | Variações | Pares | Preço cheio | Com desconto | Data estimada | Sem foto |
| --- | --- | --- | --- | --- | --- | --- |
| Feminino | 576 | 1173 | R$ 225.907,28 | R$ 160.945,02 | 272 | 238 |
| Infantil | 37 | 88 | R$ 6.029,12 | R$ 4.234,72 | 29 | 37 |
| Masculino | 96 | 110 | R$ 26.668,90 | R$ 14.649,67 | 87 | 47 |
| Menino | 14 | 25 | R$ 2.089,75 | R$ 1.741,25 | 11 | 14 |
| Sem gênero | 165 | 525 | R$ 51.556,73 | R$ 40.602,81 | 74 | 57 |
| Unissex | 140 | 269 | R$ 34.632,31 | R$ 21.933,83 | 97 | 103 |

### Cenário B

| Gênero | Variações | Pares | Preço cheio | Com desconto | Data estimada | Sem foto |
| --- | --- | --- | --- | --- | --- | --- |
| Feminino | 585 | 1184 | R$ 228.167,17 | R$ 162.802,41 | 263 | 239 |
| Infantil | 37 | 88 | R$ 6.029,12 | R$ 4.234,72 | 29 | 37 |
| Masculino | 96 | 110 | R$ 26.668,90 | R$ 14.649,67 | 86 | 47 |
| Menino | 14 | 25 | R$ 2.089,75 | R$ 1.741,25 | 11 | 14 |
| Sem gênero | 164 | 524 | R$ 51.196,74 | R$ 40.278,82 | 68 | 56 |
| Unissex | 139 | 268 | R$ 34.272,32 | R$ 21.609,84 | 96 | 103 |

## Caso citado: 9060 bege 35

- Produto: **TENIS FEMININO NEW BALANCE 9060 BEATRIZ - Bege 35**, Pérola, SKU pai `100248`.
- Saldo atual: **11 pares**; custo **R$ 90,00**; preço **R$ 459,99**; foto **sim**.
- Última venda: **07/12/2026 às 19:55 UTC**. Portanto estava há **4 dias sem vender** na data do relatório e **não forma lote**.
- Depois dessa venda houve entradas/devoluções sem o relógio completar 30 dias; nenhuma entra em lote porque ele ainda não existe.
- O resultado é o mesmo nos cenários A e B: `sem_lote_30_dias`.

## 40 maiores casos por pares restantes — cenário A

“Lote → rest.” mostra a quantidade congelada e o que sobrou depois das vendas. “Est.” = data estimada.

| # | Produto | Cor / tamanho | Loja | Saldo | Início / dias | Lote → rest. | Vend. | Faixa | Preço / custo → desconto | Efetivo | Foto / Est. |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Broches babuches - Amarelo P | Amarelo / P | Perola | 198 | 2026-09-11 / 91d | 198 → **198** | 0 | 25% | R$ 5,00 / R$ 0,50 → **R$ 3,75** | 25,0% | não / não |
| 2 | GPRO24C CHINELO GUARUJA ADULTO MAIS BOLSA CARAMELO LUISA - PRETO | PRETO / — | Perola | 24 | 2026-07-09 / 155d | 24 → **24** | 0 | 25% | R$ 69,99 / R$ 47,17 → **R$ 52,49** | 25,0% | sim / sim |
| 3 | GPRO24C CHINELO GUARUJA ADULTO MAIS BOLSA CARAMELO LUISA - CARAMELO | CARAMELO / — | Perola | 22 | 2026-08-14 / 119d | 23 → **23** | 0 | 25% | R$ 69,99 / R$ 47,17 → **R$ 52,49** | 25,0% | sim / não |
| 4 | 7142.101 TAMANCO MASSAGEADOR EM X MODARE - Caramelo 36 | Caramelo / 36 | Perola | 21 | 2026-04-18 / 237d | 26 → **20** | 6 | 50% | R$ 129,99 / R$ 42,07 → **R$ 65,00** | 50,0% | sim / não |
| 5 | 8556.100 CHINELO BEIRA RIO - Preto - 35/36 | Preto / 35/36 | Centro | 15 | 2026-04-15 / 240d | 15 → **15** | 0 | 50% | R$ 49,99 / R$ 16,37 → **R$ 25,00** | 49,99% | não / não |
| 6 | 7142.101 TAMANCO MASSAGEADOR EM X MODARE - Preto Camel 37 | Preto Camel / 37 | Perola | 8 | 2026-05-26 / 199d | 19 → **14** | 5 | 50% | R$ 129,99 / R$ 42,07 → **R$ 65,00** | 50,0% | sim / não |
| 7 | 7142.101 TAMANCO MASSAGEADOR EM X MODARE - Preto 36 | Preto / 36 | Perola | 14 | 2026-03-05 / 281d | 17 → **12** | 5 | 50% | R$ 129,99 / R$ 42,07 → **R$ 65,00** | 50,0% | sim / não |
| 8 | D6604 SANDALIA INFANTIL DANPER ZEUS - café 25 | café / 25 | Perola | 12 | 2026-07-30 / 134d | 12 → **12** | 0 | 25% | R$ 69,99 / R$ 36,01 → **R$ 52,49** | 25,0% | não / sim |
| 9 | D6604 SANDALIA INFANTIL DANPER ZEUS - PRETO 25 | PRETO / 25 | Perola | 12 | 2026-07-30 / 134d | 12 → **12** | 0 | 25% | R$ 69,99 / R$ 36,01 → **R$ 52,49** | 25,0% | não / sim |
| 10 | 7142.101 TAMANCO MASSAGEADOR EM X MODARE - Caramelo 35 | Caramelo / 35 | Perola | 13 | 2026-07-03 / 161d | 13 → **11** | 2 | 25% | R$ 129,99 / R$ 42,07 → **R$ 97,49** | 25,0% | sim / não |
| 11 | 7222.100 TAMANCO FEMININO TERAPEUTICO NAIRA - Nude 36 | Nude / 36 | Perola | 9 | 2026-05-08 / 217d | 12 → **8** | 4 | 50% | R$ 159,99 / R$ 53,33 → **R$ 80,00** | 50,0% | sim / não |
| 12 | 8394 Rasteira Renata Mello Soho | MARROM ESCURO / 37 | Perola | 8 | 2026-10-10 / 62d | 8 → **8** | 0 | 15% | R$ 119,99 / R$ 36,90 → **R$ 101,99** | 15,0% | sim / não |
| 13 | 626053 SANDALIA DE SALTO FEMININO ULTRACONFORTO THALIA - Preto - 36 | Preto / 36 | Perola | 7 | 2026-07-06 / 158d | 9 → **8** | 1 | 25% | R$ 359,99 / R$ 123,38 → **R$ 269,99** | 25,0% | sim / não |
| 14 | 7142.101 TAMANCO MASSAGEADOR EM X MODARE - Preto Camel 36 | Preto Camel / 36 | Perola | 13 | 2026-04-06 / 249d | 13 → **7** | 6 | 50% | R$ 129,99 / R$ 42,07 → **R$ 65,00** | 50,0% | sim / não |
| 15 | 7142.101 TAMANCO MASSAGEADOR EM X MODARE - Caramelo 34 | Caramelo / 34 | Perola | 9 | 2026-09-30 / 72d | 7 → **7** | 0 | 15% | R$ 129,99 / R$ 42,07 → **R$ 110,49** | 15,0% | sim / sim |
| 16 | 939020 TENIS FEMININO EVELYN - 36 - Mascavo | Mascavo / 36 | Centro | 7 | 2026-07-01 / 163d | 7 → **7** | 0 | 25% | R$ 459,99 / R$ 137,41 → **R$ 344,99** | 25,0% | não / não |
| 17 | TAMANCO FEMININO TERAPEUTICO PARA JOANETE CAMILA - 41 - Marrom | Marrom / 41 | Perola | 7 | 2026-10-03 / 69d | 7 → **7** | 0 | 15% | R$ 179,99 / R$ 63,00 → **R$ 152,99** | 15,0% | sim / não |
| 18 | TAMANCO FEMININO TERAPEUTICO PARA JOANETE CAMILA - 41 - Preto | Preto / 41 | Centro | 7 | 2026-02-26 / 288d | 7 → **7** | 0 | 50% | R$ 179,99 / R$ 63,00 → **R$ 90,00** | 50,0% | sim / não |
| 19 | 8556.100 CHINELO BEIRA RIO - Preto - 33/34 | Preto / 33/34 | Centro | 6 | 2026-09-09 / 93d | 7 → **7** | 0 | 25% | R$ 49,99 / R$ 16,37 → **R$ 37,49** | 25,01% | não / não |
| 20 | 405 TENIS FEMININO SLIP ON BANANA NATHALIA - 40 - Branco | Branco / 40 | Perola | 8 | 2026-06-06 / 188d | 6 → **6** | 0 | 50% | R$ 199,99 / R$ 62,90 → **R$ 100,00** | 50,0% | sim / não |
| 21 | 500344 SANDALIA ULTRACONFORTO PRA FASCITE E ESPORÃO LIVIA - 41 - Marrom | Marrom / 41 | Centro | 6 | 2026-02-25 / 290d | 6 → **6** | 0 | 50% | R$ 199,99 / R$ 79,91 → **R$ 100,00** | 50,0% | não / sim |
| 22 | 500344 SANDALIA ULTRACONFORTO PRA FASCITE E ESPORÃO LIVIA - 41 - Preto | Preto / 41 | Centro | 6 | 2026-02-25 / 290d | 6 → **6** | 0 | 50% | R$ 199,99 / R$ 79,91 → **R$ 100,00** | 50,0% | não / sim |
| 23 | 500344 SANDALIA ULTRACONFORTO PRA FASCITE E ESPORÃO LIVIA - 42 - Preto | Preto / 42 | Centro | 6 | 2026-05-07 / 218d | 6 → **6** | 0 | 50% | R$ 199,99 / R$ 79,91 → **R$ 100,00** | 50,0% | não / não |
| 24 | 8394 Rasteira Renata Mello Soho | Caramelo / 36 | Perola | 6 | 2026-10-08 / 64d | 6 → **6** | 0 | 15% | R$ 119,99 / R$ 36,90 → **R$ 101,99** | 15,0% | sim / sim |
| 25 | 8394 Rasteira Renata Mello Soho | Caramelo / 37 | Perola | 6 | 2026-10-08 / 64d | 6 → **6** | 0 | 15% | R$ 119,99 / R$ 36,90 → **R$ 101,99** | 15,0% | sim / sim |
| 26 | 8394 Rasteira Renata Mello Soho | MARROM ESCURO / 36 | Perola | 6 | 2026-10-08 / 64d | 6 → **6** | 0 | 15% | R$ 119,99 / R$ 36,90 → **R$ 101,99** | 15,0% | sim / sim |
| 27 | C0158 SANDALIA RASTEIRA JULIANA | Preto / 36 | Perola | 6 | 2026-10-27 / 45d | 6 → **6** | 0 | 10% | R$ 99,99 / R$ 47,57 → **R$ 89,99** | 10,0% | sim / sim |
| 28 | C0158 SANDALIA RASTEIRA JULIANA | Preto / 37 | Perola | 6 | 2026-10-27 / 45d | 6 → **6** | 0 | 10% | R$ 99,99 / R$ 47,57 → **R$ 89,99** | 10,0% | sim / sim |
| 29 | C30262 Sapatilha Anacapri Feminina Maria - | — / — | Perola | 6 | 2026-10-14 / 58d | 6 → **6** | 0 | 10% | R$ 209,99 / R$ 76,14 → **R$ 188,99** | 10,0% | não / sim |
| 30 | C30262 Sapatilha Anacapri Feminina Maria - | — / — | Perola | 6 | 2026-10-14 / 58d | 6 → **6** | 0 | 10% | R$ 209,99 / R$ 76,14 → **R$ 188,99** | 10,0% | não / sim |
| 31 | C30262 Sapatilha Anacapri Feminina Maria - | — / — | Perola | 6 | 2026-10-14 / 58d | 6 → **6** | 0 | 10% | R$ 209,99 / R$ 76,14 → **R$ 188,99** | 10,0% | não / sim |
| 32 | C30262 Sapatilha Anacapri Feminina Maria - | — / — | Perola | 6 | 2026-10-14 / 58d | 6 → **6** | 0 | 10% | R$ 209,99 / R$ 76,14 → **R$ 188,99** | 10,0% | não / sim |
| 33 | C30262 Sapatilha Anacapri Feminina Maria - Preto 37 | Preto / 37 | Perola | 6 | 2026-10-30 / 42d | 6 → **6** | 0 | 10% | R$ 159,99 / R$ 81,71 → **R$ 143,99** | 10,0% | sim / não |
| 34 | C30761 Tenis Feminino Anacapri Sintetico Luisa - Branco camel 36 | Branco camel / 36 | Perola | 6 | 2026-10-15 / 57d | 6 → **6** | 0 | 10% | R$ 279,99 / R$ 66,62 → **R$ 251,99** | 10,0% | sim / sim |
| 35 | Nike Importado Air Zoom - Preto 34 | Preto / 34 | Perola | 6 | 2026-11-05 / 36d | 6 → **6** | 0 | 10% | R$ 299,99 / R$ 55,00 → **R$ 269,99** | 10,0% | sim / não |
| 36 | Nike Importado Air Zoom - Preto 35 | Preto / 35 | Perola | 6 | 2026-10-22 / 50d | 10 → **6** | 4 | 10% | R$ 299,99 / R$ 55,00 → **R$ 269,99** | 10,0% | sim / não |
| 37 | Rasteira Confy Aurora - Nude 37 | Nude / 37 | Centro | 6 | 2026-06-05 / 189d | 6 → **6** | 0 | 50% | R$ 119,99 / R$ 34,00 → **R$ 60,00** | 50,0% | sim / sim |
| 38 | Rasteira Confy Aurora - Preto 37 | Preto / 37 | Centro | 6 | 2026-06-05 / 189d | 6 → **6** | 0 | 50% | R$ 119,99 / R$ 34,00 → **R$ 60,00** | 50,0% | sim / sim |
| 39 | Tênis Importado Spezial Adidas couro camurça - Preto 37 | Preto / 37 | Perola | 6 | 2026-11-04 / 37d | 6 → **6** | 0 | 10% | R$ 399,99 / R$ 82,00 → **R$ 359,99** | 10,0% | sim / não |
| 40 | 5469.141 SANDALIA FEMININA MOLECA CELINE - Branco Off 37 | Branco Off / 37 | Centro | 5 | 2026-07-01 / 163d | 7 → **6** | 1 | 25% | R$ 99,99 / R$ 32,27 → **R$ 74,99** | 25,0% | sim / não |

## Lista à parte: sem custo — cenário A

Estas **90 variações** ficam fora da oferta até ter custo maior que zero. No cenário B são 91.

| Produto | Cor / tamanho | Loja | Saldo | Dias | Lote | Restantes | Faixa | Preço | Foto / Est. |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 27419 CHINELO IPANEMA GLOW - Preto/Glitter - 35 | Preto/Glitter / 35 | Centro | 2 | 290 | 2 | 2 | 50% | R$ 39,99 | não / sim |
| 27419 CHINELO IPANEMA GLOW - Preto/Glitter - 37 | Preto/Glitter / 37 | Centro | 2 | 245 | 2 | 2 | 50% | R$ 39,99 | não / não |
| 5109.772 SANDALIA FEMININA MOLECA CECILIA - 35 | — / 35 | Perola | 2 | 237 | 3 | 2 | 50% | R$ 69,99 | não / não |
| C204 Sandalia Crical Infantil Masculina - Azul Marinho 31 | Azul Marinho / 31 | Perola | 2 | 59 | 2 | 2 | 10% | R$ 59,99 | não / sim |
| C204 Sandalia Crical Infantil Masculina - Azul Marinho 32 | Azul Marinho / 32 | Perola | 2 | 59 | 2 | 2 | 10% | R$ 59,99 | não / sim |
| C204 Sandalia Crical Infantil Masculina - Azul Marinho 33 | Azul Marinho / 33 | Perola | 2 | 59 | 2 | 2 | 10% | R$ 59,99 | não / sim |
| C204 Sandalia Crical Infantil Masculina - Preto 27 | Preto / 27 | Perola | 2 | 59 | 2 | 2 | 10% | R$ 59,99 | não / sim |
| C204 Sandalia Crical Infantil Masculina - Preto 31 | Preto / 31 | Perola | 2 | 59 | 2 | 2 | 10% | R$ 59,99 | não / sim |
| C204 Sandalia Crical Infantil Masculina - Preto 32 | Preto / 32 | Perola | 2 | 59 | 2 | 2 | 10% | R$ 59,99 | não / sim |
| C204 Sandalia Crical Infantil Masculina - Preto 33 | Preto / 33 | Perola | 2 | 59 | 2 | 2 | 10% | R$ 59,99 | não / sim |
| C30014 Rasteira Feminina Anacapri Julia - Prata Cristal 37 | Prata Cristal / 37 | Perola | 2 | 51 | 3 | 2 | 10% | R$ 189,99 | sim / não |
| C30014 Rasteira Feminina Anacapri Julia - Prata Cristal 38 | Prata Cristal / 38 | Perola | 2 | 55 | 2 | 2 | 10% | R$ 189,99 | sim / sim |
| C30346 Rasteira Salto Rasteiro Feminina Anacapri Lolla - Caramelo 35 | Caramelo / 35 | Perola | 2 | 55 | 2 | 2 | 10% | R$ 109,99 | não / sim |
| C30346 Rasteira Salto Rasteiro Feminina Anacapri Lolla - Caramelo 38 | Caramelo / 38 | Perola | 2 | 55 | 2 | 2 | 10% | R$ 109,99 | não / sim |
| Sandalia Feminina Rasteira De Brilho Naty - Marrom 34 | Marrom / 34 | Perola | 2 | 48 | 2 | 2 | 10% | R$ 79,99 | não / sim |
| Sandalia Feminina Rasteira De Brilho Naty - Marrom 35 | Marrom / 35 | Perola | 2 | 48 | 2 | 2 | 10% | R$ 79,99 | não / sim |
| Sandalia Feminina Rasteira De Brilho Naty - Marrom 36 | Marrom / 36 | Perola | 2 | 48 | 2 | 2 | 10% | R$ 79,99 | não / sim |
| Sandalia Feminina Rasteira De Brilho Naty - Marrom 37 | Marrom / 37 | Perola | 2 | 48 | 2 | 2 | 10% | R$ 79,99 | não / sim |
| Sandalia Feminina Rasteira De Brilho Naty - Preto 35 | Preto / 35 | Perola | 2 | 48 | 2 | 2 | 10% | R$ 79,99 | não / sim |
| Sandalia Feminina Rasteira De Brilho Naty - Preto 36 | Preto / 36 | Perola | 2 | 48 | 2 | 2 | 10% | R$ 79,99 | não / sim |
| Sandalia Feminina Rasteira De Brilho Naty - Preto 38 | Preto / 38 | Perola | 2 | 48 | 2 | 2 | 10% | R$ 79,99 | não / sim |
| Sandalia Feminina Rasteira De Brilho Naty - Preto 39 | Preto / 39 | Perola | 2 | 48 | 2 | 2 | 10% | R$ 79,99 | não / sim |
| Sandalia Salto Bloco B Confort Lucia - Caramelo 36 | Caramelo / 36 | Perola | 1 | 49 | 2 | 2 | 10% | R$ 159,99 | sim / não |
| Sandalia Salto Bloco B Confort Lucia - Preto 37 | Preto / 37 | Perola | 1 | 81 | 2 | 2 | 15% | R$ 159,99 | sim / não |
| Tenis Adidas Flet Julia - Off White 34 | Off White / 34 | Perola | 2 | 141 | 2 | 2 | 25% | R$ 319,99 | não / sim |
| Tenis Adidas Flet Julia - Off White 35 | Off White / 35 | Perola | 2 | 100 | 3 | 2 | 25% | R$ 319,99 | não / não |
| 11859 CHINELO CARTAGO ALABAMA D - 40 - Marrom | Marrom / 40 | Centro | 1 | 290 | 1 | 1 | 50% | R$ 79,99 | não / sim |
| 11859 CHINELO CARTAGO ALABAMA D - 42 - Marrom | Marrom / 42 | Centro | 1 | 290 | 1 | 1 | 50% | R$ 79,99 | não / sim |
| 2131.625 TENIS MOLEKINHA BABY NUVEM - 17... - 34 - Off White | Off White / 34 | Perola | 1 | 279 | 1 | 1 | 50% | R$ 179,99 | não / não |
| 2131.625 TENIS MOLEKINHA BABY NUVEM - 18 - Rosa | Rosa / 18 | Perola | 1 | 303 | 1 | 1 | 50% | R$ 89,99 | não / sim |
| 2276.214 TÊNIS BR SPORT PORTO LUIS - 41 - Preto | Preto / 41 | Perola | 1 | 129 | 1 | 1 | 25% | R$ 159,99 | não / não |
| 2424.102 SANDALIA INF MOLEKINHO - 32 - Marinho | Marinho / 32 | Perola | 1 | 303 | 1 | 1 | 50% | R$ 79,99 | não / sim |
| 2524.353 TENIS FEMININO INFANTIL PRETO VICK - Preto - 33 | Preto / 33 | Perola | 1 | 303 | 1 | 1 | 50% | R$ 99,99 | não / sim |
| 2548.207 SAPATILHA MOLEKINHA BALLET - 28 - Preto | Preto / 28 | Perola | 1 | 303 | 1 | 1 | 50% | R$ 79,99 | não / sim |
| 2548.207 SAPATILHA MOLEKINHA BALLET - 32 - Preto | Preto / 32 | Perola | 1 | 303 | 1 | 1 | 50% | R$ 79,99 | não / sim |
| 27203 SANDALIA IPANEMA GO STYLE BABY - 19 - Rosa | Rosa / 19 | Perola | 1 | 303 | 1 | 1 | 50% | R$ 39,99 | não / sim |
| 27419 CHINELO IPANEMA GLOW - Preto/Glitter - 33/34 | Preto/Glitter / 33/34 | Centro | 1 | 290 | 1 | 1 | 50% | R$ 39,99 | não / sim |
| 27419 CHINELO IPANEMA GLOW - Telha/Tartaruga - 33/34 | Telha/Tartaruga / 33/34 | Centro | 1 | 290 | 1 | 1 | 50% | R$ 39,99 | não / sim |
| 27419 CHINELO IPANEMA GLOW - Telha/Tartaruga - 35 | Telha/Tartaruga / 35 | Centro | 1 | 290 | 1 | 1 | 50% | R$ 39,99 | não / sim |
| 27419 CHINELO IPANEMA GLOW - Telha/Tartaruga - 36 | Telha/Tartaruga / 36 | Centro | 1 | 290 | 1 | 1 | 50% | R$ 39,99 | não / sim |
| 27419 CHINELO IPANEMA GLOW - Telha/Tartaruga - 38 | Telha/Tartaruga / 38 | Centro | 1 | 290 | 1 | 1 | 50% | R$ 39,99 | não / sim |
| 27419 CHINELO IPANEMA GLOW - Telha/Tartaruga - 39/40 | Telha/Tartaruga / 39/40 | Centro | 1 | 290 | 1 | 1 | 50% | R$ 39,99 | não / sim |
| 3047.0994 PAPETE IMPROVISO DEYSE - 39 | — / 39 | Centro | 1 | 290 | 1 | 1 | 50% | R$ 159,99 | não / sim |
| 500374 TAMANCO PICCADILLY JO - NUDE - 36 | NUDE / 36 | Perola | 1 | 303 | 1 | 1 | 50% | R$ 139,99 | não / sim |
| 5450.237 SANDALIA MOLECA RUTE - 34 - Ouro Rosado | Ouro Rosado / 34 | Centro | 1 | 290 | 1 | 1 | 50% | R$ 139,99 | não / sim |
| 5450.237 SANDALIA MOLECA RUTE - 34 - Preto | Preto / 34 | Centro | 1 | 290 | 1 | 1 | 50% | R$ 139,99 | não / sim |
| 5535.201 CHINELO MOLECA ROWSE - Nude - 34 | Nude / 34 | Centro | 1 | 290 | 1 | 1 | 50% | R$ 69,99 | não / sim |
| 5635.874.SAPATILHA MOLECA AMORA - 35 - Branco Off | Branco Off / 35 | Perola | 1 | 303 | 1 | 1 | 50% | R$ 59,99 | não / sim |
| 5772.100 TENIS INFANTIL MOLEKINHA - MARINHO - 27 | MARINHO / 27 | Perola | 1 | 198 | 1 | 1 | 50% | R$ 109,99 | não / não |
| 5808.107 TÊNIS MOLECA ALINE - 38 | — / 38 | Centro | 1 | 290 | 1 | 1 | 50% | R$ 189,99 | não / sim |
| 7142.106 TAMANCO FEMININO MASSAGEADOR MODARE - 34 - Avelã | Avelã / 34 | Perola | 1 | 160 | 1 | 1 | 25% | R$ 129,99 | sim / sim |
| 7174.105 TAMANCO FEMININO TERAPEUTICO VIVIANE - Preto - 34 | Preto / 34 | Centro | 1 | 46 | 1 | 1 | 10% | R$ 119,99 | não / não |
| 7174.105 TAMANCO FEMININO TERAPEUTICO VIVIANE - Preto - 35 | Preto / 35 | Perola | 1 | 72 | 1 | 1 | 15% | R$ 119,99 | não / não |
| 7199.104 CHINELO MODARE METALIZADO - 36 - PRETO | PRETO / 36 | Centro | 1 | 290 | 1 | 1 | 50% | R$ 109,99 | não / sim |
| 7208.101 PAPETE MODARE MANUELLA - 34 - Verde | Verde / 34 | Centro | 1 | 290 | 1 | 1 | 50% | R$ 149,99 | não / sim |
| 87051 SAPATENIS CASUAL JOTA PE VICTOR - PRETO/DARK BROWN - 37 | PRETO/DARK BROWN / 37 | Perola | 1 | 303 | 1 | 1 | 50% | R$ 299,99 | não / sim |
| BABUCHE MORMAII AD AZUL/LARANJA 12277 - 35 | — / 35 | Centro | 1 | 139 | 1 | 1 | 25% | R$ 99,99 | não / não |
| BABUCHE MORMAII AD AZUL/LARANJA 12277 - 35 | — / 35 | Perola | 1 | 139 | 1 | 1 | 25% | R$ 99,99 | não / não |
| BABUCHE MORMAII AD ROSA 12277 - 42 | — / 42 | Perola | 1 | 303 | 1 | 1 | 50% | R$ 99,99 | não / sim |
| BOLSA FEMININA SHARPAY - Caramelo | Caramelo / — | Centro | 1 | 290 | 1 | 1 | 50% | R$ 259,99 | não / sim |
| BOLSA FEMININA TOTE BAG ALICE - Sintético - Nude | Nude / Sintético | Centro | 1 | 290 | 1 | 1 | 50% | R$ 329,99 | não / sim |
| BX2429 TENIS JOGGER SINTETICO NUDE/BRANCO - 34 | — / 34 | Perola | 1 | 303 | 1 | 1 | 50% | R$ 129,99 | não / sim |
| C204 Sandalia Crical Infantil Masculina - Azul Marinho 30 | Azul Marinho / 30 | Perola | 1 | 59 | 1 | 1 | 10% | R$ 59,99 | não / sim |
| C204 Sandalia Crical Infantil Masculina - Preto 28 | Preto / 28 | Perola | 1 | 59 | 1 | 1 | 10% | R$ 59,99 | não / sim |
| C204 Sandalia Crical Infantil Masculina - Preto 29 | Preto / 29 | Perola | 1 | 59 | 1 | 1 | 10% | R$ 59,99 | não / sim |
| C204 Sandalia Crical Infantil Masculina - Preto 30 | Preto / 30 | Perola | 1 | 59 | 1 | 1 | 10% | R$ 59,99 | não / sim |
| C30346 Rasteira Salto Rasteiro Feminina Anacapri Lolla - Caramelo 34 | Caramelo / 34 | Perola | 1 | 55 | 1 | 1 | 10% | R$ 109,99 | não / sim |
| C30346 Rasteira Salto Rasteiro Feminina Anacapri Lolla - Caramelo 36 | Caramelo / 36 | Perola | 1 | 51 | 2 | 1 | 10% | R$ 109,99 | não / não |
| F01L00309 TENIS FILA GIORNO BEGE/PRETO - 37 | — / 37 | Perola | 1 | 303 | 1 | 1 | 50% | R$ 419,99 | não / sim |
| ME442 SANDALIA MISSISSIPI GABY - 36 - Preto | Preto / 36 | Perola | 1 | 274 | 1 | 1 | 50% | R$ 109,99 | não / não |
| ME622 SANDALIA MISSISSIPI MIRAI - 35 - PRETO | PRETO / 35 | Centro | 1 | 290 | 1 | 1 | 50% | R$ 139,99 | não / sim |
| ME622 SANDALIA MISSISSIPI MIRAI - 38 - VERMELHO | VERMELHO / 38 | Centro | 1 | 281 | 1 | 1 | 50% | R$ 139,99 | não / não |
| ME851 RASTEIRA MISSISSIPI MILY - 34 - Cristal | Cristal / 34 | Centro | 1 | 290 | 1 | 1 | 50% | R$ 139,99 | não / sim |
| MOCASSIM EM COURO FREEWAY PRETO - 36 | — / 36 | Perola | 1 | 303 | 1 | 1 | 50% | R$ 209,99 | não / sim |
| MOCASSIM FEMININO SINDY - 37 - Off White | Off White / 37 | Centro | 1 | 290 | 1 | 1 | 50% | R$ 89,99 | não / sim |
| MOCASSIM FREEWAY MALBEC - 36 | — / 36 | Perola | 1 | 303 | 1 | 1 | 50% | R$ 209,99 | não / sim |
| SANDALIA FEMININA BEIRA RIO AURORA - 36 - Branco | Branco / 36 | Centro | 1 | 290 | 1 | 1 | 50% | R$ 119,99 | não / sim |
| SANDALIA FEMININA BEIRA RIO AURORA - 39 - Branco | Branco / 39 | Centro | 1 | 290 | 1 | 1 | 50% | R$ 119,99 | não / sim |
| Sandalia Feminina Rasteira De Brilho Naty - Marrom 39 | Marrom / 39 | Perola | 1 | 48 | 1 | 1 | 10% | R$ 79,99 | não / sim |
| Sandalia Feminina Rasteira De Brilho Naty - Preto 34 | Preto / 34 | Perola | 1 | 48 | 1 | 1 | 10% | R$ 79,99 | não / sim |
| SANDALIA MASCULINA PEGADA PRETO 131286-03 - 44 | — / 44 | Perola | 1 | 303 | 1 | 1 | 50% | R$ 169,99 | não / sim |
| Sandalia Salto Bloco B Confort Lucia - Caramelo 34 | Caramelo / 34 | Perola | 1 | 126 | 1 | 1 | 25% | R$ 159,99 | sim / sim |
| Sandalia Salto Bloco B Confort Lucia - Preto 34 | Preto / 34 | Perola | 1 | 126 | 1 | 1 | 25% | R$ 159,99 | sim / sim |
| TENIS CASUAL INF SLIP ON BLITZZ PRETO I083 - 31/32 | — / 31 | Perola | 1 | 259 | 1 | 1 | 50% | R$ 79,99 | não / não |
| TENIS CASUAL OLLIE KINGS - BRANCO - 34 | BRANCO / 34 | Perola | 1 | 303 | 1 | 1 | 50% | R$ 149,99 | não / sim |
| TENIS CASUAL OLLIE WORKER2 PRETO - PRETO - 37 | PRETO / 37 | Perola | 1 | 303 | 1 | 1 | 50% | R$ 149,99 | não / sim |
| TENIS FEMININO FITNESS BOLD - 34 - Off White | Off White / 34 | Perola | 1 | 303 | 1 | 1 | 50% | R$ 359,99 | sim / sim |
| TENIS FEMININO FITNESS BOLD - 40 - Off White | Off White / 40 | Perola | 1 | 303 | 1 | 1 | 50% | R$ 359,99 | sim / sim |
| TENIS STAR CANO ALTO INF BLITZZ l150/1 - Branco - 27/28 | Branco / 27/28 | Perola | 1 | 231 | 1 | 1 | 50% | R$ 109,99 | não / não |
| Tênis Usaflex couro Elisa - 39 - Dourado | Dourado / 39 | Perola | 1 | 150 | 1 | 1 | 25% | R$ 299,99 | não / não |

## Provas com dados fictícios — tudo desfeito

A migração `0405_campanha_lote_parado_proof` executou os testes em subtransação desfeita. Conferência posterior: **0 lojas e 0 movimentos fictícios**.

1. 31 dias sem venda: lote de 4 e 10%.
2. Reposição sem zerar: lote continua 5 mesmo com saldo 8.
3. Zerou e repôs: relógio volta para 20 dias, sem lote.
4. Venda depois do lote: 5 → 4, mantendo 100 dias e 25%.
5. Lote zerado com 3 pares novos: sai da oferta.
6. 61/91/181 dias: 15%/25%/50%; piso segura R$ 94 e desconto efetivo 6%.
7. Piso com desconto zero fica fora; sem custo fica fora.
8. Transferência: origem zera e, ao receber reposição, recomeça; destino começa na transferência.
9. Sem movimento: usa criação e marca data estimada.
10. Devolução: cenários A e B produzem os resultados esperados, sem decisão escondida.

## Dúvidas de regra para o Matthews

1. **Devolução/troca/cancelamento que sai do zero conta como reposição?** A e B estão calculados; 49 variações mudam.
2. **Balanço, transferência ou saída manual depois do lote também desconta pares?** Hoje não, porque não é venda; por isso 90 variações no A têm restante maior que o saldo. Alternativa a confirmar: limitar o restante ao saldo atual ou descontar essas saídas.
3. **Zero seguido de saldo positivo por balanço/ajuste reinicia?** O cálculo atual reinicia, por ser nova evidência de saldo; devolução/troca/cancelamento ficou fora dessa decisão e separado nos cenários.
4. **Acessórios e cadastros sem cor/tamanho entram?** A regra atual inclui tudo que está ativo com saldo em `pos_products`; por isso aparecem broches, bolsas e linhas sem cor/tamanho no relatório.

## Limitações e desempenho

- Vendas registradas desde fev/2026; entradas/balanços desde jun/2026. Produto criado com saldo pode não ter entrada: esses casos ficam marcados como estimados.
- O histórico tem vendas com saldo negativo e correções; o cálculo usa `previous_stock/new_stock` como evidência, sem “corrigir” o passado.
- Não criei fotografia diária nem cron. A geração dos dois cenários, com top 40 e listas, levou **7,17 s** fora de live. Se isso virar consulta frequente em tela, proponho uma fotografia diária em etapa separada; para o relatório manual desta etapa não foi necessária.
- Nenhum navegador, cliente real, mensagem, checkout, PDV ou fluxo de live foi usado.
