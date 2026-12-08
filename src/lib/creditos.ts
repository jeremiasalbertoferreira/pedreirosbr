/**
 * Ledger ÚNICO de créditos EXTRAS do profissional (fase 12).
 *
 * Os N grátis INICIAIS (PEDIDOS_GRATIS_LIMITE) CONTINUAM sendo o contador derivado de LeadDelivery
 * (GRATIS/ENTREGUE) — este módulo NÃO os conta nem migra. Aqui ficam só os créditos EXTRAS e seu consumo:
 *   - INDICACAO: quem indica outro ganha +INDICACAO_CREDITOS quando o indicado PUBLICA o perfil (uma vez).
 *   - CREDITO_72H: pagou por um contato (PAGO) e o cliente não respondeu → +1 (máx. 1/30 dias por pedreiro).
 *   - AJUSTE_OPERADOR: ajuste manual com motivo, via /api/internal/operations.
 *   - CONSUMO: -1 quando uma entrega gasta um crédito (tipo de entrega novo CREDITO, sem cobrança).
 *
 * Saldo = soma(delta). O consumo é atômico e idempotente: acontece DENTRO da transação de
 * comprometerEntrega, que serializa as decisões de entrega do profissional com SELECT ... FOR UPDATE —
 * então duas entregas concorrentes nunca gastam o mesmo crédito, e o saldo nunca fica negativo. O índice
 * único deliveryId garante no máximo UM consumo por entrega (defesa em profundidade).
 *
 * Ordem de uso numa entrega (comprometerEntrega): grátis iniciais → crédito extra (este ledger) → oferta
 * paga. A assinatura mantém precedência (assinante em dia recebe tudo pela assinatura e NÃO gasta crédito).
 */
import type { Prisma, PrismaClient, Professional } from "@prisma/client";
import { prisma } from "./db";

type Db = PrismaClient | Prisma.TransactionClient;
type Env = Record<string, string | undefined>;

/** Inteiro dentro da faixa, ou o padrão (fail-closed, estilo proposta.ts). */
function inteiroEntre(valor: string | undefined, min: number, max: number, padrao: number): number {
  if (valor === undefined || valor.trim() === "") return padrao;
  const n = Number(valor);
  return Number.isInteger(n) && n >= min && n <= max ? n : padrao;
}

/** Créditos que quem indica ganha quando o indicado publica o perfil. Padrão 2. */
export function indicacaoCreditos(env: Env = process.env): number {
  return inteiroEntre(env.INDICACAO_CREDITOS, 1, 1000, 2);
}

/** Máximo de créditos CREDITO_72H por pedreiro numa janela de 30 dias. Padrão 1. */
export function credito72hMax30d(env: Env = process.env): number {
  return inteiroEntre(env.CREDITO_72H_MAX_30D, 0, 100, 1);
}

/** Flag do crédito automático "cliente não respondeu" (CREDITO_72H). Padrão LIGADO ("true"). */
export function credito72hHabilitado(env: Env = process.env): boolean {
  const v = (env.CREDITO_72H_ENABLED ?? "true").trim().toLowerCase();
  return v !== "false" && v !== "0" && v !== "off";
}

/** Saldo de créditos extras do profissional (soma dos deltas do ledger). Nunca negativo em operação normal. */
export async function saldoCreditos(db: Db, professionalId: string): Promise<number> {
  const r = await db.creditoMovimento.aggregate({ where: { professionalId }, _sum: { delta: true } });
  return r._sum.delta ?? 0;
}

/**
 * Consome UM crédito para uma entrega, DENTRO da transação do chamador (comprometerEntrega), que já
 * segura o FOR UPDATE do profissional. Idempotente pelo índice único deliveryId. Lança se faltar saldo
 * (o chamador só chama depois de checar saldoCreditos > 0 sob a mesma trava).
 */
export async function consumirCreditoNaEntrega(tx: Prisma.TransactionClient, professionalId: string, deliveryId: string): Promise<void> {
  await tx.creditoMovimento.create({ data: { professionalId, tipo: "CONSUMO", delta: -1, deliveryId, motivo: "entrega com crédito extra" } });
}

/**
 * Credita INDICACAO a quem indicou ESTE profissional, no momento em que ELE publica o perfil. Uma vez só
 * por indicado (idempotente pela chave "ind:<indicadoId>"). Bloqueia auto-indicação: mesmo id, mesmo
 * telefone ou mesmo CPF entre indicador e indicado não gera crédito. Nunca lança (engole erros). Devolve
 * true se de fato creditou agora.
 */
