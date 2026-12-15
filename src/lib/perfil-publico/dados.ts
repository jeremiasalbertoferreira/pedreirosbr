import { createHash } from "node:crypto";
import { prisma } from "../db";
import { getCidade } from "../data/cidades";
import { destaquesAtivosDaCidade, selosAtivos } from "../extras";
import { SITE_URL } from "../../oficios";
import { nomesEspecialidades } from "../../oficios/especialidades";
import { perfilPublicoHabilitado, portfolioHabilitado } from "./config";
import { nomesServicosPerfil } from "./servicos";
import { slugPerfilValido } from "./slug";
import { listarFotosAprovadas, type FotoGaleria } from "./fotos";
import { disponibilidadeVisivel, formatarDataDisponivel, nomesDias } from "./disponibilidade";

/** Status em que o cadastro não está mais ativo: o perfil some, mesmo com opt-in. */
export const STATUS_SEM_PERFIL = ["recusado", "expirado"];

/** Condições no banco para um perfil ser público. Todas obrigatórias. */
export const FILTRO_PERFIL_PUBLICO = {
  perfilPublicoOptIn: true,
  verifiedAt: { not: null },
  slug: { not: null },
  status: { notIn: STATUS_SEM_PERFIL },
} as const;

export type DisponibilidadePublica = {
  /** "dd/mm" (ou "dd/mm/aaaa" se não for o ano corrente); null se o pedreiro não informou data. */
  aPartirDe: string | null;
  /** Dias da semana atendidos, por extenso e em ordem. */
  dias: string[];
  atualizadoEm: Date;
};

export type PerfilPublico = {
  slug: string;
  nome: string;
  oficio: string;
  cidade: { slug: string; nome: string; uf: string } | null;
  bio: string | null;
  servicos: string[];
  /** Especialidades (multi-ofício, fase 8), por extenso. Só informação; o roteamento por ofício vem na fase 9. */
  oficios: string[];
  /** Fotos APROVADAS do portfólio (vazio se o portfólio estiver desligado). */
  fotos: FotoGaleria[];
  /** Disponibilidade só de exibição; null se não informada ou com mais de 30 dias sem atualização. */
  disponibilidade: DisponibilidadePublica | null;
  /** Só preenchido se o pedreiro escolheu mostrar o WhatsApp (perfilWhatsappPublico). */
  whatsappUrl: string | null;
  /** O perfil só é indexável (sitemap + sem noindex) com bio e, se o portfólio estiver ligado, ao menos 1 foto aprovada. */
  indexavel: boolean;
  /** Selo "Identidade conferida" (extra pago + aprovado pelo operador, fase 19): data da aprovação, ou null. */
  seloConferidoEm: Date | null;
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
    select: PERFIL_SELECT,
  });
  if (!p?.slug) return null;
  const fotos = await listarFotosAprovadas(p.id);
  const selo = (await selosAtivos([p.id])).get(p.id) ?? null;
  return montarPerfilPublico(p, fotos, selo);
}

/** Campos lidos do Professional para montar o perfil (CPF nunca sai daqui). */
const PERFIL_SELECT = {
  id: true, slug: true, nome: true, oficio: true, territorySlug: true, perfilBio: true, perfilServicos: true,
  perfilOficios: true, perfilWhatsappPublico: true, whatsapp: true, perfilPublicoOptInEm: true, updatedAt: true,
  disponivelAPartirDe: true, diasAtendimento: true, disponibilidadeAtualizadaEm: true,
} as const;

type ProfRow = {
  slug: string | null; nome: string; oficio: string; territorySlug: string; perfilBio: string | null;
  perfilServicos: string[]; perfilOficios: string[]; perfilWhatsappPublico: boolean; whatsapp: string;
  perfilPublicoOptInEm: Date | null; updatedAt: Date; disponivelAPartirDe: Date | null;
  diasAtendimento: string[]; disponibilidadeAtualizadaEm: Date | null;
};

