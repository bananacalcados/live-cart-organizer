# Audit records
- Gateway audit snapshots are service-only, deduplicated by provider/account/payment, and keep refunds, chargebacks and quotes separate; this prevents unpaid cancellations or estimates from inflating financial loss.
- Mercado Pago movement audits keep opening/closing balances and reserve movements distinct, use Releases as the single balance ledger, and attach Settlement evidence without adding it again; generic payout labels never identify beneficiaries or expense categories.

# Campaign reads (docs/campanhas)
- Size-campaign maths live only in read-only campanha_oferta_tamanho (campanha_lote_parado is a compatible shell); rules change there and in its rollback-only proof, never in callers, so reports and future offers cannot diverge. Full read is heavy: run once, outside lives/dispatches.
- Internal stock moves booked as transfer (system-made, no T-number, Site/Live or duplicate-cadastro origin) are neither arrivals nor clock restarts; real store transfers still count. Daily photo campanha_oferta_snapshot is written only by campanha_oferta_snapshot_run (night cron, skips during dispatches); future screens read the photo, never the heavy function.

# Shoe-size estimate (docs/live)
- Purchase-based shoe size comes only from shoe_size_estimate_from_purchases and is written only by shoe_size_fill_from_purchases (service-only, small batches, logged in _backup_shoe_size_estimate_fill): it fills empty fichas and never overwrites a number from the customer, the team or legacy data, so undo can clear exactly what a load wrote.
- Shoe-size weekly fill runs as a procedure committing per batch (no EXCEPTION block around COMMIT, no SET clause) and only fills empty fichas; it re-checks running dispatches before each batch so it never competes with sending.

# Size-offer campaign
- Size offers use event gates, snapshot reads and server-owned item prices/ledger; manual adjustments never mutate product prices, so unrelated lives remain unchanged.
- Size-offer cohort tests use a persistent individual token and never enter real exposure metrics; scale dispatch association is explicit, never inferred from the latest unrelated message.
- Offer lot invalidation only marks indexed open-cart ledger rows; cart reads materialize removals and paid observations never fail, because payment functions remain frozen.
- Reusable offer integration proofs run in a disposable socket-only database with synthetic fixtures, because live inventory must never be required for routine tests.
- Size campaign routines (campanha_tamanho_*) are woken only by the daily snapshot insert and send through a normal scheduled dispatch (audience_source 'oferta_tamanho') gated at promotion time; campaign events are backdated so "newest event" readers never pick them, and routines are born off.
- Size campaign sends (30/12): a customer gets at most one campaign message per intervalo_cliente_dias across every routine and subject (oferta/lancamento alternate when the other subject has an active routine and approved products for her size); only approved models are sent (campanha_tamanho_aprovacoes), photos never repeat within fotos_repetir_dias and unseen products go first, because the owner wants rotation instead of weekly repeats to the same people.
- Size campaign utility gate: dispatch-worker re-reads the template category from Meta before every run of an audience_source 'oferta_tamanho' dispatch and campanha_tamanho_barrar releases the audience on anything but approved UTILITY (query failure included); never cache or skip this check, because a reclassified template silently becomes paid marketing.
- Size campaign text never carries a fixed shoe size when the routine has several sizes; use variable mode __shoe_size__, filled from the customer's own audience row, because on 23/12 "número 34" went to 547 customers who wear 37.
- Service/database operation goes only through campanha_tamanho_op (operator name required, logged in campanha_tamanho_auditoria; 'ligar' needs the owner's words); base functions accept admins or that transaction-local operator marker, so nothing is operated anonymously.
- Size campaign launches (30/12 afternoon): a balanço entry counts as arrival only for launches and only as the FIRST stock movement of that product/color in any store (campanha_lancamento_itens); the offers' arrival rule is untouched. The decline button defaults to botao_recusa_efeito 'pular' (stamps nao_quero_at, stays in rotation); only PARAR/explicit requests or routines set to 'descadastrar' unsubscribe, because "não quero hoje" is not a permanent refusal.
