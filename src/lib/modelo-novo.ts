/**
 * Modelo novo (fase 3): o pedreiro recebe os primeiros N clientes de graça (contados POR
 * PROFISSIONAL); depois decide ANTES de cada cobrança — R$ por cliente (vê o serviço e a região,
 * só recebe o telefone depois de pagar) ou assinatura mensal. Sem exclusividade: um profissional
 * por pedido (o consentimento do cliente é singular). Nada de "vaga da cidade".
 *
 * Tudo que o profissional recebe passa por aqui: seleção de quem recebe, oferta paga, aceite
 * (QUERO ESTE), recusa (NAO QUERO), assinatura (ASSINAR) e resumo (MEUS PEDIDOS). A garantia
 * central — ninguém é cobrado antes de passar seu limite de grátis, e nenhuma cobrança nasce sem
 * QUERO ESTE/ASSINAR explícito — vive nas travas deste módulo e dos índices de LeadDelivery.
 */
import type { Lead, Professional, Prisma } from "@prisma/client";
import { prisma } from "./db";
import { getCidade } from "./data/cidades";
import {
  pedidosGratisLimite, precoPorClienteCentavos, textoPrecoPorCliente, textoAssinaturaMensal,
} from "./proposta";
import { JANELA_ENTREGA_DIAS, inicioDaJanelaDeEntrega, recontarLeadsTerritorio } from "./pedidos";
import {
  cobrancaAutomaticaHabilitada, gerarCobrancaCliente, cancelarCobrancaCliente, gerarAssinaturaPedreiro,
} from "./asaas";
import { cpfCnpjValido } from "./documento";

/** Teto de pedidos ENTREGUES a um profissional em 24 h. O excedente espera, dentro do prazo. */
function tetoDiario(): number {
  const n = Number(process.env.PEDIDOS_POR_DIA_MAX ?? "10");
  return Number.isInteger(n) && n >= 1 ? n : 10;
}

/** Estados de LeadDelivery que ocupam o pedido (um pedido nunca vai a dois ao mesmo tempo). */
const ATIVOS = ["OFERECIDO", "AGUARDANDO_PAGAMENTO", "ENTREGUE"] as const;

/** Assinante em dia = pagamento confirmado do ciclo atual e não cancelado (status mantido pelo webhook Asaas). */
function assinanteEmDia(status: string): boolean {
  return status === "assinante";
}

function labelCidade(territorySlug: string): string {
  const c = getCidade(territorySlug);
  return c ? `${c.nome}/${c.uf}` : territorySlug;
}

/** Resumo do serviço/região a partir do snapshot do pedido, com a data quando o pedido não é de agora. */
function resumoDoPedido(lead: Lead): { summary: string; servico: string; data: string } {
  const snapshot = lead.resultado as { summary?: string } | null;
  const antigo = Date.now() - lead.createdAt.getTime() > 6 * 3600000;
  const data = lead.createdAt.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", timeZone: "America/Sao_Paulo" });
  const base = snapshot?.summary ?? lead.servico;
  return { summary: `${base}${antigo ? ` (pedido feito em ${data})` : ""}`, servico: base, data };
}

/** Linha do contador de grátis (e aviso de marco: faltam X / foi o último). Vai junto da entrega. */
function notaGratis(ordinal: number, limite: number): string {
  const plural = limite === 1 ? "cliente grátis" : "clientes grátis";
  let nota = `Este foi o ${ordinal}º de ${limite} ${plural}.`;
  if (ordinal >= limite) {
    nota += ` Foi o último grátis. A partir do próximo cliente, você vê o serviço e a região e decide antes de pagar: ${textoPrecoPorCliente()} por cliente (só recebe o telefone depois de aceitar) ou a assinatura mensal de ${textoAssinaturaMensal()}, sem pagar por contato. Responda MEUS PEDIDOS para ver sua situação.`;
  } else if (ordinal === limite - 2 && limite >= 2) {
    nota += ` Faltam ${limite - ordinal} grátis. Depois, ${textoPrecoPorCliente()} por cliente ou a assinatura de ${textoAssinaturaMensal()}/mês — sempre com o seu aceite antes de pagar.`;
  }
  return nota;
}

export interface ResultadoDistribuicao {
  distribuido: boolean;
  motivo: string;
  tipo?: string;
  professionalId?: string;
}

