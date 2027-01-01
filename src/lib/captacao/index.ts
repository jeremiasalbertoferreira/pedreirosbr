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
import { Prisma } from "@prisma/client";
import { prisma } from "../db";
import { getCidade } from "../data/cidades";
import { getOficioAtivo, SITE_URL } from "../../oficios";
import { normalizarWhatsApp } from "../public-request";
import { podeRepassar } from "../repasse";
import { registrarEventoNegocio } from "../metricas/eventos";
import { COORDENADAS } from "../data/coordenadas";
import { captacaoAtiva, captacaoCacheDias, captacaoModeloCobranca, recrutamentoAtivo } from "./config";
export { captacaoAtiva } from "./config";
import { buscarPlaces, rankear, filtrarPorLocalidade, type CandidatoBruto, type CoordCidade } from "./places";
import { mensagemOperador, listaCandidatosOperador, sanitizarParametroMeta, type CandidatoMensagem, type DadosConvite, type EstadoConvite } from "./convite";
import { saidaDuravel } from "./pseudonimo";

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

/** Payload da lista ao operador pelo modelo (kind CAPTACAO_OP). 4 parâmetros do modelo + texto de fallback. */
export interface PayloadOperador {
  servico: string;   // {{1}} — serviço legível
  cidadeUf: string;  // {{2}} — Cidade/UF
  lista: string;     // {{3}} — candidatos numa linha só, truncado por candidato inteiro (~700)
  painelUrl: string; // {{4}} — link do painel
  texto: string;     // fallback em texto livre (mensagem companheira), tentado 1x se o modelo falhar
  candidatoIds: string[]; // fase 22: ids EXATOS da lista original (reconstrução/exclusões no envio)
}

/** Monta os parâmetros do modelo captacao_candidatos_operador + o texto livre de fallback. */
export function montarPayloadOperador(dados: DadosConvite & { servicoSlug?: string }, candidatos: CandidatoMensagem[], modelo = captacaoModeloCobranca()): PayloadOperador {
  return {
    servico: sanitizarParametroMeta(dados.servico).slice(0, 120) || "Serviço",
    cidadeUf: sanitizarParametroMeta(`${dados.cidade}/${dados.uf}`).slice(0, 120) || "—",
    lista: listaCandidatosOperador(candidatos),
    painelUrl: `${SITE_URL}/admin/painel`,
    texto: mensagemOperador(dados, candidatos, modelo).slice(0, 3900),
    candidatoIds: candidatos.map((c) => c.id).filter((x): x is string => typeof x === "string"),
  };
}

/**
 * Exclusões da lista ao operador, REAPLICADAS a partir do banco no momento de montar a lista — as mesmas do
 * ranking da captação, mais a saída durável. Tira da lista quem:
 *  - pediu SAÍDA no número de recrutamento (registro durável, por telefone ou place_id), mesmo que a linha
 *    deste serviço ainda esteja em aberto;
 *  - tem OUTRA linha terminal (recusou/cadastrado/saiu) com o mesmo telefone ou place_id;
 *  - já é profissional cadastrado;
 *  - é o próprio cliente do pedido (quando o cliente também é um negócio do Places).
 * Lança se alguma consulta falhar: em dúvida, a lista não sai com quem pode ter pedido para não ser abordado.
 */
async function excluirDaListaOperador<T extends { placeId: string; telefone: string }>(rows: T[], telefoneCliente: string | null): Promise<T[]> {
  if (!rows.length) return rows;
  const telefones = [...new Set(rows.map((r) => r.telefone).filter(Boolean))];
  const placeIds = [...new Set(rows.map((r) => r.placeId))];
  const [saida, terminais, profs] = await Promise.all([
    saidaDuravel(rows),
    prisma.candidatoCaptacao.findMany({
      where: { status: { in: ["recusou", "cadastrado", "saiu"] }, OR: [{ telefone: { in: telefones } }, { placeId: { in: placeIds } }] },
      select: { telefone: true, placeId: true },
    }),
    prisma.professional.findMany({ where: { whatsapp: { in: telefones } }, select: { whatsapp: true } }),
  ]);
  const foraTel = new Set<string>([...saida.telefones, ...terminais.map((t) => t.telefone).filter(Boolean), ...profs.map((p) => p.whatsapp)]);
  if (telefoneCliente) foraTel.add(telefoneCliente);
  const foraPlace = new Set<string>([...saida.placeIds, ...terminais.map((t) => t.placeId)]);
  return rows.filter((r) => !foraTel.has(r.telefone) && !foraPlace.has(r.placeId));
}

/**
 * Reconstrói o payload da lista ao operador a partir do banco (candidatos ainda COM conteúdo). Devolve
 * também a data de obtenção (base dos 30 dias). null quando o pedido não dá cidade ou não há candidato com
 * conteúdo. Usado na recuperação única das companheiras em REVIEW (fase 17).
 */
