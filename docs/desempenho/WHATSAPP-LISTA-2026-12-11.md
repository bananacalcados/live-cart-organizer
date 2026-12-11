# Lista de conversas do WhatsApp — diagnóstico e plano (11/12/2026)

Somente leitura. Não alterei código, banco, funções, crons nem configurações. Usei consultas leves e as estatísticas acumuladas desde o boot de 05/12.

## Resumo
1. **A consulta incremental lê a tabela inteira a cada chamada.** `whatsapp_conversations` tem 8.314 blocos (65 MB) e cada chamada lê em média 8.321. O índice `idx_wa_conv_updated_at` teve **0 usos**, e a tabela já levou **200.298 seq scans** para 200.038 chamadas. Com a data fixa no SQL, a mesma busca usa o índice e roda em **0,13 ms / 9 blocos**. Como a função recebe `p_since` como parâmetro, o planejador monta um plano genérico (UNION ALL + `OFFSET 0`) e escolhe varrer tudo.
2. **Os 223 mil UPDATEs vêm de uma rotina noturna, não de mensagens.** O cron `wa-conv-reconcile-nightly` (04:15 UTC, 01:15 em Brasília) regrava todas as conversas dos últimos 14 dias (~30 mil) com `updated_at = now()`, mesmo sem mudança. Nas últimas 24 h, 29.892 de 30.105 linhas atualizadas eram do horário das 01h. São 6 noites × ~30 mil = ~180 mil. O resto vem de status ✓✓ (o trigger de UPDATE mexe em `updated_at` mesmo quando a mensagem não é a última) e da limpeza das madrugadas.
3. **As chamadas de madrugada vêm do intervalo de 60 s do PDV.** O `POSWhatsApp` dispara uma incremental por instância da loja a cada 60 s enquanto a aba está "visível". Um computador ligado com o PDV aberto conta como visível mesmo com o monitor desligado. Depois do reconcile das 01:15, cada aba aberta recebe até 5.000 linhas "mudadas".
4. **`whatsapp_messages` está na publicação do tempo real, mas nenhuma tela escuta essa tabela** (0 ocorrências no código). O servidor decodifica o WAL de cada insert, update e delete dela, inclusive dos ~35 mil deletes do arquivamento, e não entrega nada a ninguém.

## PARTE 1 — Diagnóstico

### a) Quem pede a lista
| Tela | Arquivo | Origem | Coalescência | Chamadas por mensagem recebida (aba aberta) |
|---|---|---|---|---|
| PDV desktop (WhatsApp) | `src/components/pos/POSWhatsApp.tsx` | broadcast `wa_msg_inserts` (evento `wa_msg_insert`, vindo do trigger AFTER INSERT em whatsapp_messages) + **setInterval 60 s** + visibilitychange | janela de 4 s + throttle `BROADCAST_RELOAD_MIN_MS` + trava de requisição em andamento | **N** `get_conversations_since` (uma por instância da loja) e mais N no filtro "Disparo". Carga completa (`get_conversations_multi_json` + heads de grupos) a cada 10 min ou ao trocar filtro |
| Chat (`/chat`) | `src/pages/Chat.tsx` + `conversationSync.ts` | broadcast com debounce de 4 s; carga completa a cada 10 min (pausa com aba oculta) | debounce de 4 s | **2** (regular + disparo). Também recarrega a conversa aberta a cada 15 s |
| Fila WhatsApp da live | `src/components/events/LiveWhatsAppQueue.tsx` | broadcast com debounce de 4 s + **setInterval 20 s** + focus/visibilitychange | debounce de 4 s | **1 `get_conversations` COMPLETA** + loadZapMatches; mais 1 completa a cada 20 s |
| Celular PDV | `src/mobile/pdv/whatsapp/useMobileWhatsapp.ts` | broadcast com debounce de 750 ms, online e visibilitychange; **sem timer** | trava de requisição em andamento | 1 página (`fetchMobileConversationPage`, 50 linhas). Status ✓✓ só da conversa aberta |
| Painel do dashboard / chat global | `DashboardChatPanel.tsx`, `GlobalWhatsAppChat.tsx` | broadcast + 15 s na conversa aberta | 4 s | **Nenhuma tela monta esses dois hoje** (código morto) |

