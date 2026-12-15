/**
 * Extras pagos OPCIONAIS do profissional (fase 19): destaque na cidade, prioridade no raio de 40 km e selo
 * "Identidade conferida". Pagos por Pix avulso pelo MESMO fluxo Asaas da cobrança por contato, sem renovação
 * automática. NÃO são cobrança por contato: são compras que o próprio profissional pede por comando (podem
 * ser pedidas antes mesmo dos clientes grátis). Nunca liberam o telefone de um cliente.
 *
 * Travas centrais (todas aqui ou nos índices de ExtraCompra):
 *  - só emite cobrança com a cobrança automática habilitada e o disjuntor não pausado (extrasHabilitados);
 *  - uma compra PENDENTE por (profissional, tipo) — índice parcial único na migração;
 *  - comprar de novo um extra ATIVO estende a partir do fim atual (nova linha), nunca sobrepõe;
 *  - selo só vira ativo depois da aprovação do operador; recusa → REEMBOLSO_PENDENTE (estorno manual);
 *  - destaque exige perfil publicado e no máximo EXTRA_DESTAQUE_MAX_CIDADE por cidade.
 */
import { Prisma } from "@prisma/client";
import type { PrismaClient, Professional } from "@prisma/client";
import { randomBytes } from "node:crypto";
import { prisma } from "./db";
import { cobrancaAutomaticaHabilitada, gerarCobrancaExtra, cancelarCobrancaExtra } from "./asaas";
import { reaisDeCentavos } from "./proposta";
import { cpfCnpjValido } from "./documento";
import { getCidade } from "./data/cidades";
import { janelaAberta } from "./contato-whatsapp";
import { paraFormatoInternacional } from "./whatsapp";
import { normalizarWhatsApp } from "./public-request";
import { registrarEventoNegocio } from "./metricas/eventos";

type Db = PrismaClient | Prisma.TransactionClient;
type Env = Record<string, string | undefined>;

export type TipoExtra = "DESTAQUE" | "PRIORIDADE" | "SELO";
const TIPOS: TipoExtra[] = ["DESTAQUE", "PRIORIDADE", "SELO"];

/** Inteiro dentro da faixa, ou o padrão (fail-closed, estilo proposta.ts). */
function inteiroEntre(valor: string | undefined, min: number, max: number, padrao: number): number {
  if (valor === undefined || valor.trim() === "") return padrao;
  const n = Number(valor);
  return Number.isInteger(n) && n >= min && n <= max ? n : padrao;
}

/** Flag dos extras. Padrão LIGADO ("on"); "off"/"false"/"0" desliga a oferta e a emissão. */
export function extrasFlagLigada(env: Env = process.env): boolean {
  const v = (env.EXTRAS_PROFISSIONAL ?? "on").trim().toLowerCase();
  return v !== "off" && v !== "false" && v !== "0";
}

/** Extras disponíveis: flag ligada E cobrança automática habilitada (billing + Asaas + disjuntor não pausado). */
export function extrasHabilitados(env: Env = process.env): boolean {
  return extrasFlagLigada(env) && cobrancaAutomaticaHabilitada();
}

export function extraDuracaoDias(env: Env = process.env): number {
  return inteiroEntre(env.EXTRA_DURACAO_DIAS, 1, 3650, 30);
}
export function extraDestaqueMaxCidade(env: Env = process.env): number {
  return inteiroEntre(env.EXTRA_DESTAQUE_MAX_CIDADE, 1, 100, 3);
}
export function precoExtraCentavos(tipo: TipoExtra, env: Env = process.env): number {
  if (tipo === "DESTAQUE") return inteiroEntre(env.EXTRA_DESTAQUE_CENTAVOS, 1, 100000000, 2900);
  if (tipo === "PRIORIDADE") return inteiroEntre(env.EXTRA_PRIORIDADE_CENTAVOS, 1, 100000000, 4900);
  return inteiroEntre(env.EXTRA_SELO_CENTAVOS, 1, 100000000, 1900);
}

/** Rótulo curto do extra (texto ao profissional/painel). */
export function labelExtra(tipo: TipoExtra): string {
  if (tipo === "DESTAQUE") return "Destaque na cidade";
  if (tipo === "PRIORIDADE") return "Prioridade no raio de 40 km";
  return "Selo “Identidade conferida”";
}

