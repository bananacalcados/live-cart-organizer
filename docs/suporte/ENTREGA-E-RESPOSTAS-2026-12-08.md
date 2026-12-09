# Suporte: evidência de entrega e respostas novas — 08/12/2026

## Entrega
- A ação de elegibilidade lê primeiro a entrega real já confirmada. Se faltar a data resumida, procura um evento real usando o classificador de transportadoras existente, inclusive no envio principal de pedidos agrupados.
- Sem evento, uma declaração da própria cliente depois do envio resolve a data: “chegou”, “recebi” e “acabei de receber” usam o instante daquela mensagem. Datas explícitas válidas e hoje/ontem continuam reconhecidos, no calendário de São Paulo.
- A evidência fica exclusivamente em `support_auto_suggestions.delivery_evidence`, por venda. O rastreio, `pos_sales.shipped_at`, estados da Expedição, código real e eventos de transportadora não são alterados.
- O agente registra `regra_entrega`, `entrega_em` e `entrega_fonte` no resultado de `checar_elegibilidade`, dentro de `agent_actions`.
- A primeira declaração válida não renova o prazo. Entrega real prevalece sobre relato. Perguntas/negativas, recebimento de Pix/código/confirmação, relato de devolução que chegou à loja, datas futuras e declarações anteriores ao envio não contam.
- Relato genérico não é copiado a pedidos de pacotes diferentes: sem identificação confiável permanece para conferência. Envio sozinho não libera troca/devolução no agente.
- Os prazos e regras de defeito/frete fora do prazo continuam no mesmo núcleo de elegibilidade. A Central lê essa mesma evidência para não oferecer um link que volte a negar a data.
- Modo sombra e simulações usam a mesma conferência sem gravar evidência. O parâmetro transitório de simulação é restrito à chamada interna e restaurado na mesma transação.

## Respostas automáticas
- A janela de 24h não bloqueia uma pergunta apenas por existir resposta anterior. A comparação considera intenção, venda/pacote, tipo de link, resultados das ferramentas, rastreio, códigos/datas/URLs e texto normalizado.
- Troca de redação com o mesmo link/evidência ou rastreio inalterado continua bloqueada. Para texto sem fatos estruturados, há comparação conservadora de palavras; não há nova chamada à IA nem embeddings.
- Dado novo ou intenção diferente pode responder. O teto é **4 respostas automáticas por cliente por dia em São Paulo**, incluindo instâncias diferentes e telefone com/sem o nono dígito. Pendentes reservam capacidade; substituir uma pendente não reservada não gasta resposta extra.
- A reserva por cliente e a conferência no worker existente impedem ultrapassar o teto por concorrência/virada do dia. Reservas incertas são contadas conservadoramente, sem repetir envio incerto.
- Pedido explícito de atendente vai à equipe. Repetição, teto e envio anterior já reservado também ficam visíveis em Em suporte.
- Mantidos modo sombra, instâncias permitidas, pausas, horário/cadência por instância, teto global, idempotência, central desligada quando configurada e encaminhamento humano. Nenhum cron/polling novo.

## Contagem retrospectiva (somente leitura)
Janela: **08/12/2026 em São Paulo**, de 08/12 03:00 UTC até o horário da análise, dentro do limite de 09/12 03:00 UTC.

| Motivo final gravado | Registros | Caminho útil com as regras novas |
|---|---:|---:|
| `ia_escalou:sem_data_de_entrega` | 24 | 6 registros / 4 clientes: 1 por evento real de entrega e 5 por relato de recebimento |
| `trava_24h_cliente_escreveu_de_novo` | 15 | 6 registros / 4 clientes: 3 de rastreio, 2 de código válido e 1 de nova conversa sobre qualidade |
| **Total** | **39** | **12 registros / 8 clientes potencialmente atendidos** |

Os outros 18 registros de entrega não tinham envio/evidência suficiente no pedido selecionado. Na trava de 24h, 4 eram equivalentes, 2 eram pedidos explícitos de atendente e 3 tinham apenas texto de encaminhamento à equipe; não foram contados como resolvidos por resposta nova.

Metodologia: leitura limitada dos registros desses motivos, pedidos candidatos e mensagens de recebimento; comparação dos textos/fatos salvos usando a nova função SQL em banco descartável. Não houve reprocessamento da IA em produção, alteração das sugestões antigas ou envio. A contagem é por registro, não por atendimento encerrado: há mensagens repetidas da mesma cliente. Não garante 12 encerramentos nem 12 novos envios numa reprodução sequencial.

## Desempenho e verificação
- Nenhuma consulta adicional nas telas/listas; nenhuma tela modificada.
- Na ação de elegibilidade, apenas quando falta entrega ou há relato salvo com novo evento real, há **uma chamada adicional interna** para validar/persistir evidência; não há busca externa de rastreio nem consulta por item da lista.
- Nova consulta por evidência usa o índice parcial GIN `support_delivery_evidence_idx`: EXPLAIN em produção confirmou Bitmap Index Scan. Teto por cliente usa `support_outbox_auto_customer_idx`; o EXPLAIN direto da função privada foi recusado ao leitor de auditoria, sem ampliar permissões. Consultas e reservas foram exercitadas no banco descartável.
- **162 testes Deno passaram**, com rede restrita a localhost, incluindo fluxo completo simulado do agente, declaração, negativa, prazo e persistência desligada na sombra.
- PostgreSQL descartável executou a migração final e validou persistência/leitura, precedência do evento, não renovação, sem envio, resposta nova/repetida, idempotência, quarto envio e quinta resposta bloqueada no worker.
- Migração aplicada: `0392_support_delivery_evidence_and_four_daily_replies.sql`.
- Implantadas somente `support-ai-agent` e `support-ai-training` (compartilham os auxiliares). Nenhuma mensagem de teste, reenvio retroativo ou publicação do frontend.

## Arquivos
- `supabase/functions/_shared/support-delivery-evidence.ts` e testes.
- `support-context.ts`, `support-ai.ts`, `support-received-date.ts` e testes de contexto/recebimento/round3.
- `src/test/supportDeliveryResponses.database.sql`, `runSupportDeliveryResponses.sh` e fixture congelada do núcleo anterior, usada só em testes.
- Migração 0392, metadados gerados e tipos regenerados automaticamente.
- Orientações do suporte em `supabase/functions/AGENTS.md` e `_shared/AGENTS.md`.
