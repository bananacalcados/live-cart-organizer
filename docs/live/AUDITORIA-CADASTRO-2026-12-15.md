# Auditoria — cadastro e pagamento da live (15/12/2026)

Somente leitura: nenhum código, banco, função, chave ou configuração foi alterado; nenhuma mensagem enviada, nenhum pedido de teste criado. Havia live no ar (LIVE 15/12 Site), então as medições usaram só os pedidos e acessos das lives citadas.

Lives medidas: **05/12, 08/12, 09/12, 12/12 e 14/12** (as 5 últimas concluídas). A de hoje (15/12) aparece à parte, como parcial. Todas no modo "WhatsApp + Cadastro online" (`events.operation_mode = 'whatsapp_autoatendimento'`). Pedidos do catálogo pós-pagamento (`origin = 'catalog'`) ficaram de fora.

Onde está escrito "não comprovado", não achei prova no código nem nos dados.

---

## Resumo em 10 linhas

1. O cadastro só vale depois que a cliente **envia a mensagem com o código `#XXXXX` no WhatsApp**. Preencher a tela não confirma nada.
2. A tela de cadastro **mostra os produtos, o preço, o frete, o total no Pix e no cartão e as parcelas** sempre que acha um pedido aberto da cliente. Não há botão de pagar antes da confirmação, mas a tela inteira fala de pedido ("Confirmar meu pedido no WhatsApp").
3. Cadastrar **não cobra nada**, porém leva direto ao pagamento: a resposta automática da confirmação já é o **link do carrinho**.
4. Os dados **não confirmam** que ver o produto derruba o cadastro: quem viu o produto na tela confirmou mais (77%) do que quem não tinha pedido (44%). Isso não mede a intenção de quem nem abriu o link — **não comprovado** para um lado nem para o outro.
5. **Os 4 dígitos sozinhos não puxam cadastro de lives anteriores.** Eles só ligam o pedido a quem digitou o WhatsApp no link **da mesma live**.
6. Cliente que já tinha cadastro confirmado em live anterior: em 105 pedidos (6 lives), **nenhum** teve o cadastro antigo aproveitado sozinho. 49 confirmaram de novo, 29 foram preenchidos pela equipe, 26 já tinham confirmado na própria live.
7. O cadastro vitalício está construído, mas **desligado em todas as lives** (nenhum evento com a chave ligada) e o botão da equipe para reaproveitar cadastro antigo **nunca foi usado** (0 registros).
8. Entre 3.378 pessoas com cadastro confirmado, **30% dividem o final de 4 dígitos com outra pessoa**. Dentro da mesma live é raro (1,8%). Por isso o final serve para achar o pedido na live, não para identificar a pessoa na base toda.
9. **Prazo de 20 minutos: o sistema não aplica.** O relógio de reserva existe, mas está desligado em todas as lives; mesmo ligado, vencer o prazo não cancela nem libera estoque. O que existe é cashback maior em 20 minutos e lembretes.
10. **Trava "1 produto até ter 1 pago": não existe.** Existe outra trava, parecida: não deixa montar/aumentar carrinho de quem tem cadastro incompleto.

---

## A) Fluxo do cadastro hoje

### De onde vem o link `/pedido/<slug>`
| Origem | Como | Prova |
|---|---|---|
| Direct do Instagram com link único | Ao criar o pedido, o banco agenda 1 direct por @ por live, só para quem ainda não se cadastrou. Link `/pedido/<slug>?c=<token>` | gatilho `enqueue_ig_live_cart_notification` (tipo `selfservice_register_dm`); envio em `supabase/functions/ig-live-cart-notify/index.ts:65-90`. Últimos 8 dias: 382 enviados, 40 pulados, 10 falhas |
| Resposta ao comentário na live | Regra "Live: pedido separado (com 4 dígitos)" responde o comentário mandando clicar em **FINALIZAR PEDIDO** | tabela `instagram_comment_rules` (`live_cart_ready`), 447 respostas em 8 dias. Para onde o botão FINALIZAR PEDIDO aponta: **não comprovado** (o botão não está no código; é configurado fora do sistema) |
| Lembrete de cadastro parado | 5 min depois de começar e não terminar, WhatsApp com o link do cadastro | follow-up tipo A, `_shared/live-followup-rules.ts`; 10 enviados em 8 dias |
| Área de membros | **não comprovado** que leve ao cadastro da live | — |