/** Uma frase honesta do efeito do extra (sem promessa de pedidos ou de qualidade). */
export function efeitoExtra(tipo: TipoExtra): string {
  if (tipo === "DESTAQUE") {
    return "seu perfil aparece primeiro na página da sua cidade, com o rótulo “Destaque” (profissional que pagou para aparecer primeiro). Não muda a distribuição dos pedidos e exige o perfil publicado.";
  }
  if (tipo === "PRIORIDADE") {
    return "entre os profissionais já aptos a um pedido no seu raio, você recebe a oferta antes dos demais. Não torna ninguém apto, não muda preço e não garante pedidos.";
  }
  return "depois de conferirmos sua identidade (nome e CPF/CNPJ) pela conversa, seu perfil mostra “Identidade conferida pelo PedreirosBR”. Não é garantia de qualidade do serviço.";
}

/** Duração legível do extra. */
export function duracaoExtra(tipo: TipoExtra, env: Env = process.env): string {
  if (tipo === "SELO") return "vale enquanto seu cadastro estiver ativo";
  return `${extraDuracaoDias(env)} dias`;
}

/** Condição Prisma "extra ativo AGORA" (vigente). Selo aprovado tem fim nulo (enquanto o cadastro ativo). */
function ativoAgoraWhere(agora: Date): Prisma.ExtraCompraWhereInput {
  return { estado: "ATIVO", inicio: { lte: agora }, OR: [{ fim: null }, { fim: { gt: agora } }] };
}
const PENDENTES = ["AGUARDANDO_CPF", "EMITINDO", "AGUARDANDO_PAGAMENTO"] as const;

export type SituacaoExtra = "nenhum" | "pendente" | "aguardando_operador" | "ativo" | "reembolso_pendente";

/** Situação atual de um extra para o profissional (para EXTRAS e o painel). `fim` quando ativo com prazo. */
export async function situacaoExtra(professionalId: string, tipo: TipoExtra, agora: Date = new Date()):
  Promise<{ situacao: SituacaoExtra; fim: Date | null }> {
  const ativo = await prisma.extraCompra.findFirst({
    where: { professionalId, tipo, ...ativoAgoraWhere(agora) }, orderBy: { fim: "desc" },
  });
  if (ativo) return { situacao: "ativo", fim: ativo.fim };
  if (tipo === "SELO") {
    const aguard = await prisma.extraCompra.count({ where: { professionalId, tipo, estado: "AGUARDANDO_OPERADOR" } });
    if (aguard) return { situacao: "aguardando_operador", fim: null };
    const reemb = await prisma.extraCompra.count({ where: { professionalId, tipo, estado: "REEMBOLSO_PENDENTE" } });
    if (reemb) return { situacao: "reembolso_pendente", fim: null };
  }
  const pend = await prisma.extraCompra.count({ where: { professionalId, tipo, estado: { in: [...PENDENTES] } } });
  if (pend) return { situacao: "pendente", fim: null };
  return { situacao: "nenhum", fim: null };
}

function textoSituacao(s: SituacaoExtra, fim: Date | null): string {
  switch (s) {
    case "ativo": return fim ? `ativo até ${fim.toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" })}` : "ativo";
    case "pendente": return "aguardando pagamento";
    case "aguardando_operador": return "pago — identidade em conferência";
    case "reembolso_pendente": return "não confirmado — reembolso em andamento";
    default: return "não ativo";
  }
}

/** Dados dos três extras para o painel do profissional (/pedreiro/editar). Sem PII. */
export async function extrasParaPainel(professionalId: string, env: Env = process.env):
  Promise<{ habilitado: boolean; itens: { tipo: TipoExtra; label: string; preco: string; efeito: string; duracao: string; situacaoTexto: string }[] }> {
  const itens = [];
  for (const tipo of TIPOS) {
    const { situacao, fim } = await situacaoExtra(professionalId, tipo);
    itens.push({
      tipo, label: labelExtra(tipo), preco: reaisDeCentavos(precoExtraCentavos(tipo, env)),
      efeito: efeitoExtra(tipo), duracao: duracaoExtra(tipo, env), situacaoTexto: textoSituacao(situacao, fim),
    });
  }
  return { habilitado: extrasHabilitados(env), itens };
}

// ---------------------------------------------------------------------------
// Comandos do profissional (WhatsApp)
// ---------------------------------------------------------------------------

