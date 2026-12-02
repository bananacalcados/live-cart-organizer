import { resolveReturnFlow, recentCustomerTexts, returnReason, isSizeComplaint } from "./support-return-flow.ts";
import { withAiDisclosure, freeModeReplaces } from "./support-free-mode.ts";
import type { ConvMessage } from "./support-ai.ts";
const at = (hm: string) => `2026-12-02T${hm}:00-03:00`;
const c = (t: string, hm: string): ConvMessage => ({ from: "cliente", text: t, at: at(hm) });
const now = Date.parse(at("18:49"));
const conv: ConvMessage[] = [
  c("Boa noite", "18:42"),
  { from: "loja", text: "Boa noite, Lorena! 💛 Como posso te ajudar?\n\n🤖 Aqui é o atendimento automático por IA, em fase de testes, e pode errar.", at: at("18:44") },
  c("Como faço pra devolver o tênis", "18:42"), c("Não deu no meu pé", "18:42"),
  c("Quero fazer a devolução do produto", "18:44"), c("Como faço pra gerar o código de devolução??", "18:49"),
];
const ask = "Me conta rapidinho o motivo";
Deno.test("Lorena: 'não deu no meu pé' é motivo tamanho", () => {
  if (returnReason("Não deu no meu pé") !== "tamanho") throw new Error("motivo não reconhecido");
  if (!isSizeComplaint("Não deu no meu pé")) throw new Error("reclamação de tamanho");
});
Deno.test("Lorena: motivo já dito nunca é perguntado de novo", () => {
  const r = resolveReturnFlow({ category: "devolucao", text: "Como faço pra devolver o tênis Não deu no meu pé", nome: "Lorena", offersAlreadyMade: 0, maxOffers: 1, history: recentCustomerTexts(conv.slice(0, 4), now) });
  if (!r || (r.kind === "text" && r.text.includes(ask))) throw new Error("perguntou motivo de novo");
});
Deno.test("Lorena: pediu devolução de novo com motivo dito → link de devolução", () => {
  const r = resolveReturnFlow({ category: "devolucao", text: "Como faço pra gerar o código de devolução??", nome: "Lorena", offersAlreadyMade: 0, maxOffers: 1, history: recentCustomerTexts(conv, now) });
  if (r?.kind !== "link" || r.linkType !== "devolucao") throw new Error("devia mandar link: " + JSON.stringify(r));
});
Deno.test("Lorena: aviso de IA não se repete", () => {
  if (withAiDisclosure("Oi", conv, now).includes("atendimento automático por IA")) throw new Error("aviso duplicado");
});
Deno.test("conversa livre nunca substitui ação de link", () => {
  if (freeModeReplaces({ link: { ref: "P1" } }, { text: "x", handoff: null })) throw new Error("substituiu link");
  if (freeModeReplaces({ returnFlowPendingLink: "devolucao" }, { text: "x", handoff: null })) throw new Error("substituiu link pendente");
});