### Telas (`src/pages/SelfServiceOrderPage.tsx`, função `supabase/functions/live-selfservice/index.ts`)
1. **Identificação** — WhatsApp com DDD (obrigatório) e @ do Instagram (opcional). O WhatsApp digitado já é guardado na hora (`capture` → `selfservice_capture_initial`), cria o acesso em `live_selfservice_accesses` e, se não for cliente com compra, um lead em `event_leads`.
2. **Escolha do pedido** — só quando duas pessoas diferentes têm pedido aberto com o mesmo final na live. Mostra @, produtos, foto e total de cada um.
3. **Produto + formulário** (quando achou pedido) ou **formulário direto** (sem pedido).
4. **Código por WhatsApp** — só para quem já confirmou cadastro **nesta mesma live** (reaproveita sem preencher de novo).
5. **"Falta só um passo"** — abre o WhatsApp com a mensagem pronta para a cliente enviar.

### Campos
Nome completo, CEP, rua, número, complemento, bairro, cidade, UF, CPF, e-mail. Opcional: endereço de entrega diferente (vale só para o pedido). Validações no servidor: nome com sobrenome, CPF válido, e-mail real, CEP de 8 dígitos, endereço completo (`live-selfservice/index.ts:937-963`).

### O que grava
- `live_selfservice_accesses`: telefone digitado, @, pedidos ligados, rascunho enquanto digita (`form_draft`), `registered_at` ao enviar o formulário, código de confirmação.
- `customer_registrations`: uma ficha por pedido, com os dados do formulário.
- `orders.registered_at`: carimbado no envio do formulário.
- `customers.whatsapp`: preenchido se estava vazio ou só com os 4 dígitos.
- `customers_unified`: nome, CPF, e-mail e endereço.
- Sem pedido: `event_leads` (origem `autoatendimento`), só se não for cliente com compra anterior.

### Como vira "confirmado"
A cliente envia no WhatsApp a mensagem com `#CODIGO`. O gatilho `live_selfservice_match_incoming` (em `whatsapp_messages`) acha o acesso pelo código, grava `whatsapp_confirmed_at`, o telefone real de quem enviou e a instância que recebeu, e chama a função com a ação `confirmed`, que responde. O telefone que enviou passa a ser o principal; se for diferente do digitado, corrige a ficha.

### Textos exatos

**Mensagem que a cliente envia (pronta no WhatsApp):**
- Com pedido: `Oii, aqui é a @fulana, já preenchi meu cadastro #ABCDE. Pode enviar o link do meu carrinho?`
- Sem pedido: `Oii, aqui é a @fulana, já preenchi meu cadastro #ABCDE. Pode confirmar meu cadastro para a live?`
- Já cadastrada na mesma live: `Oii, já fiz meu cadastro nesta live #ABCDE. Pode confirmar e enviar os links dos meus carrinhos?`

**Resposta automática — cadastro confirmado SEM pedido** (sorteia 1 de 4; `live-selfservice/index.ts:188-195`):
1. `Oii {nome}, seu cadastro está confirmado! ✅` / `Quando você pedir um produto na live, seu link já vai sair prontinho por aqui 😉` / `Pra voltar pra live é só tocar aqui:` / `https://checkout.bananacalcados.com.br/ao-vivo/whats`
2. `Oi {nome}! Cadastro confirmado com sucesso 😁` / `Agora é só pedir na live que o link chega aqui pra você.` / `Volta pra live por aqui 👇` / link
3. `Prontinho {nome}, seu cadastro tá confirmado ✅` / `Pediu na live, o link do carrinho sai direto aqui no WhatsApp 😉` / `Não perde nada, volta pra live:` / link
4. `Oii {nome}, deu tudo certo com seu cadastro! 🎉` / `Qualquer produto que você pedir na live, mando o link aqui.` / `Clica pra voltar pra live:` / link

