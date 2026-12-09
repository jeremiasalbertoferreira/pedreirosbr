/**
 * Máquina de estados da célula cidade × ofício (fase 13). Função PURA: dado o estado atual e os sinais
 * medidos (de Evento/dados reais), devolve o estado-alvo e o motivo. A coleta dos sinais e a gravação do
 * histórico vivem em src/lib/celulas/worker.ts (rodado 1x/dia pelo worker).
 *
 * Estados: FECHADA (inicial, sem sinal) → DEMANDA → IGNICAO → LIQUIDA; qualquer estado ATIVO pode cair
 * para DORMENTE. As transições são POR ESTADO DE ORIGEM e sobem NO MÁXIMO UM passo por recálculo — nunca
 * pulam de FECHADA direto para IGNICAO/LIQUIDA. Uma célula FECHADA que fica quieta continua FECHADA (não
 * "adormece"): só adormece quem já saiu de FECHADA. De DORMENTE a célula volta a subir quando os sinais
 * reaparecem.
 *
 * As transições do prompt:
 *   FECHADA→DEMANDA: ≥1 pedido consentido em 30 dias OU ≥20 cálculos locais na janela.
 *   DEMANDA→IGNICAO: ≥1 perfil publicado OU ≥3 ativos.
 *   IGNICAO→LIQUIDA: ≥3 ativos E atendimento ≥60% em 30 dias COM ≥5 consentidos.
 *   qualquer→DORMENTE: 45 dias sem pedido com ativos, OU 90 dias sem nada.
 *
 * "Sem nada" = sem atividade na janela E sem substância persistente (nenhum perfil publicado e nenhum
 * ativo) — um perfil publicado ou profissionais ativos não deixam a célula "adormecer por falta de nada".
 */
import { lerLimiaresCelula, type LimiaresCelula } from "./config";

export const ESTADOS_CELULA = ["FECHADA", "DEMANDA", "IGNICAO", "LIQUIDA", "DORMENTE"] as const;
export type EstadoCelula = (typeof ESTADOS_CELULA)[number];

export interface SinaisCelula {
  /** Pedidos consentidos na janela de demanda (padrão 30 dias). */
  consentidosDemanda: number;
  /** Cálculos locais na janela de cálculos (padrão 30 dias). */
  calculosDemanda: number;
  /** Perfis publicados do ofício na cidade (estado atual). */
  perfisPublicados: number;
  /** Profissionais ativos (verificado + recebePedidos + ≥1 ação em 30 dias). */
  ativos: number;
  /** Atendimento (fração 0..1) na janela de líquida; null quando não há consentidos para medir. */
  atendimento: number | null;
  /** Consentidos na janela de líquida (padrão 30 dias). */
  consentidosLiquida: number;
  /** Consentidos na janela de dormência por falta de pedido (padrão 45 dias). */
  consentidosSemPedido: number;
  /** Houve QUALQUER atividade (cálculo, pedido, oferta...) na janela de "sem nada" (padrão 90 dias). */
  temAtividade: boolean;
}

export interface TransicaoCelula {
  estado: EstadoCelula;
  motivo: string;
}

function guardas(s: SinaisCelula, cfg: LimiaresCelula) {
  return {
    demanda: s.consentidosDemanda >= cfg.demandaConsentidos || s.calculosDemanda >= cfg.demandaCalculos,
    ignicao: s.perfisPublicados >= cfg.ignicaoPerfis || s.ativos >= cfg.ignicaoAtivos,
    liquida:
      s.ativos >= cfg.liquidaAtivos &&
      s.atendimento != null &&
      s.atendimento >= cfg.liquidaAtendimentoMin &&
      s.consentidosLiquida >= cfg.liquidaConsentidos,
  };
}

function motivoDemanda(s: SinaisCelula, cfg: LimiaresCelula): string {
  return s.consentidosDemanda >= cfg.demandaConsentidos ? `${s.consentidosDemanda} pedido(s) consentido(s)` : `${s.calculosDemanda} cálculos locais`;
}
function motivoIgnicao(s: SinaisCelula, cfg: LimiaresCelula): string {
  return s.perfisPublicados >= cfg.ignicaoPerfis ? `${s.perfisPublicados} perfil(is) publicado(s)` : `${s.ativos} profissionais ativos`;
}

/** Estado-alvo da célula a partir do estado atual e dos sinais. Determinístico, sem efeitos colaterais. */
export function proximoEstado(atual: EstadoCelula, s: SinaisCelula, cfg: LimiaresCelula = lerLimiaresCelula()): TransicaoCelula {
  const g = guardas(s, cfg);
  const semNada = !s.temAtividade && s.perfisPublicados === 0 && s.ativos === 0;
  const semPedidoComAtivos = s.ativos >= 1 && s.consentidosSemPedido < 1;

  // Dormência: só para quem já saiu de FECHADA (FECHADA quieta segue FECHADA; de DORMENTE a recuperação é
  // tratada no case abaixo). Vem antes das promoções: um estado ativo sem sinal cai para DORMENTE.
  if (atual !== "FECHADA" && atual !== "DORMENTE") {
    if (semNada) return { estado: "DORMENTE", motivo: `${cfg.dormenteSemNadaDias} dias sem nenhuma atividade` };
    if (semPedidoComAtivos) return { estado: "DORMENTE", motivo: `${cfg.dormenteSemPedidoDias} dias sem pedido, com profissionais ativos` };
  }

  switch (atual) {
    case "FECHADA":
      return g.demanda ? { estado: "DEMANDA", motivo: motivoDemanda(s, cfg) } : { estado: "FECHADA", motivo: "sem sinal de demanda" };
    case "DEMANDA":
      return g.ignicao ? { estado: "IGNICAO", motivo: motivoIgnicao(s, cfg) } : { estado: "DEMANDA", motivo: motivoDemanda(s, cfg) };
    case "IGNICAO":
      return g.liquida
        ? { estado: "LIQUIDA", motivo: `${s.ativos} ativos, atendimento ${Math.round((s.atendimento ?? 0) * 100)}% e ${s.consentidosLiquida} consentidos` }
        : { estado: "IGNICAO", motivo: motivoIgnicao(s, cfg) };
    case "LIQUIDA":
      return { estado: "LIQUIDA", motivo: `${s.ativos} ativos, atendimento ${Math.round((s.atendimento ?? 0) * 100)}% e ${s.consentidosLiquida} consentidos` };
    case "DORMENTE":
      // Recuperação: volta a subir UM passo quando os sinais reaparecem; sem sinal, segue DORMENTE.
      if (semNada) return { estado: "DORMENTE", motivo: `${cfg.dormenteSemNadaDias} dias sem nenhuma atividade` };
      if (semPedidoComAtivos) return { estado: "DORMENTE", motivo: `${cfg.dormenteSemPedidoDias} dias sem pedido, com profissionais ativos` };
      return g.demanda ? { estado: "DEMANDA", motivo: motivoDemanda(s, cfg) } : { estado: "FECHADA", motivo: "sem sinal de demanda" };
  }
}