Filtro comum (`shouldRefreshConversationList`): ignora `wa_msg_update` (status) e disparos em massa. Por isso o status não refaz a lista. Na prática, uma mensagem recebida gera **2 + N chamadas por aba do PDV/Chat**, mais 1 carga completa por aba da fila da live. O resto vem dos intervalos: 60 s no PDV e 20 s na live.

Conta: 24.645 chamadas em 20 h ≈ 20 por minuto. Isso bate com algo como 7 a 10 abas do PDV abertas com 2 a 3 instâncias cada, só pelo intervalo de 60 s, sem mensagem nenhuma. As ~2.200 mensagens explicam pouco das chamadas.

### b) Quem faz UPDATE em whatsapp_conversations
| Origem | Quando | Muda `updated_at` sem mensagem nova? |
|---|---|---|
| `wa_conv_on_insert` (AFTER INSERT em whatsapp_messages) | mensagem nova | não (é o caso legítimo) |
| `wa_conv_on_update` (AFTER UPDATE de status/message/…) | ✓✓, edição | **sim**: grava `updated_at` em qualquer mudança de status, mesmo quando a mensagem não é a última da conversa |
| `wa_conv_on_delete` → `wa_conv_rebuild` | arquivamento noturno (03:30–04:30 UTC) | **sim** |
| `wa_conv_reconcile` (cron `wa-conv-reconcile-nightly`, 04:15 UTC) | toda noite | **sim, ~30 mil linhas**, sem `IS DISTINCT FROM` (custo de 6,9 s e 927 mil blocos por execução) |
| Finalizar, arquivar, fila, atribuição | ficam em outras tabelas (`chat_finished_conversations`, `chat_archived_conversations`, `chat_conversation_lanes`, `chat_assignments`) | não tocam `whatsapp_conversations` |

Os 223 mil updates: ~180 mil do reconcile, ~31 mil de status e o resto de mensagens novas e da limpeza. HOT updates = 47 (0,02%), porque `updated_at` e `last_message_at` têm índice. Todo update reescreve os 8 índices.

### c) Por que custa 194 ms / 8.300 blocos
- Os índices existem: `idx_wa_conv_updated_at` (19 MB) e `idx_wa_conv_number_last_at`. O plano real não usa nenhum dos dois (0 usos no de `updated_at`).
- EXPLAIN do filtro incremental com data fixa: Index Scan em `idx_wa_conv_updated_at`, 6 linhas, 9 blocos, 0,13 ms. **O custo é o plano genérico, não a falta de índice.**
- `wa_group_chat_state` roda só para grupos (`NOT is_group OR …`). São poucas linhas, então o custo é pequeno. Não consegui medir com EXPLAIN porque a função não tem permissão de execução para o usuário de leitura (o mesmo vale para `get_conversations_since`).
- A janela de sobreposição devolve em média **1 linha por chamada** (pg_stat_statements: rows/calls = 1,0). Às 01h, depois do reconcile, devolve até 5.000.
- A carga completa (`get_conversations_multi_json`): 232 ms, 8.377 blocos, 1.580 chamadas. É aceitável no ritmo de 10 minutos.

### d) Madrugada
- O intervalo de 60 s do PDV só pausa com `visibilityState==='hidden'`. Uma aba em primeiro plano num computador da loja ligado segue chamando a noite toda.
- O intervalo de 20 s da live faz o mesmo. A carga completa de 10 min do `conversationSync` pausa com a aba oculta.
- O access_log só registra funções do servidor, não as chamadas de lista. Pela taxa de chamadas, estimo **de 5 a 10 abas do PDV abertas fora do horário**. Para confirmar, seria preciso registrar a presença por aba.

### e) Tempo real (44 tabelas publicadas)
- **Assinadas por alguma tela:** 43 das 44 (orders em 12 lugares, live_comments em 6, team_chat_messages em 6 etc.).
- **Não assinada:** `whatsapp_messages` (0 assinaturas, só broadcast via `realtime.send`). É a candidata número 1 a sair. É também a tabela mais escrita, com inserts, updates de status e deletes.
- Candidatas de segunda leva, com uma assinatura só (rever tela a tela antes de tirar): inventory_*, expedition_beta_*, live_whatsapp_clicks, team_chat_reads.