/** EXTRAS: lista os três com preço, efeito, duração e estado atual. */
export async function listarExtrasTexto(professional: Professional): Promise<string> {
  const primeiroNome = professional.nome.split(" ")[0];
  if (!extrasHabilitados()) {
    return `${primeiroNome}, os extras (destaque, prioridade e selo) ainda não estão disponíveis por aqui. Nada foi cobrado.`;
  }
  const linhas = [`${primeiroNome}, estes são os extras opcionais do PedreirosBR (tudo por Pix avulso, sem renovação automática):`];
  for (const tipo of TIPOS) {
    const { situacao, fim } = await situacaoExtra(professional.id, tipo);
    linhas.push(`\n• ${labelExtra(tipo)} — ${reaisDeCentavos(precoExtraCentavos(tipo))} (${duracaoExtra(tipo)}): ${efeitoExtra(tipo)} Situação: ${textoSituacao(situacao, fim)}.`);
  }
  linhas.push("\nPara pedir, envie DESTAQUE, PRIORIDADE ou SELO. Nada é cobrado sem você confirmar.");
  return linhas.join("\n");
}

/**
 * DESTAQUE/PRIORIDADE/SELO: mostra preço, efeito, duração e pede confirmação com SIM. Registra a intenção
 * (ExtraCompra AGUARDANDO_CPF) sem emitir cobrança — nada é cobrado até o SIM. Idempotente: já havendo
 * pendente do mesmo tipo, repete o pedido de confirmação (ou o link, se já emitida).
 */
export async function pedirExtra(professional: Professional, tipo: TipoExtra): Promise<string> {
  const primeiroNome = professional.nome.split(" ")[0];
  if (!extrasHabilitados()) {
    return `${primeiroNome}, este extra ainda não está disponível por aqui. Nada foi cobrado.`;
  }
  const preco = reaisDeCentavos(precoExtraCentavos(tipo));
  // Travas por tipo.
  if (tipo === "DESTAQUE") {
    if (!professional.perfilPublicoOptIn || !professional.slug) {
      return `${primeiroNome}, o destaque só aparece com o seu perfil publicado. Monte seu perfil (envie PERFIL) e publique (PUBLICAR PERFIL); depois é só enviar DESTAQUE. Nada foi cobrado.`;
    }
    const cheia = await cidadeComDestaqueCheia(professional.territorySlug, professional.id);
    if (cheia) {
      return `${primeiroNome}, a sua cidade já está com o número máximo de destaques no momento. Tente de novo mais tarde; nada foi cobrado.`;
    }
  }
  if (tipo === "SELO") {
    const { situacao } = await situacaoExtra(professional.id, "SELO");
    if (situacao === "ativo") return `${primeiroNome}, você já tem o selo “Identidade conferida”. Nada foi cobrado.`;
    if (situacao === "aguardando_operador") return `${primeiroNome}, seu selo já foi pago e está em conferência. Avisamos por aqui quando concluirmos. Nada foi cobrado agora.`;
  }
  // Pendente do mesmo tipo: reaproveita (idempotente).
  const pendente = await prisma.extraCompra.findFirst({ where: { professionalId: professional.id, tipo, estado: { in: [...PENDENTES] } }, orderBy: { createdAt: "desc" } });
  if (pendente) {
    if (pendente.estado === "AGUARDANDO_PAGAMENTO" && pendente.link) {
      return `${primeiroNome}, sua cobrança de ${labelExtra(tipo)} (${preco}, Pix) já está emitida: ${pendente.link}\n\nAssim que o pagamento for confirmado, eu ativo. A cobrança vale por 24 h.`;
    }
    return mensagemConfirmacao(primeiroNome, tipo);
  }
  try {
    await prisma.extraCompra.create({ data: {
      professionalId: professional.id, tipo, valorCentavos: precoExtraCentavos(tipo), estado: "AGUARDANDO_CPF",
      ...(tipo === "SELO" ? { codigo: randomBytes(6).toString("hex") } : {}),
    } });
  } catch (error) {
    // Corrida no índice parcial único (uma pendente por tipo): já há uma intenção — segue com a confirmação.
    if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2002") throw error;
    return mensagemConfirmacao(primeiroNome, tipo);
  }
  await registrarEventoNegocio({ tipo: "extra_oferecido", territorySlug: professional.territorySlug, professionalId: professional.id, dados: { extra: tipo.toLowerCase() } });
  return mensagemConfirmacao(primeiroNome, tipo);
}

