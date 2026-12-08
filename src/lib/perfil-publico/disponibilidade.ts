/**
 * Disponibilidade do perfil — SÓ DE EXIBIÇÃO (fase 2). Não influencia a distribuição de pedidos.
 *
 * Dois campos: uma data "disponível a partir de" e os dias da semana atendidos. A página mostra
 * "atualizado em" e OCULTA a disponibilidade se tiver mais de 30 dias sem atualização (evita
 * mostrar informação velha). Edição pelo WhatsApp (DISPONIVEL / DIAS) ou pela página de edição.
 */

/** Dias da semana, na ordem de exibição. */
export const DIAS_SEMANA = ["seg", "ter", "qua", "qui", "sex", "sab", "dom"] as const;
export type DiaSemana = (typeof DIAS_SEMANA)[number];

const DIAS_VISIVEL_MAX_MS = 30 * 24 * 60 * 60 * 1000;

const DIAS_LABEL: Record<DiaSemana, string> = {
  seg: "Segunda", ter: "Terça", qua: "Quarta", qui: "Quinta", sex: "Sexta", sab: "Sábado", dom: "Domingo",
};

const semAcento = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();

// Termos reconhecidos por dia (tolerante a acento, maiúscula e abreviação).
const DIAS_TERMOS: Record<DiaSemana, string[]> = {
  seg: ["seg", "segunda", "segundas", "segunda-feira", "2a", "2"],
  ter: ["ter", "terca", "tercas", "terca-feira", "3a", "3"],
  qua: ["qua", "quarta", "quartas", "quarta-feira", "4a", "4"],
  qui: ["qui", "quinta", "quintas", "quinta-feira", "5a", "5"],
  sex: ["sex", "sexta", "sextas", "sexta-feira", "6a", "6"],
  sab: ["sab", "sabado", "sabados", "7"],
  dom: ["dom", "domingo", "domingos", "1"],
};

/**
 * Lê "seg,ter,qua" (ou "segunda a sexta", "seg ter qua", "dias úteis") e devolve os dias reconhecidos,
 * sem repetição e na ordem da semana. "dias uteis" = seg a sex; "todos os dias" = todos.
 */
export function interpretarDias(texto: string): { dias: DiaSemana[]; desconhecidos: string[] } {
  const base = semAcento(texto);
  if (/\btodos\b/.test(base) || /\btodo dia\b/.test(base) || /\btodos os dias\b/.test(base)) {
    return { dias: [...DIAS_SEMANA], desconhecidos: [] };
  }
  if (/\buteis\b/.test(base) || /\butil\b/.test(base) || /\bcomercial\b/.test(base)) {
    return { dias: ["seg", "ter", "qua", "qui", "sex"], desconhecidos: [] };
  }
  // "seg a sex" / "segunda a sexta": intervalo inclusivo.
  const intervalo = /(\S+)\s+a(?:te)?\s+(\S+)/.exec(base);
  if (intervalo) {
    const ini = diaDeTermo(intervalo[1]);
    const fim = diaDeTermo(intervalo[2]);
    if (ini && fim) {
      const i = DIAS_SEMANA.indexOf(ini);
      const f = DIAS_SEMANA.indexOf(fim);
      if (i <= f) return { dias: DIAS_SEMANA.slice(i, f + 1), desconhecidos: [] };
    }
  }
  const partes = base.split(/[,;/\n]| e | & |\+|\s+/).map((p) => p.trim()).filter(Boolean);
  const dias = new Set<DiaSemana>();
  const desconhecidos: string[] = [];
  for (const parte of partes.slice(0, 30)) {
    const d = diaDeTermo(parte);
    if (d) dias.add(d);
    else if (!/^(feira|a|as|os|de|e)$/.test(parte)) desconhecidos.push(parte.slice(0, 20));
  }
  return { dias: DIAS_SEMANA.filter((d) => dias.has(d)), desconhecidos };
}

function diaDeTermo(parte: string): DiaSemana | null {
  const p = semAcento(parte).replace(/[.º°]/g, "");
  for (const dia of DIAS_SEMANA) if (DIAS_TERMOS[dia].includes(p)) return dia;
  return null;
}

/** Nomes legíveis dos dias guardados, na ordem da semana (ids desconhecidos somem). */
export function nomesDias(dias: readonly string[]): string[] {
  return DIAS_SEMANA.filter((d) => dias.includes(d)).map((d) => DIAS_LABEL[d]);
}

/**
 * Lê "HOJE" ou "dd/mm" (ou "dd/mm/aaaa") e devolve uma data (meia-noite local). Sem ano, usa o ano
 * corrente; se a data já passou há mais de um dia, assume o próximo ano (uma disponibilidade futura).
 * Devolve null se não entender ou a data for inválida.
 */
export function interpretarData(texto: string, agora: Date = new Date()): Date | null {
  const t = semAcento(texto);
  if (t === "hoje" || t === "ja" || t === "agora" || t === "imediato" || t === "imediata" || t === "disponivel") {
    return new Date(agora.getFullYear(), agora.getMonth(), agora.getDate());
  }
  const m = /^(\d{1,2})\s*[/.-]\s*(\d{1,2})(?:\s*[/.-]\s*(\d{2,4}))?$/.exec(t);
  if (!m) return null;
  const dia = Number(m[1]);
  const mes = Number(m[2]);
  let ano = m[3] ? Number(m[3]) : agora.getFullYear();
  if (ano < 100) ano += 2000;
  if (dia < 1 || dia > 31 || mes < 1 || mes > 12) return null;
  let data = new Date(ano, mes - 1, dia);
  // Rejeita data inexistente (ex.: 31/02 vira março).
  if (data.getDate() !== dia || data.getMonth() !== mes - 1) return null;
  const hoje = new Date(agora.getFullYear(), agora.getMonth(), agora.getDate());
  if (!m[3] && data.getTime() < hoje.getTime() - 24 * 60 * 60 * 1000) {
    data = new Date(ano + 1, mes - 1, dia);
  }
  return data;
}

/** A disponibilidade só aparece na página se foi atualizada há no máximo 30 dias. Fail-closed. */
export function disponibilidadeVisivel(atualizadaEm: Date | null | undefined, agora: Date = new Date()): boolean {
  if (!atualizadaEm) return false;
  return agora.getTime() - atualizadaEm.getTime() <= DIAS_VISIVEL_MAX_MS;
}

/** "a partir de 15/03" (dd/mm, ou dd/mm/aaaa se não for o ano corrente). */
export function formatarDataDisponivel(data: Date, agora: Date = new Date()): string {
  const dd = String(data.getDate()).padStart(2, "0");
  const mm = String(data.getMonth() + 1).padStart(2, "0");
  return data.getFullYear() === agora.getFullYear() ? `${dd}/${mm}` : `${dd}/${mm}/${data.getFullYear()}`;
}
