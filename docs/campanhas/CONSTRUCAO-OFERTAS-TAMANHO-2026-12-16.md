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

### Revisão de 17/12/2026 (créditos de volta) — achados e o que foi feito
Achados da revisão independente da parte de pagamento (16/12):
| # | Gravidade | Achado | Situação |
| --- | --- | --- | --- |
| 1 | Média | Pagamento dividido: partes em Pix/cartão não conferiam o lote e o Pix da parte não entrava no cancelamento | Corrigido: `split-payment` confere antes de `create_pix`/`charge_card` (sem consulta nova para pedido normal); gatilho enfileira partes com cobrança no Mercado Pago (pendente cancela; parte já paga vira aviso) |
| 2 | Média | `/checkout/order/...` mostrava o Pix cheio para pedido com oferta, e o QR saía com o valor do servidor | Corrigido: `split-payment get` devolve `offer_pix` (só pedido com oferta e regra ligada) e a tela usa esse valor; se o total da tela não bate (prêmio/frete alterado agora) não promete desconto |
| 3 | Média | Fila do cancelamento: 10 por chamada e sem reprocesso próprio | Corrigido: esvazia em rodadas por até ~40 s; falha volta com espera (45 s, 90 s), máximo 3 tentativas, depois "falhou" + Pagamentos para conferir; a função se chama de novo sozinha (sem cron); tentativa travada é encerrada na reserva seguinte; fila parada há 5 min aparece no painel com "Tentar cancelar o Pix" |
| 4 | Média | Botão "Conferido" escondia pedido "pago após lote esgotado" | Corrigido em 16/12 |
| 5 | Baixa | Pedido liberado em evento do canal site ou sem loja padrão não baixava estoque | Aviso: "Liberar para a Expedição" alerta o administrador para conferir a baixa do par (a função de estoque de pedido normal não foi tocada) |

Lacunas fechadas além da revisão:
- Pedido "pago após lote esgotado" (marca ativa): `livete-payment-confirmation` não envia a confirmação automática e `grantSelfserviceCashback` não gera cashback; o reparo do `mercadopago-poll-pending` ignora o pedido marcado. Depois de liberado pelo administrador, volta ao fluxo normal (cashback pela venda criada; confirmação pelo reparo enquanto o evento estiver ativo). A cliente não recebe nada automático enquanto marcado. Texto proposto para a equipe enviar à mão (aguarda ok do Matthews):
  > Oi, {{nome}}! Recebemos o seu Pix, mas o último par dessa oferta foi vendido instantes antes de o pagamento entrar. Você prefere trocar por outro modelo ou numeração, ou receber o valor de volta? Me avisa aqui que eu resolvo agora.
- `/checkout`: a conferência do lote já valia (a tela cobra por `mercadopago-create-pix` e `pagarme-create-charge`, que conferem pelo pedido); faltava só a exibição, corrigida acima. Pagamento dividido está desligado na loja hoje (`split_payment_enabled=false`), mas a conferência foi aplicada mesmo assim.

Pedidos normais depois da publicação (deploy às 20:10 UTC = 17:10 de Brasília em 16/12): nenhum pedido foi pago nem criado depois dela (último pago: 17:04 UTC), então não existe amostra real para comparar. O que foi conferido: 0 erro novo nas funções (acessos reais 200 em carrinho, área de membros, catálogo, checkout e pagamento dividido; os únicos 4xx/5xx das 20:10 foram os testes de fumaça do próprio agente); 0 pedidos marcados, 0 linhas na fila, 0 itens de oferta, 0 eventos com chave; gatilho de baixa só ganhou a condição "sem marca"; prova em banco descartável com pedido normal pagando e baixando com as chaves ligadas e desligadas; respostas de 6 pedidos normais iguais byte a byte antes/depois do deploy de 17/12. A conferência com pedido real pago fica para o primeiro pagamento de amanhã.

