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
  pedidosGratisLimite, precoPorClienteCentavos, textoAssinaturaMensal,
  assinaturaValorCentavos, reaisDeCentavos, textoFaixaCobranca, descricaoPorte,
} from "./proposta";
import { JANELA_ENTREGA_DIAS, inicioDaJanelaDeEntrega, recontarLeadsTerritorio } from "./pedidos";
import { podeRepassar } from "./repasse";
import {
  cobrancaAutomaticaHabilitada, gerarCobrancaCliente, cancelarCobrancaCliente,
  prepararAssinaturaPedreiro, emitirAssinaturaPedreiro,
} from "./asaas";
import { cpfCnpjValido } from "./documento";
import { registrarEventoNegocio } from "./metricas/eventos";
import { normalizarComando } from "./comandos-whatsapp";
import {
  cidadeAtendePedido, cidadesDentroDoRaio, disponivelParaRoteamento,
  oficioCompativel, prazoAceiteOfertaHoras, MAX_PROFISSIONAIS_POR_PEDIDO,
} from "./roteamento";
import { saldoCreditos, consumirCreditoNaEntrega, estornoCreditoArg, reconciliarIndicacaoPorCpf } from "./creditos";
import { precoDoContato, type PrecoContato } from "./experimentos";
import { prioridadesAtivas } from "./extras";

/** Teto de pedidos ENTREGUES a um profissional em 24 h. O excedente espera, dentro do prazo. */
function tetoDiario(): number {
  const n = Number(process.env.PEDIDOS_POR_DIA_MAX ?? "10");
  return Number.isInteger(n) && n >= 1 ? n : 10;
}

/** Estados de LeadDelivery que ocupam o pedido (um pedido nunca vai a dois ao mesmo tempo).
 *  ENVIANDO = grátis/assinatura reservado mas ainda não confirmado pela Meta (cota só conta ENTREGUE). */
const ATIVOS = ["ENVIANDO", "OFERECIDO", "AGUARDANDO_PAGAMENTO", "ENTREGUE"] as const;

/** Status de profissional que NÃO recebe pedido (bloqueio administrativo). */
const STATUS_BLOQUEADO = ["bloqueado", "banido"];

/**
 * Elegibilidade central para RECEBER um pedido/telefone (B5): verificado, não bloqueado, na mesma cidade
 * do pedido e com o consentimento do cliente vigente (sem SAIR). `recebePedidos` é exigido para
 * grátis/assinatura; para PAGO já pago, o telefone é devido mesmo que o profissional tenha pausado depois.
 */
export function elegivelParaEntrega(prof: { verifiedAt: Date | null; recebePedidos: boolean; status: string; territorySlug: string }, lead: { verifiedAt: Date | null; consentAt: Date | null; territorySlug: string; createdAt: Date; deliveryState: string; whatsapp: string; alcanceKm?: number | null }, opts: { exigeRecebePedidos: boolean }): boolean {
  if (!prof.verifiedAt || STATUS_BLOQUEADO.includes(prof.status)) return false;
  // Roteamento (fase 9): mesma cidade ou cidade vizinha dentro do ALCANCE AUTORIZADO do pedido (haversine
  // entre sedes). Usa o alcance congelado no pedido (não o env do momento): o pedido nunca vai além do que o
  // cliente consentiu; pedido legado (alcanceKm nulo) fica só na mesma cidade. Determinístico, então a
  // elegibilidade reavaliada na oferta, no aceite e na entrega continua coerente.
  if (!cidadeAtendePedido(prof.territorySlug, lead.territorySlug, lead.alcanceKm ?? 0)) return false;
  if (opts.exigeRecebePedidos && !prof.recebePedidos) return false;
  // Trava única de repasse (fase 6): consentimento vivo, dentro de 7 dias, não revogado/expirado e telefone não apagado.
  return podeRepassar(lead);
}

/**
 * Assinante em dia = status assinante E o registro financeiro confirma o ciclo pago e não cancelado
 * (BillingSubscription READY, com pagamento ativo e sem cancelamento em curso). Não basta o status:
 * um cancelamento submetido/em revisão ou a falta de pagamento ativo tiram o direito de prioridade.
 */
function billingEmDia(b: { state: string; activePaymentId: string | null; cancellationState: string | null } | null | undefined): boolean {
  return !!b && b.state === "READY" && !!b.activePaymentId && !b.cancellationState;
}
function assinanteEmDia(status: string, billing: { state: string; activePaymentId: string | null; cancellationState: string | null } | null | undefined): boolean {
  return status === "assinante" && billingEmDia(billing);
}

/** Assinante em dia consultando o registro financeiro (ciclo pago e não cancelado). */
async function profAssinanteEmDia(professional: Professional): Promise<boolean> {
  if (professional.status !== "assinante") return false;
  const b = await prisma.billingSubscription.findUnique({ where: { professionalId: professional.id }, select: { state: true, activePaymentId: true, cancellationState: true } });
  return assinanteEmDia(professional.status, b);
}

/** Quantos clientes grátis ainda restam ao profissional (derivado de LeadDelivery). */
async function gratisRestantes(professionalId: string): Promise<number> {
  const usados = await prisma.leadDelivery.count({ where: { professionalId, tipo: "GRATIS", estado: "ENTREGUE" } });
  return Math.max(0, pedidosGratisLimite() - usados);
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
  const cobrandoAtiva = cobrancaAutomaticaHabilitada();
  const comoDepois = cobrandoAtiva
    ? `${textoFaixaCobranca()} (só recebe o telefone depois de aceitar) ou a assinatura mensal de ${textoAssinaturaMensal()}, sem pagar por contato`
    : "por enquanto, os próximos contatos ficam em espera até liberarmos o modelo pago (por cliente ou assinatura); avisaremos por aqui";
  if (ordinal >= limite) {
    nota += cobrandoAtiva
      ? ` Foi o último grátis. A partir do próximo cliente, você vê o serviço e a região e decide antes de pagar: ${comoDepois}. Responda MEUS PEDIDOS para ver sua situação.`
      : ` Foi o último grátis. Depois dos grátis, ${comoDepois}. Responda MEUS PEDIDOS para ver sua situação.`;
  } else if (ordinal === limite - 2 && limite >= 2) {
    nota += cobrandoAtiva
      ? ` Faltam ${limite - ordinal} grátis. Depois, ${textoFaixaCobranca()} ou a assinatura de ${textoAssinaturaMensal()}/mês — sempre com o seu aceite antes de pagar.`
      : ` Faltam ${limite - ordinal} grátis. Depois deles, ${comoDepois}.`;
  }
  return nota;
}

/**
 * Observação que o cliente escreveu no pedido do link /ir (fase 10). Fica em Lead.descricao no formato
 * "<resumo> — nota do cliente: <texto>". Como o contato PRÓPRIO é entregue direto ao dono do link (depois
 * da trava de repasse), a nota do cliente vai junto — mas só quando realmente existe. Sem nota, devolve "".
 */
