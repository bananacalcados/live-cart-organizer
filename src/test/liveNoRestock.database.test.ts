import { execFileSync } from 'node:child_process';
import { beforeAll, describe, expect, it } from 'vitest';

// Produtos "sem reposição" da live: a SQL da migração roda em PostgreSQL descartável, nunca na produção.
describe('Live: produto sem reposição só entra em carrinho com par', () => {
  let r: Record<string, string> = {};
  beforeAll(() => {
    const out = execFileSync('bash', ['src/test/runLiveShownReappear.sh', 'liveNoRestock.database.sql'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120_000 });
    const line = out.split('\n').find((l) => l.trim().startsWith('RESULT_JSON:'));
    if (!line) throw new Error('simulação SQL sem resultado');
    r = JSON.parse(line.trim().slice('RESULT_JSON:'.length));
  }, 120_000);

  it('produto normal continua vendendo além do estoque', () => { expect(r.normal_sem_estoque).toBe('ok'); });
  it('com 1 par, vários carrinhos para clientes diferentes: carrinho não reserva', () => {
    expect([r.carrinho_a, r.carrinho_b, r.carrinho_c]).toEqual(['ok', 'ok', 'ok']);
  });
  it('sem par daquele número: barrado ao criar, ao adicionar item e ao aumentar a quantidade', () => {
    expect(r.sem_par).toContain('LNR01'); expect(r.adicionar_item).toContain('/0/1');
    expect(r.qtd_maior).toContain('/1/2'); expect(r.aumentar_qtd).toContain('/1/2'); expect(r.novo_apos_zerar).toContain('/0/1');
  });
  it('reconhece o item pelo SKU e pela variação do ERP', () => {
    expect(r.por_sku).toContain('LNR01'); expect(r.por_erp).toContain('LNR01'); expect(r.erp_com_par).toBe('ok');
  });
  it('exceção confirmada entra e o servidor registra quem e quando', () => {
    expect(r.excecao).toBe('ok'); expect(r.excecao_carimbo).toBe('00000000-0000-0000-0000-0000000000aa|Ana Souza|true');
  });
  it('item que já estava no carrinho não trava outras alterações nem a remoção', () => {
    expect([r.outra_coluna, r.regravar_igual, r.item_antigo_fica, r.remover_item]).toEqual(['ok', 'ok', 'ok', 'ok']);
  });
  it('várias linhas do mesmo par somam: não passa de quantos pares existem', () => {
    expect(r.duas_linhas).toBe('ok'); expect(r.terceira_linha).toContain('/2/3'); expect(r.tres_de_uma_vez).toContain('/2/3');
  });
  it('exceção antiga não libera aumento depois, e só a equipe logada abre exceção', () => {
    expect(r.aumento_apos_excecao).toContain('LNR01'); expect(r.excecao_sem_login).toContain('LNR01'); expect(r.excecao_nao_equipe).toContain('LNR01');
    expect(r.outra_alteracao_mantem).toBe('ok'); expect(r.excecao_intacta).toBe('00000000-0000-0000-0000-0000000000aa|1');
    expect(r.nova_excecao).toBe('ok'); expect(r.nova_excecao_carimbo).toBe('00000000-0000-0000-0000-0000000000bb|Bia|2');
  });
  it('carrinho cancelado que volta para etapa aberta é conferido como novo', () => {
    expect(r.reabrir_sem_par).toContain('/0/1'); expect(r.reabrir_ficou).toBe('cancelled'); expect(r.cancelado_continua).toBe('ok');
    expect([r.reabrir_com_par, r.reabrir_pago]).toEqual(['ok', 'ok']);
    expect(r.reabrir_com_excecao_nova).toBe('ok'); expect(r.reabrir_carimbo).toBe('Ana Souza|true|awaiting_payment');
  });
  it('exceção já gravada continua valendo na volta de cancelado; marcada por quem não é da equipe, não', () => {
    expect(r.reabrir_excecao_antiga).toBe('ok'); expect(r.reabrir_excecao_intacta).toBe('00000000-0000-0000-0000-0000000000bb|c2|awaiting_payment');
    expect(r.reabrir_excecao_sem_login).toContain('LNR01');
  });
  it('mesmo par em linhas de formatos diferentes soma pela variação real', () => {
    expect(r.formatos_shopify_erp).toContain('/1/2'); expect(r.formatos_shopify_sku).toContain('/1/2');
    expect(r.formato_unico).toBe('ok'); expect(r.segunda_linha_outro_formato).toContain('/1/2'); expect(r.segunda_linha_com_excecao).toBe('ok');
  });
  it('a mesma confirmação reenviada não libera aumento, e a exceção leva o nome do perfil', () => {
    expect(r.excecao_id).toBe('ok'); expect(r.copia_local).toContain('/0/2'); expect(r.outra_confirmacao).toBe('ok');
    expect(r.nome_do_perfil).toBe('Ana Souza|00000000-0000-0000-0000-0000000000aa');
  });
  it('pedido pago, live sem produto marcado e pedido fora de live não são conferidos', () => {
    expect([r.pago, r.outra_live, r.sem_live]).toEqual(['ok', 'ok', 'ok']);
  });
  it('a conta de pares do painel segue igual e a função interna não é exposta', () => {
    expect(r.painel).toBe('NM:36=0 SR:36=0,37=0,38=2,39=1');
    expect([r.interna_auth, r.interna_anon, r.painel_anon, r.painel_auth]).toEqual(['false', 'false', 'false', 'true']);
  });
  it('fase 2: a conta enxerga o par pago antes de virar venda, sem contar duas vezes, e a trava usa a mesma conta', () => {
    expect([r.off_paga, r.off_sem_aviso]).toEqual(['ok', 'null|true']);
    expect(r.conta_pago_sem_venda).toBe('0'); expect(r.trava_no_intervalo).toContain('/0/1');
    expect([r.antes_da_venda, r.depois_da_venda]).toEqual(['1', '1']);
    expect([r.pago_43, r.cancelado_devolve]).toEqual(['0', '1']);
    expect([r.entrega_liberada, r.entrega_com_venda_a_pagar]).toEqual(['0', '0']);
    expect(r.unido_e_site).toBe('2');
  });
  it('fase 2: item com exceção pago não desconta par, não derruba os outros e não vira "pago sem par"', () => {
    expect([r.excecao_paga_antes, r.excecao_paga_depois, r.excecao_paga_nao_trava_outra]).toEqual(['1', '1|0', 'ok']);
    expect(r.excecao_paga_sem_aviso).toBe('null');
  });
  it('fase 2 em "aviso": registra o que sairia dos outros carrinhos sem tirar nada', () => {
    expect(r.aviso_ultimo_par).toBe('-|h45/1/0,j45/1/0'); expect(r.aviso_nao_remove).toBe('2|null');
    expect(r.aviso_pago_sem_par).toBe('45/1/0|j45/1/0|true');
    expect(r.dois_pares_primeiro).toBe('null'); expect(r.dois_pares_segundo).toBe('-|m46/1/0,q46/1/0,r46/1/0');
    expect(r.baixa_para_um).toBe('-|o47/2/1');
  });
  it('fase 2: todas as formas de ficar pago passam pelo mesmo ponto, uma vez só', () => {
    expect(r.pago_por_fora).toBe('46/1/0|m46/1/0,r46/1/0'); expect(r.pagar_na_entrega).toBe('46/1/0|m46/1/0'); expect(r.criado_pago).toBe('46/1/0|m46/1/0');
    expect(r.ja_pago_nao_repete).toBe('null'); expect(r.sem_marcado).toBe('null|null');
  });
  it('fase 2: erro na regra nunca bloqueia o pagamento, e desligar a chave para na hora', () => {
    expect([r.erro_nao_bloqueia, r.erro_anotado]).toEqual(['ok', 'true|true']);
    expect(r.desligar_para).toBe('null|true'); expect(r.gatilho_nao_exposto).toBe('false|false');
  });
  it('padrão invertido: produto novo e evento novo nascem "sem reposição", sem mexer nos que já existiam', () => {
    expect(r.novo_nasce_true).toBe('true'); expect(r.evento_novo_todo_true).toBe('true|3'); expect(r.antigas_intactas).toBe('NM=false,SR=true');
    expect(r.novo_sem_par).toContain('/0/1'); expect(r.novo_com_par).toBe('ok');
  });
  it('desligar a chave em um produto persiste e libera só ele', () => {
    expect([r.desligar_persiste, r.desligado_vende_sem_par, r.salvo_desligado_e_mostrado]).toEqual(['false', 'ok', 'ok']);
  });
  it('produto mostrado sem linha salva segue a regra nova no servidor', () => {
    expect(r.mostrado_sem_linha_sem_par).toContain('LNR01'); expect(r.so_mostrado_trava).toContain('LNR01');
    expect([r.mostrado_sem_linha_com_par, r.mostrado_sem_linha_excecao]).toEqual(['ok', 'ok']);
  });
  it('live antiga, produto removido da lista e produto fora da live ficam como estavam', () => {
    expect([r.mostrado_antes_da_mudanca, r.removido_da_lista, r.fora_da_live]).toEqual(['ok', 'ok', 'ok']);
    expect(r.painel_sem_mostrados).toBe('NV'); expect(r.regra_nao_exposta).toBe('false|false');
  });
});