/**
 * Escolhe UM profissional apto e registra a entrega/oferta do pedido (fase 3). Apto = verificado,
 * recebePedidos, mesma cidade, abaixo do teto diário e que ainda não recebeu/ofereceu este pedido.
 * Ordem: assinante em dia primeiro; depois rodízio justo (quem recebeu/foi oferecido há mais tempo).
 * Grátis e assinante recebem o telefone; esgotados os grátis e sem assinatura, vira OFERTA sem
 * telefone (só com a cobrança ligada). Sem cobrança ligada, o profissional além do limite não recebe.
 */
export async function distribuirLeadModeloNovo(leadId: string): Promise<ResultadoDistribuicao> {
  const lead = await prisma.lead.findUnique({ where: { id: leadId } });
  if (!lead) return { distribuido: false, motivo: "lead_inexistente" };
  if (!lead.verifiedAt || !lead.consentAt) return { distribuido: false, motivo: "sem_consentimento_confirmado" };
  if (lead.deliveryState !== "WAITING_PROFESSIONAL") return { distribuido: false, motivo: "nao_aguardando" };
  // Pedido fora do prazo de 7 dias nunca é oferecido (a expiração o marca EXPIRED no worker).
  if (lead.createdAt < inicioDaJanelaDeEntrega()) return { distribuido: false, motivo: "fora_do_prazo" };

  // A mesma pessoa, já com entrega ativa/entregue na cidade na janela, não vira um segundo repasse.
  const repetido = await prisma.lead.findFirst({
    where: {
      id: { not: lead.id }, whatsapp: lead.whatsapp, territorySlug: lead.territorySlug,
      createdAt: { gte: inicioDaJanelaDeEntrega() }, entregas: { some: { estado: { in: [...ATIVOS] } } },
    }, select: { id: true },
  });
  if (repetido) {
    await prisma.lead.updateMany({ where: { id: lead.id, deliveryState: "WAITING_PROFESSIONAL" }, data: { deliveryState: "DUPLICATE" } });
    await recontarLeadsTerritorio(prisma, lead.territorySlug);
    return { distribuido: false, motivo: "pedido_repetido" };
  }

  const profs = await prisma.professional.findMany({
    where: {
      territorySlug: lead.territorySlug, verifiedAt: { not: null }, recebePedidos: true,
      entregas: { none: { leadId: lead.id } },
    }, select: { id: true, nome: true, whatsapp: true, status: true },
  });
  if (!profs.length) return { distribuido: false, motivo: "sem_profissional_apto" };
  const ids = profs.map(p => p.id);
  const desde24h = new Date(Date.now() - 86400000);
  const [entregasRecentes, ultimas, gratis] = await Promise.all([
    prisma.leadDelivery.groupBy({ by: ["professionalId"], where: { professionalId: { in: ids }, estado: "ENTREGUE", entregueEm: { gte: desde24h } }, _count: { _all: true } }),
    prisma.leadDelivery.groupBy({ by: ["professionalId"], where: { professionalId: { in: ids } }, _max: { createdAt: true } }),
    prisma.leadDelivery.groupBy({ by: ["professionalId"], where: { professionalId: { in: ids }, tipo: "GRATIS", estado: "ENTREGUE" }, _count: { _all: true } }),
  ]);
  const capMap = new Map(entregasRecentes.map(e => [e.professionalId, e._count._all]));
  const lastMap = new Map(ultimas.map(u => [u.professionalId, u._max.createdAt?.getTime() ?? 0]));
  const gratisMap = new Map(gratis.map(g => [g.professionalId, g._count._all]));

  const teto = tetoDiario();
  const limite = pedidosGratisLimite();
  const billing = cobrancaAutomaticaHabilitada();
  // Ordem: assinante em dia primeiro; depois rodízio justo (quem recebeu/foi oferecido há mais tempo).
  const ordenados = [...profs].sort((a, b) => {
    const prioridade = (assinanteEmDia(a.status) ? 0 : 1) - (assinanteEmDia(b.status) ? 0 : 1);
    if (prioridade !== 0) return prioridade;
    return (lastMap.get(a.id) ?? 0) - (lastMap.get(b.id) ?? 0);
  });

  for (const p of ordenados) {
    // O teto diário limita ENTREGAS (telefone) — grátis/assinatura; não barra uma OFERTA (sem telefone).
    const noTeto = (capMap.get(p.id) ?? 0) < teto;
    let tipo: "GRATIS" | "ASSINATURA" | "PAGO";
    let estado: "ENTREGUE" | "OFERECIDO";
    if (assinanteEmDia(p.status)) { if (!noTeto) continue; tipo = "ASSINATURA"; estado = "ENTREGUE"; }
    else {
      const fc = gratisMap.get(p.id) ?? 0;
      if (fc < limite) { if (!noTeto) continue; tipo = "GRATIS"; estado = "ENTREGUE"; }
      else if (billing) { tipo = "PAGO"; estado = "OFERECIDO"; }
      else continue; // grátis esgotados e cobrança desligada: este profissional não recebe.
    }
    const committed = await comprometerEntrega(lead, p, tipo, estado, gratisMap.get(p.id) ?? 0);
    if (committed) return { distribuido: true, motivo: "entregue", tipo, professionalId: p.id };
    return { distribuido: false, motivo: "ja_comprometido" };
  }
  return { distribuido: false, motivo: billing ? "sem_profissional_apto" : "sem_apto_com_gratis" };
}