function notaDoClienteProprio(lead: Lead): string {
  const marcador = " — nota do cliente: ";
  const i = lead.descricao?.indexOf(marcador) ?? -1;
  if (i < 0) return "";
  const texto = lead.descricao!.slice(i + marcador.length).trim();
  return texto ? `\n\nO cliente escreveu: ${texto}` : "";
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
  // Trava única de repasse (fase 6): consentimento vivo, dentro dos 7 dias, não revogado/expirado,
  // telefone não apagado. Pedido fora do prazo é marcado EXPIRED pela expiração do worker.
  if (!podeRepassar(lead)) return { distribuido: false, motivo: "fora_do_prazo" };

  // A mesma pessoa, já com entrega ativa/entregue na cidade na janela, não vira um segundo repasse.
  // Contato PRÓPRIO (fase 10) fica FORA dessa dedução, nos dois sentidos: (1) um pedido do link /ir vai
  // sempre ao dono do link, mesmo que a pessoa já tenha pedido pela calculadora antes; e (2) uma entrega
  // PROPRIO não suprime um pedido comum — por isso o filtro ignora entregas tipo PROPRIO.
  if (lead.origem !== "link_pedreiro") {
    const repetido = await prisma.lead.findFirst({
      where: {
        id: { not: lead.id }, whatsapp: lead.whatsapp, territorySlug: lead.territorySlug,
        createdAt: { gte: inicioDaJanelaDeEntrega() }, entregas: { some: { estado: { in: [...ATIVOS] }, tipo: { not: "PROPRIO" } } },
      }, select: { id: true },
    });
    if (repetido) {
      await prisma.lead.updateMany({ where: { id: lead.id, deliveryState: "WAITING_PROFESSIONAL" }, data: { deliveryState: "DUPLICATE" } });
      await recontarLeadsTerritorio(prisma, lead.territorySlug);
      return { distribuido: false, motivo: "pedido_repetido" };
    }
  }

  // Pedido NOMINAL (fase 8): "Pedir orçamento a [Nome]". Enquanto o cliente não liberou a distribuição
  // normal (nominalFallback LIBERADO), o pedido vai SÓ ao profissional escolhido — mesmo medidor de
  // cobrança (grátis → pago → assinatura) e mesma trava de repasse. Se ele não está apto, já recusou ou a
  // oferta expirou (tem entrega terminal para este pedido), NUNCA vai a outro: o cliente é perguntado.
  if (lead.preferredProfessionalId && lead.nominalFallback !== "LIBERADO") {
    return distribuirNominal(lead);
  }

  // Máximo de 5 profissionais por pedido (fase 9): já tendo percorrido 5, não vai a mais ninguém — fica
  // aguardando até expirar nos 7 dias. O pedido só está WAITING_PROFESSIONAL aqui (sem entrega ativa), então
  // todas as entregas já existentes são terminais (recusado/expirado): a contagem = profissionais já tentados.
  const jaTentados = await prisma.leadDelivery.count({ where: { leadId: lead.id } });
  if (jaTentados >= MAX_PROFISSIONAIS_POR_PEDIDO) return { distribuido: false, motivo: "limite_profissionais" };

  // Cidades candidatas (fase 9): a mesma cidade do pedido e, depois, as cidades-sede dentro do ALCANCE
  // AUTORIZADO do pedido (congelado na criação conforme o consentimento; nulo = legado, só a mesma cidade).
  // Nunca usa o env do momento aqui — o pedido não pode ir além do que o cliente autorizou.
  const raio = lead.alcanceKm ?? 0;
  const vizinhas = cidadesDentroDoRaio(lead.territorySlug, raio);
  const cidadesCandidatas = [lead.territorySlug, ...vizinhas.map(v => v.slug)];

  // Apto = verificado, recebePedidos, não bloqueado, na mesma cidade OU em cidade vizinha no raio, que ainda
  // não recebeu/ofereceu ESTE pedido e que não tem OUTRA oferta paga em aberto (uma por profissional, p/
  // QUERO ESTE sem ambiguidade). Disponibilidade e ofício do perfil são filtrados em memória (abaixo).
  const profsRaw = await prisma.professional.findMany({
    where: {
      territorySlug: { in: cidadesCandidatas }, verifiedAt: { not: null }, recebePedidos: true,
      status: { notIn: STATUS_BLOQUEADO },
      entregas: { none: { OR: [{ leadId: lead.id }, { tipo: "PAGO", estado: { in: ["OFERECIDO", "AGUARDANDO_PAGAMENTO"] } }] } },
    }, select: { id: true, nome: true, whatsapp: true, status: true, territorySlug: true, perfilOficios: true, disponivelAPartirDe: true, disponibilidadeAtualizadaEm: true },
  });
  // Disponibilidade do perfil (só barra "disponível a partir de" futuro e fresco) e ofício compatível
  // (quando o pedido tem ofício). Fail-open: perfil sem esses dados segue candidato.
  const profs = profsRaw.filter(p => disponivelParaRoteamento(p) && oficioCompativel(p.perfilOficios, lead.oficio));
  if (!profs.length) return { distribuido: false, motivo: "sem_profissional_apto" };
  const ids = profs.map(p => p.id);
  const desde24h = new Date(Date.now() - 86400000);
  const [entregasRecentes, ultimas, gratisReserv, gratisConf, billings, creditSums] = await Promise.all([
    // Teto diário e rodízio ignoram contatos PRÓPRIOS (tipo PROPRIO, fase 10): eles não consomem a cota
    // diária nem empurram o profissional para o fim do rodízio dos pedidos comuns que a gente distribui.
    prisma.leadDelivery.groupBy({ by: ["professionalId"], where: { professionalId: { in: ids }, tipo: { not: "PROPRIO" }, estado: "ENTREGUE", entregueEm: { gte: desde24h } }, _count: { _all: true } }),
    prisma.leadDelivery.groupBy({ by: ["professionalId"], where: { professionalId: { in: ids }, tipo: { not: "PROPRIO" } }, _max: { createdAt: true } }),
    prisma.leadDelivery.groupBy({ by: ["professionalId"], where: { professionalId: { in: ids }, tipo: "GRATIS", estado: { in: ["ENVIANDO", "ENTREGUE"] } }, _count: { _all: true } }),
    prisma.leadDelivery.groupBy({ by: ["professionalId"], where: { professionalId: { in: ids }, tipo: "GRATIS", estado: "ENTREGUE" }, _count: { _all: true } }),
    prisma.billingSubscription.findMany({ where: { professionalId: { in: ids } }, select: { professionalId: true, state: true, activePaymentId: true, cancellationState: true } }),
    // Saldo de créditos extras (fase 12): só um pré-filtro (a decisão final é sob FOR UPDATE em comprometerEntrega).
    prisma.creditoMovimento.groupBy({ by: ["professionalId"], where: { professionalId: { in: ids } }, _sum: { delta: true } }),
  ]);
  const capMap = new Map(entregasRecentes.map(e => [e.professionalId, e._count._all]));
  const lastMap = new Map(ultimas.map(u => [u.professionalId, u._max.createdAt?.getTime() ?? 0]));
  const reservMap = new Map(gratisReserv.map(g => [g.professionalId, g._count._all])); // ENVIANDO + ENTREGUE (slots)
  const confMap = new Map(gratisConf.map(g => [g.professionalId, g._count._all]));     // ENTREGUE (confirmados)
  const billingMap = new Map(billings.map(b => [b.professionalId, b]));
  const creditMap = new Map(creditSums.map(c => [c.professionalId, c._sum.delta ?? 0]));

  const teto = tetoDiario();
  const limite = pedidosGratisLimite();
  const billing = cobrancaAutomaticaHabilitada();
  // Prioridade no raio (extra pago, fase 19): entre os profissionais JÁ APTOS, quem tem prioridade ativa
  // recebe a oferta ANTES dos demais. Não torna ninguém apto (o conjunto `profs` já é o apto), não muda
  // preço e não afeta o nominal/próprio (que vão direto ao escolhido em distribuirNominal/comprometerEntrega).
  const prioridadeIds = await prioridadesAtivas(prisma, ids);
  const prioTier = (id: string) => (prioridadeIds.has(id) ? 0 : 1);
  // Ordem (fase 9): mesma cidade antes de vizinha e, entre iguais, RODÍZIO justo — quem recebeu/foi
  // oferecido há mais tempo primeiro; empate por id estável. A assinatura NÃO dá prioridade de fila (ela
  // decide só o TIPO da entrega em comprometerEntrega); assim um assinante não fura o rodízio de quem
  // espera há mais tempo na mesma cidade. A prioridade paga entra como primeiro critério; dentro de cada
  // grupo (prioritários / não prioritários) a ordem atual (cidade, rodízio) se mantém.
  const mesmaCidade = (slug: string) => (slug === lead.territorySlug ? 0 : 1);
  const ordenados = [...profs].sort((a, b) => {
    const prio = prioTier(a.id) - prioTier(b.id);
    if (prio !== 0) return prio;
    const tier = mesmaCidade(a.territorySlug) - mesmaCidade(b.territorySlug);
    if (tier !== 0) return tier;
    const rodizio = (lastMap.get(a.id) ?? 0) - (lastMap.get(b.id) ?? 0);
    if (rodizio !== 0) return rodizio;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });

  for (const p of ordenados) {
    // O teto diário limita ENTREGAS (telefone) — grátis/assinatura; não barra uma OFERTA (sem telefone).
    const atCap = (capMap.get(p.id) ?? 0) >= teto;
    const assinante = assinanteEmDia(p.status, billingMap.get(p.id));
    const reservados = reservMap.get(p.id) ?? 0; // slots grátis usados (em andamento + confirmados)
    const confirmados = confMap.get(p.id) ?? 0;  // grátis confirmados
    // Crédito extra (fase 12): com os grátis esgotados e saldo > 0, o profissional recebe o contato pelo
    // crédito (entrega CREDITO, telefone, sem cobrança) — INDEPENDENTE de a cobrança estar ligada.
    const temCredito = !assinante && reservados >= limite && (creditMap.get(p.id) ?? 0) > 0;
    if ((assinante || reservados < limite || temCredito) && atCap) continue; // entrega de telefone barrada pelo teto hoje
    // Grátis em andamento (reservado e não confirmado) e SEM crédito: não oferece pago nem novo grátis além do limite.
    if (!assinante && reservados >= limite && confirmados < limite && !temCredito) continue; // aguarda confirmação do grátis
    if (!assinante && reservados >= limite && !temCredito && !billing) continue; // grátis esgotados, sem crédito e cobrança desligada: não recebe
    const committed = await comprometerEntrega(lead, p);
    if (committed) {
      // Funil (fase 7): o evento oferta_enviada NÃO é gravado aqui (o pedido só foi COMPROMETIDO, ainda na
      // fila). Ele é gravado quando a mensagem efetivamente sai (outbox), com deliveryId e cidade — assim o
      // painel não conta ofertas paradas e a mediana até o aceite consegue parear envio↔aceite por deliveryId.
      return { distribuido: true, motivo: "entregue", tipo: committed, professionalId: p.id };
    }
    // Este candidato não pôde receber agora (corrida/índice): deixa para a próxima rodada do worker.
    return { distribuido: false, motivo: "ja_comprometido" };
  }
  return { distribuido: false, motivo: billing ? "sem_profissional_apto" : "sem_apto_com_gratis" };
}