**Resposta automática — cadastro confirmado COM pedido** (1 de 3; linhas 198-208):
1. `Oii {nome}, cadastro confirmado 😁` / `Segue o link do seu carrinho:` / link / `Daqui a pouco volto pra ver se deu tudo certinho, tá bom? 😉`
2. `Oi {nome}! Seu cadastro já está confirmado ✅` / `Aqui está o link do seu carrinho:` / link / `Já já passo aqui pra confirmar se você conseguiu, combinado?`
3. `Oii {nome}, tudo certo com seu cadastro 😁` / `Link do seu carrinho:` / link / `Vou voltar daqui a pouquinho pra ver se deu certo, pode ser?`

Entre o link e a despedida entra, quando há valor: `💰 *Pagando em até 20 minutos* do primeiro envio do carrinho você ganha *R$ X* de cashback pra usar no próximo produto!`

Todas terminam com o aviso: `⚠️ *ESTE É O ÚNICO WHATSAPP OFICIAL DA BANANA CALÇADOS: {número}. NÃO REALIZE PAGAMENTO POR NENHUM OUTRO NÚMERO.*`

`{nome}` = @ do pedido; sem @, o primeiro nome; sem nenhum, "você".

**Direct do Instagram (5 variações, `ig-live-cart-notify/index.ts:68-74`)**, exemplo: `Oii @fulana 😊 já separamos seu pedido da live! Agora falta só seu cadastro pra receber o link com foto e participar do sorteio.` / `Clica abaixo pra se cadastrar 👇`

**Resposta ao comentário na live:** `@fulana já separamos seu pedido. Clica AGORA no botão FINALIZAR PEDIDO, digite seu whatsapp e passe pra nós seus dados ☺️` (+4 variações). Sem os 4 dígitos: `@fulana Quais são os 4 últimos dígitos do seu celular?` (+4 variações).

**Nenhuma mensagem hoje fala das regras da live nem devolve os 4 dígitos para a cliente.**

### Por qual número sai
Pela instância que **recebeu** a mensagem de confirmação; nos demais casos, pela instância do evento. Últimos 8 dias (link do carrinho + confirmação de cadastro): Whats Pérola 524, Whats Centro 116. Tudo passa pela fila `selfservice_message_queue` (3–7 s por número). Em 8 dias: 334 links de carrinho enviados (1 falha) e 305 confirmações de cadastro sem pedido.

### Cadastro vitalício
- **Na mesma live: ativo.** Quem já confirmou nesta live e faz outro pedido recebe o link sozinho (159 reaproveitamentos automáticos desde 05/12).
- **Entre lives: desligado.** A chave `events.self_service_lifetime_registration_enabled` está desligada em todos os eventos. Com ela desligada, a tela não usa cadastro de live anterior; a cliente preenche de novo (vem pré-preenchido só o que já está na ficha geral do telefone).
- **Pela equipe:** existe o botão de reaproveitar cadastro antigo na ficha (`live_registration_reuse_for_order`), mas a tabela `live_registration_reuses` não tem nenhum uso desse tipo. Se a tela com o botão está publicada: **não comprovado**.
- Como decide (quando ligado): telefone completo comprovado + cadastro completo + mesmo CPF. Nome, @ e 4 dígitos nunca provam identidade (`live_registration_lifetime_source`, `docs/live/CADASTRO-VITALICIO-2026-12-05.md`).

---

## B) O que a tela mostra quando já existe pedido

Com pedido aberto encontrado, a tela "produto" mostra (`SelfServiceOrderPage.tsx`):
| O quê | Linhas |
|---|---|
| Cada produto: foto, nome, numeração, preço cheio e preço final | 470-479 (`ItemPrice`) |
| Frete, total no Pix, total no cartão, parcelas sem e com juros, aviso do produto | 480-488 |
| Relógio "Reservado pra você por…" (só se o relógio estiver ligado no evento) | 489-493 |
| Faixa do prêmio com cronômetro | 494-496 |
| Botão **"Pagar meu pedido"** | 497-501 — **só depois** de cadastro confirmado no WhatsApp |
| Tela de escolha entre pedidos com o mesmo final: @, produtos, foto, total | 439-466 |
| Botão do formulário: "CONFIRMAR MEU PEDIDO NO WHATSAPP" / "CONFIRMAR CADASTRO…" | 588 |
| Frases que falam de pedido e carrinho | 542-543, 599-601 |

