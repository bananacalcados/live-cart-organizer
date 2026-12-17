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