async function comprometerEntrega(
  lead: Lead, prof: { id: string; whatsapp: string }, tipo: "GRATIS" | "ASSINATURA" | "PAGO",
  estado: "ENTREGUE" | "OFERECIDO", gratisAntes: number,
): Promise<boolean> {
  const city = labelCidade(lead.territorySlug);
  const { summary, servico } = resumoDoPedido(lead);
  const limite = pedidosGratisLimite();
  try {
    return await prisma.$transaction(async tx => {
      const reservado = await tx.lead.updateMany({ where: { id: lead.id, deliveryState: "WAITING_PROFESSIONAL" }, data: { deliveryState: "QUEUED" } });
      if (!reservado.count) return false;
      const entrega = await tx.leadDelivery.create({ data: {
        leadId: lead.id, professionalId: prof.id, tipo, estado,
        valorCentavos: tipo === "PAGO" ? precoPorClienteCentavos() : null,
        entregueEm: estado === "ENTREGUE" ? new Date() : null,
      } });
      if (estado === "ENTREGUE") {
        const nota = tipo === "GRATIS"
          ? notaGratis(gratisAntes + 1, limite)
          : "Você é assinante: este contato não tem custo por cliente.";
        await tx.outboundMessage.create({ data: {
          key: `lead:${entrega.id}`, recipient: prof.whatsapp, kind: "LEAD",
          payload: { leadDeliveryId: entrega.id, leadId: lead.id, professionalId: prof.id, city, summary, phone: lead.whatsapp, nota },
        } });
      } else {
        await tx.outboundMessage.create({ data: {
          key: `oferta:${entrega.id}`, recipient: prof.whatsapp, kind: "OFERTA",
          payload: { leadDeliveryId: entrega.id, leadId: lead.id, professionalId: prof.id, city, servico, preco: textoPrecoPorCliente() },
        } });
      }
      return true;
    });
  } catch {
    // P2002 no índice parcial: o pedido acabou de ser comprometido a outro profissional. Reverte tudo.
    return false;
  }
}

// ---------------------------------------------------------------------------
// Comandos do profissional
// ---------------------------------------------------------------------------

/** Oferta paga viva do profissional (a mais recente). */
async function ofertaPagaAtiva(professionalId: string) {
  return prisma.leadDelivery.findFirst({
    where: { professionalId, tipo: "PAGO", estado: { in: ["OFERECIDO", "AGUARDANDO_PAGAMENTO"] } },
    orderBy: { createdAt: "desc" }, include: { lead: true },
  });
}

/** Marca a oferta como EXPIRADA e devolve o pedido à fila (próximo apto). */
async function liberarOferta(leadDeliveryId: string, leadId: string, estadoFinal: "RECUSADO" | "EXPIRADO" | "CANCELADO") {
  await prisma.$transaction([
    prisma.leadDelivery.updateMany({ where: { id: leadDeliveryId, estado: { in: ["OFERECIDO", "AGUARDANDO_PAGAMENTO"] } }, data: { estado: estadoFinal } }),
    prisma.lead.updateMany({ where: { id: leadId, deliveryState: "QUEUED" }, data: { deliveryState: "WAITING_PROFESSIONAL" } }),
  ]);
}