Os dados vêm do servidor: `identify` devolve `orders` já com produtos e valores (`mapOrder`, `live-selfservice/index.ts:445-482`, resposta nas linhas 813-833).

**Condição:** aparece para qualquer pedido aberto, não pago, não cancelado e com item, ligado ao telefone digitado (pelo final de 4 dígitos, pelo telefone completo, pelo @ ou pelo link único do direct).

**Cadastrar leva direto ao pagamento?** Não cobra, mas encadeia: confirmou no WhatsApp → a resposta automática **já é o link do carrinho**; voltando à tela depois, aparece "Pagar meu pedido". A página do carrinho (`SelfServiceCartPage.tsx`) abre Pix/cartão.

**O que mudaria para esconder (só descrição):**
1. Na tela: não renderizar o bloco de produtos/valores/parcelas e a escolha por produto (linhas 439-508), tratando quem tem pedido como "sem pedido" visualmente. Trocar os textos de "pedido/carrinho" por "cadastro" (linhas 542-543, 588, 599-601).
2. No servidor: parar de devolver produtos e valores em `identify` quando a chave estiver ligada — senão os dados continuam indo para o navegador.
3. A mensagem pronta do WhatsApp: hoje pede "o link do meu carrinho". Teria de virar só "confirmar meu cadastro".
4. **Decisão que muda tudo:** a resposta da confirmação continua mandando o link do carrinho? Se sim, a cliente segue sentindo que "cadastrou = recebeu cobrança". Se não, é preciso outro momento para o link sair (ver plano).
5. Cuidado: a tela de escolha entre pedidos com o mesmo final depende de mostrar produtos. Sem ela, dois pedidos com o mesmo final não se resolvem sozinhos — sobraria só o @ para escolher.
6. Cuidado: o prêmio/sorteio usa o horário do pedido e do cadastro; esconder o produto não pode esconder o cronômetro do prêmio sem decisão.

**O produto na tela derruba o cadastro?** Nas 5 lives:
| Situação na tela | Acessos | Preencheram | Confirmaram no WhatsApp |
|---|---|---|---|
| Viu produto | 273 | 232 (85%) | 211 (77%) |
| Sem pedido na tela | 724 | 446 (62%) | 317 (44%) |

Leitura honesta: os números não mostram queda por causa do produto. Mas quem já tem pedido é mais motivada, e quem recebeu o direct e nem abriu não aparece aqui. A queixa da operação pode ser verdadeira para uma parte; **não comprovado**. Dois vazamentos comprovados: 172 começaram e pararam sem pedido na tela, e **129 preencheram tudo e não enviaram a mensagem do WhatsApp** (cadastro que não vale).

---

## C) Criação de carrinho/pedido hoje

### Quem cria
| Entrada | Como | Arquivo |
|---|---|---|
| Operadora, modal "Novo Pedido" | @ + (WhatsApp, ou 4 dígitos, ou nome completo) + produto | `src/components/OrderDialogDb.tsx:691`, `dbOrderStore.createOrder` |
| Card "Por código" (comentário CÓDIGO + TAMANHO) | O sistema lê o comentário e monta o card com @, itens e final; **a operadora confirma com um clique**. Não cria sozinho | `src/components/events/LiveCodeIntentLane.tsx`, `src/lib/liveCodeOrder.ts` |
| Catálogo pós-pagamento | A própria cliente, depois de pagar | `supabase/functions/live-catalog/index.ts:230` |
| Vitrine pública (Grupos VIP) | A própria cliente | `supabase/functions/live-catalog-public/index.ts:211` |
| Agente de anúncios | Automático | `supabase/functions/_shared/ads-tools.ts:737` |
| Checkout público | Automático | `supabase/functions/checkout-public/index.ts:414` |

Criação 100% automática a partir de comentário da live: **não existe** hoje.

### Dados mínimos
@ do Instagram + um destes: WhatsApp completo, 4 últimos dígitos, ou nome completo. Nas 6 lives, **546 de 568 pedidos (96%) foram criados com os 4 dígitos**.

### Exige cadastro confirmado?
**Não.** Cliente nova entra sem cadastro nenhum. Já existe o carrinho quando ela se cadastra — por isso a tela mostra o produto.