async function montarPayloadOperadorDeDB(leadId: string): Promise<{ payload: PayloadOperador; conteudoObtidoEm: Date } | null> {
  const lead = await prisma.lead.findUnique({ where: { id: leadId } });
  if (!lead) return null;
  const dados = dadosConviteDoLead(lead);
  if (!dados) return null;
  const encontrados = await prisma.candidatoCaptacao.findMany({
    where: { territorySlug: dados.territorySlug, servico: dados.servicoSlug, status: { in: ["sugerido", "contatado"] }, telefone: { not: "" } },
    orderBy: { updatedAt: "desc" }, take: 20,
  });
  // A busca é por território/serviço (as linhas são compartilhadas entre pedidos): sem reaplicar as exclusões,
  // o aviso recuperado podia trazer o telefone do próprio cliente ou alguém que pediu saída.
  const rows = await excluirDaListaOperador(encontrados, normalizarWhatsApp(lead.whatsapp));
  const persistidos: CandidatoMensagem[] = rows.map((c) => ({
    placeId: c.placeId, nome: c.nome, telefone: c.telefone, celular: c.telefone.length === 11,
    nota: c.nota, avaliacoes: c.avaliacoes, endereco: c.endereco, mapsUri: c.mapsUri, codigo: c.codigo, id: c.id,
  }));
  if (!persistidos.length) return null;
  const persistidosRank = rankear(persistidos as unknown as CandidatoBruto[]).map((c) =>
    persistidos.find((p) => p.placeId === c.placeId)!);
  const conteudoObtidoEm = rows.reduce<Date>((min, c) => {
    const d = c.conteudoObtidoEm ?? c.createdAt;
    return d < min ? d : min;
  }, new Date());
  return { payload: montarPayloadOperador(dados, persistidosRank), conteudoObtidoEm };
}

/**
 * Estado do convite automático de um candidato (fase 22), a partir do seu status e do estado do job
 * RECRUTAMENTO no outbox. Prioriza o sinal mais forte: já respondeu (interessado) ou convite saiu
 * (SENT/DELIVERED, ou status convidado sem job vivo) → "enviado"; PENDING/SENDING → "em_fila"; REVIEW
 * (falha no envio) ou sem convite → "nenhum" (abordagem manual). Pura e exportada para teste.
 */
export function classificarEstadoConvite(status: string | undefined, jobState: string | undefined, ativo = true, conviteStatus?: string | null): EstadoConvite {
  if (status === "interessado") return "enviado";
  // Convite tentado com resultado ambíguo (a Meta pode ter aceitado): NÃO vira abordagem manual.
  if (conviteStatus === "INCERTO" && status === "convidado") return "incerto";
  if (jobState === "SENT" || jobState === "DELIVERED") return "enviado"; // já saiu, independe da flag atual
  // Job pendente só é "em fila" se o recrutamento SEGUE ativo; desligado, não vai sair → abordagem manual.
  if (jobState === "PENDING" || jobState === "SENDING") return ativo ? "em_fila" : "nenhum";
  if (jobState === "REVIEW") return "nenhum"; // falha no envio → manual
  if (status === "convidado") return "enviado";
  return "nenhum";
}

/** Mapa candidatoId → estado do convite automático, lendo status do candidato e job recrut:cand:<id>. */
export async function estadosConviteCandidatos(candidatoIds: string[]): Promise<Map<string, EstadoConvite>> {
  const mapa = new Map<string, EstadoConvite>();
  if (!candidatoIds.length) return mapa;
  const ativo = recrutamentoAtivo();
  const [cands, jobs] = await Promise.all([
    prisma.candidatoCaptacao.findMany({ where: { id: { in: candidatoIds } }, select: { id: true, status: true, conviteStatus: true } }),
    prisma.outboundMessage.findMany({ where: { key: { in: candidatoIds.map((id) => `recrut:cand:${id}`) } }, select: { key: true, state: true } }),
  ]);
  const statusPorId = new Map(cands.map((c) => [c.id, c.status]));
  const conviteStatusPorId = new Map(cands.map((c) => [c.id, c.conviteStatus]));
  const jobPorId = new Map(jobs.map((j) => [j.key.slice("recrut:cand:".length), j.state]));
  for (const id of candidatoIds) mapa.set(id, classificarEstadoConvite(statusPorId.get(id), jobPorId.get(id), ativo, conviteStatusPorId.get(id)));
  return mapa;
}

export interface ListaOperadorAtualizada {
  lista: string;
  texto: string;
  algumAutomatico: boolean;
  /** ids dos candidatos que ESTE aviso apresenta para abordagem manual (estado "nenhum"). */
  manuaisIds: string[];
  /** true quando havia candidatos na lista original mas nenhum é mais válido (todos saíram/limparam). */
  vazio: boolean;
}

