import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { MANUAL_UPDATE_TYPES, manualPlace, manualUpdatePublic, manualUpdatesOf } from "./shipment-manual-updates.ts";
import { INCIDENT_LABEL, sanitize, sanitizeTyped } from "./shipment-stages.ts";

const now = new Date("2026-12-30T12:00:00.000Z");

Deno.test("página pública nunca recebe autor nem histórico", () => {
  const ev = manualUpdatePublic({
    id: "1", v: 2, type: "correcao_rota", at: "2026-12-29T10:00:00.000Z", city: "Contagem", state: "MG", note: "Chega amanhã",
    created_by: "uuid", created_by_name: "Ana", updated_by_name: "Bia", created_at: "x",
  } as never, now, sanitize)!;
  assertEquals(Object.keys(ev).sort(), ["at", "city", "detail", "manual", "note", "state", "title"]);
  assertEquals(ev.detail, "Seu pedido foi para a unidade errada e já está sendo reencaminhado.");
  assertEquals(JSON.stringify(ev).includes("Ana"), false);
  assertEquals(JSON.stringify(ev).includes("Bia"), false);
});

Deno.test("cidade sem UF mostra só a cidade; sem cidade não mostra lugar", () => {
  assertEquals(manualPlace("Contagem", "MG"), "Contagem/MG");
  assertEquals(manualPlace("Contagem", ""), "Contagem");
  assertEquals(manualPlace("", "MG"), "");
  const semUf = manualUpdatePublic({ type: "passou_cidade", at: "2026-12-29T10:00:00Z", city: "Contagem" }, now, sanitize)!;
  assertEquals([semUf.city, semUf.state, semUf.detail], ["Contagem", undefined, "Seu pedido passou por Contagem e continua a caminho."]);
  const semCidade = manualUpdatePublic({ type: "atraso_rota", at: "2026-12-29T10:00:00Z", state: "MG" }, now, sanitize)!;
  assertEquals([semCidade.city, semCidade.state], [undefined, undefined]);
  // tipo geral nunca leva cidade, mesmo que venha gravada
  assertEquals(manualUpdatePublic({ type: "produto_reposicao", at: "2026-12-29T10:00:00Z", city: "Contagem", state: "MG" }, now, sanitize)!.city, undefined);
});

Deno.test("observação é texto puro, sem transportadora e com limite", () => {
  const ev = manualUpdatePublic({ type: "atraso_rota", at: "2026-12-29T10:00:00Z", note: '<b>Os Correios</b> atrasaram\n<script>alert(1)</script> ' + "a".repeat(400) }, now, sanitize)!;
  assertEquals(/[<>]/.test(ev.note!), false);
  assertEquals(/correios/i.test(ev.note!), false);
  assertEquals(ev.note!.length <= 300, true);
});

Deno.test("motivo da tentativa muda o texto; data futura nunca passa de agora", () => {
  const ev = manualUpdatePublic({ type: "tentativa_entrega", reason: "ausente", at: "2027-01-05T10:00:00Z" }, now, sanitize)!;
  assertEquals(ev.detail.includes("não encontrou ninguém"), true);
  assertEquals(ev.at, now.toISOString());
});

Deno.test("avisos antigos continuam com o mesmo texto de antes", () => {
  for (const [type, old] of Object.entries(INCIDENT_LABEL)) {
    const ev = manualUpdatePublic({ id: "x", type, at: "2026-12-03T16:58:25.837+00:00" } as never, now, sanitize)!;
    assertEquals([ev.title, ev.detail], [old.title, old.detail]);
  }
  assertEquals(manualUpdatesOf({ incidents: [], incident_type: "atraso_rota", incident_at: "2026-12-03T10:00:00Z" }).length, 1);
  assertEquals(manualUpdatePublic({ type: "entregue", at: "2026-12-03T10:00:00Z" }, now, sanitize), null);
});

Deno.test("nenhum texto para a cliente cita transportadora", () => {
  for (const def of Object.values(MANUAL_UPDATE_TYPES)) assertEquals(sanitize(def.title + " " + def.detail), def.title + " " + def.detail);
});

Deno.test("filtro do texto digitado tira a transportadora sem estragar palavras comuns", () => {
  const ev = manualUpdatePublic({ type: "avaria", at: "2026-12-29T10:00:00Z", city: "Pacajus", state: "CE", note: "O pacote azul amassou no SEDEX, a Jadlog avisou." }, now, sanitizeTyped)!;
  assertEquals(ev.city, "Pacajus");
  assertEquals(ev.note, "O pacote azul amassou no, a avisou.");
});
