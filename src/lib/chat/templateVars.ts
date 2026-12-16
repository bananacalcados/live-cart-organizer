/** Variáveis de template ({{1}}, {{2}}…) que ficaram sem texto. A Meta recusa o envio se qualquer uma estiver vazia. */
export function missingTemplateVars(vars: string[], values: Record<string, string>): string[] {
  return vars.filter((v) => !(values[v] || "").trim());
}
