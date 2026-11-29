# Fase 3 — Avisos de mensagem nova (PDV mobile)

- Interruptor: `app_settings.pos_mobile_push` (off/on), alterado só por `pos_mobile_push_set` (admin), que também liga/desliga o gatilho `trg_pos_mobile_push`. Começa OFF.
- Caminho com ON: mensagem recebida → gatilho enfileira chamada assíncrona (pg_net) → função `pos-mobile-push` → 1 RPC `pos_push_targets` (todas buscas por índice, ~0,3 ms) → envio Web Push. Falhas não afetam a gravação da mensagem.
- Horários: `pos_store_business_hours` (dia 0=domingo, fuso America/Sao_Paulo). Sem horário = sem aviso. Nenhuma loja tem horário cadastrado na entrega.
- Agrupamento: tag/Topic por conversa + no máximo 1 aviso a cada 5 s por aparelho/conversa; TTL 5 min (não acumula).
- Assinaturas 404/410 são removidas sozinhas.
