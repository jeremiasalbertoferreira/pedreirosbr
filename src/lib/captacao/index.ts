/**
 * Captação sob demanda (fase 15) — orquestração.
 *
 * Fluxo: um pedido autorizado cai numa cidade SEM profissional apto → o outbox enfileira um job CAPTACAO
 * (idempotente por leadId) ao processar o aviso ao operador. Esse job roda fora do caminho do pedido
 * (worker/outbox) e, se houver candidatos, enfileira uma MENSAGEM COMPANHEIRA ao operador com os links
 * wa.me. O aviso ao operador de hoje sai EXATAMENTE igual, sem esperar por nada disto.
 *
 * Tudo aqui é FAIL-SAFE e idempotente: nunca lança para o chamador; candidatos são gravados com chave
 * única; a mensagem companheira entra com skipDuplicates. Nenhuma mensagem é enviada a candidato.
 */
import { randomBytes } from "node:crypto";
import { prisma } from "../db";
import { getCidade } from "../data/cidades";
import { getOficioAtivo } from "../../oficios";
import { normalizarWhatsApp } from "../public-request";
import { podeRepassar } from "../repasse";
import { registrarEventoNegocio } from "../metricas/eventos";
import { captacaoAtiva, captacaoCacheDias, captacaoModeloCobranca } from "./config";
export { captacaoAtiva } from "./config";
import { buscarPlaces, rankear, type CandidatoBruto } from "./places";
import { mensagemOperador, type CandidatoMensagem, type DadosConvite } from "./convite";

/** Estados de entrega que significam "já há profissional cuidando do pedido": não capta. */
const ENTREGA_ATIVA = ["ENVIANDO", "OFERECIDO", "AGUARDANDO_PAGAMENTO", "ENTREGUE"] as const;

/** Nome legível do serviço a partir do slug do pedido (ex.: "muro" → "Construção de muro"). */
export function nomeServico(slug: string): string {
  return getOficioAtivo().servicos.find((s) => s.slug === slug)?.nome ?? slug;
}

/**
 * Cidade/UF a partir do slug do território quando não está na base principal (`getCidade`). Suporta
 * QUALQUER cidade cujo slug siga o padrão "<nome>-<uf>" (ex.: "cidade-nova-sp"). Páginas de UF ("uf-go")
 * não têm cidade → null. O nome sai title-case (sem recuperar acentos, mas honesto e legível).
 */
function cidadeUfDoSlug(slug: string): { nome: string; uf: string } | null {
  if (slug.startsWith("uf-")) return null;
  const m = /^(.+)-([a-z]{2})$/.exec(slug);
  if (!m) return null;
  const nome = m[1].split("-").map((w) => (w ? w[0].toUpperCase() + w.slice(1) : w)).join(" ");
  return { nome, uf: m[2].toUpperCase() };
}

/** Extrai a faixa (min, max em centavos) do resumo do pedido, ex.: "...: R$ 9.398–R$ 12.008 (84 m²)". */
function faixaDoResumo(summary: unknown): { min: number; max: number } | null {
  if (typeof summary !== "string") return null;
  const m = /R\$\s*([\d.]+)\s*[–-]\s*R\$\s*([\d.]+)/.exec(summary);
  if (!m) return null;
  const min = Number(m[1].replace(/\./g, ""));
  const max = Number(m[2].replace(/\./g, ""));
  if (!Number.isFinite(min) || !Number.isFinite(max) || min <= 0 || max <= 0) return null;
  return { min: min * 100, max: max * 100 };
}

/** Monta os dados do convite a partir do pedido (serviço, cidade/UF, tamanho, faixa). */
export function dadosConviteDoLead(lead: {
  servico: string; territorySlug: string; resultado: unknown;
}): (DadosConvite & { servicoSlug: string; territorySlug: string }) | null {
  const cidade = getCidade(lead.territorySlug);
  const loc = cidade ? { nome: cidade.nome, uf: cidade.uf } : cidadeUfDoSlug(lead.territorySlug);
  if (!loc) return null; // sem cidade (ex.: página de UF): não capta
  const resultado = (lead.resultado && typeof lead.resultado === "object" ? lead.resultado as Record<string, unknown> : {});
  const area = Number(resultado.areaM2);
  const faixa = faixaDoResumo(resultado.summary);
  return {
    servico: nomeServico(lead.servico),
    servicoSlug: lead.servico,
    cidade: loc.nome,
    uf: loc.uf,
    territorySlug: lead.territorySlug,
    ...(Number.isFinite(area) && area > 0 ? { tamanho: `${Math.round(area)} m²` } : {}),
    ...(faixa ? { faixaMinCentavos: faixa.min, faixaMaxCentavos: faixa.max } : {}),
  };
}

