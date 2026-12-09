/**
 * indexavel(célula) — A ÚNICA função que decide se uma célula (cidade × ofício) pode ser indexada (fase 13).
 *
 * Retorna true se a célula cumpre pelo menos `minimoCriterios` (padrão 3) de 5 critérios:
 *   (a) ≥1 perfil publicado do ofício na cidade;
 *   (b) ≥N cálculos locais na janela (padrão 5 em 90 dias);
 *   (c) ≥1 pedido consentido na janela (padrão 90 dias);
 *   (d) conteúdo local próprio (ex.: preço de referência da UF via SINAPI + dados próprios da cidade);
 *   (e) cidade com população ≥100 mil (IBGE).
 *
 * Cidade sem nenhum profissional e sem dado próprio não cumpre critérios suficientes → noindex.
 * Função PURA: recebe os sinais já medidos e a configuração; não toca banco nem ambiente. A coleta dos
 * sinais e os overrides do operador vivem em src/lib/seo/indexacao.ts.
 */
import { lerCriteriosIndexacao, type CriteriosIndexacaoConfig } from "./config";

export interface SinaisIndexacao {
  /** (a) perfis publicados do ofício na cidade. */
  perfisPublicados: number;
  /** (b) cálculos locais na janela de `calculosDias`. */
  calculosJanela: number;
  /** (c) pedidos consentidos na janela de `consentidosDias`. */
  consentidosJanela: number;
  /** (d) tem conteúdo local próprio (preço de referência da UF + dados próprios da cidade). */
  conteudoLocalProprio: boolean;
  /** (e) população da cidade (IBGE). */
  populacao: number;
}

export interface CriteriosIndexacao {
  a: boolean;
  b: boolean;
  c: boolean;
  d: boolean;
  e: boolean;
}

export function criteriosIndexacao(s: SinaisIndexacao, cfg: CriteriosIndexacaoConfig = lerCriteriosIndexacao()): CriteriosIndexacao {
  return {
    a: s.perfisPublicados >= cfg.perfilMin,
    b: s.calculosJanela >= cfg.calculos,
    c: s.consentidosJanela >= cfg.consentidos,
    d: s.conteudoLocalProprio === true,
    e: s.populacao >= cfg.populacaoMin,
  };
}

export function contarCriterios(c: CriteriosIndexacao): number {
  return Number(c.a) + Number(c.b) + Number(c.c) + Number(c.d) + Number(c.e);
}

/** Decisão única de indexação de uma célula a partir dos sinais medidos. */
export function indexavel(s: SinaisIndexacao, cfg: CriteriosIndexacaoConfig = lerCriteriosIndexacao()): boolean {
  return contarCriterios(criteriosIndexacao(s, cfg)) >= cfg.minimoCriterios;
}