/**
 * Reconstrói a lista ao operador REFLETINDO o estado REAL do recrutamento no momento do envio (fase 22) e
 * REAPLICANDO as exclusões da captação original: usa os `candidatoIds` EXATOS gravados no CAPTACAO_OP (nunca
 * mistura candidatos de outros pedidos nem reintroduz o telefone do cliente), descarta quem saiu/recusou/
 * cadastrou (opt-out) e quem já teve o conteúdo limpo (`telefone = ""`). Devolve `vazio=true` quando a lista
 * válida ficou sem ninguém (o outbox então cancela o aviso) e `null` quando não dá para reconstruir (sem
 * cidade). Sem `candidatoIds` (jobs legados), cai no filtro por território/serviço, excluindo o telefone do
 * cliente. `algumAutomatico=false` quando ninguém teve convite automático (saída manual idêntica à de sempre).
 */
export async function montarListaOperadorAtualizada(leadId: string, candidatoIds?: string[]): Promise<ListaOperadorAtualizada | null> {
  const lead = await prisma.lead.findUnique({ where: { id: leadId } });
  if (!lead) return null;
  const dados = dadosConviteDoLead(lead);
  if (!dados) return null;
  // Status elegíveis para a lista: nunca saiu/recusou/cadastrou (opt-out/terminal) nem conteúdo limpo.
  const statusVivos = { in: ["sugerido", "contatado", "convidado", "interessado"] };
  const ids = Array.isArray(candidatoIds) ? candidatoIds.filter((x): x is string => typeof x === "string") : [];
  let rows;
  let tinhaIds = false;
  if (ids.length) {
    tinhaIds = true;
    rows = await prisma.candidatoCaptacao.findMany({ where: { id: { in: ids }, status: statusVivos, telefone: { not: "" } } });
  } else {
    // Legado (job sem candidatoIds): filtra por território/serviço e EXCLUI o telefone do cliente.
    const clienteTel = normalizarWhatsApp(lead.whatsapp);
    rows = await prisma.candidatoCaptacao.findMany({
      where: { territorySlug: dados.territorySlug, servico: dados.servicoSlug, status: statusVivos,
        AND: [{ telefone: { not: "" } }, ...(clienteTel ? [{ telefone: { not: clienteTel } }] : [])] },
      orderBy: { updatedAt: "desc" }, take: 20,
    });
  }
  // Reaplica de verdade as exclusões (saída durável, outra linha terminal, já profissional, o próprio cliente):
  // o status da linha sozinho não basta — quem respondeu SAIR num pedido de outro serviço tem aqui uma linha
  // ainda "sugerido". Falha na consulta propaga (o outbox adia o aviso em vez de arriscar).
  const tinhaLinhas = rows.length > 0;
  rows = await excluirDaListaOperador(rows, normalizarWhatsApp(lead.whatsapp));
  // Havia lista original (ids) mas ninguém válido restou → cancelar o aviso.
  if (!rows.length) return (tinhaIds || tinhaLinhas) ? { lista: "", texto: "", algumAutomatico: false, manuaisIds: [], vazio: true } : null;
  const estados = await estadosConviteCandidatos(rows.map((c) => c.id));
  const brutos = rows.map((c) => ({
    placeId: c.placeId, nome: c.nome, telefone: c.telefone, celular: c.telefone.length === 11,
    nota: c.nota, avaliacoes: c.avaliacoes, endereco: c.endereco, mapsUri: c.mapsUri,
  })) as unknown as CandidatoBruto[];
  const porPlace = new Map(rows.map((r) => [r.placeId, r]));
  const candidatos: CandidatoMensagem[] = rankear(brutos).map((c) => {
    const row = porPlace.get(c.placeId)!;
    return {
      placeId: row.placeId, nome: row.nome, telefone: row.telefone, celular: row.telefone.length === 11,
      nota: row.nota, avaliacoes: row.avaliacoes, endereco: row.endereco, mapsUri: row.mapsUri,
      codigo: row.codigo, id: row.id, conviteEstado: estados.get(row.id) ?? "nenhum",
    };
  });
  const algumAutomatico = candidatos.some((c) => (c.conviteEstado ?? "nenhum") !== "nenhum");
  return {
    lista: listaCandidatosOperador(candidatos),
    texto: mensagemOperador(dados, candidatos, captacaoModeloCobranca()).slice(0, 3900),
    algumAutomatico,
    manuaisIds: candidatos.filter((c) => (c.conviteEstado ?? "nenhum") === "nenhum").map((c) => c.id).filter((x): x is string => typeof x === "string"),
    vazio: false,
  };
}

