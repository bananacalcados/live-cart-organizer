# Auditoria — campanhas personalizadas WhatsApp (05/12/2026)

Somente leitura. Código + consultas leves no banco (live no ar). Nada alterado, nada enviado.

## Números do banco (hoje)
- Variações ativas com saldo: **2.165**; com custo preenchido: **2.036 (94%)**.
- Clientes: 127.230; com `shoe_size`: **806 (0,6%)**; com `purchased_sizes`: **6.806 (5%)**.
- `pos_stock_adjustments`: desde 11/02/2026 (vendas); entrada/balanço só desde **jun/2026**; transferência desde jul/2026.
- Cliques em botão (webhook, 7 dias): 394. `product_color_photos`: 1.652 fotos. `store_dispatch_tests`: 1.191 linhas (sem consumidor claro no código).

### Estimativa de "parado" (aproximação: última venda ou última reposição a partir de saldo 0, por linha de loja)
| Gênero | ≤30d | 30–60 (10%) | 60–90 (15%) | 90–180 (25%) | +180 (50%) | sem registro |
|---|---|---|---|---|---|---|
| Feminino | 442 | 99 | 47 | 144 | 63 | 364 |
| Unissex | 70 | 10 | 5 | 12 | 22 | 121 |
| Masculino | 24 | 0 | 2 | 2 | 5 | 94 |
| Infantil/Menina/Menino | 11 | 3 | 3 | 5 | 0 | 53 |
| Sem gênero | 279 | 27 | 23 | 43 | 1 | 191 |
"Sem registro" = nenhum movimento desde fev/2026 → provavelmente parado há muito, mas sem data comprovada. Categoria não estimada (campo pouco padronizado).

## A) Giro de estoque
| Item | Existe | Funciona | Falta | Risco |
|---|---|---|---|---|
| Análise IA (`ai_stock_analyses`, ai-stock-analyst) | Sim — SKU+tamanho+loja, 90 dias de PDV | Última rodada 21/05/2026 (parada) | Cor explícita, canais online | Usa IA p/ cálculo determinístico |
| Saúde do estoque (`calculate_inventory_health`) | Sim — parent+tamanho, cores juntas | Sim | Dias parado real | "Giro" = vendido 30d/saldo atual |
| Telas Estoque (Dashboard, Analytics, Cobertura de grade) | Sim — cobertura = saldo/venda média | Sim | Faixa "parado por tamanho" | — |
| `product_restock_flags` | Sim — política manual por SKU/produto | Sim | Não é cálculo | — |
| Entradas datadas (`pos_stock_adjustments`, com saldo anterior/novo) | Sim | Sim, desde jun/2026 p/ entrada | Histórico antes disso | Faixas +180 dias não comprováveis |
| Última venda multicanal | Parcial — PDV e Shopify viram `pos_sale_items`; live via baixa de estoque na Pérola | Sim | Conferir live/orders → venda | Venda online baixa Pérola, não a loja de origem |
| Histórico de saldo (zerou/voltou) | Sim, implícito em `previous_stock`/`new_stock` | Sim desde jun/2026 | Tabela dedicada não precisa | Regra "não zerou = relógio não volta" é calculável |
| Fonte do saldo | `pos_products.stock` (`product_variant_stock` é visão dele) | Sim | — | — |
| Reserva para carrinho aberto | Não encontrada | — | Reserva | Vender o mesmo par 2x |
| Piso de custo | `cost_price` em 94% | — | 129 variações sem custo | Desconto abaixo do custo nelas |

## B) Fotos
| Item | Existe | Funciona | Falta | Risco |
|---|---|---|---|---|
| `product_color_photos` como fonte | Sim (links no serviço de fotos do dono) | Sim | — | Depende do serviço externo |
| Foto da cor X (`erp_photo_color_key`) | Sim — cor normalizada → color_key | Sim | — | Cor escrita diferente fora do dicionário |
| Lista "com estoque sem foto" | Não | — | Relatório | Oferta sem foto |

