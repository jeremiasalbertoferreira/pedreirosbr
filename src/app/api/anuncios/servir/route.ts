import { NextRequest, NextResponse } from "next/server";
import { adsHabilitado, segredoAnuncios, POSICOES, PORTES } from "../../../../lib/anuncios/config";
import { servicoValido, cidadeValida } from "../../../../lib/anuncios/catalogo";
import { escolherPeca } from "../../../../lib/anuncios/servir";
import { assinarToken, TOKEN_VALIDADE_MS, type TokenPeca } from "../../../../lib/anuncios/tokens";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const semAnuncio = () => new NextResponse(null, { status: 204, headers: { "Cache-Control": "no-store" } });

/**
 * Servidor de anúncios (fase 20). Dinâmico, sem cookie, Cache-Control: no-store. Valida os parâmetros contra
 * as listas conhecidas, escolhe no máximo 1 peça e devolve o conteúdo + tokens assinados. Sem peça → 204.
 */
export async function GET(req: NextRequest) {
  if (!adsHabilitado()) return semAnuncio();
  const segredo = segredoAnuncios();
  if (!segredo) return semAnuncio();

  const sp = req.nextUrl.searchParams;
  const posicao = sp.get("posicao") ?? "";
  if (!(POSICOES as readonly string[]).includes(posicao)) return semAnuncio();
  const cidade = sp.get("cidade");
  const servico = sp.get("servico");
  const porte = sp.get("porte");
  if (cidade && !cidadeValida(cidade)) return semAnuncio();
  if (servico && !servicoValido(servico)) return semAnuncio();
  if (porte && !(PORTES as readonly string[]).includes(porte)) return semAnuncio();

  const peca = await escolherPeca({ posicao, cidade: cidade || null, servico: servico || null, porte: porte || null });
  if (!peca) return semAnuncio();

  const exp = Date.now() + TOKEN_VALIDADE_MS;
  const comum: Omit<TokenPeca, "t"> = { c: peca.campanhaId, p: posicao, cid: cidade || "", s: servico || "", v: peca.precoCliqueCentavos, exp };
  const tokenImpressao = assinarToken({ ...comum, t: "imp" }, segredo);
  const tokenClique = assinarToken({ ...comum, t: "clk" }, segredo);

  return NextResponse.json({
    titulo: peca.titulo,
    texto: peca.texto,
    chamada: peca.chamada,
    nomeAnunciante: peca.nomeAnunciante,
    logoUrl: peca.temLogo ? `/api/anuncios/logo/${peca.criativoCodigo}` : null,
    destinoTipo: peca.destinoTipo,
    categoria: peca.categoria,
    tokenImpressao,
    urlClique: `/a/c/${tokenClique}`,
  }, { headers: { "Cache-Control": "no-store" } });
}
