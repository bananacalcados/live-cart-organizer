import { execFileSync } from 'node:child_process';
import { beforeAll, describe, expect, it } from 'vitest';

// Aviso de envio separado e unificação automática: a SQL da migração roda em PostgreSQL descartável, nunca na produção.
describe('Expedição: pedidos da mesma cliente', () => {
  let r: Record<string, string> = {};
  beforeAll(() => {
    const out = execFileSync('bash', ['src/test/runLiveShownReappear.sh', 'expeditionSameCustomer.database.sql'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120_000 });
    const line = out.split('\n').find((l) => l.trim().startsWith('RESULT_JSON:'));
    if (!line) throw new Error('simulação SQL sem resultado');
    r = JSON.parse(line.trim().slice('RESULT_JSON:'.length));
  }, 120_000);

  it('ao concluir, lista os outros pedidos abertos da cliente (cadastro, telefone ou CPF), com pares e se é o mesmo endereço', () => {
    expect(r.aviso_ids).toBe('m2,m3,o1,o2');
    expect(r.aviso_pares_m2).toBe('2');
    expect(r.aviso_mesmo_endereco).toBe('true,true,false,true');
    expect(r.aviso_vizinha).toBe('0');
  });
  it('ao entrar na Preparação une só mesma cliente, mesma live e mesmo endereço; quem entra depois se junta', () => {
    expect([r.uniu, r.uniu_so_dois, r.repetir_nao_regrava]).toEqual(['2:m1,m2', '2', '0']);
    expect(r.terceiro_entra).toBe('1:true');
    expect(r.aviso_apos_unir).toBe('2');
    expect(r.registro_uniao).toBe('2');
  });
  it('desfazer fica registrado e o sistema não une de novo sozinho', () => {
    expect([r.desfez, r.nao_une_de_novo, r.desfazer_sem_grupo]).toEqual(['3:0:3', '0', '0']);
  });
  it('retirada na mesma loja une; envio com pacote despachado, sem CEP ou sem telefone válido nunca une sozinho', () => {
    expect([r.retirada_une, r.com_pacote_nao_une, r.sem_cep_nao_une, r.telefone_vazio]).toEqual(['2', '0', '0', '0']);
  });
  it('não une com pedido que já saiu da Preparação, retirada em outra loja nem grupo que já despachou pacote', () => {
    expect([r.outra_etapa_nao_une, r.retirada_lojas_diferentes, r.grupo_com_pacote_nao_une]).toEqual(['0', '0', '0:sem_grupo']);
  });
  it('sem login é recusado e nada fica aberto ao público', () => {
    expect([r.sem_login, r.fechadas]).toEqual(['recusado', 'false,false,false,false']);
  });
});
