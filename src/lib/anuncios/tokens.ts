/**
 * Tokens assinados (HMAC) de impressão e de clique, e o hash de visitante (fase 20). O token carrega a
 * campanha, a posição, a cidade, o serviço e o preço do clique, e expira (30 min). Ele é a ÚNICA ponte
 * entre a peça servida e a cobrança: o servidor nunca confia em parâmetros soltos do cliente. O hash de
 * visitante é HMAC(ip + user-agent + dia) — NUNCA grava o IP. Segredo em src/lib/anuncios/config.ts.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { diaSaoPaulo } from "./config";

export interface TokenPeca {
  c: string; // campanhaId
  p: string; // posicao
  cid: string; // cidadeSlug ("" se nenhuma)
  s: string; // servico ("" se nenhum)
  v: number; // preço do clique, centavos
  t: "imp" | "clk";
  exp: number; // epoch ms de expiração
}

/** Validade padrão dos tokens (30 min). */
export const TOKEN_VALIDADE_MS = 30 * 60_000;

function assinar(body: string, segredo: string): string {
  return createHmac("sha256", segredo).update(body).digest("base64url");
}

/** Assina um payload e devolve "<body>.<assinatura>", seguro para URL (base64url). */
export function assinarToken(payload: TokenPeca, segredo: string): string {
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${body}.${assinar(body, segredo)}`;
}

/** Verifica a assinatura e a expiração. Devolve o payload, ou null se inválido/vencido/adulterado. */
export function verificarToken(token: unknown, segredo: string, agora: number = Date.now()): TokenPeca | null {
  if (typeof token !== "string" || token.length > 4096) return null;
  const idx = token.lastIndexOf(".");
  if (idx <= 0) return null;
  const body = token.slice(0, idx);
  const sig = token.slice(idx + 1);
  const esperado = assinar(body, segredo);
  const a = Buffer.from(sig);
  const b = Buffer.from(esperado);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  let payload: unknown;
  try {
    payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (!payload || typeof payload !== "object") return null;
  const p = payload as Record<string, unknown>;
  if (typeof p.c !== "string" || typeof p.p !== "string" || typeof p.v !== "number" ||
      typeof p.exp !== "number" || (p.t !== "imp" && p.t !== "clk")) return null;
  if (p.exp < agora) return null;
  return {
    c: p.c, p: p.p, cid: typeof p.cid === "string" ? p.cid : "", s: typeof p.s === "string" ? p.s : "",
    v: p.v, t: p.t, exp: p.exp,
  };
}

/** HMAC(ip + user-agent + dia) — pseudônimo do visitante por dia. NUNCA grava o IP. */
export function hashVisitante(ip: string | null, userAgent: string | null, segredo: string, agora: Date = new Date()): string {
  const dia = diaSaoPaulo(agora);
  return createHmac("sha256", segredo).update(`${ip ?? ""}|${userAgent ?? ""}|${dia}`).digest("hex");
}

/** User-agent de robô conhecido (não conta impressão nem cobra clique). */
export function ehRobo(userAgent: string | null | undefined): boolean {
  const ua = (userAgent ?? "").toLowerCase();
  if (!ua) return true; // sem user-agent: trata como robô (não cobra)
  return /bot|crawl|spider|slurp|facebookexternalhit|whatsapp|telegrambot|preview|headless|python-requests|curl|wget|go-http|java\/|axios|node-fetch|googlebot|bingbot|yandex|duckduck|applebot|petalbot|ahrefs|semrush|mj12|dotbot/.test(ua);
}