export async function creditarIndicacaoAoPublicar(indicadoId: string, env: Env = process.env): Promise<boolean> {
  try {
    const indicado = await prisma.professional.findUnique({ where: { id: indicadoId } });
    if (!indicado?.indicadoPorProfessionalId) return false;
    const indicador = await prisma.professional.findUnique({ where: { id: indicado.indicadoPorProfessionalId } });
    if (!indicador) return false;
    // Auto-indicação: mesmo cadastro, mesmo telefone ou mesmo CPF (quando ambos têm) não vale.
    if (indicador.id === indicado.id) return false;
    if (indicador.whatsapp === indicado.whatsapp) return false;
    if (indicador.cpf && indicado.cpf && indicador.cpf === indicado.cpf) return false;
    await prisma.creditoMovimento.create({ data: {
      professionalId: indicador.id, tipo: "INDICACAO", delta: indicacaoCreditos(env),
      chave: `ind:${indicado.id}`, motivo: "indicado publicou o perfil",
    } });
    return true;
  } catch {
    // Idempotência (P2002 na chave) ou qualquer falha: nunca quebra a publicação.
    return false;
  }
}

/**
 * Grava o indicador de um profissional AINDA NÃO publicado, uma vez só (nunca sobrescreve). Usado no
 * cadastro (verification) e pelo comando INDICADO POR <slug>. Bloqueia auto-indicação por telefone/CPF e
 * exige que o indicador exista. Devolve o motivo do resultado para a mensagem ao usuário.
 */
export async function definirIndicador(indicadoId: string, indicadorSlug: string):
  Promise<{ ok: boolean; motivo: "definido" | "ja_tinha" | "ja_publicado" | "indicador_invalido" | "auto_indicacao" }> {
  const indicado = await prisma.professional.findUnique({ where: { id: indicadoId } });
  if (!indicado) return { ok: false, motivo: "indicador_invalido" };
  if (indicado.perfilPublicoOptIn) return { ok: false, motivo: "ja_publicado" };
  if (indicado.indicadoPorProfessionalId) return { ok: false, motivo: "ja_tinha" };
  const indicador = await buscarIndicadorPorSlug(indicadorSlug);
  if (!indicador) return { ok: false, motivo: "indicador_invalido" };
  if (indicador.id === indicado.id || indicador.whatsapp === indicado.whatsapp ||
      (indicador.cpf && indicado.cpf && indicador.cpf === indicado.cpf)) return { ok: false, motivo: "auto_indicacao" };
  // Grava só se continua sem indicador (corrida): condicional no updateMany.
  const r = await prisma.professional.updateMany({
    where: { id: indicadoId, indicadoPorProfessionalId: null, perfilPublicoOptIn: false },
    data: { indicadoPorProfessionalId: indicador.id },
  });
  return r.count ? { ok: true, motivo: "definido" } : { ok: false, motivo: "ja_tinha" };
}

/** Resolve o slug (perfil público) de um indicador para o profissional, ou null. */
export async function buscarIndicadorPorSlug(slug: string): Promise<Professional | null> {
  const limpo = (slug || "").trim().toLowerCase().replace(/^\/+|\/+$/g, "");
  if (!/^[a-z0-9-]{3,80}$/.test(limpo)) return null;
  return prisma.professional.findUnique({ where: { slug: limpo } });
}

/**
 * CLIENTE NAO RESPONDEU (fase 12): o profissional pagou por um contato (PAGO) e o cliente não respondeu.
 * Credita +1 automaticamente, respeitando:
 *   - só vale para uma entrega PAGO ENTREGUE (ele pagou de verdade); nunca estorna o Pix, é CRÉDITO;
 *   - só na janela 72 h–7 dias depois da entrega (entregueEm);
 *   - no máximo CREDITO_72H_MAX_30D por 30 dias por pedreiro;
 *   - uma vez por entrega (idempotente pela chave "c72:<deliveryId>").
 * Flag CREDITO_72H_ENABLED (padrão true). Devolve a mensagem ao profissional, ou uma orientação honesta
 * quando não há entrega elegível. `agora` é injetável para teste.
 */
