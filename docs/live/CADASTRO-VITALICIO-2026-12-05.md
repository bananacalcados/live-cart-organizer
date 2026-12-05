# Cadastro vitalício — entrega segura durante a live (05/12/2026)

## O que já vale no servidor
- Fonte privada reconhece cadastro completo confirmado de qualquer live pelos telefones completos digitado e confirmado. Depois dessa prova, escolhe o endereço completo mais recente da mesma identidade (CPF), ignorando acessos incompletos. CPF diferente impede reaproveitamento.
- Os dois telefones ficam identificados para a live na ficha, sem fundir clientes, mudar saldos/cashback ou alterar o telefone usado por marketing. Nome parcial, sozinho, não é conflito; nome, Instagram ou quatro dígitos nunca provam identidade.
- Cadastro vitalício libera o bloqueio do pedido atual. A equipe pode copiar o cadastro pelo reaproveitamento autorizado, com pedido/acesso/critério/usuário no histórico.
- Reaproveitamento pela equipe enfileira somente o pedido exato ainda sem link, na instância atual do evento. A chave continua `cart:<orderId>`. Confirmação concorrente e callbacks repetidos não geram outro link.
- Lembrete A de cadastro incompleto é recusado antes do envio para quem tem cadastro vitalício; só a sequência A é encerrada, preservando cobrança D e cross-sell E.
- Nenhum cron, polling, trabalhador de fila ou backfill de clientes foi criado. Os casos antigos de dois telefones passam a ser encontrados pela fonte privada sem mover dados.

## O que depende de publicar a tela
- Ficha mostra os WhatsApps comprovados, o principal da live e “Usar o cadastro que ela já fez”. Depois da ação, lê o cadastro gravado e mostra os campos.
- Aviso de cadastro reaproveitável também menciona lives anteriores e pede conferir o endereço.
- A ficha ganha uma consulta ao abrir, sem repetição automática, e uma leitura após clicar em reaproveitar. Lista da live não ganha consultas.

## C/E adiados por segurança durante a live
Não foi implementada a página de confirmação em um toque, endereço público mascarado, troca de endereço nessa nova tela, prazo de envio automático ou suas configurações. O formulário público, `identify`, código/WhatsApp e `confirmed` continuam como antes. Cliente que entra no link ainda pode ver o formulário antigo; esta entrega não promete o fluxo público vitalício completo.

**Coluna do interruptor:** nenhuma coluna criada nesta fase; o interruptor e o prazo de 60 segundos pertencem à fase C/E adiada. Nenhum evento foi ativado.

## Testes e limites
- 96 testes unitários passaram, cobrindo confirmação antiga, um pedido com texto/chave idênticos, vários links, links enviados, cadastro histórico auditado, instância atual, duplicidade, conflitos, cadastro e preservação D/E.
- Na suíte completa, 1.562 testes passaram e 4 testes de bipagem da Expedição falharam porque procuravam um campo que a tela não mostrou; estão fora do cadastro e não foram alterados. Portanto, a suíte inteira não ficou verde.
- Banco descartável executa as migrações reais 0382/0384/0386/0387: regressão da mesma live, telefones A/B, nome parcial, ausência de fusão, histórico, gate real, link único, endereço mais recente, prova por cliente exato, fonte privada e CPF divergente.
- Prévia da ficha testada com respostas fictícias em 1280×1800 e 390×844: botão copia e os dados gravados aparecem; uma consulta de reconhecimento, nenhum erro de execução.
- Servidor conferido por consultas pequenas: funções/guardas existem, fonte completa não executável por navegador ou público, consulta de telefone usa índice. Compilação da tela sem erros.
- Não houve mensagem artificial, cadastro real alterado em teste, emissão fiscal nem pagamento real. Teste de tela usa dados fictícios, não sessão de funcionário ou cliente real.
- Para a próxima live: endereço antigo ainda exige conferência humana; divergência de CPF/telefone e limites de 100 fontes/200 pedidos exigem atendimento manual; nova página/envio após prazo ainda não existem.

## Decisões de implementação
- Entrega A/B/D primeiro, usando a exceção expressamente autorizada para uma live em andamento. C/E não foram entregues parcialmente.
- Telefones da live são guardados em `customers_unified.metadata.live_registration_phones` (principal/phones/acesso/data), sem trocar `phone_e164` ou `previous_phones` de marketing e sem fundir fichas.
- Cadastro de ficha/pedido sem prova de WhatsApp pode ser retornado pela fonte com `confirmed=false`, mas nunca libera gate nem permite envio histórico.
- Reaproveitamento histórico pela equipe copia só o pedido exato. Não inventa confirmação no acesso do evento atual nem usa a instância de uma live antiga.
- Campos manuais e endereço alternativo já existentes ficam intactos; só faltantes são preenchidos.
- Fonte busca no máximo 100 resultados por origem/identidade (101 detecta excesso); em excesso, falha fechada.
- Um teste antigo de cancelamento foi atualizado para simular a checagem de banimento já existente; nenhuma regra de banimento mudou.

## Arquivos e migrações
### Migrações aplicadas
- `drizzle/migrations/0386_live_lifetime_registration_safe_phase_abd.sql`
- `drizzle/migrations/0387_live_lifetime_registration_guard_parity.sql`
- Registro e retratos gerados: `drizzle/migrations/meta/_journal.json`, `0386_snapshot.json`, `0387_snapshot.json`.
### Código
- `supabase/functions/live-selfservice/index.ts`
- `supabase/functions/_shared/live-followup-cancel-scope.ts`
- `src/components/CustomerFichaDialog.tsx`
- `src/components/events/RegistrationGateDialog.tsx`
- `src/integrations/supabase/types.ts` (gerado)
### Testes e regras
- `src/test/liveRegistrationLifetime.database.sql`
- `src/test/liveRegistrationReuseEndpoint.test.ts`
- `src/test/liveFollowupCancelScope.test.ts`
- `AGENTS.md`, `supabase/functions/live-selfservice/AGENTS.md`, `supabase/functions/_shared/AGENTS.md`
- `roadmap.md` e este documento.
### Funções implantadas
- `live-selfservice`
- `event-followup-dispatcher`, `event-followup-scheduler`, `live-followup-admin` (para carregar o isolamento do cancelamento A).

Frontend não publicado.
