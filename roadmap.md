# Estorno tira o pedido da Expedição (28/12)
- [x] Auditoria: só a Cleuza estava estornada e ainda na fila; pedido cancelado com autorização do Matthews.
- [x] Estorno integral de pedido não enviado cancela e sai da fila sozinho; aviso de estorno no cartão; botão "Sem produto — estornar". Servidor atualizado, tela não publicada.
- [ ] Maria Gorete, Clenilda, Francisca Zélia, Maria de Oliveira Ribeiro e Rosinete seguem em "aguardando produto" sem estorno registrado: aguarda o Matthews dizer quais já foram estornados por fora.

# Estorno com falha permanece pendente (27/12)
- [x] Falha Pagar.me conferida; lista/total pendentes com erro no celular e computador, sem repetir estorno.
- [x] 27 testes, revisão sem falhas graves e navegador mobile; frontend não publicado.

# Organização das lives por data (27/12)
- [x] Helper puro e testes para Hoje, Próximas, Sem data e Já passaram no fuso de São Paulo.
- [x] Cards com calendário, selos, avisos de transmissão/duplicidade e paginação de seis em Já passaram.
- [x] Aviso não bloqueante no assistente para live ativa no mesmo dia, com abertura pelo fluxo de descarte do rascunho.
- [x] Testes, build e conferência desktop/mobile; frontend não publicado.

# Sorteios — participantes manuais e resultado definido (23/12)
- [x] Incluir @, escolher resultado identificado, preservar sorteio aleatório.
- [x] Auditar overlay e testar tela/servidor sem sorteios reais; função implantada, frontend não publicado.

# Expedição — mesma cliente e separação por bipe (23/12)
- [x] Fase 1: aviso ao concluir quando a cliente tem outros pedidos abertos (com registro de quem confirmou) e unificação automática ao entrar na Preparação (mesma cliente, live e endereço), com desfazer registrado. Servidor aplicado; telas aguardam publicação.
- [x] Fase 2: barra de bipagem geral na Separação (1 bipe = 1 par para a Conferência; janela "faltam N pares" com "Só tenho os pares bipados"; o que falta vai para Aguardando). Conferência continua bipando de novo. Servidor aplicado, testes SQL/UI; tela não publicada.
- [x] Rastreios (decisão 23/12): envios numerados no mesmo pedido, cada pacote com seu código; painel da cliente no chat do PDV e da live mostra os pacotes. Tela não publicada.
- [ ] Área da Cliente e página de acompanhamento ainda mostram só o rastreio mais recente quando o pedido sai em mais de um pacote — tratar quando o Matthews pedir.
- [x] Fase 3: Aguardando com "Chegou" (quantos pares chegaram, ordem da fila, vai para a Conferência; desde quando/quem informou a falta). Servidor aplicado, testes SQL/tela/navegador; tela não publicada.

# Ofertas por tamanho — primeiro teste (16/12)
- [x] Rotina semanal do número que calça agendada (domingo 03:55 de Brasília) e provada com uma execução.
- [x] Plano do primeiro teste em docs/campanhas/PLANO-PRIMEIRO-TESTE-2026-12-16.md (só leitura; nada construído, nenhum template, nenhum disparo).
- [x] Primeira construção: vitrine editável por número, preço/marca no item, público/teste individual, rastreio, botões e caminho B do lote; chaves desligadas.
- [x] Testes Vitest, SQL descartável e navegador fictício; nenhum disparo/template/pagamento real.
- [x] Desenho de Pix e cancelamento em CONSTRUCAO-OFERTAS-TAMANHO-2026-12-16.md, não construídos.
- [ ] Publicar telas e teste individual pelo Matthews (aguarda publicação, telefone e template aprovado).
- [ ] Pix adicional/cancelamento e escala: aguardam autorização explícita e decisões do Matthews.
- [ ] 17/12 cedo: conferir a primeira foto e rodar a consulta de cobertura por número (está no plano).

# Agendamentos visíveis na conversa (16/12)
- [x] Mostrar texto, data/hora e exclusão dos agendamentos pendentes dentro do histórico no computador e no celular.
- [x] Confirmar envio em conversa finalizada e reabertura automática por resposta na mesma instância; testar sem mensagens reais.

# Campanhas por tamanho — lote parado (12/12)
- [x] Conferir live/disparo e ler fontes de estoque, vendas, fotos e lojas sem tocar no caminho de venda.
- [x] Criar somente a função de leitura do lote parado, com acesso restrito e sem cron/materialização.
- [x] Provar as regras com dados fictícios em transação desfeita.
- [x] Gerar o relatório de conferência e listar dúvidas de regra; nenhum preço, oferta ou disparo.
- [x] Matthews fechou devolução (não reinicia), lote limitado ao saldo e sem tamanho fora (15/12).
- [x] Acrescentar giro, cobertura, comparação entre tamanhos e simulação de excesso em 60/90/120 dias, sem regra de desconto.
- [x] Testar o excesso com dados fictícios desfeitos e gerar os 40 maiores casos novos, incluindo 9060 bege 35.
- [x] Matthews fechou o excesso: alvo 60 dias, sem mínimo de vendas, recém-chegado fora, 10% fixo (15/12).
- [x] Cálculo único campanha_oferta_tamanho + 42 provas desfeitas (inclui correção da revisão: retorno tardio em tamanho zerado) + relatórios OFERTA-POR-TAMANHO e SEM-FOTO de 15/12; nada de preço/oferta alterado.
- [x] Matthews respondeu as 4 dúvidas (15/12): balanço não é chegada, P/M/G fora de vez, lote novo após esgotar, ajuste/estorno contam. Cálculo atualizado e 57 provas desfeitas passaram.
- [x] Leitura final feita em 15/12 20:56 (uma execução): OFERTA-POR-TAMANHO-FINAL.md e SEM-FOTO-FINAL.md gravados. Pendente do Matthews: decidir se movimentação interna lançada como transferência (Site/Live → Pérola, unificação de cadastro) deixa de contar como chegada e de reiniciar o relógio.
- [ ] Matthews conferir docs/campanhas/CLASSIFICACAO-ENTRADAS.md (movimentos internos gravados como transferência hoje contam como chegada). Fotografia diária de madrugada continua para etapa separada.

