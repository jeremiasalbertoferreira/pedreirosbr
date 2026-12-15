/**
 * Catálogo de slugs conhecidos (fase 20): serviços (calculadoras de serviço + de quantidade) e cidades.
 * O servidor de anúncios valida os parâmetros contra estas listas — nunca confia em valor solto do cliente.
 */
import { getOficioAtivo } from "../../oficios";
import { QUANTIDADES } from "../quantidades";
import { getCidade } from "../data/cidades";

let cacheServicos: Set<string> | null = null;

/** Todos os slugs de serviço válidos: serviços do ofício ativo ∪ calculadoras de quantidade. */
export function servicoSlugsValidos(): Set<string> {
  if (cacheServicos) return cacheServicos;
  const s = new Set<string>();
  for (const sv of getOficioAtivo().servicos) s.add(sv.slug);
  for (const q of QUANTIDADES) s.add(q.slug);
  cacheServicos = s;
  return s;
}

export function servicoValido(slug: string | null | undefined): boolean {
  return typeof slug === "string" && servicoSlugsValidos().has(slug);
}

export function cidadeValida(slug: string | null | undefined): boolean {
  return typeof slug === "string" && !!getCidade(slug);
}