/**
 * Distribuição de um pedido NOMINAL (fase 8): vai SÓ ao profissional escolhido, pelo mesmo medidor de
 * cobrança (comprometerEntrega: grátis → pago → assinatura) e com a mesma trava de repasse. Se ele não
 * está apto, já recusou ou a oferta expirou (tem entrega terminal para este pedido) — ou já tem outra
 * oferta paga em aberto —, NUNCA vai a outro: pergunta ao cliente (uma vez). O "SIM" do cliente é que
 * muda nominalFallback para LIBERADO e reabre a distribuição normal (responderFallbackNominal).
 */
async function distribuirNominal(lead: Lead): Promise<ResultadoDistribuicao> {
  const pref = await prisma.professional.findUnique({
    where: { id: lead.preferredProfessionalId! },
    select: { id: true, nome: true, whatsapp: true, status: true, verifiedAt: true, recebePedidos: true, territorySlug: true, disponivelAPartirDe: true, disponibilidadeAtualizadaEm: true },
  });
  const jaTemEntrega = pref ? await prisma.leadDelivery.count({ where: { leadId: lead.id, professionalId: pref.id } }) : 0;
  // Contato PRÓPRIO (fase 10) nunca vira oferta paga, então uma oferta paga em aberto do nomeado NÃO o
  // desqualifica — o índice único de oferta paga por profissional só vale para PAGO, que o PROPRIO não usa.
  // Para o nominal comum, uma oferta paga pendente ainda bloqueia (evita duas ofertas pagas ao mesmo tempo).
  const ehProprio = lead.origem === "link_pedreiro";
  const temOutraPaga = !ehProprio && pref ? await prisma.leadDelivery.count({ where: { professionalId: pref.id, tipo: "PAGO", estado: { in: ["OFERECIDO", "AGUARDANDO_PAGAMENTO"] } } }) : 0;
  // Mesmos filtros da seleção comum, inclusive disponibilidade do perfil (fase 9). Ofício não se aplica: o
  // cliente escolheu ESTE profissional pelo nome. Nomeado indisponível → cai no fallback (pergunta ao cliente).
  const apto = !!pref && elegivelParaEntrega(pref, lead, { exigeRecebePedidos: true }) && disponivelParaRoteamento(pref) && !jaTemEntrega && !temOutraPaga;
  if (!apto) {
    // Nomeado indisponível/recusou/expirou: pergunta ao cliente (só uma vez, se ainda não perguntado).
    await perguntarFallbackAoCliente(lead, pref?.nome);
    return { distribuido: false, motivo: "nominal_sem_apto" };
  }
  const committed = await comprometerEntrega(lead, pref!);
  if (committed) return { distribuido: true, motivo: "entregue", tipo: committed, professionalId: pref!.id };
  // comprometerEntrega devolveu null. Distinga ESPERA TEMPORÁRIA (grátis em andamento, teto diário, corrida)
  // de INDISPONIBILIDADE que exige consultar o cliente: nomeado não-assinante, com os grátis já esgotados e
  // a cobrança desligada, nunca vai receber este pedido — então pergunta ao cliente em vez de girar à toa.
  // Contato PRÓPRIO (fase 10): o caminho de entrega NÃO depende de grátis/assinatura/cobrança — o nomeado
  // sempre pode receber (é um contato que ele trouxe). Um null aqui é só corrida transacional: o worker
  // tenta de novo; nunca é "sem caminho" que justifique perguntar a outro profissional.
  const bsub = ehProprio ? null : await prisma.billingSubscription.findUnique({ where: { professionalId: pref!.id }, select: { state: true, activePaymentId: true, cancellationState: true } });
  const confirmados = ehProprio ? 0 : await prisma.leadDelivery.count({ where: { professionalId: pref!.id, tipo: "GRATIS", estado: "ENTREGUE" } });
  const semCaminho = !ehProprio && !assinanteEmDia(pref!.status, bsub) && confirmados >= pedidosGratisLimite() && !cobrancaAutomaticaHabilitada();
  if (semCaminho) {
    await perguntarFallbackAoCliente(lead, pref!.nome);
    return { distribuido: false, motivo: "nominal_sem_apto" };
  }
  // Espera temporária: o worker tenta de novo. O nomeado ainda é o destino; não pergunta ao cliente.
  return { distribuido: false, motivo: "ja_comprometido" };
}

/**
 * Pergunta ao CLIENTE se aceita outro profissional, depois que o nomeado não pôde atender. Marca o pedido
 * nominalFallback=PERGUNTADO e enfileira a pergunta NA MESMA TRANSAÇÃO (uma vez, idempotente pela chave do
 * outbox). Nada vai a outro profissional sem o "SIM", e o "SIM" só é aceito depois que esta pergunta
 * efetivamente saiu (ver responderFallbackNominal). Fora do prazo/telefone apagado: não pergunta.
 */
async function perguntarFallbackAoCliente(lead: Lead, prefNome?: string | null): Promise<void> {
  if (!podeRepassar(lead)) return;
  const cidade = labelCidade(lead.territorySlug);
  const quem = prefNome ? `${prefNome.split(" ")[0]}, o profissional que você escolheu,` : "O profissional que você escolheu";
  await prisma.$transaction(async tx => {
    const set = await tx.lead.updateMany({
      where: { id: lead.id, nominalFallback: null, deliveryState: "WAITING_PROFESSIONAL" },
      data: { nominalFallback: "PERGUNTADO" },
    });
    if (!set.count) return; // já perguntado (ou não está mais aguardando): não enfileira de novo
    await tx.outboundMessage.createMany({ skipDuplicates: true, data: [{
      key: `nominal-ask:${lead.id}`, recipient: lead.whatsapp, kind: "TEXT",
      payload: { text: `${quem} não pôde atender seu pedido agora. Quer que a gente ofereça a outro profissional de ${cidade}? Responda SIM para oferecer a outro, ou NÃO para encerrar. Seu telefone só vai para quem aceitar.` },
    }] });
  });
}

/** Afirmações/negações aceitas como resposta à pergunta de fallback. Só frases claras — "ok"/"isso" são ambíguas e ficam de fora. */
const FALLBACK_SIM = new Set(["sim", "aceito", "aceita", "quero", "quero sim", "sim quero", "sim aceito", "pode sim", "aceito sim"]);
const FALLBACK_NAO = new Set(["nao", "nao quero", "nao obrigado", "nao obrigada", "encerrar", "pode encerrar"]);

/**
 * Resposta do CLIENTE à pergunta do fallback nominal (SIM/NÃO). SIM libera a distribuição normal (e
 * distribui na hora); NÃO encerra o pedido (REVOKED, telefone não vai a ninguém). Devolve true se tratou.
 *
 * Travas (B4/B5): só age sobre um pedido nominal deste número cuja pergunta JÁ FOI ENVIADA (OutboundMessage
 * SENT/DELIVERED). Se não houver nenhum enviado — ou houver mais de um (ambíguo) — NÃO age, para nunca
 * liberar o pedido errado. No SIM, revalida podeRepassar antes de reabrir.
 */
export async function responderFallbackNominal(
  de: string, zap: string, normalizado: string, responder: (para: string, texto: string) => Promise<void>,
): Promise<boolean> {
  const n = normalizarComando(normalizado);
  const sim = FALLBACK_SIM.has(n);
  const nao = FALLBACK_NAO.has(n);
  if (!sim && !nao) return false;
  const pendentes = await prisma.lead.findMany({
    where: { whatsapp: zap, nominalFallback: "PERGUNTADO" },
    select: { id: true, territorySlug: true, verifiedAt: true, consentAt: true, createdAt: true, deliveryState: true, whatsapp: true },
  });
  if (!pendentes.length) return false;
  // Só considera pedidos cuja pergunta efetivamente saiu (o cliente não pode responder ao que não recebeu).
  const enviadas = new Set((await prisma.outboundMessage.findMany({
    where: { key: { in: pendentes.map(l => `nominal-ask:${l.id}`) }, state: { in: ["SENT", "DELIVERED"] } },
    select: { key: true },
  })).map(m => m.key.slice("nominal-ask:".length)));
  const alvos = pendentes.filter(l => enviadas.has(l.id));
  if (alvos.length !== 1) return false; // nenhum enviado, ou ambíguo (2+): não age
  const lead = alvos[0];
  if (sim) {
    if (!podeRepassar(lead)) {
      await prisma.lead.updateMany({ where: { id: lead.id, nominalFallback: "PERGUNTADO" }, data: { nominalFallback: "RECUSADO" } });
      try { await responder(de, "Este pedido já expirou e não está mais disponível. Se precisar, é só pedir de novo pelo site."); } catch { console.error("[nominal] resposta SIM (expirado) não enviada"); }
      return true;
    }
    const r = await prisma.lead.updateMany({ where: { id: lead.id, nominalFallback: "PERGUNTADO" }, data: { nominalFallback: "LIBERADO" } });
    if (r.count) {
      try { await responder(de, "Combinado! Vamos oferecer seu pedido a outro profissional da região. Só quem aceitar recebe seu telefone e chama você por aqui. Para cancelar, responda SAIR."); } catch { console.error("[nominal] resposta SIM não enviada"); }
      await distribuirLeadModeloNovo(lead.id).catch(() => {});
    }
    return true;
  }
  const r = await prisma.lead.updateMany({
    where: { id: lead.id, nominalFallback: "PERGUNTADO" },
    data: { nominalFallback: "RECUSADO", deliveryState: "REVOKED", consentAt: null, descricao: null },
  });
  if (r.count) await recontarLeadsTerritorio(prisma, lead.territorySlug);
  try { await responder(de, "Tudo bem, encerramos seu pedido. Seu telefone não vai para ninguém. Se precisar de orçamento, é só pedir de novo pelo site."); } catch { console.error("[nominal] resposta NÃO não enviada"); }
  return true;
}

