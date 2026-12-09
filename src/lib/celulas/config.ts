/**
 * Configuração ÚNICA da célula cidade × ofício (fase 13): limiares da máquina de estados E critérios da
 * função indexavel(). Nenhum número solto nos cálculos — tudo vem daqui, lido do ambiente com padrão
 * seguro (parse fail-closed: valor ausente/ inválido usa o padrão). O padrão é a decisão do dono.
 * Documentado em docs/CELULAS.md.
 */
type Env = Record<string, string | undefined>;

function numero(valor: string | undefined, padrao: number, min = 0, max = 1e12): number {
  if (valor === undefined || valor.trim() === "") return padrao;
  const n = Number(valor);
  return Number.isFinite(n) && n >= min && n <= max ? n : padrao;
}

export interface LimiaresCelula {
  // FECHADA → DEMANDA
  demandaConsentidos: number;      // ≥1 pedido consentido na janela
  demandaConsentidosDias: number;  // janela do pedido consentido (dias)
  demandaCalculos: number;         // OU ≥20 cálculos locais na janela
  demandaCalculosDias: number;     // janela dos cálculos (dias)
  // DEMANDA → IGNICAO
  ignicaoPerfis: number;           // ≥1 perfil publicado OU
  ignicaoAtivos: number;           // ≥3 profissionais ativos
  // IGNICAO → LIQUIDA
  liquidaAtivos: number;           // ≥3 ativos E
  liquidaAtendimentoMin: number;   // atendimento ≥60% (fração 0..1) E
  liquidaConsentidos: number;      // ≥5 consentidos na janela
  liquidaDias: number;             // janela de atendimento/consentidos (dias)
  // qualquer (não-FECHADA) → DORMENTE
  dormenteSemPedidoDias: number;   // dias sem pedido consentido, COM ativos
  dormenteSemNadaDias: number;     // dias sem nenhuma atividade
}

export function lerLimiaresCelula(env: Env = process.env): LimiaresCelula {
  return {
    demandaConsentidos: numero(env.CELULA_DEMANDA_CONSENTIDOS, 1, 1),
    demandaConsentidosDias: numero(env.CELULA_DEMANDA_CONSENTIDOS_DIAS, 30, 1),
    demandaCalculos: numero(env.CELULA_DEMANDA_CALCULOS, 20, 1),
    demandaCalculosDias: numero(env.CELULA_DEMANDA_CALCULOS_DIAS, 30, 1),
    ignicaoPerfis: numero(env.CELULA_IGNICAO_PERFIS, 1, 1),
    ignicaoAtivos: numero(env.CELULA_IGNICAO_ATIVOS, 3, 1),
    liquidaAtivos: numero(env.CELULA_LIQUIDA_ATIVOS, 3, 1),
    liquidaAtendimentoMin: numero(env.CELULA_LIQUIDA_ATENDIMENTO_MIN, 0.6, 0, 1),
    liquidaConsentidos: numero(env.CELULA_LIQUIDA_CONSENTIDOS, 5, 1),
    liquidaDias: numero(env.CELULA_LIQUIDA_DIAS, 30, 1),
    dormenteSemPedidoDias: numero(env.CELULA_DORMENTE_SEM_PEDIDO_DIAS, 45, 1),
    dormenteSemNadaDias: numero(env.CELULA_DORMENTE_SEM_NADA_DIAS, 90, 1),
  };
}

export interface CriteriosIndexacaoConfig {
  perfilMin: number;        // (a) ≥1 perfil publicado do ofício na cidade
  calculos: number;         // (b) ≥5 cálculos locais na janela
  calculosDias: number;     //     janela dos cálculos (dias)
  consentidos: number;      // (c) ≥1 pedido consentido na janela
  consentidosDias: number;  //     janela do pedido consentido (dias)
  populacaoMin: number;     // (e) cidade com população ≥100 mil
  minimoCriterios: number;  // quantos dos 5 critérios bastam para indexar
}

export function lerCriteriosIndexacao(env: Env = process.env): CriteriosIndexacaoConfig {
  return {
    perfilMin: numero(env.INDEX_PERFIL_MIN, 1, 1),
    calculos: numero(env.INDEX_CALCULOS, 5, 1),
    calculosDias: numero(env.INDEX_CALCULOS_DIAS, 90, 1),
    consentidos: numero(env.INDEX_CONSENTIDOS, 1, 1),
    consentidosDias: numero(env.INDEX_CONSENTIDOS_DIAS, 90, 1),
    populacaoMin: numero(env.INDEX_POPULACAO_MIN, 100000, 1),
    minimoCriterios: numero(env.INDEX_MINIMO_CRITERIOS, 3, 1, 5),
  };
}
