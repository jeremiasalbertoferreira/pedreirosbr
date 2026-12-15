import { NextResponse } from "next/server";

/** Escapa texto para HTML. */
export function esc(s: string): string {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** Página HTML autossuficiente (noindex), no estilo das rotas de link mágico do projeto. */
export function paginaHtml(titulo: string, corpoHtml: string, status = 200): NextResponse {
  const html = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8">`
    + `<meta name="viewport" content="width=device-width, initial-scale=1">`
    + `<meta name="robots" content="noindex, nofollow"><title>${esc(titulo)} | PedreirosBR</title></head>`
    + `<body style="font-family:system-ui,sans-serif;max-width:40rem;margin:3rem auto;padding:0 1rem;line-height:1.5;color:#1c1917">`
    + corpoHtml + `</body></html>`;
  return new NextResponse(html, { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow" } });
}

export const BOTAO = `style="min-height:3rem;padding:0.75rem 1.25rem;border:0;border-radius:0.75rem;background:#ea580c;color:#fff;font-weight:700;font-size:1rem;cursor:pointer"`;
export const INPUT = `style="display:block;width:100%;margin:0.25rem 0 0.75rem;padding:0.6rem;border:1px solid #d6d3d1;border-radius:0.5rem;font-size:1rem"`;