## PARTE 2 — Caminho da mensagem (amostra de hoje, ~254 mensagens uazapi nas últimas 2 h)
**Recebimento**
- Provedor → `webhook_events_raw`: mediana **1,13 s**, p95 **1,95 s**.
- `webhook_events_raw` → `whatsapp_messages`: mediana **0,19 s**, p95 **0,31 s**.
- Gravação → tela: a conversa aberta é imediata (broadcast sem debounce). **A lista espera a janela de 4 s, mais o throttle do PDV, mais uma chamada de ~194 ms por instância.**
- Meta oficial: o webhook leva 3,6 s de mediana (amostra pequena; os logs do servidor são amostrados).
- **Maior atraso no recebimento: a janela de 4 s da lista e o provedor (~1 s).**

**Envio**
- `uazapi-send-message`: mediana **1,34 s**, p95 **3,35 s** (12 envios na amostra), e quase tudo é a resposta do provedor.
- Envios por fila (automações, agendadas, follow-ups) dependem de crons de 1 minuto: `automation-queue-worker`, `send-scheduled-messages`, `event-followup-dispatcher`. A espera média é de ~30 s, e no pior caso 60 s.
- **Maior atraso no envio: a resposta do provedor (direto) e a espera do cron (fila).**

**Abrir conversa**
- `whatsapp_messages` por telefone: 1,2 ms (19 mil chamadas). OK.
- Histórico arquivado (`whatsapp_messages_archive` com ordenação): **1,3 s e 68 mil blocos** (43 chamadas). É o ponto lento ao rolar para mensagens antigas.
- Chat e Dashboard recarregam a conversa aberta a cada 15 s por causa do ✓✓ (`select *` sem paginação no Dashboard).

## PARTE 3 — Plano (nada aplicado)

### Etapa 1 — `updated_at` só muda com mensagem nova, saída ou fila (SERVIDOR, fora de live, com autorização)
- `wa_conv_reconcile`: só atualizar com `WHERE (c.*) IS DISTINCT FROM (EXCLUDED.*)` nos campos e não mexer em `updated_at` quando nada mudou.
- `wa_conv_on_update`: só mexer em `updated_at` quando muda a não lida ou quando a mensagem é a última (`last_message_id`/`nm_last_message_id = NEW.id`). Status de mensagem antiga não toca na lista.
- Pode quebrar: a contagem de não lidas, que continua sendo atualizada mas só com delta real; o ✓✓ da última mensagem na lista, que continua.
- Teste: em banco descartável, inserir, atualizar status de mensagem antiga e nova, deletar e rodar o reconcile duas vezes. A segunda rodada deve dar 0 linhas.
- Desfazer: recriar as duas funções a partir de `_backup_function_defs`.
- Ganho: −30 mil updates/noite (~95% dos updates), −6,9 s de banco por noite, sem as chamadas de 5.000 linhas às 01h, e mais HOT updates.

### Etapa 2 — A lista se atualiza pela carga do evento (TELA, entra quando publicar; + 1 ajuste de SERVIDOR)
- Servidor: o broadcast de `wa_conv_on_insert` passa a mandar o resumo da linha (telefone, instância, última mensagem, horário, direção, não lidas, canal, is_group, is_dispatch_only). Ou um trigger em `whatsapp_conversations` faz `realtime.send` com WHEN de mudança real em vez de publicar a tabela.
- Tela: um hook único `useConversationRowStream` aplica o patch na linha (reordena só ela) e não chama RPC. A RPC incremental fica só para reconectar o canal, voltar a aba (oculta > 60 s) ou um evento de fila/finalização/atribuição (essas tabelas já estão no tempo real).
- **Remover o intervalo de 60 s do PDV e o de 20 s da live.** A rede de segurança passa a ser a reconexão do canal, sem polling.
- Pode quebrar: grupos (espelho/responsável), que precisam da regra de `wa_group_chat_state`. Grupo continua indo pela RPC, só ele. Instagram/Messenger (canal no payload). Disparo vs regular (`is_dispatch_only` calculado no servidor). Mobile, que já é por evento e muda pouco. Live: a fila passa a usar o mesmo fluxo em vez da carga completa.
- Teste: com o navegador interceptando as chamadas (sem banco real), injetar eventos e conferir ordem, não lidas, finalizar e desarquivar. Em banco descartável, inserir mensagens de teste em instância fictícia. Nenhuma mensagem real para cliente.
- Desfazer: flag por tela (`app_settings`) volta ao modo RPC.
- Ganho: de ~24 mil para menos de 1 mil chamadas/dia (só reconexões e grupos). Cerca de −50% do tempo total do banco.