/** QUERO ESTE: aceita a oferta paga. Pede CPF se faltar; cria a cobrança avulsa; idempotente. */
export async function aceitarOfertaPaga(professional: Professional): Promise<string | null> {
  const oferta = await ofertaPagaAtiva(professional.id);
  if (!oferta) return null;
  const primeiroNome = professional.nome.split(" ")[0];
  const cidade = labelCidade(oferta.lead.territorySlug);
  // Pedido pode ter vencido enquanto a oferta esperava.
  if (!oferta.lead.verifiedAt || !oferta.lead.consentAt || oferta.lead.createdAt < inicioDaJanelaDeEntrega()) {
    await liberarOferta(oferta.id, oferta.leadId, "EXPIRADO");
    return `${primeiroNome}, este pedido de ${cidade} expirou e não está mais disponível. Nada foi cobrado. Avisaremos quando houver um novo.`;
  }
  if (!cobrancaAutomaticaHabilitada()) {
    return `${primeiroNome}, a cobrança por cliente ainda não está disponível por aqui. Nada foi cobrado.`;
  }
  if (!professional.cpf) {
    await prisma.leadDelivery.updateMany({
      where: { id: oferta.id, estado: { in: ["OFERECIDO", "AGUARDANDO_PAGAMENTO"] }, paymentId: null },
      data: { estado: "AGUARDANDO_PAGAMENTO", cobrancaEstado: "AGUARDANDO_CPF" },
    });
    return `${primeiroNome}, para emitir a cobrança de ${textoPrecoPorCliente()} deste cliente de ${cidade} (Pix), envie seu CPF ou CNPJ, só os números. Você só recebe o telefone depois do pagamento. Para dispensar, responda NAO QUERO.`;
  }
  const cobranca = await gerarCobrancaCliente(oferta.id);
  if (cobranca.ok && cobranca.link) {
    return `Fechado, ${primeiroNome}! Para receber o telefone deste cliente de ${cidade} (${textoPrecoPorCliente()}, Pix), pague aqui: ${cobranca.link}\n\nAssim que o pagamento for confirmado, envio o contato por aqui. A cobrança vale por 24 h; sem pagamento, ela é cancelada e o pedido segue para outro profissional. Para dispensar agora, responda NAO QUERO. 🧱`;
  }
  if (cobranca.motivo === "pedido_expirado") {
    await liberarOferta(oferta.id, oferta.leadId, "EXPIRADO");
    return `${primeiroNome}, este pedido de ${cidade} expirou e não está mais disponível. Nada foi cobrado.`;
  }
  return `Recebido, ${primeiroNome}. Sua solicitação para este cliente de ${cidade} precisa de conferência antes de continuar. Não é necessário repetir; esta mensagem não confirma cobrança nem pagamento.`;
}

/** NAO QUERO: recusa a oferta paga. Cancela a cobrança se já emitida; o pedido vai ao próximo apto. */
export async function recusarOfertaPaga(professional: Professional): Promise<string | null> {
  const oferta = await ofertaPagaAtiva(professional.id);
  if (!oferta) return null;
  const primeiroNome = professional.nome.split(" ")[0];
  const cidade = labelCidade(oferta.lead.territorySlug);
  if (oferta.paymentId) await cancelarCobrancaCliente(oferta.id);
  await liberarOferta(oferta.id, oferta.leadId, "RECUSADO");
  return `Sem problema, ${primeiroNome}: dispensamos este cliente de ${cidade} e nada foi cobrado. Ele poderá ir a outro profissional. Você continua recebendo os próximos. Para parar de receber, envie PARAR PEDIDOS.`;
}

