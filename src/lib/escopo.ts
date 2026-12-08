/**
 * Escopo do cliente (fase 11).
 *
 * Depois que o cliente CONFIRMA o pedido pelo WhatsApp (a janela de 24 h está aberta, porque ele acabou de
 * falar conosco), um fluxo curto de perguntas levanta o escopo do serviço: tipo de serviço (só se faltar),
 * medidas aproximadas, bairro, prazo desejado e até 3 fotos opcionais. Cada pergunta tem a opção PULAR.
 *
 * MÁQUINA DE ESTADOS: este módulo decide tudo — os passos, as transições e quando o escopo conclui. O
 * escopo NÃO interfere na distribuição nem na cobrança: o pedido já consentido entra na fila normal em
 * verification.ts; o escopo só enriquece a oferta/entrega SE chegar antes (detalhesEscopoParaProfissional,
 * enfileirarFotosParaProfissional). Escopo abandonado expira em 24 h, sem efeito colateral (expirarEscoposAntigos).
 *
 * SEM IA (padrão), as perguntas são fechadas, com opções numeradas; o bairro é um texto curto, sanitizado
 * (sem telefone/e-mail/link). Com IA configurada (IA_API_KEY/IA_API_URL, as mesmas da fase 8), a IA só EXTRAI
 * a opção de um texto livre — NUNCA calcula valor nem escreve o número. A faixa de custo do resumo vem SEMPRE
 * das calculadoras (Lead.resultado) e o resumo é determinístico. Os testes nunca chamam a IA de verdade.
 *
 * Nada de PII nos eventos (escopo_iniciado, escopo_concluido, foto_recebida): só o tipo do evento, a cidade
 * (territorySlug) e o leadId.
 */
import type { Lead, LeadScope, Prisma } from "@prisma/client";
import { prisma } from "./db";
import { getOficioAtivo } from "../oficios";
import { getQuantidade } from "./quantidades";
import { normalizarComando } from "./comandos-whatsapp";
import { registrarEventoNegocio } from "./metricas/eventos";
import { processarImagem, gerarCodigoFoto } from "./perfil-publico/fotos";
import { baixarMidiaWhatsApp } from "./whatsapp";
import { canonicoWhatsApp } from "./public-request";
import { telefoneApagado } from "./repasse";
import { iaConfigurada } from "./perfil-publico/onboarding";
import { extrairOpcaoComIA } from "./escopo-ia";
import type { MidiaImagem } from "./whatsapp-payload";

type Env = Record<string, string | undefined>;

/** O fluxo de escopo do cliente só roda com ESCOPO_CLIENTE_ENABLED=true. Padrão: desligado. */
export function escopoClienteHabilitado(env: Env = process.env): boolean {
  return (env.ESCOPO_CLIENTE_ENABLED ?? "").trim().toLowerCase() === "true";
}

/** No máximo 3 fotos opcionais por pedido. */
export const MAX_FOTOS_ESCOPO = 3;
/** Escopo sem atividade por mais de 24 h é abandonado e expira sem efeito colateral. */
export const ESCOPO_VALIDADE_MS = 24 * 60 * 60 * 1000;

type Passo = "SERVICO" | "MEDIDAS" | "BAIRRO" | "PRAZO" | "FOTOS";
const ESTADOS_TERMINAIS = ["CONCLUIDO", "ABANDONADO", "EXPIRADO"];
/** Estados em que o escopo foi CANCELADO/expirou (resumo e perguntas pendentes não devem mais ser enviados). */
const ESTADOS_INTERROMPIDOS = ["ABANDONADO", "EXPIRADO"];
const LOCK_NS_ESCOPO = 727413; // namespace do advisory lock por pedido (escopo/fotos do cliente)

