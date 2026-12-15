/**
 * Medição e antifraude de anúncios (fase 20). Impressão só conta quando o cliente diz que a peça ficou
 * visível (o servidor valida o token e deduplica). Clique passa pelo redirect assinado /a/c/<token>; a
 * COBRANÇA só acontece se: campanha/criativo/anunciante ainda em bom estado (ATIVA/APROVADO/ATIVO),
 * anunciante com saldo, orçamento diário não excedido, não é robô, não é repetição do mesmo visitante na
 * mesma campanha em 24 h e o visitante não passou do teto diário de cliques cobrados. Tudo — evento, débito,
 * marcação de cobrado e SEM_SALDO — na MESMA transação, serializada por advisory lock (visitante+campanha).
 * Visitante = HMAC(ip + user-agent + dia); o IP NUNCA é gravado; janela de 24 h confere hash de hoje e ontem.
 */
import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "../db";
import { ipDoCliente } from "../public-request";
import { segredoAnuncios, adsCliquesCobradosMaxVisitanteDia, diaSaoPaulo } from "./config";
import { verificarToken, hashVisitante, ehRobo } from "./tokens";
import { aplicarLancamentoTx } from "./saldo";

/** Referência curta e estável de um token (nunca guardamos o token inteiro num índice). */
function refToken(token: string, sufixo = ""): string {
  return createHash("sha256").update(token + sufixo).digest("hex");
}

function inicioDoDiaSP(agora: Date): Date {
  const [a, m, d] = diaSaoPaulo(agora).split("-").map(Number);
  return new Date(Date.UTC(a, m - 1, d, 3, 0, 0));
}

