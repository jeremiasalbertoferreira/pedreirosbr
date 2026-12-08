import { prisma } from "../db";
import { getCidade } from "../data/cidades";
import { SITE_URL } from "../../oficios";
import { perfilPublicoHabilitado } from "./config";
import { nomesServicosPerfil } from "./servicos";
import { slugPerfilValido } from "./slug";

/** Status em que o cadastro não está mais ativo: o perfil some, mesmo com opt-in. */
export const STATUS_SEM_PERFIL = ["recusado", "expirado"];

/** Condições no banco para um perfil ser público. Todas obrigatórias. */
export const FILTRO_PERFIL_PUBLICO = {
  perfilPublicoOptIn: true,
  verifiedAt: { not: null },
  slug: { not: null },
  status: { notIn: STATUS_SEM_PERFIL },
} as const;

export type PerfilPublico = {
  slug: string;
  nome: string;
  oficio: string;
  cidade: { slug: string; nome: string; uf: string } | null;
  bio: string | null;
  servicos: string[];
  /** Só preenchido se o pedreiro escolheu mostrar o WhatsApp (perfilWhatsappPublico). */
  whatsappUrl: string | null;
  publicadoEm: Date | null;
  atualizadoEm: Date;
};

export function urlPerfil(slug: string): string {
  return `${SITE_URL}/pedreiro/${slug}`;
}

/** Link wa.me do profissional. O cadastro guarda DDD + número; o link internacional leva o 55. */
function linkWhatsAppProfissional(whatsapp: string): string | null {
  const d = whatsapp.replace(/\D/g, "");
  if (!/^[1-9]\d{9,10}$/.test(d)) return null;
  return `https://wa.me/55${d}`;
}

/**
 * Perfil público pelo endereço. Null quando a flag está desligada (sem consultar o banco),
 * o endereço é inválido, ou o pedreiro não publicou / não está mais ativo.
 * Seleciona só os campos exibidos: CPF nunca sai do banco por aqui, e o WhatsApp só vira link com opt-in próprio.
 */
export async function buscarPerfilPublico(slug: string): Promise<PerfilPublico | null> {
  if (!perfilPublicoHabilitado() || !slugPerfilValido(slug)) return null;
  const p = await prisma.professional.findFirst({
    where: { ...FILTRO_PERFIL_PUBLICO, slug },
    select: {
      slug: true, nome: true, oficio: true, territorySlug: true, perfilBio: true, perfilServicos: true,
      perfilWhatsappPublico: true, whatsapp: true, perfilPublicoOptInEm: true, updatedAt: true,
    },
  });
  if (!p?.slug) return null;
  const cidade = getCidade(p.territorySlug);
  return {
    slug: p.slug,
    nome: p.nome.trim(),
    oficio: p.oficio,
    cidade: cidade ? { slug: cidade.slug, nome: cidade.nome, uf: cidade.uf } : null,
    bio: p.perfilBio?.trim() || null,
    servicos: nomesServicosPerfil(p.perfilServicos),
    whatsappUrl: p.perfilWhatsappPublico ? linkWhatsAppProfissional(p.whatsapp) : null,
    publicadoEm: p.perfilPublicoOptInEm,
    atualizadoEm: p.updatedAt,
  };
}

/** Endereços para o sitemap: só perfis publicados, e só com a flag ligada (senão lista vazia, sem banco). */
export async function listarPerfisPublicosSitemap(): Promise<{ slug: string; atualizadoEm: Date }[]> {
  if (!perfilPublicoHabilitado()) return [];
  try {
    const rows = await prisma.professional.findMany({
      where: FILTRO_PERFIL_PUBLICO,
      select: { slug: true, updatedAt: true },
      orderBy: { updatedAt: "desc" },
      take: 5000,
    });
    return rows.filter((r) => r.slug && slugPerfilValido(r.slug)).map((r) => ({ slug: r.slug!, atualizadoEm: r.updatedAt }));
  } catch {
    // Banco indisponível: o sitemap de perfis sai vazio em vez de erro.
    return [];
  }
}
