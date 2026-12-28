import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Ban, Loader2, ShieldCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { supabase } from '@/integrations/supabase/client';
import { usePurchaseBan, PURCHASE_BAN_CHANGED, type BanIdentity, type PurchaseBan } from '@/hooks/usePurchaseBan';
import { toast } from 'sonner';
import { PurchaseBanOpenWork } from './PurchaseBanOpenWork';

const CATEGORIES = [['fraude', 'Golpe/fraude'], ['chargeback', 'Chargeback'], ['cancelamentos', 'Cancelamentos repetidos'], ['agressao', 'Ofensa/agressão'], ['nunca_compra', 'Nunca compra / sem retorno'], ['outro', 'Outro']] as const;
const LABELS: Record<string, string> = { phone: 'Telefone (8 finais)', cpf: 'CPF', email: 'E-mail', instagram: 'Instagram', instagram_id: 'ID Instagram', legacy_id: 'Cadastro live', unified_id: 'Pessoa', pos_customer_id: 'Cadastro PDV' };

export function PurchaseBanBadge({ ban }: { ban?: PurchaseBan | null }) {
  return ban ? <Badge variant="destructive" className="shrink-0 gap-1 text-[10px]"><Ban className="h-3 w-3"/>BANIDO</Badge> : null;
}
export function PurchaseBanBanner({ ban }: { ban?: PurchaseBan | null }) {
  return ban ? <div role="alert" className="shrink-0 border-b border-destructive bg-destructive px-3 py-2 text-destructive-foreground">
    <p className="text-xs font-bold">CLIENTE BANIDO DE COMPRAS — não vender.</p>
    <p className="break-words text-xs">Motivo: {ban.reason} · {ban.banned_by_name} em {new Date(ban.banned_at).toLocaleDateString('pt-BR')}</p>
  </div> : null;
}
export function PurchaseBanWatermark({ active }: { active: boolean }) {
  return active ? <div aria-hidden="true" className="purchase-ban-watermark">{Array.from({ length: 24 }, (_, i) => <span key={i}>BANIDO</span>)}</div> : null;
}

/** Purchase-only ban: never calls messaging providers or native WhatsApp blocking. */
export function PurchaseBanControls({ identity, defaultCategory = 'fraude' }: { identity: BanIdentity; defaultCategory?: string }) {
  const status = usePurchaseBan(identity);
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const [category, setCategory] = useState(defaultCategory);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [identifiers, setIdentifiers] = useState<{ kind: string; value: string }[]>([]);
  const [ready, setReady] = useState(false);
  const show = async () => {
    setOpen(true); setReady(false); setReason(''); setCategory(defaultCategory); setBusy(true);
    try {
      const { data, error } = await supabase.rpc('customer_purchase_ban_preview', { p_identity: identity });
      if (error) throw error;
      setIdentifiers((data as unknown as { identifiers: { kind: string; value: string }[] }).identifiers);
      setReady(true);
    } catch (e) { toast.error(e instanceof Error ? e.message : 'Não consegui conferir os identificadores.'); }
    finally { setBusy(false); }
  };
  const save = async () => {
    if (!ready || busy || reason.trim().length < 3) return;
    setBusy(true);
    try {
      const result = status.ban
        ? await supabase.rpc('customer_purchase_ban_unset', { p_ban_id: status.ban.id, p_reason: reason.trim() })
        : await supabase.rpc('customer_purchase_ban_set', { p_identity: identity, p_category: category, p_reason: `${CATEGORIES.find(c => c[0] === category)?.[1]}: ${reason.trim()}` });
      if (result.error) throw result.error;
      await client.invalidateQueries({ queryKey: ['purchase-ban'], refetchType: 'active' });
      window.dispatchEvent(new Event(PURCHASE_BAN_CHANGED));
      setOpen(false);
      toast.success(status.ban ? 'Desbanimento registrado.' : 'Compras bloqueadas em todos os identificadores encontrados. Pedidos abertos não foram cancelados.');
    } catch (e) { toast.error(e instanceof Error ? e.message : 'Não consegui registrar o banimento.'); }
    finally { setBusy(false); }
  };
  return <>
    {status.ban && <PurchaseBanOpenWork banId={status.ban.id}/>}
    <Button type="button" variant={status.ban ? 'outline' : 'destructive'} size="sm" disabled={status.isLoading || status.isError || (Boolean(status.ban) && !status.canUnban)} onClick={() => void show()} className="gap-1 whitespace-normal" title={status.ban && !status.canUnban ? 'Somente administrador pode desbanir' : undefined}>
      {status.ban ? <ShieldCheck className="h-4 w-4"/> : <Ban className="h-4 w-4"/>}{status.ban ? 'Desbanir de compras' : 'Banir de compras'}
    </Button>
    <Dialog open={open} onOpenChange={value => { if (!busy) setOpen(value); }}><DialogContent className="max-h-[85dvh] overflow-y-auto">
      <DialogHeader><DialogTitle>{status.ban ? 'Desbanir de compras' : 'Banir de compras'}</DialogTitle><DialogDescription>O pós-venda continua disponível. Pedidos abertos não serão cancelados e nenhuma mensagem será enviada.</DialogDescription></DialogHeader>
      {busy && !ready ? <Loader2 className="h-5 w-5 animate-spin"/> : <ul className="max-h-48 space-y-1 overflow-y-auto text-xs">{identifiers.map(i => <li key={`${i.kind}:${i.value}`} className="break-all"><strong>{LABELS[i.kind] || i.kind}:</strong> {i.value}</li>)}</ul>}
      {!status.ban && <Select value={category} onValueChange={setCategory}><SelectTrigger aria-label="Motivo do banimento"><SelectValue/></SelectTrigger><SelectContent>{CATEGORIES.map(c => <SelectItem key={c[0]} value={c[0]}>{c[1]}</SelectItem>)}</SelectContent></Select>}
      <Textarea aria-label="Detalhes do motivo obrigatório" placeholder="Motivo obrigatório — descreva o ocorrido" value={reason} maxLength={900} onChange={e => setReason(e.target.value)}/>
      <DialogFooter><Button variant="outline" disabled={busy} onClick={() => setOpen(false)}>Cancelar</Button><Button variant="destructive" disabled={!ready || busy || reason.trim().length < 3} onClick={() => void save()}>{busy && <Loader2 className="mr-1 h-4 w-4 animate-spin"/>}Confirmar {status.ban ? 'desbanimento' : 'banimento'}</Button></DialogFooter>
    </DialogContent></Dialog>
  </>;
}