/** Monta o PerfilPublico a partir da linha do Professional e das fotos aprovadas. Fonte única do formato. */
function montarPerfilPublico(p: ProfRow, fotos: FotoGaleria[], seloConferidoEm: Date | null = null): PerfilPublico {
  const cidade = getCidade(p.territorySlug);
  const bio = p.perfilBio?.trim() || null;
  const dispVisivel = disponibilidadeVisivel(p.disponibilidadeAtualizadaEm);
  const temDisp = dispVisivel && !!(p.disponivelAPartirDe || p.diasAtendimento.length);
  return {
    slug: p.slug ?? "",
    nome: p.nome.trim(),
    oficio: p.oficio,
    cidade: cidade ? { slug: cidade.slug, nome: cidade.nome, uf: cidade.uf } : null,
    bio,
    servicos: nomesServicosPerfil(p.perfilServicos),
    oficios: nomesEspecialidades(p.perfilOficios ?? []),
    fotos,
    disponibilidade: temDisp
      ? {
          aPartirDe: p.disponivelAPartirDe ? formatarDataDisponivel(p.disponivelAPartirDe) : null,
          dias: nomesDias(p.diasAtendimento),
          atualizadoEm: p.disponibilidadeAtualizadaEm!,
        }
      : null,
    whatsappUrl: p.perfilWhatsappPublico ? linkWhatsAppProfissional(p.whatsapp) : null,
    // Indexável SEMPRE exige bio + ao menos 1 foto aprovada. Com o portfólio desligado não há foto
    // aprovada visível (listarFotosAprovadas devolve vazio), então o perfil fica noindex.
    indexavel: !!bio && fotos.length >= 1,
    seloConferidoEm,
    publicadoEm: p.perfilPublicoOptInEm,
    atualizadoEm: p.updatedAt,
  };
}

/**
 * Prévia PRIVADA de um perfil pelo id do profissional (fase 8). Mostra exatamente como o perfil VAI FICAR,
 * mesmo que ainda não esteja publicado — mas só de um cadastro ativo e verificado (nunca de dado raspado).
 * Devolve também se já está publicado. A rota que usa isto responde noindex e não entra em sitemap.
 */
export async function buscarPerfilPrevia(professionalId: string): Promise<{ perfil: PerfilPublico; publicado: boolean } | null> {
  if (!perfilPublicoHabilitado()) return null;
  // Prévia do RASCUNHO: não exige slug nem publicação — o rascunho pode nem ter endereço ainda. Exige só
  // cadastro verificado e ativo (nunca de dado raspado). As imagens são servidas por rota privada do token.
  const p = await prisma.professional.findFirst({
    where: { id: professionalId, verifiedAt: { not: null }, status: { notIn: STATUS_SEM_PERFIL } },
    select: { ...PERFIL_SELECT, perfilPublicoOptIn: true },
  });
  if (!p) return null;
  // Fotos aprovadas do rascunho (listarFotosAprovadas não depende de publicação, só do portfólio ligado).
  const fotos = await listarFotosAprovadas(p.id);
  const selo = (await selosAtivos([p.id])).get(p.id) ?? null;
  return { perfil: montarPerfilPublico(p, fotos, selo), publicado: p.perfilPublicoOptIn };
}

export type PerfilCartaoCidade = {
  slug: string;
  nome: string;
  oficios: string[];
  servicos: string[];
  disponivel: boolean;
  /** Destaque pago ativo (fase 19): aparece primeiro, com o rótulo "Destaque". */
  destaque: boolean;
  /** Selo "Identidade conferida" (fase 19): data da aprovação, ou null. */
  seloConferidoEm: Date | null;
};

/**
 * Perfis PUBLICADOS de uma cidade para o bloco "Pedreiros em [cidade]" (fase 8). Ordem publicada e simples:
 * quem tem disponibilidade visível primeiro; depois, atividade mais recente (updatedAt). Só perfis publicados
 * e ativos. Lista vazia com a flag desligada ou banco indisponível (a página então mostra só o CTA normal).
 */
