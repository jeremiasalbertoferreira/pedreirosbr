import type { ConfigMonetizacao } from "./config";

/** Material a procurar: `termo` vai na busca da loja; `quantidade` é só texto para quem lê. */
export type MaterialBusca = { rotulo: string; termo: string; quantidade?: string };

export type Parceiro = "mercadolivre" | "amazon";

function semAcento(s: string) {
  return s.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

/** "Cimento CP-II (sacos 50kg)" → "cimento cp-ii 50kg": termo de busca, sem parênteses nem plural de unidade. */
export function termoDeBusca(bruto: string): string {
  return semAcento(bruto)
    .toLowerCase()
    .replace(/\(([^)]*)\)/g, (_, dentro: string) => ` ${dentro.replace(/\b(sacos?|barras?|latas?|gal(?:o|õ)es|chapas?)\b/g, "")} `)
    .replace(/[^a-z0-9.,x/+\- ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
}

/** Busca no Mercado Livre: /lista.mercadolivre.com.br/<termo-com-hifens>, mais os parâmetros de afiliado. */
export function linkMercadoLivre(termo: string, cfg: NonNullable<ConfigMonetizacao["afiliados"]["mercadoLivre"]>): string {
  const slug = semAcento(termo)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const base = `https://lista.mercadolivre.com.br/${slug}`;
  return `${base}?matt_tool=${encodeURIComponent(cfg.tool)}&matt_word=${encodeURIComponent(cfg.word)}`;
}

/** Busca na Amazon Brasil com a tag do Programa de Associados. */
export function linkAmazon(termo: string, cfg: NonNullable<ConfigMonetizacao["afiliados"]["amazon"]>): string {
  return `https://www.amazon.com.br/s?k=${encodeURIComponent(termo).replace(/%20/g, "+")}&tag=${encodeURIComponent(cfg.tag)}`;
}

/** Atributos de todo link de afiliado: patrocinado, sem repasse de autoridade, sem acesso à janela de origem. */
export const REL_AFILIADO = "sponsored nofollow noopener noreferrer";

export const AVISO_AFILIADO =
  "Links de afiliado: se você comprar por eles, o PedreirosBR pode receber uma comissão, sem custo extra para você. " +
  "Como Associado da Amazon, ganhamos com compras qualificadas. A busca leva à loja; preço, estoque e prazo são da loja e podem mudar.";
