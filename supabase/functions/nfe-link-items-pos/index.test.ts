import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { alreadyEntered, entryReason } from "./entryGuard.ts";
const inv = { invoice_number: "1234", nfe_key: "K" };
Deno.test("motivo usa nota + item", () => { assertEquals(entryReason(inv, { id: "a", line_number: 3 }), "Entrada NF 1234 item 3"); });
Deno.test("item já vinculado → não soma", () => { assert(alreadyEntered({ id: "a", linked_at: "2026-11-01" }, "x", new Set())); });
Deno.test("ajuste já lançado → não soma", () => {
  const r = entryReason(inv, { id: "a", line_number: 3 });
  assert(alreadyEntered({ id: "a", line_number: 3 }, r, new Set([r])));
});
Deno.test("item novo → soma", () => { assert(!alreadyEntered({ id: "a", line_number: 3 }, "Entrada NF 1234 item 3", new Set())); });
Deno.test("ajuste gravado antes do update de estoque", async () => {
  const src = await Deno.readTextFile(new URL("./index.ts", import.meta.url));
  const adj = src.indexOf('from("pos_stock_adjustments").insert'); const up = src.indexOf("patch.stock = prev + entryStock");
  assert(adj > 0 && up > adj);
});

import { parentBaseName, pickBarcode, likeExact } from "./naming.ts";
Deno.test("nome do pai vem do cadastro; sem cadastro, tira cor e tamanho mesmo em 'NOME - 34 - Verde'", () => {
  assertEquals(parentBaseName("7208.101 PAPETE MANUELLA - 34 - Verde", "7208.101 PAPETE MANUELLA", "Verde", "34"), "7208.101 PAPETE MANUELLA");
  assertEquals(parentBaseName("7208.101 PAPETE MANUELLA - 34 - Verde", null, "Verde", "34"), "7208.101 PAPETE MANUELLA");
  assertEquals(parentBaseName("Sandália Lia - Preto 37", null, "Preto", "37"), "Sandália Lia");
  assertEquals(parentBaseName("Sandália Lia - Azul Bebê - 33/34", null, "Azul Bebê", "33/34"), "Sandália Lia");
  assertEquals(parentBaseName("Sandália Lia", null, "Preto", "37"), "Sandália Lia");
});
Deno.test("código de barras: um só por linha, reaproveita o que já existe", () => {
  let n = 0; const gen = () => `G${++n}`;
  assertEquals(pickBarcode("7891234567895", "A", "B", gen), "7891234567895");
  assertEquals(pickBarcode(null, "A", "B", gen), "A");
  assertEquals(pickBarcode("SEM GTIN", null, "B", gen), "B");
  assertEquals(pickBarcode(null, null, null, gen), "G1");
  assertEquals(n, 1);
  assertEquals(likeExact("50%_a"), "50\\%\\_a");
});
Deno.test("o código não é sorteado dentro do laço das lojas e o cadastro vem antes do PDV", async () => {
  const src = await Deno.readTextFile(new URL("./index.ts", import.meta.url));
  const loop = src.indexOf("for (const store of targetStores)");
  assert(loop > 0 && src.indexOf("generateEan13", loop) < 0);
  assert(src.indexOf('from("product_variants").insert') < loop);
});