function mensagemConfirmacao(primeiroNome: string, tipo: TipoExtra): string {
  return `${primeiroNome}, ${labelExtra(tipo)} custa ${reaisDeCentavos(precoExtraCentavos(tipo))} (${duracaoExtra(tipo)}): ${efeitoExtra(tipo)} ` +
    `É pagamento único por Pix, sem renovação automática. Responda SIM para confirmar; se faltar seu CPF/CNPJ, eu peço, e mando o link de pagamento. Para desistir, é só ignorar.`;
}

/**
 * SIM: confirma uma intenção de extra pendente (AGUARDANDO_CPF). Emite o Pix (ou pede o CPF se faltar).
 * Devolve null quando não há extra aguardando confirmação (a mensagem segue o fluxo normal).
 */
export async function confirmarExtraPendente(professional: Professional): Promise<string | null> {
  const compra = await prisma.extraCompra.findFirst({ where: { professionalId: professional.id, estado: "AGUARDANDO_CPF" }, orderBy: { createdAt: "desc" } });
  if (!compra) return null;
  return emitirOuPedirCpf(professional, compra.id, compra.tipo as TipoExtra);
}

/**
 * CPF/CNPJ numérico quando há um extra aguardando o documento (AGUARDANDO_CPF). Valida, grava e emite.
 * Devolve null quando não há extra pendente de CPF (a mensagem segue o fluxo normal).
 */
export async function tratarCpfExtra(professional: Professional, soNumeros: string): Promise<string | null> {
  const compra = await prisma.extraCompra.findFirst({ where: { professionalId: professional.id, estado: "AGUARDANDO_CPF" }, orderBy: { createdAt: "desc" } });
  if (!compra) return null;
  const primeiroNome = professional.nome.split(" ")[0];
  if (!cpfCnpjValido(soNumeros)) {
    return "Esse número não confere como CPF ou CNPJ. Confira e envie de novo, só os dígitos. Nada foi cobrado.";
  }
  await prisma.professional.update({ where: { id: professional.id }, data: { cpf: soNumeros } });
  return emitirOuPedirCpf({ ...professional, cpf: soNumeros }, compra.id, compra.tipo as TipoExtra, primeiroNome);
}

async function emitirOuPedirCpf(professional: Professional, extraId: string, tipo: TipoExtra, nome?: string): Promise<string> {
  const primeiroNome = nome ?? professional.nome.split(" ")[0];
  if (!extrasHabilitados()) return `${primeiroNome}, este extra ainda não está disponível por aqui. Nada foi cobrado.`;
  const preco = reaisDeCentavos(precoExtraCentavos(tipo));
  if (!professional.cpf) {
    return `${primeiroNome}, para emitir a cobrança de ${labelExtra(tipo)} (${preco}, Pix), envie seu CPF ou CNPJ, só os números. Nada foi cobrado ainda.`;
  }
  const cobranca = await gerarCobrancaExtra(extraId);
  if (cobranca.ok && cobranca.link) {
    await registrarEventoNegocio({ tipo: "extra_emitido", territorySlug: professional.territorySlug, professionalId: professional.id, valorCentavos: precoExtraCentavos(tipo), dados: { extra: tipo.toLowerCase() } });
    return `Combinado, ${primeiroNome}! Para ativar ${labelExtra(tipo)} (${preco}, Pix), pague aqui: ${cobranca.link}\n\nAssim que o pagamento for confirmado, eu ativo e aviso por aqui. A cobrança vale por 24 h, sem renovação automática. 🧱`;
  }
  if (cobranca.motivo === "cpf_ausente") {
    return `${primeiroNome}, envie seu CPF ou CNPJ, só os números, para eu emitir a cobrança de ${labelExtra(tipo)} (${preco}). Nada foi cobrado ainda.`;
  }
  if (cobranca.motivo === "cobranca_desabilitada") {
    return `${primeiroNome}, este extra ficou indisponível no momento. Nada foi cobrado.`;
  }
  return `Recebido, ${primeiroNome}. Sua solicitação de ${labelExtra(tipo)} precisa de conferência antes de continuar. Não é necessário repetir; esta mensagem não confirma cobrança nem pagamento.`;
}

/** A cidade já tem o máximo de destaques (ativos ou pendentes), excluindo o próprio profissional? */
async function cidadeComDestaqueCheia(territorySlug: string, professionalId: string, agora: Date = new Date()): Promise<boolean> {
  const rows = await prisma.extraCompra.findMany({
    where: { tipo: "DESTAQUE", professional: { territorySlug }, professionalId: { not: professionalId },
      OR: [ativoAgoraWhere(agora), { estado: { in: [...PENDENTES] } }] },
    select: { professionalId: true },
  });
  const distintos = new Set(rows.map(r => r.professionalId));
  return distintos.size >= extraDestaqueMaxCidade();
}

