import { execFileSync } from 'node:child_process';
import { beforeAll, describe, expect, it } from 'vitest';

// Expedição (18/12/2026): envio em mais de um pacote. Roda o SQL real da migração em PostgreSQL descartável.
describe('Expedição: envio em mais de um pacote', () => {
  let r: Record<string, string> = {};
  beforeAll(() => {
    const out = execFileSync('bash', ['src/test/runLiveShownReappear.sh', 'expeditionPackages.database.sql'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120_000 });
    const line = out.split('\n').find((l) => l.trim().startsWith('RESULT_JSON:'));
    if (!line) throw new Error('simulação SQL sem resultado');
    r = JSON.parse(line.trim().slice('RESULT_JSON:'.length));
  }, 120_000);
  it('envio que sai inteiro não cria histórico de pacotes', () => {
    expect(r.envio_inteiro).toBe('passou');
    expect(r.envio_inteiro_pacotes).toBe('nenhum');
  });
  it('parcial de 2 itens: 1º pacote com o código A, registrando o produto e quem enviou', () => {
    expect(r.parcial).toBe('passou');
    expect(r.parcial_estado).toBe('aguardando|AA111111111BR|aberta');
    expect(r.parcial_pacotes).toBe('1:AA111111111BR:Sandalia:Rafaela');
  });
  it('etiqueta do restante é nova: a do 1º pacote fica guardada e só então libera outra', () => {
    expect(r.segunda_etiqueta_antes_do_parcial).toContain('bloqueado');
    expect(r.etiqueta_1_guardada).toBe('true|rotulo_emitido|1');
    expect(r.segunda_etiqueta).toBe('passou');
    expect(r.terceira_etiqueta_aberta).toContain('bloqueado');
  });
  it('concluir o restante com A é recusado; com B conclui; a venda só fica concluída depois do 2º pacote', () => {
    expect(r.restante_com_A).toContain('precisa de etiqueta nova');
    expect(r.restante_com_A_estado).toBe('conferencia|BB222222222BR|aberta');
    expect(r.restante_com_B).toBe('passou');
    expect(r.restante_estado).toBe('concluido|BB222222222BR|finalizada');
    expect(r.restante_pacotes).toBe('1:AA111111111BR:Sandalia:Rafaela / 2:BB222222222BR:Bota:Rafaela');
    expect(r.etiqueta_2_guardada).toBe('true|2');
  });
  it('rastreio dos dois pacotes: o acompanhamento segue B e o histórico de A fica no 1º pacote', () => {
    expect(r.acompanhamento).toBe('BB222222222BR|enviado|active|true|0');
    expect(r.pacote_1_rastreio).toBe('AA111111111BR|2|true');
  });
  it('grupo de 2 vendas: a que vai inteira no 2º pacote recebe só B', () => {
    expect(r.grupo_parcial_estado).toBe('aguardando|JT888031119705|aberta / aguardando|sem rastreio|aberta');
    expect(r.grupo_restante_com_A).toContain('precisa de etiqueta nova');
    expect(r.grupo_restante_com_B).toBe('passou');
    expect(r.grupo_restante_estado).toBe('concluido|JT888031119999|finalizada / concluido|JT888031119999|finalizada');
    expect(r.grupo_pacotes).toBe('1:JT888031119705:Rasteira:Rafaela / 2:JT888031119999:Scarpin:Rafaela || 2:JT888031119999:Mule:Rafaela');
  });
  it('cancelar a pré-postagem do 2º pacote não apaga o código do 1º; a do 1º não pode ser cancelada', () => {
    expect(r.cancelar_etiqueta_1).toContain('já foi enviado');
    expect(r.cancelar_etiqueta_2).toBe('AA111111111BR|1:AA111111111BR:Sandalia:Rafaela');
  });
  it('código de pacote já enviado não vai para outra cliente nem para o 3º pacote', () => {
    expect(r.codigo_do_pacote_1_em_outra).toContain('de Ana');
    expect(r.terceiro_com_codigo_do_segundo).toContain('precisa de etiqueta nova');
    expect(r.tres_pacotes).toBe('concluido|EE000000003BR|finalizada :: 1:EE000000001BR:P1:Rafaela / 2:EE000000002BR:P2:Rafaela / 3:EE000000003BR:P3:Rafaela');
  });
  it('leitura do envio traz os pacotes do agrupamento inteiro e nada para envio único', () => {
    expect(r.leitura_do_envio).toBe('1:JT888031119705,2:JT888031119999,2:JT888031119999');
    expect(r.leitura_sem_pacote).toBe('0');
  });
  it('envio de 2 pacotes reaberto volta a concluir com o próprio código, e o histórico desfeito fica registrado', () => {
    expect(r.reaberto).toBe('conferencia|BB222222222BR|aberta|nenhum|true|true|1');
    expect(r.reaberto_conclui_com_B).toBe('passou');
    expect(r.reaberto_estado).toBe('concluido|BB222222222BR|finalizada|nenhum');
  });
  it('registros de pacote não rodam fora da conclusão ou da reabertura do envio', () => {
    expect(r.registro_direto).toContain('apenas pela conclusão do envio');
    expect(r.desfazer_direto).toContain('apenas pela reabertura do envio');
  });
  it('tabela e funções fechadas para visitante; a equipe só lê', () => {
    expect(r.tabela_fechada).toBe('false|false|true');
    expect(r.funcoes_fechadas).toBe('_expedition_record_package:false:true,correios_shipment_cancel_tracking:false:false');
  });
});
