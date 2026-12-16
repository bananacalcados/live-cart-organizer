# Entradas de estoque — como cada tipo é classificado no excesso

Decisão do Matthews (15/12): "entrada nova dos últimos 30 dias" = só chegada real de mercadoria. "Conta" = o par é recém-chegado e sai do saldo antigo. Base: os tipos de lançamento de entrada mais frequentes dos últimos 120 dias (leitura leve de 15/12). A leitura final repete esta tabela completa, só com os últimos 30 dias.

A regra usada pela função: retorno de venda (tipo devolução/troca, cancelamento, motivo "Devolução…" ou "Troca PDV…") → não conta; tipo balanço, ou sem tipo com motivo "Balanço…" → não conta; movimentação interna gravada como transferência (seção 2b) → não conta; todo o resto → conta.

## 1. Entrada de mercadoria — CONTA

| Motivo gravado | Tipo gravado | Lançamentos | Pares | Último |
| --- | --- | --- | --- | --- |
| Entrada por etiquetas (lote ##) | entrada | 577 | 1620 | 2026-12-15 |
| Entrada por grade (Grade Baixa - # pares #x) | entrada | 414 | 1056 | 2026-11-11 |
| Entrada NF # item # | entrada | 78 | 247 | 2026-12-15 |
| Entrada por grade (Grade Alta - # pares #x +  | entrada | 60 | 156 | 2026-10-26 |
| Entrada por grade (Grade Alta - # pares #x) | entrada | 60 | 120 | 2026-11-11 |
| Entrada inicial do cadastro do produto | entrada | 63 | 110 | 2026-11-27 |
| (nulo) | entrada | 41 | 41 | 2026-10-29 |
| Entrada por grade (Grade ALTA - FEM # pares # | entrada | 20 | 24 | 2026-09-26 |
| Entrada por grade (Grade Baixa FEM - # pares  | entrada | 10 | 12 | 2026-10-21 |
| Produto disponivel | entrada | 1 | 1 | 2026-10-14 |
| produto disponivel | entrada | 1 | 1 | 2026-10-14 |
| transferencia | entrada | 1 | 1 | 2026-12-03 |
| Venda para o perola | entrada | 1 | 1 | 2026-10-10 |

## 2. Transferência real entre lojas — CONTA

| Motivo gravado | Tipo gravado | Lançamentos | Pares | Último |
| --- | --- | --- | --- | --- |
| Transferência T-# (Loja Perola → Loja Centro) | transferencia | 82 | 114 | 2026-12-15 |
| Transferência T-# (Loja Centro → Loja Perola) | transferencia | 35 | 38 | 2026-12-15 |

## 2b. Movimentação interna gravada como transferência — NÃO conta (decisão de 16/12)

Não conta como chegada no excesso e não reinicia o relógio do lote parado. É tratada como a devolução: par antigo que mudou de cadastro.

| Motivo gravado | Tipo gravado | Lançamentos | Pares | Último |
| --- | --- | --- | --- | --- |
| Movimento da Site/Live redirecionado para a P | transferencia | 85 | 85 | 2026-12-15 |
| Reserva de pedido pendente movida da Site/Liv | transferencia | 26 | 41 | 2026-11-23 |
| Unificação de cadastro duplicado (saldo vindo | transferencia | 15 | 22 | 2026-12-03 |
| Movimento de cadastro duplicado redirecionado | transferencia | 2 | 7 | 2026-12-15 |
| Unificação de cadastro duplicado: saldo movid | transferencia | 5 | 6 | 2026-12-03 |
| Saldo da Site/Live movido para a Pérola (#/#) | transferencia | 4 | 4 | 2026-11-23 |
| Unificação de cadastro duplicado: saldo fanta | transferencia | 3 | 3 | 2026-12-03 |

**Como a função reconhece (não é só o texto):** tipo gravado `transferencia` **e** lançada pelo sistema (sem usuário) **e** sem número oficial de transferência (`Transferência T-nnn`) **e** origem Site/Live ou cadastro duplicado no motivo. Os quatro juntos. Transferência feita pela equipe sai sempre com usuário e número T-nnn; os redirecionamentos saem dos gatilhos `site_live_redirect_stock` e `orphan_redirect_stock` (usuário "Sistema"). Conferido em 16/12: 0 transferências T-nnn sem usuário e 0 lançamentos de usuário sem T-nnn. Lançamento antigo "Transferência entre lojas (Loja Centro → Loja Perola)" sem número continua contando (é troca de mercadoria entre lojas de verdade). Qualquer transferência nova do sistema que não cite Site/Live nem cadastro duplicado continua contando (lado cauteloso).

**Tempo parado quando o par veio por movimentação interna:** vale o histórico do próprio cadastro na loja onde o par está: conta desde a última venda daquele tamanho ali (ou da última chegada real sobre zerado; sem nenhum histórico, desde o primeiro movimento, marcado como data estimada). Se o par chegou mais de 30 dias depois dessa data, o lote nasce no dia em que ele chegou, igual à devolução tardia. **O histórico do cadastro/loja de origem NÃO foi somado**, porque não é comprovável hoje: a Site/Live é saldo virtual (não tem prateleira nem tempo parado próprio) e, na unificação de cadastro duplicado, a origem só aparece no texto do motivo. Dos 24 lançamentos internos sobre tamanho zerado já feitos, 17 caíram em cadastro que já tinha histórico e 13 têm o lançamento de saída gêmeo no mesmo instante. Hoje são 19 variações com saldo nessa situação; a foto da madrugada mostra como cada uma ficou.

## 3. Balanço / contagem — NÃO conta (decisão 1)

| Motivo gravado | Tipo gravado | Lançamentos | Pares | Último |
| --- | --- | --- | --- | --- |
| Balanço por etiquetas (lote ##) | balanco | 1135 | 2585 | 2026-12-15 |
| Balanço multi-loja (Catálogo Unificado) | balanco | 265 | 542 | 2026-11-18 |
| Zeramento do saldo virtual da loja Site/Live  | balanco | 226 | 432 | 2026-11-23 |
| Balanço para # | balanco | 88 | 167 | 2026-12-15 |
| Balanço para # | (vazio) | 56 | 96 | 2026-10-26 |
| CORRECAO | balanco | 17 | 50 | 2026-09-21 |
| CHEGADA | balanco | 5 | 18 | 2026-09-04 |
| correcao | balanco | 5 | 10 | 2026-09-11 |
| troca | balanco | 2 | 8 | 2026-10-22 |
| disponivel na loja | balanco | 2 | 2 | 2026-10-15 |
| disponivel no centro | balanco | 2 | 2 | 2026-10-15 |
| # | balanco | 1 | 1 | 2026-12-04 |
| disponivel | balanco | 1 | 1 | 2026-10-14 |
| produto disponivel no centro | balanco | 1 | 1 | 2026-10-14 |
| Modelo nao consta em estoque mais ppossui # p | balanco | 1 | 1 | 2026-10-10 |
| DISPONIVEL NO CENTRO | balanco | 1 | 1 | 2026-10-29 |
| Venda para o perola | balanco | 1 | 0 | 2026-10-10 |
| venda no perola | balanco | 1 | 0 | 2026-10-10 |

## 4. Retorno de venda — NÃO conta (par antigo voltando)

| Motivo gravado | Tipo gravado | Lançamentos | Pares | Último |
| --- | --- | --- | --- | --- |
| sale_cancelled | (vazio) | 227 | 227 | 2026-12-15 |
| expedicao_item_removido | devolucao | 212 | 212 | 2026-12-15 |
| Devolução troca (retorno vendável) | (vazio) | 135 | 135 | 2026-11-11 |
| Devolução devolucao (retorno vendável) | entrada | 133 | 133 | 2026-12-12 |
| Devolução troca (retorno vendável) | entrada | 114 | 114 | 2026-12-14 |
| expedicao_pedido_excluido | devolucao | 102 | 102 | 2026-12-15 |
| Venda excluída no PDV | devolucao | 9 | 9 | 2026-12-02 |
| Troca PDV – (nome do produto) | entrada | 9 | 9 | 2026-12-14 |
| Devolução devolucao (retorno vendável) | (vazio) | 8 | 8 | 2026-11-12 |
| expedicao_edicao_itens | devolucao | 1 | 1 | 2026-10-05 |

## 5. Ajuste e estorno — CONTA (decisão 4, lado cauteloso)

| Motivo gravado | Tipo gravado | Lançamentos | Pares | Último |
| --- | --- | --- | --- | --- |
| Ajuste direto sem classificação (blindagem au | ajuste | 166 | 271 | 2026-11-21 |
| Estorno da sincronização do master de #/# #:# | ajuste | 40 | 165 | 2026-11-21 |
| Estorno parcial do lote ## (só Branco Off — c | ajuste | 9 | 90 | 2026-11-20 |
| Estorno do lote de etiquetas ## | ajuste | 19 | 67 | 2026-11-22 |
| Estorno de baixa duplicada (mesma venda baixa | ajuste | 5 | 5 | 2026-11-23 |
| Desfaz estorno indevido de hoje (a entrada em | ajuste | 1 | 1 | 2026-11-27 |

## 6. Sem tipo gravado — CONTA (lado cauteloso)

| Motivo gravado | Tipo gravado | Lançamentos | Pares | Último |
| --- | --- | --- | --- | --- |
| Ajuste manual via Estoque | (vazio) | 3 | 3 | 2026-11-03 |
| venda perola (Loja Centro → Loja Perola) | (vazio) | 2 | 2 | 2026-10-14 |
| venda vitoria (Loja Centro → Loja Perola) | (vazio) | 1 | 1 | 2026-10-14 |
| Transferência entre lojas (Loja Centro → Loja | (vazio) | 1 | 1 | 2026-09-08 |
| Venda no Centro Naira (Loja Perola → Loja Cen | (vazio) | 1 | 1 | 2026-08-28 |

## Pontos para o Matthews conferir

1. **Movimentos internos gravados como transferência**: decidido em 16/12 ("ok, concordo"): deixam de contar como chegada e de reiniciar o relógio. Ver seção 2b.
2. **Balanços digitados como chegada** (motivos "CHEGADA", "disponivel na loja", "produto disponivel no centro"): foram lançados pela tela de balanço, então **não contam**. São antigos (set/out) e já não caem na janela de 30 dias.
3. **"Entrada inicial do cadastro do produto"** conta como entrada de mercadoria.
4. **"Troca PDV – …"** é gravada como entrada, mas é o par da cliente voltando: passei a tratar como retorno (não conta e não reinicia o relógio), igual às outras devoluções.
5. **"Zeramento do saldo virtual da loja Site/Live"** é balanço: não conta.