# Suporte — entrega comprovada e respostas novas (08/12)
- [x] Entrega por evento real ou declaração da cliente, sem mudar o rastreio; origem registrada nas ações e evidência privada ao suporte.
- [x] Bloquear só respostas equivalentes, teto de quatro respostas por cliente/dia e pedido de atendente preservado.
- [x] 162 testes Deno e PostgreSQL descartável passaram; migração 0392 e somente suporte implantados. Em 08/12, 12 de 39 registros (8 clientes) com caminho útil estimado; sem mensagens de teste/publicação/live.

# Estornos na Expedição mobile (Matthews 08/12)
- [x] Lista/filtros/paginação e solicitação com os mesmos controles e serviços desktop; nenhuma alteração no servidor.
- [x] Aprovação/recusa com senha, confirmação completa e proteção contra toque duplo; permissões intactas.
- [x] 72 testes passaram e navegador 360/390/412px apenas simulado, sem banco real; diferenças documentadas.
- [ ] Publicação e conferência no aparelho pelo Matthews; nenhuma operação financeira real feita em teste.

# Cadastro vitalício — Fase C/E (05/12)
- [x] Fonte privada única, interruptor por evento desligado e prazo global configurável (padrão 60 s, mínimo 30 s).
- [x] Identify/tela de um toque sem dados sensíveis, endereço resumido e alternativas atuais; confirmação e fluxo legado intactos com o recurso desligado.
- [x] Ação de confirmação, endereço alternativo e envio automático pela fila existente, com todas as guardas, histórico e idempotência.
- [x] Follow-up A suprimido no caminho C e D preservado; configurações no módulo Eventos.
- [x] 41 testes Vitest + regressão SQL descartável, página fictícia mobile, cinco funções implantadas e documentação; quatro testes antigos de bipagem continuam falhando pelo placeholder antigo, sem correção neste escopo.
- [ ] Publicação do frontend: aguarda o Matthews; nenhum evento ativado e nenhuma mensagem real enviada.

# Suporte automático — travas, pedidos e reversa (05/12)
- [x] Parte 1: trava de 24h só no mesmo tipo/pedido, bloqueios visíveis à equipe e reserva uazapi após erro oficial confirmado, com origem/destino/motivo auditados; erros incertos nunca repetem.
- [x] Parte 2: vendas por DDD + 8 dígitos antes do corte de cinco, confirmação de nome sem ambiguidade e escala de pedidos com um rastreio; causa era exclusão de entregues antigos mesmo com relato de não recebimento.
- [x] Parte 3: pedido/solicitação mais recentes, mesmo código válido, vencido sem reemissão, validade desconhecida falha fechada, modelos e aviso nas centrais; telas não publicadas.
- [x] Parte 4: pausa do Whats Pérola investigada sem reativar; só criação aquecendo ou botão manual, sem autor/data auditados.
- [x] 153 testes Deno + 29 Vitest, teste SQL com rollback, typecheck/build e central fictícia no celular; quatro funções implantadas, nenhuma mensagem real, live intocada e sem publicação.

# Comissões e metas — novembro/2026 (30/11)
## Cadastro confirmado compartilhado na mesma live (03/12)
- [x] Reaproveitamento atômico com identidade comprovada, histórico e links pendentes sem repetição; fila e pagamentos intactos.
- [x] Botão da equipe e retorno ao cadastro com verificação atual, sem exposição antecipada; telas aguardam publicação pelo Matthews.
- [x] 9 cenários SQL descartáveis + 49 testes unitários; retorno 390/1280px simulado sem erros; servidor aplicado/implantado e nenhuma escrita em pedidos reais.
- [ ] Homologação com mensagem recebida/enviada de verdade: não executada por proibição de mensagens reais nesta tarefa; próxima operação legítima da equipe.

- [x] Vale-troca em Pérola/Centro: nenhum caso em novembro; exclusão aplicada sem reduzir essas lojas.
- [x] Site/Live: live e Shopify fora; trocas/diferenças em dinheiro e link_online em “Trocas/Link Site”; virtual fora.
- [x] Cinco regras testadas; ANTES x DEPOIS real gerado para as 7 vendedoras ativas; Vitória muda 110%→120%.
- [x] FOLHA, Metas Escalonadas e ranking no mesmo cálculo/campos; Progresso das Metas paginado (948 vendas reais na Pérola).
- [x] 1.397 testes/206 arquivos, build OK e prévia real conferida; sem publicação.

