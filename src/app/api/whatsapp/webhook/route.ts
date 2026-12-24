import { NextRequest, NextResponse } from "next/server";
import { prisma } from "../../../../lib/db";
import { enviarMensagemTexto as enviarTexto } from "../../../../lib/whatsapp";
import { gerarCobrancaTerritorio, valorAssinatura, cobrancaAutomaticaHabilitada, cancelarAssinatura, diasReservaSemPagamento } from "../../../../lib/asaas";
import { cpfCnpjValido } from "../../../../lib/documento";
import { JANELA_ENTREGA_DIAS, contarPedidosAguardando, recontarLeadsTerritorio } from "../../../../lib/pedidos";
import { avaliarDemandaCidade, CANCELAMENTO_ENCERRA_RESERVA, reservaDispensaPortao, reservaViva } from "../../../../lib/demanda";
import { ehComandoCancelamento, ehComandoPararPedidos, ehComandoReceberPedidos, ehComandoQueroEste, ehComandoNaoQuero, ehComandoAssinar, ehComandoConfirmarAssinatura, ehComandoMeusPedidos, ehComandoPainel, ehComandoMeuLink, ehComandoOrcamento, ehComandoClienteNaoRespondeu, lerIndicadoPor, ehComandoExtras, lerComandoExtra, ehComandoSimExtra } from "../../../../lib/comandos-whatsapp";
import { listarExtrasTexto, pedirExtra, confirmarExtraPendente, tratarCpfExtra, tratarComandoSeloOperador, numeroComSeloEmConferencia } from "../../../../lib/extras";
import { registrarCredito72h, definirIndicador } from "../../../../lib/creditos";
import { perfilPublicoHabilitado } from "../../../../lib/perfil-publico/config";
import { criarLinkEdicao } from "../../../../lib/perfil-publico/sessao";
import { mensagemMeuLink } from "../../../../lib/perfil-publico/anuncio";
import { registrarEventoNegocio } from "../../../../lib/metricas/eventos";
import { criarLinkPainel, ehOperadorDono } from "../../../../lib/metricas/painel-sessao";
import { interpretarRespostaFechamento, registrarRespostaFechamento } from "../../../../lib/metricas/fechamento";
import { descricaoPropostaPedreiro, ofertaVagaCidadeHabilitada } from "../../../../lib/proposta";
import { carregarDisjuntor } from "../../../../lib/disjuntor";
import { aceitarOfertaPaga, recusarOfertaPaga, assinarModeloNovo, confirmarAssinaturaModeloNovo, resumoMeusPedidos, tratarCpfModeloNovo } from "../../../../lib/modelo-novo";
import { registrarEntrada } from "../../../../lib/contato-whatsapp";
import { getCidade } from "../../../../lib/data/cidades";
import { assinaturaMetaValida, lerCorpoLimitado, segredoIgual } from "../../../../lib/webhook-security";
import { processarUmaVez } from "../../../../lib/webhook-receipt";
import { mensagensDoNumero, entradasDoNumero, mensagensRecrutamento, type MensagemMeta, type EntradaMeta, type MensagemRecrutamento } from "../../../../lib/whatsapp-payload";
import { numerosOficiais, numerosRecrutamento, segredosDoApp } from "../../../../lib/whatsapp-transicao";
import { processarRespostaRecrutamento, registrarStatusRecrutamento } from "../../../../lib/captacao/recrutamento";
import { confirmarWhatsApp } from "../../../../lib/verification";
import { processarOutbox, registrarEntregas } from "../../../../lib/outbox";
import { canonicoWhatsApp, CONSENT_VERSION_PROFISSIONAL } from "../../../../lib/public-request";
import { tratarComandoPerfil, tratarFotoRecebida, tratarAudioRecebido } from "../../../../lib/perfil-publico/comandos";
import { tratarRespostaEscopo, tratarFotoEscopo, interromperEscopo } from "../../../../lib/escopo";
import { tratarComandoModeracaoFoto } from "../../../../lib/perfil-publico/moderacao";
import { tratarComandoCaptacao } from "../../../../lib/captacao/moderacao";
import { responderFallbackNominal } from "../../../../lib/modelo-novo";
import type { MidiaImagem, MidiaAudio } from "../../../../lib/whatsapp-payload";
import { createHash } from "node:crypto";

export const runtime = "nodejs";

async function enviarMensagemTexto(para: string, texto: string) {
  const resultado = await enviarTexto(para, texto);
  if (!resultado.ok) throw new Error("resposta_whatsapp_falhou");
}

/**
 * Webhook da Meta WhatsApp Cloud API — recebe as respostas dos pedreiros.
 *
 * Fluxo da fase 2:
 *   cidade desperta → convite_territorio enviado → pedreiro responde "QUERO"
 *   → este webhook marca o profissional como "interessado" e confirma na hora
 *   (mensagem livre, dentro da janela de 24h aberta pela resposta dele).
 *   Cidade abaixo da demanda mínima (lib/demanda.ts): resposta honesta, nada é cobrado.
 *
 * Cancelamento: CANCELAR ASSINATURA (ou CANCELAR) do WhatsApp cadastrado cancela
 * em um passo; CONFIRMAR CANCELAMENTO segue aceito por compatibilidade.
 *
 * Setup na Meta: docs/WHATSAPP_META_SETUP.md §9 (Webhook)
 *   Callback URL: https://pedreirosbr.com.br/api/whatsapp/webhook
 *   Verify token: valor de WHATSAPP_VERIFY_TOKEN
 *   Campo assinado: messages
 */

/** GET — verificação do webhook (Meta chama uma vez no cadastro). */
export async function GET(req: NextRequest) {
  const p = req.nextUrl.searchParams;
  const modo = p.get("hub.mode");
  const token = p.get("hub.verify_token");
  const desafio = p.get("hub.challenge");

  if (modo === "subscribe" && segredoIgual(token, process.env.WHATSAPP_VERIFY_TOKEN) && desafio) {
    return new NextResponse(desafio, { status: 200, headers: { "Content-Type": "text/plain" } });
  }
  return NextResponse.json({ ok: false }, { status: 403 });
}

