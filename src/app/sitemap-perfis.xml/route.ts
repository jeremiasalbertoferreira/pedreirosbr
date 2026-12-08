import { perfilPublicoHabilitado } from "../../lib/perfil-publico/config";
import { listarPerfisPublicosSitemap, urlPerfil } from "../../lib/perfil-publico/dados";

export const dynamic = "force-dynamic";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/**
 * Sitemap só dos perfis públicos de pedreiros. Separado de /sitemap.xml para o sitemap principal continuar estático.
 * Com PERFIL_PUBLICO_ENABLED desligado (padrão) responde 404. Ligado, lista só perfis publicados pelo próprio pedreiro.
 * Não é anunciado no robots.txt; pode ser enviado no Search Console quando a função for ligada.
 */
export async function GET() {
  const headers = { "Content-Type": "application/xml; charset=utf-8", "Cache-Control": "no-store" };
  if (!perfilPublicoHabilitado()) return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
  const perfis = await listarPerfisPublicosSitemap();
  const urls = perfis.map((p) => `  <url><loc>${esc(urlPerfil(p.slug))}</loc><lastmod>${p.atualizadoEm.toISOString()}</lastmod></url>`).join("\n");
  return new Response(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`, { headers });
}