# Remoção do Tiny — Fase 2, primeiro lote
## Implantação autorizada — manual e catálogo/cross-sell (28/11 17:37 UTC)
- [x] Provas antes/depois e rollback conferido; 1.376 testes Vitest e 8 Deno runtime passaram, E preservado antes do link.
- [x] Aplicado no servidor em 28/11 17:42:26.124882 UTC; corte explícito, v2 e caminhos de envio intactos; nenhuma publicação do site necessária.
- [x] Observado até 17:53:23 UTC: 3 carrinhos novos/9 D (6 cancelados por pagamento, 3 aguardando), 3 cart_link/4 cadastro/3 ofertas enviados; zero retroativos, duplicações, presos, falhas ou alarmes. Manual/catálogo novos não apareceram na janela: cobertos por testes, sem mensagem artificial.
## Investigação prioritária — carrinhos manuais sem follow-up (28/11 17:26 UTC)
- [x] Causa comprovada no gatilho implantado: NEW.order_ids inexistente em orders desfaz a fonte; desde 08/11 18:09:32 UTC; 85 sem jobs/51 oportunidades D em 30 dias, por live no relatório.
- [x] Correção preparada fora das funções/migrações automáticas, com corte explícito contra antigos; 13 regressões novas, 70 Vitest + 8 Deno runtime passaram; nenhum envio/deploy.
- [x] Requisito da futura Fila de disparos registrado: alerta de carrinho enviado sem agendamento, mesmo sem linha em fila; implementação permanece na entrega 3.
- [x] Autorização recebida em 28/11 17:37 UTC; correção manual/catálogo aplicada com guarda primeiro às 17:42:26 UTC; versão final 1745 confirmada pelos logs, detalhes no relatório de implantação.
## WhatsApp mobile — Android (28/11 17:05 UTC), antes dos follow-ups
- [x] 1: prévia de áudio gravado antes de envio; teste sem mensagem real
- [x] 2/10: cores e fonte oficiais, tokens exclusivos mobile
- [x] 3: câmera com vídeo e prévia, limite desktop 64MB, sem limite de duração inventado
- [x] 4: galeria com fotos/vídeos, prévia e mesmo envio desktop
- [x] 5: citação abre original e trecho sob demanda, sem baixar histórico inteiro; recentes preservadas
- [x] 6: gestos com ponteiro capturado e pan-y, cancelamento sem resposta, menu Responder/Copiar; referência real preservada
- [x] 7: vendedor por sessão como desktop, etiquetas e Minhas no servidor; 15 testes e abertura autenticada em 360–412px
- [ ] 8: BLOQUEADO — abertura desktop ignora erros e não tem Opção A/trava síncrona; corrigir/compartilhar exige autorização para desktop/envio
- [x] 9: proposta somente leitura salva, 23 grupos e 89 linhas por hora; limites de identificação humana documentados
- [x] 1.344 testes passaram; telas autenticadas 360/390/412px, gestos Chrome por toque, histórico único após correção; sem mensagens reais/publicação
## PDV mobile — ajustes após teste publicado (28/11 16:39 UTC)
- [x] 1: endereço completo e diagnóstico de dados por etapa, sem alterar desktop; 10 testes passaram
- [x] 2: destaque TROCA com o mesmo critério desktop e trava de conclusão preservada
- [x] 3: apenas lojas ativas não simuladas, inclusive contagens e lista no servidor
- [x] 4: envio/conferência/emissão confirmada/documentos existentes; mesma gravação e testes sem operação real
- [ ] 4: compra de nova etiqueta bloqueada — timeout externo pode liberar recompra no caminho desktop; corrigir exige autorização fora do escopo
- [x] 5: Instagram Direct apenas, filtros e contadores no servidor mobile; arquivo e cursor preservados
- [x] Verificar 360–412px, 1.326 testes sem nota/etiqueta/mensagem real; entregas em commits separados
## PDV mobile — melhorias Expedição/WhatsApp (Matthews 28/11)
- [x] Parte A: todas as lojas, filtros, seleção múltipla, frete/origem/dados, detalhe e edição (commit separado)
- [x] Parte B: aparência WhatsApp na lista, conversa e barra de escrever (commit separado)
- [ ] Teste no aparelho Android: gravação, câmera, arrastar para responder e avanço em lote real
## Follow-ups — próximas entregas (na ordem)
- [ ] Validade dos follow-ups (implantar só sem live)
- [ ] Lembretes de pagamento do PDV: investigar causa (pode com live); implantar só sem live
- [ ] Tela Fila de disparos só leitura — incluir pedidos com carrinho enviado sem nenhum follow-up agendado (alerta fora das filas).
## Prioridade D aplicada com live (autorizado 28/11 15:37 UTC)
- [x] Aplicada a ordem nova, interruptor v2, rollback salvo em docs/followups/PRIORIDADE-V2-ROLLBACK.sql; observado 10 min sem anomalias
- [ ] Entregas seguintes (validade, lembretes PDV, Fila de disparos): só implantar sem live, salvo nova liberação
## Prioridade — NF-e 4060 pendente (Matthews 28/11)
- [x] Consultar o provedor antes de qualquer retomada; preservar documento, número e empresa
- [x] Inexistência confirmada por identificador e número/série; 4060 autorizada no documento original, XML e DANFE PDF verificados
- [x] Retomada manual segura de NF-e 55, classificação de falha do provedor e aviso correto na conferência
- [x] 1.289 testes Vitest + 3 Deno, simulação dos dois botões, deploy do emissor e diagnóstico temporário apagado; sem cron/publicação
## PDV mobile — Fase 2 WhatsApp (Matthews 28/11)
- [x] Decisão Opção A: envio intacto, trava síncrona, tentativa incerta sem repetição automática; Opção B fora desta fase
- [x] Conferir caminho de envio intacto e prioridades/paginação por testes isolados; nenhuma tela/regra desktop alterada
- [x] Construir WhatsApp mobile com lista/histórico paginados, Opção A, catálogo e ações compartilhadas
- [x] Suíte 1.277 testes, 30 focados, navegador simulado/leituras reais, medições e relatório; sem publicação
- [ ] Homologação integral mobile: catálogo/mídias e fluxos completos troca/estorno ainda não exercitados no contexto mobile; aparelho e operação de teste autorizada necessários para validar efeitos reais
- [ ] Paridade exaustiva/filtros legados, reconexão real e EXPLAIN/carga concorrente ainda não comprovados; não tratar Fase 2 como integralmente homologada
- [x] Proposta preliminar da Fase 3 documentada sem implementação; aguarda conclusão da Fase 2 e aprovação
## PDV — desempenho desktop e Expedição mobile (Matthews 28/11)
- [x] Entrega 1: Envios paginados/eventos, cartões live por eventos; paridade, medições, commit 6b4b48f3b
- [x] Entrega 2: Expedição mobile, câmera/leitor/fila offline, avanço concorrente compartilhado; testes isolados e commit separado
- [x] Conferir navegador 390×844 sem escritas reais; suíte completa e validação automática; relatório sem publicação
- [ ] Tipos e build de produção separados: execução manual vedada pelo ambiente; validação automática só expõe build OK
- [ ] Câmera/leitor/impressão e eventos reais: aguardam aparelho e operação legítima do Matthews

