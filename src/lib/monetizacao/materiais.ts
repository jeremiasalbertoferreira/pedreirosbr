import type { ItemMaterial, ResultadoCalc } from "../calc/engines";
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

/* ---------- Embalagens: o que dá para comprar numa loja online ---------- */

/** Areia e brita ensacadas: saco de 20 kg. A massa por m³ é a mesma da calculadora de areia, brita e terra (1,5 e 1,45 t/m³). */
const KG_SACO_GRANEL = 20;
const DENSIDADE_KG_M3: Record<string, number> = { areia: 1500, brita: 1450 };
/** Cimento por m³ de argamassa ou concreto: o valor usual de partida da calculadora de concreto (editável lá). */
const CIMENTO_KG_POR_M3 = 350;
const KG_SACO_CIMENTO = 50;

const GRANEL_TERMO: Record<string, { termo: string; curto: string; rotulo: string }> = {
  areia: { termo: "areia média lavada 20kg", curto: "areia média", rotulo: "Areia média lavada (saco de 20 kg)" },
  brita: { termo: "brita 1 20kg", curto: "brita 1", rotulo: "Brita 1 (saco de 20 kg)" },
};

const linha = (r: ResultadoQ, rotulo: string) => r.linhas.find((l) => l.rotulo === rotulo)?.valor;
const num = (v: ValoresQ, id: string) => Number(v[id]) || 0;
const medida = (n: number) => String(Math.round(n * 10) / 10).replace(".", ",");
const br = (n: number, casas = 2) => n.toLocaleString("pt-BR", { maximumFractionDigits: casas });
const teto = (x: number) => Math.ceil(x - 1e-9);

/** "1.234,5 m³" → 1234.5. Texto sem número → 0. */
export function numeroDoTexto(texto: string | undefined): number {
  const m = /-?\d[\d.]*(?:,\d+)?/.exec(texto ?? "");
  return m ? Number(m[0].replace(/\./g, "").replace(",", ".")) || 0 : 0;
}

const sacosGranel = (m3: number, material: string) => teto((m3 * (DENSIDADE_KG_M3[material] ?? 1500)) / KG_SACO_GRANEL);
const sacosCimento = (m3: number) => teto((m3 * CIMENTO_KG_POR_M3) / KG_SACO_CIMENTO);
const plural = (n: number, um: string, varios: string) => `${br(n, 0)} ${n === 1 ? um : varios}`;

const CIMENTO = { termo: "cimento CP II 50kg", curto: "cimento", rotulo: "Cimento CP II (saco de 50 kg)" };
const NOTA_CIMENTO = "estimativa com 350 kg de cimento por m³; confira o traço";

function cimentoDeArgamassa(m3: number, nota = NOTA_CIMENTO): MaterialBusca {
  return { ...CIMENTO, quantidade: m3 > 0 ? `≈ ${plural(sacosCimento(m3), "saco", "sacos")} de 50 kg (${nota})` : undefined };
}

/** Termo de busca da telha pelo número de telhas por m² (os valores usuais de catálogo citados na própria calculadora). */
function termoTelha(porM2: number): { termo: string; curto: string } {
  if (porM2 >= 24) return { termo: "telha colonial", curto: "telha colonial" };
  if (porM2 >= 15 && porM2 <= 17) return { termo: "telha cerâmica romana", curto: "telha cerâmica" };
  if (porM2 >= 11 && porM2 <= 13) return { termo: "telha americana", curto: "telha americana" };
  if (porM2 >= 10 && porM2 < 11) return { termo: "telha de concreto", curto: "telha de concreto" };
  return { termo: "telha", curto: "telha" };
}

/**
 * Materiais a procurar nas lojas a partir do que a calculadora de quantidade calculou.
 * Sem preço e sem promessa de estoque: só o termo de busca e a quantidade que a própria conta mostrou
 * (ou uma conversão para a embalagem de venda, sempre marcada como estimativa).
 * Calculadoras sem material comprável em loja online (inclinação, escada, m², terra a granel) devolvem vazio.
 */
