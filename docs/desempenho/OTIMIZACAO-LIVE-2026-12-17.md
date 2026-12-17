# Otimização do banco para dias de live — 17/12/2026 (fases 1 e 2)

## Fase 1 — permissão avaliada uma vez por consulta
- 301 policies alteradas em 197 tabelas (271 em `public`, 30 em `storage.objects`), migrações 0459–0469.
- Só troca `f(...)` por `(select f(...))` quando os argumentos não dependem da linha. Nome, comando, roles e lógica iguais.
- Fora: 5 policies com `can_access_company(auth.uid(), company_id)` (depende da linha; só o `auth.uid()` interno foi envolvido) e as policies que já estavam no padrão ou são `true`.
- Prova (kit em `docs/desempenho/rls-initplan`, banco descartável com a estrutura real e amostra de até 300 linhas por tabela):
  - 2.800 comparações de expressão antiga x nova por linha (400 expressões × 7 perfis): 0 divergências, 0 erros.
  - 5.516 comparações ponta a ponta (197 tabelas × ler/apagar/alterar/inserir × 7 perfis, antes e depois): 0 diferenças.
  - Perfis: anônimo, logado sem papel, admin, 9 módulos (com estornos), módulos sem chat, só chat, 5 módulos.
  - Cada lote em produção contou as linhas visíveis para 3 perfis antes e depois, na mesma transação, com desfazer automático.
- Medição em `user_roles`: antes 1.494 leituras/s (75 por commit) em 82 s; depois 4,6 leituras/s (0,19 por commit) em 77 s.

## Fase 2 — leituras completas
Índices criados (migração 0470), todos conferidos com EXPLAIN:
| Índice | Consulta que atende |
|---|---|
| `idx_lp_leads_created_at_id` | listagem de leads por data (Marketing, Disparo em massa, atribuição) |
| `idx_lp_leads_phone` | `phone = ? and campaign_tag like ?` (webhooks e captura) |
| `idx_orders_paid_at_paid` | pedidos pagos desde uma data, ordenados por pagamento |
| `idx_orders_created_at_unpaid` | pedidos não pagos desde uma data |
| `idx_orders_pos_sale_id` | pedido pela venda do PDV |
| `idx_orders_appmax_order_id` | webhook Appmax |
| `idx_event_leads_phone_trgm` | `phone like '%<8 dígitos>'` (resumo do lead no chat) |
| `idx_zoppy_customers_source_zoppy_id` | sync-pos-shopify-to-rfm |
| `idx_internal_cashback_suffix8_raw_active` | cashback pelo final do telefone (3 funções sem COALESCE) |

## Pendente para fora do horário (tabelas acima de ~50 MB, precisa CONCURRENTLY)
```sql
-- blocked-guard.ts:127 (2.854 chamadas, 89 ms cada): opt-out manual do CRM
CREATE INDEX CONCURRENTLY idx_customers_unified_opt_out ON public.customers_unified (id) WHERE opt_out_mass_dispatch;
-- LegacyProductsList.tsx:138 (343 chamadas, 88 ms): barcode/sku ilike
CREATE INDEX CONCURRENTLY idx_pos_products_barcode_trgm ON public.pos_products USING gin (barcode public.gin_trgm_ops);
CREATE INDEX CONCURRENTLY idx_pos_products_sku_trgm ON public.pos_products USING gin (sku public.gin_trgm_ops);
```

## Depende de tela (não aplicado, exceto o primeiro item)
- `src/pages/Marketing.tsx:468` — baixa todos os leads para filtrar/contar no navegador. Feito: só as 9 colunas usadas. Falta: paginação e contagens no servidor.
- `src/components/marketing/MassTemplateDispatcher.tsx:647` — baixa todos os leads com telefone.
- `src/components/marketing/AutomationFlowBuilder.tsx:1984` — baixa `campaign_tag` de todos os leads para montar a lista (e corta em 1.000).
- `src/components/pos/POSWhatsAppCheckoutDialog.tsx:118` — baixa o catálogo inteiro de `pos_products` (1.275 chamadas, 95 ms).
- `src/components/chat/LeadFieldsSummary.tsx:37` — `like '%final'` em `event_leads`; agora usa índice, mas o ideal é `phone_suffix`.

## Sem ação (não é problema)
- `customer_purchase_ban_identifiers`: 405 linhas (216 kB); ler a tabela inteira é mais barato que o índice.
- `internal_cashback` em `lookup_cashback_by_phones`: lê todos os cashbacks ativos (2.888 de 7.840) por desenho; 10 ms.
- `participant_score_cache`: `max(refreshed_at)` a cada chamada do ranking, ~3 ms.
