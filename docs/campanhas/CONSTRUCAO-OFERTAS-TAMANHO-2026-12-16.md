# Ofertas por tamanho — primeira construção (16/12/2026)

## Estado e limites
- Construídas etapas 1+2 (vitrine e preço do item), 4 (público/teste), 5 (rastreio/comparação), botões e caminho B do lote.
- Lovable Cloud aplicado e funções implantadas. Telas precisam de publicação para o Matthews usar pelo endereço oficial.
- Todas as chaves desligadas; nenhum evento, público, ajuste, item de oferta ou mensagem real criado. Fotografia continua vazia; nenhuma leitura pesada executada.
- Primeiro teste: só Matthews, telefone informado na hora; controle 0. Não foi feito envio real nem pagamento.

## Chaves por evento
| Chave | Padrão | Função |
| --- | --- | --- |
| `size_offer_enabled` | false | Vitrine por número, público e conferência do lote |
| `size_offer_buttons_enabled` | false | Respostas dos botões do template |
| `size_offer_price_mode` | `acompanha_oferta` | Só no banco; o painel não oferece mais `preco_visto` |
| `size_offer_control_pct` | 0 | Percentual configurável 0–50, só na escala |
| `public_catalog_enabled` | já existente | Também precisa estar ligado para abrir vitrine |

Em Eventos > Catálogo, painel Ofertas por tamanho: ligar, escolher número, alterar preço/ordem, esconder item e acrescentar por código de barras/SKU com preço digitado. Só Pérola, custo positivo e foto resolvida; preço manual entre custo e cheio. Lote de um par entra.

## Peças e consultas
- `src/components/events/SizeOfferPanel.tsx`: 1 leitura de configuração ao abrir; com a chave ligada, 1 consulta de itens por número (máximo 200). Sem repetição automática. Ajuste manual faz leitura da linha + alteração e recarga.
- `src/pages/LiveCatalogPublicPage.tsx` e `supabase/functions/live-catalog-public/index.ts`: mesma vitrine `/pedido/:slug/vitrine?n=36`. Cada abertura/troca de número mantém leituras antigas e acrescenta 2 RPCs: números e itens daquele número. Sem polling nem consulta por card. Só foto do dia e ajustes, nunca cálculo pesado.
- `_shared/size-offer.ts`: identificador `oferta:<product_id>`, preço e marca no item (`size_offer`: variação, foto, regra, desconto, cheio/oferta, manual), `promo=true`.
- `campanha_vitrine_itens`: foto mais recente, Pérola, imagem real resolvida pelas fotos de cor, custo positivo; saldo do lote limitado ao estoque atual. Conta compras de oferta após a leitura da foto, por índice do produto.
- `campanha_oferta_cart_write`: trava pedido, compara versão e grava produtos/contador na mesma transação. Não altera preço do PDV/site/live.
- `campanha_oferta_cart_sync`: reprecifica ou remove item esgotado; cancela carrinho de catálogo vazio. Pedido pago nunca muda.
- `campanha_oferta_lote_esgotado`: ao pagar último par, marca outros carrinhos daquele produto como inválidos. A remoção/cancelamento materializa na próxima abertura/consulta. Não faz consultas por toda a base.
- `SelfServiceCartPage` e `live-selfservice`: conferem na abertura, antes do Pix e antes de abrir cartão; carrinhos de oferta consultam situação a cada 30s, somente aba visível. Não é uma trava final dentro do gateway.
- `campanha_oferta_cashback_base`: item de oferta não gera crédito, misto só parte normal; regra sem chave continua igual. Não mexe em cobrança.
- `campanha_oferta_publico_montar`: número na ficha + classes + não banido/arquivado/opt-out + limites de toque existentes, até 200 por chamada. Grupo fixo por campanha/cliente. Serviço de enfileiramento continua revalidando cota/cooldown na escala.
- `campanha_oferta_publico_vincular`: admin liga o público ao disparo específico. Não escolhe último disparo de outro evento.
- `dispatch_link_order`: grava vínculo do pedido com disparo/código; preserva atribuição de anúncios. Teste individual não liga ao disparo.
- `campanha_oferta_resultado`: grupos envio/controle, envio confirmado e compras em prazo configurável. Não altera funil antigo.

