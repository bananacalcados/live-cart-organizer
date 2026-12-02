# Correção de acesso da Folha — plano em fases

## 1. O que está aberto hoje (conferido nas políticas reais)
Todas abaixo têm uma única política "qualquer usuário logado lê e grava tudo" (USING true / CHECK true):

| Tabela | Dado sensível | Risco |
|---|---|---|
| pos_commission_people | salário base, gratificação %, provisões 13º/férias/aviso, encargos, meta manual | qualquer funcionária lê salário de todas e pode alterar o próprio |
| pos_payroll_period_entries | horas extras, valor de extra, bônus | criar/alterar extra/bônus de qualquer pessoa |
| pos_commission_scale | faixas de comissão | mudar % da comissão |
| pos_commission_people_sellers | vínculo pessoa ↔ vendedora | desviar vendas de outra para si |
| pos_commission_live_participants / _live_event_optouts | rateio de live | entrar/sair do rateio |
| pos_sellers | PIN da vendedora, telefone, gerente | PIN de todas lido no navegador; qualquer um vira gerente ou troca PIN |
| pos_seller_commissions / pos_seller_commission_tiers | comissões antigas | sem uso no código atual; gravação livre |
| pos_goals / pos_goal_progress / monthly_goals | metas | alterar meta muda a comissão |
| pos_seller_tasks / pos_seller_task_instances | tarefas | baixo (operacional) |

Ponto mais grave: o painel privado da vendedora baixa o PIN de todas e compara no navegador.

## 2. Quem usa hoje
- Cadastro da Folha, extras, faixas, rateio: Folha (POSPayrollTab), Dashboard do PDV (POSDashboard), metas escalonadas da loja (POSStoreScaledGoals), diálogo de lives da Folha.
- pos_sellers: ~45 telas (PDV, vendas, trocas, expedição, clientes, tarefas, metas, WhatsApp do PDV e mobile, marketing/campanhas, Admin de equipe) e ~12 funções de servidor (campanhas, tarefas, atribuição, Link Page, Telegram financeiro, Tiny). As funções de servidor usam a chave de serviço e não são afetadas.
- PIN: só POSConfig (editar) e POSSellerPrivatePanel (entrar).
- pos_goals: Config, Folha, metas, Dashboard Geral, vendas diárias, painel privado e agente de marketing.
- Antes da fase 1 vou rodar um levantamento final de views/RPCs que leem essas tabelas (inclusive SECURITY INVOKER) para não perder nenhum caminho.

## 3. Regra proposta por tabela
- Folha (people, entries, scale, people_sellers, rateio de live): leitura e gravação só admin; leitura do próprio registro pela vendedora com login (sem salário). Dashboard do PDV e metas escalonadas passam a ler um resumo por RPC sem salário/provisões.
- Salário, gratificação, provisões, extras: só admin, via RPC `folha_*`; nenhuma coluna crua para outros.
- pos_sellers: leitura continua para logados, mas por uma view/RPC sem pin_code e sem telefone; PIN conferido no servidor por RPC `seller_verify_pin` (tentativas limitadas) e trocado por RPC só admin/gerente da loja; gravação de is_manager/linked_user_id só admin.
- Metas: leitura para logados (o PDV mostra), gravação só admin/gerente da loja.
- Tarefas: mantém leitura; gravação por admin/gerente (decidir na fase 5).
- Demais logados: nada nas tabelas da Folha.

## 4. Fases (cada uma reversível)
1. Fase 1 — PIN: criar RPC de conferência e de troca de PIN; trocar POSSellerPrivatePanel e POSConfig para usá-las. Nada é fechado ainda. Teste: entrar no painel privado com PIN certo/errado.
2. Fase 2 — leitura segura de vendedoras: view sem PIN/telefone; revogar só a coluna pin_code do front. Rollback: devolver o grant da coluna.
3. Fase 3 — RPCs da Folha (admin) e resumo sem salário para Dashboard do PDV/metas escalonadas; migrar essas 4 telas. Políticas ainda abertas.
4. Fase 4 — fechar políticas da Folha (admin-only + próprio sem salário). Rollback: recriar a política aberta (script pronto).
5. Fase 5 — fechar gravação de pos_sellers, metas e tarefas (admin/gerente da loja).
6. Fase 6 — tabelas antigas sem uso (seller_commissions/tiers): só admin.

Cada fase: teste antes/depois com 4 perfis (usuário comum, vendedora no PDV, gerente, admin) e conferência de que os totais da Folha batem com o mês anterior. Publicação só com sua autorização, e cada fase de fechamento só depois da tela nova publicada.

## 5. Riscos e como detectar
- PDV em loja: lista de vendedoras/PIN parar de carregar → teste no preview e logo após publicar abrir PDV de cada loja.
- Comissão/Dashboard do PDV zerar por falta de leitura → comparar valores antes/depois.
- Folha abrir vazia para quem não é admin (esperado) — confirmar quem hoje usa a Folha sem ser admin.
- Mobile do PDV e WhatsApp do PDV (seletor de vendedora) → abrir e trocar de vendedora.
- Tarefas e campanhas: rodam no servidor, sem efeito; conferir uma execução.
- Bundle antigo no navegador após fechar → por isso fechamento só depois da tela publicada e recarregada.
- Monitorar erros "permission denied" nos logs nas primeiras horas.

## 6. Estimativa
- Banco: ~8 RPCs, 1–2 views, ~14 políticas trocadas, revogação de 1 coluna, scripts de rollback.
- Front: ~6 telas alteradas (painel privado, Config, Folha, Dashboard do PDV, metas escalonadas, diálogo de lives); demais ~40 telas de vendedora sem mudança (só deixam de receber o PIN).

## Pergunta em aberto
Quem além de admin precisa abrir a Folha hoje?
