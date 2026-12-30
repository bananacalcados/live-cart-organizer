# Campanha por tamanho — regras novas de disparo (30/12/2026)

Decisões do Matthews em 30/12. Tudo foi construído **desligado**: nenhuma campanha foi criada ou ligada, nenhuma mensagem saiu, nada de pagamento foi tocado. A campanha "Ofertas números 34 e 37" continua desligada e sem próxima data.

## O que mudou

### 1. Trava de utilidade
- **Antes de cada envio** (cada rodada do disparo, que dura até 50 s) e antes do "Enviar teste", o servidor pergunta à Meta a categoria atual do modelo (`_shared/template-utility.ts`: categoria, status e troca de categoria pendente).
- Não é utilidade, está em análise/pausado, ou a consulta falha → **não envia**. `campanha_tamanho_barrar`: cancela o disparo, libera as clientes (saem do público: não contam cota nem "já recebeu"), marca a execução como **Barrada** e grava o aviso (`meta_template_category_alerts` + faixa vermelha na tela).
  - Categoria diferente de utilidade → a campanha fica travada até trocar o modelo, ou até a Meta confirmar utilidade de novo (o "Enviar teste" confere e destrava).
  - Consulta que falha → só o envio do dia é barrado; a campanha tenta no próximo dia do calendário.
- Aviso da Meta de mudança de categoria (`template_category_update`) é tratado em `meta-whatsapp-webhook` → `campanha_tamanho_categoria_evento`: trava a campanha e cancela o que estava agendado. **Depende de o aplicativo da Meta estar assinando esse tipo de aviso** (não dá para conferir daqui); sem isso, vale a conferência antes do envio.
- Modelo que não é de utilidade não deixa **ligar** a campanha nem montar público.
- Caso real de hoje: `cadastro_prod3` foi aprovado como utilidade e reclassificado para marketing.

### 2. Número da cliente no texto
- Nova opção de variável **"Número que ela calça"** (`__shoe_size__`): o disparo preenche com o número usado para montar o público dela (`campanha_oferta_publico.tamanho`). Sem número conhecido, a mensagem daquela cliente não sai.
- Salvar com texto fixo citando um número (33 a 44) em campanha com mais de um número é recusado (tela e servidor). Preço e link não contam.
- Prévia e teste mostram o texto exatamente como cada número lê (botões de número na prévia; o teste usa o número escolhido).

### 3. Rodízio por cliente
- No máximo **1 mensagem de campanha a cada 15 dias** por cliente, somando ofertas e lançamentos de todas as campanhas (campo "Cada cliente recebe 1 mensagem a cada (dias)", padrão 15). Quem recebeu em 23/12 e 30/12 conta a partir do último recebimento. Quem ficou no grupo de comparação também conta. Convite de live não entra nessa conta.
- **Alternância**: se a última foi oferta e existe campanha de lançamento ligada com produto aprovado no número dela, a campanha de ofertas pula e ela fica para a de lançamentos (e vice-versa). Sem o outro assunto no número dela, pode ir o mesmo de novo. Sem nenhum, não recebe.
- Fotos: não repete produto que ela recebeu nos últimos **60 dias** (era 30; a campanha existente foi atualizada) e mostra primeiro o que ela **nunca viu**.

### 4. Todos os tamanhos, espalhados
- A campanha tem um **calendário "dia da semana × números"** (grade na tela). Às 8h (padrão) envia para os números do dia. A campanha antiga (um bloco de números) aparece na grade com os mesmos números em todos os dias dela e continua funcionando igual enquanto não for salva de novo.

### 5. Lançamentos
- Novo assunto de campanha. Produto de lançamento = **modelo + cor** cuja primeira chegada na Loja Pérola foi nos últimos 15 dias e que teve **entrada real** (nota, grade ou etiqueta; `entradas_reposicao_30d` da foto do dia — balanço e movimentação interna não contam), com foto, com estoque no número, a **preço cheio**.
- Mesma mecânica: modelo de utilidade com botões → ao aceitar, 3 a 6 fotos misturando tipos → mensagem final. Legenda: nome sem código, cor, número, "Por R$" e "Responde EU QUERO nessa foto". Número com menos de 3 lançamentos aprovados não recebe.
- **Não há vitrine de lançamentos** (a vitrine atual é de oferta e mexer nela mexe em pagamento). A mensagem final só leva "Ver todos" se a campanha tiver um link cadastrado. Texto novo da mensagem final (precisa do ok do Matthews): "Esses são os lançamentos que chegaram no seu número (36) 😍 / Gostou de algum? Responde *EU QUERO* na foto que a gente te atende."
- **Atenção — cota**: pela regra de cota que já existia, cliente **morna não recebe "lançamento"** (só quente). Decisão dele.

