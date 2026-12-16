# Ofertas por tamanho — plano do primeiro teste real (16/12/2026)

Pedido do Matthews: "Quero colocar o projeto pra rodar rapidamente mesmo com baixa cobertura que é para irmos testando."
Este arquivo é **só plano**. Auditoria feita em horário de loja, somente leitura e leve (a leitura completa das ofertas não rodou). Nada foi construído, nenhum template criado, nenhum disparo feito.

## Resumo
Quase tudo já existe: vitrine pública com carrinho e pagamento, disparo por template com código de rastreio por cliente, cotas e intervalo por classificação, funil de cliques e ROAS. Falta pouco e é pequeno:
1. a vitrine ler as ofertas do dia filtradas por número (hoje ela lê uma lista montada pela equipe por evento);
2. a trava do lote;
3. o grupo de controle e o filtro "número na ficha";
4. ligar o pedido da vitrine ao disparo no funil;
5. um template com botão de link aprovado na Meta (não achei nenhum já usado).

## 1. O que já existe e serve

### a) Página da oferta
- **Vitrine pública com carrinho**: página `/pedido/:slug/vitrine` (`src/pages/LiveCatalogPublicPage.tsx`) + função `supabase/functions/live-catalog-public` (ações `open`, `view`, `identify`, `checkout`). A cliente monta o próprio pedido fora da live, informa WhatsApp/CPF/endereço (reaproveita a ficha quando o CPF confere), o servidor cria o pedido (`orders.origin = 'catalog'`, um carrinho aberto por cliente) e ela paga na página do carrinho da live (`/pedido/:slug/carrinho/:id`, `SelfServiceCartPage` → `PaymentSection`). Já usada de verdade: 20 eventos com vitrine ligada, 1.329 visitas, 83 pedidos, 56 pagos.
- Os produtos da vitrine vêm de `event_catalog_products` (por evento): preço cheio, preço de oferta **por produto do evento** e variações que a equipe liga/desliga (`_shared/catalog-availability.ts` — disponibilidade manual, nunca estoque físico). Montagem pela tela `EventCatalogManager`.
- Outras peças: catálogo pós-pagamento por convite (`live-catalog`, `/pedido/:slug/catalogo/:token`); leitura pública de produtos do ERP sem carrinho (`marketing-catalog-public` + `erp_catalog_public_items`, até 50 produtos, devolve nome, preço, cor, tamanho, foto e "tem estoque"); checkout público (`checkout-public`).
- **Fotografia diária** (`campanha_oferta_snapshot`): tem tudo que a vitrine precisa para decidir o que mostrar — variação, loja, tamanho, regra aplicada, pares em oferta, preço cheio, preço com desconto, se tem foto (sem custo já fica fora da oferta pela regra). Primeira foto: madrugada de 17/12.
- **O que falta para a vitrine por número lendo a foto:** (1) a vitrine lê só `event_catalog_products`, não a foto; (2) não existe filtro por número; (3) a foto diz se tem foto, mas não guarda o endereço da imagem — a imagem tem de vir de `erp_catalog_public_items` (não conferi ainda se ele devolve imagem para todas as variações marcadas "tem foto" na foto: é a primeira conferência da etapa 1); (4) a foto só é legível por admin: a vitrine precisa de leitura própria no servidor.

### b) Preço promocional por tamanho
- Hoje o preço do item é decidido **no servidor** na hora de fechar a vitrine (`live-catalog-public`, linha ~227: `price = offer_price ?? original_price`) e fica gravado no item do pedido (`orders.products`). O preço do produto no PDV, no site e na live não é tocado. O navegador não manda preço.
- Jeito mais simples e seguro: o mesmo caminho, trocando a origem do preço — o servidor lê a foto do dia para aquela variação e grava no item `price = preco_com_desconto`, mais uma marca da oferta (dia da foto, variação, regra, desconto). Nada muda em `pos_products`.
- O item de oferta da vitrine já nasce como "promo" e hoje **não gera cashback** (regra existente da vitrine). O desconto de 5% do Pix é calculado depois, no pagamento, e somaria por cima — ver decisão 3.

