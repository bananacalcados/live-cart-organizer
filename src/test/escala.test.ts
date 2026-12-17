import { describe, expect, it } from 'vitest';
import { cellKind, lojaFechada, mondayOf, isoDow, primeiraData, tipoTrabalho, type EscalaFuncionario, type EscalaTurno } from '@/lib/escala';

const P = 'perola', C = 'centro';
const f = (funcoes: EscalaFuncionario['funcoes']): EscalaFuncionario => ({ id: 'f', nome: 'X', loja_principal_id: P, lojas_permitidas: [P, C], horas_semanais_max: 40, max_dias_semana: 5, funcoes, disponibilidade_flexivel: false, tem_login: false });
const t = (o: Partial<EscalaTurno>): EscalaTurno => ({ funcionario_id: 'f', data: '2026-12-07', trabalha: true, tipo: 'base', fonte: 'base', loja_id: P, entrada: '09:00', saida: '18:00', almoco_min: 60, almoco_inicio: null, liquido_min: 480, base_min: 480, ...o });

describe('escala: semana e cor da célula', () => {
  it('semana começa na segunda', () => { expect(mondayOf('2026-12-13')).toBe('2026-12-07'); expect(isoDow('2026-12-13')).toBe(7); });
  it('cobertura em outra loja, live, hora extra e ausências', () => {
    const live = new Set([1, 3]);
    expect(cellKind(t({ loja_id: C, tipo: 'cobertura' }), f(['salao']), live)).toBe('cobertura');
    expect(cellKind(t({}), f(['live_apresentadora']), live)).toBe('live');
    expect(cellKind(t({ data: '2026-12-08' }), f(['live_apresentadora']), live)).toBe('trabalho');
    expect(cellKind(t({ tipo: 'hora_extra' }), f(['salao']), live)).toBe('hora_extra');
    expect(cellKind(t({ tipo: 'ferias', trabalha: false }), f(['salao']), live)).toBe('ferias');
    expect(cellKind(t({ tipo: 'folga', trabalha: false }), f(['salao']), live)).toBe('folga');
  });
  it('opção Trabalho: folga na base vira troca de folga; dia de trabalho vira ajuste', () => {
    expect(tipoTrabalho(undefined)).toBe('troca_folga');
    expect(tipoTrabalho(t({ base_min: 0, trabalha: false, tipo: 'folga' }))).toBe('troca_folga');
    expect(tipoTrabalho(t({ base_min: 480 }))).toBe('cobertura');
  });
  it('horário fixo semanal começa na primeira data daquele dia da semana, inclusive domingo', () => {
    expect(primeiraData('2026-12-20', 7)).toBe('2026-12-20');
    expect(primeiraData('2026-12-21', 7)).toBe('2026-12-27');
    expect(primeiraData('2026-12-24', 1)).toBe('2026-12-28');
  });
  it('loja fechada vale para a loja do registro ou para todas', () => {
    const dias = [{ data: '2026-12-25', loja_id: null, titulo: 'Natal', loja_fechada: true }, { data: '2026-12-30', loja_id: C, titulo: 'Centro', loja_fechada: true },
      { data: '2026-12-04', loja_id: null, titulo: 'Lançamento', loja_fechada: false }];
    expect(lojaFechada(dias, '2026-12-25', P)).toBe(true);
    expect(lojaFechada(dias, '2026-12-30', C)).toBe(true);
    expect(lojaFechada(dias, '2026-12-30', P)).toBe(false);
    expect(lojaFechada(dias, '2026-12-04', P)).toBe(false);
  });
});
