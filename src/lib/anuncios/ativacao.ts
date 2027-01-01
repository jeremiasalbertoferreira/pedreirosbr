/**
 * Vitrine de anúncios ligada PELA DEMANDA (`ADS_HABILITADO=demanda`).
 *
 * Em vez de o operador decidir o dia de abrir a vitrine, o worker olha as células cidade × ofício (fase 13)
 * e liga quando existem cidades suficientes com demanda real — estado DEMANDA, IGNICAO ou LIQUIDA, isto é,
 * pelo menos um pedido autorizado em 30 dias ou o mínimo de cálculos locais. O limiar é
 * `ADS_DEMANDA_CIDADES_MIN` (padrão 10).
 *
 * Ligou, fica ligada (trava): um anunciante que pagou não pode ter a peça escondida porque a contagem
 * oscilou. Para desligar, `ADS_HABILITADO=false` — a variável sempre vence a trava. `ADS_HABILITADO=true`
 * continua valendo como antes e ignora este módulo.
 *
 * Só contagens: nenhum dado pessoal. Este módulo não é importado por roteamento, distribuição nem pedidos.
 */
import type { PrismaClient } from "@prisma/client";
import { getOficioAtivo } from "../../oficios";
import { alertarForaDoWhatsappUmaVez } from "../alerta-externo";
import { adsDemandaCidadesMin, adsEspacoVazioHabilitado, adsHabilitado, definirAtivacaoAdsPorDemanda, modoAds } from "./config";

export const ADS_ATIVACAO_KEY = "anuncios:ativacao";
/** Estados da célula que contam como demanda real. FECHADA e DORMENTE não contam. */
export const ESTADOS_COM_DEMANDA = ["DEMANDA", "IGNICAO", "LIQUIDA"] as const;

export interface EstadoAtivacaoAds {
  ligado: boolean;
  desde: string;
  /** Cidades com demanda no momento em que ligou. */
  cidades: number;
  minimo: number;
}

function lerAtivacao(value: string | null | undefined): EstadoAtivacaoAds | null {
  if (!value) return null;
  try {
    const o = JSON.parse(value);
    return o && typeof o === "object" && o.ligado === true && typeof o.desde === "string" ? o as EstadoAtivacaoAds : null;
  } catch {
    return null;
  }
}

export async function lerAtivacaoAds(db: PrismaClient): Promise<EstadoAtivacaoAds | null> {
  const row = await db.systemState.findUnique({ where: { key: ADS_ATIVACAO_KEY } });
  return lerAtivacao(row?.value);
}

/** Recarrega a decisão guardada para o cache do processo. Fail-safe: erro de banco mantém o último valor. */
export async function carregarAtivacaoAds(db: PrismaClient): Promise<boolean> {
  try {
    definirAtivacaoAdsPorDemanda(!!(await lerAtivacaoAds(db)));
  } catch { /* mantém o último estado conhecido */ }
  return adsHabilitado();
}

/** Cidades com demanda real agora (células do ofício ativo). */
export async function contarCidadesComDemanda(db: PrismaClient, oficio: string = getOficioAtivo().slug): Promise<number> {
  return db.celula.count({ where: { oficio, estado: { in: [...ESTADOS_COM_DEMANDA] } } });
}

/** Esta cidade tem demanda real? Usado pelo aviso de espaço disponível. Erro de banco = não. */
export async function cidadeComDemanda(db: PrismaClient, cidadeSlug: string, oficio: string = getOficioAtivo().slug): Promise<boolean> {
  try {
    const celula = await db.celula.findUnique({ where: { territorySlug_oficio: { territorySlug: cidadeSlug, oficio } }, select: { estado: true } });
    return !!celula && (ESTADOS_COM_DEMANDA as readonly string[]).includes(celula.estado);
  } catch {
    return false;
  }
}

/**
 * Chamada pelo worker a cada execução. Só age no modo "demanda" e enquanto a trava não fechou: conta as
 * cidades com demanda e, no limiar, grava a decisão, aquece o cache e avisa o dono por e-mail (uma vez).
 * Nunca lança.
 */
export async function avaliarAtivacaoAds(db: PrismaClient, agora: Date = new Date()): Promise<{ modo: string; ligado: boolean; cidades: number | null }> {
  const modo = modoAds();
  if (modo !== "demanda") return { modo, ligado: adsHabilitado(), cidades: null };
  try {
    if (await lerAtivacaoAds(db)) {
      definirAtivacaoAdsPorDemanda(true);
      return { modo, ligado: true, cidades: null };
    }
    const cidades = await contarCidadesComDemanda(db);
    const minimo = adsDemandaCidadesMin();
    if (cidades < minimo) return { modo, ligado: false, cidades };
    const estado: EstadoAtivacaoAds = { ligado: true, desde: agora.toISOString(), cidades, minimo };
    // createMany + skipDuplicates: duas execuções simultâneas não gravam nem avisam em dobro.
    const criado = await db.systemState.createMany({ data: [{ key: ADS_ATIVACAO_KEY, value: JSON.stringify(estado) }], skipDuplicates: true });
    if (!criado.count) await db.systemState.update({ where: { key: ADS_ATIVACAO_KEY }, data: { value: JSON.stringify(estado) } });
    definirAtivacaoAdsPorDemanda(true);
    await alertarForaDoWhatsappUmaVez(db, "anuncios:ativacao", "A vitrine de anúncios ligou sozinha",
      `Há ${cidades} cidade(s) com demanda real (mínimo configurado: ${minimo}). Com ADS_HABILITADO=demanda, a vitrine de anúncios passou a aceitar anunciantes em /anuncie e a servir peças aprovadas.\n\n` +
      "Recarga por Pix continua dependendo de ADS_COBRANCA_HABILITADA, de ASAAS_BILLING_ENABLED e do disjuntor da cobrança. " +
      "Criativos novos entram na fila de moderação do painel (/admin/painel, seção Anúncios).\n\n" +
      "Para desligar: ADS_HABILITADO=false no Coolify.");
    return { modo, ligado: true, cidades };
  } catch {
    return { modo, ligado: adsHabilitado(), cidades: null };
  }
}

/** Resumo para o diagnóstico autenticado. Só contagens e estado. */
export async function resumoAtivacaoAds(db: PrismaClient) {
  const [travado, cidadesComDemanda] = await Promise.all([lerAtivacaoAds(db).catch(() => null), contarCidadesComDemanda(db).catch(() => null)]);
  return { modo: modoAds(), ligado: adsHabilitado(), cidadesComDemanda, minimoParaLigar: adsDemandaCidadesMin(),
    ligadoPorDemandaDesde: travado?.desde ?? null, espacoVazioSeAnuncia: adsEspacoVazioHabilitado() };
}