### c) Trava do lote no pagamento
- Hoje **não existe trava de estoque no pagamento**: `mercadopago-create-pix` (linha ~213) e `pagarme-create-charge` (linha ~1353) chamam `checkOrderStock` só para avisar no registro, sem bloquear; e itens de vitrine são pulados de propósito (`inventoryCheckedItems`).
- O único ponto que hoje barra uma cobrança antes do gateway é `_shared/purchase-ban.ts` (`guardPurchaseRequest`), já chamado em `mercadopago-create-pix`, `pagarme-create-charge`, `austpay-create-pix`, `austpay-charge-card`, `checkout-public`, `split-payment`, `paypal-create-order` e `point-create-order`.
- Venda online/live baixa **sempre da Loja Pérola** (regra do dono de 23/11). Lote parado da Loja Centro vendido pela vitrine baixaria da Pérola — ver decisão 2.
- Dois jeitos de encaixar a trava (ver etapa 3):
  - **B — sem tocar em pagamento:** a página do carrinho (leitura do carrinho em `live-selfservice`) confere o lote e não mostra o pagamento quando acabou; quando um pedido com item de oferta é pago e o lote zera, os outros carrinhos abertos com aquele item são cancelados ("perde o carrinho").
  - **A — conferência antes da cobrança:** uma checagem a mais no ponto compartilhado que já barra compra, valendo só para pedido com item de oferta. É um arquivo usado por todos os pagamentos → só com o ok do Matthews, por causa do congelamento.
- **Limite que nenhum dos dois resolve:** Pix já gerado antes de o lote acabar ainda pode ser pago depois. Isso é o assunto congelado ("não é pra corrigir nada ainda a respeito de pagamento duplicado") — o plano **não toca** nisso. Para o teste: tratar na mão (troca de produto ou estorno) e medir quantas vezes acontece.

### d) Template com botão
- **Não achei nenhum disparo, em todo o histórico, feito com template de botão de link.** 59 disparos levaram link nosso no texto/variável; 26 já saíram com código por cliente; 13.594 cliques registrados.
- Não deu para confirmar daqui quais templates aprovados na Meta têm botão de link: a lista é lida da Meta na hora pela tela de disparo (`meta-whatsapp-get-templates`); o registro local (`meta_template_status_log`, 109 nomes aprovados) não guarda os botões. **O Matthews confere na tela de disparo** (ou eu confiro com uma sessão dele).
- Números oficiais com disparo nos últimos 90 dias: Meta Pérola (31 disparos), Meta Centro (12), Ravena (3).
- **O disparo já aceita botão com link e código por cliente:** o final do link do botão é fixo por disparo (`MassTemplateDispatcher`, campo `button_url_N`; `dispatch-worker` linhas ~287-293) e o worker acrescenta sozinho o código de cada destinatário (`_shared/dispatch-tracking.ts`, `tagDispatchComponents`) quando o botão aponta para `checkout.bananacalcados.com.br/pedido/…`, `/ao-vivo/…` ou `/vip/…` e termina em `{{1}}`. A vitrine fica em `/pedido/…`, então já serve.
- Para o link levar à vitrine do número dela **sem mexer no disparo**: um disparo por número, com o final do botão apontando para a vitrine daquele número. Número diferente por cliente dentro do mesmo disparo exigiria variável nova — fica para depois.
- Falta: criar e aprovar na Meta um template com botão `https://checkout.bananacalcados.com.br/pedido/{{1}}` (depende da aprovação da Meta).

### e) Público
- Classificação, cota mensal, intervalo mínimo e opt-out já são aplicados **na hora de enfileirar** (`enqueue_dispatch_recipients_guarded` + `dispatch_touch_limits`): quente 4/mês, morno 3/mês, frio 1/mês, 5 dias entre toques. O tipo "oferta" é permitido para quente, morno e sem classificação; **frio não recebe oferta** pela regra atual.
- O construtor de públicos (`bc_match_audience`) filtra por tamanhos **comprados**, não pelo número da ficha, e não filtra por classificação.
- **Grupo de controle não existe** em nenhum lugar.
- Falta: filtro "número na ficha" e separação do grupo de controle (etapa 4). Para o primeiro teste dá para montar a lista no servidor, sem tela.

