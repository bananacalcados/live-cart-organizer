export type RegistrationRecord = Record<string, unknown> | null | undefined;

const REQUIRED_FIELDS = [
  "full_name", "cpf", "email", "whatsapp", "cep", "address",
  "address_number", "neighborhood", "city", "state",
] as const;

/** A ficha só pode ser reaproveitada quando tem todos os dados exigidos pela trava do carrinho. */
export function completeRegistration(reg: RegistrationRecord): boolean {
  if (!reg) return false;
  return REQUIRED_FIELDS.every((field) => String(reg[field] ?? "").trim().length > 0);
}