/**
 * Enfileira o job de captação (idempotente por leadId). Chamado pelo outbox quando o aviso ao operador é
 * de um pedido SEM profissional apto. Nunca lança — a falha aqui jamais afeta o aviso ao operador.
 */
export async function enfileirarCaptacao(leadId: string, operador: string): Promise<void> {
  try {
    await prisma.outboundMessage.createMany({
      skipDuplicates: true,
      data: [{ key: `captacao:lead:${leadId}`, recipient: operador, kind: "CAPTACAO", payload: { leadId } }],
    });
  } catch {
    console.error("[captacao] não foi possível enfileirar o job de captação");
  }
}

/**
 * Lê o cache da busca (dentro do prazo). Devolve os candidatos normalizados E o instante da busca original
 * (base de `conteudoObtidoEm`: dado reaproveitado do cache mantém a data da busca original), ou null
 * (miss/expirado). O teto do cache é 30 dias (fase 16), independentemente de CAPTACAO_CACHE_DIAS maior.
 */
async function lerCache(territorySlug: string, servicoSlug: string): Promise<{ candidatos: CandidatoBruto[]; buscadoEm: Date } | null> {
  const cache = await prisma.captacaoBuscaCache.findUnique({ where: { territorySlug_servico: { territorySlug, servico: servicoSlug } } });
  if (!cache) return null;
  const limite = Date.now() - Math.min(captacaoCacheDias(), 30) * 86400000;
  if (cache.buscadoEm.getTime() < limite) return null;
  const candidatos = Array.isArray(cache.resultados) ? (cache.resultados as unknown as CandidatoBruto[]) : [];
  return { candidatos, buscadoEm: cache.buscadoEm };
}

/** Grava/atualiza o cache da busca (resultados normalizados + instante). Best-effort. */
async function gravarCache(d: { territorySlug: string; servicoSlug: string; cidade: string; uf: string }, resultados: CandidatoBruto[], buscadoEm: Date): Promise<void> {
  const dados = resultados as unknown as object[];
  await prisma.captacaoBuscaCache.upsert({
    where: { territorySlug_servico: { territorySlug: d.territorySlug, servico: d.servicoSlug } },
    create: { territorySlug: d.territorySlug, servico: d.servicoSlug, cidade: d.cidade, uf: d.uf, resultados: dados, buscadoEm },
    update: { cidade: d.cidade, uf: d.uf, resultados: dados, buscadoEm },
  }).catch(() => {});
}

export interface ResultadoCaptacao {
  motivo: "desligada" | "sem_cidade" | "pedido_nao_apto" | "ja_atendido" | "sem_candidatos" | "ok";
  candidatos: number;
}

/**
 * Processa a captação de um pedido (job CAPTACAO). Revalida que o pedido segue sem profissional, busca
 * candidatos (cache ou Places), aplica exclusões/ranking, grava os candidatos e enfileira a mensagem
 * companheira ao operador. NUNCA lança: qualquer falha vira log (sem a chave, sem telefone do cliente).
 */