/** POST — autenticar bytes originais antes de interpretar ou alterar qualquer estado. */
export async function POST(req: NextRequest) {
  // Normalmente uma chave e um ID; durante a migração entre apps da Meta, também os de transição.
  const segredos = segredosDoApp();
  const oficiais = numerosOficiais();
  if (!segredos.length || !oficiais.length) return NextResponse.json({ ok: false }, { status: 503 });
  let raw: Buffer;
  try {
    raw = await lerCorpoLimitado(req);
  } catch {
    return NextResponse.json({ ok: false }, { status: 413 });
  }
  const assinatura = req.headers.get("x-hub-signature-256");
  if (!segredos.some((segredo) => assinaturaMetaValida(raw, assinatura, segredo))) {
    return NextResponse.json({ ok: false }, { status: 403 });
  }
  // Número de recrutamento (fase 17): número SEPARADO na mesma WABA. Ausente/igual ao oficial → vazio
  // (fluxo de recrutamento desligado). A assinatura (WHATSAPP_APP_SECRET) já validou os bytes para ambos.
  const recrutamento = numerosRecrutamento();
  let mensagens: MensagemMeta[];
  let entradas: EntradaMeta[];
  let mensagensRecrut: MensagemRecrutamento[] = [];
  try {
    const parsed = JSON.parse(raw.toString("utf8"));
    mensagens = mensagensDoNumero(parsed, oficiais);
    entradas = entradasDoNumero(parsed, oficiais);
    // Mensagens do número de recrutamento: fluxo ISOLADO (não passa pelos comandos do oficial).
    if (recrutamento.length) mensagensRecrut = mensagensRecrutamento(parsed, recrutamento);
  } catch {
    return NextResponse.json({ ok: false }, { status: 400 });
  }
  try {
    // Disjuntor da cobrança (fase 6): recarrega o estado antes de processar comandos que podem emitir
    // cobrança (QUERO ESTE / ASSINAR / CPF), para o cache refletir um toggle recente mesmo após restart.
    await carregarDisjuntor(prisma);
    const parsedStatuses = JSON.parse(raw.toString("utf8"));
    await registrarEntregas(parsedStatuses);
    // Callbacks de status do número de RECRUTAMENTO (falha → job em REVIEW, sem retentar). Isolado do oficial.
    await registrarStatusRecrutamento(parsedStatuses);
    // Janela de 24h: registramos a entrada de QUALQUER mensagem recebida (texto, imagem, áudio…),
    // só número e instante, nunca o conteúdo. Usamos o timestamp da Meta; sem timestamp válido não
    // atualizamos (não reabrimos a janela com o relógio de processamento). registrarEntrada só avança.
    // Gravamos sob a forma canônica internacional (55 + DDD + 9 + número) — a mesma chave usada na
    // consulta da janela (outbox) — para a Meta entregar com ou sem o nono dígito dar no mesmo registro.
    for (const e of entradas) if (e.timestamp) await registrarEntrada(prisma, `55${canonicoWhatsApp(e.from.slice(2))}`, new Date(e.timestamp * 1000));
    // A janela de 24h já foi registrada acima (entradas, com o timestamp da Meta). Aqui só processamos
    // as respostas: comandos em texto e, na fase 2, imagem de foto (media id) tratada por processarResposta.
    for (const m of mensagens) {
      await processarUmaVez("whatsapp", m.id, () => processarResposta(m.from, m.text.body, m.type === "image" ? m.image : undefined, m.id, m.timestamp, m.type === "audio" ? m.audio : undefined));
    }
    // Fluxo de recrutamento (número separado): ISOLADO — nunca executa os comandos do número oficial.
    for (const m of mensagensRecrut) {
      await processarUmaVez("whatsapp-recrut", m.id, () => processarRespostaRecrutamento(m.from, m.texto, new Date(), m.id));
    }
    await processarOutbox();
  } catch {
    console.error("[webhook/whatsapp] processamento pendente; retry permitido");
    return NextResponse.json({ ok: false }, { status: 503 });
  }
  return NextResponse.json({ ok: true });
}

const RECUSA = /^(sair|parar|n[aã]o|n[aã]o quero)[\s!.]*$/;

/** No máximo uma orientação automática por remetente e por assunto a cada hora, mesmo com reenvios concorrentes. */
async function orientarUmaVezPorHora(de: string, assunto: string, texto: string) {
  const chave = createHash("sha256").update(`${de}:${Math.floor(Date.now() / 3600000)}`).digest("hex");
  await prisma.outboundMessage.createMany({ skipDuplicates: true, data: [{
    key: `${assunto}:${chave}`, recipient: de, kind: "TEXT", payload: { text: texto },
  }] });
}

/**
 * Quem escreve e não é profissional cadastrado é, em regra, um cliente que confirmou
 * um pedido. A mensagem não fica sem resposta: SAIR retira a autorização de repasse
 * dos pedidos que ainda aguardam; qualquer outro texto recebe o canal de atendimento.
 * O conteúdo recebido não é registrado.
 */
/**
 * Revoga os pedidos de cliente que este número autorizou e ainda aguardam repasse. Vale para
 * qualquer remetente — inclusive quem também é profissional cadastrado — para que o papel de
 * cliente nunca fique preso ao cadastro profissional. Devolve quantos pedidos foram revogados.
 */
async function revogarPedidosDoCliente(zap: string): Promise<number> {
  const where = {
    whatsapp: zap, consentAt: { not: null }, distribuido: false,
    deliveryState: { in: ["WAITING_PROFESSIONAL", "QUEUED"] },
  };
  const cidades = await prisma.lead.findMany({ where, distinct: ["territorySlug"], select: { territorySlug: true } });
  const retirados = await prisma.lead.updateMany({
    where,
    data: { consentAt: null, descricao: null, deliveryState: "REVOKED" },
  });
  // Pedido revogado deixa de contar: o contador da cidade é refeito a partir da tabela.
  for (const c of cidades) await recontarLeadsTerritorio(prisma, c.territorySlug);
  return retirados.count;
}

