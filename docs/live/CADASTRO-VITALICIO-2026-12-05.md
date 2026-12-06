# Cadastro vitalício — A/B/D e Fase C/E (05–06/12/2026)

## O que vale no servidor — A/B/D
- Fonte privada reconhece cadastro completo confirmado de qualquer live pelos telefones completos digitado e confirmado. Depois dessa prova, escolhe o endereço completo mais recente da mesma identidade (CPF), ignorando acessos incompletos. CPF diferente impede reaproveitamento.
- Os dois telefones ficam identificados para a live na ficha, sem fundir clientes, mudar saldos/cashback ou alterar o telefone usado por marketing. Nome parcial, sozinho, não é conflito; nome, Instagram ou quatro dígitos nunca provam identidade.
- Cadastro vitalício libera o bloqueio do pedido atual. A equipe pode copiar o cadastro pelo reaproveitamento autorizado, com pedido/acesso/critério/usuário no histórico.
- Reaproveitamento pela equipe enfileira somente o pedido exato ainda sem link, na instância atual do evento. A chave continua `cart:<orderId>`. Confirmação concorrente e callbacks repetidos não geram outro link.
- Nenhum cron, polling, trabalhador de fila ou backfill de clientes foi criado. Os casos antigos de dois telefones passam a ser encontrados pela fonte privada sem mover dados.

## Fase C/E implementada, desligada por padrão
- **Coluna exata do interruptor:** `events.self_service_lifetime_registration_enabled` (`boolean NOT NULL DEFAULT false`). Com ela desligada, `identify`, `register`, confirmação `#CODIGO`, `confirmed`, carrinho, fila e follow-ups seguem o comportamento anterior.
- **Tempo X:** `live_followup_settings.value.lifetime_auto_send_seconds`, na aba global **Eventos → Follow-up**, campo “Enviar carrinho automaticamente após (segundos)”. Padrão 60, mínimo 30. O valor funciona mesmo com o interruptor global de follow-ups desligado; só a flag do evento ativa C/E.
- `identify` usa a mesma fonte privada `live_registration_lifetime_source`. Com telefone completo comprovado, cadastro completo e sem conflito, devolve somente `known`, marcador vitalício, primeiro nome, endereço resumido e prazo. Não devolve CPF, e-mail, detalhes nem endereço completo.
- A página mostra “Você já tem cadastro ✅”, produtos reservados, “Entrega em: <resumo>”, aviso do produto e “CONFIRMAR PEDIDO NO WHATSAPP”; sem pedido, “CONFIRMAR MEUS DADOS NO WHATSAPP”.
- “Enviar para outro endereço” abre apenas o endereço alternativo do pedido. “Meus dados mudaram” abre o formulário atual vazio, sem preencher dados antigos antes da confirmação.
- A confirmação em um toque aplica o cadastro sem OTP, gera um novo código e devolve o `wa_url` no formato atual. A mensagem recebida `#CODIGO` continua acionando `confirmed`; nenhum envio direto novo foi criado.
- O endereço alternativo vale somente para o pedido. O endereço principal e os campos manuais preenchidos não são sobrescritos.
- O agendamento usa `selfservice_message_queue`, `next_attempt_at` e o worker/backstop existentes. O item interno `lifetime_auto_cart` não envia WhatsApp: revalida as guardas e enfileira o `cart_link` normal com chave `cart:<orderId>`.
- O envio automático exige flag ligada, pedido único pelo final do telefone, telefone comprovado, cadastro completo/sem conflito, pedido aberto/não pago/não cancelado/não mesclado, sem link/fila/reserva e sem banimento. Sem pedido ou com ambiguidade, não envia.
- O destino é somente o WhatsApp confirmado da identidade; a instância é a atual do evento. O texto acrescenta: “Entrega em: <resumo>. Mudou de endereço? Me avisa aqui antes de pagar 😉”.
- O histórico registra pedido, acesso de origem, critério `lifetime_c`, modo `automático` ou `confirmação_1_toque` e usuário quando houver.
- Quem entra no caminho C não recebe follow-up A. Depois do carrinho, D segue normal e E permanece preservado.
- Conferência pós-implantação: 125 eventos, **0 com a flag ligada** e **0 itens `lifetime_auto_cart` na fila**.