/**
 * Compromete a entrega/oferta de um pedido a um profissional, de forma transacional e serializada por
 * profissional (SELECT FOR UPDATE), recontando os grátis DENTRO da transação — assim dois pedidos
 * concorrentes nunca consomem a mesma última vaga grátis. Devolve o tipo comprometido, ou null se não
 * foi possível (pedido já comprometido a outro, ou sem caminho de entrega para este profissional agora).
 */
async function comprometerEntrega(
  lead: Lead, prof: { id: string; whatsapp: string; status: string },
): Promise<"GRATIS" | "ASSINATURA" | "PAGO" | "PROPRIO" | "CREDITO" | null> {
  const city = labelCidade(lead.territorySlug);
  const { summary, servico, data } = resumoDoPedido(lead);
  const servicoComData = `${servico} (pedido de ${data})`; // data em TODA oferta
  const limite = pedidosGratisLimite();
  const billing = cobrancaAutomaticaHabilitada();
  // Contato PRÓPRIO (fase 10): o pedido nasceu do link pessoal /ir do próprio profissional (origem
  // link_pedreiro) e vai a ELE. Entrega o telefone (ENVIANDO) como um contato que ELE trouxe: NUNCA cobra,
  // NÃO consome os grátis (tipo PROPRIO, fora do medidor) e fica livre do teto diário. Só vale para o dono
  // do link; depois de LIBERADO (cliente disse SIM ao fallback) os outros profissionais seguem o medidor normal.
  const ehProprio = lead.origem === "link_pedreiro" && lead.preferredProfessionalId === prof.id;
  // Experimento de preço por porte (fase 12): capturado na oferta paga para medir receita por braço.
  // Desligado ⇒ atribuição no controle e preço = PRECO_POR_CLIENTE_CENTAVOS (idêntico a hoje).
  const preco: { info: PrecoContato | null } = { info: null };
  try {
    const committed = await prisma.$transaction(async tx => {
      // Serializa as decisões de entrega deste profissional: a recontagem de grátis/créditos abaixo é confiável.
      await tx.$queryRaw`SELECT id FROM "Professional" WHERE id = ${prof.id} FOR UPDATE`;
      // Decide o tipo com os contadores de grátis recontados sob trava (reservados = ENVIANDO+ENTREGUE;
      // confirmados = ENTREGUE) e o estado da assinatura relido (ciclo pago e não cancelado).
      const billingAtual = ehProprio ? null : await tx.billingSubscription.findUnique({ where: { professionalId: prof.id }, select: { state: true, activePaymentId: true, cancellationState: true } });
      let tipo: "GRATIS" | "ASSINATURA" | "PAGO" | "PROPRIO" | "CREDITO";
      let estado: "ENVIANDO" | "OFERECIDO";
      let reservadosAntes = 0;
      if (ehProprio) { tipo = "PROPRIO"; estado = "ENVIANDO"; }
      else {
        reservadosAntes = await tx.leadDelivery.count({ where: { professionalId: prof.id, tipo: "GRATIS", estado: { in: ["ENVIANDO", "ENTREGUE"] } } });
        const confirmados = await tx.leadDelivery.count({ where: { professionalId: prof.id, tipo: "GRATIS", estado: "ENTREGUE" } });
        // Ordem de uso (fase 12), igual à da spec: grátis iniciais → crédito extra do ledger (entrega
        // CREDITO, sem cobrança) → assinatura → oferta paga. O saldo é lido SOB a trava FOR UPDATE do
        // profissional; o CONSUMO é gravado com a mesma entrega (deliveryId único), então duas entregas
        // concorrentes nunca gastam o mesmo crédito e o saldo nunca fica negativo. Grátis em andamento
        // (reservado e não confirmado) NÃO vira crédito nem pago: aguarda a confirmação do grátis.
        const gratisEmAndamento = reservadosAntes >= limite && confirmados < limite;
        if (reservadosAntes < limite) { tipo = "GRATIS"; estado = "ENVIANDO"; }
        else if (!gratisEmAndamento && await saldoCreditos(tx, prof.id) > 0) { tipo = "CREDITO"; estado = "ENVIANDO"; }
        else if (!gratisEmAndamento && assinanteEmDia(prof.status, billingAtual)) { tipo = "ASSINATURA"; estado = "ENVIANDO"; }
        else if (!gratisEmAndamento && billing && confirmados >= limite) { tipo = "PAGO"; estado = "OFERECIDO"; }
        else return null; // grátis em andamento, sem crédito/assinatura e cobrança desligada: não entrega agora.
      }
      if (tipo === "PAGO") preco.info = await precoDoContato(tx, lead, prof.id);
      // Teto diário (fase 9) sob a MESMA trava por profissional: vale para a ENTREGA de telefone
      // (grátis/assinatura, estado ENVIANDO). Conta confirmadas nas últimas 24 h MAIS as em voo (ENVIANDO,
      // ainda não confirmadas) — assim um lote concorrente não ultrapassa o teto reservando além da conta.
      // A OFERTA paga (sem telefone) não entra no teto. O contato PRÓPRIO também não: é um contato do próprio
      // profissional, não algo que a gente empurra. Estourou → não entrega agora; o pedido espera.
      if (estado === "ENVIANDO" && !ehProprio) {
        // Contatos PRÓPRIOS (tipo PROPRIO) NÃO entram no teto: são contatos que o próprio profissional trouxe
        // e não devem consumir a cota diária dos pedidos que a gente distribui.
        const entregues24h = await tx.leadDelivery.count({ where: { professionalId: prof.id, tipo: { not: "PROPRIO" }, estado: "ENTREGUE", entregueEm: { gte: new Date(Date.now() - 86400000) } } });
        const emVoo = await tx.leadDelivery.count({ where: { professionalId: prof.id, tipo: { not: "PROPRIO" }, estado: "ENVIANDO" } });
        if (entregues24h + emVoo >= tetoDiario()) return null;
      }
      const reservado = await tx.lead.updateMany({ where: { id: lead.id, deliveryState: "WAITING_PROFESSIONAL" }, data: { deliveryState: "QUEUED" } });
      if (!reservado.count) return null;
      // Máximo de 5 profissionais por pedido (fase 9), recontado DENTRO da transação que reserva o pedido —
      // a reserva WAITING→QUEUED serializa os pedidos concorrentes, então esta contagem é confiável e fecha
      // a corrida do pré-filtro. Estourou → desfaz a reserva (rollback) e não cria uma 6ª tentativa.
      const tentados = await tx.leadDelivery.count({ where: { leadId: lead.id } });
      if (tentados >= MAX_PROFISSIONAIS_POR_PEDIDO) throw new Error("limite_profissionais");
      const entrega = await tx.leadDelivery.create({ data: {
        leadId: lead.id, professionalId: prof.id, tipo, estado,
        valorCentavos: tipo === "PAGO" ? (preco.info?.valorCentavos ?? precoPorClienteCentavos()) : null,
      } });
      // Consumo do crédito extra (fase 12): mesma transação, deliveryId único ⇒ um crédito por entrega,
      // idempotente e sem corrida. O saldo já foi conferido > 0 sob a trava FOR UPDATE acima.
      if (tipo === "CREDITO") await consumirCreditoNaEntrega(tx, prof.id, entrega.id);
      if (estado === "ENVIANDO") {
        // Grátis/assinatura/crédito/próprio: a entrega vira ENTREGUE só quando a Meta confirmar o envio (outbox).
        const nota = tipo === "GRATIS"
          ? notaGratis(reservadosAntes + 1, limite)
          : tipo === "PROPRIO"
            ? `Este é um contato que VOCÊ trouxe pelo seu link pessoal — é grátis e não consome os seus clientes grátis.${notaDoClienteProprio(lead)}`
            : tipo === "CREDITO"
              ? "Este contato foi entregue usando 1 crédito da sua conta — sem cobrança. Responda MEUS PEDIDOS para ver seu saldo."
              : "Você é assinante: este contato não tem custo por cliente.";
        await tx.outboundMessage.create({ data: {
          key: `lead:${entrega.id}`, recipient: prof.whatsapp, kind: "LEAD",
          // territorySlug + tipo no payload: o evento contato_entregue (e oferta_enviada grátis/assinatura)
          // é gravado no envio, com cidade e deliveryId.
          payload: { leadDeliveryId: entrega.id, leadId: lead.id, professionalId: prof.id, territorySlug: lead.territorySlug, tipo, city, summary, phone: lead.whatsapp, nota },
        } });
      } else {
        // Experimento de preço (fase 12): o braço atribuído viaja no payload da OFERTA; a EXPOSIÇÃO só é
        // registrada quando a oferta efetivamente SAI ao profissional (outbox), uma vez por entrega, com
        // deliveryId — não aqui, para não contar ofertas retidas/canceladas antes de ele ver o preço.
        const expo = preco.info?.atribuicao.ligado
          ? { experimento: preco.info.atribuicao.chave, variante: preco.info.atribuicao.variante, holdout: preco.info.atribuicao.holdout, ...(preco.info.porte ? { porte: preco.info.porte } : {}) }
          : {};
        // Preço por tamanho da obra (fase 19): o profissional vê o porte e o preço ANTES de aceitar. O texto
        // do porte viaja no payload da oferta; a mensagem o mostra no envio (ver outbox).
        const comEstimativa = typeof (lead.resultado as { valorMaxCentavos?: unknown } | null)?.valorMaxCentavos === "number";
        const portePayload = preco.info?.porte ? { porteTexto: descricaoPorte(preco.info.porte, comEstimativa) } : {};
        await tx.outboundMessage.create({ data: {
          key: `oferta:${entrega.id}`, recipient: prof.whatsapp, kind: "OFERTA",
          // Preço vindo de precoDoContato (fase 19): por porte com PRECO_POR_PORTE=on; senão o fixo/experimento.
          payload: { leadDeliveryId: entrega.id, leadId: lead.id, professionalId: prof.id, territorySlug: lead.territorySlug, city, servico: servicoComData, preco: reaisDeCentavos(preco.info?.valorCentavos ?? precoPorClienteCentavos()), ...portePayload, ...expo },
        } });
      }
      return tipo;
    });
    return committed;
  } catch {
    // P2002 no índice parcial: o pedido acabou de ser comprometido a outro profissional. Reverte tudo.
    return null;
  }
}

