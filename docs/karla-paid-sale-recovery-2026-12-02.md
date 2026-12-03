# Venda paga desaparecida — investigação e recuperação

## Confirmado
- `/checkout-loja/:storeId/:saleId`: segundo UUID é a venda persistida, não uma sessão.
- Venda `cad2973e-99cb-4732-8154-eb293c880402` existiu: tentativas do checkout, movimentação de estoque, financeiro, rastreio e cinco NF-e rejeitadas preservam evidências. A exclusão zerou vínculos fiscais/financeiros/estoque, não esses registros.
- AustPay produção: `924ab501-34d4-43cf-9d0f-dcc73fa68ebf`, APPROVED, approved_amount=16999, refunded_amount=0; 19/11/2026 20:24:16.586 UTC; referência `card-cad2973e-99cb-4732-8154-eb293c880402-1795119854519`; 1 parcela. Recebedora CALCADOS E SERVICOS BANANA LTDA, CNPJ 43.102.495/0001-72, provider CAPPTA. GET apenas.
- Primeiro ID do checkout `2623ff70-68d3-42cb-a987-34b7af92f656`: 404 em produção; consulta sandbox recusada (401). Não é prova de segunda cobrança real.
- Produto confirmado por catálogo, estoque e documento: SKU `100313-PRETO-38`, EAN `7890397987724`, sandália de tira Leila preta 38, bruto 189,99, desconto 39,99, frete 19,99, pago 169,99.
- Segunda venda `a39b4e70-e1ff-471d-82da-43b141d01fd2` também existiu: cashback usado, baixa de outro par e NFC-e 1114 autorizada no mesmo CPF, mesmo produto, 172,99 (189,99 − 17,00); XML e IdentificadorInterno exatos. Pode ser recadastro/duplicação operacional; não recriada nem atribuída uma nova cobrança por inferência.
- J&T `888031056224933`: equipe enviou link em 25/11. Página pública consultada em 03/12 00:00 UTC mostra somente “Etiqueta comprada 21/11/2026 08:03:00”. Sem prova de postagem/entrega; não afirmar que foi despachado nem que não saiu fisicamente.

## Caminhos de hard delete
- `supabase/functions/pos-tiny-delete-sale/index.ts`: antes removia itens e venda sem checar pagamento; restaurava estoque primeiro e ignorava erros da exclusão.
- `src/components/pos/POSShipments.tsx`, `handleDeleteShipment`: exclusão direta de itens e venda, sem condição de pagamento e sem conferir erros.
- Outros: rollback sem itens em `pos-tiny-create-sale`, purge de pedidos de teste em `pos-expedition-test-orders`, migração histórica de clones Tiny.
- `expedition_cancel_sale` faz cancelamento com histórico, não hard delete. Não foram encontradas funções instaladas de limpeza que executem DELETE FROM pos_sales. FKs de loja/cliente não têm cascade para venda.
- Logs de acesso em 21/11 11:06–11:15 UTC mostram chamadas de `pos-tiny-delete-sale` pelo Matthews; baixa retornada às 11:15:36 é compatível. Como o log antigo não guardava sale_id, NÃO atribuir nenhuma dessas chamadas especificamente à Karla nem identificar autor definitivo sem prova adicional. Histórico de banco antigo consultado não trouxe evidência.
- NF-e rejeitadas calculavam valores negativos (item 19,00, desconto 39,99). Achado fiscal separado: não foi corrigido nesta tarefa nem foi emitida outra nota.

## Recuperação executada
- 03/12/2026 00:02:12 UTC (02/12 21:02 BRT): restaurada a venda original e um item, mesma identificação, loja Centro, Valéria, endereço confirmado no checkout, AustPay e pagamento real.
- Criada autorização de recuperação no log e marcador transacional validado pelo serviço; não repetiu automação de mensagem/cashback, baixa de estoque, financeiro, rastreio ou Meta Purchase.
- Religados o lançamento financeiro existente, a movimentação original e as cinco NF-e rejeitadas. Não alterado o XML da NFC-e da segunda venda.
- Expedição `novo`, com observação explícita para conferir envio físico e etiqueta existente antes de despachar ou gerar documentos. Nenhuma quantidade fictícia de bipagem/conclusão.
- Nenhuma mensagem posterior à recuperação na conversa. Dois cashbacks antigos preservados, uma baixa original religada, um financeiro religado, estoque atual inalterado.
- Checkout real abriu “Compra Aprovada”, 169,99, produto/endereço corretos. Busca de CPF na área de clientes voltou a encontrar a Karla. Não foi verificado o histórico do modal específico do WhatsApp.