## Decisões adicionais tomadas
- Abrir “Enviar para outro endereço” ou “Meus dados mudaram” cancela o agendamento automático daquele acesso, para não mandar o endereço antigo enquanto a cliente edita. A confirmação manual continua disponível; não há novo agendamento automático na mesma visita.
- O texto curto acima do botão reutiliza `events.self_service_product_notice`; se estiver vazio, nada é exibido.
- A confirmação manual pode reunir os pedidos abertos já ligados ao acesso, no máximo 10; o envio automático permanece propositalmente restrito a um único pedido sem ambiguidade.
- O item agendado não segura a fila da instância durante a espera. Só o `cart_link` final usa a instância atual e o ritmo normal de 3–7 segundos.
- Se a gravação do carrinho falhar, o agendamento volta para tentativa pelo backoff existente. Se o carrinho já existir, a repetição termina sem duplicar.
- Telefones da live continuam em `customers_unified.metadata.live_registration_phones`, sem trocar `phone_e164`/`previous_phones` de marketing e sem fundir fichas.
- Fonte limitada a 100 resultados por origem/identidade (101 detecta excesso) e confirmação manual a 10 pedidos; excesso, CPF/telefone conflitante ou dúvida exigem atendimento humano.

## O que depende de publicar a tela
- Página `/pedido/:slug`: cartão vitalício, endereço mascarado, botão de um toque, endereço alternativo e formulário vazio para dados mudados.
- Configuração do evento: “Reaproveitar cadastro de lives anteriores (confirmação em 1 toque + envio automático)”.
- Aba global Follow-up: campo do tempo X.
- A ficha da equipe e os botões A/B/D anteriores também continuam aguardando publicação. Lista da live não ganha consultas nem polling.

## Testes e limites
- **41 testes Vitest focados** passaram: resposta pública sem dados sensíveis, botão, endereço alternativo, formulário vazio, texto/instância/chave do automático, worker sem provedor, prazo 30/60, idempotência, conflitos e follow-ups.
- Suíte completa: **1.592 testes passaram em 238 arquivos**; apenas 1 arquivo reuniu os 4 testes antigos de bipagem descritos abaixo. Nenhuma regressão nova.
- Banco PostgreSQL descartável executou as migrações reais 0386/0387/0389/0390 e passou: flag desligada, projeção mascarada, prazo, endereço alternativo, cancelamento ao editar, pedido único, banimento, auditoria, A cancelado, D/E preservados, fila idempotente, conflito, ausência de pedido e permissões privadas.
- Prévia mobile 390×844 com respostas fictícias: cartão, botão e endereço alternativo visíveis, CPF ausente, zero erros de execução. Nenhum WhatsApp ou provedor foi chamado.
- Typecheck e builds da prévia passaram. Chamadas implantadas negativas: slug inexistente retorna 404; ação automática e worker sem autorização retornam 401.
- As funções `live-selfservice`, `selfservice-message-worker` e `live-followup-admin` não tinham módulos de teste Deno; a ferramenta informou “No test modules found”. A cobertura ficou nos testes acima.
- Os **4 testes antigos de bipagem da Expedição continuam falhando** porque procuram o placeholder “Bipe o código de barras...”, enquanto a tela atual mostra “Bipe a etiqueta da caixa com o leitor...”. Os outros 8 testes do mesmo arquivo passaram. Não foram alterados nesta tarefa.
- Não houve mensagem artificial, cadastro real alterado em teste, pagamento real, ativação de evento ou publicação do frontend.

## Arquivos e migrações
### Migrações aplicadas
- `drizzle/migrations/0386_live_lifetime_registration_safe_phase_abd.sql`
- `drizzle/migrations/0387_live_lifetime_registration_guard_parity.sql`
- `drizzle/migrations/0389_live_lifetime_registration_phase_ce.sql`
- `drizzle/migrations/0390_live_lifetime_phase_ce_guard_fix.sql`
- Tipos regenerados: `src/integrations/supabase/types.ts`.

### Código
- `supabase/functions/live-selfservice/index.ts`
- `supabase/functions/selfservice-message-worker/index.ts`
- `supabase/functions/live-followup-admin/index.ts`
- `supabase/functions/_shared/live-followup.ts`
- `supabase/functions/_shared/live-followup-rules.ts`
- `supabase/functions/live-selfservice/AGENTS.md`
- `src/pages/SelfServiceOrderPage.tsx`
- `src/components/events/EventSetupWizard.tsx`
- `src/components/events/GlobalFollowupPanel.tsx`

### Testes e documentação
- `src/test/liveRegistrationLifetimePhaseCE.database.sql`
- `src/test/liveRegistrationReuseEndpoint.test.ts`
- `src/test/selfServiceLifetimePage.test.tsx`
- `src/test/selfServiceLifetimeWorker.test.ts`
- `src/test/liveFollowupLifetimeConfig.test.ts`
- `src/test/liveFollowupCancelScope.test.ts`
- `roadmap.md` e este documento.

### Funções implantadas
- `live-selfservice`
- `selfservice-message-worker`
- `live-followup-admin`
- `event-followup-scheduler`
- `event-followup-dispatcher`

Frontend não publicado.