### 6. Botões
- Por campanha: qual botão **aceita** e qual **descadastra** (igual ao PARAR). Sem escolha, vale a ordem do modelo (1º aceita, 2º descadastra). Comparação sem acento, caixa ou vírgula.
- A campanha existente **não foi configurada** (continua como estava: "Nao, obrigado" sem efeito), para ninguém ser descadastrado agora. Ao salvar de novo pela tela, o 2º botão passa a descadastrar.

### 7. Medição
- Grupo de comparação de 10% ligado por padrão nas campanhas novas.
- "EU QUERO" respondido em cima de uma foto marca a foto (`campanha_oferta_fotos.quero_at`). Correção junto: o WhatsApp oficial nunca gravava a mensagem respondida (`context.id`), por isso a venda não ficava ligada.
- Botão **Resultado** em cada envio do histórico: enviadas, aceitaram, fotos, "EU QUERO", e compra em 7 dias de quem recebeu × grupo de comparação, com receita. Conta qualquer venda da cliente (PDV, live, site) nos 7 dias.

### 8. Aprovação dos produtos e operação pelo banco
- A campanha só envia **modelo aprovado**; vetado nunca entra. Decisão por modelo, separada para ofertas e lançamentos, gravada com quem decidiu. Tela: botão "Aprovar produtos".
- A vitrine "ver todos" continua mostrando todos os produtos em oferta (não foi mexida).
- Quem recebeu a campanha em 23/12 e 30/12 e ainda aceitar continua recebendo as fotos como antes (sem exigir aprovação); vetado não vai.
- Operação sem login de administrador: `campanha_tamanho_op(p_acao, p, p_ator)`, só chamada de serviço/banco, exige o nome de quem opera e grava em `campanha_tamanho_auditoria`.

| Ação | Parâmetros (`p`) |
|---|---|
| `painel`, `resumo` | — |
| `previa` | `id`, `tamanho` |
| `resultado` | `execucao` |
| `salvar` | os mesmos campos da tela (`nome`, `assunto`, `calendario`, `whatsapp_number_id`, `template_*`, `variables_config`, `intervalo_cliente_dias`, `botao_aceita`, `botao_recusa`, `ao_aceitar`, `fotos_qtd`...) |
| `calendario` | `id`, `calendario` (ex.: `{"1":["34","37"],"2":["35","38"]}`; 0 = domingo), opcional `hora`, `intervalo_cliente_dias` |
| `aprovacao_lista` | `id`, opcional `tamanho`, `status` (`pendente`/`aprovado`/`vetado`), `limite`, `pular` |
| `aprovar`, `vetar`, `voltar_pendente` | `assunto` (`oferta`/`lancamento`), `modelos` (lista) |
| `ligar` | `id`, `autorizacao` (as palavras do dono; obrigatório) |
| `desligar` | `id` |
| `teste` | `id`, `telefone`, `tamanho` (só prepara o teste individual; não envia) |

Exemplo: `select campanha_tamanho_op('aprovar', '{"assunto":"oferta","modelos":["100377"]}', 'claude');`

### 9. Público
- Não estava aplicado. Agora fica fora quem trocou ou devolveu a maior parte do que comprou: valor devolvido em trocas/devoluções não canceladas ≥ metade do total comprado (`campanha_tamanho_troca_muito`). Hoje: 216 de 5.183 clientes com número na ficha saem; 106 que já trocaram mas compram bem mais continuam.

## Números de hoje (30/12, só leitura)
- "Nao, obrigado": 99 clientes no envio de 23/12 e 50 no de 30/12 (127 pessoas diferentes). Nenhuma foi descadastrada.
- Lançamentos (regra acima): 12 modelo+cor, 68 produtos, 191 pares; **com foto: 5 modelo+cor (3 modelos), 21 produtos, 57 pares**.

| Número | Produtos com foto | Pares | Clientes (quentes) |
|---|---|---|---|
| 33 | 1 | 2 | 20 (14) |
| 34 | 4 | 7 | 333 (209) |
| 35 | 4 | 11 | 766 (471) |
| 36 | 4 | 12 | 1.176 (712) |
| 37 | 3 | 13 | 1.204 (774) |
| 38 | 3 | 8 | 839 (512) |
| 39 | 2 | 4 | 492 (300) |
| 40 | 0 | 0 | 174 (94) |

