# Campanha por tamanho — tela única e rotina automática (17/12/2026)

Pedido do Matthews: uma tela simples para escolher clientes por número, puxar os produtos disponíveis no número e disparar de X em X dias, sem depender dele. Tudo nasce desligado: nenhuma campanha foi criada, nenhuma chave foi ligada, nenhuma mensagem saiu.

## Onde fica
Marketing > Disparos > **Campanha por tamanho** (`src/components/marketing/SizeCampaignPanel.tsx`). Só administrador. Abre com 3 leituras (campanhas + histórico, resumo por número, WhatsApps oficiais) e 1 chamada de modelos ao escolher o WhatsApp; sem atualização automática.

## O que a tela faz ao salvar (`campanha_tamanho_salvar`)
- Cria (uma vez) o evento da campanha: modo WhatsApp + cadastro online, endereço `ofertas-xxxxxx`, vitrine pública ligada, follow-up da live e convite do catálogo desligados. A data de criação é gravada como 01/01/2020 de propósito, para o overlay da live (que segue "o evento mais novo") nunca pegar a campanha.
- Liga no evento: vitrine por número, botões quero/não quero, Pix por item, cancelamento de Pix, conferência do lote (com reserva de par), grupo de comparação (10% ou 0) e a opção de descontos.
- A campanha nasce **desligada**. Ligar/desligar: `campanha_tamanho_ligar` (desligar cancela o envio do dia que ainda não saiu e libera as clientes).

## Mensagem (modelo aprovado na Meta) — formatos aceitos
1. Dois botões de resposta rápida "Quero receber" / "Não quero receber" (como já documentado). Quem toca em "quero" recebe o link já no número dela.
2. Botão de link com endereço `https://checkout.bananacalcados.com.br/pedido/{{1}}` — o sistema preenche `ofertas-xxxxxx/vitrine` e o disparo acrescenta o código de rastreio.
3. Variável do texto marcada como "Link das ofertas dela" (endereço completo da vitrine; também recebe o código).
Em 2 e 3 o link não leva o número: o servidor descobre o número da cliente pelo código de rastreio (`campanha_oferta_tamanho_por_codigo`, usado em `live-catalog-public`). Um único disparo atende todos os números.

## Rotina
- Sem agendador novo: a gravação da foto do dia (`campanha_oferta_snapshot`, madrugada) dispara `campanha_tamanho_rotinas_do_dia`, que roda `campanha_tamanho_executar` para cada campanha ligada e vencida. Sem foto no dia = sem envio; a campanha tenta na próxima foto.
- Público: número na ficha entre os escolhidos **e com produto em oferta no dia**, quente/morno, sem descadastro/banido/arquivado, cota do mês e intervalo entre toques (mesma regra do público de oferta), não recebeu desta campanha nos últimos X dias (vale também para o grupo de comparação), até o máximo por envio (padrão 200).
- Entra pelo motor de cota normal (`enqueue_dispatch_recipients_guarded`, tipo "oferta") num disparo comum `audience_source='oferta_tamanho'`, agendado para o horário escolhido. Ritmo e velocidade são os do disparo normal.
- Na hora de sair (`trg_campanha_tamanho_disparo_gate`, só nesses disparos): live no ar, outro disparo saindo ou envio em massa da live → adia 30 min; se passar das 20h, cancela, libera as clientes (não contam cota nem "já recebeu") e a campanha fica para o próximo dia permitido. Campanha desligada nesse meio tempo → cancela.
- Histórico e funil: `campanha_tamanho_painel` (enviadas, cliques, pedidos, pagos, valor por execução).
- Teste "Enviar teste para mim": `campanha_tamanho_teste` (modo teste individual existente) + envio do modelo só para o telefone digitado, com link `?n=<número>&t=<teste>` fora da medição.