### Etapa 3 — Incremental barata (SERVIDOR)
- Reescrever `get_conversations_since` em plpgsql com dois ramos `IF p_since IS NULL … ELSE RETURN QUERY EXECUTE … USING` (ou `RETURN QUERY` separado), para o filtro `updated_at > p_since` usar o índice. Sem UNION ALL / OFFSET 0.
- Índice composto opcional `(whatsapp_number_id, updated_at)` só se o EXPLAIN pedir.
- Alvo: < 5 ms (a medição com data fixa deu 0,13 ms).
- Pode quebrar: assinatura e colunas iguais. Testar o resultado idêntico (diff do mesmo `since`) em banco descartável.
- Desfazer: restaurar a definição atual.
- Ganho: de 194 ms para ~1 ms por chamada, cerca de −38 mil s de banco a cada 6 dias, mesmo antes da etapa 2.

### Etapa 4 — Uma assinatura e uma consulta por aba (TELA)
- Um store único por aba (singleton, como o `useWaMessageBroadcast`) que mantém as linhas regular e disparo. O PDV deixa de fazer N chamadas por instância: uma chamada com `p_number_ids[]`, os dois conjuntos na mesma resposta.
- Remover `DashboardChatPanel`/`GlobalWhatsAppChat` (não montados) ou ligá-los ao store.
- Pode quebrar: filtros por loja e instância. Testar com dados interceptados.
- Ganho: N + 2 → 1 chamada por evento de segurança.

### Etapa 5 — Enxugar o tempo real (SERVIDOR)
- Tirar `whatsapp_messages` da publicação (nenhuma assinatura). Depois, rever as tabelas com uma assinatura só.
- Pode quebrar: nada no código atual. Conferir antes as funções do servidor e as extensões (busca feita: 0 usos).
- Desfazer: `ALTER PUBLICATION supabase_realtime ADD TABLE whatsapp_messages`.
- Ganho: grande parte dos ~10% de leitura de WAL do tempo real.

### Ordem sugerida
3 → 1 → 5 (servidor, fora de live, com autorização) → 2 e 4 (tela, só ao publicar). As etapas 1 e 3 sozinhas já tiram a maior parte do custo sem mudar nada visível.

### O que não pode quebrar (verificar em toda etapa)
Link do carrinho, confirmação de cadastro (`#CODIGO`, trigger `trg_live_selfservice_match_incoming`), cross-sell (`crossell_interest` no broadcast) e follow-ups usam os triggers de INSERT em `whatsapp_messages`, que não são alterados por nenhuma etapa. O broadcast `wa_msg_inserts` continua existindo.

## Execução — Etapa 3 (aplicada em 11/12/2026, sem live no ar)
- Cópia da versão anterior: `_backup_function_defs` (name `get_conversations_since@2026-12-11`) e `docs/desempenho/backup/get_conversations_since_ANTES_2026-12-11.sql`.
- Equivalência: 24 combinações (since null/2 min/1 h/24 h × dispatch null/true/false × número null/ae453235), EXCEPT ALL nos dois sentidos, com 0 diferenças em todas (detalhe em `_perf_equiv_check`).
- Tempo médio: incremental de 2 min caiu de ~47 ms para ~1 ms. Carga completa caiu de 60–150 ms para 20–30 ms. A janela de 24 h ficou parecida.
- Depois de trocar, as varreduras completas da tabela pararam e o índice passou a ser usado.
- Desfazer: aplicar via migração o conteúdo de `docs/desempenho/backup/get_conversations_since_ANTES_2026-12-11.sql`. Ou: `SELECT def FROM _backup_function_defs WHERE name='get_conversations_since@2026-12-11'` e rodar o texto retornado numa migração. As permissões continuam iguais porque é um CREATE OR REPLACE.