### Bloqueio "cadastro pendente" (o que existe)
Gatilho `live_registration_cart_guard` em `orders` (inserção e aumento de itens) + função `live_registration_gate`:
- Bloqueia **novo carrinho** se a mesma cliente (mesmo @) tem pedido de **live anterior** sem cadastro completo, feito depois do último cadastro completo dela.
- Bloqueia **acrescentar item** a um carrinho cujo cadastro está incompleto.
- Não bloqueia o primeiro pedido de cliente nova.
- Cadastro completo posterior (ou vitalício reconhecido) limpa a pendência.
- A equipe pode furar com "Liberar mesmo assim" (`RegistrationGateDialog`), registrado em `live_registration_gate_overrides`, de uso único: 20 no total, 18 nos últimos 12 dias.

### Para a regra futura "só cria carrinho para quem tem cadastro confirmado"
**Onde encaixar:** no mesmo gatilho do banco, atrás de uma chave por evento. Ele já pega todas as entradas acima de uma vez.

**O que precisa existir antes:**
1. **Achar o cadastro pelo que a operadora tem na mão** (@ + 4 dígitos). Hoje não existe busca de cadastro por final de telefone entre lives (ver D). Sem isso a regra trava cliente antiga que está cadastrada.
2. **Cadastro entre lives ligado**, senão toda cliente teria de recadastrar a cada live antes de pedir.
3. **Cadastro sem pedido funcionando bem** — já funciona (305 confirmações sem pedido em 8 dias), mas 129 pararam antes de enviar a mensagem.
4. **Saída para a equipe:** manter "Liberar mesmo assim", senão a venda para na hora do comentário.
5. **Exceções:** catálogo pós-pagamento, vitrine VIP, anúncios e checkout público não podem ser pegos pela regra por engano.

**Riscos:**
- Perder a venda por impulso: hoje 45% dos pedidos têm cadastro confirmado **depois** do pedido (ver F).
- Final de 4 dígitos repetido: 30% da base divide o final com alguém.
- Cliente que troca de @ ou de número fica "sem cadastro".
- O direct de cadastro hoje é disparado **pela criação do pedido**; sem pedido, some o gatilho do convite.

---

## D) Os 4 últimos dígitos

### Resposta direta
**Não.** Digitar os 4 dígitos de uma cliente que já tem cadastro **não puxa o cadastro dela**. O final é guardado no pedido como pista (`orders.phone_last4`, e na ficha do @ em `customers.phone_last4`) e só serve para **ligar o pedido a um WhatsApp que apareceu no link desta mesma live**.

### O que acontece, passo a passo
1. A operadora digita @ + 4 dígitos. O pedido é criado para a ficha daquele **@** (`createOrUpdateCustomer`).
2. Se a ficha do @ **já tem WhatsApp completo** (de live anterior), o pedido nasce ligado a esse telefone — pelo @, não pelos 4 dígitos.
3. O modal avisa se já existe outro pedido na live com o mesmo final (`OrderDialogDb.tsx:411-430`).
4. O banco tenta ligar sozinho (`selfservice_autolink_last4`, por gatilho em pedidos e em acessos, mais uma varredura por minuto): só liga se houver **exatamente 1 pedido** com esse final na live, **exatamente 1 telefone** com esse final digitado no link **desta live**, o pedido ainda sem WhatsApp, e o @ digitado não for de outra pessoa.
5. Quando a cliente abre o link e digita o WhatsApp, a tela procura pedido aberto com esse final **nesta live** (`live-selfservice/index.ts:634-654`, `_shared/selfservice-order-choice.ts`).
6. O vínculo definitivo só acontece quando a mensagem dela chega no WhatsApp (`live_link_order_verified`).

### Critérios
| Pergunta | Resposta |
|---|---|
| Só 4 dígitos? | Para achar o pedido na live, sim. Para identidade, nunca |
| @ + 4 dígitos? | O @ escolhe a ficha; os 4 dígitos ligam ao telefone do link |
| Só a live atual? | Sim. Não consulta acessos nem cadastros de outras lives |
| Mais de um com o mesmo final | Não liga sozinho: marca `link_status = 'manual_required'` e a cliente escolhe o pedido na tela; pedido que já tem telefone completo não entra na disputa |
| Não achou | Pedido fica sem WhatsApp, esperando a cliente abrir o link; sai direct de cadastro e resposta no comentário |

