/**
 * Espelho do parse_tracking_input do banco: ao colar um link de rastreio
 * (Frenet, Correios, J&T, Jadlog, Loggi) devolve só o código + transportadora.
 * O banco normaliza de novo ao salvar, então isto é só para a tela já mostrar o código.
 */
const PREFIX: Record<string, string> = { COR: "Correios", JTE: "J&T Express", JNT: "J&T Express", JAD: "Jadlog", LOG: "Loggi", AZU: "Azul Cargo", BUS: "Buslog" };

export function parseTrackingInput(input: string): { code: string; carrier: string | null; url: string | null } | null {
  const t = (input || "").trim();
  if (!t || !t.includes("/")) return null;
  if (/bananacalcados/i.test(t)) return null;
  const url = /^https?:\/\//i.test(t) ? t : null;
  let m = t.match(/(?:^|\/)(COR|JTE|JAD|LOG|JNT|TNT|AZU|BUS)\/([A-Za-z0-9]+)/i);
  if (m) return { code: m[2].toUpperCase(), carrier: PREFIX[m[1].toUpperCase()] ?? null, url };
  m = t.match(/([A-Za-z]{2}[0-9]{9}BR)/i);
  if (m) return { code: m[1].toUpperCase(), carrier: "Correios", url };
  if (/jtexpress|jet\.com/i.test(t)) { m = t.match(/([0-9]{12,16})/); if (m) return { code: m[1], carrier: "J&T Express", url }; }
  if (/jadlog/i.test(t)) { m = t.match(/(?:cte|codigo|pedido|tracking)=?([0-9]{8,16})/i) || t.match(/([0-9]{8,16})/); if (m) return { code: m[1], carrier: "Jadlog", url }; }
  m = t.match(/^\/([0-9]{8,16})\/?$/);
  if (m) return { code: m[1], carrier: null, url };
  return null;
}

/** Valor que o campo de rastreio deve mostrar/salvar. */
export function normalizeTrackingField(input: string): string {
  return parseTrackingInput(input)?.code ?? input;
}

/**
 * Transportadora real do rastreio: o link colado (ex.: Frenet .../JAD/...) vence a forma de envio
 * cotada quando ela diz Correios mas o objeto é de outra transportadora — senão a cliente
 * recebe "código dos Correios" que não rastreia nos Correios.
 */
export function trackingCarrierFor(url: string | null | undefined, code: string | null | undefined, chosen: string | null | undefined): string | null {
  const parsed = parseTrackingInput(url || "")?.carrier ?? null;
  const c = (chosen || "").trim() || null;
  if (parsed && parsed !== "Correios" && (!c || /correios/i.test(c))) return parsed;
  if (c && /correios/i.test(c) && code && !/^[A-Z]{2}[0-9]{9}[A-Z]{2}$/i.test(code.trim()) && /jadlog|\/JAD\//i.test(url || "")) return "Jadlog";
  return c;
}

/**
 * Aviso (não bloqueia) quando o formato do código não combina com a forma de envio escolhida:
 * código dos Correios (AA000000000BR) numa transportadora, ou código só de números num envio dos Correios.
 */
export function trackingCarrierMismatch(code: string | null | undefined, carrier: string | null | undefined): string | null {
  const c = (code || "").trim();
  const name = (carrier || "").trim();
  if (!c || !name) return null;
  const correiosCode = /^[A-Z]{2}[0-9]{9}BR$/i.test(c);
  const correiosCarrier = /correios|sedex|\bpac\b/i.test(name);
  if (correiosCode && !correiosCarrier) return `O código ${c.toUpperCase()} é dos Correios, mas a forma de envio é ${name}.`;
  if (!correiosCode && correiosCarrier) return `O código ${c} não tem o formato dos Correios (AA000000000BR), mas a forma de envio é ${name}.`;
  return null;
}
