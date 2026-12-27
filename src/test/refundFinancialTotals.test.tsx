import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { execFileSync } from 'node:child_process';
const list = vi.hoisted(() => vi.fn());
vi.mock('@/lib/refunds', () => ({ refundApi: { listScope: list } }));
vi.mock('@/components/refunds/RefundRowCard', () => ({ RefundRowCard: () => null }));
vi.mock('@/components/refunds/RefundDecisionButtons', () => ({ RefundDecisionButtons: () => null }));
vi.mock('@/components/refunds/RefundRequestDialog', () => ({ RefundRequestDialog: () => null }));
vi.mock('@/components/refunds/RefundFiscalPendingPanel', () => ({ RefundFiscalPendingPanel: () => null }));
import { ExpRefundsPanel } from '@/components/pos/expedition/ExpRefundsPanel';
afterEach(() => { cleanup(); list.mockReset(); });
it('soma no banco todas as páginas, datas e estados sem duplicar falhas refeitas', () => {
 const out = execFileSync('bash',['src/test/runLiveShownReappear.sh','refundFinancialTotals.database.sql'], {encoding:'utf8',timeout:120000});
 expect(out).toContain('1001 registros e permissões passaram');
},120000);
it('mantém quatro chamadas e usa totais do servidor, não as linhas da página', async () => {
 list.mockImplementation(async (p) => ({rows:[],hasMore:false,isAdmin:true,...(p.include_totals ? {totals:{pending_amount:100,pending_count:1,open_amount:720,open_count:5,completed_amount:1076,completed_count:1004}}:{})}));
 render(<ExpRefundsPanel />);
 await screen.findByText('R$ 100,00');
 expect(screen.getByText('R$ 1.076,00')).toBeInTheDocument();
 expect(list).toHaveBeenCalledTimes(4);
 expect(list.mock.calls.filter(([p]) => p.include_totals)).toHaveLength(1);
 expect(list.mock.calls.find(([p]) => p.include_totals)?.[0]).toMatchObject({scope:'history',page:0,limit:50});
});
it('falha não mostra zero e permite tentar novamente', async () => {
 list.mockRejectedValueOnce(new Error('Falha de leitura'));
 list.mockResolvedValue({rows:[],hasMore:false,isAdmin:true,totals:{pending_amount:50,pending_count:1,open_amount:50,open_count:1,completed_amount:0,completed_count:0}});
 render(<ExpRefundsPanel />);
 await screen.findByText('Falha de leitura');
 expect(screen.getAllByText('Indisponível')).toHaveLength(2);
 fireEvent.click(screen.getByRole('button',{name:'Tentar novamente'}));
 await waitFor(() => expect(screen.getByText('R$ 50,00')).toBeInTheDocument());
});
