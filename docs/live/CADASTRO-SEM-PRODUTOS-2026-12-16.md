# Cadastro da live — Etapa 2: tela de cadastro sem produtos (16/12/2026)

Etapa 2 do plano de `AUDITORIA-CADASTRO-2026-12-15.md`. Pedido do Matthews: quem abre o link de cadastro já tendo pedido não deve ver o produto, para não achar que cadastrar é pagar.

## Chave
`events.self_service_hide_order_on_registration` — por evento, **desligada em todos** (migração 0427). Liga em Evento › Configurar › "Tela de cadastro sem produtos" (depois de publicar). Com a chave desligada nada muda.

**Ordem obrigatória: publicar primeiro, ligar depois.** A tela publicada antiga não sabe ler a resposta sem produtos.

## Com a chave ligada
| Onde | O que muda |
|---|---|
| Servidor (`live-selfservice`) | `identify` devolve por pedido só horário do pedido, horário do cadastro e se já está confirmado. Sem item, foto, numeração, preço, frete, totais, parcelas, prazo de reserva nem id do pedido. O id só aparece depois do cadastro confirmado (botão de pagar). `capture` não devolve ids. |
| Vínculo pedido↔cadastro | Igual: o servidor resolve os pedidos com as mesmas regras e grava ficha, telefone e `order_ids`. Como a tela não tem os ids, vale o conjunto que o servidor resolve no envio do cadastro. |
| Mesmo final de 4 dígitos | Escolha só pelo @. A tela manda o @ escolhido e o servidor acha o pedido. Se algum pedido do empate não tem @, ninguém é escolhido: a cliente se cadastra sem pedido e a equipe vincula à mão (o pedido segue "vincular manualmente"). |
| Mensagem pronta | Sempre a de cadastro, com o mesmo `#CODIGO`. |
| Tela | Só cadastro. Aviso "Cadastrar não gera cobrança…". Sem relógio de reserva; o cronômetro do prêmio continua (depende só do horário do pedido). |
| Botão "Pagar meu pedido" | Igual: só depois do cadastro confirmado. |

Não mexido: resposta automática da confirmação (continua mandando o link do carrinho quando há pedido), fila, "um link por pedido", cashback, lembretes, sorteio/prêmio, direct de cadastro, catálogo/cross-sell e bloqueio de cadastro pendente. A confirmação por código roda antes de a chave ser lida — há teste que garante isso.

Detalhes:
- "Prazo de reserva expirado" bloqueava o cadastro na tela; com a chave ligada o prazo não vai para a tela e o cadastro nunca é bloqueado por ele (o relógio está desligado em todas as lives).
- A marca "viu o produto" do painel da equipe continua sendo gravada; com a chave ligada ela significa "abriu o cadastro já tendo pedido".
- O acesso ganha `metadata.hide_order_screen = true` quando abre com a chave ligada (para a medição).

## Textos finais (chave ligada)
- Aviso: **Cadastrar não gera cobrança. Seu pedido você confere e paga depois, pelo link que enviamos no WhatsApp.**
- Subtítulo: Banana Calçados · cadastro da live
- Botão: **CONFIRMAR MEU CADASTRO NO WHATSAPP**
- Já tem cadastro: "Só confira se seus dados estão corretos e confirme seu cadastro." / "Ao confirmar, o WhatsApp abre com a mensagem pronta. Envie para concluir seu cadastro."
- Depois de tocar no botão: "Seu cadastro só fica confirmado depois que essa mensagem chegar para nós." / "Assim que ela chegar, seu cadastro fica confirmado e a gente te responde por lá."
- Empate: "Qual destes é o seu Instagram?" / "Mais de uma pessoa informou o final XXXX nesta live. Toque no seu @ para continuar o cadastro."
- Mensagem pronta: `Oii, aqui é a @fulana, já preenchi meu cadastro #ABCDE. Pode confirmar meu cadastro para a live?`
- Mensagem pronta de quem já confirmou nesta live / cadastro vitalício: `Oii, já fiz meu cadastro nesta live #ABCDE. Pode confirmar meu cadastro para a live?`

## Provas (sem mensagem real, sem pedido de teste em evento real)
- `src/test/selfServiceOrderChoiceEndpoint.test.ts`: função real com banco e provedores simulados — desligada idêntica a evento sem a chave; ligada sem produto/valor/id, vínculo gravado, mensagem de cadastro com código, escolha por @, id enviado pelo navegador ignorado, empate sem @ vira cadastro sem pedido, id só depois de confirmado.
- `src/test/selfServiceHideOrderPage.test.tsx`: tela desligada (produto, valores e textos de hoje) e ligada (sem produto, textos novos, escolha por @, botão de pagar só após confirmar).
- 148 testes do cadastro/confirmação passaram, incluindo os antigos da confirmação e do envio do link.
- Função publicada: evento real responde igual a antes (sem a marca da chave). Tela conferida no celular (390 px) com respostas simuladas.

## Medição
`docs/live/sql/medir_cadastro_sem_produtos.sql` — por live: viram a tela → preencheram → enviaram a mensagem, separando tela com/sem produto e quem já tinha pedido. Base das 6 últimas lives (tudo desligado), quem já tinha pedido: 73%, 79%, 77%, 81%, 74% e 70% confirmaram.

## Desfazer
1. Desligar a chave do evento (volta ao comportamento de hoje na hora):
   `update public.events set self_service_hide_order_on_registration = false where self_service_hide_order_on_registration;`
2. Se quiser tirar o código: reverter o commit desta etapa e publicar a função `live-selfservice` de novo. A coluna pode ficar (desligada não faz nada).
