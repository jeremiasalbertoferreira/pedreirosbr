import type { ConfigMonetizacao } from "./config";

/**
 * Material a procurar: `termo` vai na busca da loja; `quantidade` é só texto para quem lê;
 * `curto` é o nome curto usado no botão ("Ver cimento no Mercado Livre"). Sem `curto`, usa o rótulo.
 */
export type MaterialBusca = { rotulo: string; termo: string; quantidade?: string; curto?: string };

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

/**
 * Etiqueta (`matt_word`) por calculadora. VAZIO de propósito: hoje todo link usa a etiqueta da env
 * (`AFILIADO_ML_MATT_WORD`). Para medir uma calculadora à parte no painel do Mercado Livre, crie a etiqueta
 * no painel e acrescente aqui, por exemplo `{ reboco: "pbr-reboco" }`. Etiqueta fora do formato é ignorada.
 */
export const ETIQUETA_POR_CALCULADORA: Readonly<Record<string, string>> = {};

const ETIQUETA_VALIDA = /^[A-Za-z0-9_-]{1,60}$/;

/** `matt_word` de uma calculadora: a etiqueta própria, se existir e for válida; senão a da configuração. */
export function etiquetaMercadoLivre(
  calculadora: string | undefined,
  cfg: NonNullable<ConfigMonetizacao["afiliados"]["mercadoLivre"]>,
  mapa: Readonly<Record<string, string>> = ETIQUETA_POR_CALCULADORA,
): string {
  const propria = calculadora ? mapa[calculadora] : undefined;
  return propria && ETIQUETA_VALIDA.test(propria) ? propria : cfg.word;
}

/** Busca no Mercado Livre: /lista.mercadolivre.com.br/<termo-com-hifens>, mais os parâmetros de afiliado. */
export function linkMercadoLivre(
  termo: string,
  cfg: NonNullable<ConfigMonetizacao["afiliados"]["mercadoLivre"]>,
  calculadora?: string,
  mapa?: Readonly<Record<string, string>>,
): string {
  const slug = semAcento(termo)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const base = `https://lista.mercadolivre.com.br/${slug}`;
  return `${base}?matt_tool=${encodeURIComponent(cfg.tool)}&matt_word=${encodeURIComponent(etiquetaMercadoLivre(calculadora, cfg, mapa))}`;
}

/** Busca na Amazon Brasil com a tag do Programa de Associados. */
export function linkAmazon(termo: string, cfg: NonNullable<ConfigMonetizacao["afiliados"]["amazon"]>): string {
  return `https://www.amazon.com.br/s?k=${encodeURIComponent(termo).replace(/%20/g, "+")}&tag=${encodeURIComponent(cfg.tag)}`;
}

/** Atributos de todo link de afiliado: patrocinado, sem repasse de autoridade, sem acesso à janela de origem. */
export const REL_AFILIADO = "sponsored nofollow noopener noreferrer";

export const AVISO_AFILIADO =
  "Links de afiliado: se você comprar por eles, o PedreirosBR pode receber uma comissão, sem custo extra para você. " +
  "A busca leva à loja; preço, estoque e prazo são da loja e podem mudar.";

/**
 * Frase exigida pelo Programa de Associados da Amazon. Aparece SOMENTE quando há link da Amazon no bloco
 * (tag configurada) e NUNCA sem ele — a montagem do aviso é responsabilidade de quem renderiza (MateriaisParaObra).
 */
export const AVISO_AMAZON = "Como Associado da Amazon, ganhamos com compras qualificadas.";

/** Monta o aviso do bloco: o aviso-base e, só quando há link da Amazon, a frase exigida pela Amazon. */
export function avisoAfiliado(temAmazon: boolean): string {
  return temAmazon ? `${AVISO_AFILIADO} ${AVISO_AMAZON}` : AVISO_AFILIADO;
}
