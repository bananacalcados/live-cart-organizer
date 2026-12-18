import { useEffect, useState } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Loader2, Printer, Copy, XCircle, Tag, CheckCircle2 } from 'lucide-react';
import { toast } from 'sonner';
import { freightCall } from '@/lib/saleFreight';
import { getCorreiosLabelFormat, saveCorreiosLabelFormat, correiosLabelUrl, CORREIOS_LABEL_FORMATS, type CorreiosLabelFormat } from '@/lib/correiosLabelFormat';
import { reserveCorreiosPrintTab, printCorreiosLabel } from '@/lib/openCorreiosLabel';
import { CorreiosPiPanel } from './CorreiosPiPanel';
import { useConfirmDialog } from '@/hooks/useConfirmDialog';
import { packageDay, packageLabel } from '@/lib/pos/salePackages';

export interface CorreiosShipment { id: string; codigo_objeto: string | null; servico_nome: string | null; status: string; error_message: string | null; combined_url?: string | null; label_url?: string | null; thermal_url?: string | null; thermal_label_url?: string | null; a4_url?: string | null; own_url?: string | null; own_a4_url?: string | null; sale_ids?: string[]; /** Pacote que já saiu: fica só para consulta. */ dispatched_at?: string | null; package_seq?: number | null }
interface Summary { ok: boolean; problems: string[]; summary: { pacote?: number; restante?: boolean; remetente?: { nome: string; cnpj: string }; servico: string; price: number; package: { peso_g: number; c: number; l: number; a: number }; nfes: { numero: string; chave: string }[]; destinatario: { nome: string; endereco: Record<string, string> } } }
interface Props { saleId: string; refreshKey?: unknown; onTracking?: (code: string) => void; printOnly?: boolean; /** Data em que o envio foi concluído: reimprimir pede confirmação. */ finishedAt?: string | null; /** Só mostra o que já existe (para cancelar a pré-postagem); nunca oferece gerar etiqueta. */ cancelOnly?: boolean; /** Pedido com aviso de atenção: confirma na tela antes de gerar ou imprimir a etiqueta. */ guard?: (action: string) => Promise<boolean>; /** Quantos pacotes deste envio já saíram (envio parcial): a etiqueta a gerar é a do pacote seguinte. */ packagesSent?: number; /** Ainda há produto deste pedido para enviar: a etiqueta de pacote que já saiu nunca é oferecida para imprimir. */ remainderPending?: boolean }
/** Confirmação síncrona (mantém o clique que abre a aba de impressão). */
export function reprintWarning(finishedAt?: string | null) {
  const day = finishedAt ? new Date(finishedAt).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', timeZone: 'America/Sao_Paulo' }) : null;
  return `Este envio já foi concluído${day ? ` em ${day}` : ''}.\n\nReimprima só se a etiqueta se perdeu ou estragou. Etiqueta repetida em outra caixa vira envio em dobro.`;
}
/** Confirmação síncrona (mantém o clique que abre a aba de impressão). */
export function confirmReprintOfFinishedShipment(finishedAt?: string | null) {
  return window.confirm(`${reprintWarning(finishedAt)}\n\nImprimir mesmo assim?`);
}
const STATUS: Record<string, string> = { criada: 'Pré-postagem criada', rotulo_emitido: 'Etiqueta emitida', postada: 'Postada' };