## Primeiro teste do Matthews
1. Publicar as telas. Criar/usar evento separado em WhatsApp + Cadastro online; não ligar em live real.
2. Ligar Link público e Ofertas por tamanho; escolher número. Conferir foto da madrugada ou acrescentar manualmente um item real com foto/custo (a prova fictícia não permanece no catálogo).
3. Escolher comportamento de preço (padrão acompanha oferta), controle 0 e instância oficial do evento.
4. Informar só o telefone dele em Teste individual e tocar Preparar. Isso grava somente um membro teste, sem fila/cota/cooldown. Copia link com `t=<id_do_teste>`; visitas e cliques desse link ficam fora da medição.
5. Abrir link, trocar de número, montar sacola e cadastrar. Pedido marcado `size_offer_test`, fora da comparação.
6. Para testar template, ligar tratamento dos botões e usar a área já existente Envio de Teste no disparador, exclusivamente no mesmo telefone/instância do evento. Essa preparação NÃO envia mensagem automaticamente. Template precisa estar aprovado.
7. Tocar Quero receber: resposta na mesma instância, link do número com token de teste. Não quero receber no teste simula descadastro, sem suprimir o telefone real. Na escala, grava o mesmo opt-out do PARAR.
8. Conferir carrinho/preço. Não testar Pix esgotado enquanto a peça de cancelamento estiver congelada. Pagamento real não foi exercitado nesta entrega.

## Formato exato do template
Criar na Meta dois botões **Resposta rápida / QUICK_REPLY**, não botões URL:
- índice 0: **Quero receber**
- índice 1: **Não quero receber**

A criação na Meta precisa só dos textos. O sistema aceita `msg.type='button'`, `msg.button.text` e `msg.button.payload`, e usa o texto exato se não houver payload próprio. No envio personalizado opcional:
```json
[
 {"type":"button","sub_type":"quick_reply","index":"0","parameters":[{"type":"payload","payload":"bco:quero"}]},
 {"type":"button","sub_type":"quick_reply","index":"1","parameters":[{"type":"payload","payload":"bco:nao"}]}
]
```
Webhook oficial verifica assinatura, grava mensagem e chama `campanha-oferta-botao` somente para esses botões. Handler exige chamada interna/admin, mensagem recebida comprovada e instância exata do evento. Banco reserva antes do envio: envio incerto nunca é repetido automaticamente. O link é enviado como texto depois do Quero, não é o link de um botão URL. A categoria/aprovação é decidida pela Meta; não foi consultada nem criado template nesta entrega.

## Pagamentos — CONSTRUÍDO em 16/12/2026 (ok explícito do Matthews: "E com relação ao resto pode pedir sim")
Tudo com chave própria por evento, desligada por padrão, e só para pedido com item de oferta ainda valendo (marca `size_offer` no item + `campanha_oferta_pedido_itens`). Pedido sem item de oferta não faz nenhuma consulta nova nas funções de cobrança e sai com o mesmo valor.

| Chave (events) | Padrão | O que liga |
| --- | --- | --- |
| `size_offer_pix_rule_enabled` | false | (a) Pix por item |
| `size_offer_cancel_pix_enabled` | false | (b) cancelar Pix pendente + marca "pago após lote esgotado" |
| `size_offer_charge_check_enabled` | false | (c) conferência do lote antes de cobrar |

Todas dependem de `size_offer_enabled`. Ficam no painel Ofertas por tamanho, bloco "Pagamento dos pedidos com oferta".

### Decisão 7 confirmada — preço no carrinho
O carrinho SEMPRE acompanha a oferta do dia (sobe, desce ou volta ao cheio). A opção "fica o preço que ela viu" saiu do painel; `size_offer_price_mode` continua no banco (padrão `acompanha_oferta`), sem tela.
- Aviso na vitrine: "Preço promocional válido só enquanto durar o lote. São poucos pares: quando o lote acabar, o preço volta ao normal."
- Aviso no carrinho: "Oferta de lote: o preço promocional vale só enquanto houver pares. Se o lote acabar antes do pagamento, o preço volta ao normal."

