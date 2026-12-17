// Campanha por tamanho: leitura da mensagem aprovada (modelo da Meta) e montagem das variáveis.
// O endereço da vitrine é preenchido pelo servidor ao salvar; aqui só se decide o que cada variável leva.

export { offerLinkMessage, offerPhotoCaption, offerPhotosClosing, offerProductUrl, offerVitrineUrl } from "../../../supabase/functions/_shared/size-offer";

export const VITRINE_TOKEN = "{{link_vitrine}}";
export const SITE = "https://checkout.bananacalcados.com.br";
export type VarChoice = { kind: "nome" | "link" | "texto"; text?: string };
export interface TemplateSlots {
  bodyVars: number[];
  headerVars: number[];
  headerMedia: "IMAGE" | "VIDEO" | "DOCUMENT" | null;
  quickReplies: string[];
  /** Botões de link com parte variável; `auto` = o sistema preenche sozinho com a vitrine da campanha. */
  urlButtons: { index: number; url: string; auto: boolean }[];
}

const varNumbers = (text: unknown) => [...new Set([...String(text || "").matchAll(/\{\{(\d+)\}\}/g)].map((m) => Number(m[1])))].sort((a, b) => a - b);
const AUTO_URL = /checkout\.bananacalcados\.com\.br\/pedido\/\{\{1\}\}$/;

export function templateSlots(components: any[]): TemplateSlots {
  const list = Array.isArray(components) ? components : [];
  const find = (t: string) => list.find((c) => String(c?.type || "").toUpperCase() === t);
  const header = find("HEADER");
  const format = String(header?.format || "TEXT").toUpperCase();
  const buttons: any[] = find("BUTTONS")?.buttons || [];
  return {
    bodyVars: varNumbers(find("BODY")?.text),
    headerVars: format === "TEXT" ? varNumbers(header?.text) : [],
    headerMedia: format === "IMAGE" || format === "VIDEO" || format === "DOCUMENT" ? format : null,
    quickReplies: buttons.filter((b) => String(b?.type).toUpperCase() === "QUICK_REPLY").map((b) => String(b.text || "")),
    urlButtons: buttons.filter((b) => String(b?.type).toUpperCase() === "URL" && String(b?.url || "").includes("{{"))
      .map((b, index) => ({ index, url: String(b.url), auto: AUTO_URL.test(String(b.url)) })),
  };
}

/** A mensagem serve para a campanha? Precisa dos botões "quero/não quero" ou de um botão de link que o sistema saiba preencher. */
export function templateProblem(slots: TemplateSlots): string | null {
  if (slots.urlButtons.some((b) => !b.auto)) return "O botão de link dessa mensagem não aponta para a vitrine (precisa terminar em /pedido/{{1}}).";
  if (!slots.quickReplies.length && !slots.urlButtons.length) return "Essa mensagem não tem os botões “Quero receber / Não quero receber” nem botão de link.";
  return null;
}

export const defaultChoice = (n: number): VarChoice => (n === 1 ? { kind: "nome" } : { kind: "texto", text: "" });

/** Formato que o disparo normal já entende (mesmas chaves do disparo em massa). */
export function buildVariablesConfig(slots: TemplateSlots, choices: Record<string, VarChoice>): Record<string, { mode: string; staticValue: string }> {
  const out: Record<string, { mode: string; staticValue: string }> = {};
  const put = (key: string, n: number) => {
    const c = choices[key] || defaultChoice(n);
    out[key] = c.kind === "nome" ? { mode: "__first_name__", staticValue: "" }
      : c.kind === "link" ? { mode: "__static__", staticValue: VITRINE_TOKEN }
      : { mode: "__static__", staticValue: String(c.text || "").trim() };
  };
  for (const n of slots.bodyVars) put(`body_${n}`, n);
  for (const n of slots.headerVars) put(`header_${n}`, n);
  return out;
}

export function choicesFromConfig(slots: TemplateSlots, cfg: Record<string, any> | null | undefined, slug?: string | null): Record<string, VarChoice> {
  const out: Record<string, VarChoice> = {};
  const link = slug ? `${SITE}/pedido/${slug}/vitrine` : null;
  const read = (key: string, n: number) => {
    const v = cfg?.[key];
    if (!v) { out[key] = defaultChoice(n); return; }
    out[key] = v.mode === "__first_name__" ? { kind: "nome" }
      : v.staticValue === VITRINE_TOKEN || (link && v.staticValue === link) ? { kind: "link" }
      : { kind: "texto", text: String(v.staticValue || "") };
  };
  for (const n of slots.bodyVars) read(`body_${n}`, n);
  for (const n of slots.headerVars) read(`header_${n}`, n);
  return out;
}

