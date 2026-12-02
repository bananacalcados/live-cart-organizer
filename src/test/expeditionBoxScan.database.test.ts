import { execFileSync } from 'node:child_process';
import { beforeAll, describe, expect, it } from 'vitest';

// Bipagem obrigatória da caixa na Expedição (02/12/2026), rodando o SQL real em PostgreSQL descartável.
describe('Expedição: bipagem obrigatória da caixa', () => {
  let r: Record<string, string> = {};
  beforeAll(() => {
    const out = execFileSync('bash', ['src/test/runLiveShownReappear.sh', 'expeditionBoxScan.database.sql'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120_000 });
    const line = out.split('\n').find((l) => l.trim().startsWith('RESULT_JSON:'));
    if (!line) throw new Error('simulação SQL sem resultado');
    r = JSON.parse(line.trim().slice('RESULT_JSON:'.length));
  }, 120_000);
  it('código certo conclui, mesmo com o código antigo errado no item (casa pelo SKU)', () => {
    expect(r.codigo_certo).toBe('ok');
    expect(r.codigo_certo_conclui).toBe('passou');
  });
  it('código de outro modelo bloqueia e registra a divergência', () => {
    expect(r.outro_modelo).toBe('divergencia');
    expect(r.outro_modelo_conclui).toBe('bloqueado');
    expect(r.divergencia_registrada).toBe('1|Ana|100302-PEROLA-35');
  });
  it('pedido sem leitura não conclui nem por update direto', () => {
    expect(r.sem_leitura_update_direto).toBe('bloqueado');
    expect(r.sem_leitura_item_direto).toBe('bloqueado');
  });
  it('digitação não conta e caixa a mais não conta duas vezes', () => {
    expect(r.digitado).toBe('bloqueado');
    expect(r.repetido).toBe('repetido');
  });
  it('liberação só com papel permitido, senha e motivo', () => {
    expect(r.libera_sem_admin).toBe('bloqueado');
    expect(r.libera_senha_errada).toBe('senha_incorreta');
    expect(r.libera_sem_motivo).toBe('bloqueado');
    expect(r.libera_admin).toBe('liberado');
    expect(r.liberado_conclui).toBe('passou');
    expect(r.manager_padrao).toBe('bloqueado');
    expect(r.manager_configurado).toBe('liberado');
  });
  it('falta de estoque trava até resolver pelo botão', () => {
    expect(r.falta_trava).toBe('bloqueado');
    expect(r.falta_destrava_direto).toBe('bloqueado');
    expect(r.falta_resolvida_conclui).toBe('passou');
  });
  it('venda nova grava o código real pelo SKU', () => expect(r.barcode_origem).toBe('7893628998780'));
  it('etiqueta nova T220-41 vale no item 41; T220-37 é produto errado; EAN da variante vale', () => {
    expect(r.t220_37).toBe('divergencia');
    expect(r.t220_41).toBe('ok');
    expect(r.ean_variante).toBe('ok');
  });
  it('leitura gravada sem validação (tela antiga/celular) é validada pela variante; manual não conta', () => {
    expect(r.legado).toBe('divergencia,ok,null');
  });
  it('relatório por expedidor', () => expect(r.relatorio).toBe('Ana|1|0|1'));
});
