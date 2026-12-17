import { supabase } from "@/integrations/supabase/client";

// Escala 5x2: a tela só lê por escala_mes e grava por RPC; regras e permissões ficam no banco.
export type Funcao = "gerente" | "salao" | "live_apresentadora" | "live_whatsapp" | "live_anotador" | "expedicao" | "administrativo" | "caixa";
export const FUNCAO_LABEL: Record<Funcao, string> = {
  gerente: "Gerente", salao: "Salão", live_apresentadora: "Live · apresentadora", live_whatsapp: "Live · WhatsApp",
  live_anotador: "Live · anotadora", expedicao: "Expedição", administrativo: "Administrativo", caixa: "Caixa",
};
export type TipoExcecao = "troca_folga" | "cobertura" | "atestado" | "ferias" | "falta" | "hora_extra" | "evento_especial" | "folga";
export const TIPO_LABEL: Record<TipoExcecao | "base", string> = {
  base: "Horário fixo", troca_folga: "Trabalha (troca de folga)", cobertura: "Cobertura", atestado: "Atestado", ferias: "Férias",
  falta: "Falta", hora_extra: "Hora extra", evento_especial: "Evento especial", folga: "Folga",
};
export const SEM_TURNO: TipoExcecao[] = ["atestado", "ferias", "falta", "folga"];

export interface EscalaFuncionario {
  id: string; nome: string; loja_principal_id: string; lojas_permitidas: string[]; horas_semanais_max: number; max_dias_semana: number;
  funcoes: Funcao[]; disponibilidade_flexivel: boolean; tem_login: boolean; login_email?: string | null;
}
export interface EscalaTurno {
  funcionario_id: string; data: string; trabalha: boolean; tipo: TipoExcecao | "base"; fonte: "base" | "excecao" | "alteracao";
  loja_id: string | null; entrada: string | null; saida: string | null; almoco_min: number; almoco_inicio: string | null; liquido_min: number; base_min: number;
}
export interface EscalaPendente { id: string; funcionario_id: string; data: string; tipo: TipoExcecao; loja_id: string | null; entrada: string | null; saida: string | null; motivo: string | null }
export interface EscalaMes {
  permissoes: { admin: boolean; lojas_gerente: string[]; pode_editar: boolean; hora_extra_exige_admin: boolean };
  lojas: { id: string; nome: string }[];
  funcionarios: EscalaFuncionario[];
  turnos: EscalaTurno[];
  pendentes: EscalaPendente[];
  dias_especiais: { data: string; loja_id: string | null; titulo: string; loja_fechada?: boolean }[];
  lives: { dia_semana: number; inicio: string; fim: string }[];
  minimos: { loja_id: string; dia_semana: number; minimo: number; inicio: string; fim: string; funcao: string | null }[];
}
export interface Violacao { regra: string; gravidade: "bloqueio" | "aviso"; funcionario_id: string | null; pessoa: string | null; data: string | null; loja_id: string | null; mensagem: string; nova?: boolean }
export interface Validacao {
  semana: string; bloqueios: number; avisos: number; novos_bloqueios?: number; novos_avisos?: number; violacoes: Violacao[];
  pessoas: { funcionario_id: string; nome: string; minutos: number; horas_max: number; dias: number; dias_max: number; extra_minutos: number; repousos?: number; domingo?: boolean }[];
  lojas: { loja_id: string; data: string; presentes: number; minimo: number }[];
}
export interface Alteracao {
  funcionario_id: string; data: string; tipo?: TipoExcecao; remover?: boolean; loja_id?: string | null;
  entrada?: string | null; saida?: string | null; almoco_min?: number; almoco_inicio?: string | null; motivo?: string | null;
}
export interface SalvarResultado { ok: boolean; motivo?: "bloqueios" | "justificativa"; salvos?: number; pendentes_aprovacao?: number; validacoes?: Validacao[] }