## Varredura em evidências persistidas desde 01/09/2026
Antes da recuperação: seis referências com checkout success sem venda nem order correspondente (tentativas duplicadas por pagamento não contadas duas vezes).

| Pessoa / referência | Valor | Evidência | Situação após recuperar Karla |
|---|---:|---|---|
| Karla / cad2973e | 169,99 | AustPay GET produção APPROVED | Recuperada |
| Denise Cavalcante / a4b0a4bc-5f96-42d9-ba14-01ce561f9591 | 319,99 | AustPay dd56eda3-30df-4507-8a3d-9adfe5bad04f GET APPROVED, referência exata | Confirmada ausente; não alterar sem autorização |
| Rosana Hildebrand / 66301fc8-8a67-4019-87ae-073409f6bb1f | 359,99 | MP success 192936922436 | Pendente verificação na conta correta |
| Ana Cláudia Palenske / f173a3ec-ffab-4b6e-8b1c-b451a30cc952 | 89,60 | MP success 191422339852 | Pendente verificação na conta correta |
| Elisangela Gomes / d5b536b8-fa4e-477e-aa00-b27c9511dcd4 | 359,99 | MP success 188345004497 | Pendente verificação na conta correta |
| Nome não registrado / fbcea7b2-a11e-495e-a425-b539a3519be7 | não registrado | Appmax success 131080895 | Resposta legacy sem objeto de pedido; não confirmado |

Mais uma referência de resgate sem venda: segunda venda da Karla a39b4e70, comprovada pela NFC-e/estoque/cashback; pode ser duplicação do primeiro atendimento, não prova de outra cobrança real.

Limites: duas credenciais MP disponíveis retornaram 404; auditoria existente exige admin, conta de prévia da equipe recebeu 403. Não ampliar acesso para contornar. Nenhum pedido Shopify encontrado pela consulta de e-mail e período. Zero cashbacks source_order_id órfãos. Tabela de confirmação de links não trouxe referências sem venda. Cashback origin_type=pos_sale não guarda ID de origem, portanto não permite contagem exata de origens ausentes. Não é uma conciliação completa de todos os recebimentos de todas as operadoras nem busca irrestrita em todas as tabelas.

## Proteção e validação
- Banco bloqueia hard delete de venda paga, com comprovante success ou divisão paga, inclusive cancelada ou com paid_at limpo após pagamento observado. Bloqueio retorna zero linhas e preserva log; não dispara remoção em cascata. Edição legítima de itens continua permitida.
- Edge `pos-tiny-delete-sale` implantada: preflight antes de estoque/gamificação, confirmação de loja e ator; HTTP 409 para paga. Teste real com a venda recuperada produziu 409, preservou venda/item/estoque e registrou tentativa.
- Tela Envios remove somente o pai e exige retorno; se bloqueado mostra mensagem acionável em vez de sucesso falso. Tela NÃO publicada.
- Dez regressões em PostgreSQL isolado aprovadas: paid delete, cascade items, mudança de estado, comprovante histórico, preflight, exclusão não paga, logs e acessos internos. Prévia build OK.

## Pendências
- Confirmar com operador/admin autorizado as três transações MP e a Appmax; não restaurar em massa.
- Conferir envio físico da Karla; etiqueta comprada não comprova postagem.
- Determinar se segunda venda é duplicação/recriação; não duplicar receita, estoque ou cobrança.
- Matthews publica a alteração do botão Envios. Banco e proteção de exclusão já estão ativos; live e seus endpoints não foram implantados.