async function responderCliente(de: string, zap: string, normalizado: string, texto: string, mensagemId?: string) {
  // SAIR/PARAR/APAGAR do cliente valem em qualquer passo: revogam o pedido aguardando E interrompem o
  // escopo (fase 11), apagando as fotos já enviadas.
  if (/^(sair|parar|apagar)[\s!.]*$/.test(normalizado)) {
    const retirados = await revogarPedidosDoCliente(zap);
    await interromperEscopo(zap);
    await orientarUmaVezPorHora(de, "client-optout", retirados
      ? "Pronto: retiramos a autorização e encerramos as perguntas. Vamos bloquear os envios que ainda não começaram. Para excluir seus dados, escreva para contato@jeafex.com.br."
      : "Não há pedido seu aguardando repasse a profissionais, e este número não envia mensagens promocionais. Para excluir seus dados, escreva para contato@jeafex.com.br.");
    return;
  }
  // Resposta a uma pergunta do escopo do cliente (fase 11), se houver um escopo ativo deste número.
  if (await tratarRespostaEscopo(zap, texto, mensagemId)) return;
  await orientarUmaVezPorHora(de, "client-help",
    "Este número do PedreirosBR envia confirmações automáticas e não é acompanhado por atendentes. Atendimento: contato@jeafex.com.br. " +
    "Se você autorizou o contato de um profissional e quer cancelar, responda SAIR. Calculadoras: https://pedreirosbr.com.br");
}

type ProfissionalBasico = { id: string; verifiedAt: Date | null; status: string };

/** Liga recebePedidos (idempotente). true se acabou de ligar; false se já estava ligado. Grava versão/origem do aceite. */
async function ativarRecebePedidos(professionalId: string): Promise<boolean> {
  const r = await prisma.professional.updateMany({
    where: { id: professionalId, recebePedidos: false },
    data: { recebePedidos: true, recebePedidosEm: new Date(), recebePedidosVersao: CONSENT_VERSION_PROFISSIONAL, recebePedidosOrigem: "whatsapp" },
  });
  return r.count > 0;
}

/** Desliga recebePedidos (idempotente). true se acabou de desligar; false se já estava desligado. */
async function desativarRecebePedidos(professionalId: string): Promise<boolean> {
  const r = await prisma.professional.updateMany({
    where: { id: professionalId, recebePedidos: true },
    data: { recebePedidos: false, recebePedidosEm: null },
  });
  return r.count > 0;
}

/** Comando RECEBER PEDIDOS: opt-in explícito do modelo novo. Idempotente, com resposta clara. */
async function ligarRecebePedidos(de: string, profissional: ProfissionalBasico, cidadeLabel: string, primeiroNome: string) {
  if (!profissional.verifiedAt) {
    await enviarMensagemTexto(de, "Confirme seu cadastro pelo WhatsApp em pedreirosbr.com.br/para-pedreiros antes de receber contatos de clientes.");
    return;
  }
  const novo = await ativarRecebePedidos(profissional.id);
  await enviarMensagemTexto(de, novo
    ? `Pronto, ${primeiroNome}! Você ativou o recebimento de contatos de clientes de ${cidadeLabel}. ${descricaoPropostaPedreiro()} Para parar quando quiser, envie PARAR PEDIDOS. 🧱`
    : `${primeiroNome}, o recebimento de contatos de clientes de ${cidadeLabel} já estava ativado. Nada mudou. Para parar quando quiser, envie PARAR PEDIDOS.`);
}

/**
 * MEU LINK (fase 10): devolve o link pessoal /ir/[slug], um texto pronto e o cartão para o pedreiro
 * divulgar. Só com perfil público ligado, cadastro confirmado e perfil PUBLICADO (o link só existe no ar).
 * Registra um evento por uso (link_pedreiro_gerado), sem PII.
 */
async function responderMeuLink(
  de: string,
  prof: { id: string; nome: string; slug: string | null; territorySlug: string; verifiedAt: Date | null; perfilPublicoOptIn: boolean },
  primeiroNome: string,
) {
  if (!perfilPublicoHabilitado()) {
    await enviarMensagemTexto(de, `${primeiroNome}, o link pessoal está indisponível no momento.`);
    return;
  }
  if (!prof.verifiedAt) {
    await enviarMensagemTexto(de, "Confirme seu cadastro pelo WhatsApp em pedreirosbr.com.br/para-pedreiros antes de usar seu link pessoal.");
    return;
  }
  if (!prof.perfilPublicoOptIn || !prof.slug) {
    await enviarMensagemTexto(de, `${primeiroNome}, seu link pessoal fica pronto quando seu perfil estiver no ar. Monte seu perfil (envie PERFIL) e, quando gostar, envie PUBLICAR PERFIL. Depois é só pedir MEU LINK.`);
    return;
  }
  await enviarMensagemTexto(de, mensagemMeuLink(primeiroNome, prof.nome, prof.slug, prof.territorySlug));
  await registrarEventoNegocio({ tipo: "link_pedreiro_gerado", territorySlug: prof.territorySlug, professionalId: prof.id });
}

/**
 * ORCAMENTO (fase 10): devolve o link mágico da área logada, onde o pedreiro gera o orçamento em PDF
 * (mesmo link de EDITAR PERFIL, sessão de 2 h). Só com perfil público ligado e cadastro confirmado.
 */
async function responderOrcamento(de: string, prof: { id: string; whatsapp: string; verifiedAt: Date | null }, primeiroNome: string) {
  if (!perfilPublicoHabilitado()) {
    await enviarMensagemTexto(de, `${primeiroNome}, o gerador de orçamento está indisponível no momento.`);
    return;
  }
  if (!prof.verifiedAt) {
    await enviarMensagemTexto(de, "Confirme seu cadastro pelo WhatsApp em pedreirosbr.com.br/para-pedreiros antes de gerar orçamentos.");
    return;
  }
  const link = await criarLinkEdicao(prof.id, prof.whatsapp);
  await enviarMensagemTexto(de, [
    `${primeiroNome}, aqui está seu link para gerar orçamento em PDF pelo site:`,
    "",
    link,
    "",
    "Abra e toque em \"Gerar orçamento em PDF\". As quantidades e os materiais vêm das calculadoras; você digita a mão de obra e os valores. O link vale por 30 minutos e abre uma sessão de 2 horas. Não compartilhe.",
  ].join("\n"));
}

