import { execFileSync } from 'node:child_process';
import { beforeAll, describe, expect, it } from 'vitest';
describe('Separação: bipe geral transacional', () => {
 let r: Record<string,string>;
 beforeAll(() => {
  const out=execFileSync('bash',['src/test/runLiveShownReappear.sh','expeditionPickingScan.database.sql'],{encoding:'utf8',timeout:120000});
  r=JSON.parse(out.split('\n').map(l=>l.trim()).find(l=>l.startsWith('RESULT_JSON:'))!.slice(12));
 },120000);
 it('um bipe é um par e mostra dois restantes',()=>expect(r.um_bipe).toBe('1:2'));
 it('repetir a mesma tentativa não duplica o par',()=>expect(r.retry).toBe('true:1'));
 it('dois bipes e Só tenho estes levam 2 à Conferência e 1 a Aguardando',()=>expect([r.dois_bipes,r.dois_e_falta_um]).toEqual(['2:1','2:1:0']));
 it('três bipes completam três pares, sem exceder a quantidade',()=>expect([r.tres_bipes,r.excesso]).toEqual(['3:0:conferencia','not_found']));
 it('não substitui a leitura obrigatória na Conferência',()=>expect([r.nao_valida_conferencia,r.sem_caixa_nao_conclui]).toEqual(['0','bloqueado']));
 it('não aceita outro código nem falta antes de bipar',()=>expect([r.codigo_errado,r.falta_sem_bipe]).toEqual(['not_found','recusado']));
 it('aceita etiqueta nova e distribui entre pedidos na ordem da fila',()=>expect([r.etiqueta_nova,r.varios_pedidos]).toEqual(['ok','2:1']));
 it('recusa sem login e não concede execução anônima',()=>expect([r.sem_login,r.anon]).toEqual(['recusado','false']));
});