export function materiaisDaQuantidade(slug: string, v: ValoresQ, r: ResultadoQ): MaterialBusca[] {
  switch (slug) {
    case "tijolos-e-blocos": {
      const peca = String(v.peca);
      const litros = numeroDoTexto(linha(r, "Argamassa de assentamento (volume das juntas)"));
      return [
        { rotulo: "Peças de alvenaria", curto: "blocos", termo: PECA_TERMO[peca] ?? "bloco cerâmico", quantidade: r.principal.valor },
        { rotulo: "Argamassa de assentamento", curto: "argamassa", termo: "argamassa de assentamento", quantidade: linha(r, "Argamassa de assentamento (volume das juntas)") },
        // O volume é o das juntas cheias; o consumo na obra costuma ser maior (a própria calculadora avisa).
        cimentoDeArgamassa(litros / 1000, "estimativa com 350 kg de cimento por m³ de argamassa; o consumo real costuma ser maior"),
      ];
    }
    case "concreto":
      return [
        { ...CIMENTO, quantidade: linha(r, "Cimento estimado") },
        { rotulo: "Areia média lavada (saco de 20 kg)", curto: "areia média", termo: GRANEL_TERMO.areia.termo },
        { rotulo: "Brita 1 (saco de 20 kg)", curto: "brita 1", termo: GRANEL_TERMO.brita.termo },
      ];
    case "pisos-e-azulejos": {
      const c = medida(num(v, "pecaC")), l = medida(num(v, "pecaL"));
      const itens: MaterialBusca[] = [
        { rotulo: `Piso ou revestimento ${c} × ${l} cm`, curto: "revestimento", termo: `revestimento ${c.replace(",", ".")}x${l.replace(",", ".")}`, quantidade: linha(r, "Caixas") },
        { rotulo: "Argamassa colante", curto: "argamassa colante", termo: "argamassa colante AC-II" },
        { rotulo: "Rejunte", curto: "rejunte", termo: "rejunte", quantidade: linha(r, "Rejunte estimado") },
        { rotulo: "Espaçadores (cruzetas)", curto: "cruzetas", termo: "espaçador cruzeta piso" },
      ];
      if (num(v, "rodape") > 0) itens.push({ rotulo: "Rodapé", curto: "rodapé", termo: "rodapé", quantidade: linha(r, "Rodapé") });
      return itens;
    }
    case "telhas": {
      const t = termoTelha(num(v, "porM2"));
      return [
        { rotulo: "Telhas", curto: t.curto, termo: t.termo, quantidade: r.principal.valor },
        { rotulo: "Cumeeiras", curto: "cumeeira", termo: "cumeeira telha", quantidade: linha(r, "Cumeeiras") },
      ];
    }
    case "drywall":
      return [
        { rotulo: "Chapas de drywall", curto: "chapas de drywall", termo: "chapa drywall", quantidade: r.principal.valor },
        { rotulo: "Montantes", curto: "montantes", termo: "montante drywall", quantidade: linha(r, "Montantes, na altura da parede") },
        { rotulo: "Guias", curto: "guias", termo: "guia drywall", quantidade: linha(r, "Guias de piso e teto") },
        { rotulo: "Parafusos para drywall", curto: "parafusos", termo: "parafuso drywall" },
        { rotulo: "Fita e massa para juntas", curto: "fita e massa", termo: "fita telada massa drywall" },
      ];
    case "areia-brita-e-terra": {
      const material = String(v.material);
      const g = GRANEL_TERMO[material];
      // Areia e brita também são vendidas ensacadas para pequenos serviços; terra a granel não entra.
      if (!g) return [];
      const m3 = numeroDoTexto(r.principal.valor);
      return [{
        rotulo: g.rotulo, curto: g.curto, termo: g.termo,
        quantidade: m3 > 0 ? `${r.principal.valor} ≈ ${plural(sacosGranel(m3, material), "saco", "sacos")} de 20 kg (estimativa, ${material === "areia" ? "1,5" : "1,45"} t/m³)` : r.principal.valor,
      }];
    }
    case "contrapiso": {
      const m3 = numeroDoTexto(r.principal.valor);
      return [
        { rotulo: "Argamassa para contrapiso", curto: "argamassa", termo: "argamassa contrapiso", quantidade: r.principal.valor },
        cimentoDeArgamassa(m3),
      ];
    }
    case "forro-pvc":
      return [
        { rotulo: "Réguas de forro de PVC", curto: "forro de PVC", termo: `forro pvc régua ${medida(num(v, "reguaLargura")).replace(",", ".")} cm`, quantidade: r.principal.valor },
        { rotulo: "Rodaforro", curto: "rodaforro", termo: "rodaforro pvc", quantidade: linha(r, "Rodaforro") },
      ];
    case "cerca": {
      const tela = String(v.fechamento) === "tela";
      return [
        { rotulo: "Mourões", curto: "mourões", termo: "mourão cerca", quantidade: r.principal.valor },
        tela
          ? { rotulo: "Tela", curto: "tela", termo: "tela para cerca", quantidade: r.linhas[1]?.valor }
          : { rotulo: "Arame", curto: "arame", termo: "arame farpado rolo", quantidade: r.linhas[1]?.valor },
      ];
    }
    default:
      return [];
  }
}