// ---------------------------------------------------------------------------
// Ativação (webhook de pagamento) / aprovação do selo / expiração (worker)
// ---------------------------------------------------------------------------

/** Enfileira uma mensagem ao profissional SÓ se a janela de 24 h estiver aberta (fase 19: sem template). */
async function avisarSeJanela(tx: Prisma.TransactionClient, whatsapp: string, key: string, text: string): Promise<void> {
  if (!(await janelaAberta(tx, paraFormatoInternacional(whatsapp)))) return;
  await tx.outboundMessage.createMany({ skipDuplicates: true, data: [{ key, recipient: whatsapp, kind: "TEXT", payload: { text } }] });
}

/**
 * Pagamento de extra confirmado (webhook com vínculo ESTRITO já conferido). Ativa o extra uma vez.
 * DESTAQUE/PRIORIDADE: vira ATIVO por EXTRA_DURACAO_DIAS; comprar de novo um ativo estende a partir do fim
 * atual (não sobrepõe). SELO: vai para a fila do operador (AGUARDANDO_OPERADOR). Idempotente.
 */
export async function ativarPagamentoExtra(extraId: string): Promise<void> {
  await prisma.$transaction(async tx => {
    const e = await tx.extraCompra.findUnique({ where: { id: extraId }, include: { professional: true } });
    if (!e) return;
    if (["ATIVO", "AGUARDANDO_OPERADOR", "REEMBOLSO_PENDENTE", "RECUSADO", "EXPIRADO"].includes(e.estado)) return; // já resolvido
    if (e.estado !== "AGUARDANDO_PAGAMENTO") { await tx.extraCompra.update({ where: { id: extraId }, data: { estado: "REVIEW" } }); return; }
    const agora = new Date();
    const tipo = e.tipo as TipoExtra;
    if (tipo === "SELO") {
      await tx.extraCompra.update({ where: { id: extraId }, data: {
        estado: "AGUARDANDO_OPERADOR", pagoEm: agora, codigo: e.codigo ?? randomBytes(6).toString("hex"),
      } });
      await enfileirarFilaSelo(tx, e.professional, extraId);
      await avisarSeJanela(tx, e.professional.whatsapp, `extra-selo-pago:${extraId}`,
        `Recebemos seu pagamento do selo “Identidade conferida”. Vamos conferir sua identidade por aqui e avisar quando concluir. Isso confere nome e CPF/CNPJ — não é garantia de qualidade do serviço.`);
    } else {
      // Estende a partir do maior fim ATIVO no futuro (não sobrepõe); senão começa agora.
      const vigente = await tx.extraCompra.findFirst({
        where: { professionalId: e.professionalId, tipo, estado: "ATIVO", fim: { gt: agora } }, orderBy: { fim: "desc" }, select: { fim: true },
      });
      const inicio = vigente?.fim && vigente.fim > agora ? vigente.fim : agora;
      const fim = new Date(inicio.getTime() + extraDuracaoDias() * 86400000);
      await tx.extraCompra.update({ where: { id: extraId }, data: { estado: "ATIVO", pagoEm: agora, inicio, fim } });
      const quando = inicio > agora ? ` Como você já tinha um ativo, o novo período começa em ${inicio.toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" })}.` : "";
      await avisarSeJanela(tx, e.professional.whatsapp, `extra-ativo:${extraId}`,
        `Pronto! ${labelExtra(tipo)} está ativo até ${fim.toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" })}.${quando} Sem renovação automática.`);
    }
    await registrarEventoNegocio({ tipo: "extra_pago", territorySlug: e.professional.territorySlug, professionalId: e.professionalId, valorCentavos: e.valorCentavos, dados: { extra: tipo.toLowerCase() } });
  });
}

/** Estorno/chargeback de um extra pago: desativa e registra. Idempotente. */
export async function desativarExtraPorEstorno(extraId: string): Promise<void> {
  await prisma.extraCompra.updateMany({
    where: { id: extraId, estado: { in: ["ATIVO", "AGUARDANDO_OPERADOR", "PAGO"] } },
    data: { estado: "CANCELADO", fim: new Date() },
  });
}