// ---------------------------------------------------------------------------
// Comandos do profissional
// ---------------------------------------------------------------------------

/**
 * Oferta paga do profissional sobre a qual ele pode agir: a que foi EFETIVAMENTE enviada
 * (`ofertaEnviadaEm` não nulo) e segue viva. Como a distribuição só deixa UMA oferta paga em aberto
 * por profissional, não há ambiguidade. Oferta ainda não enviada (fora da janela sem modelo) não conta.
 */
async function ofertaPagaAtiva(professionalId: string) {
  return prisma.leadDelivery.findFirst({
    where: { professionalId, tipo: "PAGO", estado: { in: ["OFERECIDO", "AGUARDANDO_PAGAMENTO"] }, ofertaEnviadaEm: { not: null } },
    orderBy: { createdAt: "desc" }, include: { lead: true },
  });
}

/**
 * Marca a oferta no estado terminal e, SÓ SE a transição da entrega acontecer, devolve o pedido à fila
 * (próximo apto). Atômico: se o webhook de pagamento venceu a corrida (entrega já ENTREGUE), a transição
 * falha e o pedido NÃO é reaberto. Devolve true quando liberou de fato.
 */
async function liberarOferta(leadDeliveryId: string, leadId: string, estadoFinal: "RECUSADO" | "EXPIRADO" | "CANCELADO"): Promise<boolean> {
  return prisma.$transaction(async tx => {
    const r = await tx.leadDelivery.updateMany({ where: { id: leadDeliveryId, estado: { in: ["OFERECIDO", "AGUARDANDO_PAGAMENTO"] } }, data: { estado: estadoFinal } });
    if (!r.count) return false;
    await tx.lead.updateMany({ where: { id: leadId, deliveryState: "QUEUED" }, data: { deliveryState: "WAITING_PROFESSIONAL" } });
    return true;
  });
}

/**
 * Outbox: uma OFERTA que não pôde ser enviada (profissional ficou inapto, cobrança desligada ou falha de
 * envio) NÃO pode prender o pedido até os 7 dias. Marca a oferta ainda OFERECIDO como EXPIRADA e devolve o
 * pedido à fila (se ainda QUEUED), para seguir ao próximo apto. Só mexe em OFERECIDO: uma oferta já aceita
 * (AGUARDANDO_PAGAMENTO) nunca é tocada aqui. Devolve true se liberou.
 */
export async function liberarOfertaNaoEnviada(leadDeliveryId: string, leadId: string): Promise<boolean> {
  return prisma.$transaction(async tx => {
    const r = await tx.leadDelivery.updateMany({ where: { id: leadDeliveryId, estado: "OFERECIDO" }, data: { estado: "EXPIRADO" } });
    if (!r.count) return false;
    await tx.lead.updateMany({ where: { id: leadId, deliveryState: "QUEUED" }, data: { deliveryState: "WAITING_PROFESSIONAL" } });
    return true;
  });
}

/**
 * Crédito (fase 12): desvia uma oferta paga para o caminho GRÁTIS por crédito. Cancela o Pix (se já
 * emitido) e, só se o cancelamento for seguro, CONVERTE a MESMA entrega em CREDITO (ENVIANDO) — sem criar
 * uma nova (o índice único leadId+professionalId impede recriar para o mesmo profissional) — consome 1
 * crédito e enfileira a entrega do telefone ao próprio profissional, sem cobrança. Idempotente: uma
 * entrega que já não está mais como oferta paga não é convertida duas vezes. Devolve false quando o Pix
 * não pôde ser cancelado ou o crédito sumiu sob a trava (fica como está; não cobra nem credita errado).
 */
async function redirecionarOfertaParaCredito(leadDeliveryId: string, leadId: string, paymentId: string | null): Promise<boolean> {
  void leadId;
  if (paymentId && !(await cancelarCobrancaCliente(leadDeliveryId))) return false;
  return prisma.$transaction(async tx => {
    const d = await tx.leadDelivery.findUnique({ where: { id: leadDeliveryId }, include: { lead: true, professional: true } });
    if (!d) return false;
    if (d.tipo !== "PAGO" || !["OFERECIDO", "AGUARDANDO_PAGAMENTO"].includes(d.estado)) return true; // já resolvido/convertido
    await tx.$queryRaw`SELECT id FROM "Professional" WHERE id = ${d.professionalId} FOR UPDATE`;
    if (await saldoCreditos(tx, d.professionalId) <= 0) return false; // crédito sumiu sob a trava: não converte
    // Converte a MESMA linha em CREDITO (ENVIANDO) e consome o crédito (deliveryId único = este id).
    await tx.leadDelivery.update({ where: { id: d.id }, data: { tipo: "CREDITO", estado: "ENVIANDO", valorCentavos: null, cobrancaEstado: null, ofertaEnviadaEm: null } });
    await consumirCreditoNaEntrega(tx, d.professionalId, d.id);
    const city = labelCidade(d.lead.territorySlug);
    const { summary } = resumoDoPedido(d.lead);
    await tx.outboundMessage.create({ data: {
      key: `lead:${d.id}`, recipient: d.professional.whatsapp, kind: "LEAD",
      payload: { leadDeliveryId: d.id, leadId: d.leadId, professionalId: d.professionalId, territorySlug: d.lead.territorySlug, tipo: "CREDITO", city, summary, phone: d.lead.whatsapp, nota: "Este contato foi entregue usando 1 crédito da sua conta — sem cobrança. Responda MEUS PEDIDOS para ver seu saldo." },
    } });
    return true;
  });
}

/**
 * QUERO ESTE: aceita a oferta paga ENVIADA e vigente. Pede CPF se faltar; cria a cobrança avulsa;
 * idempotente. `msgTimestamp` (segundos, da Meta): um comando anterior ao envio da oferta atual é
 * ignorado (aceite estável — mensagem atrasada/reprocessada não cobra pela oferta errada).
 */
