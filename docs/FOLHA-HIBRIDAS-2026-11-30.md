# Correção das híbridas — novembro/2026

Comparação em 30/11/2026, usando exatamente as mesmas 1.690 vendas elegíveis para o cálculo publicado (b8a53eddd) e o corrigido. Período: 01/11 00:00 até 30/11 23:59:59.999, America/Sao_Paulo. Os valores diferem do relatório anterior porque o banco continuou recebendo vendas/conclusões e opt-outs; não é comparação de fotografias de horários distintos.

| Pessoa | Total publicado | Total corrigido | % meta | Degrau | Comissão antes → depois |
|---|---:|---:|---:|---:|---:|
| Jessica | R$ 197.977,52 | R$ 398.473,69 | s/ meta | — | R$ 0,00 → R$ 0,00 |
| Vitoria A | R$ 103.399,05 | R$ 103.399,05 | 121,65% | 120% | R$ 1.550,99 → R$ 1.550,99 |
| Emilly | R$ 94.316,91 | R$ 94.316,91 | 110,96% | 110% | R$ 1.131,80 → R$ 1.131,80 |
| Viviane | R$ 87.477,18 | R$ 87.477,18 | 102,91% | 100% | R$ 874,77 → R$ 874,77 |
| Valéria | R$ 10.167,70 | R$ 10.167,70 | 92,43% | 90% | R$ 71,17 → R$ 71,17 |
| Nayra | R$ 4.550,46 | R$ 4.550,46 | 56,88% | — | R$ 0,00 → R$ 0,00 |
| Maria Eduarda | R$ 220,00 | R$ 220,00 | 7,33% | — | R$ 0,00 → R$ 0,00 |
| Loja física | R$ 0,00 | R$ 0,00 | s/ meta | — | R$ 0,00 → R$ 0,00 |
| Live Shopping | R$ 0,00 | R$ 0,00 | s/ meta | — | R$ 0,00 → R$ 0,00 |
| Kewiny | R$ 0,00 | R$ 0,00 | s/ meta | — | R$ 0,00 → R$ 0,00 |

Somente Jessica/híbrida mudou. Foi comparado o objeto completo de cada pessoa não híbrida (canais, cotas/eventos, meta, degraus, comissão e remuneração) e todas ficaram idênticas. Não houve alteração de vendas, cadastros, metas, opt-outs ou pagamentos.

## Cartões

- Live perola: R$ 211.144,07; cota de loja R$ 69.203,75.
- Live site: R$ 197.327,36; cota de loja R$ 0,00.
- Live Centro: R$ 0,00 no período; cartão continua visível.
- Total: R$ 207.611,26 → R$ 408.471,43.
- O total e os cartões agora incluem também as lives atribuídas diretamente a uma vendedora real; as cotas não mudam (Pérola: pool antigo R$ 207.611,26, mais R$ 3.532,80 de lives diretas no cartão). Site/Live não gera cota nem crédito direto às vendedoras de loja.
- Jessica recebe R$ 398.473,69, e não o total bruto de R$ 408.471,43: os opt-outs por evento dela continuam aplicados.

## Comissão de Jessica — somente investigação
- receives_all_lives ativa; manual_goal_value vazio. Salário fixo R$ 2.500,00, gratificação 0%. Não existe percentual fixo de comissão para híbridas no modelo/código verificados.
- Há metas históricas de julho (R$ 55 mil), agosto (R$ 60 mil), setembro (R$ 120 mil) e outubro (R$ 320 mil), todas com períodos fechados antes de novembro. Nenhuma meta aplicável a novembro.
- Fórmula atual: maior percentual da escala atingido pela meta; sem meta aplicável, percentual e comissão = zero. Precisa de decisão de Matthews sobre meta de novembro ou uma regra fixa; nenhuma foi inventada ou aplicada.

## Cobertura das telas
- FOLHA/canais/CSV: POSPayrollTab usa computePayroll. Cartão Site explícito, Pérola/Centro e total; resumo inclui todas as lojas.
- Metas escalonadas: POSStoreScaledGoals lê todas as lojas, usa computePayroll e filtra pessoas vinculadas à loja; sem meta continua omitida.
- Ranking PDV: POSDashboard/loadPayrollTotals usa computePayroll e a mesma fonte de vendas.
- Detalhes/opt-outs: PayrollLiveEventsDialog consome liveEvents e mostra Site/Live, preservando as gravações existentes.
- Fonte: commissionSales mantém filtro de expedição concluída/data da conclusão para live com evento. Nenhuma função de banco, job, envio, push ou checkout mudou.

## Testes e limites
- Antes: 6 testes falharam reproduzindo a exclusão de Site/Live; depois: 28 testes de payroll/commissionSales passaram, incluindo live atribuída diretamente à híbrida sem duplicar o crédito.
- Comparação usa dados reais lidos por sessão autenticada; zero gravações.
- Navegação real /pos → Dashboard Geral → Folha confirmou proteção por senha. Cartões não foram conferidos com a Folha desbloqueada: não foi fornecida senha e a proteção não foi contornada.
- Sem publicação; toda a correção de cálculo/telas depende da próxima publicação.
