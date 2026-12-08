/**
 * Serviços que o pedreiro pode marcar no perfil público. Lista fechada: o que ele escreve por WhatsApp é
 * casado com estes itens, e o que não casa é ignorado (nada de texto livre vira conteúdo público).
 */
export const SERVICOS_PERFIL = [
  { id: "alvenaria", nome: "Alvenaria e levantamento de paredes", termos: ["alvenaria", "parede", "paredes", "tijolo", "bloco"] },
  { id: "reboco", nome: "Reboco e chapisco", termos: ["reboco", "chapisco", "emboco"] },
  { id: "contrapiso", nome: "Contrapiso e concretagem", termos: ["contrapiso", "concreto", "concretagem", "laje"] },
  { id: "pisos", nome: "Assentamento de pisos e revestimentos", termos: ["piso", "pisos", "revestimento", "porcelanato", "ceramica", "azulejo"] },
  { id: "muro", nome: "Construção de muro", termos: ["muro", "muros", "muro de arrimo"] },
  { id: "fundacao", nome: "Fundação e sapatas", termos: ["fundacao", "fundacoes", "sapata", "sapatas", "baldrame"] },
  { id: "telhado", nome: "Telhado e cobertura", termos: ["telhado", "telhados", "cobertura", "telha", "telhas"] },
  { id: "reformas", nome: "Reformas em geral", termos: ["reforma", "reformas"] },
  { id: "banheiro", nome: "Reforma de banheiro", termos: ["banheiro", "banheiros"] },
  { id: "pintura", nome: "Pintura", termos: ["pintura", "pintor"] },
  { id: "drywall", nome: "Drywall e gesso", termos: ["drywall", "gesso"] },
  { id: "impermeabilizacao", nome: "Impermeabilização", termos: ["impermeabilizacao"] },
  { id: "calcada", nome: "Calçadas e áreas externas", termos: ["calcada", "calcadas", "area externa", "areas externas", "quintal"] },
] as const;

export type ServicoPerfilId = (typeof SERVICOS_PERFIL)[number]["id"];

const semAcento = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** Nomes públicos dos serviços guardados, na ordem da lista; ids desconhecidos (ex.: removidos da lista) somem. */
export function nomesServicosPerfil(ids: readonly string[]): string[] {
  return SERVICOS_PERFIL.filter((s) => ids.includes(s.id)).map((s) => s.nome);
}

/**
 * Lê "reboco, muro e pintura" e devolve os ids reconhecidos e os trechos não reconhecidos.
 * Compara por palavra inteira: "contrapiso" não vira "piso".
 */
export function interpretarServicos(texto: string): { ids: ServicoPerfilId[]; desconhecidos: string[] } {
  const partes = semAcento(texto).split(/,|;|\n|\se\s|\+/).map((p) => p.trim()).filter(Boolean);
  const ids: ServicoPerfilId[] = [];
  const desconhecidos: string[] = [];
  for (const parte of partes.slice(0, 30)) {
    const achado = SERVICOS_PERFIL.find((s) => s.id === parte || semAcento(s.nome) === parte ||
      s.termos.some((t) => new RegExp(`(^|\\s)${t.replace(/ /g, "\\s+")}(\\s|$)`).test(parte)));
    if (!achado) desconhecidos.push(parte.slice(0, 40));
    else if (!ids.includes(achado.id)) ids.push(achado.id);
  }
  return { ids: SERVICOS_PERFIL.filter((s) => ids.includes(s.id)).map((s) => s.id), desconhecidos };
}