export async function processarCaptacao(leadId: string): Promise<ResultadoCaptacao> {
  try {
    if (!captacaoAtiva()) return { motivo: "desligada", candidatos: 0 };
    const operador = normalizarWhatsApp(process.env.OWNER_ALERT_WHATSAPP);
    if (!operador) return { motivo: "desligada", candidatos: 0 };

    const lead = await prisma.lead.findUnique({ where: { id: leadId } });
    // Revalida na hora: pedido vivo (consentido, no prazo, não revogado/expirado/apagado), não duplicado.
    if (!lead || !podeRepassar(lead) || lead.deliveryState === "DUPLICATE") return { motivo: "pedido_nao_apto", candidatos: 0 };
    // Contato próprio (/ir): vai só ao dono do link — nunca capta (defesa extra; o ALERT nem é enfileirado).
    if (lead.origem === "link_pedreiro") return { motivo: "pedido_nao_apto", candidatos: 0 };
    // Pedido NOMINAL ainda restrito ao profissional escolhido (sem o SIM do cliente): não sugere outros.
    if (lead.preferredProfessionalId && lead.nominalFallback !== "LIBERADO") return { motivo: "pedido_nao_apto", candidatos: 0 };
    // Já houve (ou há) entrega/oferta a um profissional: não capta — apareceu alguém para o pedido.
    const entrega = await prisma.leadDelivery.findFirst({ where: { leadId, estado: { in: [...ENTREGA_ATIVA] } }, select: { id: true } });
    if (entrega) return { motivo: "ja_atendido", candidatos: 0 };

    const dados = dadosConviteDoLead(lead);
    if (!dados) return { motivo: "sem_cidade", candidatos: 0 };

    // Cache (até 30 dias) ou Places. Só cacheia resultado VÁLIDO (mesmo vazio): uma FALHA (429/5xx/timeout/
    // JSON inválido) não vira cache negativo — tenta de novo na próxima. As exclusões e o ranking são
    // SEMPRE recalculados (profissionais e recusas mudam no tempo), nunca cacheados.
    // `conteudoObtidoEm`: quando o conteúdo do Google desta rodada foi obtido. Busca fresca = agora; cache =
    // a data da busca original (fase 16, base da janela de 30 dias da limpeza — ver limparCaptacaoAntiga).
    const cacheHit = await lerCache(dados.territorySlug, dados.servicoSlug);
    let normalizados: CandidatoBruto[];
    let conteudoObtidoEm: Date;
    if (cacheHit === null) {
      const agora = new Date();
      const res = await buscarPlaces({ servico: dados.servico, cidade: dados.cidade, uf: dados.uf });
      if (!res.ok) return { motivo: "sem_candidatos", candidatos: 0 };
      normalizados = res.candidatos;
      conteudoObtidoEm = agora;
      await gravarCache(dados, normalizados, agora);
    } else {
      normalizados = cacheHit.candidatos;
      conteudoObtidoEm = cacheHit.buscadoEm;
    }
    if (!normalizados.length) return { motivo: "sem_candidatos", candidatos: 0 };

    // Exclui telefones de profissionais já cadastrados, candidatos marcados "recusou" (place_id/telefone)
    // e o próprio telefone do cliente, caso ele apareça entre os resultados do Places.
    const telefones = normalizados.map((c) => c.telefone);
    const placeIds = normalizados.map((c) => c.placeId);
    const telefoneCliente = normalizarWhatsApp(lead.whatsapp);
    const [profs, recusados] = await Promise.all([
      prisma.professional.findMany({ where: { whatsapp: { in: telefones } }, select: { whatsapp: true } }),
      prisma.candidatoCaptacao.findMany({ where: { status: "recusou", OR: [{ telefone: { in: telefones } }, { placeId: { in: placeIds } }] }, select: { telefone: true, placeId: true } }),
    ]);
    const telefonesForaRanking = [...profs.map((p) => p.whatsapp), ...recusados.map((r) => r.telefone), ...(telefoneCliente ? [telefoneCliente] : [])];
    const placeIdsForaRanking = recusados.map((r) => r.placeId);
    const melhores = rankear(normalizados, { telefonesForaRanking, placeIdsForaRanking });
    if (!melhores.length) return { motivo: "sem_candidatos", candidatos: 0 };

    // Grava os candidatos (idempotente por placeId+territorySlug+servico) e recupera o código de cada um.
    const persistidos: CandidatoMensagem[] = [];
    for (const c of melhores) {
      const row = await prisma.candidatoCaptacao.upsert({
        where: { placeId_territorySlug_servico: { placeId: c.placeId, territorySlug: dados.territorySlug, servico: dados.servicoSlug } },
        create: {
          placeId: c.placeId, nome: c.nome, telefone: c.telefone, nota: c.nota, avaliacoes: c.avaliacoes,
          endereco: c.endereco, mapsUri: c.mapsUri, cidade: dados.cidade, uf: dados.uf,
          territorySlug: dados.territorySlug, servico: dados.servicoSlug, leadId,
          codigo: randomBytes(4).toString("hex"), conteudoObtidoEm,
        },
        // Reexecução: atualiza os dados do negócio (inclusive o telefone, se o Places mudou), para o painel
        // e a mensagem usarem o MESMO número. `conteudoObtidoEm` reinicia a janela de 30 dias quando o
        // conteúdo vem de uma busca nova (e a mantém quando vem do cache). status/código/leadId preservados.
        update: { nome: c.nome, telefone: c.telefone, nota: c.nota, avaliacoes: c.avaliacoes, endereco: c.endereco, mapsUri: c.mapsUri, conteudoObtidoEm },
      });
      persistidos.push({ ...c, codigo: row.codigo });
    }

    // Mensagem companheira ao operador (idempotente). Texto livre: fora da janela de 24 h a Meta pode
    // recusar — vira REVIEW pelo fluxo normal do outbox; os candidatos continuam no painel do operador.
    const modelo = captacaoModeloCobranca();
    const texto = mensagemOperador(dados, persistidos, modelo);
    await prisma.outboundMessage.createMany({
      skipDuplicates: true,
      data: [{ key: `captacao-msg:lead:${leadId}`, recipient: operador, kind: "TEXT", payload: { text: texto.slice(0, 3900) } }],
    });
    // Medição (fase 15): registra a captação e o modelo de cobrança usado, sem PII. Nunca quebra o fluxo.
    await registrarEventoNegocio({ tipo: "captacao_sugerida", territorySlug: dados.territorySlug, leadId,
      dados: { modelo, servico: dados.servicoSlug, candidatos: persistidos.length } }).catch(() => {});
    return { motivo: "ok", candidatos: persistidos.length };
  } catch {
    console.error("[captacao] processamento falhou; aviso ao operador segue inalterado");
    return { motivo: "sem_candidatos", candidatos: 0 };
  }
}

