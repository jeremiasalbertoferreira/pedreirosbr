/**
 * Experimentos de produto com holdout de 10% (fase 12).
 *
 * Cada experimento é REGISTRADO em código (EXPERIMENTOS, abaixo) e DESLIGADO por padrão. O dono liga/
 * desliga pelo /api/internal/operations autenticado (tabela Experimento). A ATRIBUIÇÃO é determinística
 * por hash(professionalId|leadId + chave): uma fração fixa (percentualHoldout, padrão 10%) cai SEMPRE no
 * controle (holdout), o resto se divide entre as variantes. Determinístico ⇒ o mesmo sujeito vê sempre o
 * mesmo braço, e o holdout é estável entre execuções.
 *
 * Com o experimento DESLIGADO, todo mundo é controle e NÃO há exposição registrada — o comportamento é
 * idêntico ao de hoje. Com ele LIGADO, a exposição vira um Evento (experimento_exposicao), sem PII, para
 * medir receita por pedido em cada braço.
 *
 * Experimentos registrados:
 *   - preco_por_porte: o preço do contato varia pelo porte do pedido (config), com PISO em
 *     PRECO_POR_CLIENTE_CENTAVOS (nunca abaixo de R$ 20). Implementado e testado; DESLIGADO.
 *   - ate_3_orcamentos: SÓ registrado/documentado, SEM comportamento (exige consentimento v3 no plural).
 */
import { createHash } from "node:crypto";
import type { Lead, Prisma, PrismaClient } from "@prisma/client";
import { precoPorClienteCentavos, precoPorPorteAtivo, precosPorPorte, porteDoPedido } from "./proposta";
import { registrarEventoNegocio } from "./metricas/eventos";

// Preço por porte e porte do pedido moram em proposta.ts (fonte única, sem ciclo). Reexportados aqui para
// compatibilidade dos chamadores/testes que os importam de experimentos (fase 12/19).
export { precosPorPorte, porteDoPedido } from "./proposta";

type Db = PrismaClient | Prisma.TransactionClient;
type Env = Record<string, string | undefined>;

export const CONTROLE = "controle";

export interface DefinicaoExperimento {
  chave: string;
  descricao: string;
  variantes: string[];       // variantes de TRATAMENTO (o controle/holdout é implícito)
  /** true: tem comportamento no código; false: só registrado/documentado. */
  implementado: boolean;
}

/** Registro dos experimentos (fonte única). TODOS começam desligados; só o dono liga. */
export const EXPERIMENTOS: Record<string, DefinicaoExperimento> = {
  preco_por_porte: {
    chave: "preco_por_porte",
    // Fase 19: com PRECO_POR_PORTE=on (padrão) o preço por porte vale para TODOS os contatos PAGO e este
    // experimento fica SEM EFEITO (não atribui nem registra exposição). Só volta a ter efeito com
    // PRECO_POR_PORTE=off. Continua registrado para não quebrar o endpoint de operações.
    descricao: "Preço do contato varia pelo porte do pedido (sem efeito com PRECO_POR_PORTE=on; piso = PRECO_POR_CLIENTE_CENTAVOS).",
    variantes: ["por_porte"],
    implementado: true,
  },
  ate_3_orcamentos: {
    chave: "ate_3_orcamentos",
    descricao: "Oferecer o mesmo pedido a até 3 profissionais (exige consentimento v3 no plural). Só registrado.",
    variantes: ["ate_3"],
    implementado: false,
  },
};

export interface Atribuicao {
  chave: string;
  ligado: boolean;
  holdout: boolean;   // true = controle (holdout). Com o experimento desligado, sempre true.
  variante: string;   // CONTROLE ou uma das variantes
}

/**
 * Atribuição determinística. Fração [0,1) = hash(sujeito|chave). Os primeiros `percentualHoldout`% são
 * controle; o resto se reparte igualmente entre as variantes. Pura (sem I/O), para ser fácil de testar.
 */
export function atribuir(chave: string, sujeito: string, ligado: boolean, percentualHoldout: number, variantes: string[]): Atribuicao {
  if (!ligado || !variantes.length) return { chave, ligado: false, holdout: true, variante: CONTROLE };
  const h = createHash("sha256").update(`${sujeito}|${chave}`).digest();
  // 32 bits → fração em [0,1).
  const fracao = h.readUInt32BE(0) / 0x100000000;
  const holdoutFrac = Math.min(100, Math.max(0, percentualHoldout)) / 100;
  if (fracao < holdoutFrac) return { chave, ligado: true, holdout: true, variante: CONTROLE };
  // Reparte o restante entre as variantes (determinístico por um segundo trecho do hash).
  const idx = variantes.length === 1 ? 0 : h.readUInt32BE(4) % variantes.length;
  return { chave, ligado: true, holdout: false, variante: variantes[idx] };
}