/**
 * INDICADO POR <slug> (fase 12): registra quem indicou este profissional, UMA vez, antes de ele publicar
 * o perfil. Quem indicou ganha os créditos de indicação quando ESTE profissional publicar. Nunca cobra.
 */
async function responderIndicadoPor(de: string, prof: { id: string; verifiedAt: Date | null }, slug: string, primeiroNome: string) {
  if (!prof.verifiedAt) {
    await enviarMensagemTexto(de, "Confirme seu cadastro pelo WhatsApp em pedreirosbr.com.br/para-pedreiros antes de registrar quem indicou você.");
    return;
  }
  const r = await definirIndicador(prof.id, slug);
  if (r.ok) {
    await enviarMensagemTexto(de, `Anotado, ${primeiroNome}! Registramos que ${slug} indicou você. Quando você PUBLICAR seu perfil, quem indicou ganha créditos. Monte seu perfil (envie PERFIL) e, quando gostar, envie PUBLICAR PERFIL.`);
    return;
  }
  const msg = r.motivo === "ja_tinha"
    ? `${primeiroNome}, você já tem uma indicação registrada; não dá para trocar. Nada mudou.`
    : r.motivo === "ja_publicado"
      ? `${primeiroNome}, seu perfil já está publicado, então não é mais possível registrar uma indicação. Nada mudou.`
      : r.motivo === "auto_indicacao"
        ? `${primeiroNome}, não dá para indicar a si mesmo. Nada mudou.`
        : `${primeiroNome}, não encontrei um profissional com esse link de indicação. Confira o código e tente de novo.`;
  await enviarMensagemTexto(de, msg);
}

/** Comando PARAR PEDIDOS: desliga o recebimento. Não cancela assinatura. Idempotente. */
async function desligarRecebePedidos(de: string, profissional: ProfissionalBasico, primeiroNome: string) {
  const parou = await desativarRecebePedidos(profissional.id);
  await enviarMensagemTexto(de, parou
    ? `Pronto, ${primeiroNome}: paramos de enviar contatos de clientes para você. Isso não cancela assinatura; para encerrar uma assinatura, envie CANCELAR ASSINATURA. Para voltar a receber, envie RECEBER PEDIDOS.`
    : `${primeiroNome}, você já não estava recebendo contatos de clientes. Nada mudou. Para voltar a receber, envie RECEBER PEDIDOS.`);
}

/**
 * Respostas do modelo novo (oferta de vaga por cidade desligada). Nunca cobra nem fala em "vaga"
 * ou "exclusivo": QUERO liga o recebimento e explica a proposta; SAIR/NÃO para o recebimento;
 * dúvida recebe orientação (no máximo uma por hora).
 */
async function responderModeloNovo(
  de: string, profissional: ProfissionalBasico, cidadeLabel: string, primeiroNome: string, normalizado: string, recusa: boolean,
) {
  if (recusa) {
    // Quem tem assinatura/cobrança não a encerra por SAIR; recebe o comando certo.
    if (["assinante", "inadimplente"].includes(profissional.status)) {
      await orientarUmaVezPorHora(de, "subscriber-help",
        "Para encerrar sua assinatura, envie CANCELAR ASSINATURA. Para parar de receber contatos de clientes, envie PARAR PEDIDOS. Nenhuma alteração foi feita agora.");
      return;
    }
    await desativarRecebePedidos(profissional.id);
    await enviarMensagemTexto(de,
      `Sem problema, ${primeiroNome}: paramos de enviar contatos de clientes. Seus dados continuam guardados. Quando quiser voltar, envie RECEBER PEDIDOS. 👷`);
    return;
  }
  if (/^quero[!.]*$/.test(normalizado)) {
    if (!profissional.verifiedAt) {
      await enviarMensagemTexto(de, "Confirme seu cadastro pelo WhatsApp em pedreirosbr.com.br/para-pedreiros antes de receber contatos de clientes.");
      return;
    }
    const novo = await ativarRecebePedidos(profissional.id);
    await enviarMensagemTexto(de,
      `${novo ? `Tudo certo, ${primeiroNome}! Você ativou` : `${primeiroNome}, você já tinha ativado`} o recebimento de contatos de clientes de ${cidadeLabel}. ` +
      `${descricaoPropostaPedreiro()} Para parar quando quiser, envie PARAR PEDIDOS. 🧱`);
    return;
  }
  await orientarUmaVezPorHora(de, "proposta-help",
    `${primeiroNome}, ${descricaoPropostaPedreiro()} Comandos: RECEBER PEDIDOS (ativar) · PARAR PEDIDOS (pausar) · QUERO ESTE (aceitar um pedido pago) · NAO QUERO (dispensar) · ASSINAR (assinatura mensal) · CANCELAR ASSINATURA (encerrar) · MEUS PEDIDOS (sua situação). Como funciona: pedreirosbr.com.br/para-pedreiros`);
}

