/**
 * Cadastro, entrada (login sem senha por WhatsApp) e ativação do anunciante (fase 20). O login reaproveita
 * o mesmo mecanismo de confirmação por WhatsApp já existente: o responsável envia "CONFIRMAR <token>" ao
 * número oficial (mensagem iniciada por ele), e o sistema responde, na mesma conversa, com o link de acesso
 * de uso único ao painel. NÃO envia nenhuma mensagem que não seja resposta a uma mensagem dele.
 *
 * Este módulo NÃO importa verification.ts (evita ciclo): verification.ts é quem chama confirmarEntradaAnunciante.
 */
import { randomBytes, createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "../db";
import { SITE_URL } from "../../oficios";
import { normalizarWhatsApp } from "../public-request";
import { cnpjAnuncianteValido, normalizarCnpjAnuncio } from "./documento";
import { categoriaPermitida } from "./categorias";
import { adsConsultaCnpj } from "./config";
import { criarTokenLoginAnunciante } from "./sessao";

/** Versão dos Termos do Anunciante. Constante (muda só com os termos). */
export const TERMOS_ANUNCIANTE_VERSAO = "2026-12-15";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

/** Código público curto e aleatório (nunca o id interno). */
function gerarCodigoPublico(): string {
  return randomBytes(5).toString("hex"); // 10 chars
}

/** Número oficial do WhatsApp público (mesma fonte de verification.ts). */
function numeroOficial(): string {
  return process.env.WHATSAPP_PUBLIC_NUMBER ?? "5511952133575";
}

export interface EntradaCadastro {
  cnpj: string;
  razaoSocial: string;
  nomeExibicao: string;
  site?: string | null;
  emailContato: string;
  whatsappResponsavel: string;
  categoria: string;
  aceiteTermos: boolean;
}

export interface ResultadoCadastro {
  ok: boolean;
  erro?: string;
  jaExiste?: boolean;
  linkConfirmacao?: string;
  anuncianteId?: string;
  emRevisao?: boolean;
}

const RE_EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/;

/** Consulta pública de CNPJ (BrasilAPI), com timeout curto. ATIVA → ok; falha de rede → null (segue sem). */
async function consultarSituacaoCnpj(cnpj: string): Promise<"ATIVA" | "INATIVA" | null> {
  if (adsConsultaCnpj() !== "brasilapi") return "ATIVA"; // sem consulta: não barra
  if (!/^\d{14}$/.test(cnpj)) return "ATIVA"; // alfanumérico: a BrasilAPI ainda é numérica; não barra
  try {
    const resp = await fetch(`https://brasilapi.com.br/api/cnpj/v1/${cnpj}`, { signal: AbortSignal.timeout(4000), cache: "no-store" });
    if (!resp.ok) return null;
    const body = await resp.json() as { descricao_situacao_cadastral?: string };
    const s = (body.descricao_situacao_cadastral ?? "").toUpperCase();
    return s === "ATIVA" ? "ATIVA" : "INATIVA";
  } catch {
    return null; // falha de rede: segue sem consulta, marca para revisão
  }
}

/**
 * Cadastra um anunciante. Valida CNPJ (numérico/alfanumérico), categoria, tamanhos e aceite. CNPJ já
 * cadastrado → resposta NEUTRA (não revela). Cria em PENDENTE_VERIFICACAO e devolve o link de confirmação.
 */
export async function cadastrarAnunciante(entrada: EntradaCadastro): Promise<ResultadoCadastro> {
  const cnpj = normalizarCnpjAnuncio(entrada.cnpj);
  if (!cnpjAnuncianteValido(cnpj)) return { ok: false, erro: "cnpj_invalido" };
  if (!categoriaPermitida(entrada.categoria)) return { ok: false, erro: "categoria_invalida" };
  if (!entrada.aceiteTermos) return { ok: false, erro: "aceite_obrigatorio" };
  const razaoSocial = (entrada.razaoSocial ?? "").trim();
  const nomeExibicao = (entrada.nomeExibicao ?? "").trim();
  if (!razaoSocial || razaoSocial.length > 200) return { ok: false, erro: "razao_invalida" };
  if (!nomeExibicao || nomeExibicao.length > 40) return { ok: false, erro: "nome_invalido" };
  if (!RE_EMAIL.test(entrada.emailContato ?? "")) return { ok: false, erro: "email_invalido" };
  const whatsapp = normalizarWhatsApp(entrada.whatsappResponsavel);
  if (!whatsapp) return { ok: false, erro: "whatsapp_invalido" };
  let site: string | null = null;
  if (entrada.site && entrada.site.trim()) {
    try {
      const u = new URL(entrada.site.trim());
      if (u.protocol !== "https:") return { ok: false, erro: "site_invalido" };
      site = u.toString();
    } catch {
      return { ok: false, erro: "site_invalido" };
    }
  }

  // CNPJ já cadastrado → neutro (não revela).
  const existente = await prisma.anunciante.findUnique({ where: { cnpj } });
  if (existente) return { ok: true, jaExiste: true };

  // Consulta pública opcional: inapta → recusa; falha de rede → segue e marca para revisão.
  const situacao = await consultarSituacaoCnpj(cnpj);
  if (situacao === "INATIVA") return { ok: false, erro: "cnpj_inativo" };
  const emRevisao = situacao === null;

  const anunciante = await prisma.anunciante.create({ data: {
    codigo: gerarCodigoPublico(), cnpj, razaoSocial, nomeExibicao, site, emailContato: entrada.emailContato.trim(),
    whatsappResponsavel: whatsapp, categoria: entrada.categoria, status: "PENDENTE_VERIFICACAO",
    termosVersao: TERMOS_ANUNCIANTE_VERSAO, termosAceitosEm: new Date(), cnpjConsultaPendente: emRevisao,
  } }).catch(async (error) => {
    // Corrida no índice único do CNPJ: neutro.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return null;
    throw error;
  });
  if (!anunciante) return { ok: true, jaExiste: true };

  await avisarOperadorNovoAnunciante(anunciante.id, anunciante.codigo, entrada.categoria, emRevisao);
  const linkConfirmacao = await criarLinkEntrada(anunciante.id, whatsapp);
  return { ok: true, linkConfirmacao, anuncianteId: anunciante.id, emRevisao };
}

/** Aviso ao operador (sem PII além do código) de um novo cadastro de anunciante. Dedup por anuncianteId. */
async function avisarOperadorNovoAnunciante(anuncianteId: string, codigo: string, categoria: string, emRevisao: boolean): Promise<void> {
  const operador = normalizarWhatsApp(process.env.OWNER_ALERT_WHATSAPP);
  if (!operador) return;
  const extra = emRevisao ? " Consulta de CNPJ falhou — conferir manualmente." : "";
  await prisma.outboundMessage.createMany({ skipDuplicates: true, data: [{
    key: `anuncio-cadastro:${anuncianteId}`, recipient: operador, kind: "TEXT",
    payload: { text: `PedreirosBR — operador: novo anunciante ${codigo} (categoria ${categoria}) iniciou cadastro.${extra}` },
  }] }).catch(() => {});
}

/** Cria o VerificationRequest kind ANUNCIANTE_ENTRAR e devolve o link wa.me "CONFIRMAR <token>". */
async function criarLinkEntrada(anuncianteId: string, whatsapp: string): Promise<string> {
  const token = randomBytes(24).toString("hex");
  await prisma.verificationRequest.create({ data: {
    tokenHash: sha(token), kind: "ANUNCIANTE_ENTRAR", whatsapp, data: { anuncianteId },
    expiresAt: new Date(Date.now() + 30 * 60000),
  } });
  return `https://wa.me/${numeroOficial()}?text=${encodeURIComponent(`CONFIRMAR ${token}`)}`;
}

/**
 * /anuncie/entrar: gera um novo link de confirmação a partir do CNPJ OU WhatsApp. Resposta NEUTRA e
 * INDISTINGUÍVEL: existindo a conta, o link carrega um token que resolve; não existindo, carrega um token
 * ALEATÓRIO (não gravado) com o MESMO formato — ao confirmar, a pessoa recebe a mesma mensagem genérica de
 * "não foi possível" (igual a um link vencido). Assim a resposta não revela se há conta.
 */
export async function iniciarEntrada(cnpjOuWhatsapp: string): Promise<{ linkConfirmacao: string }> {
  const cnpj = normalizarCnpjAnuncio(cnpjOuWhatsapp);
  const whatsapp = normalizarWhatsApp(cnpjOuWhatsapp);
  let anunciante = null as Awaited<ReturnType<typeof prisma.anunciante.findUnique>> | null;
  if (cnpjAnuncianteValido(cnpj)) anunciante = await prisma.anunciante.findUnique({ where: { cnpj } });
  if (!anunciante && whatsapp) anunciante = await prisma.anunciante.findFirst({ where: { whatsappResponsavel: whatsapp } });
  if (anunciante && anunciante.status !== "SUSPENSO") {
    return { linkConfirmacao: await criarLinkEntrada(anunciante.id, anunciante.whatsappResponsavel) };
  }
  // Neutro e indistinguível: token aleatório não gravado (confirmar devolve a mensagem genérica).
  const falso = randomBytes(24).toString("hex");
  return { linkConfirmacao: `https://wa.me/${numeroOficial()}?text=${encodeURIComponent(`CONFIRMAR ${falso}`)}` };
}

/**
 * Chamado por verification.ts quando o responsável confirma (CONFIRMAR <token>) de um kind ANUNCIANTE_ENTRAR.
 * Ativa o anunciante e devolve o texto de resposta com o link de acesso de uso único ao painel. Roda dentro
 * da transação do confirmarWhatsApp (recebe o tx).
 */
export async function confirmarEntradaAnunciante(tx: Prisma.TransactionClient, data: Record<string, unknown>, whatsapp: string): Promise<string> {
  const anuncianteId = typeof data.anuncianteId === "string" ? data.anuncianteId : null;
  const falha = "Não foi possível concluir seu acesso de anunciante. Tente novamente pelo site ou fale em contato@jeafex.com.br.";
  if (!anuncianteId) return falha;
  const anunciante = await tx.anunciante.findUnique({ where: { id: anuncianteId } });
  if (!anunciante || anunciante.whatsappResponsavel !== whatsapp) return falha;
  if (anunciante.status === "SUSPENSO") return "Sua conta de anunciante está suspensa. Fale com a gente em contato@jeafex.com.br.";
  if (anunciante.status !== "ATIVO") {
    await tx.anunciante.update({ where: { id: anunciante.id }, data: { status: "ATIVO", verificadoEm: new Date() } });
  }
  const token = await criarTokenLoginAnunciante(anunciante.id, whatsapp, tx as unknown as typeof prisma);
  const url = `${SITE_URL}/anuncie/painel/entrar?t=${token}`;
  return `Pronto! Sua conta de anunciante no PedreirosBR (${anunciante.nomeExibicao}) está ativa. Acesse o painel por este link de uso único, válido por 30 minutos: ${url}`;
}