### Colisão real do final de 4 dígitos
Base: cadastros de live confirmados no WhatsApp. O primeiro é de 24/10/2026, então "total" e "últimos 90 dias" são o mesmo conjunto.
| Medida | Valor |
|---|---|
| Pessoas diferentes com cadastro confirmado | 3.378 |
| Finais usados por 2 ou mais pessoas | 475 |
| Pessoas atingidas | 1.014 (**30,0%**) |
| Máximo de pessoas no mesmo final | 4 |
| Colisão dentro da mesma live | 70 de 3.806 presenças (**1,8%**), em 26 lives |

### Uso nas últimas lives (6 lives: as 5 + a de hoje, parcial; 568 pedidos)
| Situação | Pedidos |
|---|---|
| Criados com os 4 dígitos | 546 (96%) |
| Cadastro ligado pela própria cliente (link + mensagem no WhatsApp) | 376 (69%) |
| — desses, achados pelo final de 4 dígitos no link | 340 |
| — desses, ligados sozinhos pelo banco antes da confirmação | 75 |
| — desses, link saiu sozinho por já ter confirmado na mesma live | 139 |
| Ficha preenchida à mão pela equipe (sem confirmação da cliente) | 93 (17%) |
| Ficou pendente, sem cadastro | 77 (14%), dos quais 35 cancelados |
| Marcados como "vincular manualmente" por final repetido | 57 |
| Cadastro de live anterior aproveitado | **0** |

### Clientes que já tinham cadastro confirmado em live anterior (mesmas 6 lives)
| | Pedidos |
|---|---|
| Total (93 clientes) | 105 |
| Já tinham confirmado de novo nesta live antes do pedido | 26 |
| **Confirmaram de novo depois do pedido** | **49** |
| Equipe preencheu a ficha | 29 |
| Ficou sem cadastro | 1 |

---

## E) Regras 2 e 3 da mensagem

### Regra 2 — pagar em até 20 minutos
| O quê | Existe? | Detalhe |
|---|---|---|
| Relógio de 20 min no pedido | Existe, **desligado** | `orders.payment_window_expires_at`, ligado por `events.payment_window_on_assembly`. **Nenhum evento tem a chave ligada.** No modo da live só nasceria quando o pedido passa pela etapa de confirmação |
| Expirar/cancelar o carrinho | **Não** | `expire_live_payment_windows` (a cada minuto) só apaga o relógio e manda aviso ao overlay. Comentário no próprio código: "o pedido não é cancelado nem libera estoque" |
| Liberar estoque | **Não** | O estoque só baixa quando o pedido é pago (`apply_online_order_stock_movement`). Pedido não pago não reserva estoque no sistema; a reserva é manual |
| Cashback por pagar rápido | **Sim** | 10% até 20 min do primeiro envio do carrinho, 5% depois |
| Lembretes | **Sim**, ligados desde 09/11 | 10, 25 e 45 min depois do carrinho (tipo D). Em 8 dias: 23 enviados, 201 pulados, 985 cancelados (a maioria porque pagou/respondeu antes) |
| Tela avisar "reserva expirada" | Só com o relógio ligado | `SelfServiceOrderPage.tsx:502-506` |

Conclusão: o prazo de 20 minutos hoje é **combinado de boca**, com incentivo (cashback) e lembrete. Não há consequência automática.

### Regra 3 — só 1 produto no carrinho até ter 1 pago na live do dia
**Não existe.** Não há limite de itens por carrinho nem checagem de "já pagou hoje". O card "Por código" faz o contrário: soma item novo no carrinho aberto da pessoa (`liveCodeOrder.ts`, regra "nunca um segundo carrinho").

O que existe de parecido: não deixa aumentar carrinho de quem tem cadastro incompleto (seção C).

