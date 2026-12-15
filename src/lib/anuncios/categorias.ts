/**
 * Categorias permitidas de anunciante (fase 20). Só ramos ligados a obra. A lista de proibidos é tratada
 * pela moderação (política.ts) via palavras/expressões e pelo fato de uma categoria proibida não existir
 * no select do cadastro — um valor fora desta lista é recusado.
 */

export interface CategoriaAnuncio {
  slug: string;
  label: string;
}

export const CATEGORIAS: CategoriaAnuncio[] = [
  { slug: "materiais-construcao", label: "Materiais de construção" },
  { slug: "ferramentas-equipamentos", label: "Ferramentas e equipamentos" },
  { slug: "tintas", label: "Tintas" },
  { slug: "eletrica", label: "Elétrica" },
  { slug: "hidraulica", label: "Hidráulica" },
  { slug: "pisos-revestimentos", label: "Pisos e revestimentos" },
  { slug: "locacao-equipamentos", label: "Locação de equipamentos / caçamba" },
  { slug: "marcenaria-vidracaria-serralheria", label: "Marcenaria, vidraçaria e serralheria (empresas)" },
  { slug: "arquitetura-engenharia", label: "Arquitetura e engenharia" },
  { slug: "cursos-profissionalizantes", label: "Cursos profissionalizantes do ramo" },
  { slug: "seguros-obra", label: "Seguros de obra" },
];

const SLUGS = new Set(CATEGORIAS.map((c) => c.slug));

/** Categoria pertence à lista permitida? (valor fora da lista = proibido/recusado). */
export function categoriaPermitida(slug: string | null | undefined): boolean {
  return typeof slug === "string" && SLUGS.has(slug);
}

export function labelCategoria(slug: string): string {
  return CATEGORIAS.find((c) => c.slug === slug)?.label ?? slug;
}