- [x] Item 1: retirar Tiny da exclusão do PDV, manter devolução única e classificar ajustes; testar, implantar e commitar
- [x] Item 2: validar lista guardada e vendas recentes; usar somente formas locais; testar, implantar e commitar
- [x] Item 3: retirar ações Tiny do detalhe da venda, preservar exclusão normal; testar e commitar
- [x] Conferir prévia e registros finais, sem vendas reais nem publicação

# Fase 3 do estoque — Inventário
## Identificação segura do cadastro da live
- [x] Resolver pedidos incompletos pelo final do WhatsApp, preservando o @ da equipe
- [x] Exibir escolha com @, produtos, foto e valor quando houver pessoas diferentes
- [x] Revalidar seleção no cadastro e testar sem mensagens ou mudanças em clientes reais

## Pares disponíveis no painel da apresentadora
- [x] Auditar estoque compartilhado e baixas anteriores ao balanço
- [x] Criar leitura agregada por evento e mostrar pares sem limitar venda
- [x] Testar cálculo, desempenho e tela; informar exemplos sem publicar

- [x] Criar a aba Inventário com abertura, histórico, resumo e relatório paginado
- [x] Adicionar exportação CSV, zeramento sequencial com parada e encerramento
- [x] Exibir lotes de zeramento no histórico, sem reimpressão
- [x] Testar com RPCs simuladas, sem alterar estoque real, e revisar a prévia

# Fase 4 do estoque — códigos novos no balanço
- [x] Aceitar códigos de variação na bipagem sem alterar os caminhos atuais
- [x] Evitar itens duplicados e reaproveitar a clonagem para variação sem cadastro
- [x] Confirmar CODE128 na câmera e testar somente com RPCs simuladas
- [x] Listar os demais pontos de bipagem, sem alterá-los
- [x] Auditar todos os formatos e caminhos no computador/celular, nos dois temas

## Troca após reversa (aprovado, em fases)
- [x] Fase 1: trava na Expedição (tag TROCA, concluir travado, não excluir)
- [x] Fase 2: cartão "Troca em andamento" no modal + adicionar produto + cancelar troca
- [x] Fase 3: diferença (link com frete grátis/cotado/valor fixo, voucher sem validade)
- [x] Fase 4: "Novo envio" na finalização do PDV

# Etiquetas novas — parte 2
- [x] Aceitar códigos novos na conferência, separação e embalagem da Expedição
- [x] Aceitar códigos novos em transferências, trocas e entrada por grade
- [x] Testar todas as telas com RPC simulada e auditar a conferência na prévia
- [x] Responder como a conferência pode ser concluída, o que é registrado e quais itens não têm etiqueta

# Registro silencioso da conferência — passo 1
- [x] Registrar método, código e quantidade nos cinco fluxos de conferência
- [x] Garantir que falha do registro não interfira na conferência
- [x] Testar todos os métodos com inserção simulada e manter os testes anteriores
- [x] Conferir na prévia sem gravar registros ou concluir pedidos reais