## C) Tamanho da cliente
| Item | Existe | Funciona | Falta | Risco |
|---|---|---|---|---|
| `shoe_size` | Sim, texto (espelho do PDV/Zoppy, só se vazio) | 806 clientes | Captura | Base minúscula |
| `purchased_sizes` | Sim, array das compras (25–45) | 6.806 clientes | Separar adulto/infantil, presente | Mistura compra p/ filha/presente; só recalcula em inclusão de item |
| Campo na live / ficha | Não (register e ficha não tratam tamanho) | — | Campo nos dois | — |

## D) Disparo com botões e resposta
| Item | Existe | Funciona | Falta | Risco |
|---|---|---|---|---|
| Template com resposta rápida | Sim (carrossel `bcq:`, envio de template) | Sim — 394 cliques/7d | — | Só templates já aprovados |
| Webhook trata clique | Sim — grava `button_payload`, retoma automação | Sim | — | Ramos casam por TEXTO do botão; carrossel enriquece texto antes |
| Sequência após clique | Sim — Automações (fluxos/passos, `automation-continue-flow`) | Sim | Passo "fotos de produtos parados no tamanho" dinâmico | — |
| Nutrição Ads / campanhas_auto / rodízio de modelos | Por data de evento / carrossel / rodízio de texto | Sim | — | Rodízio não é A/B medido |
| Sessão interativa (imagem + botões) | Sim, `meta-whatsapp-send` (até 3 botões) | Sim | Lista e botão de URL | — |
| Limites de contato | Sim — classificação × cota mensal × dias mínimos, opt-out, banido, silêncio | Sim, no enfileiramento | Contagem por conta/tipo | Contagem só no mês corrente (vaza na virada) |
| 1/semana + convite de live 1/6 dias em conta separada | Parcial — 7 dias aproxima | — | Limite separado por tipo/conta | Hoje tudo soma num balde só |

## E) Mini site e carrinho automático
| Item | Existe | Funciona | Falta | Risco |
|---|---|---|---|---|
| Vitrine/catálogo da live | Sim, exige evento (não exige live no ar) | Sim | — | Tamanho disponível é manual, não estoque real |
| `/cat/:slug` (catalog_lead_pages) | Sim — sem evento, tamanho/cor, cria pedido → checkout | Sim | Estoque exato, preço por tamanho | Melhor base p/ mini site |
| `catalog_landing_pages` (Dose Tripla) | Legado | Parcial | — | ERP sem checkout direto |
| Carrinho a partir de clique | Peças: send_cart (exige evento + cadastro confirmado), link do PDV online (evento "Vendas Online POS"), crossell (pedido existente) | Sim cada um | Função "criar pedido com produto+tamanho+preço e mandar link" | Follow-up exige evento de live |
| Preço por tamanho | Não como regra; item do pedido aceita preço próprio | — | Oferta por variação | Mexer no preço do catálogo afeta todos |
| Cupom no PDV presencial | Sim — `pos-validate-coupon` (indicação/cashback) + vales | Sim | Cupom de campanha "retirada na loja" | — |

## F) Medição
| Item | Existe | Funciona | Falta | Risco |
|---|---|---|---|---|
| ROAS grupos VIP (`mass_dispatch_roas`) | Telefone (8 díg.) + janela de dias, PDV | Sim | — | Sem clique: conta quem compraria de qualquer jeito |
| Relatório geral de disparo | Janela configurável, PDV + online + live pagos | Sim | — | Disparo mais novo "rouba" a venda |
| Clique → pedido | Código `?d=` ou clique 48h | Sim | — | PDV presencial não tem clique |
| `dispatch_link_sessions` | É sessão da equipe, não da cliente | — | — | Fácil confundir |
| Custo (`v_dispatch_cost_daily`) | Sim | Sim | — | — |
| Grupo de controle / A/B | Não encontrado (`store_dispatch_tests` sem uso claro) | — | Sorteio de controle + variantes | Sem controle, ROAS superestimado |