- Com o mínimo de 3 fotos, hoje só 34 a 38 teriam lançamento. Outros 47 modelo+cor chegaram nos últimos 15 dias mas ficam fora: a entrada deles foi lançada como **balanço** (121 cadastros), que pela regra não conta como chegada. Se a equipe dá entrada de mercadoria nova por "Balanço por etiquetas", a regra precisa de decisão do Matthews.

## Os 3 modelos novos da conta Pérola (lidos da Meta em 30/12)
| Modelo | Categoria | Status | Texto | Botões |
|---|---|---|---|---|
| `confirm_prod2` | Utilidade | Aprovado | Título "Confirmação de cadastro" · "Oii {{1}} seu cadastro foi confirmado {{2}} / Iremos te dar mais informações 😄 Confirme abaixo👇" | Sim, Quero / Nao, Obrigado |
| `cadastro_prod3` | **Marketing** (era utilidade) | Aprovado | "Oii {{1}}, temos uma atualização sobre o seu pedido {{2}}. / Para mais informações, clica abaixo👇" | Sim, Quero / Nao Quero |
| `cadastro_pro` | Utilidade | Em análise | Título "Confirmação de Cadastro" · "Oii {{1}} seu cadastro foi confirmado {{2}} / Qualquer dúvida é só falar 😄" | Sim, quero / Nao quero |

Variáveis dos três: {{1}} e {{2}} no texto; nenhum tem variável no título nem botão de link. Hoje só `confirm_prod2` passa na trava.

## Provas
- Banco descartável: `nix shell nixpkgs#postgresql_16 -c bash src/test/runLiveShownReappear.sh sizeCampaignRules.database.sql` (roda também todas as provas anteriores de oferta e campanha): com tudo desligado nada executa; operação só por serviço e com operador; texto fixo com número; botões; ligar só com autorização e utilidade; só aprovado; 15 dias; quem troca demais; trava de utilidade (categoria, consulta que falha, aviso da Meta, disparo comum intocado); lançamentos e alternância; fotos (60 dias, nunca visto primeiro, envio antigo preservado); medição; calendário.
- `deno test supabase/functions/_shared/template-utility.test.ts` (5) e Vitest `sizeCampaign.test.ts`, `sizeCampaignPanel.test.tsx`, `sizeOffer.test.ts`, `sizeOfferPanel.test.tsx` (36).
- Publicado no servidor: `dispatch-worker`, `meta-whatsapp-webhook`, `campanha-oferta-botao`, `campanha-tamanho-teste`. Banco: migração `0532_campanha_tamanho_regras_de_disparo`.
- **Não exercitado**: envio real, a trava com um disparo real, o aviso de categoria vindo da Meta, a tela no navegador com login de administrador. A tela nova **não foi publicada**.

## Falta para ligar
1. Publicar (tela nova: grade, aprovação, resultado, variável do número).
2. Matthews aprovar/vetar os modelos (ofertas e lançamentos).
3. Montar o calendário e trocar o modelo para `confirm_prod2` na conta Pérola, com {{2}} usando "Número que ela calça" (ex.: campo composto no modelo não existe; o {{2}} vira só o número — o texto em volta precisa estar no próprio modelo).
4. Decisões dele: morna recebe lançamento? entrada por balanço conta como chegada? texto final e link "ver todos" dos lançamentos; o que fazer com as 127 que tocaram "Nao, obrigado".
5. Ele ligar.

## Revisão independente (30/12) — 3 achados altos, corrigidos (`0533_campanha_tamanho_ajustes_da_revisao`)
1. Barrar no meio do envio apagava do público também quem já tinha recebido (o botão dela parava e ela saía da conta dos 15 dias). Agora só é liberada quem ainda não recebeu (`_campanha_tamanho_soltar`).
2. Com campanha de lançamentos ligada, cliente morna (que pela cota não recebe lançamento) ficaria sem receber nada. A alternância agora só espera o outro assunto se a classificação dela pode recebê-lo.
3. "Enviar teste para mim" falhava em campanha de lançamentos. Corrigido; o teste leva o assunto e a campanha.
- Também: modelo de utilidade ainda "em análise" não destrava mais a campanha no teste.
- Provas dos três casos acrescentadas ao banco descartável (item 12 de `sizeCampaignRules.database.sql`).
