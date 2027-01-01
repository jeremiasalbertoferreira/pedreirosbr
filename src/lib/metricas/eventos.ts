/**
 * Eventos do funil de negócio (fase 7 — medição de verdade). Fonte única para o painel do operador e
 * os alertas. Cada etapa do funil grava UM evento, SEM PII.
 *
 * Regras duras:
 *  - NUNCA quebra o fluxo principal: toda falha é engolida (try/catch), nunca propaga ao chamador.
 *  - NUNCA guarda telefone, nome, CPF ou qualquer identificador pessoal. `dados` é filtrado por uma
 *    allowlist de chaves (numéricas, booleanas ou textos curtos de catálogo — slug de serviço, tipo da
 *    oferta, origem). Qualquer chave fora da lista é descartada.
 *  - Usa SEMPRE a conexão global `prisma` (nunca a transação do chamador): assim o evento é independente
 *    do commit do negócio — se o INSERT do evento falhar, o pedido já aconteceu; se o negócio der rollback,
 *    o evento não segura a transação. É telemetria, não parte do contrato.
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "../db";

/** Eventos de servidor (próprio pedido/profissional, sem cookie) + os dois de navegador (com aceite). */
export const TIPOS_EVENTO = [
  // Funil do pedido (servidor)
  "pedido_criado",
  "pedido_verificado",
  "pedido_consentido",
  "pedido_expirado",
  "oferta_enviada",
  "oferta_aceita",
  "oferta_recusada",
  "oferta_expirada",
  "cobranca_emitida",
  "pagamento_confirmado",
  "contato_entregue",
  // Escopo do cliente (fase 11) — sem PII
  "escopo_iniciado",
  "escopo_concluido",
  "foto_recebida",
  // Funil do profissional (servidor)
  "profissional_cadastrado",
  "profissional_verificado",
  "perfil_publicado",
  "link_pedreiro_gerado",
  "assinatura_criada",
  "assinatura_cancelada",
  "fechamento_respondido",
  // Experimentos (fase 12) — exposição a um braço, sem PII
  "experimento_exposicao",
  // Captação sob demanda (fase 15) — candidatos locais sugeridos ao operador, sem PII
  "captacao_sugerida",
  // Captação de ponta a ponta (fase 17) — lista ao operador recuperada e recrutamento automático, sem PII
  "captacao_operador_recuperado",
  "recrutamento_enfileirado",
  "recrutamento_enviado",
  "recrutamento_falhou",
  "recrutamento_pulado",
  "recrutamento_optout",
  // Fase 22 — rastreio do convite/link e filtro de resposta automática (sem PII)
  "recrutamento_resposta_automatica",
  "recrutamento_link_enviado",
  "recrutamento_link_falhou",
  // Resposta do candidato sem manifestação positiva: recusa explícita e resposta neutra (sem PII)
  "recrutamento_recusou",
  "recrutamento_resposta_neutra",
  // Lista de materiais do pedido (fase 18) — oferecida na resposta ao CONFIRMAR do cliente, sem PII
  "lista_compras_oferecida",
  // Extras pagos do profissional (fase 19) — destaque/prioridade/selo, sem PII
  "extra_oferecido",
  "extra_emitido",
  "extra_pago",
  "extra_expirado",
  "selo_aprovado",
  "selo_recusado",
  // Navegador (só com aceite de cookies)
  "calculo_concluido",
  "cta_pedido_clique",
] as const;
export type TipoEventoNegocio = (typeof TIPOS_EVENTO)[number];

const TIPOS_SET = new Set<string>(TIPOS_EVENTO);
const TIPOS_NAVEGADOR = new Set<string>(["calculo_concluido", "cta_pedido_clique"]);

/** Chaves aceitas em `dados`. Nada de PII. Texto é cortado; números/booleanos passam validados. */
const CHAVES_DADOS = new Set([
  "servico",       // slug da calculadora/serviço
  "calculadora",   // slug da calculadora (navegador)
  "oferta",        // "gratis" | "paga" | "assinatura"
  "origem",        // origem do lead (ex.: "calculadora_cta")
  "resposta",      // fechamento: "FECHOU" | "NAO_FECHOU" | "AINDA_NAO"
  "ordinalGratis", // qual grátis foi (número)
  "comCidade",     // booleano
  "experimento",   // chave do experimento (slug de catálogo)
  "variante",      // braço atribuído (slug de catálogo)
  "holdout",       // booleano: no controle/holdout
  "porte",         // "pequeno" | "medio" | "grande"
  "modelo",        // captação: modelo de cobrança do convite (catálogo)
  "candidatos",    // captação: quantos candidatos sugeridos (número)
  "motivo",        // recrutamento: motivo do pulo/falha (catálogo: teto, horario, opt_out, sem_numero, ...)
  "extra",         // extras do profissional (fase 19): "destaque" | "prioridade" | "selo"
]);

export function ehTipoEventoNavegador(tipo: unknown): tipo is TipoEventoNegocio {
  return typeof tipo === "string" && TIPOS_NAVEGADOR.has(tipo);
}

/** Filtra `dados` para só chaves conhecidas, sem PII. Texto curto (<=60), números finitos, booleanos. */
function sanitizarDados(dados: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (!dados || typeof dados !== "object") return undefined;
  const limpo: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(dados)) {
    if (!CHAVES_DADOS.has(k)) continue;
    if (typeof v === "number" && Number.isFinite(v)) limpo[k] = v;
    else if (typeof v === "boolean") limpo[k] = v;
    else if (typeof v === "string" && v.length <= 60 && /^[a-z0-9_\- ]*$/i.test(v)) limpo[k] = v;
  }
  return Object.keys(limpo).length ? limpo : undefined;
}

export interface EntradaEvento {
  tipo: TipoEventoNegocio;
  territorySlug?: string | null;
  oficio?: string;
  leadId?: string | null;
  professionalId?: string | null;
  deliveryId?: string | null;
  valorCentavos?: number | null;
  dados?: Record<string, unknown>;
}

/**
 * Grava um evento do funil. Nunca lança: qualquer erro é engolido. Retorna true se gravou, false se não.
 * Não use o resultado para decidir nada de negócio — é só para testes/diagnóstico.
 */
export async function registrarEventoNegocio(e: EntradaEvento): Promise<boolean> {
  try {
    if (!TIPOS_SET.has(e.tipo)) return false;
    await prisma.evento.create({
      data: {
        tipo: e.tipo,
        territorySlug: typeof e.territorySlug === "string" ? e.territorySlug.slice(0, 120) : null,
        oficio: typeof e.oficio === "string" && e.oficio ? e.oficio.slice(0, 40) : "pedreiro",
        leadId: e.leadId ?? null,
        professionalId: e.professionalId ?? null,
        deliveryId: e.deliveryId ?? null,
        valorCentavos: typeof e.valorCentavos === "number" && Number.isInteger(e.valorCentavos) ? e.valorCentavos : null,
        dados: (sanitizarDados(e.dados) ?? undefined) as Prisma.InputJsonValue | undefined,
      },
    });
    return true;
  } catch {
    // Telemetria nunca quebra o fluxo principal.
    return false;
  }
}