### O que teria de ser construído
- Regra 2: ligar o relógio na criação do pedido (não só na etapa de confirmação), decidir o que acontece ao vencer (aviso para a equipe, cancelar, ou só marcar) e de onde conta (do pedido ou do envio do link).
- Regra 3: checagem no gatilho do banco — bloquear 2º item enquanto a cliente não tiver pedido pago naquele evento/dia — com a mesma saída "Liberar mesmo assim".

---

## F) Números das últimas 5 lives

"Cadastro confirmado" = mensagem com código recebida no WhatsApp, na mesma live. Valores = soma dos produtos, sem frete nem desconto.

| Live | Pedidos | Cancelados | Confirmado antes do pedido | Confirmado depois | Ficha só pela equipe | Nunca cadastrado | Valor nunca cadastrado | Ainda abertos sem cadastro |
|---|---|---|---|---|---|---|---|---|
| 14/12 | 70 | 8 | 11 | 37 | 18 | 4 | R$ 1.540 | 2 (R$ 820) |
| 12/12 | 171 | 12 | 63 | 73 | 19 | 16 | R$ 6.860 | 15 (R$ 6.500) |
| 09/12 | 53 | 11 | 9 | 26 | 7 | 11 | R$ 4.600 | 8 (R$ 3.220) |
| 08/12 | 89 | 28 | 31 | 37 | 6 | 15 | R$ 5.940 | 2 (R$ 820) |
| 05/12 | 111 | 26 | 22 | 52 | 18 | 19 | R$ 7.660 | 2 (R$ 920) |
| **Total** | **494** | **85** | **136 (28%)** | **225 (45%)** | **68 (14%)** | **65 (13%)** | **R$ 26.600** | **29 (R$ 12.280)** |
| 15/12 (parcial) | 74 | 12 | 26 | 29 | 6 | 13 | R$ 5.330 | 13 (R$ 5.330) |

"Confirmado antes" inclui quem se cadastrou sem pedido e quem fez o 2º pedido na mesma live.

| Live | Mediana pedido → cadastro | Mediana pedido → pagamento | Pagos | Pagos em até 20 min do pedido | Pagos em até 20 min do envio do link |
|---|---|---|---|---|---|
| 14/12 | 3,9 min | 9,3 min | 52 | 36 (69%) | 33 de 37 (89%) |
| 12/12 | 4,1 min | 9,1 min | 123 | 101 (82%) | 97 de 107 (91%) |
| 09/12 | 3,3 min | 14,0 min | 33 | 21 (64%) | 22 de 25 (88%) |
| 08/12 | 3,3 min | 10,7 min | 57 | 45 (79%) | 44 de 50 (88%) |
| 05/12 | 5,0 min | 9,9 min | 81 | 59 (73%) | 55 de 64 (86%) |
| **Total** | 3,3 a 5,0 min | 9,1 a 14,0 min | **346** | **262 (76%)** | **251 de 283 (89%)** |

Leitura: 70% dos pedidos viram pagamento; quem paga, paga rápido. O que se perde está nos 13% que nunca se cadastram (R$ 26.600 em 5 lives) e nos 24% que pagam depois de 20 minutos.

---

## G) Riscos e pontos frágeis

**Não pode quebrar**
1. **Envio do link do carrinho.** Sai pela fila única por número, com reserva para não mandar duas vezes. Mexer no momento do envio (ex.: não mandar na confirmação) precisa preservar "um link por pedido".
2. **Confirmação por código no WhatsApp.** É a única prova de que o telefone é da cliente; tudo (cashback, sorteio, link automático no 2º pedido, cadastro entre lives) depende dela.
3. **Link do catálogo / cross-sell pós-pagamento** e a mensagem de pagamento confirmado: usam o mesmo cadastro e a mesma fila.
4. **Sorteio/prêmio:** depende do horário do pedido × horário do cadastro. Cadastrar antes do pedido muda essa conta — hoje quem cadastrou antes já é considerada dentro do prazo.
5. **Linhas da live** (Novos Contatos / Aguardando Pagamento) leem o acesso e os pedidos ligados.
6. **Lembretes automáticos** param quando a cliente responde, paga ou se cadastra; mudar a ordem cadastro → pedido muda quando cada lembrete nasce.

