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
| `size_offer_price_mode` | `acompanha_oferta` | `acompanha_oferta` ou `preco_visto` |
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

## Pagamentos — SOMENTE DESENHO, aguardando ok
### (a) Oferta + desconto do Pix
Nova chave proposta `size_offer_pix_rule_enabled=false`, além de `size_offer_enabled`, somente item com `size_offer`.
- Helper novo compartilhado resolve item por item: até 10% aplica desconto Pix sobre preço da oferta; acima de 10% mantém só oferta. Mantém bloqueio com cashback/voucher e valores autoritativos do servidor.
- Pontos a tocar com autorização: `mercadopago-create-pix` (143,288–315), `split-payment` (get/setup), `live-selfservice` (mapOrder/pix_total), `live-member-area` (1068–1070), `PaymentSection` e exibições de Pix/parcelas na área de membros/carrinho. Auditar também textos de total Pix nos chats.
- Testar carrinho misto, frete, voucher/cashback, oferta 10% e 10,01%, parcelas divididas e arredondamento. Risco: exibição e gateway cobrarem valores diferentes ou mexer em charge já criada. Não recalcular cobrança persistida, não alterar cascata/idempotência/congelamento.
### (b) Cancelar Pix quando lote acaba
Chave proposta `size_offer_cancel_pix_enabled=false`, apenas evento+pedido com marca de oferta.
- Adaptador isolado novo para cancelamento de cobrança pendente; identificar a conta e Pix exatos por `orders.mercadopago_payment_id`, `mp_account_id` e `gateway_snapshot`. Reconsultar provedor, cancelar apenas pendente/cancelável; se aprovado/estado incerto, registrar para equipe, nunca fingir cancelamento.
- A invalidação do lote criaria tarefa persistida pequena; trabalhador existente ou chamada dirigida processa, sem cron novo de minuto. Estado confirmado/erro auditado antes de avisar que cancelou.
- Pontos previstos: RPC de invalidação de ofertas, novo worker/adaptador em `_shared`, `mercadopago-create-pix` (revalidação antes de criar), `live-selfservice` e página do carrinho (aviso), polling/webhook apenas para conciliar status de Pix específico invalidado. Avaliar AustPay somente se esse pedido tiver Pix desse provedor.
- Risco: corrida aprovação × cancelamento, falha de rede e Pix antigo continuar pagável. Nunca tocar correções de pagamento duplicado, webhook de liquidação ou idempotência sem autorização adicional.

**Limitação atual do caminho B:** não cancela Pix no provedor e não impede pagamento iniciado em tela já aberta/fora da página. Pode haver corrida entre conferência e cobrança. Carrinho esgotado mostra aviso para não usar Pix antigo; não promete cancelamento financeiro.

## Provas e publicação
- 39 testes Vitest passaram; provas SQL em banco descartável (15 grupos + escrita atômica, conflito de versão, invalidar carrinhos e cashback).
- Navegador com respostas fictícias: chave desligada, escolher/trocar número, de/por, último par, sacola preservada, carrinho esgotado sem botão de pagamento, aviso de item removido.
- Função implantada de live real com chave desligada: abertura antes/depois byte a byte igual, inclusive enviando número 36. Botão sem autenticação 401; webhook sem verificação 403.
- Fotos: todas as 1.719 fotos cadastradas tinham URL medium do host esperado; 2 arquivos reais devolveram 200. A vitrine verifica associação por cor; não promete que todas as URLs futuras estarão online.
- Banco confirmado: 0 eventos ligados, 0 público/ajustes/itens e 0 fotografia. Não houve mensagem, template ou operação financeira real.
- Revisão independente identificou fragilidade da prova histórica 0442 em instalação sem dados de loja ou evento já configurado. A prova operacional reutilizável agora é `src/test/sizeOffer.database.sql` com base fictícia e servidor descartável. A migração histórica aplicada permanece no histórico; sua execução em instalação sem esses dados ainda exige atenção (não alteramos história gerada).

## Desligar
Desligar `size_offer_enabled` e `size_offer_buttons_enabled` no evento. Não apagar pedidos/itens nem alterar gateways; preserva histórico. Política de preço/controle pode permanecer configurada, sem efeito com chaves desligadas.