### (a) Pix por item — `_shared/size-offer-pix.ts` (conta única: `offerPixTotals`)
- Item normal: Pix de sempre. Oferta até 10% (inclusive; 10% arredondado no centavo, ex.: 459,99 → 413,99): ganha o Pix. Acima de 10%: só a oferta.
- Oferta + Pix abaixo do custo: o item fica sem Pix. Custo não encontrado: sem Pix (fecha a favor da loja).
- Frete entra no Pix como hoje enquanto houver algum item com direito; pedido só com oferta acima de 10% paga o total cheio no Pix.
- Cashback/voucher continuam anulando o Pix do pedido. Desconto do pedido e prêmio da roleta são rateados antes.
- Pontos ligados à conta única: `mercadopago-create-pix` (cobrança), `live-selfservice` (carrinho e tela do pedido), `live-member-area`, `live-catalog`, `split-payment` (percentual efetivo das partes), `WhatsAppChat` ({{total_pix}}/{{desconto_pix}}) e `PaymentSection` dentro do carrinho (recebe o valor do servidor).
- Erro ao ler a regra: a cobrança é recusada ("tente de novo"); as telas mostram o total sem prometer desconto.
- Casos "10% + Pix fura o custo" na foto: a fotografia ainda está vazia (0 linhas em 16/12 20h UTC), então hoje são 0. Consulta para depois da foto:
```sql
SELECT count(*) FROM campanha_oferta_snapshot s JOIN pos_products p ON p.id = s.product_id
WHERE s.snapshot_date = (SELECT max(snapshot_date) FROM campanha_oferta_snapshot)
  AND s.store_id = '1c08a9d8-fc12-4657-8ecf-d442f0c0e9f2' AND s.regra_aplicada IS NOT NULL AND s.pares_em_oferta > 0 AND COALESCE(s.tem_foto,false)
  AND round(s.preco_com_desconto*100) >= floor(round(s.preco_cheio*100)*0.9)   -- oferta até 10%
  AND round(s.preco_com_desconto*0.95, 2) < p.cost_price;                       -- com Pix de 5% ficaria abaixo do custo
```

### (b) Cancelar o Pix quando o lote acaba
- Último par pago → gatilho já existente invalida os outros carrinhos e, com a chave, grava em `campanha_oferta_pix_cancelamentos` cada Pix pendente (mesmo id do `gateway_snapshot`) e chama `campanha-oferta-cancelar-pix` com o segredo interno. Sem cron novo; fila pendente é varrida na chamada seguinte (até 3 tentativas).
- Cancelador (`processPixCancel`): consulta o Mercado Pago, confere que a cobrança é do pedido, cancela só pendente e só registra "cancelado" com a confirmação do provedor. Pago, situação desconhecida ou erro → `payment_review_required` (Admin > Pagamentos para conferir, com o motivo). Nunca estorna.
- Pagamento que chega mesmo assim: gatilho BEFORE `trg_orders_size_offer_hold` grava `orders.size_offer_hold` (motivo `pago_apos_lote_esgotado`) e `payment_review_required`. Pedido marcado não baixa estoque (`trg_online_order_stock_movement` ganhou a condição) e `event-order-route-to-pos` não cria venda/Expedição. Admin resolve: estorna pela tela normal, ou "Liberar para a Expedição" (RPC `campanha_oferta_hold_liberar`).
- Corrida de dois pagamentos do último par: trava por produto dentro do gatilho; o segundo espera e sai marcado.
- Provedores: Mercado Pago permite cancelar Pix pendente (PUT status=cancelled). Único provedor de Pix da vitrine. AustPay/Appmax/Pagar.me/Vindi não geram Pix nesse fluxo; cartão não tem "pendente" para cancelar aqui.

### (c) Conferência antes da cobrança
- `campanha_oferta_cobranca_check` (só servidor) reprecifica/remove pelo lote do dia e recusa a cobrança se algo mudou. Chamado em `mercadopago-create-pix` (antes de reservar prêmio/criar cobrança) e em `pagarme-create-charge` (logo após ler o pedido; se já existe cobrança aprovada/em análise, não confere e deixa a guarda de sempre responder).

### Arquivos de pagamento tocados
`mercadopago-create-pix/index.ts` (2 blocos + marca no snapshot), `pagarme-create-charge/index.ts` (1 bloco de conferência), `split-payment/index.ts` (percentual), `event-order-route-to-pos/index.ts` (segura pedido marcado), `PaymentSection.tsx` (prop opcional `pixAmountOverride`). NÃO tocados: guarda de duplicidade, idempotência, void, `payment-webhook`, `mercadopago-check-payment`, `webhook-verification`, cascata.