/** Serializa, por pedido, as decisões de foto/estado do escopo (gravação, interrupção, expiração). */
async function travarLead(tx: Prisma.TransactionClient, leadId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock((${LOCK_NS_ESCOPO}::bigint << 32) | (hashtext(${leadId})::bigint & x'ffffffff'::bigint))`;
}

/** Opções fechadas (sem IA, perguntas numeradas). */
const OPCOES_MEDIDAS = ["Até 10 m²", "Entre 10 e 30 m²", "Entre 30 e 60 m²", "Mais de 60 m²", "Não sei dizer"];
const OPCOES_PRAZO = ["O quanto antes", "Nas próximas semanas", "Ainda estou planejando"];

/** Nome dos serviços do ofício ativo, para a pergunta de tipo de serviço (numerada). */
function nomesServicos(): string[] {
  return getOficioAtivo().servicos.map((s) => s.nome);
}

/** Serviço conhecido = slug de uma calculadora de preço OU de quantidade do ofício ativo. */
function servicoConhecido(slug: string): boolean {
  return !!getOficioAtivo().servicos.find((x) => x.slug === slug) || !!getQuantidade(slug);
}

/** Nome amigável do serviço do pedido, a partir do slug. Marcador genérico (ex.: pedido nominal/link) → "Serviço de obra". */
function nomeDoServico(slug: string): string {
  const s = getOficioAtivo().servicos.find((x) => x.slug === slug);
  if (s) return s.nome;
  const q = getQuantidade(slug);
  if (q) return q.nome;
  return "Serviço de obra";
}

/**
 * Tipo de serviço só é perguntado quando falta no pedido. Pedido de calculadora tem um slug conhecido e
 * pula este passo; pedido nominal/link pessoal usa um marcador genérico ("orcamento") que NÃO identifica o
 * serviço, então aqui ele conta como ausente e a pergunta é feita.
 */
function servicoFalta(lead: Lead): boolean {
  return !lead.servico || !lead.servico.trim() || !servicoConhecido(lead.servico);
}

/** Sequência de passos aplicável a este pedido. */
function sequencia(lead: Lead): Passo[] {
  const passos: Passo[] = [];
  if (servicoFalta(lead)) passos.push("SERVICO");
  passos.push("MEDIDAS", "BAIRRO", "PRAZO", "FOTOS");
  return passos;
}

function primeiroPasso(lead: Lead): Passo | "CONCLUIDO" {
  return sequencia(lead)[0] ?? "CONCLUIDO";
}

function proximoPasso(atual: string, lead: Lead): Passo | "CONCLUIDO" {
  const seq = sequencia(lead);
  const i = seq.indexOf(atual as Passo);
  return i >= 0 && i + 1 < seq.length ? seq[i + 1] : "CONCLUIDO";
}

/** Opções numeradas de um passo fechado (vazio para BAIRRO/FOTOS, que não são de opção). */
function opcoesDoPasso(passo: string): string[] {
  if (passo === "SERVICO") return nomesServicos();
  if (passo === "MEDIDAS") return OPCOES_MEDIDAS;
  if (passo === "PRAZO") return OPCOES_PRAZO;
  return [];
}

function listaNumerada(opcoes: string[]): string {
  return opcoes.map((o, i) => `${i + 1}) ${o}`).join("\n");
}

/** Texto da pergunta de um passo. */
function textoPergunta(passo: Passo): string {
  switch (passo) {
    case "SERVICO":
      return `Qual serviço você precisa? Responda o número, ou PULAR.\n${listaNumerada(nomesServicos())}`;
    case "MEDIDAS":
      return `Qual o tamanho aproximado do serviço? Responda o número, ou PULAR.\n${listaNumerada(OPCOES_MEDIDAS)}`;
    case "BAIRRO":
      return "Em qual bairro é o serviço? Responda o nome do bairro, ou PULAR.";
    case "PRAZO":
      return `Para quando você precisa? Responda o número, ou PULAR.\n${listaNumerada(OPCOES_PRAZO)}`;
    case "FOTOS":
      return `Se quiser, envie até ${MAX_FOTOS_ESCOPO} fotos do local ou do serviço (uma de cada vez) — ajuda o profissional a entender. Quando terminar, responda PRONTO. Ou responda PULAR para seguir sem fotos.`;
  }
}

// Telefone, e-mail e links não têm lugar no bairro: removidos antes de guardar, para que o campo nunca
// leve contato/endereço que seria mostrado ao profissional (inclusive antes de qualquer pagamento).
const RE_TELEFONE = /(?:\+?55\s*)?\(?\b\d{2}\)?[\s.-]*9?\d{4}[\s.-]*\d{4}\b|\b9?\d{4}[\s.\-]?\d{4}\b/g;
const RE_EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
const RE_LINK = /\b(?:https?:\/\/|www\.)\S+|\b[\w-]+\.(?:com|com\.br|net|org|br)\b\S*/gi;

/** Sanitiza um texto curto (bairro): sem controle, sem telefone/e-mail/link, espaços normalizados, cortado. */
function textoCurto(texto: string, max = 60): string {
  return texto
    .replace(/[\u0000-\u001F\u007F​-‏‪-‮]/g, "")
    .replace(RE_EMAIL, " ").replace(RE_LINK, " ").replace(RE_TELEFONE, " ")
    .replace(/\s+/g, " ").trim().slice(0, max).trim();
}

const COMANDO_PULAR = new Set(["pular", "pula", "nao", "nenhum", "sem", "sem isso"]);
const COMANDO_PRONTO = new Set(["pronto", "ok", "concluir", "finalizar", "terminei", "so isso", "pronto pode"]);

/** Enfileira uma mensagem de texto ao cliente (recipient = telefone do pedido). Idempotente pela chave. */
async function enfileirarTexto(recipient: string, key: string, texto: string): Promise<void> {
  await prisma.outboundMessage.createMany({ skipDuplicates: true, data: [{
    key, recipient, kind: "TEXT", payload: { text: texto.slice(0, 3900) },
  }] });
}

/** Escopo ativo (não terminal) de um número de cliente, com o pedido carregado. O mais recente, se houver vários. */
async function escopoAtivo(zap: string): Promise<(LeadScope & { lead: Lead }) | null> {
  return prisma.leadScope.findFirst({
    where: { estado: { notIn: ESTADOS_TERMINAIS }, lead: { whatsapp: zap } },
    orderBy: { iniciadoEm: "desc" }, include: { lead: true },
  });
}

/** Faixa de custo da calculadora (Lead.resultado.summary), SE houver número (R$). Nunca da IA. */
function faixaDeCustoDoPedido(lead: Lead): string | null {
  const snap = lead.resultado as { summary?: string } | null;
  const s = typeof snap?.summary === "string" ? snap.summary : "";
  return /R\$/.test(s) ? s : null;
}

/**
 * Resumo final ao cliente: o que ele informou + a faixa de custo DA CALCULADORA (quando houver medidas,
 * i.e. número), com o rótulo literal "estimativa, não orçamento" e "o valor final é combinado com o
 * profissional". Sem medidas, sem número. A IA, se configurada, só reescreve a parte qualitativa; o número
 * e os rótulos são sempre determinísticos.
 */
function textoResumoFinal(lead: Lead, dados: Pick<LeadScope, "servicoTexto" | "medidas" | "bairro" | "prazo">, nFotos: number): string {
  const linhas = [`• Serviço: ${dados.servicoTexto || nomeDoServico(lead.servico)}`];
  if (dados.medidas) linhas.push(`• Tamanho aproximado: ${dados.medidas}`);
  if (dados.bairro) linhas.push(`• Bairro: ${dados.bairro}`);
  if (dados.prazo) linhas.push(`• Prazo: ${dados.prazo}`);
  if (nFotos) linhas.push(`• Fotos enviadas: ${nFotos}`);
  const faixa = faixaDeCustoDoPedido(lead);
  const out = ["Obrigado! Resumo do seu pedido:", ...linhas, ""];
  if (faixa) {
    // A faixa vem da simulação que o cliente fez na calculadora do site (com as medidas que ele digitou lá),
    // não das respostas aproximadas acima. Deixamos isso explícito para não parecer derivada do escopo.
    out.push(`Pela simulação que você fez no site: ${faixa}`);
    out.push("Isto é uma estimativa, não orçamento: o valor final é combinado com o profissional.");
  } else {
    out.push("Ainda não há um valor estimado (não houve medidas para calcular). Isto é uma estimativa, não orçamento: o valor final é combinado com o profissional.");
  }
  out.push("");
  out.push("Um profissional da sua região pode chamar você por aqui. Para cancelar, responda SAIR.");
  return out.join("\n");
}

/**
 * Inicia o escopo de um pedido recém-confirmado e autorizado (chamado por verification.ts APÓS o commit).
 * Idempotente: só cria um escopo por pedido (PK = leadId) e enfileira a primeira pergunta uma vez. Não
 * interfere na distribuição, que já acontece à parte. Nunca lança.
 */
export async function iniciarEscopo(leadId: string): Promise<void> {
  if (!escopoClienteHabilitado()) return;
  try {
    const lead = await prisma.lead.findUnique({ where: { id: leadId } });
    if (!lead || !lead.verifiedAt || !lead.consentAt || telefoneApagado(lead.whatsapp)) return;
    const primeiro = primeiroPasso(lead);
    if (primeiro === "CONCLUIDO") return; // nada a perguntar
    const intro = "Posso te fazer algumas perguntas rápidas para adiantar seu pedido (menos de 2 minutos). " +
      "Em qualquer uma, responda PULAR. Para cancelar, responda SAIR.";
    // Cria o escopo E enfileira a primeira pergunta ATOMICAMENTE (createMany skipDuplicates não lança em
    // corrida). Se já existia, count 0 → não reenfileira nem reavisa.
    const criou = await prisma.$transaction(async (tx) => {
      const c = await tx.leadScope.createMany({ data: [{ leadId, estado: primeiro, perguntaEnviadaEm: new Date() }], skipDuplicates: true });
      if (!c.count) return false;
      await tx.outboundMessage.createMany({ skipDuplicates: true, data: [{
        key: `escopo:q:${leadId}:${primeiro}`, recipient: lead.whatsapp, kind: "TEXT",
        payload: { text: `${intro}\n\n${textoPergunta(primeiro)}`.slice(0, 3900) },
      }] });
      return true;
    });
    if (criou) await registrarEventoNegocio({ tipo: "escopo_iniciado", territorySlug: lead.territorySlug, leadId });
  } catch {
    // O escopo é melhoria opcional: nunca quebra o fluxo do pedido.
  }
}

/**
 * Resposta do CLIENTE a uma pergunta do escopo (texto). Devolve true se havia um escopo ativo e a mensagem
 * foi tratada (o webhook não segue para a ajuda genérica). Enfileira a próxima pergunta, uma reação a texto
 * inválido, ou o resumo final — tudo no outbox (o webhook chama processarOutbox ao fim). Idempotente: a
 * transição é condicionada ao estado atual; a chave de cada pergunta é estável por passo.
 */
export async function tratarRespostaEscopo(zap: string, texto: string, mensagemId?: string): Promise<boolean> {
  if (!escopoClienteHabilitado()) return false;
  const scope = await escopoAtivo(zap);
  if (!scope) return false;
  const lead = scope.lead;
  const estado = scope.estado;
  const n = normalizarComando(texto);
  const reaskKey = `escopo:reask:${lead.id}:${mensagemId ?? n}`;

  // Passo das fotos: as imagens chegam por tratarFotoEscopo; aqui só PRONTO/PULAR avançam.
  if (estado === "FOTOS") {
    if (COMANDO_PRONTO.has(n) || COMANDO_PULAR.has(n)) { await avancar(scope, lead, estado, {}); return true; }
    await enfileirarTexto(lead.whatsapp, reaskKey, "Envie uma foto por vez (até 3), ou responda PRONTO para seguir sem mais fotos.");
    return true;
  }

  if (COMANDO_PULAR.has(n)) { await avancar(scope, lead, estado, {}); return true; }

  let valor: string | null = null;
  if (estado === "BAIRRO") {
    const bairro = textoCurto(texto);
    valor = bairro || null;
  } else {
    const opcoes = opcoesDoPasso(estado);
    const m = /^(\d{1,2})$/.exec(n);
    if (m) {
      const idx = Number(m[1]) - 1;
      if (idx >= 0 && idx < opcoes.length) valor = opcoes[idx];
    }
    // IA opcional: só EXTRAI a opção de um texto livre (nunca inventa valor). Testes não configuram IA.
    if (valor === null && iaConfigurada()) {
      const idx = await extrairOpcaoComIA(texto, opcoes);
      if (idx !== null && idx >= 0 && idx < opcoes.length) valor = opcoes[idx];
    }
  }

  if (valor === null) {
    await enfileirarTexto(lead.whatsapp, reaskKey, `Não entendi. ${textoPergunta(estado as Passo)}`);
    return true;
  }

  const campo = estado === "SERVICO" ? "servicoTexto" : estado === "MEDIDAS" ? "medidas" : estado === "BAIRRO" ? "bairro" : "prazo";
  await avancar(scope, lead, estado, { [campo]: valor });
  return true;
}

/**
 * Grava o campo (se houver), avança o estado e enfileira a próxima pergunta/resumo — TUDO na MESMA
 * transação. Assim uma falha entre a transição e o job não deixa a conversa travada, e um retry do webhook
 * (que só reprocessa se o estado não avançou) não reinterpreta a mesma mensagem no passo seguinte. A
 * transição é condicionada ao estado atual (idempotente).
 */
async function avancar(scope: LeadScope, lead: Lead, estadoAtual: string, dados: Record<string, string>): Promise<void> {
  const prox = proximoPasso(estadoAtual, lead);
  if (prox === "CONCLUIDO") {
    const atual = { servicoTexto: scope.servicoTexto, medidas: scope.medidas, bairro: scope.bairro, prazo: scope.prazo, ...dados };
    const nFotos = await prisma.leadFoto.count({ where: { leadId: lead.id, apagadaEm: null } });
    const resumo = textoResumoFinal(lead, atual, nFotos);
    const ok = await prisma.$transaction(async (tx) => {
      const upd = await tx.leadScope.updateMany({ where: { leadId: lead.id, estado: estadoAtual }, data: { ...dados, estado: "CONCLUIDO", concluidoEm: new Date() } });
      if (!upd.count) return false; // corrida/retry: já avançou
      await tx.outboundMessage.createMany({ skipDuplicates: true, data: [{ key: `escopo:fim:${lead.id}`, recipient: lead.whatsapp, kind: "TEXT", payload: { text: resumo.slice(0, 3900) } }] });
      return true;
    });
    if (ok) await registrarEventoNegocio({ tipo: "escopo_concluido", territorySlug: lead.territorySlug, leadId: lead.id });
    return;
  }
  const pergunta = textoPergunta(prox);
  await prisma.$transaction(async (tx) => {
    const upd = await tx.leadScope.updateMany({ where: { leadId: lead.id, estado: estadoAtual }, data: { ...dados, estado: prox, perguntaEnviadaEm: new Date() } });
    if (!upd.count) return;
    await tx.outboundMessage.createMany({ skipDuplicates: true, data: [{ key: `escopo:q:${lead.id}:${prox}`, recipient: lead.whatsapp, kind: "TEXT", payload: { text: pergunta.slice(0, 3900) } }] });
  });
}

/**
 * Foto opcional enviada pelo CLIENTE durante o passo FOTOS. Baixa, processa (WebP, SEM EXIF/GPS, ~400 KB)
 * e guarda ligada ao pedido (no máximo 3). Idempotente pelo id da mensagem da Meta. Devolve true se havia
 * escopo ativo no passo FOTOS e a imagem foi tratada aqui (não vai para o portfólio do profissional).
 */
export async function tratarFotoEscopo(de: string, media: MidiaImagem, mensagemId?: string): Promise<boolean> {
  if (!escopoClienteHabilitado()) return false;
  const zap = canonicoWhatsApp(de.slice(2));
  const scope = await escopoAtivo(zap);
  if (!scope || scope.estado !== "FOTOS") return false;
  const lead = scope.lead;

  const resposta = await (async (): Promise<string | null> => {
    if ((await prisma.leadFoto.count({ where: { leadId: lead.id, apagadaEm: null } })) >= MAX_FOTOS_ESCOPO) {
      return `Você já enviou o máximo de ${MAX_FOTOS_ESCOPO} fotos. Responda PRONTO para seguir.`;
    }
    const midia = await baixarMidiaWhatsApp(media.id);
    if (!midia.ok) {
      return midia.motivo === "muito_grande"
        ? "Essa imagem é muito grande (acima de 6 MB). Envie uma versão menor, ou responda PRONTO para seguir."
        : "Não consegui baixar essa imagem. Tente enviar de novo, ou responda PRONTO para seguir.";
    }
    const r = await guardarFotoEscopo(lead.id, midia.bytes, mensagemId);
    if (!r.ok) {
      // Escopo interrompido/expirado entre o download e a gravação: não grava e não responde (a conversa acabou).
      if (r.motivo === "interrompido") return null;
      return r.motivo === "limite"
        ? `Você já enviou o máximo de ${MAX_FOTOS_ESCOPO} fotos. Responda PRONTO para seguir.`
        : "Não consegui ler essa imagem. Envie uma foto em JPG, PNG ou WebP, ou responda PRONTO para seguir.";
    }
    await registrarEventoNegocio({ tipo: "foto_recebida", territorySlug: lead.territorySlug, leadId: lead.id });
    const restam = MAX_FOTOS_ESCOPO - (r.total ?? 0);
    return restam > 0
      ? `Foto recebida (${r.total}/${MAX_FOTOS_ESCOPO}). Pode enviar mais ${restam}, ou responda PRONTO para seguir.`
      : `Foto recebida (${r.total}/${MAX_FOTOS_ESCOPO}). Responda PRONTO para seguir.`;
  })();

  if (resposta !== null) await enfileirarTexto(lead.whatsapp, `escopo:foto:${lead.id}:${mensagemId ?? Date.now()}`, resposta);
  return true;
}

type ResultadoFotoEscopo = { ok: true; total: number } | { ok: false; motivo: "limite" | "interrompido" | "ilegivel" | "vazia" | "muito_grande" | "formato_invalido" };

/**
 * Processa e guarda a foto do escopo, SOB TRAVA por pedido (travarLead): a contagem, a revalidação do estado
 * e a gravação ficam serializadas com a gravação concorrente, a interrupção (SAIR/APAGAR) e a expiração.
 * Assim o limite de 3 nunca é ultrapassado e um upload em voo não grava depois de o escopo ter terminado
 * (reavalia estado FOTOS sob a trava). Idempotente pelo mensagemId.
 */
async function guardarFotoEscopo(leadId: string, input: Buffer, mensagemId?: string): Promise<ResultadoFotoEscopo> {
  if (mensagemId) {
    const ex = await prisma.leadFoto.findUnique({ where: { mensagemId }, select: { leadId: true } });
    if (ex) return { ok: true, total: await prisma.leadFoto.count({ where: { leadId: ex.leadId, apagadaEm: null } }) };
  }
  const proc = await processarImagem(input);
  if (!proc.ok) return { ok: false, motivo: proc.motivo };
  for (let tentativa = 0; tentativa < 5; tentativa++) {
    const codigo = gerarCodigoFoto();
    try {
      const res = await prisma.$transaction(async (tx) => {
        await travarLead(tx, leadId);
        // Reavalia o estado do escopo SOB A TRAVA: se foi interrompido/expirou entre o download e a gravação,
        // não grava a foto (write-after-interrupt fechado).
        const scope = await tx.leadScope.findUnique({ where: { leadId }, select: { estado: true } });
        if (!scope || scope.estado !== "FOTOS") return { interrompido: true as const };
        const n = await tx.leadFoto.count({ where: { leadId, apagadaEm: null } });
        if (n >= MAX_FOTOS_ESCOPO) return { limite: true as const };
        await tx.leadFoto.create({ data: {
          leadId, codigo, mensagemId: mensagemId ?? null,
          bytes: proc.bytes, contentType: proc.contentType, largura: proc.largura, altura: proc.altura,
          tamanhoBytes: proc.tamanho, ordem: n,
        } });
        return { ok: true as const, total: n + 1 };
      });
      if ("interrompido" in res) return { ok: false, motivo: "interrompido" };
      if ("limite" in res) return { ok: false, motivo: "limite" };
      return { ok: true, total: res.total };
    } catch (e) {
      const known = e as { code?: string };
      if (known?.code === "P2002") {
        if (mensagemId) {
          const ex = await prisma.leadFoto.findUnique({ where: { mensagemId }, select: { leadId: true } });
          if (ex) return { ok: true, total: await prisma.leadFoto.count({ where: { leadId: ex.leadId, apagadaEm: null } }) };
        }
        continue; // colisão do código aleatório: tenta outro
      }
      throw e;
    }
  }
  return { ok: false, motivo: "ilegivel" };
}

/**
 * SAIR/APAGAR do cliente: interrompe o escopo em qualquer passo (marca ABANDONADO) e apaga as fotos já
 * enviadas. A revogação do PEDIDO em si fica a cargo do webhook (revogarPedidosDoCliente). Nunca lança.
 */
export async function interromperEscopo(zap: string): Promise<void> {
  if (!escopoClienteHabilitado()) return;
  try {
    const scopes = await prisma.leadScope.findMany({
      where: { estado: { notIn: ESTADOS_TERMINAIS }, lead: { whatsapp: zap } }, select: { leadId: true },
    });
    for (const { leadId } of scopes) {
      // Trava por pedido: fecha a corrida com um upload em voo (guardarFotoEscopo reavalia o estado sob a
      // mesma trava, então não grava foto depois do ABANDONADO).
      await prisma.$transaction(async (tx) => {
        await travarLead(tx, leadId);
        await tx.leadScope.updateMany({ where: { leadId, estado: { notIn: ESTADOS_TERMINAIS } }, data: { estado: "ABANDONADO" } });
        await tx.leadFoto.deleteMany({ where: { leadId } });
      });
    }
  } catch {
    // interrupção é melhor esforço; o pedido já foi revogado à parte.
  }
}

/** O escopo deste pedido foi cancelado (SAIR/APAGAR) ou expirou? Usado pelo outbox para não enviar pergunta/resumo tardio. */
export async function escopoInterrompido(leadId: string): Promise<boolean> {
  const s = await prisma.leadScope.findUnique({ where: { leadId }, select: { estado: true } });
  return !!s && ESTADOS_INTERROMPIDOS.includes(s.estado);
}

/**
 * Worker: escopo sem atividade por mais de 24 h vira EXPIRADO e tem as fotos apagadas. Sem efeito colateral
 * sobre distribuição ou cobrança. Devolve quantos expiraram.
 */
export async function expirarEscoposAntigos(agora: Date = new Date()): Promise<number> {
  const corte = new Date(agora.getTime() - ESCOPO_VALIDADE_MS);
  const vencidos = await prisma.leadScope.findMany({
    where: { estado: { notIn: ESTADOS_TERMINAIS }, atualizadoEm: { lt: corte } }, select: { leadId: true },
  });
  if (!vencidos.length) return 0;
  let expirados = 0;
  for (const { leadId } of vencidos) {
    // Trava por pedido (fecha a corrida com um upload em voo), como em interromperEscopo.
    await prisma.$transaction(async (tx) => {
      await travarLead(tx, leadId);
      const r = await tx.leadScope.updateMany({ where: { leadId, estado: { notIn: ESTADOS_TERMINAIS } }, data: { estado: "EXPIRADO" } });
      if (r.count) { await tx.leadFoto.deleteMany({ where: { leadId } }); expirados += r.count; }
    });
  }
  return expirados;
}

/**
 * Enriquecimento da ENTREGA ao profissional (só junto com o contato). Texto curto com os dados do escopo
 * JÁ informados — sem telefone/nome (o telefone vai à parte na própria entrega). "" quando não há dados.
 */
export async function detalhesEscopoParaProfissional(leadId: string): Promise<string> {
  if (!escopoClienteHabilitado()) return "";
  const s = await prisma.leadScope.findUnique({ where: { leadId } });
  if (!s) return "";
  const partes: string[] = [];
  if (s.servicoTexto) partes.push(`serviço: ${s.servicoTexto}`);
  if (s.medidas) partes.push(`tamanho aprox.: ${s.medidas}`);
  if (s.bairro) partes.push(`bairro: ${s.bairro}`);
  if (s.prazo) partes.push(`prazo: ${s.prazo}`);
  const nFotos = await prisma.leadFoto.count({ where: { leadId, apagadaEm: null } });
  if (nFotos) partes.push(`${nFotos} foto(s) do cliente`);
  return partes.length ? `Detalhes informados pelo cliente — ${partes.join("; ")}.` : "";
}

/**
 * Enfileira as fotos do escopo para o profissional — SÓ junto com a entrega do contato (chamada no outbox
 * quando o telefone é efetivamente entregue). Idempotente pela chave (foto + profissional). Fora do passo
 * FOTOS/sem fotos não enfileira nada.
 */
export async function enfileirarFotosParaProfissional(leadId: string, professionalId: string, leadDeliveryId: string, recipient: string, city?: string): Promise<void> {
  if (!escopoClienteHabilitado()) return;
  const fotos = await prisma.leadFoto.findMany({ where: { leadId, apagadaEm: null }, orderBy: { criadaEm: "asc" }, select: { id: true } });
  if (!fotos.length) return;
  const data: Prisma.OutboundMessageCreateManyInput[] = fotos.map((f) => ({
    key: `escopo-foto:${f.id}:${professionalId}`, recipient, kind: "LEAD_FOTO",
    // leadDeliveryId permite revalidar, na hora do envio, que a entrega do contato A ESTE profissional segue
    // ENTREGUE e o pedido repassável — se a entrega foi revertida (callback failed → fila), a foto não sai.
    payload: { leadFotoId: f.id, leadId, professionalId, leadDeliveryId, city: city ?? "" },
  }));
  await prisma.outboundMessage.createMany({ skipDuplicates: true, data });
}