# Voucher da troca na live e nos modais de WhatsApp
- [x] Mostrar voucher disponível e permitir aplicar o desconto nos modais do PDV e da live
- [x] Aplicar voucher na live com validação e baixa transacional de uso único no servidor
- [x] Impedir reutilização, preservar cashback/regras de pagamento e testar sem cobrança real

# Ressarcimento padrão na devolução
- [x] Devolução sem escolha começa com estorno; troca mantém o comportamento atual
- [x] Respeitar voucher/estorno já salvo, inclusive após converter troca em devolução
- [x] Testar a regra e conferir a prévia sem finalizar registros reais

# Remoção do Tiny — NF-e e auditoria dos assistentes
- [x] Remover somente o fallback Tiny da NF-e, preservando payload e validações
- [x] Testar dados completos e CPF ausente sem chamar emissor; implantar e commitar
- [x] Explicar canais, gatilhos e fontes de pedido/rastreio dos assistentes sem alterá-los

# Retirada do concierge desligado
- [x] Etapa 1: remover o concierge do roteador mantendo exatamente as decisões atuais
- [x] Comparar antes/depois com concierge desligado, humano recente e pausas; implantar e commitar
- [x] Etapa 2: remover função implantada/código, telas e referências mortas sem apagar histórico
- [x] Listar configurações/tabelas sem uso, validar e commitar separadamente

# Porta de leitura da VPS
- [x] Banco, função vps-reader (IP fixo, chave por hash, interruptor desligado), testes e conferência do cabeçalho de IP

# Entrega por retirada na loja
- [x] Confirmar localização, vínculo de troca e mensagens posteriores dos candidatos retroativos
- [x] Aplicar entrega por retirada segura e elegibilidade de 7 dias corridos; testar sem mensagens
- [x] Conferir total aplicado, exclusões e ausência de mudança na tela

# Estorno com devolução e NF-e no próprio modal
- [x] Reutilizar NF-e autorizada somente quando outra troca/devolução encerrada tem exatamente os mesmos itens e quantidades
- [x] Abrir a finalização já na devolução da venda e permitir emitir a NF-e de devolução pelo modal do estorno
- [x] Testar travas e fluxo no navegador sem emitir nota, estornar pagamento ou enviar mensagens reais

# Final do WhatsApp persistente por Instagram
- [x] Guardar o final no cadastro e recuperar em próximos carrinhos, incluindo cancelados
- [x] Preservar edição manual e aceitar novo final informado nos comentários
- [x] Testar em ambiente isolado sem mensagens e conferir os dígitos recuperados

# Estoque — Legacy e fotos compactas
- [x] Comparar 30 produtos antes de substituir o resumo, preservando regra e permissões
- [x] Liberar lista antes do resumo/PDV, tratar falha e buscar miniaturas em lote com interruptor
- [x] Compactar fotos por cor e manter ações acessíveis por toque
- [x] Testar regras e prévia desktop/celular com gravações simuladas; conferir validação automática sem publicar

# Estoque no celular + editor de foto
- [x] A) Convite no lugar do desvio (chave invite/auto/off)
- [x] B) Fotos por cor na ficha do celular
- [x] Editor de foto no "Fotos por cor" do computador

# Estoque no celular — Fase 3: balanço por bipagem
- [x] Conferir regra de vendas durante contagem (ajuste B) e prazo de 12h (ajuste C)
- [x] Contagem somada por aparelho (ajuste A), conferência, zerar (b)/(a), desfazer 2 dias
- [x] Testes em rollback + celular 390x844; desktop sem mudança

# Estoque no celular — criar produto e variações
- [x] Novo produto (todos os campos do computador, saldo inicial por loja, PDF de etiquetas)
- [x] Adicionar cor/tamanho e editar dados na ficha
- [x] Testes em rollback + comparação com o computador + celular 390x844

# Produtos do ERP na live (aprovado, em fases)
- [x] Fase 0: conferências, busca do ERP, adaptador, comparação ERP x Shopify
- [x] Fase A: seletores da live usando o ERP com interruptor (nasce em shopify)
- [ ] Ligar product_source_live='erp' após teste do Matthews (aguarda ele)
- [ ] Correção do espelho ao criar variação pela edição do Legacy (aguarda autorização, fora da live)
- [ ] Fases B, C, D (aguardam autorização)

# Troca com diferença paga por fora e pedido pago antes do envio
- [x] Marcar link da diferença como pago por fora, com valor conferido no servidor e registro da forma recebida
- [x] Testar travas sem alterar pagamentos, estoque ou trocas reais
- [x] Desenhar troca de item pago antes do despacho, com cobrança da diferença e Expedição atualizada
  - Valor menor: escolher crédito ou estorno no modal; depois de despachado, usar troca/devolução normal
- [ ] Implementar a troca rápida de pedido pago antes do despacho (aguarda aprovação do desenho)

## Correção híbridas FOLHA (30/11/2026)
- [x] Restaurar todas as lives para híbridas, preservando cotas das lojas e regras de trocas/links.
- [x] Corrigir cartões, testar e comparar novembro publicado x corrigido; verificar comissão de Jessica sem alterar cadastro; não publicar. Conferência visual desbloqueada depende da senha da Folha, não fornecida.

