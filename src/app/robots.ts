import type { MetadataRoute } from "next";
import { SITE_URL } from "../oficios";

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [{ userAgent: "*", allow: "/", disallow: ["/api/", "/admin/", "/pedreiro/editar", "/pedreiro/previa", "/lista/"] }],
    sitemap: `${SITE_URL}/sitemap.xml`,
  };
}