/** ASSINAR: assina para receber todos os clientes sem pagar por contato. Pede CPF se faltar; idempotente. */
export async function assinarModeloNovo(professional: Professional): Promise<string> {
  const primeiroNome = professional.nome.split(" ")[0];
  if (assinanteEmDia(professional.status)) {
    return `${primeiroNome}, você já é assinante do PedreirosBR e recebe todos os clientes sem pagar por contato. Para encerrar quando quiser, envie CANCELAR ASSINATURA.`;
  }
  if (!cobrancaAutomaticaHabilitada()) {
    return `${primeiroNome}, a assinatura ainda não está disponível por aqui. Por enquanto, seus primeiros clientes são grátis. Nada foi cobrado.`;
  }
  if (!professional.verifiedAt) {
    return "Confirme seu cadastro pelo WhatsApp em pedreirosbr.com.br/para-pedreiros antes de assinar.";
  }
  const r = await gerarAssinaturaPedreiro({ professionalId: professional.id, cpf: professional.cpf ?? undefined });
  if (r.ok && r.link) {
    return `Boa, ${primeiroNome}! A assinatura do PedreirosBR é de ${textoAssinaturaMensal()}/mês e você recebe todos os clientes sem pagar por contato. Sem fidelidade; cancele quando quiser com CANCELAR ASSINATURA.\n\nAtive aqui (Pix, boleto ou cartão): ${r.link}\n\nApós a confirmação do pagamento, seus pedidos passam a vir sem cobrança por cliente. 🧱`;
  }
  if (r.motivo === "cpf_ausente") {
    return `${primeiroNome}, para ativar a assinatura de ${textoAssinaturaMensal()}/mês, envie seu CPF ou CNPJ, só os números. Nada foi cobrado ainda.`;
  }
  if (r.motivo === "dados_recusados") {
    return `${primeiroNome}, o processador não aceitou o CPF/CNPJ enviado. Confira e envie de novo, só os dígitos. Nada foi cobrado.`;
  }
  return `Recebido, ${primeiroNome}. Sua assinatura precisa de conferência antes de continuar. Não é necessário repetir; esta mensagem não confirma ativação nem pagamento.`;
}

/**
 * Mensagem numérica (CPF/CNPJ) do profissional no modelo novo. Só age se houver ação aguardando
 * documento: uma oferta paga aceita (QUERO ESTE) ou uma assinatura (ASSINAR) pendente de CPF.
 * Caso contrário devolve null (a mensagem segue o fluxo normal). Nunca cobra sem esse aceite prévio.
 */
export async function tratarCpfModeloNovo(professional: Professional, soNumeros: string): Promise<string | null> {
  if (!cobrancaAutomaticaHabilitada()) return null;
  const primeiroNome = professional.nome.split(" ")[0];
  const ofertaCpf = await prisma.leadDelivery.findFirst({
    where: { professionalId: professional.id, tipo: "PAGO", estado: "AGUARDANDO_PAGAMENTO", cobrancaEstado: "AGUARDANDO_CPF" },
    orderBy: { createdAt: "desc" }, include: { lead: true },
  });
  const assinaturaPendente = await prisma.billingSubscription.findFirst({
    where: { professionalId: professional.id, state: "CREATING", subscriptionId: null },
  });
  if (!ofertaCpf && !assinaturaPendente) return null;
  if (!cpfCnpjValido(soNumeros)) {
    return "Esse número não confere como CPF ou CNPJ. Confira e envie de novo, só os dígitos. Nada foi cobrado.";
  }
  await prisma.professional.update({ where: { id: professional.id }, data: { cpf: soNumeros } });
  if (ofertaCpf) {
    const cidade = labelCidade(ofertaCpf.lead.territorySlug);
    if (!ofertaCpf.lead.verifiedAt || !ofertaCpf.lead.consentAt || ofertaCpf.lead.createdAt < inicioDaJanelaDeEntrega()) {
      await liberarOferta(ofertaCpf.id, ofertaCpf.leadId, "EXPIRADO");
      return `${primeiroNome}, este pedido de ${cidade} expirou e não está mais disponível. Nada foi cobrado.`;
    }
    const cobranca = await gerarCobrancaCliente(ofertaCpf.id);
    if (cobranca.ok && cobranca.link) {
      return `CPF recebido, ${primeiroNome}. Para receber o telefone deste cliente de ${cidade} (${textoPrecoPorCliente()}, Pix), pague aqui: ${cobranca.link}\n\nAssim que o pagamento for confirmado, envio o contato. A cobrança vale por 24 h. Para dispensar, responda NAO QUERO.`;
    }
    return `Recebido, ${primeiroNome}. Sua solicitação precisa de conferência antes de continuar. Não é necessário repetir; esta mensagem não confirma cobrança nem pagamento.`;
  }
  const r = await gerarAssinaturaPedreiro({ professionalId: professional.id, cpf: soNumeros });
  if (r.ok && r.link) {
    return `CPF recebido, ${primeiroNome}! Ative sua assinatura de ${textoAssinaturaMensal()}/mês aqui (Pix, boleto ou cartão): ${r.link}\n\nApós a confirmação do pagamento, seus pedidos passam a vir sem cobrança por cliente.`;
  }
  if (r.motivo === "dados_recusados") {
    return `${primeiroNome}, o processador não aceitou o CPF/CNPJ. Confira e envie de novo, só os dígitos. Nada foi cobrado.`;
  }
  return `Recebido, ${primeiroNome}. Sua assinatura precisa de conferência antes de continuar. Não é necessário repetir; esta mensagem não confirma ativação nem pagamento.`;
}

