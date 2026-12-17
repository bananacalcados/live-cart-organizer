import { useEffect, useMemo, useRef, useState } from "react";
import { CheckCircle2, Download, Eye, FileText, Loader2, Paperclip, Send, Trash2, Wand2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { base64ToBlob, dateBr, fileSize, type CbDetail, type CbDisputeCustomer, type CbStoredFile } from "@/lib/chargebacks";
import { cbDisputeApi, disputeRoom, imageToJpeg, planUpload, uploadDisputeFile } from "@/lib/chargebackDispute";

type Customer = Omit<CbDisputeCustomer, "confirmed_at">;
const CUSTOMER_FIELDS: Array<{ key: keyof Customer; label: string; wide?: boolean }> = [
  { key: "name", label: "Nome" }, { key: "cpf", label: "CPF" }, { key: "phone", label: "Telefone" },
  { key: "email", label: "E-mail" }, { key: "address", label: "Endereço de entrega", wide: true },
];
const pick = (c: Partial<CbDisputeCustomer> | null | undefined, fallback: CbDisputeCustomer): Customer => ({
  name: c?.name ?? fallback.name ?? "", cpf: c?.cpf ?? fallback.cpf ?? "", phone: c?.phone ?? fallback.phone ?? "",
  email: c?.email ?? fallback.email ?? "", address: c?.address ?? fallback.address ?? "",
});

interface Props { id: string; detail: CbDetail; onReload: () => Promise<void>; onChanged?: () => void }

/** Seção "Contestação" do detalhe: arquivos, explicação, dados do cliente, carta e envio único ao Mercado Pago. */
export function ChargebackDisputeSection({ id, detail, onReload, onChanged }: Props) {
  const { dispute, chargeback: cb } = detail;
  const [files, setFiles] = useState<CbStoredFile[]>(dispute.files);
  const [text, setText] = useState(dispute.text ?? dispute.default_text);
  const [customer, setCustomer] = useState<Customer>(() => pick(dispute.customer, dispute.default_customer));
  const [confirmedAt, setConfirmedAt] = useState<string | null>(dispute.customer?.confirmed_at ?? null);
  const [savedText, setSavedText] = useState(dispute.text ?? "");
  const [busy, setBusy] = useState<string | null>(null);
  const [notes, setNotes] = useState<string[]>([]);
  const [offer, setOffer] = useState<{ file: File; reason: string } | null>(null);
  const [confirmSend, setConfirmSend] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => { setFiles(dispute.files); }, [dispute.files]);

  const room = useMemo(() => disputeRoom(files, dispute.limits), [files, dispute.limits]);
  const usedBytes = files.reduce((s, f) => s + f.size, 0);
  const sent = dispute.status === "sent";
  const sending = dispute.status === "sending";

  const run = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    try { await fn(); } catch (e: any) { toast.error(e?.message || "Não foi possível concluir."); } finally { setBusy(null); }
  };
  const openFile = (name: string) => run(`open:${name}`, async () => {
    const { url } = await cbDisputeApi.fileUrl(id, name);
    window.open(url, "_blank", "noopener");
  });
  const saveText = async () => {
    if (text === savedText) return;
    await cbDisputeApi.save(id, { text });
    setSavedText(text);
  };
  const preview = () => run("preview", async () => {
    await saveText();
    const f = await cbDisputeApi.letterPreview(id);
    window.open(URL.createObjectURL(base64ToBlob(f.base64, "application/pdf")), "_blank", "noopener");
  });
  const addAuto = () => run("auto", async () => {
    const r = await cbDisputeApi.addAuto(id);
    setFiles(r.files); setNotes(r.skipped);
    toast.success("Pedido, nota fiscal e rastreio anexados.");
  });
  const upload = async (blob: Blob, name: string) => { setFiles(await uploadDisputeFile(id, blob, name)); };
  const addFiles = (list: FileList | null) => run("upload", async () => {
    let current = files;
    for (const file of Array.from(list || [])) {
      const plan = planUpload(file, disputeRoom(current, dispute.limits));
      if (plan.kind === "reject") { toast.error(plan.reason); continue; }
      if (plan.kind === "compress") { setOffer({ file, reason: plan.reason }); continue; }
      const blob = plan.kind === "convert" ? await imageToJpeg(file) : file;
      if (plan.kind === "convert") toast.message(plan.reason);
      current = await uploadDisputeFile(id, blob, file.name);
      setFiles(current);
    }
    if (fileInput.current) fileInput.current.value = "";
  });
  const compressAndAdd = () => run("upload", async () => {
    if (!offer) return;
    const blob = await imageToJpeg(offer.file, room.bytes);
    await upload(blob, offer.file.name);
    toast.success(`Imagem reduzida para ${fileSize(blob.size)} e anexada.`);
    setOffer(null);
  });
  const remove = (name: string) => run(`rm:${name}`, async () => { setFiles((await cbDisputeApi.removeFile(id, name)).files); });
  const confirmCustomer = () => run("customer", async () => {
    const r = await cbDisputeApi.save(id, { customer, confirm: true, text });
    setSavedText(text);
    setConfirmedAt(r.customer?.confirmed_at ?? new Date().toISOString());
    toast.success("Dados do cliente confirmados.");
  });
  const editCustomer = (key: keyof Customer, value: string) => { setCustomer((c) => ({ ...c, [key]: value })); setConfirmedAt(null); };
  const send = () => run("send", async () => {
    setConfirmSend(false);
    try {
      await saveText();
      await cbDisputeApi.send(id);
      toast.success("Contestação enviada ao Mercado Pago.");
    } finally { await onReload(); onChanged?.(); }
  });

  const blockers: string[] = [];
  if (!cb.mp_case_id) blockers.push("Informe o nº do caso no Mercado Pago (acima).");
  else if (cb.documentation_status !== "pending") blockers.push("O Mercado Pago não está aguardando documentos para este caso.");
  if (files.length === 0) blockers.push("Adicione pelo menos um documento.");
  if (text.trim().length < 30) blockers.push("Escreva a explicação do caso.");
  if (!confirmedAt) blockers.push("Confirme os dados do cliente.");

  if (sent) {
    return (
      <section className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-3">
        <h3 className="flex items-center gap-2 text-sm font-black uppercase text-foreground"><CheckCircle2 className="h-4 w-4 text-emerald-600" />Contestação enviada</h3>
        <p className="mt-1 text-sm">Enviada em {dateBr(dispute.sent_at, true)}{dispute.sent_by_name ? ` por ${dispute.sent_by_name}` : ""}. O Mercado Pago aceita só um envio por caso; o resultado chega sozinho e aparece aqui.</p>
        <ul className="mt-2 divide-y divide-border rounded-md border border-border bg-card text-sm">
          {(dispute.sent_files || []).map((f) => (
            <li key={f.name} className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5">
              <span><FileText className="mr-2 inline h-4 w-4 text-muted-foreground" />{f.label} <span className="text-xs text-muted-foreground">({fileSize(f.size)})</span></span>
              <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => void openFile(f.stored)}><Download className="mr-1 h-4 w-4" />Baixar</Button>
            </li>
          ))}
        </ul>
        {dispute.text && <p className="mt-2 whitespace-pre-wrap rounded-md border border-border bg-card p-2 text-sm">{dispute.text}</p>}
      </section>
    );
  }

  return (
    <section className="rounded-lg border border-border bg-card p-3">
      <h3 className="text-sm font-black uppercase text-foreground">Contestação</h3>
      {sending && (
        <p className="mt-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-2 text-sm">
          Um envio ficou sem resposta do Mercado Pago. Aguarde 2 minutos e clique em <b>Atualizar agora</b> (acima) para saber se chegou, antes de tentar de novo.
        </p>
      )}
      {dispute.status === "failed" && (
        <p className="mt-2 rounded-md border border-destructive/40 bg-destructive/10 p-2 text-sm text-destructive">O último envio não foi recebido pelo Mercado Pago. Confira os arquivos e envie de novo.</p>
      )}

      <fieldset disabled={sending} className="mt-3 space-y-4">
        <div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm font-bold">1. Arquivos</p>
            <p className={`text-xs ${room.files === 0 || room.bytes < 200_000 ? "font-bold text-destructive" : "text-muted-foreground"}`}>
              {files.length} de {dispute.limits.max_files - 1} arquivos + a carta · {fileSize(usedBytes)} de 10 MB
            </p>
          </div>
          <div className="mt-2 flex flex-wrap gap-2">
            <Button variant="outline" disabled={!!busy} onClick={() => void addAuto()}>
              {busy === "auto" ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Wand2 className="mr-2 h-4 w-4" />}Adicionar automaticamente
            </Button>
            <Button variant="outline" disabled={!!busy || room.files === 0} onClick={() => fileInput.current?.click()}>
              {busy === "upload" ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Paperclip className="mr-2 h-4 w-4" />}Enviar outros arquivos
            </Button>
            <input ref={fileInput} type="file" multiple accept="application/pdf,image/*" className="hidden" aria-label="Escolher arquivos para a contestação" onChange={(e) => void addFiles(e.target.files)} />
          </div>
          <p className="mt-1 text-xs text-muted-foreground">"Adicionar automaticamente" anexa o pedido, a nota fiscal e o rastreio. Prints da conversa e fotos entram por "Enviar outros arquivos" (JPG, PNG ou PDF).</p>
          {offer && (
            <div className="mt-2 flex flex-wrap items-center gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-2 text-sm">
              <span>{offer.reason} Quer reduzir a imagem para caber?</span>
              <Button size="sm" disabled={!!busy} onClick={() => void compressAndAdd()}>Reduzir e anexar</Button>
              <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => setOffer(null)}>Cancelar</Button>
            </div>
          )}
          {notes.length > 0 && (
            <ul className="mt-2 list-disc space-y-0.5 rounded-md border border-border bg-muted/50 py-2 pl-6 pr-2 text-xs text-foreground">
              {notes.map((n, i) => <li key={i}>{n}</li>)}
            </ul>
          )}
          {files.length > 0 && (
            <ul className="mt-2 divide-y divide-border rounded-md border border-border text-sm">
              {files.map((f) => (
                <li key={f.name} className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5">
                  <span className="min-w-0 break-all"><FileText className="mr-2 inline h-4 w-4 text-muted-foreground" />{f.label} <span className="text-xs text-muted-foreground">({fileSize(f.size)})</span></span>
                  <span className="flex gap-1">
                    <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => void openFile(f.name)} aria-label={`Baixar ${f.label}`}><Download className="h-4 w-4" /></Button>
                    <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => void remove(f.name)} aria-label={`Remover ${f.label}`}><Trash2 className="h-4 w-4 text-destructive" /></Button>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div>
          <label htmlFor="cb-text" className="text-sm font-bold">2. Explicação do caso</label>
          <p className="mb-1 text-xs text-muted-foreground">Vai dentro da carta em PDF (o Mercado Pago não tem campo de texto). O modelo abaixo pode ser editado.</p>
          <Textarea id="cb-text" value={text} onChange={(e) => setText(e.target.value)} onBlur={() => void saveText().catch(() => undefined)} rows={8} maxLength={6000} />
        </div>

        <div>
          <p className="text-sm font-bold">3. Dados do cliente</p>
          <div className="mt-1 grid grid-cols-1 gap-2 md:grid-cols-2">
            {CUSTOMER_FIELDS.map((f) => (
              <div key={f.key} className={f.wide ? "md:col-span-2" : ""}>
                <label htmlFor={`cb-c-${f.key}`} className="text-[11px] uppercase text-muted-foreground">{f.label}</label>
                <Input id={`cb-c-${f.key}`} value={customer[f.key]} onChange={(e) => editCustomer(f.key, e.target.value)} className="h-10" />
              </div>
            ))}
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <Button variant={confirmedAt ? "outline" : "default"} disabled={!!busy || !customer.name.trim()} onClick={() => void confirmCustomer()}>
              {busy === "customer" && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Confirmar dados
            </Button>
            {confirmedAt
              ? <span className="flex items-center gap-1 text-sm font-bold text-emerald-600 dark:text-emerald-400"><CheckCircle2 className="h-4 w-4" />Dados confirmados</span>
              : <span className="text-xs text-muted-foreground">Confira e confirme: são esses dados que vão na carta.</span>}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
          <Button variant="outline" disabled={!!busy} onClick={() => void preview()}>
            {busy === "preview" ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Eye className="mr-2 h-4 w-4" />}Ver prévia da carta
          </Button>
          <Button disabled={!!busy || blockers.length > 0} onClick={() => setConfirmSend(true)} className="bg-rose-600 text-white hover:bg-rose-700">
            {busy === "send" ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Send className="mr-2 h-4 w-4" />}Enviar contestação ao Mercado Pago
          </Button>
        </div>
        {blockers.length > 0 && (
          <ul className="list-disc pl-6 text-xs text-muted-foreground">{blockers.map((b) => <li key={b}>{b}</li>)}</ul>
        )}
      </fieldset>

      <AlertDialog open={confirmSend} onOpenChange={setConfirmSend}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Enviar a contestação agora?</AlertDialogTitle>
            <AlertDialogDescription>
              O Mercado Pago aceita <b>um único envio</b> por caso. Depois de enviar, não dá para trocar, tirar nem acrescentar arquivos.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="text-sm">
            <p className="font-bold">Arquivos que vão ({files.length + 1}):</p>
            <ol className="mt-1 list-decimal space-y-0.5 pl-6">
              <li>Carta de contestação (gerada pelo sistema)</li>
              {files.map((f) => <li key={f.name}>{f.label} <span className="text-xs text-muted-foreground">({fileSize(f.size)})</span></li>)}
            </ol>
            <Button variant="link" className="mt-1 h-auto p-0" disabled={!!busy} onClick={() => void preview()}>Ver prévia da carta antes de enviar</Button>
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel>Voltar</AlertDialogCancel>
            <AlertDialogAction onClick={(e) => { e.preventDefault(); void send(); }} className="bg-rose-600 text-white hover:bg-rose-700">Enviar uma única vez</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
