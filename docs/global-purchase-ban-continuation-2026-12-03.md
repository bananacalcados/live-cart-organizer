# Banimento global — continuação 03/12/2026

## Executado
- Lista interna na ficha, uma chamada de 50 registros ao abrir/paginar, sem polling; opção todos os banidos.
- 61 banimentos ativos: 20 pedidos não pagos, 8 vendas/links não pagos, 9 participações VIP em 4 grupos (8 pessoas). Não cancelados/removidos.
- Exemplos: Gildacy (a976366d), Neli Gracioli (82d85619 e e984a40b), Patricia Drummondvaz (de3d371c); grupos Live Combos e Lançamentos #2/#3 e Live Presentei quem ama #2.
- Recomendação de clientes e exportação de públicos agora filtram identidades banidas antes da IA/serialização; duas funções implantadas. Nenhuma chamada de análise IA, exportação real ou mensagem executada em teste.
- Supressão genérica separada da comercial: NPS/pós-venda não recebem automaticamente a lista de banidos. Dispatch e audiência comercial optam explicitamente por marketing, preparados sem implantação.
- Adaptador de cobrança passa a ler cadastro/pedido aninhado e ID Instagram; pergunta mista de compra e reembolso não contorna a supressão. Sem implantação dos gateways.
- 16 testes Vitest, 21 checks PostgreSQL isolados e lista real autenticada aprovados; EXPLAIN da busca de vendas usa índices de identificadores e phone_suffix8.

## Bloqueios e cobertura atual
- Live Pérola ativa, live_active_until=2026-12-03 03:10:01 UTC. Não implantar gateways/checkout/live-selfservice, webhook Meta, suporte, grupos ou automações compartilhadas durante a live.
- Live: criação de carrinho bloqueada no banco; comentário visual preparado; cobranças e ofertas de carrinho existentes não certificadas enquanto pré-gateway não for implantado.
- Checkout-loja/links: banco impede novas vendas; pré-provedor ainda pendente de implantação e teste seguro.
- PDV presencial e crediário via venda local: inserção de venda identificada bloqueada no banco. Cobrança de dívida antiga deve continuar; crediário externo/VPS não auditável neste checkout.
- Shopify externo: não existe enforcement no checkout independente; impedir importação depois do pagamento não resolve. Não apagar/cancelar vendas pagas externas.
- VIP: lista pronta e worker de inclusão com guarda preparado; convites públicos não identificam quem entra, logo não prometem bloqueio absoluto.
- Disparos/ads/públicos: CSV/recomendação protegidos; audience SQL/Meta, Ravena, carrossel, automações inline e outros agentes ainda precisam aplicação/reteste após a live. Públicos congelados não foram alterados, nem campanhas externas.
- Instagram vinculado: herança de @/IGSID no banco; mensagens/ofertas e interface dependem dos serviços/telas pendentes. Identidade não vinculada não pode ser inferida pelo nome.
- Pós-venda: reembolso/NF/rastreio/devolução não foram envolvidos pela guarda comercial; exceções de reposição e diferença da troca testadas.

## Próximos passos autorizados, ainda pendentes
1. Depois da live, aplicar filtros de público preparados em purchase-ban-marketing-after-live.sql e fechar seleção/enfileiramento/final-send dos demais caminhos.
2. Implantar guardas pré-gateway e conferir chamadas reais em modo que interrompe antes do provedor; nunca efetuar cobrança ou mensagem de teste.
3. Confirmar propósito das automações legadas (serviço versus venda) antes de filtragem ampla.
4. Publicação da lista/botões/selos pelo Matthews. Não declarar banimento integral pronto só por publicar.