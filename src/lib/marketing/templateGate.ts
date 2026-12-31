// Categoria dos modelos da Meta nas telas: etiqueta, conferência na hora e autorização de marketing.
// A decisão que vale é sempre a do servidor (porteiro); aqui só mostramos e pedimos a conferência.
import { supabase } from "@/integrations/supabase/client";

export type TemplateCategory = "UTILITY" | "MARKETING" | "AUTHENTICATION" | string;

export function categoryInfo(category?: string | null): { label: string; tone: "utility" | "marketing" | "auth" | "unknown" } {
  const c = String(category || "").trim().toUpperCase();
  if (c === "UTILITY") return { label: "Utilidade", tone: "utility" };
  if (c === "MARKETING") return { label: "Marketing", tone: "marketing" };
  if (c === "AUTHENTICATION") return { label: "Autenticação", tone: "auth" };
  return { label: c ? c : "Sem categoria", tone: "unknown" };
}

export interface GateCheck {
  ok: boolean;
  allowed: boolean;
  category: string | null;
  status: string | null;
  message: string;
  /** true = a Meta não respondeu; não prova que o modelo mudou. */
  failed: boolean;
  /** true = este disparo/fluxo já tem autorização de marketing. */
  authorized: boolean;
  unitCostBrl: number | null;
}

export interface GateOrigin { kind: string; id: string }

/** Pergunta à Meta, agora, a categoria do modelo (não envia nada). */
export async function checkTemplateNow(input: {
  whatsappNumberId: string; templateName: string; language?: string | null; origin?: GateOrigin | null;
}): Promise<GateCheck> {
  const fail = (message: string): GateCheck => ({ ok: false, allowed: false, category: null, status: null, message, failed: true, authorized: false, unitCostBrl: null });
  try {
    const { data, error } = await supabase.functions.invoke("meta-template-category-check", {
      body: { action: "check", whatsappNumberId: input.whatsappNumberId, templateName: input.templateName, language: input.language || "pt_BR", origin: input.origin || undefined },
    });
    if (error || !data?.ok) return fail("Não foi possível conferir a categoria na Meta agora. Tente de novo em instantes.");
    return {
      ok: true, allowed: !!data.allowed, category: data.category ?? null, status: data.status ?? null, message: data.message || "",
      failed: !!data.failed, authorized: !!data.authorized, unitCostBrl: data.unitCostBrl ?? null,
    };
  } catch {
    return fail("Não foi possível conferir a categoria na Meta agora. Tente de novo em instantes.");
  }
}

/** Liga/desliga a autorização de marketing de um disparo, fluxo ou campanha. Só administrador (o servidor confere). */
export async function setMarketingAuthorization(origin: GateOrigin, templateName: string, on: boolean): Promise<string | null> {
  const { error } = await supabase.rpc("meta_marketing_authorize", {
    p_origin_kind: origin.kind, p_origin_id: origin.id, p_template: templateName, p_on: on,
  });
  return error ? (error.message || "Não foi possível gravar a autorização.") : null;
}

export function estimatedCost(recipients: number, unitCostBrl: number | null): number | null {
  if (unitCostBrl == null || !Number.isFinite(recipients)) return null;
  return Math.max(0, recipients) * unitCostBrl;
}

/** Regra da tela para o botão de confirmar (o servidor repete a mesma regra ao enviar). */
export function canConfirmSend(input: { check: GateCheck | null; acknowledged: boolean; isAdmin: boolean }): { ok: boolean; needsAuthorization: boolean; reason: string } {
  const { check, acknowledged, isAdmin } = input;
  if (!check) return { ok: false, needsAuthorization: false, reason: "Conferindo a categoria na Meta…" };
  if (check.failed) return { ok: false, needsAuthorization: false, reason: check.message };
  const cat = String(check.category || "").toUpperCase();
  if (check.status !== "APPROVED") return { ok: false, needsAuthorization: false, reason: check.message || "O modelo não está aprovado na Meta." };
  if (cat === "UTILITY" || cat === "AUTHENTICATION") return { ok: true, needsAuthorization: false, reason: "" };
  if (cat !== "MARKETING") return { ok: false, needsAuthorization: false, reason: check.message || "Categoria não reconhecida." };
  if (!check.authorized && !isAdmin) return { ok: false, needsAuthorization: true, reason: "Só um administrador pode autorizar o envio como marketing." };
  if (!acknowledged) return { ok: false, needsAuthorization: !check.authorized, reason: "Marque que entende a cobrança como marketing." };
  return { ok: true, needsAuthorization: !check.authorized, reason: "" };
}
