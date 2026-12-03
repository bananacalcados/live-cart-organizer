import JsBarcode from "jsbarcode";
import { toast } from "sonner";
import { buildA4Pages, A4_27, type A4Layout, type SheetSpec } from "./a4Sheet";

export function makeBarcodeDataUrl(code: string, crisp = false): string {
  try {
    const canvas = document.createElement("canvas");
    if (crisp) {
      JsBarcode(canvas, code, { format: "CODE128", width: 3, height: 90, displayValue: false, margin: 0, lineColor: "#000", background: "#fff" });
    } else {
      const isEan13 = /^\d{13}$/.test(code);
      JsBarcode(canvas, code, { format: isEan13 ? "EAN13" : "CODE128", width: 2, height: 60, displayValue: true, fontSize: 14, margin: 4 });
    }
    return canvas.toDataURL("image/png");
  } catch {
    return "";
  }
}

export function escapeHtml(s: string): string {
  return (s || "").replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] || c)
  );
}

export const sizeSort = (a: string, b: string) => {
  const na = parseFloat(a), nb = parseFloat(b);
  if (Number.isFinite(na) && Number.isFinite(nb)) return na - nb;
  return a.localeCompare(b);
};

export const brl = (n: number) => `R$ ${n.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export function openPrint(html: string) {
  const w = window.open("", "_blank");
  if (!w) { toast.error("Pop-up bloqueado. Permita pop-ups para imprimir."); return false; }
  w.document.write(html);
  w.document.close();
  return true;
}

const LETTER30_CSS = `
  @page { size: 215.9mm 279.4mm; margin: 0; }
  .page { width: 215.9mm; height: 279.4mm; }
  .cell { width: 66.7mm; height: 25.4mm; padding: 1.5mm 2.5mm; }
  .nm { font-size: 7.5pt; line-height: 1.15; }
  .row2 { margin-top: 0.3mm; }
  .cd { font-size: 14pt; }
  .vt { font-size: 7.5pt; }
  .row3 { gap: 1mm; }
  .bc { height: 7.5mm; max-width: 80%; min-width: 0; }
  .pr { font-size: 7.5pt; }`;

export function a4Html(cells: string[], title: string, layout: A4Layout, start: number, testOutline = false, sheet: SheetSpec = A4_27) {
  const pages = buildA4Pages(cells, start, layout, testOutline, sheet);
  return `<!doctype html><html><head><meta charset="utf-8" /><title>${escapeHtml(title)}</title>
<style>
  @page { size: A4; margin: 0; }
  * { box-sizing: border-box; color: #000; }
  html, body { margin: 0; padding: 0; background: #fff; font-family: Arial, Helvetica, sans-serif; }
  .page { position: relative; width: 210mm; height: 297mm; overflow: hidden; page-break-after: always; }
  .page:last-child { page-break-after: auto; }
  .cell { position: absolute; width: 63.5mm; height: 31mm; padding: 2mm 2.5mm; overflow: hidden; display: flex; flex-direction: column; }
  .cell.outline { outline: 0.2mm solid #000; outline-offset: -0.1mm; }
  .nm { font-size: 8pt; font-weight: 700; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; line-height: 1.2; }
  .row2 { display: flex; align-items: baseline; justify-content: space-between; gap: 1.5mm; margin-top: 0.5mm; }
  .cd { font-size: 16pt; font-weight: 900; line-height: 1; letter-spacing: -0.2pt; white-space: nowrap; }
  .vt { font-size: 8pt; font-weight: 700; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .row3 { display: flex; align-items: flex-end; justify-content: space-between; margin-top: auto; }
  .bc { width: 80%; height: 9mm; image-rendering: pixelated; image-rendering: crisp-edges; display: block; }
  .pr { font-size: 8pt; font-weight: 900; white-space: nowrap; }
  .num { font-size: 10pt; font-weight: 700; margin: auto; }${sheet.id === "letter30" ? LETTER30_CSS : ""}
</style></head><body>${pages}
<script>window.onload=function(){setTimeout(function(){window.print();},300);};<\/script></body></html>`;
}


/** Imprime uma lista já expandida (uma entrada por etiqueta), na ordem dada. */
export function printLabelList(labels: { name: string; code: string; variant: string; price?: number | null }[],
  opts: { title: string; startPos: number; layout: A4Layout; sheet: SheetSpec; showPrice?: boolean }) {
  const cache = new Map<string, string>();
  const cells = labels.map((l) => {
    if (!cache.has(l.code)) cache.set(l.code, makeBarcodeDataUrl(l.code, true));
    return `<div class="nm">${escapeHtml(l.name)}</div>
      <div class="row2"><span class="cd">${escapeHtml(l.code)}</span><span class="vt">${escapeHtml(l.variant)}</span></div>
      <div class="row3"><img class="bc" src="${cache.get(l.code)}" />${opts.showPrice && l.price ? `<span class="pr">${brl(Number(l.price))}</span>` : ""}</div>`;
  });
  if (!cells.length) { toast.error("Nada para imprimir."); return false; }
  return openPrint(a4Html(cells, opts.title, opts.layout, opts.startPos, false, opts.sheet));
}