/** Fila do selo para o operador (nome, cidade, documento mascarado, link wa.me + código). Sem telefone em claro extra. */
async function enfileirarFilaSelo(tx: Prisma.TransactionClient, prof: Professional, extraId: string): Promise<void> {
  const operador = normalizarWhatsApp(process.env.OWNER_ALERT_WHATSAPP);
  if (!operador) return;
  const compra = await tx.extraCompra.findUnique({ where: { id: extraId }, select: { codigo: true } });
  const cidade = getCidade(prof.territorySlug);
  const cidadeLabel = cidade ? `${cidade.nome}/${cidade.uf}` : prof.territorySlug;
  const doc = mascararDocumento(prof.cpf);
  const wa = linkWaMeProfissional(prof.whatsapp);
  await tx.outboundMessage.createMany({ skipDuplicates: true, data: [{
    key: `extra-selo-op:${extraId}`, recipient: operador, kind: "TEXT",
    payload: { text: `PedreirosBR — operador: selo de identidade pago. ${prof.nome} · ${cidadeLabel} · doc ${doc}. Confira pela conversa: ${wa}\nAprovar: APROVAR SELO ${compra?.codigo ?? ""} · Recusar: RECUSAR SELO ${compra?.codigo ?? ""}` },
  }] });
}

/** Aprova o selo (operador): ATIVO enquanto o cadastro estiver ativo (fim nulo). Idempotente pelo estado. */
export async function aprovarSelo(codigo: string): Promise<{ ok: boolean; jaAtivo?: boolean }> {
  return prisma.$transaction(async tx => {
    const e = await tx.extraCompra.findUnique({ where: { codigo }, include: { professional: true } });
    if (!e || e.tipo !== "SELO") return { ok: false };
    if (e.estado === "ATIVO") return { ok: true, jaAtivo: true };
    if (e.estado !== "AGUARDANDO_OPERADOR") return { ok: false };
    await tx.extraCompra.update({ where: { id: e.id }, data: { estado: "ATIVO", inicio: new Date(), fim: null } });
    await registrarEventoNegocio({ tipo: "selo_aprovado", territorySlug: e.professional.territorySlug, professionalId: e.professionalId, dados: { extra: "selo" } });
    await avisarSeJanela(tx, e.professional.whatsapp, `extra-selo-ok:${e.id}`,
      `Pronto! Conferimos sua identidade e seu perfil agora mostra o selo “Identidade conferida pelo PedreirosBR”. Isso confere nome e CPF/CNPJ — não é garantia de qualidade do serviço.`);
    return { ok: true };
  });
}

/** Recusa o selo (operador): REEMBOLSO_PENDENTE (o dono estorna manualmente). Avisa o profissional. */
export async function recusarSelo(codigo: string): Promise<{ ok: boolean }> {
  return prisma.$transaction(async tx => {
    const e = await tx.extraCompra.findUnique({ where: { codigo }, include: { professional: true } });
    if (!e || e.tipo !== "SELO" || e.estado !== "AGUARDANDO_OPERADOR") return { ok: false };
    await tx.extraCompra.update({ where: { id: e.id }, data: { estado: "REEMBOLSO_PENDENTE" } });
    await registrarEventoNegocio({ tipo: "selo_recusado", territorySlug: e.professional.territorySlug, professionalId: e.professionalId, dados: { extra: "selo" } });
    await avisarSeJanela(tx, e.professional.whatsapp, `extra-selo-no:${e.id}`,
      `Não conseguimos confirmar sua identidade pela conversa, então não vamos ativar o selo. Vamos providenciar o reembolso do valor pago; em dúvida, fale em contato@jeafex.com.br.`);
    return { ok: true };
  });
}

/**
 * Worker: expira extras vencidos (DESTAQUE/PRIORIDADE com fim no passado) e cancela cobranças de extra não
 * pagas em 24 h (como a cobrança por contato). Devolve quantos extras expiraram.
 */
