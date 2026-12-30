# Atualizações manuais no acompanhamento do pedido — 30/12/2026

Pedido do Matthews. **Não publicado**: a tela nova só aparece depois de publicar.

## O que mudou
- Botão "Aviso" virou **"+ Atualização"** (PC e celular, mesmo componente). Abre uma janela com tipo, motivo (na tentativa de entrega), cidade com sugestões das cidades que já apareceram no rastreio real, UF em lista, data e hora (nunca futura), observação até 300 letras com aviso de que a cliente vê, e a prévia de como a cliente vai ver.
- Quantas atualizações quiser por pedido. No modal aparece um único botão com a mais recente e "+N"; ele abre a lista com rolagem, onde cada uma pode ser corrigida por inteiro ou apagada, e o "Histórico" (quem lançou, corrigiu, apagou).
- Tipos de pedido que já saiu: passou por uma cidade (cidade obrigatória), correção de rota, tentativa de entrega sem sucesso (ausente, endereço errado, recusado, outro), atraso na rota, extraviado, avaria, voltando para a loja, greve/paralisação.
- Tipos para qualquer situação (sem cidade): atraso na separação, produto em reposição, erro no envio, conferência de endereço, cancelado.
- Liberação dos tipos de "já saiu" e da cidade: código real de rastreio **ou** a marcação "Este pedido já saiu da loja" + como foi enviado (guardada no envio com quem e quando, pedida uma vez). Etapa automática "enviado" não vale. Venda cancelada sem código não libera.

## Onde a regra vale
- Banco: função única `shipment_manual_update` (ler, lançar, editar, apagar, confirmar saída). Confere equipe logada, tipo, data, textos e a regra de saída; preenche autor e horário; mexe em um item por vez com a linha travada.
- Histórico em `shipment_manual_update_log` (só equipe lê; ninguém grava direto).
- Tela publicada antiga ainda regrava a lista inteira: a trava `shipment_incidents_guard` deixa ela mexer só nos avisos antigos e nunca apagar as atualizações novas nem forjar a confirmação de saída.
- Página pública: `_shared/shipment-manual-updates.ts` monta a linha só com tipo, data, cidade/UF, motivo e observação. Observação e cidade passam por um filtro que tira nome de transportadora só como palavra inteira (o filtro antigo cortaria "pacote").

## Não mudou
Eventos reais, etapa, entrega, código real, sincronização com Correios/Frenet, resumo de atrasos e tradução dos eventos reais. `incident_type/incident_at` seguem espelhando a mais recente.

## Arquivos
- Migrações `0534_shipment_manual_updates` e `0535_shipment_manual_updates_team_access` (aplicadas).
- `supabase/functions/_shared/shipment-manual-updates.ts` (+ teste), `_shared/shipment-stages.ts` (campos `note`/`manual`, `sanitizeTyped`), `shipment-tracking-public/index.ts`.
- `src/lib/shipmentTracking.ts`, `src/components/pos/OrderTrackingLinkActions.tsx`, `src/pages/PublicTracking.tsx`.
- Testes: `src/test/shipmentManualUpdates.database.sql`, `src/test/orderTrackingManualUpdates.test.tsx`.

## Testes
- Banco descartável: `nix shell nixpkgs#postgresql_16 -c bash src/test/runLiveShownReappear.sh shipmentManualUpdates.database.sql` — várias do mesmo tipo, edição e exclusão de uma sem afetar as outras, bloqueio sem código e sem confirmação, liberação com confirmação, bloqueio em venda cancelada, data futura, aviso antigo, pedido unificado, tela antiga não apaga as novas.
- `deno test supabase/functions/_shared/shipment-manual-updates.test.ts` (7) — página pública sem autor, cidade sem UF, observação como texto puro, avisos antigos com o mesmo texto.
- Vitest `orderTrackingManualUpdates.test.tsx` + `shipmentIncidentDate.test.ts` (16).

## Pendente
- Publicar (depois do teste do Matthews). Até lá a página pública antiga mostra título, texto e data das atualizações novas, mas não a observação nem a marca "Atualizado pela loja", e escreve a cidade no formato antigo.
- Depois de publicar: fechar de vez a gravação direta da lista (hoje mantida só para a tela antiga continuar funcionando).
- Não testado por mim: a janela aberta no navegador com login da equipe e num pedido real.