### f) Medição
- Funil por disparo (`dispatch_tracking_funnel`, tela `DispatchTrackingFunnel`): enviados → entregues → cliques → cadastros → pedidos → pagos → receita. A vitrine já registra o clique com o código (`dispatch_link_click`) e guarda o código na visita e no pedido.
- **Furo:** o funil só conta pedido ligado ao disparo (`orders.dispatch_id` ou acesso do cadastro da live). O pedido da vitrine guarda o código mas **não é ligado ao disparo** — 0 dos 83 pedidos de vitrine têm vínculo. Sem corrigir, o funil mostraria cliques e zero pedidos.
- ROAS por disparo (`dispatch-attribution`, por telefone e janela de tempo) pega a venda por qualquer canal e não depende desse vínculo.
- Falta: ligar o pedido da vitrine ao disparo (pequeno) e uma consulta comparando compra em N dias entre quem recebeu e o grupo de controle.

### g) Cobertura com o que existe hoje
**Não consegui os pares em oferta por número a partir da leitura de 15/12:** o resultado bruto daquela leitura não ficou guardado (só os relatórios, que não têm quebra por número), a fotografia ainda está vazia e a leitura pesada não pode rodar agora. Sai na manhã de 17/12 com a consulta abaixo.

Clientes com o número na ficha (16/12, depois da carga):

| Número | Fichas | Quente | Morno | Frio | Silêncio | Sem classe | **Alvo (quente + morno)** |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 34 | 376 | 182 | 135 | 14 | 36 | 9 | **317** |
| 35 | 836 | 461 | 273 | 18 | 61 | 23 | **734** |
| 36 | 1.315 | 690 | 442 | 50 | 100 | 33 | **1.132** |
| 37 | 1.334 | 734 | 407 | 45 | 114 | 34 | **1.141** |
| 38 | 923 | 512 | 299 | 24 | 61 | 27 | **811** |
| 39 | 552 | 293 | 175 | 24 | 47 | 13 | **467** |

Alvo ainda sem descontar cota do mês e intervalo de 5 dias (isso é aplicado ao enfileirar).

Teto do estoque por número — variações com saldo (com custo) / pares. **Não é a oferta**: na leitura de 15/12, 1.071 das 2.440 variações com saldo estavam em oferta e 468 das ofertas não tinham foto.

| Número | Pérola: variações (com custo) / pares | Centro: variações (com custo) / pares |
| --- | --- | --- |
| 34 | 216 (203) / 432 | 113 (105) / 132 |
| 35 | 232 (219) / 591 | 103 (99) / 147 |
| 36 | 218 (205) / 707 | 136 (131) / 211 |
| 37 | 213 (200) / 625 | 103 (98) / 167 |
| 38 | 189 (184) / 433 | 106 (102) / 144 |
| 39 | 135 (131) / 265 | 65 (63) / 76 |

**Indicação provisória: 36** (segundo maior público, maior estoque na Pérola); 37 é equivalente em público. Confirmar com a foto de 17/12:

```sql
select tamanho, loja, regra_aplicada,
       count(*) variacoes, sum(pares_em_oferta) pares,
       count(*) filter (where tem_foto) variacoes_com_foto,
       sum(pares_em_oferta) filter (where tem_foto) pares_com_foto,
       round(sum(pares_em_oferta * preco_com_desconto) filter (where tem_foto), 2) valor_com_foto
from campanha_oferta_snapshot
where snapshot_date = (select max(snapshot_date) from campanha_oferta_snapshot)
  and regra_aplicada is not null and pares_em_oferta > 0
  and tamanho in ('34','35','36','37','38','39')
group by 1, 2, 3 order by 1, 2, 3;
```

## 2. O mínimo a construir (etapas pequenas, cada uma atrás de chave desligada)

