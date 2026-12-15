/**
 * Medição e antifraude de anúncios (fase 20). Impressão só conta quando o cliente diz que a peça ficou
 * visível (o servidor valida o token e deduplica). Clique passa pelo redirect assinado /a/c/<token>; a
 * COBRANÇA só acontece se: anunciante com saldo, orçamento diário não excedido, não é robô, não é repetição
 * do mesmo visitante na mesma campanha em 24 h e o visitante não passou do teto diário de cliques cobrados.
 * Visitante = HMAC(ip + user-agent + dia); o IP NUNCA é gravado. Token inválido/vencido → sem cobrança.
 */
import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "../db";
import { ipDoCliente } from "../public-request";
import { segredoAnuncios, adsCliquesCobradosMaxVisitanteDia, diaSaoPaulo } from "./config";
import { verificarToken, hashVisitante, ehRobo, type TokenPeca } from "./tokens";
import { debitarClique } from "./saldo";

/** Referência curta e estável de um token (nunca guardamos o token inteiro num índice). */
function refToken(token: string, sufixo = ""): string {
  return createHash("sha256").update(token + sufixo).digest("hex");
}

function inicioDoDiaSP(agora: Date): Date {
  const [a, m, d] = diaSaoPaulo(agora).split("-").map(Number);
  return new Date(Date.UTC(a, m - 1, d, 3, 0, 0));
}

function dadosVisitante(req: Request, agora: Date): { hash: string | null; robo: boolean } {
  const segredo = segredoAnuncios();
  const ua = req.headers.get("user-agent");
  const robo = ehRobo(ua);
  if (!segredo) return { hash: null, robo };
  return { hash: hashVisitante(ipDoCliente(req), ua, segredo, agora), robo };
}

/**
 * Conta uma impressão (POST /api/anuncios/impressao {token}). Valida o token, deduplica pelo token e grava
 * o evento bruto (sem cobrança). Idempotente: repetir o mesmo token não conta de novo.
 */
export async function registrarImpressao(token: unknown, req: Request, agora: Date = new Date()): Promise<{ ok: boolean }> {
  const segredo = segredoAnuncios();
  if (!segredo) return { ok: false };
  const payload = verificarToken(token, segredo, agora.getTime());
  if (!payload || payload.t !== "imp") return { ok: false };
  const { hash } = dadosVisitante(req, agora);
  try {
    await prisma.anuncioEvento.create({ data: {
      tipo: "impressao", campanhaId: payload.c, posicao: payload.p,
      cidadeSlug: payload.cid || null, servico: payload.s || null,
      custoCentavos: 0, cobrado: false, visitanteHash: hash, tokenRef: refToken(token as string),
    } });
  } catch (error) {
    // Duplicado (mesmo token) ou campanha removida (FK): idempotente / ignora.
    if (error instanceof Prisma.PrismaClientKnownRequestError && (error.code === "P2002" || error.code === "P2003")) return { ok: true };
    throw error;
  }
  return { ok: true };
}

export interface ResultadoClique {
  destino: string | null; // URL para o 302; null → redireciona para a home sem cobrar
  cobrado: boolean;
}

/**
 * Registra o clique e decide a cobrança (GET /a/c/<token>). Devolve o destino para o 302. Token inválido/
 * vencido/adulterado → destino null (o chamador redireciona para a home, sem cobrar). Idempotente por token.
 */
