/**
 * Multi-ofício (fase 8): especialidades que um profissional pode marcar no perfil.
 *
 * LISTA FECHADA. O que o profissional escreve pelo WhatsApp (ou escolhe na edição) é casado com estes
 * itens; o que não casa é ignorado (nada de texto livre vira ofício público). Aparece no perfil e, por
 * enquanto, serve só como informação — o roteamento por ofício entra na fase 9. Alinhada aos serviços já
 * existentes (src/lib/perfil-publico/servicos.ts), porém mais enxuta: é a especialidade do profissional,
 * não cada serviço.
 */
export const ESPECIALIDADES = [
  { id: "pedreiro", nome: "Pedreiro (geral)", termos: ["pedreiro", "geral", "obra", "construcao", "construtor"] },
  { id: "alvenaria", nome: "Alvenaria", termos: ["alvenaria", "parede", "paredes", "tijolo", "bloco", "levantar parede"] },
  { id: "reboco", nome: "Reboco e revestimento", termos: ["reboco", "chapisco", "emboco", "revestimento", "massa"] },
  { id: "azulejista", nome: "Azulejista / revestimento", termos: ["azulejista", "azulejo", "porcelanato", "ceramica", "piso", "pisos", "assentamento"] },
  { id: "contrapiso", nome: "Contrapiso e concretagem", termos: ["contrapiso", "concreto", "concretagem", "laje"] },
  { id: "telhado", nome: "Telhado e cobertura", termos: ["telhado", "telhados", "cobertura", "telha", "telhas"] },
  { id: "pintura", nome: "Pintura", termos: ["pintura", "pintor"] },
  { id: "reparos", nome: "Pequenos reparos", termos: ["reparos", "reparo", "pequenos reparos", "consertos", "conserto", "manutencao"] },
] as const;

export type EspecialidadeId = (typeof ESPECIALIDADES)[number]["id"];

const semAcento = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** Nomes públicos das especialidades guardadas, na ordem da lista; ids desconhecidos somem. */
export function nomesEspecialidades(ids: readonly string[]): string[] {
  return ESPECIALIDADES.filter((e) => ids.includes(e.id)).map((e) => e.nome);
}

/**
 * Lê "pedreiro, azulejista e pintura" e devolve os ids reconhecidos e os trechos não reconhecidos.
 * Comparação por palavra inteira: "contrapiso" não casa com "piso".
 */
export function interpretarEspecialidades(texto: string): { ids: EspecialidadeId[]; desconhecidos: string[] } {
  const partes = semAcento(texto).split(/,|;|\n|\se\s|\+/).map((p) => p.trim()).filter(Boolean);
  const ids: EspecialidadeId[] = [];
  const desconhecidos: string[] = [];
  for (const parte of partes.slice(0, 20)) {
    const achado = ESPECIALIDADES.find((e) => e.id === parte || semAcento(e.nome) === parte ||
      e.termos.some((t) => new RegExp(`(^|\\s)${t.replace(/ /g, "\\s+")}(\\s|$)`).test(parte)));
    if (!achado) desconhecidos.push(parte.slice(0, 40));
    else if (!ids.includes(achado.id)) ids.push(achado.id);
  }
  return { ids: ESPECIALIDADES.filter((e) => ids.includes(e.id)).map((e) => e.id), desconhecidos };
}
