/**
 * "Anúncio pronto" do pedreiro (fase 10). O profissional divulga onde quiser (Status, grupos) o seu LINK
 * PESSOAL /ir/[slug]: quem pedir orçamento por ele vira um contato que ELE trouxe — sempre grátis, nunca
 * cobrado, sem consumir os clientes grátis (ver src/lib/modelo-novo.ts, tipo PROPRIO).
 *
 * Fonte única do link, do texto pronto para compartilhar e do cartão (imagem simples, SEM telefone).
 * Nada aqui promete exclusividade, "vaga da cidade" nem quantidade de pedidos.
 */
import { SITE_URL } from "../../oficios";
import { getCidade } from "../data/cidades";

/** Link pessoal do pedreiro: a página /ir/[slug] "Peça orçamento a [Nome]". */
export function urlLinkPessoal(slug: string): string {
  return `${SITE_URL}/ir/${slug}`;
}

/** Cartão (imagem PNG) do anúncio, gerado no servidor. Sem telefone. */
export function urlCartaoAnuncio(slug: string): string {
  return `${SITE_URL}/ir/${slug}/cartao`;
}

function labelCidade(territorySlug: string): string | null {
  const c = getCidade(territorySlug);
  return c ? `${c.nome}/${c.uf}` : null;
}

/**
 * Texto curto e honesto pronto para o pedreiro colar em Status/grupos. Sem telefone, sem "exclusivo",
 * sem promessa de quantidade. Primeiro nome só para soar pessoal.
 */
export function textoAnuncioPronto(nome: string, slug: string, territorySlug: string): string {
  const primeiro = (nome || "").trim().split(/\s+/)[0] || "";
  const cidade = labelCidade(territorySlug);
  const onde = cidade ? ` em ${cidade}` : "";
  return (
    `Precisa de um orçamento${onde}? Me chame por aqui — é rápido e sem compromisso:\n` +
    `${urlLinkPessoal(slug)}\n` +
    `${primeiro ? `${primeiro} — ` : ""}PedreirosBR`
  );
}

const ESC = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

/** Quebra um texto em até `max` linhas de no máximo `porLinha` caracteres (sem cortar palavra quando dá). */
function quebrar(texto: string, porLinha: number, max: number): string[] {
  const palavras = texto.split(/\s+/).filter(Boolean);
  const linhas: string[] = [];
  let atual = "";
  for (const p of palavras) {
    const tent = atual ? `${atual} ${p}` : p;
    if (tent.length > porLinha && atual) { linhas.push(atual); atual = p; }
    else atual = tent;
    if (linhas.length >= max) break;
  }
  if (atual && linhas.length < max) linhas.push(atual);
  return linhas.slice(0, max);
}

/**
 * SVG do cartão do anúncio (1080×1080, estilo Status): nome, ofícios e cidade. NUNCA o telefone.
 * Determinístico e sem rede — o servidor rasteriza com sharp (ver a rota /ir/[slug]/cartao).
 */
export function svgCartaoAnuncio(opts: { nome: string; oficios: string[]; cidade: string | null }): string {
  const nomeLinhas = quebrar(opts.nome.trim() || "Profissional", 20, 2);
  const oficios = opts.oficios.slice(0, 3).join(" · ");
  const cidade = opts.cidade ?? "";
  const nomeSvg = nomeLinhas
    .map((l, i) => `<text x="90" y="${430 + i * 90}" font-size="76" font-weight="800" fill="#1c1917">${ESC(l)}</text>`)
    .join("");
  const baseY = 430 + nomeLinhas.length * 90 + 20;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1080" viewBox="0 0 1080 1080">` +
    `<rect width="1080" height="1080" fill="#fff7ed"/>` +
    `<rect x="0" y="0" width="1080" height="18" fill="#ea580c"/>` +
    `<text x="90" y="170" font-size="40" font-weight="700" fill="#ea580c" font-family="system-ui,Arial,sans-serif">PedreirosBR</text>` +
    `<text x="90" y="300" font-size="44" font-weight="600" fill="#57534e" font-family="system-ui,Arial,sans-serif">Peça seu orçamento com</text>` +
    `<g font-family="system-ui,Arial,sans-serif">${nomeSvg}</g>` +
    (oficios ? `<text x="90" y="${baseY}" font-size="44" fill="#78716c" font-family="system-ui,Arial,sans-serif">${ESC(oficios)}</text>` : "") +
    (cidade ? `<text x="90" y="${baseY + (oficios ? 70 : 0)}" font-size="40" fill="#78716c" font-family="system-ui,Arial,sans-serif">${ESC(cidade)}</text>` : "") +
    `<text x="90" y="960" font-size="38" font-weight="700" fill="#1c1917" font-family="system-ui,Arial,sans-serif">Me chame pelo PedreirosBR</text>` +
    `<text x="90" y="1015" font-size="32" fill="#78716c" font-family="system-ui,Arial,sans-serif">Rápido e sem compromisso</text>` +
    `</svg>`
  );
}

/** Mensagem completa do comando MEU LINK: link pessoal + texto pronto + cartão. */
export function mensagemMeuLink(primeiroNome: string, nome: string, slug: string, territorySlug: string): string {
  return [
    `${primeiroNome}, este é o seu link pessoal para divulgar onde quiser (Status, grupos, bio):`,
    "",
    urlLinkPessoal(slug),
    "",
    "Quem pedir orçamento por este link vira um contato SEU: chega direto a você, de graça, e não gasta seus clientes grátis.",
    "",
    "Texto pronto para copiar e colar:",
    textoAnuncioPronto(nome, slug, territorySlug),
    "",
    `Quer uma imagem para o Status (sem seu telefone)? Baixe aqui: ${urlCartaoAnuncio(slug)}`,
  ].join("\n");
}