## Reserva de par
`campanha_oferta_cobranca_check` (já chamada antes de gerar Pix ou cobrar cartão, só pedido com item de oferta): reserva o par por **30 minutos** (`campanha_oferta_reservas`); outra cliente que tente pagar o mesmo último par recebe "Outra cliente está pagando este último par agora...". Expira sozinha; pagamento confirmado conta como venda. Nenhuma função de pagamento foi alterada para isso.
- Limite: o Pix do Mercado Pago continua valendo 24 h. Depois dos 30 min, um Pix antigo ainda pode ser pago; aí valem as travas que já existiam (cancelamento do Pix quando o lote acaba e marca "pago após lote esgotado"). Fazer o Pix vencer junto com a reserva exige mudar a geração do Pix (área congelada) — aguarda ok.

## Descontos acumulados em item de oferta
Opção por campanha: "só em oferta de até 10%" (padrão) ou "não".
- Oferta até 10% (mesma conta em centavos do Pix): aceita cashback usado, cupom e prêmio, e ganha cashback. Acima de 10%: nenhum deles naquele item. Pedido misto: só nos itens com direito. Nenhum desconto leva item de oferta abaixo do custo (custo não encontrado = sem direito).
- Onde vale: cashback usado na vitrine (`live-catalog-public`), cupom/desconto do pedido (acertado em `campanha_oferta_cobranca_check` antes de cobrar; a cobrança é recusada uma vez para a cliente conferir), prêmio da roleta em Pix e cartão (`resolveAndReservePrize` com `offerLimit`, só pedido com item de oferta), cashback ganho (`campanha_oferta_cashback_base`). Frete grátis e prêmio físico continuam valendo. Voucher de troca não é desconto.
- Não coberto: boleto (não é oferecido no carrinho da vitrine; não conferido); o carrinho só mostra o valor acertado depois de recarregar; a promessa de cashback no carrinho continua escondida quando todos os itens são de oferta, mesmo com oferta de até 10% (ganha, mas não promete).

### Como o cashback se comporta HOJE em item promocional
- Promoção da live (`event_promotions.blocks_cashback`): o campo só é carimbado no item do pedido (`compute_live_order_conditions`). Nenhuma tela ou função lê esse carimbo: hoje **não bloqueia ganhar nem usar**.
- Catálogo da live (item com preço de oferta ou "não aceita cashback"): bloqueia **usar** o cashback naquele item; não bloqueia ganhar.
- Ofertas por tamanho até ontem: item de oferta não ganhava nem aceitava cashback, qualquer que fosse o desconto.

## Pedido "pago após lote esgotado"
- Convite do catálogo: não é agendado enquanto o pedido está marcado (`live_catalog_schedule_invite`). Depois de liberado, o convite não é reenviado.
- Meta: `meta-capi-event` não envia a compra de pedido marcado; ao liberar, `campanha_oferta_hold_liberar` envia a compra uma única vez.
- Continua aberto (área congelada, aguarda ok): a confirmação "Pagamento confirmado" enviada pelo caminho do checkout guiado pela assistente e o aviso externo de pagamento confirmado.

## Provas
- `bash src/test/runLiveShownReappear.sh sizeCampaign.database.sql` (banco descartável): descontos acumulados, reserva de par, rotina (desligada não envia, sem foto não envia, só número com oferta, não repete, live/outro disparo adiam, fim do dia fica para o próximo, desligar cancela, disparo comum intocado) e Meta na liberação.
- Vitest: `sizeCampaign.test.ts`, `sizeCampaignPanel.test.tsx` e os anteriores de oferta.
- Funções publicadas respondem (chamadas inválidas, sem cobrança). Banco: 0 campanhas, 0 eventos com chave.
- Não exercitado: envio real, tela no navegador com login de administrador, modelo real da Meta, rotina com a foto real (a foto ainda não tem linhas).

## Desligar / desfazer
Desligar a campanha na tela basta para parar tudo. Para tirar a rotina do banco sem apagar histórico: `DROP TRIGGER trg_campanha_tamanho_rotinas ON campanha_oferta_snapshot; DROP TRIGGER trg_campanha_tamanho_disparo_gate ON dispatch_history;`. A reserva e o acerto de desconto só rodam com a conferência do lote ligada no evento.