export async function aceitarOfertaPaga(professional: Professional, msgTimestamp?: number): Promise<string | null> {
  const oferta = await ofertaPagaAtiva(professional.id);
  if (!oferta) return null;
  // Comando mais antigo que o envio da oferta atual: não é um aceite desta oferta.
  if (msgTimestamp && oferta.ofertaEnviadaEm && msgTimestamp * 1000 < oferta.ofertaEnviadaEm.getTime()) return null;
  const primeiroNome = professional.nome.split(" ")[0];
  const cidade = labelCidade(oferta.lead.territorySlug);
  // Prazo de aceite (fase 9): uma oferta OFERECIDO sem QUERO ESTE dentro de OFERTA_PRAZO_ACEITE_HORAS (padrão
  // 2 h) já está expirada — fecha a corrida com o worker, mesmo que ele ainda não tenha rodado. Não emite
  // cobrança; libera o pedido para o próximo. (AGUARDANDO_PAGAMENTO não reexpira aqui: vale o prazo de 24 h.)
  if (oferta.estado === "OFERECIDO" && oferta.ofertaEnviadaEm &&
      Date.now() - oferta.ofertaEnviadaEm.getTime() > prazoAceiteOfertaHoras() * 3600000) {
    await liberarOferta(oferta.id, oferta.leadId, "EXPIRADO");
    return `${primeiroNome}, esta oferta de ${cidade} expirou (sem resposta no prazo) e o pedido seguiu para outro profissional. Nada foi cobrado.`;
  }
  const semCobrancaAntes = !oferta.paymentId;
  // Preço que será cobrado = o PERSISTIDO na oferta (o que ele viu), nunca o do ambiente agora.
  const precoOferta = reaisDeCentavos(oferta.valorCentavos ?? precoPorClienteCentavos());
  // Elegibilidade (B5): pedido pode ter vencido/perdido consentimento, ou o profissional pode ter sido
  // bloqueado/mudado de cidade entre a oferta e o aceite. Não exige recebePedidos (ele está pagando).
  if (!elegivelParaEntrega(professional, oferta.lead, { exigeRecebePedidos: false })) {
    // Se já houver Pix emitido, cancela ANTES de liberar (não deixar cobrança pagável órfã).
    if (oferta.paymentId && !(await cancelarCobrancaCliente(oferta.id))) {
      return `${primeiroNome}, este pedido de ${cidade} não está mais disponível e estamos cancelando a cobrança; isso está em conferência. Não pague a cobrança. Em dúvida, contato@jeafex.com.br.`;
    }
    await liberarOferta(oferta.id, oferta.leadId, "EXPIRADO");
    return `${primeiroNome}, este pedido de ${cidade} não está mais disponível. Nada foi cobrado. Avisaremos quando houver um novo.`;
  }
  if (!cobrancaAutomaticaHabilitada()) {
    return `${primeiroNome}, a cobrança por cliente ainda não está disponível por aqui. Nada foi cobrado.`;
  }
  // Crédito (fase 12): se o profissional GANHOU crédito entre a oferta e o QUERO ESTE (indicação, ajuste,
  // crédito 72 h), NÃO cobra. Cancela a oferta (e o Pix, se já emitido) e devolve o pedido à distribuição —
  // ele chega de volta como entrega CREDITO, sem cobrança. Vale também para QUERO ESTE repetido.
  if (await saldoCreditos(prisma, professional.id) > 0) {
    const r = await redirecionarOfertaParaCredito(oferta.id, oferta.leadId, oferta.paymentId);
    if (!r) return `${primeiroNome}, há uma cobrança deste cliente de ${cidade} em conferência; estamos cancelando. Não pague a cobrança. Em dúvida, contato@jeafex.com.br.`;
    return `${primeiroNome}, você tem crédito, então nada foi cobrado. Este pedido volta para a distribuição e chega a você usando um crédito, sem custo. Responda MEUS PEDIDOS para ver seu saldo.`;
  }
  // Aceite (QUERO ESTE) ATÔMICO: só a transição vencedora OFERECIDO→AGUARDANDO_PAGAMENTO conta como
  // oferta_aceita (uma vez, com o tempo medido do envio no painel). QUERO ESTE repetido (já
  // AGUARDANDO_PAGAMENTO) ou um aceite concorrente perdido não infla a métrica nem reabre nada.
  if (oferta.estado === "OFERECIDO") {
    const claim = await prisma.leadDelivery.updateMany({ where: { id: oferta.id, estado: "OFERECIDO" }, data: { estado: "AGUARDANDO_PAGAMENTO" } });
    if (!claim.count) return null; // outro QUERO ESTE/expiração venceu a corrida: nada a fazer aqui
    await registrarEventoNegocio({ tipo: "oferta_aceita", territorySlug: oferta.lead.territorySlug, leadId: oferta.leadId,
      professionalId: professional.id, deliveryId: oferta.id, valorCentavos: oferta.valorCentavos ?? precoPorClienteCentavos() });
  }
  if (!professional.cpf) {
    await prisma.leadDelivery.updateMany({
      where: { id: oferta.id, estado: { in: ["OFERECIDO", "AGUARDANDO_PAGAMENTO"] }, paymentId: null },
      data: { estado: "AGUARDANDO_PAGAMENTO", cobrancaEstado: "AGUARDANDO_CPF" },
    });
    return `${primeiroNome}, para emitir a cobrança de ${precoOferta} deste cliente de ${cidade} (Pix), envie seu CPF ou CNPJ, só os números. Você só recebe o telefone depois do pagamento. Para dispensar, responda NAO QUERO.`;
  }
  const cobranca = await gerarCobrancaCliente(oferta.id);
  if (cobranca.ok && cobranca.link) {
    if (semCobrancaAntes) await registrarEventoNegocio({ tipo: "cobranca_emitida", territorySlug: oferta.lead.territorySlug, leadId: oferta.leadId,
      professionalId: professional.id, deliveryId: oferta.id, valorCentavos: oferta.valorCentavos ?? precoPorClienteCentavos() });
    return `Fechado, ${primeiroNome}! Para receber o telefone deste cliente de ${cidade} (${precoOferta}, Pix), pague aqui: ${cobranca.link}\n\nAssim que o pagamento for confirmado, envio o contato por aqui. A cobrança vale por 24 h; sem pagamento, ela é cancelada e o pedido segue para outro profissional. Para dispensar agora, responda NAO QUERO. 🧱`;
  }
  if (cobranca.motivo === "ainda_tem_gratis") {
    // A cota grátis voltou (ex.: uma entrega grátis falhou): não cobra; o pedido volta à distribuição.
    await liberarOferta(oferta.id, oferta.leadId, "CANCELADO");
    return `${primeiroNome}, você ainda tem clientes grátis, então nada foi cobrado. Este pedido volta para a distribuição e pode chegar a você sem custo.`;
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
  // Emissão em curso (CRIANDO) ou já em revisão: não dá para garantir que nada será cobrado agora.
  if (oferta.cobrancaEstado === "CRIANDO" || oferta.cobrancaEstado === "REVIEW") {
    return `${primeiroNome}, há uma cobrança deste cliente de ${cidade} em conferência. Não vamos concluí-la sem o seu pagamento; aguarde a confirmação por aqui ou fale em contato@jeafex.com.br. Não é necessário repetir.`;
  }
  // Se houver cobrança emitida e o cancelamento no Asaas falhar, NÃO libera o pedido (evita cobrar e repassar).
  if (oferta.paymentId && !(await cancelarCobrancaCliente(oferta.id))) {
    return `${primeiroNome}, estamos cancelando a cobrança deste cliente de ${cidade}; isso está em conferência. Não pague a cobrança. Avisaremos por aqui; em dúvida, contato@jeafex.com.br.`;
  }
  const liberou = await liberarOferta(oferta.id, oferta.leadId, "RECUSADO");
  if (!liberou) {
    return `${primeiroNome}, este cliente de ${cidade} já foi encaminhado e não pode mais ser dispensado. Se precisar, fale em contato@jeafex.com.br.`;
  }
  await registrarEventoNegocio({ tipo: "oferta_recusada", territorySlug: oferta.lead.territorySlug, leadId: oferta.leadId,
    professionalId: professional.id, deliveryId: oferta.id });
  return `Sem problema, ${primeiroNome}: dispensamos este cliente de ${cidade} e nada foi cobrado. Ele poderá ir a outro profissional. Você continua recebendo os próximos. Para parar de receber, envie PARAR PEDIDOS.`;
}

/** ASSINAR (passo 1): mostra o valor vigente e pede CONFIRMAR ASSINATURA. NÃO cobra, não emite. */
export async function assinarModeloNovo(professional: Professional): Promise<string> {
  const primeiroNome = professional.nome.split(" ")[0];
  if (await profAssinanteEmDia(professional)) {
    return `${primeiroNome}, você já é assinante do PedreirosBR e recebe todos os clientes sem pagar por contato. Para encerrar quando quiser, envie CANCELAR ASSINATURA.`;
  }
  if (!cobrancaAutomaticaHabilitada()) {
    return `${primeiroNome}, a assinatura ainda não está disponível por aqui. Por enquanto, seus primeiros clientes são grátis. Nada foi cobrado.`;
  }
  if (!professional.verifiedAt) {
    return "Confirme seu cadastro pelo WhatsApp em pedreirosbr.com.br/para-pedreiros antes de assinar.";
  }
  const r = await prepararAssinaturaPedreiro(professional.id);
  if (r.motivo === "ainda_tem_gratis") {
    const restantes = await gratisRestantes(professional.id);
    return `${primeiroNome}, você ainda tem ${restantes} ${restantes === 1 ? "cliente grátis" : "clientes grátis"}. A assinatura fica disponível quando eles acabarem; nada foi cobrado.`;
  }
  if (r.motivo === "ja_assinante") {
    return `${primeiroNome}, você já é assinante do PedreirosBR. Para encerrar, envie CANCELAR ASSINATURA.`;
  }
  if (r.ok || r.motivo === "assinatura_em_andamento") {
    const valor = reaisDeCentavos(r.valorCentavos ?? assinaturaValorCentavos());
    return `${primeiroNome}, a assinatura do PedreirosBR é de ${valor}/mês e você recebe todos os clientes sem pagar por contato. Sem fidelidade; cancela quando quiser. Responda CONFIRMAR ASSINATURA para assinar por ${valor}/mês.`;
  }
  return `Recebido, ${primeiroNome}. Sua assinatura precisa de conferência antes de continuar. Não é necessário repetir; esta mensagem não confirma ativação nem pagamento.`;
}

/** CONFIRMAR ASSINATURA (passo 2): emite a recorrência pelo valor confirmado. Pede CPF se faltar. */
export async function confirmarAssinaturaModeloNovo(professional: Professional): Promise<string> {
  const primeiroNome = professional.nome.split(" ")[0];
  if (!cobrancaAutomaticaHabilitada()) {
    return `${primeiroNome}, a assinatura ainda não está disponível por aqui. Nada foi cobrado.`;
  }
  const r = await emitirAssinaturaPedreiro({ professionalId: professional.id, cpf: professional.cpf ?? undefined });
  if (r.motivo === "ainda_tem_gratis") {
    const restantes = await gratisRestantes(professional.id);
    return `${primeiroNome}, você ainda tem ${restantes} clientes grátis. A assinatura fica disponível quando eles acabarem; nada foi cobrado.`;
  }
  if (r.motivo === "sem_intencao") {
    return `${primeiroNome}, envie ASSINAR primeiro para ver o valor e confirmar.`;
  }
  if (r.ok && r.link) {
    await registrarEventoNegocio({ tipo: "assinatura_criada", territorySlug: professional.territorySlug,
      professionalId: professional.id, valorCentavos: assinaturaValorCentavos() });
    return `Boa, ${primeiroNome}! Ative sua assinatura (Pix, boleto ou cartão): ${r.link}\n\nApós a confirmação do pagamento, seus pedidos passam a vir sem cobrança por cliente. Para encerrar, envie CANCELAR ASSINATURA. 🧱`;
  }
  if (r.motivo === "cpf_ausente") {
    return `${primeiroNome}, para ativar a assinatura de ${textoAssinaturaMensal()}/mês, envie seu CPF ou CNPJ, só os números. Nada foi cobrado ainda.`;
  }
  if (r.motivo === "assinatura_em_andamento") {
    return `${primeiroNome}, sua assinatura já está sendo processada. Aguarde o link ou a confirmação por aqui; não é necessário repetir.`;
  }
  if (r.motivo === "cancelada_apos_emissao") {
    return `${primeiroNome}, sua assinatura foi cancelada conforme você pediu. Nada será cobrado dela.`;
  }
  if (r.motivo === "dados_recusados") {
    return `${primeiroNome}, o processador não aceitou o CPF/CNPJ enviado. Confira e envie de novo, só os dígitos. Nada foi cobrado.`;
  }
  return `Recebido, ${primeiroNome}. Sua assinatura precisa de conferência antes de continuar. Não é necessário repetir; esta mensagem não confirma ativação nem pagamento.`;
}

/**
 * Mensagem numérica (CPF/CNPJ) do profissional no modelo novo. Só age se houver ação aguardando
 * documento: uma oferta paga aceita (QUERO ESTE, LeadDelivery AGUARDANDO_CPF) ou uma assinatura
 * (ASSINAR, BillingSubscription AGUARDANDO_CPF) pendente de CPF. Prioriza a oferta paga. Caso contrário
 * devolve null (a mensagem segue o fluxo normal). Nunca cobra sem esse aceite prévio — um CPF avulso,
 * sem QUERO ESTE/ASSINAR anterior, não inicia nada.
 */
export async function tratarCpfModeloNovo(professional: Professional, soNumeros: string): Promise<string | null> {
  if (!cobrancaAutomaticaHabilitada()) return null;
  const primeiroNome = professional.nome.split(" ")[0];
  const ofertaCpf = await prisma.leadDelivery.findFirst({
    where: { professionalId: professional.id, tipo: "PAGO", estado: "AGUARDANDO_PAGAMENTO", cobrancaEstado: "AGUARDANDO_CPF" },
    orderBy: { createdAt: "desc" }, include: { lead: true },
  });
  const assinaturaPendente = await prisma.billingSubscription.findFirst({
    where: { professionalId: professional.id, state: "AGUARDANDO_CPF", subscriptionId: null },
  });
  if (!ofertaCpf && !assinaturaPendente) return null;
  if (!cpfCnpjValido(soNumeros)) {
    return "Esse número não confere como CPF ou CNPJ. Confira e envie de novo, só os dígitos. Nada foi cobrado.";
  }
  await prisma.professional.update({ where: { id: professional.id }, data: { cpf: soNumeros } });
  // Indicação (fase 12): agora que o CPF é conhecido, reconcilia auto-indicação por CPF (estorna crédito de
  // indicação se o indicador/indicado forem a mesma pessoa pelo documento). Nunca lança nem expõe o CPF.
  await reconciliarIndicacaoPorCpf(professional.id);
  if (ofertaCpf) {
    const cidade = labelCidade(ofertaCpf.lead.territorySlug);
    if (!podeRepassar(ofertaCpf.lead)) {
      await liberarOferta(ofertaCpf.id, ofertaCpf.leadId, "EXPIRADO");
      return `${primeiroNome}, este pedido de ${cidade} expirou e não está mais disponível. Nada foi cobrado.`;
    }
    const cobranca = await gerarCobrancaCliente(ofertaCpf.id);
    // Crédito (fase 12): se um crédito foi concedido antes do CPF, não cobra — redireciona para o crédito.
    if (cobranca.motivo === "tem_credito") {
      await redirecionarOfertaParaCredito(ofertaCpf.id, ofertaCpf.leadId, ofertaCpf.paymentId);
      return `${primeiroNome}, você tem crédito, então nada foi cobrado. Este pedido volta para a distribuição e chega a você usando um crédito, sem custo. Responda MEUS PEDIDOS para ver seu saldo.`;
    }
    if (cobranca.ok && cobranca.link) {
      await registrarEventoNegocio({ tipo: "cobranca_emitida", territorySlug: ofertaCpf.lead.territorySlug, leadId: ofertaCpf.leadId,
        professionalId: professional.id, deliveryId: ofertaCpf.id, valorCentavos: ofertaCpf.valorCentavos ?? precoPorClienteCentavos() });
      return `CPF recebido, ${primeiroNome}. Para receber o telefone deste cliente de ${cidade} (${reaisDeCentavos(ofertaCpf.valorCentavos ?? precoPorClienteCentavos())}, Pix), pague aqui: ${cobranca.link}\n\nAssim que o pagamento for confirmado, envio o contato. A cobrança vale por 24 h. Para dispensar, responda NAO QUERO.`;
    }
    return `Recebido, ${primeiroNome}. Sua solicitação precisa de conferência antes de continuar. Não é necessário repetir; esta mensagem não confirma cobrança nem pagamento.`;
  }
  const r = await emitirAssinaturaPedreiro({ professionalId: professional.id, cpf: soNumeros });
  if (r.ok && r.link) {
    await registrarEventoNegocio({ tipo: "assinatura_criada", territorySlug: professional.territorySlug,
      professionalId: professional.id, valorCentavos: assinaturaValorCentavos() });
    return `CPF recebido, ${primeiroNome}! Ative sua assinatura de ${textoAssinaturaMensal()}/mês aqui (Pix, boleto ou cartão): ${r.link}\n\nApós a confirmação do pagamento, seus pedidos passam a vir sem cobrança por cliente.`;
  }
  if (r.motivo === "cancelada_apos_emissao") {
    return `${primeiroNome}, sua assinatura foi cancelada conforme você pediu. Nada será cobrado dela.`;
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
  // Créditos extras (fase 12): saldo do ledger (indicação, crédito 72 h, ajuste). Lido antes para as
  // mensagens não dizerem "em espera" quando ainda há crédito para entregar sem cobrança.
  const creditos = await saldoCreditos(prisma, professional.id);
  // Linha de grátis SEMPRE (inclusive assinante/inadimplente): o saldo de grátis não some por ser assinante.
  const linhaGratis = restantes > 0
    ? `• Clientes grátis: ${restantes} de ${limite} restantes.`
    : `• Clientes grátis: esgotados (${limite} de ${limite}).`;
  if (await profAssinanteEmDia(professional)) {
    linhas.push(`• Assinatura: ativa (${textoAssinaturaMensal()}/mês) — você recebe todos os clientes sem pagar por contato. Para encerrar, envie CANCELAR ASSINATURA.`);
    linhas.push(linhaGratis);
  } else if (professional.status === "inadimplente") {
    linhas.push(`• Assinatura: com mensalidade em atraso — enquanto isso, vale a regra por cliente. Para encerrar, envie CANCELAR ASSINATURA.`);
    linhas.push(linhaGratis);
  } else if (cobrancaAutomaticaHabilitada()) {
    linhas.push(restantes > 0
      ? `${linhaGratis} Depois dos grátis, ${textoFaixaCobranca()} ou a assinatura de ${textoAssinaturaMensal()}/mês (responda ASSINAR).`
      : `${linhaGratis} Agora, ${textoFaixaCobranca()} (você aceita QUERO ESTE antes de pagar) ou a assinatura de ${textoAssinaturaMensal()}/mês (responda ASSINAR).`);
  } else if (restantes > 0) {
    linhas.push(`${linhaGratis} Depois deles, o recebimento pausa por enquanto — ainda estamos liberando o modelo pago; avisaremos por aqui.`);
  } else if (creditos > 0) {
    // Grátis esgotados e cobrança desligada, MAS há crédito: os próximos contatos chegam pelo crédito.
    linhas.push(`${linhaGratis} Os próximos contatos chegam usando seus créditos, sem cobrança.`);
  } else {
    linhas.push(`${linhaGratis} Por enquanto, novos contatos ficam em espera até liberarmos o modelo pago; avisaremos por aqui.`);
  }
  // Linha de créditos SEMPRE (inclusive saldo zero): os dois saldos ficam visíveis.
  linhas.push(creditos > 0
    ? `• Créditos: ${creditos} ${creditos === 1 ? "crédito" : "créditos"} — o próximo contato (ou os próximos) chega sem cobrança, usando um crédito, logo depois dos seus clientes grátis.`
    : `• Créditos: 0. Você ganha créditos indicando outros profissionais (eles enviam INDICADO POR com seu link) e por contatos pagos que o cliente não respondeu (CLIENTE NAO RESPONDEU).`);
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
    // Elegibilidade (B5): pedido válido/no prazo, consentimento vigente, profissional não bloqueado e na
    // mesma cidade. Pago não exige recebePedidos (ele pagou por este contato).
    const elegivel = elegivelParaEntrega(d.professional, d.lead, { exigeRecebePedidos: false });
    // Pix tem validade de 24 h a partir da emissão (ofertaEnviadaEm). Pagamento confirmado depois disso
    // (a oferta já deveria ter sido cancelada) NÃO entrega: vai a revisão para conferência/estorno.
    const pixVencido = !!d.ofertaEnviadaEm && Date.now() - d.ofertaEnviadaEm.getTime() > 86400000;
    // Outro profissional já recebeu este pedido?
    const outraEntregue = await tx.leadDelivery.count({ where: { leadId: d.leadId, id: { not: d.id }, estado: "ENTREGUE" } });
    if (!elegivel || outraEntregue || pixVencido) { await marcarPagamentoParaRevisao(tx, d.id); return; }
    const city = labelCidade(d.lead.territorySlug);
    const { summary } = resumoDoPedido(d.lead);
    await tx.leadDelivery.update({ where: { id: d.id }, data: { estado: "ENTREGUE", cobrancaEstado: "EMITIDA", entregueEm: new Date() } });
    // O pedido segue QUEUED até o callback de entrega do telefone marcá-lo DELIVERED (outbox). O evento
    // contato_entregue (pago) é gravado quando a mensagem com o telefone sai de fato (outbox), não aqui — a
    // entrega pode ir a REVIEW no envio. A receita (pagamento_confirmado) é gravada no webhook do Asaas,
    // por paymentId (uma vez, independente de o telefone ser ou não entregue).
    await tx.outboundMessage.createMany({ skipDuplicates: true, data: [{
      key: `lead:${d.id}`, recipient: d.professional.whatsapp, kind: "LEAD",
      payload: { leadDeliveryId: d.id, leadId: d.leadId, professionalId: d.professionalId, territorySlug: d.lead.territorySlug, tipo: "PAGO", city, summary, phone: d.lead.whatsapp, nota: "Pagamento confirmado — este é o contato do cliente." },
    }] });
  });
}

