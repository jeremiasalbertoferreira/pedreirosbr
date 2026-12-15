import type { MetadataRoute } from "next";
import { SITE_URL } from "../oficios";

export default function robots(): MetadataRoute.Robots {
  return {
    // /lista/[codigo] NÃO entra no Disallow de propósito: a página é noindex,nofollow e fora do sitemap, e
    // bloquear o rastreamento impediria o Google de LER a diretiva noindex caso descobrisse uma URL. Como o
    // token é secreto, não está em sitemap e os links de loja usam rel="noreferrer", a descoberta é improvável.
    rules: [{ userAgent: "*", allow: "/", disallow: ["/api/", "/admin/", "/pedreiro/editar", "/pedreiro/previa"] }],
    sitemap: `${SITE_URL}/sitemap.xml`,
  };
}
