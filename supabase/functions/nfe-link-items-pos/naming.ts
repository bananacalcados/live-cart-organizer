// Nome do produto pai e código de barras único por linha da nota.
// Causa do defeito de 17/12: o nome do pai era tirado de uma variação "NOME - 34 - Verde" cortando só o
// último pedaço ("NOME - 34"), e o código de barras gerado era sorteado de novo para cada loja; o espelho
// do PDV não reconhecia o pai e criava um produto novo por código.

const SIZE = /^\d{1,2}([,.]\d)?(\/\d{1,2})?$/;
const fold = (s: string) => (s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().toLowerCase();

/** Nome do pai: o do cadastro quando existe; senão tira do nome da variação todos os pedaços de cor/tamanho. */
export function parentBaseName(templateName: string, masterName?: string | null, color?: string | null, size?: string | null): string {
  if (masterName && masterName.trim()) return masterName.trim();
  const parts = (templateName || "").split(" - ");
  const c = fold(color || ""), s = fold(size || "");
  const isVariantPart = (p: string) => {
    const f = fold(p);
    if (!f) return true;
    if (SIZE.test(f)) return true;
    if (c && (f === c || f === `${c} ${s}`.trim() || f === `${s} ${c}`.trim())) return true;
    return false;
  };
  let popped = 0;
  while (parts.length > 1 && isVariantPart(parts[parts.length - 1])) { parts.pop(); popped++; }
  if (!popped && parts.length > 1) parts.pop(); // comportamento antigo: "NOME - Cor Tam"
  return parts.join(" - ").trim();
}

/** Escapa curingas para comparar texto exato sem diferenciar maiúsculas (ilike). */
export function likeExact(s: string): string {
  return (s || "").replace(/[\\%_]/g, (m) => `\\${m}`);
}

/** Um código por linha da nota, escolhido uma vez e usado em todas as lojas e no cadastro. */
export function pickBarcode(ean: string | null | undefined, catalogGtin: string | null | undefined, posBarcode: string | null | undefined, generate: () => string): string {
  if (ean && /^\d{8,14}$/.test(ean)) return ean;
  if (catalogGtin && catalogGtin.trim()) return catalogGtin.trim();
  if (posBarcode && posBarcode.trim()) return posBarcode.trim();
  return generate();
}