| Etapa | O que é | Esforço | Publicar? |
| --- | --- | --- | --- |
| 0 | Preparação sem código: escolher o número, criar o evento da campanha (frete, parcelas, número de WhatsApp), criar e aprovar o template com botão na Meta. | pequeno (Matthews + equipe) | não |
| 1 | **Vitrine por número lendo a foto do dia.** A mesma vitrine, com a origem dos produtos trocada por chave do evento: itens do número pedido, só com foto, só Pérola (decisão 2), com "de/por". Reaproveita cadastro, carrinho e página de pagamento. Primeira conferência: imagem disponível para os itens marcados com foto. | médio | sim (a página passa a aceitar o número e mostrar "de/por") |
| 2 | **Preço da oferta no item.** Servidor grava no item o preço com desconto da foto do dia + a marca da oferta. Sai junto com a etapa 1. | pequeno | não |
| 3 | **Trava do lote (caminho B).** Contador de pares liberados × pagos por variação da oferta; carrinho não mostra pagamento com lote esgotado; ao esgotar, cancela os outros carrinhos abertos com o item. Sem tocar nas funções de pagamento. O caminho A (antes da cobrança) fica pronto no papel, esperando o ok do Matthews. | médio | sim (aviso "essa oferta acabou" no carrinho) |
| 4 | **Público + grupo de controle.** Lista "número X na ficha, quente/morno, sem opt-out", com 10% sorteados de forma fixa e guardados como controle (não recebem). Primeiro teste: lista montada no servidor. Filtro na tela de públicos depois. | pequeno | não (a versão com tela, sim) |
| 5 | **Medição.** Ligar o pedido da vitrine ao disparo pelo código; consulta "recebeu × controle" (compra em 7 e 14 dias, por qualquer canal). | pequeno | não |
| 6 | **O teste.** Um número, um disparo pequeno (sugestão: 300 a 500 clientes quentes/mornas), tipo "oferta", fora de live, com teste do template em um número interno antes. | pequeno | — |

**Atalho possível (decisão 1):** fazer o primeiríssimo teste **sem a etapa 1**, com uma vitrine montada à mão pela equipe na tela que já existe (um evento "Ofertas 36" com uns 20 produtos, só a variação 36 ligada, preço de oferta digitado a partir do relatório). Funciona hoje, sem código e sem publicar; a "trava do lote" seria a equipe desligar a variação quando vender. Ainda precisaria das etapas 0, 4 e 5. Serve para medir se a cliente clica e compra antes de construir o resto; não serve para rodar toda semana.

Ordem sugerida: 0 e 5 em paralelo → 4 → 1+2 → 3 → 6. Com o atalho: 0 → 5 → 4 → 6.

## 3. O que pode ficar para depois sem prejudicar o teste
- Mini site completo (busca, categorias, várias numerações na mesma página).
- Agendamento automático do disparo a partir da foto.
- Lançamentos.
- Teste A/B de texto.
- Número diferente por cliente dentro do mesmo disparo (variável nova no template).
- Lotes da Loja Centro (dependem de decisão sobre de onde baixa o estoque).
- Filtro "número na ficha" e grupo de controle dentro das telas.
- Frio e sem classificação no público.
- Trava antes da cobrança (caminho A) e o Pix gerado antes de o lote acabar (assunto congelado).
- Perguntar o número no cadastro da live (chave já existe, desligada) para aumentar a cobertura.

## 4. Riscos e o que não pode quebrar
- **Envio do link do carrinho, confirmação de cadastro por código, fila do autoatendimento, cross-sell e catálogo pós-pagamento:** a vitrine e a página do carrinho são as mesmas da live. Tudo novo entra por chave do evento da campanha; evento de live sem a chave fica idêntico. Testes automáticos com a chave desligada antes de publicar.
- **Velocidade do disparo:** nada muda no worker, no orquestrador nem no ritmo. A vitrine lê a foto do dia (uma consulta por abertura, com índice), nunca a leitura pesada.
- **Pagamentos:** o plano não altera nenhuma função de pagamento (caminho B). Fica aceito o risco do Pix já gerado pago depois do lote acabar.
- **Estoque:** venda da vitrine baixa da Pérola. Oferta de lote da Centro venderia par que está em outra loja → primeiro teste só com lotes da Pérola.
- **Preço abaixo do custo:** a regra "nunca abaixo do custo" vale para o preço da oferta; os 5% do Pix por cima podem furar isso nos lotes de 50% (decisão 3).
- **Foto velha:** a oferta do dia vem da foto da madrugada; par vendido na loja durante o dia continua aparecendo até a trava (etapa 3) ou até a próxima foto. Lote de 1 par é o caso mais sensível (decisão 6).
- **Número estimado errado:** 4.981 fichas têm número estimado pelas compras (3.305 por um par só). A vitrine deve deixar trocar de número com um toque; a equipe pode mandar outra lista, como o Matthews disse.
- **Cota do mês:** o disparo de oferta gasta um toque do mês da cliente; pode tirar espaço do convite de live da semana.
- **Template novo:** precisa de aprovação da Meta e, por ser marketing, conta no limite do número.