# Diagnóstico do rastreio Jadlog
- [x] Consultar os dois códigos reais em todos os formatos pedidos e cotar serviços da conta
- [x] Nenhum formato trouxe eventos; manter o rastreio inalterado e apagar o diagnóstico temporário
- [x] Testar JADLOG.PACKAGE, CarrierCode e formatos GET na API oficial
- [x] Inspecionar a página pública e testar uma eventual fonte pública estável
- [x] Se houver fonte utilizável, adicionar fallback só Jadlog, testes e deploy; apagar o diagnóstico temporário
- [x] Atualizar um envio antigo entregue e um recente, conferindo os eventos gravados

# Resumo diário de envios com problema
- [x] Criar leitura em lotes, classificação exclusiva e texto limitado; reutilizar envio interno
- [x] Testar categorias, prioridade e modo sem envio; implantar função
- [x] Configurar destino e agenda gerenciada de dias úteis às 12h; executar uma simulação e apresentar texto

# Chamados Correios — Pedido de Informação
- [x] Confirmar manual V2.4, criar registro protegido e função isolada; 12 testes Deno aprovados
- [x] Adicionar bloco e lista paginada no PDV; conferir sessão real em desktop e 390×844, sem publicar
- [x] Implantar e agendar consulta gerenciada a cada 6h; verificar acesso, simulação e consulta vazia
- [ ] Abrir somente AP696380658BR e consultar — bloqueado: Correios HTTP 403 GTW-012 (API 577 restrita) e e-mail do remetente vazio
- [ ] Confirmar timeout de 120000 da agenda — ferramenta gerenciada não expõe esse ajuste; chamadas de teste usaram 120000
- [ ] Verificação Deno completa — erros preexistentes nos helpers compartilhados de autenticação/log; mantidos fora do escopo

# Correções da verificação antes de publicar (Matthews, sem publicação)
- [x] Preservar caminho Shopify em fotos VIP, identificadores e promoções; 20 testes antes/depois de 89e788d95
- [x] Corrigir somente os 12 testes antigos; 1195 Vitest + 295 Deno + 21 AustPay passaram
- [x] Diagnosticar os HTTP 400/404; remover consulta de e-mail em UUID; tabela de reclamações ausente relatada, sem alterar
- [x] Relatar origem das mudanças de troca e inventário completo desde o commit público 1f084258d
- [x] Reexecutar suítes e cinco telas com gravações bloqueadas; Venda abre com caixa fechado, sem abrir caixa real
- [ ] Obter evidência separada de tipos e build de produção — validação automática só expõe build OK; execução manual vedada pelo ambiente
- [x] Dar veredito não, diferenças remanescentes e roteiro posterior; manter fontes Shopify e dados reais intactos

## Follow-ups (28/11/2026)
- [ ] Pré-requisito das três entregas: concluir implantação da prioridade D; bloqueado por live em andamento (75 comentários nos últimos 30 min, último às 15:17:59 UTC em 28/11).
- [ ] Entrega 1 (commit próprio): validade v2 A/B/C >30 min, D >15 min, cross-sell >3 h; motivo distinto e implantação só sem live. Aguarda o pré-requisito.
- [ ] Entrega 2 (commit próprio): auditar causa/data/impacto de 30 dias dos lembretes PDV, corrigir reserva/incerteza/motivos, propor validade e incluir saúde; não disparar backlog nem mensagens de teste. Aguarda Entrega 1.
- [ ] Entrega 3 (commit próprio): Fila de Disparos somente leitura, consulta única paginada de 50, filtros/traduções/métricas, realtime sem polling, acesso Eventos/PDV e medição <300 ms; sem publicar. Aguarda Entrega 2.
- [x] Prioridade v2 preparada: D 10 min primeiro, D 25/45 só com folga; v1 intacto e motivo próprio de congestionamento.
- [x] Carga de 300 jobs/1h em 1 e 2 números independentes: 75/75 D iniciais, 5,10/1,06 min de atraso; limite e folga no SQL real, sem mensagens.
- [ ] Implantar prioridade v2: bloqueada por comentários recentes (checagem de live); não aplicar nem agendar durante live.
- [ ] Garantia de 100% em pico prolongado: limite nominal 80/h, simulação de 6h perde validade a partir de 76/h; ajustar janela útil do worker/reserva de capacidade exige aprovação fora deste escopo.
- [x] Fase 1 — saúde das filas, alarme e ponto do vigia externo.
- [x] Fase 2 — enviador v2 por instância + regra nova do D (interruptor em v2).
- [ ] Matthews: preencher o número do alarme e cadastrar o segredo do vigia (QUEUE_WATCH_SECRET).
- [x] Matthews aprovou a validade A/B/C 30 min, D 15 min e cross-sell 3 h; aplicar na Entrega 1 após a prioridade D e sem live em andamento.
- [ ] Futuro aprovado: tela "Fila de Disparos" com "Enviar agora" (equipe toda); aumentar teto diário da IA.