/* ---------- Calculadoras de serviço: itens do próprio resultado, traduzidos para o que se vende ---------- */

const qtd = (m: ItemMaterial) => `${br(m.quantidade)} ${m.unidade}`;

/** Traduz um item do orçamento de serviço em 0, 1 ou 2 buscas. Itens sem tradução usam o nome do item. */
function buscasDoItem(m: ItemMaterial): MaterialBusca[] {
  const n = m.nome;
  if (/^Cimento/i.test(n)) return [{ ...CIMENTO, quantidade: `${plural(teto(m.quantidade), "saco", "sacos")} de 50 kg` }];
  if (/^Areia/i.test(n)) {
    // O orçamento conta em m³; na loja online a areia vem em saco. A conversão fica explícita no texto.
    const sacos = sacosGranel(m.quantidade, "areia");
    return [{ ...GRANEL_TERMO.areia, quantidade: `${br(m.quantidade)} m³ ≈ ${plural(sacos, "saco", "sacos")} de 20 kg (estimativa, 1,5 t/m³)` }];
  }
  if (/^Cal hidratada/i.test(n)) return [{ rotulo: "Cal hidratada (saco de 20 kg)", curto: "cal hidratada", termo: "cal hidratada 20kg", quantidade: `${plural(teto(m.quantidade), "saco", "sacos")} de 20 kg` }];
  if (/^Aditivo/i.test(n)) return [{ rotulo: "Impermeabilizante para argamassa", curto: "impermeabilizante", termo: "impermeabilizante para argamassa", quantidade: `≈ ${br(m.quantidade, 1)} L` }];
  if (/^Bloco de concreto/i.test(n)) return [{ rotulo: "Blocos de concreto 14 × 19 × 39 cm", curto: "blocos de concreto", termo: "bloco de concreto 14x19x39", quantidade: `${br(m.quantidade, 0)} unidades` }];
  if (/^Tijolo cer/i.test(n)) return [{ rotulo: "Blocos cerâmicos 14 × 19 × 29 cm", curto: "blocos cerâmicos", termo: "bloco cerâmico 14x19x29", quantidade: `${br(m.quantidade, 0)} unidades` }];
  if (/^Vergalh/i.test(n)) return [{ rotulo: "Vergalhão 8 mm (barra de 12 m)", curto: "vergalhão", termo: "vergalhão 8mm 12m", quantidade: `${plural(teto(m.quantidade), "barra", "barras")} de 12 m` }];
  if (/^Concreto/i.test(n)) {
    // Concreto usinado não se compra em loja online: para a cinta e as colunas, a busca é pelos insumos de virar na obra.
    return [{ rotulo: "Brita 1 (saco de 20 kg), para a cinta e as colunas", curto: "brita 1", termo: GRANEL_TERMO.brita.termo }];
  }
  if (/^Tinta/i.test(n)) return [{ rotulo: "Tinta acrílica (lata de 18 L)", curto: "tinta", termo: "tinta acrílica 18l", quantidade: `${plural(teto(m.quantidade), "lata", "latas")} de 18 L` }];
  if (/^Selador/i.test(n)) return [{ rotulo: "Selador acrílico (galão de 3,6 L)", curto: "selador", termo: "selador acrílico 3,6l", quantidade: `${plural(teto(m.quantidade), "galão", "galões")} de 3,6 L` }];
  if (/^Massa corrida/i.test(n)) return [{ rotulo: "Massa corrida (saco de 25 kg)", curto: "massa corrida", termo: "massa corrida 25kg", quantidade: `${plural(teto(m.quantidade), "saco", "sacos")} de 25 kg` }];
  if (/^Lixas/i.test(n)) return [{ rotulo: "Rolo, fita crepe, lixa e lona", curto: "kit de pintura", termo: "kit pintura rolo fita crepe lixa lona" }];
  if (/^Telha fibro/i.test(n)) return [{ rotulo: "Telhas de fibrocimento 6 mm", curto: "telha de fibrocimento", termo: "telha fibrocimento 6mm", quantidade: `${plural(teto(m.quantidade), "chapa", "chapas")}` }];
  if (/^Telha met/i.test(n)) return [{ rotulo: "Telhas metálicas ou sanduíche", curto: "telha metálica", termo: "telha metálica", quantidade: `${br(m.quantidade)} m²` }];
  if (/^Telha cer/i.test(n)) return [{ rotulo: "Telhas cerâmicas", curto: "telha cerâmica", termo: "telha cerâmica", quantidade: `${br(m.quantidade, 0)} unidades` }];
  if (/^Caibros/i.test(n)) return [{ rotulo: "Caibros de madeira", curto: "caibros", termo: "caibro madeira", quantidade: `${br(m.quantidade)} m` }];
  if (/^Ripas/i.test(n)) return [{ rotulo: "Ripas de madeira", curto: "ripas", termo: "ripa madeira", quantidade: `${br(m.quantidade)} m` }];
  if (/^Manta subcobertura/i.test(n)) return [{ rotulo: "Manta de subcobertura", curto: "manta de subcobertura", termo: "manta subcobertura telhado", quantidade: `${br(m.quantidade)} m²` }];
  if (/^Parafusos, pregos/i.test(n)) return [{ rotulo: "Parafusos para telhado e madeiramento", curto: "parafusos", termo: "parafuso telhado madeira" }];
  if (/^Revestimentos/i.test(n)) {
    return [
      { rotulo: "Piso para banheiro", curto: "piso", termo: "piso porcelanato banheiro", quantidade: `${br(m.quantidade)} m² de piso e parede, somados` },
      { rotulo: "Revestimento de parede para banheiro", curto: "revestimento de parede", termo: "revestimento parede banheiro azulejo" },
    ];
  }
  if (/^Impermeabilizante/i.test(n)) return [{ rotulo: "Impermeabilizante flexível para banheiro", curto: "impermeabilizante", termo: "impermeabilizante flexível banheiro", quantidade: `≈ ${br(m.quantidade, 1)} kg` }];
  if (/^Argamassa, rejunte/i.test(n)) {
    return [
      { rotulo: "Argamassa colante AC-II (saco de 20 kg)", curto: "argamassa colante", termo: "argamassa colante AC-II 20kg", quantidade: `${br(m.quantidade, 0)} kg somados com o rejunte e o cimento` },
      { rotulo: "Rejunte", curto: "rejunte", termo: "rejunte porcelanato" },
    ];
  }
  // Itens agrupados ("kit": louças, tubulações) não têm uma busca única que faça sentido.
  if (m.unidade === "kit") return [];
  return [{ rotulo: n.replace(/\s*\([^)]*\)/g, ""), termo: termoDeBusca(n), quantidade: qtd(m) }];
}

const MAX_ITENS_SERVICO = 6;

/** Materiais da calculadora de serviço (reboco, muro, pintura, telhado, banheiro): os itens do próprio resultado. */
export function materiaisDoServico(r: ResultadoCalc): MaterialBusca[] {
  const itens = r.materiais.filter((m) => m.quantidade > 0);
  // Muro: o cimento do "concreto para cinta/colunas" é somado ao cimento do assentamento (concreto usinado não vai para a busca).
  const concreto = itens.find((m) => /^Concreto/i.test(m.nome));
  const cimentoIdx = itens.findIndex((m) => /^Cimento/i.test(m.nome));
  const saida: MaterialBusca[] = [];
  itens.forEach((m, i) => {
    const buscas = buscasDoItem(m);
    if (concreto && i === cimentoIdx && buscas[0]) {
      const total = teto(m.quantidade) + sacosCimento(concreto.quantidade);
      buscas[0] = { ...buscas[0], quantidade: `${plural(total, "saco", "sacos")} de 50 kg (assentamento e concreto da cinta e das colunas)` };
    }
    for (const b of buscas) if (!saida.some((x) => x.termo === b.termo)) saida.push(b);
  });
  return saida.slice(0, MAX_ITENS_SERVICO);
}