/** Estados do aviso CAPTACAO_OP em que a lista foi (ou pode ter sido) vista pelo operador. PENDING não conta. */
const AVISO_APRESENTADO = ["SENDING", "SENT", "DELIVERED", "REVIEW"] as const;

/**
 * Este candidato já foi apresentado ao operador para ABORDAGEM MANUAL em algum aviso enviado (ou possivelmente
 * enviado)? O outbox grava os ids em `payload.manuais` ANTES de enviar o aviso. Quem foi apresentado assim
 * NUNCA recebe o convite automático depois: é a trava de "uma abordagem por candidato" quando a fila do
 * convite falha numa execução e volta na seguinte. LANÇA se a consulta falhar (quem chama não contata na dúvida).
 */
export async function apresentadoComoManual(candidatoId: string): Promise<boolean> {
  const r = await prisma.outboundMessage.findFirst({
    where: { kind: "CAPTACAO_OP", state: { in: [...AVISO_APRESENTADO] }, payload: { path: ["manuais"], array_contains: [candidatoId] } },
    select: { key: true },
  });
  return !!r;
}

/**
 * Recuperação ÚNICA (fase 17): companheiras em REVIEW (texto, chave captacao-msg:*, do legado fase 15/16)
 * criadas nos últimos 7 dias, cujo pedido segue aberto/sem profissional e cujos candidatos ainda têm
 * conteúdo, são reenfileiradas UMA vez pelo caminho do MODELO (chave nova captacao-op:lead:<leadId>,
 * idempotente — skipDuplicates). A companheira antiga é marcada SENT para nunca repetir. Sem PII no evento.
 */