## Revisão independente (17/12)
Sem achados. Três perguntas abertas:
- Evento só com a vitrine ligada à mão (sem a conferência do lote) não acerta desconto já acima do permitido antes do prêmio. Eventos criados pela tela sempre ligam a conferência.
- A reserva é feita antes de falar com o banco/cartão: cobrança recusada ainda segura o par por até 30 min (vence sozinha).
- Evento da campanha usa o mesmo WhatsApp oficial das lives: `live-campaign-trigger` passou a ignorar evento de oferta ao decidir o canal da live. Pedidos da campanha aparecem nas telas do PDV como pedidos de evento (esperado).

---

# Primeira campanha (número 34) e fotos no próprio WhatsApp — 17/12/2026 (tarde)

Nada foi enviado. Nenhuma campanha foi criada no banco e nenhuma rotina foi ligada.

## Já estava montado para mandar fotos?
Não. O "Quero receber" respondia só com o **link** da vitrine. Já existiam: tratamento do botão (com reserva antes do envio), envio de imagem com legenda pela API oficial (`meta-whatsapp-send`) e o link que abre a vitrine num produto (`?p=`). Faltavam: a opção na campanha, a escolha dos produtos, reconhecer resposta escrita e o registro por foto. Tudo isso foi construído agora, desligado por padrão.

## Modelos aprovados de UTILIDADE (lidos da Meta em 17/12)
Meta Pérola: 97 aprovados, 18 de utilidade. Meta Centro: 75 aprovados, 19 de utilidade. Com dois botões de resposta:

| Instância | Modelo | Texto | Variáveis | Botões | Imagem |
|---|---|---|---|---|---|
| Centro | `confirma_liv` | Título "Confirmação de Cadastro" · "Oii {{1}} seu cadastro foi confirmado {{2}} / Qualquer dúvida é só falar" | 2 (nome, texto) | Sim, quero / Nao, obrigado | não |
| Centro | `confirm_live` | Título "Confirmação de cadastro" · "Oii {{1}} seu cadastro foi confirmado {{2}} / Iremos te dar mais informações. Confirme abaixo" | 2 | Sim, quero / Nao, quero | não |
| Pérola | `confirma_liv` | Título "Confirmação de Cadastro" · "Oii {{1}} seu cadastro foi concluido com sucesso {{2}} / Iremos te dar mais informações. Confirme abaixo" | 2 | Sim, obrigado / Nao, obrigado | não |

Os outros de utilidade não servem: sem botão de resposta (`ped_2`, `ped_3`, `ped_4`, `follow1`, `visita_loja`, `avali_1`...), com um botão só (`inf_aviso` "ACESSAR", `confir_ped2`/`agradec_venda1` "Mais Informaçoes", `msg1` "Confirmar") ou falam de pedido/entrega/evento. Com imagem no cabeçalho: `aviso_conv`, `inf_aviso`, `liv_lembr3`, `arq_3`, `lemb_liv2` (Pérola); `grup_conv5`, `liv_lemb4`, `lanc_26`, `aviso_1`, `lemb_liv2` (Centro) — nenhum com os dois botões.

**Melhor para o teste: Meta Centro `confirma_liv`.** O botão "Sim, quero" já é reconhecido pelo sistema. Preenchimento:
- {{1}} = primeiro nome da cliente
- {{2}} = `com o número 34. Separei alguns pares do seu número e posso te mandar as fotos por aqui. Quer ver?` (101 letras, sem quebra de linha, sem emoji)

Limite: "Nao, obrigado" **não** descadastra (o sistema só descadastra em "Não quero receber" ou PARAR). Para envio a clientes, o certo é criar um modelo próprio:
- Nome `ofertas_numero_v1`, categoria Utilidade, idioma pt_BR, sem cabeçalho.
- Texto: `Oi {{1}}! Aqui é da Banana Calçados. Na sua ficha consta que você calça {{2}}. Separamos {{3}} nesse número e podemos te mandar as fotos por aqui. Quer receber?`
- Exemplos: Maria / 34 / alguns pares.
- Botões de resposta rápida: `Quero receber` e `Não quero receber`.