function dadosVisitante(req: Request, agora: Date): { hashHoje: string | null; hashOntem: string | null; robo: boolean } {
  const segredo = segredoAnuncios();
  const ua = req.headers.get("user-agent");
  const robo = ehRobo(ua);
  if (!segredo) return { hashHoje: null, hashOntem: null, robo };
  const ip = ipDoCliente(req);
  return {
    hashHoje: hashVisitante(ip, ua, segredo, agora),
    hashOntem: hashVisitante(ip, ua, segredo, new Date(agora.getTime() - 86400000)),
    robo,
  };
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
  const { hashHoje, robo } = dadosVisitante(req, agora);
  // Robô conhecido não entra na medição comercial (impressão não conta; não enviesa o CTR do leilão).
  if (robo) return { ok: true };
  try {
    await prisma.anuncioEvento.create({ data: {
      tipo: "impressao", campanhaId: payload.c, posicao: payload.p,
      cidadeSlug: payload.cid || null, servico: payload.s || null,
      custoCentavos: 0, cobrado: false, visitanteHash: hashHoje, tokenRef: refToken(token as string),
    } });
  } catch (error) {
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
 * Evento, cobrança e estado da campanha são gravados na MESMA transação (serializada por visitante+campanha).
 */
export async function registrarClique(token: string, req: Request, agora: Date = new Date()): Promise<ResultadoClique> {
  const segredo = segredoAnuncios();
  if (!segredo) return { destino: null, cobrado: false };
  const payload = verificarToken(token, segredo, agora.getTime());
  if (!payload || payload.t !== "clk") return { destino: null, cobrado: false };

  const campanha = await prisma.anuncioCampanha.findUnique({ where: { id: payload.c }, include: { criativo: true, anunciante: true } });
  if (!campanha) return { destino: null, cobrado: false };
  // Destino só quando a peça ainda está APROVADA e o anunciante ATIVO: um criativo que voltou a EM_ANALISE/
  // REPROVADO ou um anunciante SUSPENSO não encaminha a ninguém (vai para a home).
  const destino = campanha.criativo.status === "APROVADO" && campanha.anunciante.status === "ATIVO" ? campanha.criativo.destinoUrl : null;
  const ref = refToken(token);
  const { hashHoje, hashOntem, robo } = dadosVisitante(req, agora);
  // Robô conhecido: não registra clique/contato nem cobra (não enviesa CTR/contatos). Só redireciona.
  if (robo) return { destino, cobrado: false };
  const preco = payload.v;
  const inicioDia = inicioDoDiaSP(agora);
  const limite24h = new Date(agora.getTime() - 24 * 3600_000);

  let cobrado = false;
  try {
    await prisma.$transaction(async (tx) => {
      // Serializa concorrência em DUAS dimensões, em ordem FIXA (campanha → visitante) para não dar deadlock:
      //  - trava da CAMPANHA: o orçamento diário é por campanha (vários visitantes não furam o teto juntos);
      //  - trava do VISITANTE: o teto diário de cliques cobrados é por visitante (várias campanhas não furam).
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"clk:camp:" + campanha.id}))`;
      if (hashHoje) await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"clk:vis:" + hashHoje}))`;

      // Clique (cobrado=false). Dedup por token: um segundo clique do mesmo token não repete.
      let novo = true;
      try {
        await tx.anuncioEvento.create({ data: {
          tipo: "clique", campanhaId: campanha.id, posicao: payload.p,
          cidadeSlug: payload.cid || null, servico: payload.s || null,
          custoCentavos: 0, cobrado: false, visitanteHash: hashHoje, tokenRef: ref,
        } });
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") novo = false;
        else throw error;
      }
      // Clique em destino WhatsApp conta também como "contato" (dedup próprio por token).
      if (campanha.criativo.destinoTipo === "whatsapp") {
        await tx.anuncioEvento.createMany({ data: [{
          tipo: "contato", campanhaId: campanha.id, posicao: payload.p,
          cidadeSlug: payload.cid || null, servico: payload.s || null, cobrado: false, tokenRef: refToken(token, ":contato"),
        }], skipDuplicates: true });
      }
      if (!novo) return; // token já processado: não cobra de novo

      if (campanha.tipo !== "CPC" || preco <= 0 || !hashHoje) return;

      // Revalida o estado AGORA (pausa/suspensão/reprovação entre a exibição e o clique não cobram).
      const atual = await tx.anuncioCampanha.findUnique({ where: { id: campanha.id }, include: { criativo: true, anunciante: true } });
      if (!atual || atual.status !== "ATIVA" || atual.criativo.status !== "APROVADO" || atual.anunciante.status !== "ATIVO") return;

      const hashes = [hashHoje, hashOntem].filter(Boolean) as string[];
      // Repetição do mesmo visitante na mesma campanha em 24 h (confere hoje e ontem) → não cobra.
      const repetiu = await tx.anuncioEvento.count({ where: { campanhaId: campanha.id, tipo: "clique", cobrado: true, visitanteHash: { in: hashes }, createdAt: { gte: limite24h } } });
      if (repetiu > 0) return;
      // Teto diário de cliques cobrados por visitante (dia SP corrente).
      const cobradosHoje = await tx.anuncioEvento.count({ where: { tipo: "clique", cobrado: true, visitanteHash: hashHoje, createdAt: { gte: inicioDia } } });
      if (cobradosHoje >= adsCliquesCobradosMaxVisitanteDia()) return;
      // Orçamento diário não excedido.
      if (atual.orcamentoDiarioCentavos != null) {
        const gasto = (await tx.anuncioEvento.aggregate({ _sum: { custoCentavos: true }, where: { campanhaId: campanha.id, cobrado: true, createdAt: { gte: inicioDia } } }))._sum.custoCentavos ?? 0;
        if (gasto + preco > atual.orcamentoDiarioCentavos) return;
      }
      // Débito do saldo, idempotente por token, na MESMA transação.
      const deb = await aplicarLancamentoTx(tx, { anuncianteId: atual.anuncianteId, tipo: "DEBITO_CLIQUE", valorCentavos: -Math.abs(preco), referencia: ref });
      if (!deb.ok) {
        if (deb.motivo === "saldo_insuficiente" && atual.status === "ATIVA" && (deb.saldoApos ?? 0) < (atual.lanceCentavos ?? 0)) {
          await tx.anuncioCampanha.update({ where: { id: atual.id }, data: { status: "SEM_SALDO" } });
        }
        return;
      }
      await tx.anuncioEvento.updateMany({ where: { tokenRef: ref, tipo: "clique" }, data: { cobrado: true, custoCentavos: preco } });
      cobrado = true;
      // Saldo abaixo do lance → campanha SEM_SALDO (para de servir).
      if ((deb.saldoApos ?? 0) < (atual.lanceCentavos ?? 0) && atual.status === "ATIVA") {
        await tx.anuncioCampanha.update({ where: { id: atual.id }, data: { status: "SEM_SALDO" } });
      }
    });
  } catch (error) {
    // Campanha removida (FK) ou falha transacional: redireciona sem cobrar (nada foi commitado).
    if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2003")) {
      console.error("[anuncios] clique não registrado; sem cobrança");
    }
    return { destino, cobrado: false };
  }
  return { destino, cobrado };
}