/** MEUS PEDIDOS: quantos grátis restam e a situação da assinatura. Honesto, sem promessa de quantidade. */
export async function resumoMeusPedidos(professional: Professional): Promise<string> {
  const primeiroNome = professional.nome.split(" ")[0];
  const limite = pedidosGratisLimite();
  const usados = await prisma.leadDelivery.count({ where: { professionalId: professional.id, tipo: "GRATIS", estado: "ENTREGUE" } });
  const restantes = Math.max(0, limite - usados);
  const ofertaAberta = await prisma.leadDelivery.count({ where: { professionalId: professional.id, tipo: "PAGO", estado: { in: ["OFERECIDO", "AGUARDANDO_PAGAMENTO"] } } });
  const linhas = [`Olá, ${primeiroNome}! Sua situação no PedreirosBR:`];
  if (!professional.recebePedidos) {
    linhas.push("• Recebimento de clientes: desligado. Para voltar a receber, envie RECEBER PEDIDOS.");
  } else {
    linhas.push("• Recebimento de clientes: ligado.");
  }
  if (assinanteEmDia(professional.status)) {
    linhas.push(`• Assinatura: ativa (${textoAssinaturaMensal()}/mês) — você recebe todos os clientes sem pagar por contato. Para encerrar, envie CANCELAR ASSINATURA.`);
  } else if (professional.status === "inadimplente") {
    linhas.push(`• Assinatura: com mensalidade em atraso — enquanto isso, vale a regra por cliente. Para encerrar, envie CANCELAR ASSINATURA.`);
  } else {
    linhas.push(restantes > 0
      ? `• Clientes grátis: ${restantes} de ${limite} restantes. Depois dos grátis, ${textoPrecoPorCliente()} por cliente ou a assinatura de ${textoAssinaturaMensal()}/mês (responda ASSINAR).`
      : `• Clientes grátis: esgotados (${limite} de ${limite}). Agora, ${textoPrecoPorCliente()} por cliente (você aceita QUERO ESTE antes de pagar) ou a assinatura de ${textoAssinaturaMensal()}/mês (responda ASSINAR).`);
  }
  if (ofertaAberta) linhas.push("• Há um pedido aguardando sua resposta: QUERO ESTE para receber o contato (pago) ou NAO QUERO para dispensar.");
  linhas.push("Sem garantia de quantidade de pedidos. Cada pedido vai a um único profissional.");
  return linhas.join("\n");
}

// ---------------------------------------------------------------------------
// Pagamento confirmado / inválido e expiração de ofertas (chamados por webhook/worker)
// ---------------------------------------------------------------------------

/**
 * Pagamento avulso confirmado: entrega o telefone do cliente ao profissional UMA vez. Se o pedido
 * já expirou ou já foi para outro, NÃO entrega — deixa em revisão e avisa o operador (estorno manual).
 * Idempotente: repetir o webhook não enfileira dois envios.
 */
export async function entregarPagamentoConfirmado(leadDeliveryId: string): Promise<void> {
  await prisma.$transaction(async tx => {
    const d = await tx.leadDelivery.findUnique({ where: { id: leadDeliveryId }, include: { lead: true, professional: true } });
    if (!d || d.tipo !== "PAGO") return;
    if (d.estado === "ENTREGUE") return; // já entregue (webhook repetido)
    if (d.estado !== "AGUARDANDO_PAGAMENTO") { await marcarPagamentoParaRevisao(tx, d.id); return; }
    const leadValido = d.lead.verifiedAt && d.lead.consentAt && d.lead.createdAt >= inicioDaJanelaDeEntrega();
    // Outro profissional já recebeu este pedido?
    const outraEntregue = await tx.leadDelivery.count({ where: { leadId: d.leadId, id: { not: d.id }, estado: "ENTREGUE" } });
    if (!leadValido || outraEntregue) { await marcarPagamentoParaRevisao(tx, d.id); return; }
    const city = labelCidade(d.lead.territorySlug);
    const { summary } = resumoDoPedido(d.lead);
    await tx.leadDelivery.update({ where: { id: d.id }, data: { estado: "ENTREGUE", cobrancaEstado: "EMITIDA", entregueEm: new Date() } });
    // O pedido segue QUEUED até o callback de entrega do telefone marcá-lo DELIVERED (outbox).
    await tx.outboundMessage.createMany({ skipDuplicates: true, data: [{
      key: `lead:${d.id}`, recipient: d.professional.whatsapp, kind: "LEAD",
      payload: { leadDeliveryId: d.id, leadId: d.leadId, professionalId: d.professionalId, city, summary, phone: d.lead.whatsapp, nota: "Pagamento confirmado — este é o contato do cliente." },
    }] });
  });
}