export async function listarPerfisPublicadosDaCidade(territorySlug: string, limite = 12): Promise<PerfilCartaoCidade[]> {
  if (!perfilPublicoHabilitado()) return [];
  try {
    const PERFIL_SELECT_CIDADE = {
      id: true, slug: true, nome: true, perfilServicos: true, perfilOficios: true, updatedAt: true,
      disponivelAPartirDe: true, diasAtendimento: true, disponibilidadeAtualizadaEm: true,
    } as const;
    const agora = new Date();
    // Destaque pago (fase 19) ANTES de cortar os 200 mais recentes: um destaque com perfil antigo precisa
    // aparecer mesmo que não esteja entre os 200 recentes. Busca os recentes e inclui os destaques que
    // ficaram de fora (conjunto pequeno, no máximo EXTRA_DESTAQUE_MAX_CIDADE).
    const destaques = await destaquesAtivosDaCidade(territorySlug, agora);
    const recentes = await prisma.professional.findMany({
      where: { ...FILTRO_PERFIL_PUBLICO, territorySlug }, select: PERFIL_SELECT_CIDADE,
      orderBy: { updatedAt: "desc" }, take: 200,
    });
    const faltamDestaque = [...destaques].filter((id) => !recentes.some((r) => r.id === id));
    const destaquesForaDoTop = faltamDestaque.length
      ? await prisma.professional.findMany({ where: { ...FILTRO_PERFIL_PUBLICO, territorySlug, id: { in: faltamDestaque } }, select: PERFIL_SELECT_CIDADE })
      : [];
    const rows = [...recentes, ...destaquesForaDoTop];
    const selos = await selosAtivos(rows.map((r) => r.id), agora);
    const cartoes = rows
      .filter((r) => r.slug && slugPerfilValido(r.slug))
      .map((r) => {
        const dispVisivel = disponibilidadeVisivel(r.disponibilidadeAtualizadaEm);
        const disponivel = dispVisivel && !!(r.disponivelAPartirDe || r.diasAtendimento.length);
        return {
          slug: r.slug!,
          nome: r.nome.trim(),
          oficios: nomesEspecialidades(r.perfilOficios ?? []),
          servicos: nomesServicosPerfil(r.perfilServicos ?? []),
          disponivel,
          destaque: destaques.has(r.id),
          seloConferidoEm: selos.get(r.id) ?? null,
          ordem: r.updatedAt.getTime(),
        };
      });
    // Destaques pagos primeiro (com ordem que GIRA por dia, determinística); depois disponíveis; depois
    // mais recente (updatedAt desc). A rotação diária evita que o mesmo destaque fique sempre no topo.
    const dia = agora.toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" }); // YYYY-MM-DD
    const chaveDia = (slug: string) => createHash("sha256").update(`${slug}:${dia}`).digest().readUInt32BE(0);
    cartoes.sort((a, b) =>
      (Number(b.destaque) - Number(a.destaque)) ||
      (a.destaque && b.destaque ? chaveDia(a.slug) - chaveDia(b.slug) : 0) ||
      (Number(b.disponivel) - Number(a.disponivel)) ||
      (b.ordem - a.ordem));
    return cartoes.slice(0, limite).map((c) => ({ slug: c.slug, nome: c.nome, oficios: c.oficios, servicos: c.servicos, disponivel: c.disponivel, destaque: c.destaque, seloConferidoEm: c.seloConferidoEm }));
  } catch {
    return [];
  }
}

/** Total de perfis publicados e ativos de uma cidade (para o bloco mostrar a contagem real, não o tamanho da lista). */
export async function contarPerfisPublicadosDaCidade(territorySlug: string): Promise<number> {
  if (!perfilPublicoHabilitado()) return 0;
  try {
    return await prisma.professional.count({ where: { ...FILTRO_PERFIL_PUBLICO, territorySlug } });
  } catch {
    return 0;
  }
}

/**
 * Endereços para o sitemap: só perfis publicados E indexáveis (bio preenchida e, com o portfólio
 * ligado, ao menos 1 foto aprovada), coerente com o noindex da página. Lista vazia com a flag
 * desligada (sem banco) ou banco indisponível.
 */
export async function listarPerfisPublicosSitemap(): Promise<{ slug: string; atualizadoEm: Date }[]> {
  if (!perfilPublicoHabilitado()) return [];
  // Com o portfólio desligado nenhum perfil é indexável (exige foto aprovada): sitemap vazio, coerente
  // com o noindex da página.
  if (!portfolioHabilitado()) return [];
  try {
    const rows = await prisma.professional.findMany({
      where: FILTRO_PERFIL_PUBLICO,
      select: { id: true, slug: true, updatedAt: true, perfilBio: true },
      orderBy: { updatedAt: "desc" },
      take: 5000,
    });
    const comBio = rows.filter((r) => r.slug && slugPerfilValido(r.slug) && !!r.perfilBio?.trim());
    const ids = comBio.map((r) => r.id);
    const comFoto = new Set(
      (await prisma.profilePhoto.findMany({
        where: { professionalId: { in: ids }, status: "APROVADA" },
        select: { professionalId: true },
        distinct: ["professionalId"],
      })).map((x) => x.professionalId),
    );
    return comBio.filter((r) => comFoto.has(r.id)).map((r) => ({ slug: r.slug!, atualizadoEm: r.updatedAt }));
  } catch {
    // Banco indisponível: o sitemap de perfis sai vazio em vez de erro.
    return [];
  }
}
