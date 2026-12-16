# Campo "número que calça" (16/12/2026)

Decisão do Matthews ("ok, concordo"). Migração 0431; SQL em `sql/numero_que_calca.sql`.

## Ficha da cliente
- O número continua em `customers_unified.shoe_size` (já existia, 818 fichas preenchidas). Entraram `shoe_size_source` (`cliente`, `equipe`, `inferido`; vazio = número antigo sem origem) e `shoe_size_updated_at`.
- Faixa aceita: **17 a 46**, número inteiro. Base: o estoque com saldo hoje vai de 17 a 45 (adulto de 33 a 45; infantil de 17 a 32).
- Equipe edita em PDV › Clientes › editar ("Número que calça"). Só quando o número muda a origem vira "equipe"; a tela mostra a origem e a data. Números antigos fora do padrão continuam salvos enquanto ninguém mexer neles.
- Não mexido: os outros lugares que já gravavam o número (formulário de cliente na venda do PDV, assistente do WhatsApp) continuam gravando sem origem.

## Cadastro da live
- Chave por evento `events.self_service_ask_shoe_size`, **desligada em todos**. Liga em Evento › Configurar › "Perguntar o número que calça" (depois de publicar).
- Ligada: aparece "Qual número você calça? (opcional)" depois do e-mail. Em branco ou fora da faixa não mostra erro e não impede nada; o número só segue junto quando é válido.
- Servidor (`live-selfservice`, ação de cadastro): grava pela função `selfservice_save_shoe_size` depois de salvar o endereço, como "informado pela cliente". Não sobrescreve número da equipe, não regrava número igual, e uma falha na gravação não derruba o cadastro.
- Não muda: mensagem pronta com o código, vínculo do pedido, confirmação por código, link do carrinho, fila. Funciona junto com `self_service_hide_order_on_registration`.

## Provas
- `src/lib/customers/__tests__/shoeSize.test.ts` (faixa, origem da equipe, texto da origem).
- `src/test/selfServiceOrderChoiceEndpoint.test.ts`: chave desligada = respostas idênticas e nada gravado mesmo com número enviado; ligada = grava o válido, ignora inválido, falha na gravação não impede; a confirmação por código não lê a chave.
- `src/test/selfServiceHideOrderPage.test.tsx`: sem a chave a pergunta não aparece; com a chave, em branco confirma normalmente; junto com a tela sem produtos.
- `sql/numero_que_calca_PROVA.sql` (banco, dados fictícios desfeitos): 7 grupos.

## Estimativa pelas compras (NÃO gravada; aguarda ok do Matthews)
Consulta: `sql/estimar_numero_que_calca.sql`. Leitura de 16/12, vendas pagas dos últimos 24 meses:

| Grupo | Clientes |
| --- | --- |
| Com compra paga com numeração | 6.038 |
| Só 1 par adulto (fica de fora: pode ser presente) | 3.620 |
| 2 ou mais pares adultos | 2.337 |
| **Predominância clara (regra proposta)** | **1.494** |
| … dessas, sem número na ficha (seriam preenchidas) | 1.295 |
| … com número na ficha igual ao estimado | 155 |
| … com número na ficha diferente (não seriam alteradas) | 44 |
| 2+ pares sem predominância (ficam de fora) | 843 |
| Só numeração infantil (ficam de fora) | 81 |

Regra proposta: só numeração adulta 33 a 46; pelo menos 2 pares; o número mais comprado com 2 ou mais pares e 60% ou mais dos pares, sem empate e com no máximo 3 numerações diferentes; grava como "inferido" e nunca por cima de número informado pela cliente ou pela equipe. 1.078 itens vendidos não têm cliente vinculado e não entram.

## Desfazer
`sql/numero_que_calca_DESFAZER.sql` (desligar a chave) + reverter o commit e publicar de novo a função.