export function missingVariable(slots: TemplateSlots, choices: Record<string, VarChoice>): string | null {
  for (const [key, n] of [...slots.bodyVars.map((n) => [`body_${n}`, n] as const), ...slots.headerVars.map((n) => [`header_${n}`, n] as const)]) {
    const c = choices[key] || defaultChoice(n);
    if (c.kind === "texto" && !String(c.text || "").trim()) return `Preencha o texto da variável {{${n}}}.`;
  }
  return null;
}

/** Mensagem de teste (só para o telefone digitado): mesmo modelo, com o link de teste fora da medição. */
export function buildTestComponents(slots: TemplateSlots, cfg: Record<string, any>, t: { firstName: string; slug: string; size: string; token: string; headerMediaUrl?: string | null }) {
  const testLink = `${SITE}/pedido/${t.slug}/vitrine?n=${t.size}&t=${t.token}`;
  const value = (key: string) => {
    const v = cfg?.[key];
    if (!v) return "";
    if (v.mode === "__first_name__") return t.firstName || "Cliente";
    const s = String(v.staticValue || "");
    return s === VITRINE_TOKEN || s === `${SITE}/pedido/${t.slug}/vitrine` ? testLink : s || "Cliente";
  };
  const components: any[] = [];
  if (slots.headerMedia && t.headerMediaUrl) {
    const kind = slots.headerMedia.toLowerCase();
    components.push({ type: "header", parameters: [{ type: kind, [kind]: { link: t.headerMediaUrl } }] });
  } else if (slots.headerVars.length) {
    components.push({ type: "header", parameters: slots.headerVars.map((n) => ({ type: "text", text: value(`header_${n}`) })) });
  }
  if (slots.bodyVars.length) components.push({ type: "body", parameters: slots.bodyVars.map((n) => ({ type: "text", text: value(`body_${n}`) })) });
  for (const b of slots.urlButtons) {
    if (b.auto) components.push({ type: "button", sub_type: "url", index: String(b.index), parameters: [{ type: "text", text: `${t.slug}/vitrine?n=${t.size}&t=${t.token}` }] });
  }
  return components;
}

/** Texto da mensagem aprovada já preenchido, como a cliente verá (só para a prévia; nada é enviado). */
export function previewTemplate(components: any[], cfg: Record<string, any> | null | undefined, firstName: string) {
  const list = Array.isArray(components) ? components : [];
  const find = (t: string) => list.find((c) => String(c?.type || "").toUpperCase() === t);
  const fill = (text: unknown, prefix: string) => String(text || "").replace(/\{\{(\d+)\}\}/g, (_m, n) => {
    const v = cfg?.[`${prefix}_${n}`];
    if (!v) return `{{${n}}}`;
    return v.mode === "__first_name__" ? firstName : String(v.staticValue || "");
  });
  const header = find("HEADER");
  return {
    header: String(header?.format || "TEXT").toUpperCase() === "TEXT" && header?.text ? fill(header.text, "header") : null,
    body: fill(find("BODY")?.text, "body"),
    footer: find("FOOTER")?.text ? String(find("FOOTER").text) : null,
    buttons: ((find("BUTTONS")?.buttons || []) as any[]).map((b) => String(b?.text || "")).filter(Boolean),
  };
}

export const WEEK_DAYS = [
  { n: 1, label: "Seg" }, { n: 2, label: "Ter" }, { n: 3, label: "Qua" }, { n: 4, label: "Qui" }, { n: 5, label: "Sex" }, { n: 6, label: "Sáb" }, { n: 0, label: "Dom" },
];

export const RUN_STATUS: Record<string, string> = {
  agendado: "Agendado", adiado: "Adiado", enviando: "Enviando", completed: "Enviado", failed: "Falhou", pulou: "Não enviou", cancelado: "Cancelado",
};
export const RUN_REASON: Record<string, string> = {
  live_no_ar: "tinha live no ar", disparo_saindo: "outro disparo estava saindo", envio_da_live: "a live estava enviando mensagens",
  sem_oferta_nos_numeros: "nenhum produto em oferta nesses números", sem_clientes: "nenhuma cliente podia receber", rotina_desligada: "campanha desligada",
  vitrine_ou_instancia_desligada: "vitrine ou WhatsApp desligado", fora_do_horario: "passou do horário",
};