export async function recuperarListaOperador(limite = 50): Promise<{ recuperadas: number }> {
  const operador = normalizarWhatsApp(process.env.OWNER_ALERT_WHATSAPP);
  if (!operador) return { recuperadas: 0 };
  const seteDias = new Date(Date.now() - 7 * 86400000);
  const emReview = await prisma.outboundMessage.findMany({
    where: { kind: "TEXT", state: "REVIEW", key: { startsWith: "captacao-msg:lead:" }, createdAt: { gte: seteDias } },
    take: limite,
  }).catch(() => []);
  let recuperadas = 0;
  for (const msg of emReview) {
    try {
      const leadId = msg.key.split(":")[2];
      if (!leadId || !(await captacaoAindaValida(leadId))) continue;
      const montado = await montarPayloadOperadorDeDB(leadId);
      if (!montado) continue;
      const r = await prisma.outboundMessage.createMany({
        skipDuplicates: true,
        data: [{ key: `captacao-op:lead:${leadId}`, recipient: operador, kind: "CAPTACAO_OP", payload: { leadId, ...montado.payload }, createdAt: montado.conteudoObtidoEm }],
      });
      // Nunca repetir para o mesmo pedido: a antiga sai do conjunto de recuperação (SENT) mesmo se já existia a captacao-op.
      await prisma.outboundMessage.update({ where: { key: msg.key }, data: { state: "SENT" } }).catch(() => {});
      if (r.count) { recuperadas++; await registrarEventoNegocio({ tipo: "captacao_operador_recuperado", leadId }).catch(() => {}); }
    } catch { console.error("[captacao] recuperação da lista ao operador falhou para uma mensagem"); }
  }
  return { recuperadas };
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
    const coord = COORDENADAS[dados.territorySlug];
    const coordCidade: CoordCidade | null = coord ? { lat: coord.lat, lon: coord.lon } : null;
    const cacheHit = await lerCache(dados.territorySlug, dados.servicoSlug);
    let normalizados: CandidatoBruto[];
    let conteudoObtidoEm: Date;
    if (cacheHit === null) {
      const agora = new Date();
      const res = await buscarPlaces({ servico: dados.servico, cidade: dados.cidade, uf: dados.uf, coordCidade });
      if (!res.ok) return { motivo: "sem_candidatos", candidatos: 0 };
      normalizados = res.candidatos;
      conteudoObtidoEm = agora;
      await gravarCache(dados, normalizados, agora);
    } else {
      normalizados = cacheHit.candidatos;
      conteudoObtidoEm = cacheHit.buscadoEm;
    }
    // Fase 17: reaplica o filtro de localidade na LEITURA — o cache legado (fase 15/16) pode ter guardado
    // resultados aceitos só pelo token da UF; aqui eles caem pela regra nova (cidade por palavra ou ≤40 km).
    // Em busca fresca é idempotente (já filtrado no buscarPlaces).
    normalizados = filtrarPorLocalidade(normalizados, dados.cidade, dados.uf, coordCidade);
    if (!normalizados.length) return { motivo: "sem_candidatos", candidatos: 0 };

    // Exclui telefones de profissionais já cadastrados, candidatos TERMINAIS (recusou OU cadastrado, por
    // place_id/telefone) e o próprio telefone do cliente, caso ele apareça entre os resultados do Places.
    // Incluir `cadastrado` pelo place_id impede repovoar uma linha já cadastrada quando o Places devolve o
    // MESMO place_id com telefone diferente (o filtro por telefone do profissional não pegaria esse caso).
    const telefones = normalizados.map((c) => c.telefone);
    const placeIds = normalizados.map((c) => c.placeId);
    const telefoneCliente = normalizarWhatsApp(lead.whatsapp);
    // `saiu` entra nos terminais, e a saída durável (RecrutamentoContato) também: quem respondeu SAIR não volta
    // a ser sugerido ao operador num pedido de outro serviço ou de cidade vizinha.
    const [profs, terminais, saida] = await Promise.all([
      prisma.professional.findMany({ where: { whatsapp: { in: telefones } }, select: { whatsapp: true } }),
      prisma.candidatoCaptacao.findMany({ where: { status: { in: ["recusou", "cadastrado", "saiu"] }, OR: [{ telefone: { in: telefones } }, { placeId: { in: placeIds } }] }, select: { telefone: true, placeId: true } }),
      saidaDuravel(normalizados),
    ]);
    const telefonesForaRanking = [...profs.map((p) => p.whatsapp), ...terminais.map((t) => t.telefone).filter(Boolean), ...saida.telefones, ...(telefoneCliente ? [telefoneCliente] : [])];
    const placeIdsForaRanking = [...terminais.map((t) => t.placeId), ...saida.placeIds];
    const melhores = rankear(normalizados, { telefonesForaRanking, placeIdsForaRanking });
    if (!melhores.length) return { motivo: "sem_candidatos", candidatos: 0 };

    // Grava os candidatos e recupera o código de cada um. SEGURO EM CORRIDA com um cadastro/recusa:
    // - `updateMany` só mexe em linhas AINDA em aberto (sugerido/contatado): nunca repovoa o conteúdo de uma
    //   linha que virou terminal entre o ranking e a gravação.
    // - `createMany skipDuplicates` cria só o que não existe (idempotente pelo índice único), sem tocar
    //   linhas existentes (terminais inclusive).
    // - só entra na companheira quem está em aberto depois da gravação (nunca um terminal).
    const persistidos: CandidatoMensagem[] = [];
    for (const c of melhores) {
      const chave = { placeId: c.placeId, territorySlug: dados.territorySlug, servico: dados.servicoSlug };
      const conteudo = { nome: c.nome, telefone: c.telefone, nota: c.nota, avaliacoes: c.avaliacoes, endereco: c.endereco, mapsUri: c.mapsUri, conteudoObtidoEm };
      // Reexecução: atualiza os dados do negócio (inclusive o telefone, se o Places mudou) só em aberto.
      // `conteudoObtidoEm` reinicia a janela de 30 dias com busca nova (e a mantém quando vem do cache).
      await prisma.candidatoCaptacao.updateMany({ where: { ...chave, status: { in: ["sugerido", "contatado"] } }, data: conteudo });
      await prisma.candidatoCaptacao.createMany({
        skipDuplicates: true,
        data: [{ ...chave, ...conteudo, cidade: dados.cidade, uf: dados.uf, leadId, codigo: randomBytes(4).toString("hex") }],
      });
      const row = await prisma.candidatoCaptacao.findUnique({ where: { placeId_territorySlug_servico: chave }, select: { id: true, codigo: true, status: true } });
      if (row && (row.status === "sugerido" || row.status === "contatado")) persistidos.push({ ...c, codigo: row.codigo, id: row.id });
    }
    if (!persistidos.length) return { motivo: "sem_candidatos", candidatos: 0 };

    // Lista ao operador (fase 17): sai pelo MODELO captacao_candidatos_operador (do número oficial), que
    // funciona FORA da janela de 24 h. O job carrega os 4 parâmetros do modelo E o texto livre de fallback
    // (tentado uma vez se o modelo falhar de forma não retentável). `createdAt` = `conteudoObtidoEm`: carrega
    // nomes/telefones do Places e expira pela OBTENÇÃO (30 dias) — ver limparCaptacaoAntiga e o guarda do outbox.
    const modelo = captacaoModeloCobranca();
    const payloadOp = montarPayloadOperador(dados, persistidos, modelo);
    await prisma.outboundMessage.createMany({
      skipDuplicates: true,
      data: [{ key: `captacao-op:lead:${leadId}`, recipient: operador, kind: "CAPTACAO_OP", payload: { leadId, ...payloadOp }, createdAt: conteudoObtidoEm }],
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

/**
 * Validação ESTRITA para o recrutamento (fase 17), usada no enfileiramento e no envio. Mais rígida que
 * captacaoAindaValida (usada só para a lista ao operador): em DÚVIDA (erro de leitura) NÃO contata (defere),
 * exige o pedido explicitamente AGUARDANDO profissional, sem entrega ativa, não próprio e NÃO nominal
 * (mesmo com fallback liberado — a spec exclui nominais do recrutamento).
 */
export async function pedidoAbertoParaRecrutamento(leadId: string): Promise<boolean> {
  try {
    const lead = await prisma.lead.findUnique({ where: { id: leadId } });
    if (!lead || !podeRepassar(lead)) return false;
    if (lead.deliveryState !== "WAITING_PROFESSIONAL") return false; // só aguardando profissional
    if (lead.origem === "link_pedreiro") return false;              // contato próprio nunca capta
    if (lead.preferredProfessionalId) return false;                 // nominal fica fora do recrutamento
    const entrega = await prisma.leadDelivery.findFirst({ where: { leadId, estado: { in: [...ENTREGA_ATIVA] } }, select: { id: true } });
    return !entrega;
  } catch {
    return false; // em dúvida, não contata
  }
}

/**
 * Há candidato TERMINAL (recusou/cadastrado/saiu) com o mesmo placeId OU telefone? Replica, para o
 * recrutamento, as exclusões do ranking — assim uma outra linha recusada/cadastrada/saída com o mesmo
 * lugar ou telefone impede o convite, não só a linha atual.
 */
export async function candidatoTerminalExiste(placeId: string, telefone: string): Promise<boolean> {
  try {
    const r = await prisma.candidatoCaptacao.findFirst({
      where: { status: { in: ["recusou", "cadastrado", "saiu"] }, OR: [{ placeId }, ...(telefone ? [{ telefone }] : [])] },
      select: { id: true },
    });
    return !!r;
  } catch {
    return true; // em dúvida, não contata
  }
}

/** Retenção do conteúdo do Google na captação (fase 16): 30 dias. Teto fixo, não configurável para cima. */
export const CAPTACAO_RETENCAO_DIAS = 30;

/**
 * Valores de "apagado" para o conteúdo derivado do Google numa linha de candidato (fase 16). A linha
 * CONTINUA existindo (place_id, status, datas e as chaves do PEDIDO — territorySlug/servico/cidade/uf),
 * mas sem NENHUM dado do Google: nada de nome, telefone, nota, avaliações, endereço ou mapsUri. O `leadId`
 * também é desvinculado: aponta para o pedido do CLIENTE e não é uma chave de retenção do candidato.
 */
const CONTEUDO_GOOGLE_APAGADO = {
  nome: "", telefone: "", nota: null, avaliacoes: 0, endereco: null, mapsUri: null, leadId: null, conviteToken: null,
  // Fase 22: zera também a auditoria do convite/link (ids da Meta e status/datas) — nada sobrevive aos 30 dias.
  conviteMessageId: null, conviteStatus: null, conviteEnviadoEm: null, conviteEntregueEm: null, conviteLidoEm: null,
  linkMessageId: null, linkStatus: null, linkEnviadoEm: null, linkEntregueEm: null, linkLidoEm: null,
} as const;

/** Tamanho máximo de cada lote da limpeza (evita um UPDATE/DELETE único gigante na 1ª execução). */
const LOTE_LIMPEZA = 500;

/** Apaga em lotes limitados as entradas de cache que casam com `where`. Devolve o total. */
async function apagarCacheEmLotes(where: Prisma.CaptacaoBuscaCacheWhereInput): Promise<number> {
  let total = 0;
  for (;;) {
    const linhas = await prisma.captacaoBuscaCache.findMany({ where, select: { id: true }, take: LOTE_LIMPEZA });
    if (!linhas.length) break;
    total += (await prisma.captacaoBuscaCache.deleteMany({ where: { id: { in: linhas.map((l) => l.id) } } })).count;
    if (linhas.length < LOTE_LIMPEZA) break;
  }
  return total;
}

/** Apaga em lotes limitados as mensagens do outbox que casam com `where`. Devolve o total. */
async function apagarMensagensEmLotes(where: Prisma.OutboundMessageWhereInput): Promise<number> {
  let total = 0;
  for (;;) {
    const linhas = await prisma.outboundMessage.findMany({ where, select: { key: true }, take: LOTE_LIMPEZA });
    if (!linhas.length) break;
    total += (await prisma.outboundMessage.deleteMany({ where: { key: { in: linhas.map((l) => l.key) } } })).count;
    if (linhas.length < LOTE_LIMPEZA) break;
  }
  return total;
}

/**
 * Zera o conteúdo do Google das linhas que casam com `where`, em lotes limitados, REAPLICANDO o critério
 * (`where`) na escrita de cada lote — uma linha que mudou de status/idade entre a leitura e a escrita não é
 * tocada. Como o scrub deixa `telefone: ""` e `where` exige `telefone != ""`, o laço sempre termina. Total limpo.
 */
async function apagarConteudoEmLotes(where: Prisma.CandidatoCaptacaoWhereInput): Promise<number> {
  let total = 0;
  for (;;) {
    const linhas = await prisma.candidatoCaptacao.findMany({ where, select: { id: true }, take: LOTE_LIMPEZA });
    if (!linhas.length) break;
    const r = await prisma.candidatoCaptacao.updateMany({
      where: { AND: [where, { id: { in: linhas.map((l) => l.id) } }] },
      data: { ...CONTEUDO_GOOGLE_APAGADO },
    });
    total += r.count;
    if (linhas.length < LOTE_LIMPEZA) break;
  }
  return total;
}

/**
 * Antes de apagar o telefone dos candidatos `cadastrado` LEGADOS (fase 15, sem `professionalId`), tenta
 * resolver o vínculo pelo telefone contra a tabela Professional e grava o `professionalId`. Paginado por id
 * (cursor), best-effort — linhas sem correspondência só avançam o cursor (o telefone será apagado depois).
 */
async function vincularCadastradosLegados(): Promise<void> {
  let cursor: string | undefined;
  for (;;) {
    const lote = await prisma.candidatoCaptacao.findMany({
      where: { status: "cadastrado", professionalId: null, telefone: { not: "" } },
      select: { id: true, telefone: true }, orderBy: { id: "asc" }, take: LOTE_LIMPEZA,
      ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
    });
    if (!lote.length) break;
    const profs = await prisma.professional.findMany({ where: { whatsapp: { in: lote.map((l) => l.telefone) } }, select: { id: true, whatsapp: true } });
    const porTel = new Map(profs.map((p) => [p.whatsapp, p.id]));
    for (const l of lote) {
      const pid = porTel.get(l.telefone);
      if (pid) await prisma.candidatoCaptacao.update({ where: { id: l.id }, data: { professionalId: pid } });
    }
    cursor = lote[lote.length - 1].id;
    if (lote.length < LOTE_LIMPEZA) break;
  }
}

/**
 * Limpeza periódica (worker) — RETENÇÃO fase 16. Idempotente, em LOTES limitados, com cada etapa ISOLADA
 * (uma falha numa etapa não impede as outras). NUNCA lança. Roda cedo no worker, antes das etapas que podem
 * abortar a execução (ver /api/internal/jobs). Etapas:
 *
 * 1. Cache (`CaptacaoBuscaCache`) com mais de 30 dias apagado (teto fixo; CAPTACAO_CACHE_DIAS maior não
 *    estende além de 30).
 * 2. Candidatos que NÃO viraram cadastro (sugerido/contatado/recusou) perdem TODO o conteúdo do Google
 *    quando obtido há mais de 30 dias — por `conteudoObtidoEm`, ou por `createdAt` nas linhas antigas
 *    (pré-fase-16) sem essa data. Fica só place_id/status/datas/chaves do pedido.
 * 3. Candidatos `cadastrado`: primeiro resolve o vínculo legado (professionalId) pelo telefone, depois
 *    apaga o conteúdo residual do Google (independe dos 30 dias) — os dados passam a vir do cadastro.
 * 4. Mensagens companheiras (`captacao-msg:…`) com mais de 30 dias de OBTENÇÃO (createdAt = conteudoObtidoEm)
 *    são apagadas em QUALQUER estado: carregam nomes/telefones do Places e não podem sobreviver pela
 *    retenção genérica do outbox (que conta pelo envio e conserva REVIEW por mais tempo).
 *
 * O guarda `telefone: { not: "" }` evita reescrever linhas já limpas (idempotência) e faz a contagem
 * refletir só o que foi limpo AGORA. A dedup do recusou segue funcionando por place_id depois da limpeza.
 */
export async function limparCaptacaoAntiga(agora: Date = new Date()): Promise<void> {
  const limite = new Date(agora.getTime() - CAPTACAO_RETENCAO_DIAS * 86400000);
  // Fase 17: convidado/interessado/saiu também são "não cadastrados" — apagam o conteúdo do Google. O
  // opt-out durável fica em RecrutamentoContato (hash/placeId), que NÃO é tocado por esta limpeza.
  const naoCadastrado = ["sugerido", "contatado", "recusou", "convidado", "interessado", "saiu"];
  let cache = 0, candidatos = 0, mensagens = 0;

  // (1) Cache expirado. Isolado: se falhar, a limpeza dos candidatos ainda roda.
  try {
    const cacheDias = Math.min(captacaoCacheDias(), CAPTACAO_RETENCAO_DIAS);
    const cacheLimite = new Date(agora.getTime() - cacheDias * 86400000);
    cache = await apagarCacheEmLotes({ buscadoEm: { lt: cacheLimite } });
  } catch { console.error("[captacao] limpeza do cache falhou"); }

  // (2) Conteúdo do Google de candidatos não cadastrados vencido.
  try {
    // (2a) obtenção conhecida há mais de 30 dias (`lt` já exclui linhas com data nula).
    candidatos += await apagarConteudoEmLotes({ status: { in: naoCadastrado }, telefone: { not: "" }, conteudoObtidoEm: { lt: limite } });
    // (2b) linhas antigas sem conteudoObtidoEm: conservador, conta a partir de createdAt.
    candidatos += await apagarConteudoEmLotes({ status: { in: naoCadastrado }, telefone: { not: "" }, conteudoObtidoEm: null, createdAt: { lt: limite } });
  } catch { console.error("[captacao] limpeza de candidatos não cadastrados falhou"); }

  // (3) Cadastrados: resolve o vínculo legado e só então apaga o conteúdo residual do Google.
  try {
    await vincularCadastradosLegados();
    candidatos += await apagarConteudoEmLotes({ status: "cadastrado", telefone: { not: "" } });
  } catch { console.error("[captacao] limpeza de candidatos cadastrados falhou"); }

  // (4) Mensagens que carregam conteúdo do Google, vencidas (em qualquer estado): a companheira legada
  // (captacao-msg:*), a lista ao operador pelo modelo (captacao-op:*, fase 17) e os jobs de recrutamento
  // (recrut:*, fase 17, com o telefone do candidato no recipient). Todas pela data de OBTENÇÃO (createdAt).
  try {
    mensagens = await apagarMensagensEmLotes({
      createdAt: { lt: limite },
      OR: [
        { key: { startsWith: "captacao-msg:" } },
        { key: { startsWith: "captacao-op:" } },
        { key: { startsWith: "recrut:" } },
      ],
    });
  } catch { console.error("[captacao] limpeza das mensagens com conteúdo do Google falhou"); }

  // (5) Fase 22: `ultimaRespostaEm` (marcador de rajada, útil por ~2 s) não precisa sobreviver no registro
  // durável de dedup/opt-out — zera o que estiver além dos 30 dias. Não toca hash/placeId/optOut/contatadoEm.
  try {
    await prisma.recrutamentoContato.updateMany({ where: { ultimaRespostaEm: { lt: limite } }, data: { ultimaRespostaEm: null } });
  } catch { console.error("[captacao] limpeza de ultimaRespostaEm falhou"); }

  if (cache || candidatos || mensagens) {
    console.log(`[captacao] retenção: ${cache} cache(s), ${candidatos} candidato(s) e ${mensagens} mensagem(ns) companheira(s) limpos`);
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
      // Fase 17: inclui convidado/interessado (quem passou pelo recrutamento e cadastrou com o mesmo telefone).
      where: { telefone: whatsapp, status: { in: ["sugerido", "contatado", "convidado", "interessado"] } },
      data: { status: "cadastrado", ...(prof ? { professionalId: prof.id } : {}), ...CONTEUDO_GOOGLE_APAGADO },
    });
  } catch {
    console.error("[captacao] não foi possível marcar candidato como cadastrado");
  }
}

/** Formato do token de convite (ref): alta entropia, 32 hex (randomBytes(16)). Distinto do `codigo`. */
export const CONVITE_TOKEN_RE = /^[a-f0-9]{32}$/;

/** Gera um token de convite novo (uso único) para o link de cadastro do recrutamento. */
export function novoConviteToken(): string {
  return randomBytes(16).toString("hex");
}

/**
 * Vincula um candidato ao cadastro pelo REF do convite (fase 17): o `conviteToken` de ALTA ENTROPIA e USO
 * ÚNICO, distinto do `codigo` do operador. Só vincula a linha dona EXATA desse token (não dá para adivinhar
 * nem apontar o código do operador para a linha de um terceiro). Marca cadastrado + professionalId, remove
 * o conteúdo do Google (fase 16) e ZERA o token (uso único). Best-effort, nunca lança. O telefone do
 * cadastro já passou pela verificação da Meta no fluxo de confirmação.
 */
export async function vincularCandidatoPorRef(token: string, whatsapp: string): Promise<void> {
  try {
    if (!CONVITE_TOKEN_RE.test(token)) return; // ref inválido é ignorado sem erro
    const prof = await prisma.professional.findUnique({ where: { whatsapp }, select: { id: true } });
    if (!prof) return;
    await prisma.candidatoCaptacao.updateMany({
      where: { conviteToken: token, status: { in: ["sugerido", "contatado", "convidado", "interessado"] } },
      data: { status: "cadastrado", professionalId: prof.id, ...CONTEUDO_GOOGLE_APAGADO },
    });
  } catch {
    console.error("[captacao] não foi possível vincular candidato pelo ref");
  }
}
