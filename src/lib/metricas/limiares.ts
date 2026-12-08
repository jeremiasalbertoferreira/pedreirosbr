/**
 * Limiares dos alertas automáticos do painel (os "kills") — fase 7. Arquivo ÚNICO de configuração:
 * nenhum número solto nos cálculos. Cada alerta só dispara respeitando o mínimo de amostra, para não
 * soar com dados ralos. Os valores vêm do ambiente com padrão seguro (parse fail-closed); o padrão é a
 * decisão do dono. Documentado em docs/METRICAS.md.
 */
type Env = Record<string, string | undefined>;

function numero(valor: string | undefined, padrao: number, min = 0, max = 1e12): number {
  if (valor === undefined || valor.trim() === "") return padrao;
  const n = Number(valor);
  return Number.isFinite(n) && n >= min && n <= max ? n : padrao;
}

export interface Limiares {
  // cálculo→pedido mínimo (fração 0..1), com amostra mínima de cálculos.
  calcPedidoMin: number;
  calcPedidoMinAmostra: number;
  // publicação mínima (fração), após N cadastros.
  publicacaoMin: number;
  publicacaoMinCadastros: number;
  // atendimento mínimo (fração), com N consentidos nos últimos 30 dias.
  atendimentoMin: number;
  atendimentoMinConsentidos: number;
  // cidade com >= N ativos e 0 pedido em M dias.
  cidadeAtivosSemPedidoMin: number;
  cidadeAtivosSemPedidoDias: number;
  // Pro (assinantes) mínimo (fração) dos publicados, com N publicados.
  proMin: number;
  proMinPublicados: number;
  // RPP_lead mínimo em centavos, com N consentidos.
  rppLeadMinCentavos: number;
  rppLeadMinConsentidos: number;
}

export function lerLimiares(env: Env = process.env): Limiares {
  return {
    calcPedidoMin: numero(env.ALERTA_CALC_PEDIDO_MIN, 0.025, 0, 1),
    calcPedidoMinAmostra: numero(env.ALERTA_CALC_PEDIDO_AMOSTRA, 200, 1),
    publicacaoMin: numero(env.ALERTA_PUBLICACAO_MIN, 0.3, 0, 1),
    publicacaoMinCadastros: numero(env.ALERTA_PUBLICACAO_CADASTROS, 20, 1),
    atendimentoMin: numero(env.ALERTA_ATENDIMENTO_MIN, 0.6, 0, 1),
    atendimentoMinConsentidos: numero(env.ALERTA_ATENDIMENTO_CONSENTIDOS, 10, 1),
    cidadeAtivosSemPedidoMin: numero(env.ALERTA_CIDADE_ATIVOS_MIN, 3, 1),
    cidadeAtivosSemPedidoDias: numero(env.ALERTA_CIDADE_SEM_PEDIDO_DIAS, 45, 1),
    proMin: numero(env.ALERTA_PRO_MIN, 0.1, 0, 1),
    proMinPublicados: numero(env.ALERTA_PRO_PUBLICADOS, 20, 1),
    rppLeadMinCentavos: numero(env.ALERTA_RPP_LEAD_MIN_CENTAVOS, 2000, 0),
    rppLeadMinConsentidos: numero(env.ALERTA_RPP_LEAD_CONSENTIDOS, 30, 1),
  };
}