### O que passa a rodar para pedido normal
- Funções de cobrança/telas: nada (a decisão é pelo item no próprio pedido já carregado). `split-payment` e `event-order-route-to-pos` só leem colunas a mais na leitura que já faziam.
- Banco, no instante em que um pedido vira pago: uma leitura por índice em `campanha_oferta_pedido_itens` (vazia) no gatilho novo, além da checagem que já existia. Nenhuma escrita.

### Não garantido / não exercitado
- Nenhuma cobrança, Pix ou cancelamento real foi feito: provedor simulado nos testes. O cancelamento real no Mercado Pago precisa ser visto no teste do Matthews.
- Não há reserva de par: duas clientes podem gerar Pix do último par; a segunda cai no cancelamento ou na marca.
- Cancelador fora do ar: fila fica pendente sem reprocesso automático até o próximo lote esgotado; o pagamento tardio continua protegido pela marca.
- Pedido marcado ainda recebe a confirmação automática de pagamento e segue as rotinas de pós-pagamento que não são estoque/Expedição (cashback, convite do catálogo, Meta).
- Checkout transparente fora do carrinho (`/checkout`) e pagamento dividido não fazem a conferência (c); o valor cobrado no Pix é sempre o do servidor, mas a tela do `/checkout` ainda mostra a conta antiga antes de gerar.
- Desconto do pedido (cupom/prêmio) pode levar item abaixo do custo independentemente do Pix; a trava de custo cobre só oferta + Pix.

### Conferir no teste individual do Matthews
1. Ligar as 3 chaves no evento de teste. Item com oferta de 10%: carrinho mostra Pix com 5%; item acima de 10%: "no Pix" igual ao cartão; misto: Pix só na parte com direito. Valor do QR = valor da tela.
2. Lote de 1 par, dois carrinhos (A e B), gerar Pix em B, pagar A: B perde o item em até 30 s e o Pix de B aparece cancelado no app do banco/Mercado Pago; registro em `campanha_oferta_pix_cancelamentos` = cancelado.
3. Tentar gerar Pix/cartão em carrinho com lote esgotado: recusa com mensagem.
4. Só se ele quiser testar a corrida: pagar um Pix antigo antes do cancelamento → pedido em Pagamentos para conferir como "Pago após lote esgotado", fora da Expedição; estornar pela tela normal.

### Desfazer
`docs/campanhas/DESFAZER-OFERTAS-PAGAMENTO-2026-12-16.sql` (desliga as chaves; opcionalmente volta gatilhos/função ao estado anterior, sem apagar histórico).

## Provas e publicação
- Parte de pagamento: 17 testes novos da regra/cancelamento (provedor simulado), prova SQL `src/test/sizeOfferPayment.database.sql` em banco descartável, respostas reais de 4 pedidos normais iguais byte a byte antes/depois (carrinho e pagamento dividido).
- 39 testes Vitest passaram; provas SQL em banco descartável (15 grupos + escrita atômica, conflito de versão, invalidar carrinhos e cashback).
- Navegador com respostas fictícias: chave desligada, escolher/trocar número, de/por, último par, sacola preservada, carrinho esgotado sem botão de pagamento, aviso de item removido.
- Função implantada de live real com chave desligada: abertura antes/depois byte a byte igual, inclusive enviando número 36. Botão sem autenticação 401; webhook sem verificação 403.
- Fotos: todas as 1.719 fotos cadastradas tinham URL medium do host esperado; 2 arquivos reais devolveram 200. A vitrine verifica associação por cor; não promete que todas as URLs futuras estarão online.
- Banco confirmado: 0 eventos ligados, 0 público/ajustes/itens e 0 fotografia. Não houve mensagem, template ou operação financeira real.
- Revisão independente identificou fragilidade da prova histórica 0442 em instalação sem dados de loja ou evento já configurado. A prova operacional reutilizável agora é `src/test/sizeOffer.database.sql` com base fictícia e servidor descartável. A migração histórica aplicada permanece no histórico; sua execução em instalação sem esses dados ainda exige atenção (não alteramos história gerada).

## Desligar
Desligar `size_offer_enabled` e `size_offer_buttons_enabled` no evento. Não apagar pedidos/itens nem alterar gateways; preserva histórico. Política de preço/controle pode permanecer configurada, sem efeito com chaves desligadas.