# Banimento global de compras (Matthews 02/12)
- [x] Continuação 03/12: lista paginada na ficha conferida com acesso real (20 pedidos, 8 vendas/links, 9 participações em 4 grupos VIP); nenhum cancelamento ou remoção.
- [x] Supressão em exportação de públicos e recomendações do agente de clientes implantada; telefone/CPF/e-mail em lote limitado a 200; marketing separado de pós-venda/NPS.
- [x] 16 testes de política/lotes/grupos e 21 verificações SQL isoladas passaram; lista e paginação conferidas, build OK; sem mensagem, cobrança ou publicação.
- [ ] Ativação pré-gateway, disparos, inclusão em grupos e cross-sell preparada mas não implantada: live Pérola ainda ativa até 03:10 UTC; serviços compartilham o fluxo da live.
- [ ] Aplicar filtros de públicos/Meta após live (SQL preparado), fechar seleção/enfileiramento Ravena/carrossel e ofertas dos demais agentes; finalidade comercial das automações legadas ainda precisa ser distinguida do pós-venda.
- [ ] Shopify externo e entrada por convite VIP público: não há identidade verificada/controlador de checkout externo neste projeto; não declarar cobertura integral.
- [x] Identidade, histórico, banir/desbanir e importação dos 61 cadastros já banidos; zero legado original sem associação global.
- [x] Travas no banco para pedidos, vendas, cadastro e crédito; testes isolados preservam troca/devolução antigas.
- [x] Botões e alertas preparados nas fichas e conversas, selos desktop/mobile e destaque nos comentários; não publicados.
- [x] 11 testes de política/grupos e 16 verificações SQL; novas tabelas com RLS e sem acesso anônimo; busca por identificador usa índice.
- [ ] Implantar/verificar guardas pré-gateway e supressão do suporte/grupos/marketing: bloqueado por live ativa; nenhuma função implantada nesta tarefa.
- [ ] Fechar cobertura de públicos, ingressos VIP externos e ofertas de outros agentes, e interface da lista de compras/grupos abertos; não tratar a proteção como integral.
- [ ] Homologar banir/desbanir e marca d’água na conversa real: a conta da prévia não abriu a conversa banida selecionada; não houve banimento novo ou mensagem de teste.
- [ ] Publicação das telas pelo Matthews; não publicar automaticamente.

# Venda paga desaparecida — Karla (02/12)
- [x] Complemento: venda original no topo do Centro como SEDEX, observação conferida na tela e BCH2RQ2X preservado; sem etiqueta, NF ou mensagem.
- [x] Duas vendas comprovadas; pagamento original AustPay confirmado, etiqueta J&T encontrada sem postagem. Caminhos de exclusão mapeados; autor específico não provado pelo log antigo.
- [x] Original recuperada com item/pagamento/endereço, sem repetir mensagens, cashback, estoque, financeiro, nota ou etiqueta. Checkout e busca de CPF verificados.
- [x] Proteção no banco e preflight de exclusão implantados; 10 testes isolados passaram e tentativa real bloqueada HTTP 409, venda/item/estoque preservados.
- [ ] Três MP e uma Appmax pendentes de comprovação na conta correta; auditoria admin recusou a conta da equipe (403). Denise AustPay confirmada ausente, sem autorização para restaurar outras clientes.
- [ ] Segunda venda Karla: decidir se duplicação/recadastro; XML autoriza 172,99 mas não comprova cobrança nova. Conferir envio físico; página pública só etiqueta comprada.
- [ ] Publicar alteração da tela Envios pelo Matthews; não publicar automaticamente.

# Reposição Franciele — TD-2026-000470 (03/12)
- [x] Reposição correta criada pelo fluxo existente, envio antecipado, SEDEX, endereço original e diferença zero; reversa existente confirmada via GET, sem nova etiqueta/nota/mensagem.
- [x] Log legado não identifica SKU realmente enviado; retorno fica sem baixa automática no Bege, aguardando identificação física do produto errado.
- [x] Dois testes de prioridade e validações do pedido passaram; Franciele apareceu primeiro como SEDEX na fila autenticada, com alerta e observação; zero notas, reversas novas ou mensagens.
- [ ] Matthews: publicar o ajuste exclusivo da Expedição para prioridade máxima e alerta visível sem abrir o pedido.
- [ ] Equipe: conferir Bege 35 fisicamente e gerar somente o PDF da reversa existente (autorização Correios válida até 09/12; recibo de PDF falhou).

# WhatsApp mobile — agendamento de texto (03/12)
- [x] Reutilizar scheduled_messages e o disparador atual; nenhum banco, worker, cron ou polling novo; envio imediato intacto.
- [x] Folha com texto, data/hora nativos, atalhos futuros em America/Sao_Paulo e aviso de citação não suportada.
- [x] Faixa/lista de pendentes com edição e cancelamento condicionados a status pending.
- [x] 34 testes passaram; agendar/editar/cancelar conferidos em 390px com gravações interceptadas, zero erro de página; falha/duplicidade do disparador apenas relatadas.
- [ ] Matthews publicar a tela após a entrega; não publicar automaticamente.

# Cadastro incompleto trava carrinho — Eventos (03/12)
- [x] Regra aprovada: qualquer pedido de outra live, inclusive cancelado/vencido, com cadastro ausente ou dados faltando bloqueia; exceção manual única de 15 minutos.
- [x] Trava no servidor para criar carrinho e acrescentar itens, sem bloquear edição, cancelamento, cadastro ou pagamento.
- [x] Aviso grande na apresentadora e bloqueio com atalhos no novo carrinho e no anotador; anotação preservada e marcada como bloqueada.
- [x] 10 testes SQL isolados + testes de tela; aviso real conferido na live de hoje e RPC real detectou pedido cancelado antigo; sem escrita real.
- [x] Revisão final, índices conferidos com EXPLAIN e commit; Matthews publica depois.

