import { assertEquals } from "jsr:@std/assert@1";
import { distinctSupportCustomerNames, supportPhoneDddKey, supportSalesMatchingName } from "./support-phone.ts";

Deno.test("telefone do suporte usa DDD + 8 dígitos com 55 e nono dígito opcionais", () => {
  assertEquals(supportPhoneDddKey("+55 (37) 99918-7974"), "3799187974");
  assertEquals(supportPhoneDddKey("553799187974"), "3799187974");
  assertEquals(supportPhoneDddKey("3799187974"), "3799187974");
  assertEquals(supportPhoneDddKey("3799187974"), supportPhoneDddKey("5537999187974"));
  assertEquals(supportPhoneDddKey("999187974"), null);
});

Deno.test("nomes diferentes exigem confirmação e a resposta escolhe só uma pessoa", () => {
  const rows = [{ customer_name: "Sandra A G Ferreira" }, { customer_name: "Maria Silva" }];
  assertEquals(distinctSupportCustomerNames(rows).length, 2);
  assertEquals(supportSalesMatchingName(rows, "Sou a Sandra A G Ferreira").length, 1);
  assertEquals(supportSalesMatchingName(rows, "Sandra").length, 0);
  assertEquals(supportSalesMatchingName(rows, "Sandra S").length, 0);
});