/**
 * Drena os jobs CAPTACAO pendentes (kind CAPTACAO). Roda SÓ no worker (/api/internal/jobs), nunca no
 * caminho do webhook: a busca no Places (até 8 s) jamais atrasa a resposta ao cliente nem o aviso ao
 * operador. Claim por job (PENDING → SENDING) para concorrência; processarCaptacao é fail-safe.
 */
export async function processarCaptacoesPendentes(limite = 5): Promise<{ processadas: number }> {
  const pendentes = await prisma.outboundMessage.findMany({
    where: { kind: "CAPTACAO", state: "PENDING", nextAttemptAt: { lte: new Date() } },
    orderBy: { createdAt: "asc" }, take: limite,
  }).catch(() => []);
  let processadas = 0;
  for (const job of pendentes) {
    try {
      const claimed = await prisma.outboundMessage.updateMany({ where: { key: job.key, state: "PENDING" }, data: { state: "SENDING", attempts: { increment: 1 } } });
      if (!claimed.count) continue;
      const payload = job.payload as Record<string, string>;
      await processarCaptacao(String(payload.leadId ?? ""));
      await prisma.outboundMessage.update({ where: { key: job.key }, data: { state: "SENT" } });
      processadas++;
    } catch {
      console.error("[captacao] job de captação falhou; segue adiante");
    }
  }
  return { processadas };
}

/**
 * O pedido ainda merece a mensagem companheira de captação no instante do envio? Revalida vivo, não
 * duplicado, não próprio, não nominal-restrito e sem entrega. Em dúvida (erro de leitura), não bloqueia o
 * envio — a companheira não leva PII do cliente. Usado pelo outbox para não enviar sugestão de pedido
 * que já foi atendido/cancelado entre a busca e o envio.
 */
export async function captacaoAindaValida(leadId: string): Promise<boolean> {
  try {
    const lead = await prisma.lead.findUnique({ where: { id: leadId } });
    if (!lead || !podeRepassar(lead) || lead.deliveryState === "DUPLICATE") return false;
    if (lead.origem === "link_pedreiro") return false;
    if (lead.preferredProfessionalId && lead.nominalFallback !== "LIBERADO") return false;
    const entrega = await prisma.leadDelivery.findFirst({ where: { leadId, estado: { in: [...ENTREGA_ATIVA] } }, select: { id: true } });
    return !entrega;
  } catch {
    return true;
  }
}

/** Retenção do conteúdo do Google na captação (fase 16): 30 dias. Teto fixo, não configurável para cima. */
export const CAPTACAO_RETENCAO_DIAS = 30;

/**
 * Valores de "apagado" para o conteúdo derivado do Google numa linha de candidato (fase 16). A linha
 * CONTINUA existindo (place_id, status, datas e as chaves do PEDIDO — territorySlug/servico/cidade/uf),
 * mas sem NENHUM dado do Google: nada de nome, telefone, nota, avaliações, endereço ou mapsUri.
 */
const CONTEUDO_GOOGLE_APAGADO = { nome: "", telefone: "", nota: null, avaliacoes: 0, endereco: null, mapsUri: null } as const;