// Datas locais em YYYY-MM-DD, sem fuso.
export const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
export const parseIso = (s: string) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
export const addDays = (s: string, n: number) => { const d = parseIso(s); d.setDate(d.getDate() + n); return iso(d); };
export const isoDow = (s: string) => { const w = parseIso(s).getDay(); return w === 0 ? 7 : w; };
export const mondayOf = (s: string) => addDays(s, 1 - isoDow(s));
export const DIA_CURTO = ["", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb", "Dom"];
export const fmtDia = (s: string) => `${DIA_CURTO[isoDow(s)]} ${s.slice(8, 10)}/${s.slice(5, 7)}`;
export const fmtHoras = (min: number) => { const h = Math.floor(min / 60), m = Math.round(min % 60); return m ? `${h}h${String(m).padStart(2, "0")}` : `${h}h`; };

// Opção "Trabalho" numa data: folga na base vira troca de folga; dia que já é de trabalho vira ajuste (cobertura).
export const tipoTrabalho = (t?: Pick<EscalaTurno, "base_min">): TipoExcecao => ((t?.base_min ?? 0) > 0 ? "cobertura" : "troca_folga");
// Primeira data, a partir de `aPartir`, que cai no dia da semana pedido (1 = segunda … 7 = domingo).
export const primeiraData = (aPartir: string, dow: number) => addDays(aPartir, (dow - isoDow(aPartir) + 7) % 7);
// Dia de loja fechada vale para a loja do registro, ou para todas quando o registro não tem loja.
export const lojaFechada = (dias: EscalaMes["dias_especiais"], data: string, lojaId: string) =>
  dias.some((x) => x.data === data && !!x.loja_fechada && (!x.loja_id || x.loja_id === lojaId));

export type CellKind = "trabalho" | "folga" | "live" | "cobertura" | "ferias" | "atestado" | "hora_extra" | "falta" | "evento";
const LIVE_FUNCOES: Funcao[] = ["live_apresentadora", "live_whatsapp", "live_anotador"];
export function cellKind(t: EscalaTurno | undefined, f: EscalaFuncionario, liveDias: Set<number>): CellKind {
  if (!t) return "folga";
  if (t.tipo === "ferias") return "ferias";
  if (t.tipo === "atestado") return "atestado";
  if (t.tipo === "falta") return "falta";
  if (!t.trabalha) return "folga";
  if (t.tipo === "hora_extra") return "hora_extra";
  if (t.loja_id && t.loja_id !== f.loja_principal_id) return "cobertura";
  if (t.tipo === "evento_especial") return "evento";
  if (liveDias.has(isoDow(t.data)) && f.funcoes.some((x) => LIVE_FUNCOES.includes(x))) return "live";
  return "trabalho";
}

async function rpc<T>(fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await (supabase.rpc as any)(fn, args);
  if (error) throw new Error(error.message || "Não foi possível concluir.");
  return data as T;
}
export const escalaApi = {
  mes: (inicio: string, fim: string, loja: string | null) => rpc<EscalaMes>("escala_mes", { p_inicio: inicio, p_fim: fim, p_loja_id: loja }),
  validar: (semana: string, alteracoes: Alteracao[] = []) => rpc<Validacao>("escala_validar", { p_semana: semana, p_alteracoes: alteracoes }),
  salvar: (alteracoes: Alteracao[], justificativa: string | null) => rpc<SalvarResultado>("escala_salvar", { p_alteracoes: alteracoes, p_justificativa: justificativa, p_origem: "manual" }),
  aprovar: (id: string, aprovar: boolean) => rpc<SalvarResultado>("escala_aprovar_excecao", { p_id: id, p_aprovar: aprovar }),
  base: (a: { funcionario_id: string; dia_semana: number; a_partir: string; folga: boolean; loja_id: string | null; entrada: string | null; saida: string | null; almoco_min: number; almoco_inicio: string | null; justificativa: string | null }) =>
    rpc<SalvarResultado>("escala_base_salvar", { p_funcionario_id: a.funcionario_id, p_dia_semana: a.dia_semana, p_a_partir: a.a_partir, p_folga: a.folga,
      p_loja_id: a.loja_id, p_entrada: a.entrada, p_saida: a.saida, p_almoco_min: a.almoco_min, p_almoco_inicio: a.almoco_inicio, p_justificativa: a.justificativa }),
  diaEspecial: (data: string, titulo: string, loja: string | null, remover: boolean, lojaFechada = false) =>
    rpc<{ ok: boolean }>("escala_dia_especial", { p_data: data, p_titulo: titulo, p_loja_id: loja, p_remover: remover, p_loja_fechada: lojaFechada }),
  funcionario: (p: Record<string, unknown>) => rpc<{ ok: boolean }>("escala_funcionario_salvar", { p }),
};
