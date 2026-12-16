# Ofertas por tamanho — decisões de 16/12/2026

Matthews respondeu "ok, concordo" para: (1) movimentação interna deixar de contar como chegada e de reiniciar o relógio; (2) campo "número que calça" (registro em `docs/live/NUMERO-QUE-CALCA-2026-12-16.md`); (3) fotografia diária do cálculo de madrugada. Tudo aditivo e leve; a leitura completa não foi rodada no expediente.

## 1. Movimentação interna (migrações 0428 e 0429)
- Função de leitura `campanha_oferta_tamanho` (SQL em `sql/oferta_tamanho.sql`): redirecionamento da Site/Live para a Pérola, reserva/saldo movido da Site/Live e unificação/redirecionamento de cadastro duplicado não contam como chegada no excesso nem reiniciam o relógio do lote parado. Transferência real entre lojas continua contando. Critério e tempo parado em `CLASSIFICACAO-ENTRADAS.md` (seção 2b).
- Coluna nova só informativa: `entradas_internas_30d`.
- Provas (`sql/oferta_tamanho_PROVA.sql`, dados fictícios desfeitos): 63 grupos passaram (57 anteriores + I1 a I6).
- Definição anterior guardada em `_backup_function_defs` (`…@2026-12-16-oferta-tamanho`).
- Efeito nos números reais: só aparece na primeira foto (madrugada de 17/12). Na leitura de 15/12 eram 48 variações / 77 pares contados como chegada interna e 19 variações com relógio reiniciado.

## 2. Fotografia diária (migração 0430)
- Tabela `campanha_oferta_snapshot`: uma linha por variação+loja por dia (`snapshot_date`, horário de Brasília), com todas as colunas da leitura + `lido_em`. Leitura só admin; escrita só servidor; fora do tempo real; sem gatilhos.
- Rotina `campanha_oferta_snapshot_run()`, agendada como `campanha-oferta-snapshot-diaria`: **03:48 de Brasília** (06:48 UTC), com novas tentativas às 04:48 e 05:48. Longe do `wa-conv-reconcile-nightly` (01:15 de Brasília) e 11 minutos depois do recálculo de classificação (03:37).
  - Já tem a foto do dia → sai na hora (as tentativas das 04:48/05:48 viram uma consulta de uma linha).
  - Disparo saindo, envio em massa da live na fila/rodando ou recálculo de classificação ainda em execução → pula e fica para a tentativa da hora seguinte. Não há consulta repetida fora desses três horários.
  - Grava a foto e apaga fotos com mais de 14 dias.
- Leituras leves para as telas futuras: `campanha_oferta_snapshot_latest(loja, regra, limite, início)` (paginada, teto 200) e `campanha_oferta_snapshot_resumo()` (totais por loja, regra e desconto).
- Provas (`sql/oferta_snapshot_PROVA.sql`): pula com disparo em andamento; não repete com a foto do dia gravada; lista e resumo leem a foto mais recente. **Não provado ainda:** a gravação real e o apagamento dos 14 dias (dependem da leitura pesada) — conferir na manhã de 17/12.

## Conferir em 17/12
```sql
select snapshot_date, min(lido_em) lido_em, count(*) variacoes,
       count(*) filter (where regra_aplicada='lote_parado') lote, count(*) filter (where regra_aplicada='excesso') excesso,
       count(*) filter (where entradas_internas_30d > 0) com_interno
from campanha_oferta_snapshot group by 1 order by 1 desc;
```

## Desfazer
`backup/oferta_2026-12-16_DESFAZER.sql` (bloco A: rotina e foto; bloco B: regra anterior da função).