## 5. Decisões do Matthews
1. **Caminho do primeiro teste:** atalho com vitrine montada à mão (mais rápido, sem código) ou já direto a vitrine automática lendo a foto?
2. **Só lotes da Pérola no primeiro teste?** (venda online baixa da Pérola).
3. **Pix e cashback sobre a oferta:** os 5% do Pix somam por cima do preço de oferta? Item de oferta gera/aceita cashback? (hoje, item de oferta da vitrine não gera cashback).
4. **Trava do lote:** começar pelo caminho B (sem tocar em pagamento) e aceitar, no teste, o caso do Pix já gerado? Ou esperar para fazer o A?
5. **Número, tamanho do teste e controle:** 36 (ou 37)? Quantas clientes? 10% de controle?
6. **Lote de 1 par entra na vitrine?** Ou só variações com 2 pares ou mais em oferta.
7. **Validade do preço no carrinho:** o preço fica o do dia em que ela colocou no carrinho até o lote acabar, ou é refeito a cada foto?
8. **Evento da campanha:** frete, parcelas e por qual número de WhatsApp sai (Meta Pérola?).
9. **Template:** texto e imagem do template com botão (eu sugiro o texto; quem cria e envia para aprovação é ele).

## 6. Respostas do Matthews (16/12/2026, 14:11)
1. **Caminho:** vitrine **automática** lendo a foto do dia, com a equipe podendo **alterar e acrescentar itens à mão**. (O atalho só-manual fica descartado como caminho principal.)
2. **Só lotes da Pérola** no primeiro teste: sim.
3. **Pix sobre a oferta:** oferta de **até 10%** soma com o desconto do Pix; oferta **acima de 10%** leva só o desconto da oferta, **sem** o desconto do Pix. Vale por item e precisa ser respeitado em todo ponto que calcula valor de Pix (mesma lista da regra do cashback). Cashback sobre item de oferta: não respondido — fica como está hoje (item de oferta não gera cashback).
4. **Trava do lote:** quando o lote acaba, **o Pix já gerado tem de ser cancelado**. Isso vai além do caminho B: exige cancelar a cobrança pendente no provedor para os carrinhos que perderam o lote. É peça nova (não é correção de pagamento duplicado), mas encosta nas funções de pagamento — construir só com o ok dele na hora, isolada e por chave.
5. **Número, tamanho e controle:** ele não entendeu a pergunta — reexplicada no chat; aguardando.
6. **Lote de 1 par entra** na vitrine.
7. **Validade do preço no carrinho:** ele pediu exemplo; indicou que deve **acompanhar a foto** (preço refeito a cada foto). Aguardando confirmação depois do exemplo.
8. **Por onde sai:** instâncias da **API oficial do WhatsApp** que tenham template de **utilidade** adaptável ao texto, com **botões para a cliente dizer se quer receber ou não**. Consequência: o "não quero" precisa gravar o descadastro que já existe (mesma supressão do PARAR); o "quero" leva à vitrine do número dela.
9. **Template:** ele já está tentando criar templates de utilidade adaptáveis na Meta. Risco a acompanhar: template de utilidade usado para oferta pode ser reclassificado/recusado pela Meta.

## Primeira construção autorizada (16/12)
A primeira construção e o roteiro individual estão em `CONSTRUCAO-OFERTAS-TAMANHO-2026-12-16.md`. Teste só com Matthews; controle padrão 0. Preço configurável, padrão acompanha foto. Pix e cancelamento seguem apenas no desenho. Chaves desligadas, sem envio real.