Cupom/prêmio abaixo do custo: a fotografia continua vazia (0 linhas em 17/12 00:33 UTC), então não há casos contáveis ainda. Consulta para depois da foto (troque 10 pelo percentual do cupom/prêmio):
```sql
SELECT count(*) FROM campanha_oferta_snapshot s JOIN pos_products p ON p.id = s.product_id
WHERE s.snapshot_date = (SELECT max(snapshot_date) FROM campanha_oferta_snapshot)
  AND s.store_id = '1c08a9d8-fc12-4657-8ecf-d442f0c0e9f2' AND s.regra_aplicada IS NOT NULL AND s.pares_em_oferta > 0 AND COALESCE(s.tem_foto,false)
  AND round(s.preco_com_desconto * (1 - 10/100.0), 2) < p.cost_price;
```
Regra a decidir pelo Matthews (nada construído): (A) cupom e prêmio em dinheiro/percentual não valem para item de oferta (só frete grátis e prêmio físico); (B) valem, mas param no custo do item; (C) valem sem limite.

Segunda revisão independente (17/12, sobre as correções acima): 1 alto, 1 médio, 1 baixo.
- Alto, NÃO corrigido por estar na área congelada (aplicação do pagamento do Mercado Pago, `_shared/mercadopago-order-payment.ts`): se o pedido marcado tiver sessão ativa do checkout por IA (`livete_checkout:<pedido>`), esse caminho ainda envia "Pagamento confirmado... já está sendo preparado". Também o aviso externo de pagamento confirmado (`notifyPaymentConfirmed`) continua saindo para pedido marcado. Correção proposta: pular os dois quando a marca está ativa; aguarda ok do Matthews.
- Médio, corrigido: ao liberar, o painel dispara a confirmação normal (com a trava de mensagem única).
- Baixo, corrigido (migração 0450): aviso de conferir estoque só quando não há loja padrão nem retirada.
- Tempo do cancelador reduzido (25 s de processamento + espera de até 100 s) para caber no limite de vida da função.

### Não garantido / não exercitado
- Nenhuma cobrança, Pix ou cancelamento real foi feito: provedor simulado nos testes. O cancelamento real no Mercado Pago precisa ser visto no teste do Matthews.
- Não há reserva de par: duas clientes podem gerar Pix do último par; a segunda cai no cancelamento ou na marca.
- Nova tentativa do cancelador depende de a função estar no ar; se ela cair durante a espera, a fila fica parada até a equipe clicar em "Tentar cancelar o Pix" (aparece no painel após 5 min) ou até outro lote esgotar. O pagamento tardio continua protegido pela marca.
- Pedido marcado ainda dispara a compra para a Meta e o convite do catálogo pós-pagamento (não mexidos: cross-sell e Meta estão fora do pedido).
- Parte de pagamento dividido já paga quando o lote acaba: vira aviso para a equipe; o pedido só recebe a marca quando todas as partes estiverem pagas.
- A exibição no `/checkout` e os botões novos do painel não foram vistos no navegador com pedido de oferta real (só teste automático da conta).
- Desconto do pedido (cupom/prêmio) pode levar item abaixo do custo independentemente do Pix; aguarda decisão acima.

### Conferir no teste individual do Matthews
1. Ligar as 3 chaves no evento de teste. Item com oferta de 10%: carrinho mostra Pix com 5%; item acima de 10%: "no Pix" igual ao cartão; misto: Pix só na parte com direito. Valor do QR = valor da tela.
2. Lote de 1 par, dois carrinhos (A e B), gerar Pix em B, pagar A: B perde o item em até 30 s e o Pix de B aparece cancelado no app do banco/Mercado Pago; registro em `campanha_oferta_pix_cancelamentos` = cancelado.
3. Tentar gerar Pix/cartão em carrinho com lote esgotado: recusa com mensagem.
4. Só se ele quiser testar a corrida: pagar um Pix antigo antes do cancelamento → pedido em Pagamentos para conferir como "Pago após lote esgotado", fora da Expedição; estornar pela tela normal.

### Desfazer
`docs/campanhas/DESFAZER-OFERTAS-PAGAMENTO-2026-12-16.sql` (desliga as chaves; opcionalmente volta gatilhos/função ao estado anterior, sem apagar histórico; inclui a revisão de 17/12).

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
