import type { ResultadoCalc } from "../calc/engines";
import type { ResultadoQ, ValoresQ } from "../quantidades";
import { termoDeBusca, type MaterialBusca } from "./afiliados";

/** Termo de busca por tipo de peça de alvenaria (valores do campo "peca" da calculadora de tijolos). */
const PECA_TERMO: Record<string, string> = {
  "ceramico-9x19x19": "bloco cerâmico 9x19x19",
  "ceramico-9x19x29": "bloco cerâmico 9x19x29",
  "ceramico-11x19x29": "bloco cerâmico 11,5x19x29",
  "ceramico-14x19x29": "bloco cerâmico 14x19x29",
  "concreto-9x19x39": "bloco de concreto 9x19x39",
  "concreto-14x19x39": "bloco de concreto 14x19x39",
  "concreto-19x19x39": "bloco de concreto 19x19x39",
  "macico-meia-vez": "tijolo maciço 5x10x20",
  "macico-uma-vez": "tijolo maciço 5x10x20",
};

const GRANEL_TERMO: Record<string, string> = { areia: "areia média lavada", brita: "brita 1" };

const linha = (r: ResultadoQ, rotulo: string) => r.linhas.find((l) => l.rotulo === rotulo)?.valor;
const num = (v: ValoresQ, id: string) => Number(v[id]) || 0;
const medida = (n: number) => String(Math.round(n * 10) / 10).replace(".", ",");

/**
 * Materiais a procurar nas lojas a partir do que a calculadora de quantidade calculou.
 * Sem preço e sem promessa de estoque: só o termo de busca e a quantidade que a própria conta mostrou.
 * Calculadoras sem material comprável em loja online (inclinação, escada, m², terra a granel) devolvem vazio.
 */
export function materiaisDaQuantidade(slug: string, v: ValoresQ, r: ResultadoQ): MaterialBusca[] {
  switch (slug) {
    case "tijolos-e-blocos": {
      const peca = String(v.peca);
      return [
        { rotulo: "Peças de alvenaria", termo: PECA_TERMO[peca] ?? "bloco cerâmico", quantidade: r.principal.valor },
        { rotulo: "Argamassa de assentamento", termo: "argamassa de assentamento", quantidade: linha(r, "Argamassa de assentamento (volume das juntas)") },
        { rotulo: "Cimento", termo: "cimento CP II 50kg" },
      ];
    }
    case "concreto":
      return [
        { rotulo: "Cimento", termo: "cimento CP II 50kg", quantidade: linha(r, "Cimento estimado") },
        { rotulo: "Areia", termo: "areia média lavada" },
        { rotulo: "Brita", termo: "brita 1" },
      ];
    case "pisos-e-azulejos": {
      const c = medida(num(v, "pecaC")), l = medida(num(v, "pecaL"));
      const itens: MaterialBusca[] = [
        { rotulo: `Piso ou revestimento ${c} × ${l} cm`, termo: `revestimento ${c.replace(",", ".")}x${l.replace(",", ".")}`, quantidade: linha(r, "Caixas") },
        { rotulo: "Argamassa colante", termo: "argamassa colante AC-II" },
        { rotulo: "Rejunte", termo: "rejunte", quantidade: linha(r, "Rejunte estimado") },
        { rotulo: "Espaçadores (cruzetas)", termo: "espaçador cruzeta piso" },
      ];
      if (num(v, "rodape") > 0) itens.push({ rotulo: "Rodapé", termo: "rodapé", quantidade: linha(r, "Rodapé") });
      return itens;
    }
    case "telhas":
      return [
        { rotulo: "Telhas", termo: "telha", quantidade: r.principal.valor },
        { rotulo: "Cumeeiras", termo: "cumeeira telha", quantidade: linha(r, "Cumeeiras") },
      ];
    case "drywall":
      return [
        { rotulo: "Chapas de drywall", termo: "chapa drywall", quantidade: r.principal.valor },
        { rotulo: "Montantes", termo: "montante drywall", quantidade: linha(r, "Montantes, na altura da parede") },
        { rotulo: "Guias", termo: "guia drywall", quantidade: linha(r, "Guias de piso e teto") },
        { rotulo: "Parafusos para drywall", termo: "parafuso drywall" },
        { rotulo: "Fita e massa para juntas", termo: "fita telada massa drywall" },
      ];
    case "areia-brita-e-terra": {
      const termo = GRANEL_TERMO[String(v.material)];
      // Areia e brita também são vendidas ensacadas para pequenos serviços; terra a granel não entra.
      return termo ? [{ rotulo: `${String(v.material) === "areia" ? "Areia" : "Brita"} ensacada, para pequenos serviços`, termo, quantidade: r.principal.valor }] : [];
    }
    case "contrapiso":
      return [
        { rotulo: "Argamassa para contrapiso", termo: "argamassa contrapiso", quantidade: r.principal.valor },
        { rotulo: "Cimento", termo: "cimento CP II 50kg" },
      ];
    case "forro-pvc":
      return [
        { rotulo: "Réguas de forro de PVC", termo: `forro pvc régua ${medida(num(v, "reguaLargura")).replace(",", ".")} cm`, quantidade: r.principal.valor },
        { rotulo: "Rodaforro", termo: "rodaforro pvc", quantidade: linha(r, "Rodaforro") },
      ];
    case "cerca": {
      const tela = String(v.fechamento) === "tela";
      return [
        { rotulo: "Mourões", termo: "mourão cerca", quantidade: r.principal.valor },
        tela
          ? { rotulo: "Tela", termo: "tela para cerca", quantidade: r.linhas[1]?.valor }
          : { rotulo: "Arame", termo: "arame farpado rolo", quantidade: r.linhas[1]?.valor },
      ];
    }
    default:
      return [];
  }
}

/** Materiais da calculadora de serviço (reboco, muro, pintura, telhado, banheiro): os itens do próprio resultado. */
export function materiaisDoServico(r: ResultadoCalc): MaterialBusca[] {
  return r.materiais
    .filter((m) => m.unidade !== "kit" && m.quantidade > 0)
    .slice(0, 5)
    .map((m) => ({
      rotulo: m.nome.replace(/\s*\([^)]*\)/g, ""),
      termo: termoDeBusca(m.nome),
      quantidade: `${m.quantidade.toLocaleString("pt-BR")} ${m.unidade}`,
    }));
}
