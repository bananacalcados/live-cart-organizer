import { assertEquals } from "https://deno.land/std@0.168.0/testing/asserts.ts";
import { completeRegistration } from "./registration.ts";

const complete = {
  full_name: "Cliente Teste",
  cpf: "12345678909",
  email: "cliente@example.com",
  whatsapp: "5533999999999",
  cep: "35000000",
  address: "Rua A",
  address_number: "10",
  complement: "",
  neighborhood: "Centro",
  city: "Governador Valadares",
  state: "MG",
};

Deno.test("cadastro reaproveitado precisa ter todos os dados da entrega", () => {
  assertEquals(completeRegistration(complete), true);
  assertEquals(completeRegistration({ ...complete, email: " " }), false);
  assertEquals(completeRegistration({ ...complete, address_number: "" }), false);
  assertEquals(completeRegistration(null), false);
});