**Pontos frágeis encontrados**
1. **129 clientes em 5 lives preencheram tudo e não enviaram a mensagem** — o maior vazamento do cadastro, maior que qualquer efeito do produto na tela.
2. **O botão "FINALIZAR PEDIDO" da resposta ao comentário não está no sistema**: se apontar para lugar errado, ninguém vê no código.
3. **O direct de cadastro só existe porque o pedido foi criado.** No modelo "cadastro primeiro", o convite precisa de outro gatilho.
4. **Relógio de pagamento desligado em todas as lives**, mas a mensagem do cashback fala em 20 minutos: duas contagens diferentes (do pedido × do envio do link).
5. **Final de 4 dígitos como chave de busca na base inteira é inseguro** (30% repetem). Só é seguro junto com o @ ou dentro da mesma live.
6. **Ficha preenchida à mão pela equipe (14% dos pedidos)** não tem confirmação de telefone; essas clientes não ganham link automático na próxima.
7. **Texto novo proposto promete regras que o sistema não aplica** (20 min e 1 produto). Se a mensagem sair antes das travas, vira combinado de boca por escrito.
8. Mensagens novas com texto fixo e igual para todas aumentam o risco de bloqueio do número; hoje todas têm 3 a 5 variações.

---

## Proposta de plano (nada construído)

Etapas pequenas, cada uma com chave liga/desliga por evento, desligada por padrão, e reversível só desligando a chave.

**Etapa 0 — Decisões do dono (sem código)**
- A confirmação do cadastro continua mandando o link do carrinho quando já existe pedido? Ou o link só sai depois, por outra ação?
- Ao vencer 20 minutos: avisar a equipe, cancelar ou só marcar?
- 20 minutos contam do pedido ou do envio do link?
- "1 produto por carrinho" vale por live ou por dia? A equipe pode liberar?

**Etapa 1 — Mensagem de confirmação com as regras** (só texto)
Chave: texto novo de confirmação. Troca a resposta "cadastro confirmado sem pedido" pelo texto do Matthews, com nome, 4 dígitos do WhatsApp confirmado e as 3 regras, em 3–4 variações. Não muda fluxo. Reverte desligando.
Recomendo ligar só junto com as etapas 4 e 5, ou ajustar as regras 2 e 3 do texto para o que o sistema já faz.

**Etapa 2 — Tela de cadastro sem produtos**
Chave: esconder pedido na tela de cadastro. Tela e servidor deixam de mostrar/enviar produtos e valores; textos falam só de cadastro; mensagem pronta vira "confirmar meu cadastro". Mantém escolha por @ quando há final repetido. Medir por 2 lives: % que confirma, com e sem a chave.

**Etapa 3 — Cadastro entre lives + busca por @ e 4 dígitos para a equipe**
3a. Ligar em uma live a chave que já existe (`self_service_lifetime_registration_enabled`) e publicar o botão de reaproveitar na ficha.
3b. No modal de pedido, ao digitar @ + 4 dígitos, mostrar "tem cadastro confirmado ✅ / não tem / mais de um — confira". Busca sempre por @ **e** final, nunca só pelo final. Só mostra; não muda a criação.

**Etapa 4 — Prazo de 20 minutos de verdade**
Chave por evento. Relógio nasce na criação do pedido (ou no envio do link, conforme Etapa 0); ao vencer, primeiro só aviso para a equipe e etiqueta "prazo vencido". Cancelamento automático só numa etapa posterior, depois de medir.

**Etapa 5 — 1 produto até o primeiro pago**
Chave por evento, no mesmo gatilho do banco que já barra cadastro incompleto, com "Liberar mesmo assim" registrado.

**Etapa 6 — Só cria carrinho para quem tem cadastro confirmado**
Depende das etapas 2, 3a e 3b. Primeiro em modo aviso (mostra "sem cadastro" e conta quantas vendas seriam barradas) por 2–3 lives; só depois bloqueia, sempre com "Liberar mesmo assim" e com as exceções (catálogo, vitrine VIP, anúncios, checkout público). Junto: novo gatilho para o convite de cadastro (resposta ao comentário), já que deixa de existir pedido para disparar o direct.

**Como medir cada etapa:** as mesmas consultas desta auditoria (% confirmado antes do pedido, % nunca cadastrado e valor, mediana até pagar, % pago em 20 min, preencheu-e-não-enviou).