export async function expirarExtras(agora: Date = new Date()): Promise<number> {
  // 1) Vencidos: ATIVO com fim no passado → EXPIRADO (avisa no fim do prazo só se a janela estiver aberta).
  const vencidos = await prisma.extraCompra.findMany({ where: { estado: "ATIVO", fim: { not: null, lt: agora } }, include: { professional: true }, take: 200 });
  let expirados = 0;
  for (const e of vencidos) {
    const r = await prisma.extraCompra.updateMany({ where: { id: e.id, estado: "ATIVO" }, data: { estado: "EXPIRADO" } });
    if (!r.count) continue;
    expirados++;
    await registrarEventoNegocio({ tipo: "extra_expirado", territorySlug: e.professional.territorySlug, professionalId: e.professionalId, dados: { extra: e.tipo.toLowerCase() } });
    // Só avisa se não houver outro extra do mesmo tipo ainda vigente (extensão).
    const aindaAtivo = await prisma.extraCompra.count({ where: { professionalId: e.professionalId, tipo: e.tipo, ...ativoAgoraWhere(agora) } });
    if (!aindaAtivo && await janelaAberta(prisma, paraFormatoInternacional(e.professional.whatsapp))) {
      await prisma.outboundMessage.createMany({ skipDuplicates: true, data: [{
        key: `extra-fim:${e.id}`, recipient: e.professional.whatsapp, kind: "TEXT",
        payload: { text: `Seu ${labelExtra(e.tipo as TipoExtra)} terminou (sem renovação automática). Para renovar quando quiser, envie ${e.tipo}.` },
      }] });
    }
  }
  // 2) Cobranças não pagas em 24 h: cancela no Asaas e encerra a compra. Também limpa intenções antigas
  //    (AGUARDANDO_CPF) nunca confirmadas, para não ficarem presas pelo índice de pendente única.
  const limite = new Date(agora.getTime() - 86400000);
  const velhas = await prisma.extraCompra.findMany({ where: { estado: { in: [...PENDENTES] }, createdAt: { lt: limite } }, take: 200 });
  for (const e of velhas) {
    if (e.paymentId) { if (!(await cancelarCobrancaExtra(e.id))) continue; }
    await prisma.extraCompra.updateMany({ where: { id: e.id, estado: { in: [...PENDENTES] } }, data: { estado: "CANCELADO" } });
  }
  return expirados;
}

// ---------------------------------------------------------------------------
// Consultas para o perfil público / cidade / roteamento / painel do operador
// ---------------------------------------------------------------------------

/** Profissionais com DESTAQUE ativo agora numa cidade (ids distintos). Para ordenar a página da cidade. */
export async function destaquesAtivosDaCidade(territorySlug: string, agora: Date = new Date()): Promise<Set<string>> {
  const rows = await prisma.extraCompra.findMany({ where: { tipo: "DESTAQUE", professional: { territorySlug }, ...ativoAgoraWhere(agora) }, select: { professionalId: true } });
  return new Set(rows.map(r => r.professionalId));
}

/** Data de aprovação do SELO ativo por profissional (id → inicio). Para "Identidade conferida em <mês/ano>". */
export async function selosAtivos(professionalIds: string[], agora: Date = new Date()): Promise<Map<string, Date>> {
  if (!professionalIds.length) return new Map();
  const rows = await prisma.extraCompra.findMany({ where: { tipo: "SELO", professionalId: { in: professionalIds }, estado: "ATIVO", inicio: { lte: agora } }, select: { professionalId: true, inicio: true } });
  const m = new Map<string, Date>();
  for (const r of rows) if (r.inicio) m.set(r.professionalId, r.inicio);
  return m;
}

/** Um profissional tem PRIORIDADE no raio ativa agora? (usado na distribuição). */
export async function temPrioridadeAtiva(db: Db, professionalId: string, agora: Date = new Date()): Promise<boolean> {
  const c = await db.extraCompra.count({ where: { professionalId, tipo: "PRIORIDADE", ...ativoAgoraWhere(agora) } });
  return c > 0;
}

/** Ids com PRIORIDADE ativa agora dentre um conjunto (um só SELECT para a distribuição). */
export async function prioridadesAtivas(db: Db, professionalIds: string[], agora: Date = new Date()): Promise<Set<string>> {
  if (!professionalIds.length) return new Set();
  const rows = await db.extraCompra.findMany({ where: { professionalId: { in: professionalIds }, tipo: "PRIORIDADE", ...ativoAgoraWhere(agora) }, select: { professionalId: true } });
  return new Set(rows.map(r => r.professionalId));
}

// ---------------------------------------------------------------------------
// Comandos do OPERADOR (aprovar/recusar selo pela conversa), no estilo da moderação de fotos
// ---------------------------------------------------------------------------

function ehOperador(de: string): boolean {
  const operador = normalizarWhatsApp(process.env.OWNER_ALERT_WHATSAPP);
  return !!operador && normalizarWhatsApp(de) === operador;
}

