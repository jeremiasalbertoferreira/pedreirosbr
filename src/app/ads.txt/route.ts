import { linhaAdsTxt } from "../../lib/monetizacao/config";

/**
 * /ads.txt gerado do ambiente (NEXT_PUBLIC_ADSENSE_CLIENT). Sem ID válido: 404.
 * Fica disponível mesmo com ADSENSE_ENABLED desligado, porque o Google confere o arquivo
 * durante a aprovação do site, antes de qualquer anúncio ser exibido.
 * Lê o ambiente a cada pedido (não é estático).
 */
export const dynamic = "force-dynamic";

export async function GET() {
  const linha = linhaAdsTxt();
  if (!linha) return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
  return new Response(linha, {
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "public, max-age=3600" },
  });
}