export function ExpCorreiosShipmentPanel({ saleId, refreshKey, onTracking, printOnly, finishedAt, cancelOnly, packagesSent = 0, remainderPending = false, guard }: Props) {
  const [shipment, setShipment] = useState<CorreiosShipment | null>(null);
  // Etiquetas de pacotes que já saíram: só consulta, sem reimprimir nem cancelar.
  const [sent, setSent] = useState<CorreiosShipment[]>([]);
  const { confirm, dialog: confirmDialog } = useConfirmDialog();
  const [printFormat, setPrintFormat] = useState(getCorreiosLabelFormat);
  const [correiosSelected, setCorreiosSelected] = useState(false);
  const [preview, setPreview] = useState<Summary | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [reason, setReason] = useState(''), [cancelOpen, setCancelOpen] = useState(false);

  useEffect(() => {
    let alive = true;
    setPreview(null); setError('');
    Promise.all([
      supabase.from('correios_shipments').select('id,codigo_objeto,servico_nome,status,error_message,sale_ids,dispatched_at,package_seq').contains('sale_ids', [saleId]).not('status', 'in', '(cancelada,erro)').order('created_at', { ascending: false }).limit(6),
      supabase.from('sale_freight_quotes').select('selected_option').contains('sale_ids', [saleId]).order('quoted_at', { ascending: false }).order('id', { ascending: false }).limit(1).maybeSingle(),
    ]).then(([s, q]) => {
      if (!alive) return;
      const list = ((s.data || []) as unknown as CorreiosShipment[]);
      // A etiqueta em uso é a que ainda não saiu; no envio já concluído (reimpressão), a mais recente.
      const current = list.find((row) => !row.dispatched_at) || (printOnly && !remainderPending ? list[0] : null) || null;
      setShipment(current);
      setSent(list.filter((row) => row.dispatched_at && row.id !== current?.id).sort((a, b) => (a.package_seq || 0) - (b.package_seq || 0)));
      setCorreiosSelected((q.data?.selected_option as any)?.source === 'correios');
    });
    return () => { alive = false; };
  }, [saleId, refreshKey, remainderPending]);

  const run = async <T,>(fn: () => Promise<T>) => { if (busy) return; setBusy(true); setError(''); try { return await fn(); } catch (e) { setError(e instanceof Error ? e.message : 'Falha'); } finally { setBusy(false); } };
  const apply = (s: CorreiosShipment) => { setShipment(s); if (s.codigo_objeto) onTracking?.(s.codigo_objeto); if (s.error_message) setError(s.error_message); };
  const [onlyNfe, setOnlyNfe] = useState<string | null>(null);
  const openPreview = (only: string | null = null) => run(async () => { if (guard && !(await guard('gerar a etiqueta deste envio'))) return; setOnlyNfe(only); setPreview(await freightCall<Summary>('correios-shipment', { action: 'create', sale_id: saleId, dry_run: true, ...(only ? { only_nfe_chave: only } : {}) })); });
  const create = () => run(async () => { const r = await freightCall<{ shipment: CorreiosShipment }>('correios-shipment', { action: 'create', sale_id: saleId, ...(onlyNfe ? { only_nfe_chave: onlyNfe } : {}) }); setPreview(null); apply(r.shipment); if (r.shipment.codigo_objeto) toast.success('Etiqueta Correios gerada'); });
  const open = (format: CorreiosLabelFormat) => run(async () => {
    if (!shipment) return;
    // O clique em "Imprimir mesmo assim" é o gesto que abre a aba de impressão.
    if (printOnly && !(await confirm(reprintWarning(finishedAt), 'Imprimir mesmo assim'))) return;
    // O clique em "Continuar" do aviso é o gesto que abre a aba de impressão.
    if (guard && !(await guard('imprimir a etiqueta deste envio'))) return;
    const tab = reserveCorreiosPrintTab();
    try {
      setPrintFormat(format); saveCorreiosLabelFormat(format);
      const r = await freightCall<{ shipment: CorreiosShipment }>('correios-shipment', { action: 'label', shipment_id: shipment.id, format });
      apply(r.shipment);
      const url = correiosLabelUrl(r.shipment, format);
      if (!url) throw new Error('PDF ainda não disponível');
      await printCorreiosLabel(tab, url);
    } catch (e) { tab.close(); throw e; }
  });
  const cancel = () => run(async () => { if (!shipment) return; const r = await freightCall<{ shipment: CorreiosShipment }>('correios-shipment', { action: 'cancel', shipment_id: shipment.id, reason }); setShipment(null); onTracking?.(''); setCancelOpen(false); setReason(''); toast.success(r.shipment.status === 'cancelada' ? 'Pré-postagem cancelada' : 'Atualizado'); });

  if (printOnly && !shipment && !sent.length) return <p className="rounded-md border border-border p-3 text-sm text-muted-foreground">Este envio não tem etiqueta Correios do contrato no sistema (mototaxi, retirada ou transportadora avulsa).</p>;
  if (!shipment && !sent.length && (cancelOnly || !correiosSelected)) return null;
  const sentCount = Math.max(packagesSent, sent.length ? Math.max(...sent.map((row) => row.package_seq || 1)) : 0);
  const currentSeq = shipment ? (shipment.package_seq || (sentCount && !shipment.dispatched_at ? sentCount + 1 : null)) : (sentCount ? sentCount + 1 : null);
  const currentLabel = currentSeq && currentSeq > 1 ? `${packageLabel(currentSeq)} — restante` : null;
  return <div className="space-y-3 rounded-md border border-border p-3">
    {confirmDialog}
    <p className="font-bold flex items-center gap-2"><Tag className="h-4 w-4" />Correios (contrato)</p>
    {printOnly && !shipment && sent.length > 0 && <p className="text-sm font-semibold">A etiqueta do que falta enviar ainda não foi gerada. Ela é gerada na Conferência da Expedição.</p>}
    {sent.map((row) => <div key={row.id} className="rounded-md border border-border bg-muted/40 p-3 text-sm" aria-label={`Etiqueta do ${packageLabel(row.package_seq || 1)}`}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-black">{packageLabel(row.package_seq || 1)}</span>
        <Badge className="bg-exp-done text-white"><CheckCircle2 className="h-3.5 w-3.5 mr-1" />Enviado{row.dispatched_at ? ` em ${packageDay(row.dispatched_at)}` : ''}</Badge>
        {row.servico_nome && <Badge variant="outline">{row.servico_nome}</Badge>}
        {row.codigo_objeto && <Button size="sm" variant="outline" onClick={() => { void navigator.clipboard.writeText(row.codigo_objeto || ''); toast.success('Código copiado'); }}><Copy className="h-3.5 w-3.5 mr-1" />{row.codigo_objeto}</Button>}
      </div>
      <p className="mt-1 text-muted-foreground">Este pacote já saiu. A etiqueta dele fica guardada só para consulta: não imprime de novo e não cancela.</p>
    </div>)}
    {currentLabel && (shipment || (correiosSelected && !printOnly)) && <p className="text-base font-black">{currentLabel}</p>}
    {currentLabel && !shipment && !correiosSelected && !cancelOnly && !printOnly && <p className="text-sm font-semibold">{currentLabel}: faça a cotação do que falta enviar (peso e medidas) e escolha os Correios para gerar a etiqueta nova.</p>}
    {error && <p role="alert" className="text-sm text-destructive break-words">{error}</p>}
    {!shipment && !preview && !cancelOnly && !printOnly && correiosSelected && <Button onClick={() => openPreview()} disabled={busy}>{busy ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : <Tag className="h-4 w-4 mr-2" />}{currentLabel ? `Gerar etiqueta do ${packageLabel(currentSeq!)}` : 'Gerar etiqueta Correios'}</Button>}
    {!shipment && preview && !preview.summary.servico && <div className="space-y-2 text-sm">
      {preview.problems.map((p) => <p key={p} role="alert" className="text-destructive break-words">{p}</p>)}
      <Button variant="outline" onClick={() => setPreview(null)} disabled={busy}>Voltar</Button>
    </div>}
    {!shipment && preview && preview.summary.servico && <div className="space-y-2 text-sm">
      <p><b>Serviço:</b> {preview.summary.servico} · {Number(preview.summary.price).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}</p>
      <p><b>Pacote:</b> {preview.summary.package.peso_g} g · {preview.summary.package.c}×{preview.summary.package.l}×{preview.summary.package.a} cm</p>
      <p><b>Destinatário:</b> {preview.summary.destinatario.nome} — {Object.values(preview.summary.destinatario.endereco).filter(Boolean).join(', ')}</p>
      <p><b>NF-e:</b> {preview.summary.nfes.length ? preview.summary.nfes.map((n) => `Nº ${n.numero}`).join(', ') : 'nenhuma encontrada'}</p>
      {preview.summary.remetente && <p><b>Remetente:</b> {preview.summary.remetente.nome} · CNPJ {preview.summary.remetente.cnpj.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5')}</p>}
      {preview.problems.map((p) => <p key={p} role="alert" className="text-destructive break-words">{p}</p>)}
      {!onlyNfe && preview.problems.some((p) => p.includes('emitentes diferentes')) && preview.summary.nfes.length > 1 && <div className="space-y-1"><p>Gerar uma etiqueta só, com apenas uma nota (a outra nota vai impressa dentro da caixa):</p><div className="flex flex-wrap gap-2">{preview.summary.nfes.map((n) => <Button key={n.chave} size="sm" variant="secondary" disabled={busy} onClick={() => openPreview(n.chave)}>Usar só a NF-e nº {n.numero}</Button>)}</div></div>}
      {onlyNfe && <p className="text-muted-foreground">Etiqueta com apenas uma nota. Coloque a outra nota impressa dentro da caixa.</p>}
      <div className="flex flex-wrap gap-2"><Button onClick={create} disabled={busy || !preview.ok}>{busy && <Loader2 className="h-4 w-4 animate-spin mr-2" />}Confirmar e gerar</Button><Button variant="outline" onClick={() => { setPreview(null); setOnlyNfe(null); }} disabled={busy}>Voltar</Button></div>
    </div>}
    {shipment && <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2"><Badge variant="secondary">{STATUS[shipment.status] || shipment.status}</Badge>{shipment.servico_nome && <Badge variant="outline">{shipment.servico_nome}</Badge>}
        {shipment.codigo_objeto && <Button size="sm" variant="outline" onClick={() => { if (!shipment.codigo_objeto) return; void navigator.clipboard.writeText(shipment.codigo_objeto); toast.success('Código copiado'); }}><Copy className="h-3.5 w-3.5 mr-1" />{shipment.codigo_objeto}</Button>}</div>
      {/* No excluir pedido o painel serve só para cancelar a postagem: sem botões de imprimir. */}
      {!cancelOnly && <>
      <p className="text-sm font-semibold">Imprimir</p>
      <div role="group" aria-label="Imprimir etiqueta Correios" className="flex flex-wrap gap-2">
        {CORREIOS_LABEL_FORMATS.map((f, i) => <Button key={f.value} variant={i === 0 ? 'default' : printFormat === f.value ? 'secondary' : 'outline'} onClick={() => open(f.value)} disabled={busy} aria-pressed={printFormat === f.value} className={`h-auto min-h-10 whitespace-normal text-left ${printFormat === f.value ? 'ring-2 ring-ring ring-offset-1' : ''}`}>{i === 0 && (busy ? <Loader2 className="h-4 w-4 animate-spin mr-2 shrink-0" /> : <Printer className="h-4 w-4 mr-2 shrink-0" />)}{f.label}</Button>)}
      </div>
      <p className="text-xs text-muted-foreground">Na impressora térmica, selecione papel 100 × 150 mm e escala 100% (tamanho real). Se a etiqueta do ERP der problema na agência, use o Rótulo oficial Correios.</p>
      </>}
      <div className="flex flex-wrap gap-2">
        {!printOnly && shipment.status !== 'postada' && !shipment.dispatched_at && <Button variant={cancelOnly ? "destructive" : "outline"} onClick={() => setCancelOpen((v) => !v)} disabled={busy}><XCircle className="h-4 w-4 mr-2" />Cancelar pré-postagem</Button>}
      </div>
      {cancelOpen && <div className="flex flex-wrap gap-2"><Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Motivo do cancelamento" className="max-w-sm" /><Button variant="destructive" onClick={cancel} disabled={busy || reason.trim().length < 3}>Confirmar cancelamento</Button></div>}
    </div>}
    {shipment?.codigo_objeto && <CorreiosPiPanel saleId={saleId} />}
  </div>;
}