async function marcarPagamentoParaRevisao(tx: Prisma.TransactionClient, leadDeliveryId: string) {
  await tx.leadDelivery.update({ where: { id: leadDeliveryId }, data: { cobrancaEstado: "REVIEW" } });
  const operador = process.env.OWNER_ALERT_WHATSAPP?.replace(/\D/g, "");
  if (operador) {
    await tx.outboundMessage.createMany({ skipDuplicates: true, data: [{
      key: `alert:pagamento-revisao:${leadDeliveryId}`, recipient: operador, kind: "TEXT",
      payload: { text: `PedreirosBR — operador: pagamento recebido de uma oferta que não pode ser entregue (pedido vencido ou já atendido). Entrega ${leadDeliveryId.slice(0, 12)}. Confira no Asaas e avalie estorno. Nada foi entregue ao profissional.` },
    }] });
  }
  // Avisa o profissional com honestidade (a janela costuma estar aberta: ele acabou de pagar).
  const d = await tx.leadDelivery.findUnique({ where: { id: leadDeliveryId }, include: { professional: true } });
  if (d) {
    await tx.outboundMessage.createMany({ skipDuplicates: true, data: [{
      key: `aviso-pagamento-revisao:${leadDeliveryId}`, recipient: d.professional.whatsapp, kind: "TEXT",
      payload: { text: "Recebemos seu pagamento, mas este cliente não está mais disponível (o pedido venceu ou já foi atendido por outro profissional). Não vamos enviar o contato. Vamos conferir e, se for o caso, estornar; em dúvida, fale em contato@jeafex.com.br." },
    }] });
  }
}

/**
 * Worker: libera ofertas paradas. Oferta sem resposta (OFERECIDO) ou cobrança não paga
 * (AGUARDANDO_PAGAMENTO) há mais de 24 h é cancelada e o pedido segue ao próximo apto. Devolve quantas liberou.
 */
export async function expirarOfertasPagas(): Promise<number> {
  const limite24h = new Date(Date.now() - 86400000);
  const velhas = await prisma.leadDelivery.findMany({
    where: {
      tipo: "PAGO", estado: { in: ["OFERECIDO", "AGUARDANDO_PAGAMENTO"] },
      OR: [{ ofertaEnviadaEm: { lt: limite24h } }, { ofertaEnviadaEm: null, createdAt: { lt: limite24h } }],
    }, take: 200, orderBy: { createdAt: "asc" },
  });
  let liberadas = 0;
  for (const d of velhas) {
    if (d.paymentId) { if (!(await cancelarCobrancaCliente(d.id))) continue; } // em revisão: não libera
    await liberarOferta(d.id, d.leadId, "EXPIRADO");
    liberadas++;
  }
  return liberadas;
}

/**
 * Worker: pedido comprometido (QUEUED) mas não entregue, que passou dos 7 dias. Cancela a oferta
 * (e a cobrança avulsa, se houver) e marca o pedido EXPIRED; o telefone não vai a ninguém.
 */
export async function expirarEntregasVencidas(): Promise<number> {
  const velhos = await prisma.leadDelivery.findMany({
    where: { estado: { in: ["OFERECIDO", "AGUARDANDO_PAGAMENTO"] }, lead: { createdAt: { lt: inicioDaJanelaDeEntrega() } } },
    take: 200,
  });
  let expiradas = 0;
  for (const d of velhos) {
    if (d.paymentId) { if (!(await cancelarCobrancaCliente(d.id))) continue; }
    await prisma.$transaction([
      prisma.leadDelivery.updateMany({ where: { id: d.id, estado: { in: ["OFERECIDO", "AGUARDANDO_PAGAMENTO"] } }, data: { estado: "EXPIRADO" } }),
      prisma.lead.updateMany({ where: { id: d.leadId, deliveryState: "QUEUED" }, data: { deliveryState: "EXPIRED" } }),
    ]);
    expiradas++;
  }
  return expiradas;
}

export { JANELA_ENTREGA_DIAS };