## Campanha "Ofertas número 34"
Não criada pelo banco de propósito: criar grava um evento novo e liga a vitrine pública, e havia live marcada no ar; além disso o modelo é escolha do Matthews. Ficou como **rascunho na tela**: botão "Usar rascunho “Ofertas número 34”" (aparece enquanto não há campanha) preenche número 34, Meta Centro, `confirma_liv`, variáveis acima, fotos no WhatsApp (6), a cada 7 dias, seg–sex 10h, até 200 clientes. Só grava ao clicar em Salvar; nasce desligada.

Números de hoje (17/12, leitura direta):
- Clientes com 34 na ficha, quente/morno, sem descadastro/banida: **313** (175 quentes, 135 mornos entre as que podem receber). Depois de cota do mês e intervalo: **310**. Com o máximo padrão de 200 por envio, saem **200** no primeiro dia.
- Produtos para o 34 (lote parado + excesso, Pérola, com foto): **61 produtos, 109 pares, 42 modelos**, descontos de 10% a 50%. Nenhum abaixo do custo.

Atenção: o evento "LIVE 15/12 Site" continua marcado como "no ar" desde 15/12. Enquanto estiver assim a rotina adia o envio (regra "nunca durante live"). O teste individual não depende disso.

## Fotos no WhatsApp (opção da campanha, padrão "link")
Tela: seção "Quando a cliente aceitar" — enviar o link da vitrine | enviar fotos no WhatsApp (fotos por cliente 1–10, padrão 6; não repetir o mesmo produto por X dias, padrão 30).

Como funciona no modo fotos (`campanha-oferta-botao`):
1. Resposta chega pelo botão ou por texto. Texto só vale se a mensagem inteira for "sim", "quero", "pode mandar", 👍 e parecidas (`classifyOfferText`), se ela recebeu a campanha nas últimas 48h, ainda não respondeu, na mesma instância, e se for a primeira mensagem dela depois da campanha. Fora disso nada é enviado e fica para a equipe.
2. Só envia dentro da conversa aberta pela resposta dela (24h, margem de 1h).
3. `campanha_oferta_fotos_reservar`: produtos da oferta do dia no número dela, com foto JPG (a API oficial não aceita o formato da vitrine), maior desconto primeiro, um de cada modelo antes de repetir modelo, sem repetir produto já enviado a ela em X dias. A reserva é gravada antes de enviar; segunda resposta não reserva de novo.
4. Uma mensagem por produto, 2,5 s entre elas, pela mesma instância. Antes de cada uma, `campanha_oferta_foto_conferir` relê preço e lote; lote acabou = não envia. Legenda: nome, cor, número, "De ~R$ X~ por *R$ Y*", "Comprar: link" (vitrine no número dela já com aquele par aberto, com o código de rastreio do disparo) e "Ou responda nesta foto que a gente te atende".
5. Mensagem final com o link "ver todos". As fotos aparecem na conversa para a equipe.
6. Envio sem confirmação do WhatsApp fica "incerto" e nunca é repetido; duas falhas seguidas param o envio.
7. Compra: pelo link, com as mesmas travas de lote, Pix, cashback e reserva. Nenhum fluxo de pagamento novo.
8. Funil: o histórico da campanha ganhou "Aceitaram" e "Fotos"; cliques, pedidos e pagos continuam vindo do link.
9. Teste individual: igual, só para o telefone de teste, sem contar na regra de repetição das clientes.

Custo no recebimento: uma busca pequena no banco para cada mensagem recebida que seja só "sim/quero/pode mandar/👍" nas instâncias oficiais; sem campanha de fotos, devolve "não" e nada mais acontece. Sem polling, sem cron novo.

