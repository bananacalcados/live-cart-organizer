-- Cadastro da live — Etapa 2: comparar, por live, quem confirma o cadastro
-- com a tela sem produtos (chave ligada) x com produtos (chave desligada).
-- Somente leitura. Mesmas contas da auditoria de 15/12: viu a tela -> preencheu -> enviou a mensagem.
--  tela_sem_produto      = a cliente abriu o cadastro com a chave ligada (carimbo gravado na hora, não muda se a chave for trocada depois)
--  tinha_pedido_na_tela  = já existia pedido aberto dela quando abriu o cadastro (é o grupo que a mudança afeta)
-- Ajuste o intervalo de dias conforme as lives que quiser comparar.
with ev as (
  select id, name, start_date, self_service_hide_order_on_registration as chave_agora
  from public.events
  where operation_mode = 'whatsapp_autoatendimento' and created_at > now() - interval '30 days'
), a as (
  select e.name as live, e.chave_agora,
    coalesce(x.metadata->>'hide_order_screen','false') = 'true' as tela_sem_produto,
    (x.viewed_product_at is not null) as tinha_pedido_na_tela,
    count(*) as viram_a_tela,
    count(*) filter (where x.registered_at is not null) as preencheram,
    count(*) filter (where x.whatsapp_confirmed_at is not null) as enviaram_a_mensagem
  from ev e join public.live_selfservice_accesses x on x.event_id = e.id
  group by 1,2,3,4)
select live, chave_agora, tela_sem_produto, tinha_pedido_na_tela, viram_a_tela, preencheram, enviaram_a_mensagem,
  round(100.0 * preencheram / nullif(viram_a_tela,0)) as pct_preencheu,
  round(100.0 * enviaram_a_mensagem / nullif(viram_a_tela,0)) as pct_confirmou,
  preencheram - enviaram_a_mensagem as preencheu_e_nao_enviou
from a order by live, tinha_pedido_na_tela desc, tela_sem_produto;