/**
 * Limpeza periódica (worker) — RETENÇÃO fase 16. Idempotente, em lotes via updateMany, NUNCA lança:
 *
 * 1. Cache (`CaptacaoBuscaCache`) com mais de 30 dias é apagado (teto fixo; CAPTACAO_CACHE_DIAS maior não
 *    estende além de 30).
 * 2. Candidatos que NÃO viraram cadastro (sugerido/contatado/recusou) perdem TODO o conteúdo do Google
 *    quando ele foi obtido há mais de 30 dias — contado por `conteudoObtidoEm`, ou por `createdAt` nas
 *    linhas antigas (anteriores à fase 16) sem essa data. Fica só place_id/status/datas/chaves do pedido.
 * 3. Candidatos `cadastrado` que ainda tenham sobrado conteúdo do Google são limpos de imediato (os dados
 *    passam a vir do cadastro do profissional, via professionalId — ver marcarCandidatoCadastrado).
 *
 * O guarda `telefone: { not: "" }` evita reescrever linhas já limpas (idempotência) e faz a contagem
 * refletir só o que foi limpo AGORA. A dedup do recusou segue funcionando por place_id depois da limpeza.
 */
export async function limparCaptacaoAntiga(agora: Date = new Date()): Promise<void> {
  try {
    const cacheDias = Math.min(captacaoCacheDias(), CAPTACAO_RETENCAO_DIAS);
    const cacheLimite = new Date(agora.getTime() - cacheDias * 86400000);
    await prisma.captacaoBuscaCache.deleteMany({ where: { buscadoEm: { lt: cacheLimite } } });

    const limite = new Date(agora.getTime() - CAPTACAO_RETENCAO_DIAS * 86400000);
    const naoCadastrado = ["sugerido", "contatado", "recusou"];
    // (2a) obtenção conhecida (conteudoObtidoEm) há mais de 30 dias. `lt` já exclui linhas com data nula.
    const porObtido = await prisma.candidatoCaptacao.updateMany({
      where: { status: { in: naoCadastrado }, telefone: { not: "" }, conteudoObtidoEm: { lt: limite } },
      data: { ...CONTEUDO_GOOGLE_APAGADO },
    });
    // (2b) linhas antigas sem conteudoObtidoEm: conservador, conta a partir de createdAt.
    const porCreated = await prisma.candidatoCaptacao.updateMany({
      where: { status: { in: naoCadastrado }, telefone: { not: "" }, conteudoObtidoEm: null, createdAt: { lt: limite } },
      data: { ...CONTEUDO_GOOGLE_APAGADO },
    });
    // (3) cadastrados com conteúdo residual do Google: limpa já (independe dos 30 dias).
    const cadastrados = await prisma.candidatoCaptacao.updateMany({
      where: { status: "cadastrado", telefone: { not: "" } },
      data: { ...CONTEUDO_GOOGLE_APAGADO },
    });
    const limpos = porObtido.count + porCreated.count + cadastrados.count;
    if (limpos > 0) console.log(`[captacao] retenção: conteúdo do Google removido de ${limpos} candidato(s)`);
  } catch {
    console.error("[captacao] limpeza periódica falhou");
  }
}

/**
 * Quando um profissional se cadastra/confirma com telefone igual ao de um candidato, marca o candidato
 * como "cadastrado" (best-effort). `whatsapp` é a forma canônica nacional (a mesma de CandidatoCaptacao).
 *
 * Fase 16: ao vincular, a linha passa a guardar SÓ o vínculo com o cadastro (professionalId) — os dados
 * do profissional vêm do cadastro dele, não do Google — e o conteúdo do Google é REMOVIDO de imediato
 * (best-effort; a limpeza do worker cobre o que sobrar). O vínculo por `telefone` ainda achou a linha: a
 * busca pelo telefone roda ANTES da escrita que o apaga. Nunca lança — jamais atrapalha o cadastro.
 */
export async function marcarCandidatoCadastrado(whatsapp: string): Promise<void> {
  try {
    const prof = await prisma.professional.findUnique({ where: { whatsapp }, select: { id: true } });
    await prisma.candidatoCaptacao.updateMany({
      where: { telefone: whatsapp, status: { in: ["sugerido", "contatado"] } },
      data: { status: "cadastrado", ...(prof ? { professionalId: prof.id } : {}), ...CONTEUDO_GOOGLE_APAGADO },
    });
  } catch {
    console.error("[captacao] não foi possível marcar candidato como cadastrado");
  }
}
