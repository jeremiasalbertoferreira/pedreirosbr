/**
 * Um único caminho de cálculo para o navegador e para o servidor.
 *
 * O servidor refaz a conta com as medidas recebidas e monta ele mesmo o texto
 * que vai para o WhatsApp. Assim, nenhuma mensagem enviada pelo número oficial
 * contém texto livre escrito por quem preencheu o formulário.
 */
import type { ServicoCalc } from "../../oficios/types";
import type { UFData } from "../data/ufs";
import { brlFmt } from "../format";
import { calcBanheiro, calcMuro, calcPintura, calcReboco, calcTelhado, type ResultadoCalc } from "./engines";

export type ValoresCalc = Record<string, number | string>;

/** Mensagem de erro de validação, ou null quando as medidas estão dentro dos limites do serviço. */
export function erroDeMedidas(servico: ServicoCalc, valores: ValoresCalc): string | null {
  for (const campo of servico.campos) {
    if (campo.tipo === "numero") {
      const value = Number(valores[campo.id]);
      if (!Number.isFinite(value) || value < (campo.min ?? 0.01) || value > (campo.max ?? 1000000)) {
        return `Confira ${campo.label.toLowerCase()}: informe um valor entre ${campo.min ?? 0.01} e ${campo.max ?? 1000000}.`;
      }
    } else if (!campo.opcoes?.some((o) => o.valor === valores[campo.id])) {
      return `Confira ${campo.label.toLowerCase()}.`;
    }
  }
  return null;
}

export function calcularServico(servico: ServicoCalc, valores: ValoresCalc, uf: UFData): ResultadoCalc {
  const erro = erroDeMedidas(servico, valores);
  if (erro) throw new Error(erro);
  const num = (id: string) => Number(valores[id]) || 0;
  const fator = (id: string) => {
    const campo = servico.campos.find((c) => c.id === id);
    return campo?.opcoes?.find((o) => o.valor === valores[id])?.fator ?? 1;
  };
  switch (servico.engine) {
    case "reboco": return calcReboco(num("area"), fator("acabamento"), uf);
    case "muro": return calcMuro(num("comprimento"), num("altura"), fator("material"), uf);
    case "pintura": return calcPintura(num("area"), num("demaos") || 2, fator("tipo"), uf);
    case "telhado": return calcTelhado(num("area"), fator("telha"), uf);
    case "banheiro": return calcBanheiro(num("area"), fator("padrao"), uf);
  }
}

export function resumoDoResultado(servico: ServicoCalc, nomeTerritorio: string, r: ResultadoCalc): string {
  return `${servico.nome} em ${nomeTerritorio}: ${brlFmt(r.totalMin)}–${brlFmt(r.totalMax)} (${r.areaEfetiva.toFixed(0)} m²)`;
}

export function materiaisDoResultado(r: ResultadoCalc): string {
  return r.materiais.map((m) => `${m.nome}: ${m.quantidade} ${m.unidade} — ${brlFmt(m.custoTotal)}`).join("\n");
}

/**
 * Lê as medidas enviadas pelo navegador aceitando só os campos do serviço,
 * e só números ou opções conhecidas. Qualquer outra coisa é descartada.
 */
export function valoresDoPedido(servico: ServicoCalc, entrada: unknown): ValoresCalc | null {
  if (!entrada || typeof entrada !== "object" || Array.isArray(entrada)) return null;
  const bruto = entrada as Record<string, unknown>;
  const valores: ValoresCalc = {};
  for (const campo of servico.campos) {
    const v = bruto[campo.id];
    if (campo.tipo === "numero") {
      if (typeof v !== "number" || !Number.isFinite(v)) return null;
      valores[campo.id] = v;
    } else {
      if (typeof v !== "string") return null;
      valores[campo.id] = v;
    }
  }
  return erroDeMedidas(servico, valores) ? null : valores;
}