## Execução — Etapa 1 (aplicada em 11/12/2026 16:29 UTC, sem live no ar)
- Backup: `_backup_function_defs` (`wa_conv_on_update@2026-12-11`, `wa_conv_reconcile@2026-12-11`) e `docs/desempenho/backup/*_ANTES_2026-12-11.sql`.
- Simulação do reconcile, sem gravar: das 30.029 conversas calculadas, só 153 estariam diferentes. Hoje ele regrava todas as 30.029. Nenhuma conversa nova seria inserida.
- Teste do on_update com telefone fictício numa transação desfeita (nada ficou gravado):
  - status de mensagem antiga: atual gravava, nova não grava;
  - status da última: as duas gravam (last_status=played);
  - lida que muda não lida: as duas gravam (2→1);
  - texto da última: as duas gravam;
  - texto de antiga: atual gravava, nova não grava.
  - O estado final é idêntico nas duas versões.
- Conferência depois: os 3 triggers continuam ligados; 20/20 conversas com a última mensagem e o status certos. Em 7 das 20, as não lidas divergem da contagem direta, mas essas conversas foram gravadas antes do deploy (desvio antigo, que a rotina noturna corrige porque unread_count continua na comparação).
- Desfazer: aplicar via migração `docs/desempenho/backup/etapa1_DESFAZER.sql`.

## Etapa 5 — aplicada em 11/12/2026 ~17:10 UTC
- Sem live no ar (nenhum evento ativo hoje, 0 comentários de live em 30 min).
- Repositório: nenhum `postgres_changes` em whatsapp_messages (src, mobile, functions, extension, public, scripts; sem nome de tabela vindo de variável).
- Telas usam broadcast `wa_msg_inserts`/`wa_msg_update` via `realtime.send` nos gatilhos `trg_notify_wa_message_insert`/`trg_notify_wa_message_update` — independe da publicação.
- Migração 0398: `ALTER PUBLICATION supabase_realtime DROP TABLE public.whatsapp_messages;` → publicação com 43 tabelas.
- Conferência: 4 mensagens reais novas geraram 6 broadcasts em ~2 min.
- Não visível daqui: clientes fora do repositório (VPS, n8n, extensões antigas instaladas, outros apps) que assinassem a tabela diretamente.
- Desfazer: `ALTER PUBLICATION supabase_realtime ADD TABLE public.whatsapp_messages;`

## Etapas 2 e 4 — tela (construídas 11/12, aguardando publicação)

- Interruptor: `app_settings.wa_list_sync_mode` = `legacy` (padrão; sem a linha também é legacy) | `event`. Cinto: `wa_list_full_resync_minutes` (padrão 10; 0 desliga), só no modo event.
- Modo event (PDV desktop, /chat, Fila da Live): mensagem nova → incremental na hora (sem janela de 4 s), coalescida por tela; sem setInterval de 60 s/20 s. Ressincroniza ao reconectar o canal, voltar a aba, voltar a internet e acordar o computador. Aviso "Reconectando…" quando o canal cai por mais de 2 s.
- Fila da Live em event usa a incremental e refaz a checagem de Direct do Instagram só das conversas cuja linha mudou.
- Chamadas por mensagem: PDV = 1 por instância da loja (+1 por instância no filtro Disparo); /chat = 2; Live = 1 (+ cliques /zap no máx. 1 a cada 4 s). Unificar regular×disparo exige mudança no servidor (os campos nm_* diferem).
- Mobile inalterado (já por evento). DashboardChatPanel e GlobalWhatsAppChat removidos (nenhuma rota montava).
- Desfazer: `wa_list_sync_mode` = `legacy` (efeito ao recarregar a página).