async function processarResposta(de: string, texto: string, media?: MidiaImagem, mensagemId?: string, msgTimestamp?: number, audio?: MidiaAudio) {
  // Imagem SEMPRE encerra aqui: a legenda nunca é interpretada como comando de texto (só a palavra FOTO,
  // tratada dentro de tratarFotoRecebida, vale como aceite de licença). Assim uma legenda "CANCELAR
  // ASSINATURA" ou "QUERO" não altera cobrança, consentimento nem moderação. Imagem de quem não é
  // profissional confirmado simplesmente não gera ação (tratarFotoRecebida devolve false).
  if (media) {
    // Selo em conferência (fase 19): a identidade é conferida pela equipe NA CONVERSA; o sistema NÃO recebe
    // nem guarda foto de documento. Se quem tem um selo em conferência manda QUALQUER imagem ao número
    // oficial, orienta e NÃO baixa, guarda nem repassa — ANTES de qualquer handler de mídia (escopo/portfólio),
    // inclusive para um número que também tenha um pedido de cliente no passo FOTOS.
    const nac = de.slice(2);
    if (await numeroComSeloEmConferencia([canonicoWhatsApp(nac), nac, de])) {
      await orientarUmaVezPorHora(de, "selo-doc", "Para o selo de identidade, não é preciso enviar foto de documento por aqui — nossa equipe confere pela conversa e responde neste número. Não guardamos imagens de documento. Nada foi cobrado.");
      return;
    }
    // Foto do cliente no passo FOTOS do escopo (fase 11) tem PRECEDÊNCIA: a imagem de um número que também é
    // profissional não vai para o portfólio quando pertence ao pedido em curso. Sem escopo ativo no passo
    // FOTOS, a imagem segue para o portfólio do perfil (fase 8); de quem não é nenhum dos dois, é ignorada.
    if (await tratarFotoEscopo(de, media, mensagemId)) return;
    if (await tratarFotoRecebida(de, media, enviarMensagemTexto, texto, mensagemId)) return;
    return;
  }
  // Áudio (onboarding por voz, fase 8): transcrito só com IA configurada; sem IA, pede texto. Encerra aqui.
  if (audio) { await tratarAudioRecebido(de, audio, enviarMensagemTexto); return; }
  // PAINEL (fase 7): só o operador dono (OWNER_ALERT_WHATSAPP) recebe o link de acesso ao painel. Ele
  // acabou de escrever, então a janela de 24 h está aberta e o link vai em texto livre. Outro número que
  // manda PAINEL NÃO recebe link (cai no fluxo normal abaixo).
  if (ehComandoPainel(texto) && ehOperadorDono(de)) {
    const link = await criarLinkPainel(de);
    await enviarMensagemTexto(de, `Painel do PedreirosBR — seu acesso (válido por 30 minutos, uso único): ${link}`);
    return;
  }
  const normalizado = texto.trim().toLowerCase();
  const comandoCancelamento = ehComandoCancelamento(texto);
  const comandoConfirmarAssinatura = ehComandoConfirmarAssinatura(texto);
  // "CONFIRMAR ASSINATURA" começa com "confirmar"; não deixe a confirmação de telefone interceptá-lo.
  if (!comandoCancelamento && !comandoConfirmarAssinatura && await confirmarWhatsApp(de, texto)) return;
  // Moderação de fotos pelo operador (APROVAR/REMOVER FOTO), só do número OWNER_ALERT_WHATSAPP.
  if (await tratarComandoModeracaoFoto(de, texto, enviarMensagemTexto)) return;
  // Captação sob demanda (fase 15): CONTATADO/RECUSOU <código> do operador marcam um candidato sugerido.
  if (await tratarComandoCaptacao(de, texto, enviarMensagemTexto)) return;
  // Selo "Identidade conferida" (fase 19): APROVAR/RECUSAR SELO <código> do operador. Fila no painel.
  if (await tratarComandoSeloOperador(de, texto, enviarMensagemTexto)) return;
  const nacional = de.slice(2); // payload validado; somente remetente brasileiro completo
  // A Meta pode identificar o mesmo celular sem o nono dígito; o cadastro guarda a forma canônica.
  const zap = canonicoWhatsApp(nacional);

  // Pedido NOMINAL (fase 8): resposta do CLIENTE à pergunta de fallback (SIM/NÃO). Vem ANTES de tudo que é
  // específico do profissional, para que um número que também é profissional cadastrado consiga responder
  // como cliente. Só age sobre um pedido nominal perguntado a ESTE número cuja pergunta já saiu (B4/B5).
  if (await responderFallbackNominal(de, zap, normalizado, enviarMensagemTexto)) return;

  const profissionais = await prisma.professional.findMany({
    where: { whatsapp: { in: [...new Set([zap, nacional, de])] } }, take: 2,
  });
  if (profissionais.length > 1) throw new Error("remetente_ambiguo");
  const profissional = profissionais[0];
  if (!profissional) { await responderCliente(de, zap, normalizado, texto, mensagemId); return; }
  // O remetente também é profissional. Ainda assim, SAIR/PARAR/APAGAR revoga os pedidos de cliente que
  // este mesmo número tenha autorizado E interrompe o escopo do cliente (fase 11) — o papel de cliente não
  // fica preso ao cadastro profissional. (SAIR/APAGAR do escopo funcionam em qualquer passo, nos dois papéis.)
  if (/^(sair|parar|apagar)[\s!.]*$/.test(normalizado)) { await revogarPedidosDoCliente(zap); await interromperEscopo(zap); }
  const cidade = getCidade(profissional.territorySlug);
  const cidadeLabel = cidade ? `${cidade.nome}/${cidade.uf}` : profissional.territorySlug;
  const primeiroNome = profissional.nome.split(" ")[0];
  // Comandos do perfil público (PERFIL, PUBLICAR PERFIL, BIO:, SERVICOS:...). Só com PERFIL_PUBLICO_ENABLED=true;
  // desligado, devolve false sem ler nem alterar nada e o fluxo abaixo segue igual.
  if (await tratarComandoPerfil(de, texto, enviarMensagemTexto)) return;

  // Ferramentas do pedreiro (fase 10): MEU LINK (link pessoal /ir + anúncio pronto) e ORCAMENTO (link
  // mágico para gerar orçamento em PDF). Só para o profissional cadastrado; nunca cobram nada.
  if (ehComandoMeuLink(texto)) { await responderMeuLink(de, profissional, primeiroNome); return; }
  if (ehComandoOrcamento(texto)) { await responderOrcamento(de, profissional, primeiroNome); return; }

  // Extras pagos opcionais (fase 19): EXTRAS lista; DESTAQUE/PRIORIDADE/SELO pedem (confirmação com SIM).
  // Compras do próprio profissional, não cobrança por contato: nunca liberam telefone de cliente.
  if (ehComandoExtras(texto)) { await enviarMensagemTexto(de, await listarExtrasTexto(profissional)); return; }
  const tipoExtra = lerComandoExtra(texto);
  if (tipoExtra) { await enviarMensagemTexto(de, await pedirExtra(profissional, tipoExtra)); return; }
  // SIM confirma um extra pendente (só age se houver um aguardando confirmação).
  if (ehComandoSimExtra(texto)) {
    const resp = await confirmarExtraPendente(profissional, msgTimestamp);
    if (resp) { await enviarMensagemTexto(de, resp); return; }
  }

  // Indicação (fase 12): INDICADO POR <slug> registra quem indicou este profissional, antes de publicar o
  // perfil. Quem indicou ganha créditos quando ESTE publicar (uma vez; auto-indicação bloqueada). Não cobra.
  const slugIndicador = lerIndicadoPor(texto);
  if (slugIndicador) { await responderIndicadoPor(de, profissional, slugIndicador, primeiroNome); return; }
  // Crédito automático "cliente não respondeu" (fase 12): só para um contato PAGO entre 72 h e 7 d, máx.
  // 1/30 dias. Não estorna o Pix — é crédito. Nunca cobra.
  if (ehComandoClienteNaoRespondeu(texto)) { await enviarMensagemTexto(de, await registrarCredito72h(profissional)); return; }

  // Resposta D+14 "fechou?" (fase 7): FECHOU 1500 / NAO FECHOU / AINDA NAO. Só intercepta quando há uma
  // pergunta ABERTA para este profissional (registrarRespostaFechamento devolve null caso contrário).
  const respFechamento = interpretarRespostaFechamento(texto);
  if (respFechamento) {
    const respFech = await registrarRespostaFechamento(profissional, respFechamento);
    if (respFech) { await enviarMensagemTexto(de, respFech); return; }
  }

  // Opt-in do modelo novo: ligar/desligar o recebimento de contatos de clientes (qualquer status cadastrado).
  if (ehComandoReceberPedidos(texto)) { await ligarRecebePedidos(de, profissional, cidadeLabel, primeiroNome); return; }
  if (ehComandoPararPedidos(texto)) { await desligarRecebePedidos(de, profissional, primeiroNome); return; }

  // Comando exato e titular autenticado cancelam em um passo; NÃO/SAIR não cancelam uma assinatura.
  if (comandoCancelamento) {
    if (await prisma.billingSubscription.count({ where: { professionalId: profissional.id } })) {
      await enviarMensagemTexto(de, await cancelarAssinatura(profissional.id));
    } else {
      await orientarUmaVezPorHora(de, "cancel-help", "Não há assinatura nem cobrança neste número. Para parar de receber contatos de clientes, envie PARAR PEDIDOS. Nada foi alterado.");
    }
    return;
  }
  const recusa = RECUSA.test(normalizado);

  // Modelo novo (padrão): sem a oferta de vaga por cidade. Comandos da fase 3 (QUERO ESTE / NAO QUERO /
  // ASSINAR / MEUS PEDIDOS) e, para oferta/assinatura aguardando documento, o CPF numérico. Depois,
  // QUERO liga o recebimento; SAIR/NÃO interrompe; dúvida recebe orientação. Nenhum caminho cobra sem
  // QUERO ESTE/ASSINAR explícito, nem fala em "vaga" ou "exclusivo".
  if (!ofertaVagaCidadeHabilitada()) {
    if (ehComandoMeusPedidos(texto)) { await enviarMensagemTexto(de, await resumoMeusPedidos(profissional)); return; }
    if (ehComandoQueroEste(texto)) {
      const resposta = await aceitarOfertaPaga(profissional, msgTimestamp);
      if (resposta) await enviarMensagemTexto(de, resposta);
      else await orientarUmaVezPorHora(de, "quero-este-sem-oferta", `${primeiroNome}, não há um pedido aguardando sua resposta agora. Responda MEUS PEDIDOS para ver sua situação. Nada foi cobrado.`);
      return;
    }
    if (ehComandoNaoQuero(texto)) {
      const resposta = await recusarOfertaPaga(profissional);
      if (resposta) await enviarMensagemTexto(de, resposta);
      else await orientarUmaVezPorHora(de, "nao-quero-sem-oferta", `${primeiroNome}, não há um pedido aguardando agora. Para parar de receber contatos, envie PARAR PEDIDOS.`);
      return;
    }
    if (ehComandoAssinar(texto)) { await enviarMensagemTexto(de, await assinarModeloNovo(profissional)); return; }
    if (comandoConfirmarAssinatura) { await enviarMensagemTexto(de, await confirmarAssinaturaModeloNovo(profissional)); return; }
    const soNumeros = texto.replace(/\D/g, "");
    if ((soNumeros.length === 11 || soNumeros.length === 14) && texto.replace(/[\d\s.\-/]/g, "") === "") {
      // Contato de cliente / assinatura primeiro (pedido é tempo-sensível); depois um extra aguardando CPF.
      const resposta = await tratarCpfModeloNovo(profissional, soNumeros);
      if (resposta) { await enviarMensagemTexto(de, resposta); return; }
      const respExtra = await tratarCpfExtra(profissional, soNumeros);
      if (respExtra) { await enviarMensagemTexto(de, respExtra); return; }
    }
    // Número de duplo papel (profissional + cliente): se nada acima era comando de profissional e este
    // número tem um escopo de cliente ativo (fase 11), a mensagem é resposta do escopo. Não captura o opt-in
    // "QUERO" nem a recusa (SAIR/NÃO), já tratados — só as respostas do escopo (números, PULAR, bairro, PRONTO).
    if (!recusa && !/^quero[!.]*$/.test(normalizado) && await tratarRespostaEscopo(zap, texto, mensagemId)) return;
    await responderModeloNovo(de, profissional, cidadeLabel, primeiroNome, normalizado, recusa);
    return;
  }

  // --- Daqui para baixo, só com OFERTA_VAGA_CIDADE_ENABLED=true (oferta antiga de vaga por cidade, honrada). ---
  // Quem está só na fila também pode sair dela a qualquer momento.
  if (profissional.status === "capturado") {
    if (recusa) {
      await prisma.professional.updateMany({ where: { id: profissional.id, status: "capturado" }, data: { status: "recusado" } });
      await enviarMensagemTexto(de, "Pronto: tiramos você da fila dessa cidade e não enviaremos convites. Se mudar de ideia, é só se cadastrar de novo em pedreirosbr.com.br/para-pedreiros");
    }
    return;
  }
  if (["assinante", "inadimplente"].includes(profissional.status)) {
    // Recusa genérica não encerra contrato; o titular recebe o comando certo.
    if (recusa) await orientarUmaVezPorHora(de, "subscriber-help", "Para encerrar sua assinatura, envie CANCELAR ASSINATURA. Nenhuma alteração foi feita agora.");
    return;
  }
  if (!["contatado", "interessado"].includes(profissional.status)) return;

  const valor = valorAssinatura().toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
  const reserva = await prisma.billingSubscription.findUnique({ where: { professionalId: profissional.id } });
  const respostaSemDemanda = `${primeiroNome}, ${cidadeLabel} ainda não tem pedidos confirmados suficientes para abrir a assinatura. ` +
    "Nada foi cobrado e você continua na fila, na mesma posição. Avisaremos por aqui quando houver procura.";

  /**
   * Quem o portão barra volta à fila (capturado, mesmo createdAt) só se não tiver reserva viva.
   * Reserva viva em outra cidade (ou outro ambiente) continua valendo: o status não muda e a
   * mensagem não promete fila. A condição no banco repete a regra para não depender da leitura acima.
   */
  async function responderSemDemanda() {
    if (reservaViva(reserva)) {
      const outra = getCidade(reserva!.territorySlug);
      const outraLabel = outra ? `${outra.nome}/${outra.uf}` : reserva!.territorySlug;
      await enviarMensagemTexto(de, reserva!.territorySlug !== profissional!.territorySlug
        ? `${primeiroNome}, este número já tem uma assinatura ou reserva ativa em ${outraLabel}. Não dá para abrir outra em ${cidadeLabel} enquanto ela estiver ativa, ` +
          `e ${cidadeLabel} ainda não tem pedidos confirmados suficientes. Nada foi cobrado agora e nada mudou na assinatura atual.`
        : `${primeiroNome}, há uma assinatura ou reserva deste número em conferência. Nada foi cobrado agora e nada foi alterado. Não é necessário repetir o pedido.`);
      return;
    }
    await prisma.professional.updateMany({
      where: {
        id: profissional!.id, status: { in: ["contatado", "interessado"] },
        OR: [
          { billing: { is: null } },
          { billing: { is: { OR: [{ state: "CANCELLED" }, { cancellationState: { in: [...CANCELAMENTO_ENCERRA_RESERVA] } }] } } },
        ],
      },
      data: { status: "capturado" },
    });
    await enviarMensagemTexto(de, respostaSemDemanda);
  }

  /**
   * Portão de demanda (lib/demanda.ts). Sem reserva viva e com a cidade abaixo do mínimo,
   * a pessoa recebe a resposta honesta e volta à fila sem perder a posição.
   * Só reserva viva da mesma cidade não é barrada no meio do fluxo. Com a cobrança
   * desligada o portão não fala: valem as travas e respostas de sempre.
   */
  async function barradoPorDemanda(): Promise<boolean> {
    if (!cobrancaAutomaticaHabilitada()) return false;
    if (reservaDispensaPortao(reserva, profissional!.territorySlug) || (await avaliarDemandaCidade(prisma, profissional!.territorySlug)).liberada) return false;
    await responderSemDemanda();
    return true;
  }

  /** Gera a cobrança no Asaas e manda o link (ou cai no texto manual). */
  async function cobrarComLink(cpf = profissional!.cpf ?? undefined) {
    const cobranca = await gerarCobrancaTerritorio({
      professionalId: profissional!.id,
      nome: profissional!.nome,
      whatsapp: profissional!.whatsapp,
      cidadeLabel,
      cpf,
    });

    if (cobranca.ok && cobranca.link) {
      await enviarMensagemTexto(
        de,
        `Fechado, ${primeiroNome}! ✅ Para ativar o território de ${cidadeLabel} é ` +
          `${valor}/mês. Não há garantia de quantidade de pedidos ou contratação.\n\n` +
          `Ative aqui (Pix, boleto ou cartão): ${cobranca.link}\n\n` +
          `Após a confirmação do pagamento, a vaga exclusiva fica ativa e você recebe os pedidos autorizados disponíveis na cidade. ` +
          `A vaga fica reservada para você até ${diasReservaSemPagamento()} dias depois do vencimento; sem pagamento, a cobrança é cancelada e a vez passa ao próximo da fila. 🧱`
      );
      await prisma.territoryEvent.create({
        data: {
          territorySlug: profissional!.territorySlug,
          tipo: "profissional",
          meta: { acao: "link_pagamento_enviado", cidade: cidadeLabel, subscriptionId: cobranca.subscriptionId },
        },
      });
    } else if (cobranca.motivo === "demanda_insuficiente") {
      await responderSemDemanda();
    } else if (cobranca.motivo === "dados_recusados") {
      await enviarMensagemTexto(
        de,
        `${primeiroNome}, o processador de pagamentos não aceitou os dados enviados (CPF/CNPJ ou telefone). ` +
          `Nada foi cobrado e a vaga não ficou reservada. Confira o número e envie de novo o CPF ou CNPJ, só os dígitos.`
      );
    } else {
      await enviarMensagemTexto(
        de,
        `Recebido, ${primeiroNome}. Sua solicitação para ${cidadeLabel} precisa de conferência antes de continuar. ` +
          `Não é necessário repetir o pedido. Esta mensagem não confirma ativação ou pagamento.`
      );
      if (cobranca.motivo !== "asaas_nao_configurado" && cobranca.motivo !== "cpf_ausente") {
        console.warn(`[webhook/whatsapp] cobrança falhou (${cobranca.motivo}) para ${profissional!.id}`);
      }
    }
  }

  // Pedido de CPF pendente: pedreiro interessado mandou só números (CPF/CNPJ).
  // Antes de existir cobrança, um novo número substitui o anterior (correção de digitação).
  const soNumeros = texto.replace(/\D/g, "");
  if (
    cobrancaAutomaticaHabilitada() && profissional.verifiedAt && profissional.status === "interessado" &&
    (!profissional.cpf || profissional.cpf === soNumeros || !reserva) &&
    (soNumeros.length === 11 || soNumeros.length === 14) &&
    texto.replace(/[\d\s.\-/]/g, "") === ""
  ) {
    // Sem cobrança possível, o documento nem é guardado.
    if (await barradoPorDemanda()) return;
    // Documento que não confere nunca chega ao processador nem reserva a vaga.
    if (!cpfCnpjValido(soNumeros)) {
      await enviarMensagemTexto(de, "Esse número não confere como CPF ou CNPJ. Confira e envie de novo, só os dígitos. Nada foi cobrado.");
      return;
    }
    await prisma.professional.update({
      where: { id: profissional.id },
      data: { cpf: soNumeros },
    });
    await prisma.territoryEvent.create({
      data: {
        territorySlug: profissional.territorySlug,
        tipo: "profissional",
        meta: { acao: "cpf_recebido", cidade: cidadeLabel },
      },
    });
    await cobrarComLink(soNumeros);
    return;
  }

  // Só o comando afirmativo isolado inicia cobrança. "Não quero" nunca deve cobrar.
  if (/^quero[!.]*$/.test(normalizado)) {
    if (!cobrancaAutomaticaHabilitada()) {
      await enviarMensagemTexto(de, "Recebemos seu interesse no PedreirosBR. A ativação comercial ainda não está disponível; não envie CPF ou pagamento por enquanto.");
      return;
    }
    if (!profissional.verifiedAt) {
      await enviarMensagemTexto(de, "Confirme seu cadastro em pedreirosbr.com.br/para-pedreiros antes de ativar uma assinatura.");
      return;
    }
    if (await barradoPorDemanda()) return;
    if (profissional.status === "contatado") {
      await prisma.professional.update({
        where: { id: profissional.id },
        data: { status: "interessado" },
      });
      await prisma.territoryEvent.create({
        data: {
          territorySlug: profissional.territorySlug,
          tipo: "profissional",
          meta: { acao: "respondeu_quero", cidade: cidadeLabel },
        },
      });
    }

    // Sem CPF não dá para emitir cobrança no Asaas. Antes de pedir o documento,
    // a pessoa lê o preço e quantos pedidos existem de fato para entregar.
    if (!profissional.cpf) {
      const aguardando = await contarPedidosAguardando(prisma, profissional.territorySlug);
      const procura = aguardando === 0
        ? `No momento não há pedido aguardando em ${cidadeLabel}; a vaga da cidade continua disponível.`
        : aguardando === 1
          ? `Há 1 pedido confirmado aguardando um profissional em ${cidadeLabel} agora.`
          : `Há ${aguardando} pedidos confirmados aguardando um profissional em ${cidadeLabel} agora.`;
      await enviarMensagemTexto(
        de,
        `Olá, ${primeiroNome}! ${procura}\n\n` +
          `A assinatura é de ${valor}/mês, com vaga exclusiva no PedreirosBR para a cidade. Ao pagar, você recebe no WhatsApp ` +
          `os pedidos autorizados dos últimos ${JANELA_ENTREGA_DIAS} dias e os novos, com serviço e telefone do cliente. ` +
          `Não há garantia de quantidade de pedidos nem de contratação. Para encerrar, envie CANCELAR ASSINATURA quando quiser.\n\n` +
          `Para emitir a cobrança (Pix, boleto ou cartão), envie seu CPF ou CNPJ, só os números. Se não quiser, responda SAIR. 🧱`
      );
      await prisma.territoryEvent.create({
        data: {
          territorySlug: profissional.territorySlug,
          tipo: "profissional",
          meta: { acao: "cpf_solicitado", cidade: cidadeLabel },
        },
      });
      return;
    }

    await cobrarComLink();
  } else if (recusa) {
    // Com cobrança emitida, a desistência precisa cancelar a recorrência no processador;
    // marcar "recusado" aqui deixaria a vaga presa. O titular recebe o comando certo.
    if (reserva && reserva.state !== "CANCELLED") {
      await enviarMensagemTexto(de, "Sua vaga está reservada e há uma cobrança emitida. Para desistir e liberar a vaga, envie CANCELAR ASSINATURA. Nenhuma alteração foi feita agora.");
      return;
    }
    // Só a recusa isolada tira da fila. "Não entendi, como funciona?" é dúvida, não recusa.
    await prisma.professional.update({
      where: { id: profissional.id },
      data: { status: "recusado" },
    });
    await enviarMensagemTexto(
      de,
      "Sem problema! Tiramos você da fila dessa cidade. Se mudar de ideia, é só se cadastrar de novo em pedreirosbr.com.br/para-pedreiros 👷"
    );
  } else if (cobrancaAutomaticaHabilitada()) {
    // Dúvida ou texto livre: orienta sem alterar o cadastro e sem registrar o conteúdo.
    // Com a ativação comercial desligada não há o que orientar; a mensagem é ignorada.
    await orientarUmaVezPorHora(de, "invite-help", profissional.status === "interessado" && !profissional.cpf
      ? `Para continuar a ativação (${valor}/mês), envie apenas o seu CPF ou CNPJ, só os números. Se não quiser mais, responda SAIR. Outras dúvidas: pedreirosbr.com.br/para-pedreiros`
      : `Para aceitar a vaga da sua cidade (${valor}/mês, sem garantia de quantidade de pedidos), responda apenas QUERO. Se não tiver interesse, responda SAIR. Como funciona: pedreirosbr.com.br/para-pedreiros`);
  }
  // Demais mensagens são ignoradas, sem registrar seu conteúdo.
}