/** Estado persistido do experimento (on/off + holdout). Padrão: desligado, holdout 10%. */
export async function estadoExperimento(db: Db, chave: string): Promise<{ ligado: boolean; percentualHoldout: number }> {
  const def = EXPERIMENTOS[chave];
  if (!def) return { ligado: false, percentualHoldout: 10 };
  try {
    const row = await db.experimento.findUnique({ where: { chave } });
    return { ligado: !!row?.ligado, percentualHoldout: row?.percentualHoldout ?? 10 };
  } catch {
    return { ligado: false, percentualHoldout: 10 };
  }
}

/**
 * Atribui o sujeito a um experimento LIDO do banco. Sem comportamento algum além de ler e decidir; o
 * chamador decide o que fazer com a variante. Experimento inexistente/desligado → controle.
 */
export async function atribuirExperimento(db: Db, chave: string, sujeito: string): Promise<Atribuicao> {
  const def = EXPERIMENTOS[chave];
  if (!def) return { chave, ligado: false, holdout: true, variante: CONTROLE };
  const { ligado, percentualHoldout } = await estadoExperimento(db, chave);
  return atribuir(chave, sujeito, ligado && def.implementado, percentualHoldout, def.variantes);
}

/** Registra a exposição ao experimento em Evento (sem PII). Só quando o experimento está ligado. */
export async function registrarExposicao(a: Atribuicao, ctx: { professionalId?: string | null; leadId?: string | null; territorySlug?: string | null }): Promise<void> {
  if (!a.ligado) return;
  await registrarEventoNegocio({
    tipo: "experimento_exposicao",
    territorySlug: ctx.territorySlug ?? undefined,
    professionalId: ctx.professionalId ?? undefined,
    leadId: ctx.leadId ?? undefined,
    dados: { experimento: a.chave, variante: a.variante, holdout: a.holdout },
  });
}

export interface PrecoContato {
  valorCentavos: number;
  atribuicao: Atribuicao;
  porte?: "pequeno" | "medio" | "grande";
}

/**
 * Preço de UM contato pago, aplicando o experimento preco_por_porte quando ligado E o sujeito está no
 * tratamento. DESLIGADO ou holdout → PRECO_POR_CLIENTE_CENTAVOS (preço de hoje, idêntico). No tratamento,
 * o preço vem do porte do pedido, NUNCA abaixo do piso (PRECO_POR_CLIENTE_CENTAVOS). Sujeito do hash =
 * professionalId|leadId, para o preço ser estável para o par (profissional, pedido).
 */
export async function precoDoContato(db: Db, lead: Pick<Lead, "id" | "resultado">, professionalId: string, env: Env = process.env): Promise<PrecoContato> {
  const base = precoPorClienteCentavos(env);
  // Fase 19: com PRECO_POR_PORTE=on (padrão) o preço por porte vale para TODOS os contatos PAGO, SEM holdout.
  // O experimento preco_por_porte fica sem efeito (não atribui nem registra exposição) — atribuição de controle
  // desligada, para o payload da oferta não carregar braço de experimento. O preço nunca fica abaixo do piso.
  if (precoPorPorteAtivo(env)) {
    const porte = porteDoPedido(lead);
    const precos = precosPorPorte(env);
    const valorCentavos = Math.max(precos.piso, precos[porte]);
    return { valorCentavos, porte, atribuicao: { chave: "preco_por_porte", ligado: false, holdout: true, variante: CONTROLE } };
  }
  // PRECO_POR_PORTE=off: comportamento de hoje — o experimento preco_por_porte decide (controle/holdout = fixo).
  const a = await atribuirExperimento(db, "preco_por_porte", `${professionalId}|${lead.id}`);
  if (!a.ligado || a.holdout || a.variante === CONTROLE) {
    return { valorCentavos: base, atribuicao: a };
  }
  const porte = porteDoPedido(lead);
  const precos = precosPorPorte(env);
  const valorCentavos = Math.max(precos.piso, precos[porte]);
  return { valorCentavos, atribuicao: a, porte };
}