/** Lê APROVAR SELO <codigo> / RECUSAR SELO <codigo> (código curto da fila do selo). */
export function lerComandoSelo(texto: string): { acao: "aprovar" | "recusar"; codigo: string } | null {
  const t = texto.normalize("NFD").replace(/\p{M}/gu, "").trim().toLowerCase();
  const m = /^(aprovar|recusar)\s+selo\b[\s:.\-]*([a-z0-9]{4,32})\s*$/.exec(t);
  if (!m) return null;
  return { acao: m[1] === "aprovar" ? "aprovar" : "recusar", codigo: m[2] };
}

/** Trata APROVAR/RECUSAR SELO do operador (OWNER_ALERT_WHATSAPP). Devolve true se tratou. */
export async function tratarComandoSeloOperador(de: string, texto: string, responder: (para: string, texto: string) => Promise<void>): Promise<boolean> {
  if (!ehOperador(de)) return false;
  const c = lerComandoSelo(texto);
  if (!c) return false;
  let resposta: string;
  if (c.acao === "aprovar") {
    const r = await aprovarSelo(c.codigo);
    resposta = !r.ok ? `Não encontrei um selo em conferência com o código ${c.codigo}.`
      : r.jaAtivo ? `O selo ${c.codigo} já estava aprovado.` : `Pronto: selo ${c.codigo} aprovado e publicado no perfil.`;
  } else {
    const r = await recusarSelo(c.codigo);
    resposta = r.ok ? `Pronto: selo ${c.codigo} recusado. A compra ficou como reembolso pendente para estorno manual pelo Asaas.`
      : `Não encontrei um selo em conferência com o código ${c.codigo}.`;
  }
  try { await responder(de, resposta); } catch { console.error("[extras] resposta do selo não enviada"); }
  return true;
}

export interface ExtrasOperador {
  filaSelo: { codigo: string; nome: string; cidade: string; doc: string; wa: string }[];
  ativos: { label: string; nome: string; cidade: string; fim: string | null }[];
  pendencias: { codigo: string | null; label: string; nome: string; cidade: string; estado: string }[];
  receitaMesCentavos: number;
}

/** Dados dos extras para o painel do operador (fase 19): fila do selo, ativos, pendências, receita do mês. */
export async function extrasOperador(agora: Date = new Date()): Promise<ExtrasOperador> {
  const label = (slug: string) => { const c = getCidade(slug); return c ? `${c.nome}/${c.uf}` : slug; };
  const inicioMes = new Date(Date.UTC(agora.getUTCFullYear(), agora.getUTCMonth(), 1));
  const [fila, ativos, pendencias, receita] = await Promise.all([
    prisma.extraCompra.findMany({ where: { tipo: "SELO", estado: "AGUARDANDO_OPERADOR" }, include: { professional: true }, orderBy: { updatedAt: "asc" }, take: 50 }),
    prisma.extraCompra.findMany({ where: ativoAgoraWhere(agora), include: { professional: true }, orderBy: { fim: "asc" }, take: 100 }),
    prisma.extraCompra.findMany({ where: { estado: { in: ["REEMBOLSO_PENDENTE", "REVIEW"] } }, include: { professional: true }, orderBy: { updatedAt: "asc" }, take: 50 }),
    prisma.extraCompra.aggregate({ _sum: { valorCentavos: true }, where: { pagoEm: { gte: inicioMes }, estado: { notIn: ["CANCELADO"] } } }),
  ]);
  return {
    filaSelo: fila.map(e => ({ codigo: e.codigo ?? "", nome: e.professional.nome, cidade: label(e.professional.territorySlug), doc: mascararDocumento(e.professional.cpf), wa: linkWaMeProfissional(e.professional.whatsapp) })),
    ativos: ativos.map(e => ({ label: labelExtra(e.tipo as TipoExtra), nome: e.professional.nome, cidade: label(e.professional.territorySlug), fim: e.fim ? e.fim.toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" }) : null })),
    pendencias: pendencias.map(e => ({ codigo: e.codigo, label: labelExtra(e.tipo as TipoExtra), nome: e.professional.nome, cidade: label(e.professional.territorySlug), estado: e.estado })),
    receitaMesCentavos: receita._sum.valorCentavos ?? 0,
  };
}

export function mascararDocumento(doc: string | null | undefined): string {
  const d = (doc ?? "").replace(/\D/g, "");
  if (d.length < 5) return "—";
  return `${d.slice(0, 3)}${"•".repeat(d.length - 5)}${d.slice(-2)}`;
}

function linkWaMeProfissional(whatsapp: string): string {
  const d = whatsapp.replace(/\D/g, "");
  return `https://wa.me/55${d}`;
}
