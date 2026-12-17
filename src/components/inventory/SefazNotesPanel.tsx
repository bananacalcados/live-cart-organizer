import { useEffect, useMemo, useState } from "react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { AlertTriangle, Download, FileArchive, FileText, History, Loader2, MoreHorizontal, PackagePlus, RefreshCw, Search } from "lucide-react";
import { toast } from "sonner";
import {
  canLaunch, MANIFEST_LABEL, manifestOptions, manifestReasonError, nextSearchAllowedAt, stockSituation,
  type ManifestKind, type SefazNote,
} from "@/lib/fiscal/sefazNotes";

export const SEFAZ_NOTES_KEY = "sefaz-notes";
const PAGE = 50;

type Company = { id: string; nome: string | null; cnpj: string | null; total_notas: number; last_sync_at: string | null; next_allowed_at: string | null; last_error: string | null };
type ListResult = { total: number; rows: SefazNote[]; companies: Company[]; is_admin: boolean };

const BRL = (v: number | null) => v == null ? "—" : Number(v).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const day = (v: string | null) => v ? new Date(v).toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" }) : "—";
const dayTime = (v: string | null) => v ? new Date(v).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "short" }) : "—";
const cnpjMask = (v: string | null) => { const d = (v || "").replace(/\D/g, ""); return d.length === 14 ? d.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, "$1.$2.$3/$4-$5") : (v || "—"); };

const MANIFEST_TEXT: Record<ManifestKind, { label: string; help: string }> = {
  confirmacao: { label: "Confirmar operação", help: "Confirma à SEFAZ que a mercadoria foi recebida e a operação aconteceu." },
  desconhecimento: { label: "Desconheço esta nota", help: "Informa à SEFAZ que a empresa não reconhece esta nota emitida contra o CNPJ dela." },
  nao_realizada: { label: "Operação não realizada", help: "Informa à SEFAZ que a compra existiu, mas a operação não se concretizou (ex.: mercadoria não recebida)." },
};
const EVENT_LABEL: Record<string, string> = {
  estoque_lancado: "Lançada no estoque", estoque_desfeito: "Lançamento desfeito (nota de compra removida)",
  ciencia: "Ciência da operação", confirmacao: "Confirmação da operação", desconhecimento: "Desconhecimento da operação", nao_realizada: "Operação não realizada",
};

async function callNotas(body: Record<string, unknown>) {
  const { data, error } = await supabase.functions.invoke("nfe-puxar-destinadas", { body });
  if (error) throw new Error(error.message);
  return data as any;
}
function saveFile(url: string, filename: string) {
  const a = document.createElement("a");
  a.href = url; a.download = filename; a.rel = "noopener";
  document.body.appendChild(a); a.click(); a.remove();
}