export async function registrarClique(token: string, req: Request, agora: Date = new Date()): Promise<ResultadoClique> {
  const segredo = segredoAnuncios();
  if (!segredo) return { destino: null, cobrado: false };
  const payload = verificarToken(token, segredo, agora.getTime());
  if (!payload || payload.t !== "clk") return { destino: null, cobrado: false };

  const campanha = await prisma.anuncioCampanha.findUnique({ where: { id: payload.c }, include: { criativo: true, anunciante: true } });
  if (!campanha) return { destino: null, cobrado: false };
  const destino = campanha.criativo.destinoUrl;

  const ref = refToken(token);
  // Cria o evento de clique (cobrado=false). Dedup por token: um segundo clique do mesmo token não repete.
  let novo = true;
  try {
    await prisma.anuncioEvento.create({ data: {
      tipo: "clique", campanhaId: campanha.id, posicao: payload.p,
      cidadeSlug: payload.cid || null, servico: payload.s || null,
      custoCentavos: 0, cobrado: false, visitanteHash: dadosVisitante(req, agora).hash, tokenRef: ref,
    } });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") novo = false;
    else if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2003") return { destino, cobrado: false };
    else throw error;
  }

  // Clique em destino WhatsApp conta também como "contato" (dedup próprio por token).
  if (campanha.criativo.destinoTipo === "whatsapp") {
    await prisma.anuncioEvento.create({ data: {
      tipo: "contato", campanhaId: campanha.id, posicao: payload.p,
      cidadeSlug: payload.cid || null, servico: payload.s || null, cobrado: false, tokenRef: refToken(token, ":contato"),
    } }).catch(() => {});
  }

  if (!novo) return { destino, cobrado: false }; // token já processado: não cobra de novo

  const cobrado = await avaliarCobranca(campanha, payload, req, ref, agora);
  return { destino, cobrado };
}

/** Decide e aplica a cobrança do clique. Devolve se cobrou. Não lança. */
async function avaliarCobranca(
  campanha: Prisma.AnuncioCampanhaGetPayload<{ include: { criativo: true; anunciante: true } }>,
  payload: TokenPeca, req: Request, ref: string, agora: Date,
): Promise<boolean> {
  if (campanha.tipo !== "CPC") return false; // patrocínio não cobra por clique
  const preco = payload.v;
  if (preco <= 0) return false;
  const { hash, robo } = dadosVisitante(req, agora);
  if (robo || !hash) return false; // robô conhecido / sem segredo: não cobra

  const inicioDia = inicioDoDiaSP(agora);
  const limite24h = new Date(agora.getTime() - 24 * 3600_000);

  // Repetição do mesmo visitante na mesma campanha em 24 h (cobrada) → não cobra.
  const repetiu = await prisma.anuncioEvento.count({ where: { campanhaId: campanha.id, tipo: "clique", cobrado: true, visitanteHash: hash, createdAt: { gte: limite24h } } });
  if (repetiu > 0) return false;

  // Teto diário de cliques cobrados por visitante (todas as campanhas).
  const cobradosHoje = await prisma.anuncioEvento.count({ where: { tipo: "clique", cobrado: true, visitanteHash: hash, createdAt: { gte: inicioDia } } });
  if (cobradosHoje >= adsCliquesCobradosMaxVisitanteDia()) return false;

  // Orçamento diário não excedido.
  if (campanha.orcamentoDiarioCentavos != null) {
    const gasto = (await prisma.anuncioEvento.aggregate({ _sum: { custoCentavos: true }, where: { campanhaId: campanha.id, cobrado: true, createdAt: { gte: inicioDia } } }))._sum.custoCentavos ?? 0;
    if (gasto + preco > campanha.orcamentoDiarioCentavos) return false;
  }

  // Debita o saldo (idempotente por token). Saldo insuficiente → não cobra e marca SEM_SALDO.
  const r = await debitarClique(campanha.anuncianteId, preco, ref);
  if (!r.ok) {
    if (r.motivo === "saldo_insuficiente") await marcarSemSaldoSePreciso(campanha.id, campanha.lanceCentavos ?? 0);
    return false;
  }
  // Marca o evento como cobrado.
  await prisma.anuncioEvento.updateMany({ where: { tokenRef: ref, tipo: "clique" }, data: { cobrado: true, custoCentavos: preco } });
  // Saldo abaixo do lance → campanha SEM_SALDO (pausa de servir).
  if ((r.saldoApos ?? 0) < (campanha.lanceCentavos ?? 0)) await marcarSemSaldoSePreciso(campanha.id, campanha.lanceCentavos ?? 0);
  return true;
}

async function marcarSemSaldoSePreciso(campanhaId: string, lance: number): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const c = await tx.anuncioCampanha.findUnique({ where: { id: campanhaId }, include: { anunciante: true } });
    if (!c || c.status !== "ATIVA") return;
    if (c.anunciante.saldoCentavos < lance) await tx.anuncioCampanha.update({ where: { id: campanhaId }, data: { status: "SEM_SALDO" } });
  });
}