/**
 * Pagamento correlacionado a uma cobrança nossa, porém sem vínculo exato (cobrança em revisão, paymentId
 * não persistido, valor/cliente divergente): registra para conciliação e avisa o operador, sem liberar o
 * telefone. Idempotente (chaves skipDuplicates). Chamado pelo webhook Asaas.
 */
export async function registrarPagamentoParaConciliacao(leadDeliveryId: string): Promise<void> {
  await prisma.$transaction(async tx => {
    const d = await tx.leadDelivery.findUnique({ where: { id: leadDeliveryId } });
    if (!d || d.estado === "ENTREGUE") return; // já entregue: não mexe
    await marcarPagamentoParaRevisao(tx, leadDeliveryId);
  });
}

/**
 * Pix já pago cuja entrega do telefone não pôde acontecer (SAIR/expiração entre o pagamento e o envio do
 * outbox). Encaminha ao mesmo fluxo de conciliação/estorno (cobrancaEstado REVIEW + aviso ao operador e ao
 * profissional), para não ficar um pagamento sem contato e fora da fila financeira. Idempotente.
 */
export async function revisarEntregaPaga(leadDeliveryId: string): Promise<void> {
  await prisma.$transaction(async tx => {
    const d = await tx.leadDelivery.findUnique({ where: { id: leadDeliveryId } });
    if (!d || d.tipo !== "PAGO" || !d.paymentId || d.cobrancaEstado === "REVIEW") return;
    await marcarPagamentoParaRevisao(tx, leadDeliveryId);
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
 * Worker: libera ofertas paradas e o pedido segue ao próximo apto. Dois prazos distintos (fase 9):
 *  - OFERECIDO (oferta sem telefone, aguardando QUERO ESTE): expira em OFERTA_PRAZO_ACEITE_HORAS (padrão 2 h)
 *    a partir do envio (ofertaEnviadaEm). É a troca rápida de candidato.
 *  - AGUARDANDO_PAGAMENTO (QUERO ESTE já dado; cobrança em emissão/emitida): mantém o prazo de 24 h de
 *    pagamento a partir da emissão do Pix (ofertaEnviadaEm reiniciado na emissão). Pagamento depois disso
 *    não entrega (vai a revisão) — comportamento atual.
 * NÃO expira oferta ainda não enviada (ofertaEnviadaEm null) nem emissão em curso (cobrancaEstado CRIANDO:
 * o POST pode estar criando a cobrança agora). Devolve quantas liberou.
 */
export async function expirarOfertasPagas(): Promise<number> {
  const agora = Date.now();
  const limiteAceite = new Date(agora - prazoAceiteOfertaHoras() * 3600000); // OFERECIDO (padrão 2 h)
  const limitePagamento = new Date(agora - 86400000);                        // AGUARDANDO_PAGAMENTO (24 h)
  const velhas = await prisma.leadDelivery.findMany({
    where: {
      tipo: "PAGO",
      // CRIANDO nunca expira aqui (emissão em curso); o filtro precisa incluir cobrancaEstado NULL.
      AND: [{ OR: [{ cobrancaEstado: null }, { cobrancaEstado: { not: "CRIANDO" } }] }],
      OR: [
        { estado: "OFERECIDO", ofertaEnviadaEm: { lt: limiteAceite } },
        { estado: "AGUARDANDO_PAGAMENTO", ofertaEnviadaEm: { lt: limitePagamento } },
      ],
    }, take: 200, orderBy: { createdAt: "asc" },
  });
  let liberadas = 0;
  for (const d of velhas) {
    if (d.paymentId) { if (!(await cancelarCobrancaCliente(d.id))) continue; } // em revisão: não libera
    // Expira de forma ATÔMICA, condicionada AO MESMO estado/prazo observados e à ausência de CRIANDO. Assim,
    // se um QUERO ESTE concorrente acabou de reivindicar a oferta (OFERECIDO→AGUARDANDO_PAGAMENTO) ou a
    // emissão entrou em curso entre a leitura e aqui, o UPDATE não casa e a oferta NÃO é expirada por engano.
    const cond: Prisma.LeadDeliveryWhereInput = d.estado === "OFERECIDO"
      ? { id: d.id, estado: "OFERECIDO", ofertaEnviadaEm: { lt: limiteAceite } }
      : { id: d.id, estado: "AGUARDANDO_PAGAMENTO", ofertaEnviadaEm: { lt: limitePagamento }, OR: [{ cobrancaEstado: null }, { cobrancaEstado: { not: "CRIANDO" } }] };
    const liberou = await prisma.$transaction(async tx => {
      const r = await tx.leadDelivery.updateMany({ where: cond, data: { estado: "EXPIRADO" } });
      if (!r.count) return false;
      await tx.lead.updateMany({ where: { id: d.leadId, deliveryState: "QUEUED" }, data: { deliveryState: "WAITING_PROFESSIONAL" } });
      return true;
    });
    if (liberou) {
      await registrarEventoNegocio({ tipo: "oferta_expirada", leadId: d.leadId, professionalId: d.professionalId, deliveryId: d.id, dados: { oferta: "paga" } });
      liberadas++;
    }
  }
  return liberadas;
}

/**
 * Worker: pedido comprometido (QUEUED) mas não entregue, que passou dos 7 dias. Cancela a oferta
 * (e a cobrança avulsa, se houver) e marca o pedido EXPIRED; o telefone não vai a ninguém.
 */
export async function expirarEntregasVencidas(): Promise<number> {
  // Inclui ENVIANDO (grátis/assinatura reservado que nunca confirmou) além das ofertas pagas. Não toca
  // cobrança em emissão (CRIANDO): o POST pode estar criando o Pix agora.
  const velhos = await prisma.leadDelivery.findMany({
    where: {
      estado: { in: ["ENVIANDO", "OFERECIDO", "AGUARDANDO_PAGAMENTO"] },
      OR: [{ cobrancaEstado: null }, { cobrancaEstado: { not: "CRIANDO" } }],
      lead: { createdAt: { lt: inicioDaJanelaDeEntrega() } },
    }, take: 200,
  });
  let expiradas = 0;
  for (const d of velhos) {
    if (d.paymentId) { if (!(await cancelarCobrancaCliente(d.id))) continue; }
    const [, r] = await prisma.$transaction([
      prisma.leadDelivery.updateMany({ where: { id: d.id, estado: { in: ["ENVIANDO", "OFERECIDO", "AGUARDANDO_PAGAMENTO"] } }, data: { estado: "EXPIRADO", entregueEm: null } }),
      prisma.lead.updateMany({ where: { id: d.leadId, deliveryState: "QUEUED" }, data: { deliveryState: "EXPIRED" } }),
      // Crédito (fase 12): uma entrega CREDITO que expirou sem o contato chegar devolve o crédito (idempotente).
      ...(d.tipo === "CREDITO" ? [prisma.creditoMovimento.createMany(estornoCreditoArg(d.professionalId, d.id))] : []),
    ]);
    if (r.count) await registrarEventoNegocio({ tipo: "pedido_expirado", leadId: d.leadId, professionalId: d.professionalId, deliveryId: d.id });
    expiradas++;
  }
  return expiradas;
}

export { JANELA_ENTREGA_DIAS };