export function SefazNotesPanel({ onLaunch }: { onLaunch: (xml: string) => void }) {
  const queryClient = useQueryClient();
  const [companyId, setCompanyId] = useState("todas");
  const [estoque, setEstoque] = useState("nao_lancado");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
  const [zipProgress, setZipProgress] = useState<string | null>(null);
  const [manifest, setManifest] = useState<{ note: SefazNote; kind: ManifestKind } | null>(null);
  const [reason, setReason] = useState("");
  const [sending, setSending] = useState(false);
  const [historyNote, setHistoryNote] = useState<SefazNote | null>(null);
  const [now, setNow] = useState(() => new Date());

  useEffect(() => { const t = setTimeout(() => { setSearch(searchInput.trim()); setPage(0); }, 400); return () => clearTimeout(t); }, [searchInput]);
  // Só para liberar o botão "Buscar agora" quando o intervalo mínimo vence; não consulta nada.
  useEffect(() => { const t = setInterval(() => { if (!document.hidden) setNow(new Date()); }, 30000); return () => clearInterval(t); }, []);

  const filters = { companyId, estoque, from, to, search, page };
  const list = useQuery({
    queryKey: [SEFAZ_NOTES_KEY, filters],
    placeholderData: keepPreviousData,
    queryFn: async (): Promise<ListResult> => {
      const { data, error } = await supabase.rpc("nfe_received_list", {
        p_company_id: companyId === "todas" ? undefined : companyId, p_estoque: estoque,
        p_from: from || undefined, p_to: to || undefined, p_search: search || undefined,
        p_limit: PAGE, p_offset: page * PAGE,
      } as any);
      if (error) throw new Error(error.message);
      return data as unknown as ListResult;
    },
  });
  const history = useQuery({
    queryKey: [SEFAZ_NOTES_KEY, "history", historyNote?.id],
    enabled: !!historyNote,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("nfe_received_history", { p_id: historyNote!.id } as any);
      if (error) throw new Error(error.message);
      return data as any;
    },
  });

  const companies = useMemo(() => list.data?.companies ?? [], [list.data]);
  const rows = list.data?.rows ?? [];
  const total = list.data?.total ?? 0;
  const isAdmin = !!list.data?.is_admin;
  const companyName = useMemo(() => new Map(companies.map((c) => [c.id, c.nome || cnpjMask(c.cnpj)])), [companies]);
  const semNotas = companies.filter((c) => !c.total_notas);
  const blockedUntil = nextSearchAllowedAt(companies, now);
  const lastSync = companies.map((c) => c.last_sync_at).filter(Boolean).sort().pop() as string | undefined;
  const refresh = () => queryClient.invalidateQueries({ queryKey: [SEFAZ_NOTES_KEY] });
  const setFilter = (fn: () => void) => { fn(); setPage(0); };

  const searchNow = async () => {
    setBusy("buscar");
    try {
      const data = await callNotas({ action: "sync" });
      const results: any[] = data?.results || [];
      const failed = results.find((r) => !r.ok && r.error !== "aguardar_janela");
      if (failed) toast.error(`A busca falhou: ${failed.error}`);
      else if (results.length && results.every((r) => r.error === "aguardar_janela")) toast.info("A última busca foi há poucos minutos. Tente de novo daqui a pouco.");
      else toast.success(`Busca concluída: ${results.reduce((a, r) => a + (r.novas || 0), 0)} nota(s) nova(s).`);
    } catch (e) { toast.error(`A busca falhou: ${(e as Error).message}`); }
    setBusy(null);
    refresh();
  };

  const fileUrl = async (note: SefazNote, kind: "xml" | "danfe") => {
    const data = await callNotas({ action: "file", nfe_received_id: note.id, kind });
    if (!data?.ok) throw new Error(data?.error || "Arquivo indisponível");
    return data as { url: string; filename: string };
  };
  const download = async (note: SefazNote, kind: "xml" | "danfe") => {
    setBusy(`${kind}:${note.id}`);
    try { const f = await fileUrl(note, kind); saveFile(f.url, f.filename); }
    catch (e) { toast.error((e as Error).message); }
    setBusy(null);
  };
  const launch = async (note: SefazNote) => {
    if (!canLaunch(note)) return;
    if (stockSituation(note) === "conferir" && !window.confirm("O Brasil NFe não confirmou que esta nota continua autorizada. Confira com o fornecedor se ela não foi cancelada. Lançar mesmo assim?")) return;
    setBusy(`lancar:${note.id}`);
    try {
      const f = await fileUrl(note, "xml");
      const resp = await fetch(f.url);
      if (!resp.ok) throw new Error("Não consegui ler o XML guardado.");
      onLaunch(await resp.text());
    } catch (e) { toast.error((e as Error).message); }
    setBusy(null);
  };

  const downloadZip = async () => {
    if (companyId === "todas" || !from || !to) { toast.error("Escolha uma empresa e o período (de/até) para baixar os XMLs."); return; }
    setBusy("zip");
    try {
      let force = false;
      for (let i = 0; i < 60; i++) {
        const data = await callNotas({ action: "zip", company_id: companyId, from, to, force });
        if (!data?.ok) throw new Error(data?.error || "Não foi possível montar o arquivo.");
        if (data.done) {
          saveFile(data.url, data.filename);
          toast.success(`${data.arquivos} XML(s) no arquivo.${data.sem_xml ? ` ${data.sem_xml} nota(s) ainda sem XML no Brasil NFe ficaram de fora.` : ""}`);
          break;
        }
        setZipProgress(`${data.prontos} de ${data.total} XMLs prontos…`);
        // Lote sem nenhum arquivo novo: o provedor não tem os que faltam; fecha com o que existe.
        if (!data.baixados) force = true;
      }
    } catch (e) { toast.error((e as Error).message); }
    setZipProgress(null);
    setBusy(null);
    refresh();
  };

  const sendManifest = async () => {
    if (!manifest) return;
    const problem = manifestReasonError(manifest.kind, reason);
    if (problem) { toast.error(problem); return; }
    setSending(true);
    const { data, error } = await supabase.functions.invoke("nfe-manifestar", {
      body: { nfe_received_id: manifest.note.id, tipo: manifest.kind, justificativa: reason.trim() || undefined },
    });
    setSending(false);
    if (error || !(data as any)?.ok) { toast.error((data as any)?.error || error?.message || "A SEFAZ não registrou a manifestação."); refresh(); return; }
    toast.success(`Manifestação registrada na SEFAZ${(data as any).protocolo ? ` (protocolo ${(data as any).protocolo})` : ""}.`);
    setManifest(null);
    refresh();
  };

  const situationBadge = (n: SefazNote) => {
    const s = stockSituation(n);
    if (s === "cancelada") return <Badge variant="destructive">Cancelada</Badge>;
    if (s === "lancada") return (
      <div>
        <Badge>Já lançada{n.purchase_status === "draft" ? " (rascunho)" : ""}</Badge>
        {n.estoque_lancado_em && <p className="mt-0.5 text-[11px] text-muted-foreground">{day(n.estoque_lancado_em)}{n.lancado_por ? ` · ${n.lancado_por}` : ""}</p>}
      </div>
    );
    if (s === "conferir") return <Badge variant="outline" className="border-destructive text-destructive">Conferir situação</Badge>;
    return <Badge variant="secondary">Não lançada</Badge>;
  };

  return (
    <div className="space-y-3">
      {semNotas.length > 0 && (
        <div role="status" className="flex items-start gap-2 rounded-md border bg-muted/40 p-2 text-xs text-muted-foreground">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>
            {semNotas.map((c) => `${c.nome || "Empresa"} (${cnpjMask(c.cnpj)})`).join(" e ")} ainda não {semNotas.length > 1 ? "têm" : "tem"} nenhuma NF-e sincronizada.
            Confira no painel do Brasil NFe se o "Sincronizar Docs" está ativo para {semNotas.length > 1 ? "essas empresas" : "essa empresa"}.
          </span>
        </div>
      )}

      <Card>
        <CardContent className="space-y-3 p-3">
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" onClick={searchNow} disabled={busy === "buscar" || !!blockedUntil}>
              {busy === "buscar" ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <RefreshCw className="mr-1 h-4 w-4" />} Buscar agora
            </Button>
            <p className="text-xs text-muted-foreground">
              Última busca: {lastSync ? dayTime(lastSync) : "ainda não feita"}.
              {blockedUntil ? ` Próxima permitida às ${blockedUntil.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}.` : " Busca automática todo dia às 3h."}
            </p>
            <div className="ml-auto flex items-center gap-2">
              {zipProgress && <span className="text-xs text-muted-foreground">{zipProgress}</span>}
              <Button size="sm" variant="outline" onClick={downloadZip} disabled={busy === "zip"} title="Escolha uma empresa e o período">
                {busy === "zip" ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <FileArchive className="mr-1 h-4 w-4" />} Baixar XMLs do período
              </Button>
            </div>
          </div>

          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-[1.2fr_1fr_auto_auto_1.6fr]">
            <Select value={companyId} onValueChange={(v) => setFilter(() => setCompanyId(v))}>
              <SelectTrigger aria-label="Empresa"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="todas">Todas as empresas</SelectItem>
                {companies.map((c) => <SelectItem key={c.id} value={c.id}>{c.nome || "Empresa"} · {cnpjMask(c.cnpj)}</SelectItem>)}
              </SelectContent>
            </Select>
            <Select value={estoque} onValueChange={(v) => setFilter(() => setEstoque(v))}>
              <SelectTrigger aria-label="Situação do estoque"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="nao_lancado">Não lançadas</SelectItem>
                <SelectItem value="lancado">Já lançadas</SelectItem>
                <SelectItem value="cancelada">Canceladas</SelectItem>
                <SelectItem value="todas">Todas</SelectItem>
              </SelectContent>
            </Select>
            <Input type="date" aria-label="Emitidas a partir de" value={from} max={to || undefined} onChange={(e) => setFilter(() => setFrom(e.target.value))} />
            <Input type="date" aria-label="Emitidas até" value={to} min={from || undefined} onChange={(e) => setFilter(() => setTo(e.target.value))} />
            <div className="relative">
              <Search className="pointer-events-none absolute left-2 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input className="pl-8" placeholder="Fornecedor, número ou chave" aria-label="Buscar por fornecedor, número ou chave" value={searchInput} onChange={(e) => setSearchInput(e.target.value)} />
            </div>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardContent className="p-0">
          {list.isLoading ? (
            <div className="flex justify-center py-10"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
          ) : list.isError ? (
            <p className="p-6 text-center text-sm text-destructive">Não consegui carregar as notas: {(list.error as Error).message}</p>
          ) : rows.length === 0 ? (
            <p className="p-6 text-center text-sm text-muted-foreground">Nenhuma nota com esses filtros.</p>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Emissão</TableHead>
                    <TableHead>Nº / série</TableHead>
                    <TableHead>Fornecedor</TableHead>
                    <TableHead className="text-right">Valor</TableHead>
                    <TableHead>Empresa</TableHead>
                    <TableHead>Estoque</TableHead>
                    <TableHead>Manifestação</TableHead>
                    <TableHead className="text-right">Ações</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((n) => {
                    const options = manifestOptions(n, isAdmin);
                    return (
                      <TableRow key={n.id}>
                        <TableCell className="whitespace-nowrap text-sm">{day(n.data_emissao)}</TableCell>
                        <TableCell className="whitespace-nowrap font-mono text-xs">{n.numero ?? "—"} / {n.serie ?? "—"}</TableCell>
                        <TableCell>
                          <div className="flex flex-wrap items-center gap-1 text-sm font-medium">
                            {n.emitente_nome || "—"}
                            {n.fornecedor_novo && <Badge variant="outline" className="border-primary text-primary">Fornecedor novo</Badge>}
                          </div>
                          <div className="font-mono text-xs text-muted-foreground">{cnpjMask(n.emitente_cnpj)}</div>
                        </TableCell>
                        <TableCell className="whitespace-nowrap text-right text-sm tabular-nums">{BRL(n.valor_total)}</TableCell>
                        <TableCell className="text-xs">{companyName.get(n.company_id) || "—"}</TableCell>
                        <TableCell>{situationBadge(n)}</TableCell>
                        <TableCell className="text-xs">{MANIFEST_LABEL[n.manifestacao_status] || n.manifestacao_status}</TableCell>
                        <TableCell>
                          <div className="flex items-center justify-end gap-1">
                            {canLaunch(n) && (
                              <Button size="sm" onClick={() => launch(n)} disabled={busy === `lancar:${n.id}`}>
                                {busy === `lancar:${n.id}` ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <PackagePlus className="mr-1 h-4 w-4" />} Lançar no estoque
                              </Button>
                            )}
                            <DropdownMenu>
                              <DropdownMenuTrigger asChild>
                                <Button size="icon" variant="ghost" aria-label={`Mais ações da nota ${n.numero ?? ""}`}><MoreHorizontal className="h-4 w-4" /></Button>
                              </DropdownMenuTrigger>
                              <DropdownMenuContent align="end">
                                <DropdownMenuItem onSelect={() => download(n, "xml")}><Download className="mr-2 h-4 w-4" /> Baixar XML</DropdownMenuItem>
                                <DropdownMenuItem onSelect={() => download(n, "danfe")}><FileText className="mr-2 h-4 w-4" /> Baixar DANFE</DropdownMenuItem>
                                <DropdownMenuItem onSelect={() => setHistoryNote(n)}><History className="mr-2 h-4 w-4" /> Histórico</DropdownMenuItem>
                                {options.map((k) => (
                                  <DropdownMenuItem key={k} className={k === "confirmacao" ? "" : "text-destructive"} onSelect={() => { setReason(""); setManifest({ note: n, kind: k }); }}>
                                    {MANIFEST_TEXT[k].label}
                                  </DropdownMenuItem>
                                ))}
                              </DropdownMenuContent>
                            </DropdownMenu>
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}
          {total > 0 && (
            <div className="flex items-center justify-between border-t p-2 text-xs text-muted-foreground">
              <span>{page * PAGE + 1}–{Math.min(total, (page + 1) * PAGE)} de {total} nota(s){list.isFetching ? " · atualizando…" : ""}</span>
              <div className="flex gap-1">
                <Button size="sm" variant="outline" disabled={page === 0} onClick={() => setPage((p) => p - 1)}>Anterior</Button>
                <Button size="sm" variant="outline" disabled={(page + 1) * PAGE >= total} onClick={() => setPage((p) => p + 1)}>Próxima</Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      <Dialog open={!!manifest} onOpenChange={(o) => { if (!o && !sending) setManifest(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{manifest ? MANIFEST_TEXT[manifest.kind].label : ""}</DialogTitle>
            <DialogDescription>
              NF {manifest?.note.numero ?? "—"} · {manifest?.note.emitente_nome || "—"} · {BRL(manifest?.note.valor_total ?? null)}
            </DialogDescription>
          </DialogHeader>
          {manifest && (
            <div className="space-y-3 text-sm">
              <p>{MANIFEST_TEXT[manifest.kind].help}</p>
              <p className="flex items-start gap-2 rounded-md border border-destructive p-2 text-destructive">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                Isto é um registro oficial na SEFAZ, feito em nome da empresa. Não é um teste e não pode ser apagado pelo sistema.
              </p>
              {manifest.kind !== "confirmacao" && (
                <div>
                  <label htmlFor="sefaz-justificativa" className="mb-1 block text-xs font-medium">
                    Justificativa{manifest.kind === "nao_realizada" ? " (obrigatória, mínimo de 15 caracteres)" : " (opcional)"}
                  </label>
                  <Textarea id="sefaz-justificativa" rows={3} maxLength={255} value={reason} onChange={(e) => setReason(e.target.value)} />
                  <p className="mt-1 text-xs text-muted-foreground">{reason.trim().length}/255</p>
                </div>
              )}
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" disabled={sending} onClick={() => setManifest(null)}>Cancelar</Button>
            <Button variant={manifest?.kind === "confirmacao" ? "default" : "destructive"} disabled={sending || (!!manifest && !!manifestReasonError(manifest.kind, reason))} onClick={sendManifest}>
              {sending && <Loader2 className="mr-1 h-4 w-4 animate-spin" />} Registrar na SEFAZ
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!historyNote} onOpenChange={(o) => { if (!o) setHistoryNote(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Histórico da NF {historyNote?.numero ?? "—"}</DialogTitle>
            <DialogDescription className="break-all font-mono text-xs">{historyNote?.chave_acesso}</DialogDescription>
          </DialogHeader>
          {history.isLoading ? (
            <div className="flex justify-center py-6"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
          ) : history.isError ? (
            <p className="text-sm text-destructive">Não consegui carregar o histórico.</p>
          ) : (
            <ul className="max-h-80 space-y-2 overflow-y-auto text-sm">
              {(history.data?.eventos || []).map((e: any, i: number) => (
                <li key={i} className="rounded-md border p-2">
                  <p className="font-medium">
                    {EVENT_LABEL[e.tipo] || e.tipo}
                    {e.status === "erro" && <span className="text-destructive"> — recusada</span>}
                    {e.status === "incerto" && <span className="text-destructive"> — sem resposta (conferir antes de repetir)</span>}
                  </p>
                  <p className="text-xs text-muted-foreground">{dayTime(e.quando)}{e.quem ? ` · ${e.quem}` : ""}{e.protocolo ? ` · protocolo ${e.protocolo}` : ""}</p>
                  {e.justificativa && <p className="text-xs">Justificativa: {e.justificativa}</p>}
                  {e.motivo && <p className="text-xs text-destructive">{e.motivo}</p>}
                </li>
              ))}
              {history.data?.xml_baixado_em && <li className="rounded-md border p-2"><p className="font-medium">XML completo guardado</p><p className="text-xs text-muted-foreground">{dayTime(history.data.xml_baixado_em)}</p></li>}
              <li className="rounded-md border p-2"><p className="font-medium">Nota recebida do Brasil NFe</p><p className="text-xs text-muted-foreground">{dayTime(history.data?.recebida_em ?? null)}</p></li>
            </ul>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
