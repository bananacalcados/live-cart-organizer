import { assert, assertEquals, assertThrows } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { decodeArquivo, looksLikeNfeXml, manifestOutcome, manifestPayload, mapNotas, searchWindow } from "./nfe-recebidas.ts";

const CH = "31261218301234000134550010000815241785825847";

Deno.test("só nota de mercadoria de terceiro entra; serviço e nota própria ficam de fora", () => {
  const { rows, ignoradas } = mapNotas([
    { Chave: "31277012219596170000109000000002045026128155174590", ModeloDocumento: 10, CnpjEmissor: "19596170000109", Status: 1 },
    { Chave: CH, ModeloDocumento: 55, Serie: "1", Numero: 81524, Valor: 1500.5, CnpjEmissor: "18301234000134", NomeEmissor: "DANPER", CnpjDestinatario: "16941125000156", Status: 1, DtEmissao: "2026-12-03T10:00:00", TipoParticipacao: 0 },
    { Chave: "31261216941125000156550010000027541037622464", ModeloDocumento: 55, CnpjEmissor: "16941125000156", Status: 1 },
    { Chave: CH.replace(/7$/, "8"), ModeloDocumento: 55, CnpjEmissor: "18301234000134", Status: 2, Serie: "SEM" },
  ], "16.941.125/0001-56");
  assertEquals([rows.length, ignoradas], [2, 2]);
  assertEquals([rows[0].numero, rows[0].serie, rows[0].valor_total, rows[0].situacao_nfe, rows[0].data_emissao, rows[0].papel],
    [81524, 1, 1500.5, "autorizada", "2026-12-03T10:00:00-03:00", "destinatario"]);
  assertEquals([rows[1].situacao_nfe, rows[1].serie], ["conferir", 1]);
});

Deno.test("manifestação usa o contrato do Brasil NFe e exige justificativa na operação não realizada", () => {
  assertEquals(manifestPayload("ciencia", CH, true), { TipoAmbiente: 1, TipoManifestacao: 2, Chave: CH });
  assertEquals(manifestPayload("confirmacao", CH, false).TipoManifestacao, 1);
  assertEquals(manifestPayload("desconhecimento", CH, true).TipoManifestacao, 3);
  assertThrows(() => manifestPayload("nao_realizada", CH, true, "curta"));
  assertEquals(manifestPayload("nao_realizada", CH, true, "Mercadoria não foi recebida").Justificativa, "Mercadoria não foi recebida");
  assertThrows(() => manifestPayload("ciencia", "123", true));
  assertThrows(() => manifestPayload("outra", CH, true));
});

Deno.test("só Status 1 conta como manifestação registrada", () => {
  assertEquals(manifestOutcome(true, { Status: 1, NuProtocolo: "891000000000002" }), { ok: true, protocolo: "891000000000002", motivo: null });
  assert(!manifestOutcome(true, { Status: 3, Error: "Rejeição 596", NuProtocolo: "1" }).ok);
  assertEquals(manifestOutcome(true, { Status: 3, Error: "Rejeição 596", NuProtocolo: "1" }).protocolo, null);
  assert(!manifestOutcome(false, { Status: 1 }).ok);
});

Deno.test("a busca sempre cobre os últimos 90 dias", () => {
  const now = new Date("2026-12-17T12:00:00Z");
  assertEquals(searchWindow(now), { DtInicio: "2026-09-18T12:00:00.000Z", DtFim: "2026-12-17T12:00:00.000Z" });
});

Deno.test("arquivo vazio do provedor não vira XML", () => {
  assertEquals(decodeArquivo('""'), null);
  const xml = `<?xml version="1.0"?><nfeProc versao="4.00"><NFe></NFe></nfeProc>`;
  const b = decodeArquivo(JSON.stringify(btoa(xml)))!;
  assert(looksLikeNfeXml(b));
  assert(!looksLikeNfeXml(decodeArquivo(btoa("%PDF-1.4 conteúdo qualquer de um arquivo que não é nota fiscal"))!));
});
