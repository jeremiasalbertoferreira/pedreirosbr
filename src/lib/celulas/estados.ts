/**
 * Máquina de estados da célula cidade × ofício (fase 13). Função PURA: dado o estado atual e os sinais
 * medidos (de Evento/dados reais), devolve o estado-alvo e o motivo. A coleta dos sinais e a gravação do
 * histórico vivem em src/lib/celulas/worker.ts (rodado 1x/dia pelo worker).
 *
 * Estados: FECHADA (inicial, sem sinal) → DEMANDA → IGNICAO → LIQUIDA; qualquer estado ATIVO pode cair
 * para DORMENTE. Uma célula FECHADA que fica quieta continua FECHADA (não "adormece"): só adormece quem
 * já saiu de FECHADA. De DORMENTE a célula volta a subir quando os sinais reaparecem.
 *
 * As transições do prompt:
 *   FECHADA→DEMANDA: ≥1 pedido consentido em 30 dias OU ≥20 cálculos locais na janela.
 *   DEMANDA→IGNICAO: ≥1 perfil publicado OU ≥3 ativos.
 *   IGNICAO→LIQUIDA: ≥3 ativos E atendimento ≥60% em 30 dias COM ≥5 consentidos.
 *   qualquer→DORMENTE: 45 dias sem pedido com ativos, OU 90 dias sem nada.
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

/** Estado-alvo da célula a partir do estado atual e dos sinais. Determinístico, sem efeitos colaterais. */
export function proximoEstado(atual: EstadoCelula, s: SinaisCelula, cfg: LimiaresCelula = lerLimiaresCelula()): TransicaoCelula {
  // Dormência só se aplica a células que já SAÍRAM de FECHADA. Uma célula nova e quieta segue FECHADA.
  if (atual !== "FECHADA") {
    if (!s.temAtividade) {
      return { estado: "DORMENTE", motivo: `${cfg.dormenteSemNadaDias} dias sem nenhuma atividade` };
    }
    if (s.ativos >= 1 && s.consentidosSemPedido < 1) {
      return { estado: "DORMENTE", motivo: `${cfg.dormenteSemPedidoDias} dias sem pedido, com profissionais ativos` };
    }
  }
  // Níveis de vida, do mais alto para o mais baixo (recuperação de DORMENTE também passa por aqui).
  if (
    s.ativos >= cfg.liquidaAtivos &&
    s.atendimento != null &&
    s.atendimento >= cfg.liquidaAtendimentoMin &&
    s.consentidosLiquida >= cfg.liquidaConsentidos
  ) {
    return { estado: "LIQUIDA", motivo: `${s.ativos} ativos, atendimento ${Math.round(s.atendimento * 100)}% e ${s.consentidosLiquida} consentidos` };
  }
  if (s.perfisPublicados >= cfg.ignicaoPerfis || s.ativos >= cfg.ignicaoAtivos) {
    return { estado: "IGNICAO", motivo: s.perfisPublicados >= cfg.ignicaoPerfis ? `${s.perfisPublicados} perfil(is) publicado(s)` : `${s.ativos} profissionais ativos` };
  }
  if (s.consentidosDemanda >= cfg.demandaConsentidos || s.calculosDemanda >= cfg.demandaCalculos) {
    return { estado: "DEMANDA", motivo: s.consentidosDemanda >= cfg.demandaConsentidos ? `${s.consentidosDemanda} pedido(s) consentido(s)` : `${s.calculosDemanda} cálculos locais` };
  }
  return { estado: "FECHADA", motivo: "sem sinal de demanda" };
}