## Riscos
- Modelo de utilidade seguido de oferta: a Meta pode reclassificar o modelo para marketing (já aconteceu com vários da conta) ou pausá-lo; o custo por mensagem sobe.
- As fotos saem como conversa de atendimento (sem custo de modelo), mas 6 fotos por aceite com muitas aceitando ao mesmo tempo é volume: manter 200 por envio no começo.
- Bloqueio/denúncia da cliente derruba a qualidade do número oficial; com `confirma_liv` o "Nao, obrigado" não descadastra.

## Provas
- `bash src/test/runLiveShownReappear.sh sizeCampaignPhotos.database.sql` (banco descartável): padrão link; só admin muda; escolha por desconto e modelo; reserva antes do envio e sem dobro; preço e lote na hora; não repete produto; teste isolado; texto só com envio recente; foto só JPG; permissões fechadas.
- Vitest: `sizeOffer.test.ts` (texto positivo, legenda, link do par, janela), `sizeCampaignPanel.test.tsx` (rascunho do 34).
- Publicado: `campanha-oferta-botao` e `meta-whatsapp-webhook` (recebimento conferido depois; chamada de fora recusada). Banco: 0 campanhas, 0 fotos, 0 eventos de oferta.
- Não exercitado: envio real de foto pela Meta, o caminho completo com resposta de verdade, a tela no navegador com login de administrador.
- Em aberto: a resposta por botão não é amarrada à mensagem exata da campanha (vale a última campanha da cliente em 30 dias na mesma instância); resolver antes de escalar.

Migrações: `0472_campanha_tamanho_fotos_no_whatsapp`, `0473_campanha_tamanho_fotos_jpg`.

## Revisão independente (fotos)
- Corrigido (`0474`): repetir o teste individual no mesmo dia com o mesmo telefone não mandava as fotos de novo.
- Em aberto: (a) o recebimento espera a busca pequena no banco antes de seguir, só para mensagens "sim/quero/👍"; (b) não foi conferido se outra automação (assistente de IA, bots) também responde ao mesmo "sim" — conferir no primeiro teste real.

---

# Campanha "Ofertas número 34" criada, desligada — 17/12/2026 (16h30 de Brasília)

Pedido do Matthews: "crie tudo pra mim e deixe pronto pra eu conferir e aprovar".

- Criada por `campanha_tamanho_salvar` + `campanha_tamanho_aceite` (as mesmas funções da tela), em nome do usuário administrador dele. Vitrine `ofertas-f76372`; evento com data 01/01/2020, follow-up e catálogo desligados.
- Número 34, Meta Centro, `confirma_liv` ({{1}} primeiro nome; {{2}} "com o número 34. Separei alguns pares do seu número e posso te mandar as fotos por aqui. Quer ver?"), ao aceitar 6 fotos, a cada 7 dias, seg–sex 10h, até 200, grupo de comparação desligado.
- Conferido depois de criar: campanha desligada, sem próxima data, 0 execuções, 0 clientes no público, 0 disparos de oferta, 0 fotos, 0 pedidos; nenhum agendamento novo. 61 produtos / 109 pares no 34, todos com foto que pode ir pelo WhatsApp.
- Prévia (`0475_campanha_tamanho_previa`, só administrador, só leitura): botão "Ver prévia" na campanha mostra a mensagem preenchida, as fotos que o telefone de teste receberia hoje com legenda e link, a mensagem final e os totais. Mesma escolha da reserva; não grava nada (provado em banco descartável). 1 leitura ao abrir.
- Publicação: a versão publicada às 15h56 já tem a tela e a opção de fotos; o botão "Ver prévia" depende de publicar de novo.

## Modelo definitivo para criar na Meta
Nome `ofertas_numero_v1` · Utilidade · pt_BR · sem cabeçalho.
Texto: `Oi {{1}}! Aqui é da Banana Calçados. Na sua ficha consta que você calça {{2}}. Separamos {{3}} nesse número e podemos te mandar as fotos por aqui. Quer receber?`
Exemplos: {{1}} Maria · {{2}} 34 · {{3}} alguns pares. Botões de resposta rápida: `Quero receber` e `Não quero receber`.