# Data do problema no envio + auditoria do rastreio (03/12)
- [x] Aviso manual ganhou edição de data passada; pedido real não foi alterado nos testes.
- [x] Auditoria Frenet/Correios confirmou campos isolados; pedido real sincronizou 1 min após o aviso e manteve 6 eventos.
- [x] 5 testes passaram, revisão e prévia sem erros; alterações commitadas, sem publicar.

## Cadastro vitalício da live (05/12)
- [x] A/B/D: fonte privada entre lives, dois telefones sem fundir fichas, gate e reaproveitamento da equipe, exclusão de lembrete incompleto. Servidor aplicado/implantado; ficha não publicada.
- [x] Testes descartáveis reais + 96 unitários; ficha 1280/390px com respostas fictícias, sem mensagens reais; aplicação conferida.
- [ ] C/E: confirmação em um toque, endereço mascarado, envio após prazo e configurações — adiados pela exceção autorizada para preservar a live em andamento; aguardam janela segura, sem publicação. Detalhes em docs/live/CADASTRO-VITALICIO-2026-12-05.md.

## Custo obrigatório para novos produtos — telas (05/12)
- [x] Mapear entradas manuais/importações/automáticas e relatar os riscos da trava futura.
- [x] Bloquear criação manual/variações e linhas de importação sem custo; edição antiga apenas avisa.
- [x] Relatório de 129 variações/182 pares/64 grupos, 52 testes e criação mobile simulada + botão desktop conferidos; sem servidor nem publicação.

## Suporte (15/12)
- [ ] Dono decide o que fazer com o acumulado de 10–15/12 (docs/suporte/SEM-RESPOSTA-2026-12-15.md): 33 sem nenhuma resposta + 16 sem atendente identificada. Nada foi reenviado.
- [ ] Dono decide se quer o alarme "IA decidiu responder e nada saiu em X minutos" (proposto, não aplicado).
- [x] Campanhas por tamanho: leitura final feita em 15/12 (ver topo).

## Suporte — 15/12 (noite)
- [x] Respondidas Rosemeire, Larissa (cotação reversa), Ana Carvalho, Eloisa e Cida Rubio; Fernanda e Regina já estavam finalizadas
- [x] IA responde troca/devolução/defeito/rastreio mesmo com vendedora na conversa há menos de 2 h (venda continua com a vendedora)
- [x] 24 conversas da linha de suporte finalizadas com autorização do dono (6 agradecimento, 14 repetidas em outro número, 4 comentários antigos)

## Disparo — arquivo de destinatários antigos (item 4)
- [x] Fase 1 (16/12): arquivo vazio criado, classificação/relatórios/telas/rotinas lendo principal + arquivo, provas sem diferença
- [ ] Fase 2: mover linhas não pendentes de disparos encerrados há mais de 90 dias — espera o Matthews publicar as telas e o pedido para rodar; antes, decidir as linhas com código de rastreio

## Cadastro da live — Etapa 2: tela sem produtos (16/12)
- [x] Chave por evento desligada, servidor publicado, tela e testes prontos (docs/live/CADASTRO-SEM-PRODUTOS-2026-12-16.md)
- [ ] Matthews publica a tela e liga a chave na live que quiser (publicar ANTES de ligar)
- [ ] Medir em 2 lives com docs/live/sql/medir_cadastro_sem_produtos.sql
- [ ] Decisão do dono em aberto: a resposta da confirmação continua mandando o link do carrinho?


## Ofertas por tamanho — decisões de 16/12
- [x] Movimentação interna não conta como chegada nem reinicia o relógio (63 provas; docs/campanhas/FOTOGRAFIA-DIARIA-2026-12-16.md)
- [x] Fotografia diária criada e agendada para 03:48 de Brasília (tentativas extras 04:48 e 05:48)
- [ ] Conferir a primeira foto na manhã de 17/12 (consulta no registro) e o efeito nas 19 variações que tinham o relógio reiniciado
- [x] Campo "número que calça": origem e data na ficha, chave por evento desligada, pergunta opcional no cadastro (docs/live/NUMERO-QUE-CALCA-2026-12-16.md)
- [ ] Matthews publica a tela e liga "Perguntar o número que calça" no evento que quiser
- [x] Estimativa pelas compras gravada em 16/12 com a regra do Matthews: 4.978 fichas (1 par 3.305; mais comprado 1.376; desempate 297); desfazer em docs/live/backup/numero_que_calca_estimativa_DESFAZER.sql
- [ ] Matthews decide: 277 fichas com empate na mesma compra ficam sem número ou recebem algum critério; e se quer a atualização semanal da estimativa (não agendada)

# Totais dos estornos na Expedição (26/12)
- [x] Total em aberto e realizados no período calculados no servidor sem limite de página.
- [x] Dez testes SQL/tela aprovados (1001 registros), navegador com período e falha simulada, revisão limpa; serviço de leitura implantado. Frontend não publicado; nenhuma operação financeira real.
