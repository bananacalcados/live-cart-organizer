-- SOMENTE LEITURA (leve: ~15 mil itens). Quantas clientes dá para estimar o número que calça pelas compras.
-- Regra PROPOSTA (não aplicada; aguarda ok do Matthews):
--   * só vendas pagas/concluídas e não canceladas dos últimos 24 meses, com cliente vinculado;
--   * só numeração adulta 33 a 46 (17 a 32 fica de fora para não misturar compra infantil);
--   * pelo menos 2 pares adultos, o número mais comprado com 2+ pares, 60% ou mais dos pares adultos,
--     sem empate com o segundo e no máximo 3 numerações diferentes (acima disso parece presente/revenda);
--   * quem comprou 1 par só fica de fora (pode ser presente);
--   * nunca sobrescreve número informado pela cliente ou pela equipe; grava com origem "inferido".
WITH it AS (
  SELECT s.customer_unified_id cid, btrim(i.size)::int sz, sum(i.quantity) q
  FROM pos_sale_items i JOIN pos_sales s ON s.id = i.sale_id
  WHERE s.customer_unified_id IS NOT NULL AND s.created_at > now() - interval '24 months'
    AND coalesce(s.status_cancelamento::text, 'ativo') = 'ativo' AND s.status IN ('paid', 'completed')
    AND btrim(coalesce(i.size, '')) ~ '^[0-9]{2}$' AND i.quantity > 0
  GROUP BY 1, 2
), c AS (
  SELECT cid, sum(q) FILTER (WHERE sz BETWEEN 33 AND 46) adulto,
    max(q) FILTER (WHERE sz BETWEEN 33 AND 46) top_q, count(*) FILTER (WHERE sz BETWEEN 33 AND 46) tamanhos_adulto,
    (array_agg(sz ORDER BY q DESC, sz) FILTER (WHERE sz BETWEEN 33 AND 46))[1] top_sz,
    (array_agg(q ORDER BY q DESC, sz) FILTER (WHERE sz BETWEEN 33 AND 46))[2] segundo_q
  FROM it GROUP BY 1
), r AS (
  SELECT c.*, cu.shoe_size,
    (adulto >= 2 AND top_q >= 2 AND top_q::numeric / adulto >= 0.6 AND coalesce(segundo_q, 0) < top_q AND tamanhos_adulto <= 3) clara
  FROM c JOIN customers_unified cu ON cu.id = c.cid
)
SELECT count(*) clientes_com_compra,
  count(*) FILTER (WHERE adulto = 1) so_1_par,
  count(*) FILTER (WHERE adulto >= 2) dois_ou_mais,
  count(*) FILTER (WHERE clara) predominancia_clara,
  count(*) FILTER (WHERE clara AND coalesce(btrim(shoe_size), '') = '') clara_sem_numero_na_ficha,
  count(*) FILTER (WHERE clara AND btrim(shoe_size) = top_sz::text) clara_ficha_igual,
  count(*) FILTER (WHERE clara AND coalesce(btrim(shoe_size), '') <> '' AND btrim(shoe_size) <> top_sz::text) clara_ficha_diferente,
  count(*) FILTER (WHERE adulto >= 2 AND NOT clara) sem_predominancia,
  count(*) FILTER (WHERE coalesce(adulto, 0) = 0) so_infantil
FROM r;
