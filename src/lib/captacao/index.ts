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
import { captacaoAtiva, captacaoCacheDias, captacaoModeloCobranca } from "./config";
import { buscarPlaces, rankear, type CandidatoBruto } from "./places";
import { mensagemOperador, type CandidatoMensagem, type DadosConvite } from "./convite";

/** Estados de entrega que significam "já há profissional cuidando do pedido": não capta. */
const ENTREGA_ATIVA = ["ENVIANDO", "OFERECIDO", "AGUARDANDO_PAGAMENTO", "ENTREGUE"] as const;

/** Nome legível do serviço a partir do slug do pedido (ex.: "muro" → "Construção de muro"). */
function nomeServico(slug: string): string {
  return getOficioAtivo().servicos.find((s) => s.slug === slug)?.nome ?? slug;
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
  if (!cidade) return null; // só captamos para cidade conhecida (pedido autorizado sempre tem cidade)
  const resultado = (lead.resultado && typeof lead.resultado === "object" ? lead.resultado as Record<string, unknown> : {});
  const area = Number(resultado.areaM2);
  const faixa = faixaDoResumo(resultado.summary);
  return {
    servico: nomeServico(lead.servico),
    servicoSlug: lead.servico,
    cidade: cidade.nome,
    uf: cidade.uf,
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

/** Lê o cache da busca (dentro do prazo). Devolve os candidatos normalizados, ou null (miss/expirado). */
async function lerCache(territorySlug: string, servicoSlug: string): Promise<CandidatoBruto[] | null> {
  const cache = await prisma.captacaoBuscaCache.findUnique({ where: { territorySlug_servico: { territorySlug, servico: servicoSlug } } });
  if (!cache) return null;
  const limite = Date.now() - captacaoCacheDias() * 86400000;
  if (cache.buscadoEm.getTime() < limite) return null;
  return Array.isArray(cache.resultados) ? (cache.resultados as unknown as CandidatoBruto[]) : [];
}

/** Grava/atualiza o cache da busca (resultados normalizados + instante). Best-effort. */
async function gravarCache(d: { territorySlug: string; servicoSlug: string; cidade: string; uf: string }, resultados: CandidatoBruto[]): Promise<void> {
  const dados = resultados as unknown as object[];
  await prisma.captacaoBuscaCache.upsert({
    where: { territorySlug_servico: { territorySlug: d.territorySlug, servico: d.servicoSlug } },
    create: { territorySlug: d.territorySlug, servico: d.servicoSlug, cidade: d.cidade, uf: d.uf, resultados: dados, buscadoEm: new Date() },
    update: { cidade: d.cidade, uf: d.uf, resultados: dados, buscadoEm: new Date() },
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
    // Já houve (ou há) entrega/oferta a um profissional: não capta — apareceu alguém para o pedido.
    const entrega = await prisma.leadDelivery.findFirst({ where: { leadId, estado: { in: [...ENTREGA_ATIVA] } }, select: { id: true } });
    if (entrega) return { motivo: "ja_atendido", candidatos: 0 };

    const dados = dadosConviteDoLead(lead);
    if (!dados) return { motivo: "sem_cidade", candidatos: 0 };

    // Cache (30 dias) ou Places. As exclusões e o ranking são SEMPRE recalculados (profissionais e recusas
    // mudam no tempo), nunca cacheados.
    let normalizados = await lerCache(dados.territorySlug, dados.servicoSlug);
    if (normalizados === null) {
      normalizados = await buscarPlaces({ servico: dados.servico, cidade: dados.cidade, uf: dados.uf });
      await gravarCache(dados, normalizados);
    }
    if (!normalizados.length) return { motivo: "sem_candidatos", candidatos: 0 };

    // Exclui telefones de profissionais já cadastrados e candidatos marcados "recusou" (place_id/telefone).
    const telefones = normalizados.map((c) => c.telefone);
    const placeIds = normalizados.map((c) => c.placeId);
    const [profs, recusados] = await Promise.all([
      prisma.professional.findMany({ where: { whatsapp: { in: telefones } }, select: { whatsapp: true } }),
      prisma.candidatoCaptacao.findMany({ where: { status: "recusou", OR: [{ telefone: { in: telefones } }, { placeId: { in: placeIds } }] }, select: { telefone: true, placeId: true } }),
    ]);
    const telefonesForaRanking = [...profs.map((p) => p.whatsapp), ...recusados.map((r) => r.telefone)];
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
          codigo: randomBytes(4).toString("hex"),
        },
        // Reexecução: atualiza só os dados do negócio; status/código/leadId originais são preservados.
        update: { nome: c.nome, nota: c.nota, avaliacoes: c.avaliacoes, endereco: c.endereco, mapsUri: c.mapsUri },
      });
      persistidos.push({ ...c, codigo: row.codigo });
    }

    // Mensagem companheira ao operador (idempotente). Texto livre: fora da janela de 24 h a Meta pode
    // recusar — vira REVIEW pelo fluxo normal do outbox; os candidatos continuam no painel do operador.
    const texto = mensagemOperador(dados, persistidos, captacaoModeloCobranca());
    await prisma.outboundMessage.createMany({
      skipDuplicates: true,
      data: [{ key: `captacao-msg:lead:${leadId}`, recipient: operador, kind: "TEXT", payload: { text: texto.slice(0, 3900) } }],
    });
    return { motivo: "ok", candidatos: persistidos.length };
  } catch {
    console.error("[captacao] processamento falhou; aviso ao operador segue inalterado");
    return { motivo: "sem_candidatos", candidatos: 0 };
  }
}

/**
 * Quando um profissional se cadastra/confirma com telefone igual ao de um candidato, marca o candidato
 * como "cadastrado" (best-effort). `whatsapp` é a forma canônica nacional (a mesma de CandidatoCaptacao).
 * Nunca lança — jamais atrapalha o cadastro.
 */
export async function marcarCandidatoCadastrado(whatsapp: string): Promise<void> {
  try {
    await prisma.candidatoCaptacao.updateMany({
      where: { telefone: whatsapp, status: { in: ["sugerido", "contatado"] } },
      data: { status: "cadastrado" },
    });
  } catch {
    console.error("[captacao] não foi possível marcar candidato como cadastrado");
  }
}