export async function registrarCredito72h(professional: Professional, agora: Date = new Date()): Promise<string> {
  const primeiroNome = professional.nome.split(" ")[0];
  if (!credito72hHabilitado()) {
    return `${primeiroNome}, este crédito automático está indisponível no momento. Em dúvida, fale em contato@jeafex.com.br.`;
  }
  const limiteInicio = new Date(agora.getTime() - 7 * 86400000);  // até 7 dias depois da entrega
  const limiteFim = new Date(agora.getTime() - 72 * 3600000);     // pelo menos 72 h depois da entrega
  // Entregas pagas, entregues na janela, que ainda não geraram este crédito.
  const candidatas = await prisma.leadDelivery.findMany({
    where: { professionalId: professional.id, tipo: "PAGO", estado: "ENTREGUE",
      entregueEm: { gte: limiteInicio, lte: limiteFim } },
    orderBy: { entregueEm: "desc" }, select: { id: true },
  });
  if (!candidatas.length) {
    // Há pagamento recente, mas ainda dentro das 72 h? Mensagem específica ajuda o profissional.
    const recente = await prisma.leadDelivery.count({ where: { professionalId: professional.id, tipo: "PAGO", estado: "ENTREGUE", entregueEm: { gt: limiteFim } } });
    return recente
      ? `${primeiroNome}, o crédito por cliente que não respondeu só vale a partir de 72 horas depois que você recebeu o contato. Tente de novo mais tarde; nada foi cobrado nem estornado.`
      : `${primeiroNome}, não encontrei um contato pago seu entre 72 horas e 7 dias atrás para aplicar este crédito. Ele vale só para contatos que você pagou e o cliente não respondeu. Em dúvida, fale em contato@jeafex.com.br.`;
  }
  const jaCreditadas = new Set((await prisma.creditoMovimento.findMany({
    where: { professionalId: professional.id, tipo: "CREDITO_72H", chave: { in: candidatas.map(c => `c72:${c.id}`) } },
    select: { chave: true },
  })).map(m => m.chave));
  const alvo = candidatas.find(c => !jaCreditadas.has(`c72:${c.id}`));
  if (!alvo) {
    return `${primeiroNome}, você já usou o crédito por cliente que não respondeu para os seus contatos pagos recentes. Nada foi cobrado nem estornado.`;
  }
  // Teto de 1 (ou CREDITO_72H_MAX_30D) por 30 dias por pedreiro.
  const desde30d = new Date(agora.getTime() - 30 * 86400000);
  const no30d = await prisma.creditoMovimento.count({ where: { professionalId: professional.id, tipo: "CREDITO_72H", createdAt: { gte: desde30d } } });
  if (no30d >= credito72hMax30d()) {
    return `${primeiroNome}, este crédito é limitado a ${credito72hMax30d()} por mês e você já usou o do período. Ele volta a ficar disponível depois de 30 dias. Nada foi cobrado nem estornado.`;
  }
  try {
    await prisma.creditoMovimento.create({ data: {
      professionalId: professional.id, tipo: "CREDITO_72H", delta: 1,
      chave: `c72:${alvo.id}`, motivo: "cliente não respondeu (pago, 72h–7d)",
    } });
  } catch {
    return `${primeiroNome}, não consegui registrar o crédito agora. Tente de novo em instantes; nada foi cobrado nem estornado.`;
  }
  const saldo = await saldoCreditos(prisma, professional.id);
  return `Pronto, ${primeiroNome}: como o cliente não respondeu, adicionamos 1 crédito à sua conta (não estornamos o Pix — é um crédito para o próximo contato). ` +
    `Você tem ${saldo} ${saldo === 1 ? "crédito" : "créditos"}. O próximo contato será entregue usando um crédito, sem nova cobrança. Responda MEUS PEDIDOS para ver sua situação.`;
}

/**
 * Ajuste manual do operador (±), com motivo, via /api/internal/operations. Nunca deixa o saldo ficar
 * negativo (um delta negativo é limitado ao saldo atual). Devolve o movimento aplicado e o saldo final.
 */
export async function ajusteOperador(professionalId: string, delta: number, motivo: string):
  Promise<{ ok: boolean; motivo?: string; deltaAplicado?: number; saldo?: number }> {
  if (!Number.isInteger(delta) || delta === 0) return { ok: false, motivo: "delta_invalido" };
  const prof = await prisma.professional.findUnique({ where: { id: professionalId }, select: { id: true } });
  if (!prof) return { ok: false, motivo: "profissional_inexistente" };
  const texto = (motivo || "").trim().slice(0, 200);
  if (!texto) return { ok: false, motivo: "motivo_obrigatorio" };
  return prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "Professional" WHERE id = ${professionalId} FOR UPDATE`;
    const saldoAtual = await saldoCreditos(tx, professionalId);
    // Nunca deixa o saldo negativo: um débito maior que o saldo é limitado ao saldo disponível.
    const deltaAplicado = delta < 0 ? -Math.min(saldoAtual, -delta) : delta;
    if (deltaAplicado === 0) return { ok: false, motivo: "saldo_insuficiente", saldo: saldoAtual };
    await tx.creditoMovimento.create({ data: { professionalId, tipo: "AJUSTE_OPERADOR", delta: deltaAplicado, motivo: texto } });
    return { ok: true, deltaAplicado, saldo: saldoAtual + deltaAplicado };
  });
}
