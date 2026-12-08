/**
 * Trava ÚNICA de repasse de um pedido de cliente (fase 6). Toda vez que o sistema vai OFERECER um pedido
 * a um profissional ou LIBERAR o telefone do cliente, a decisão passa por `podeRepassar(lead)`. Juntar as
 * condições num só lugar evita que um caminho esqueça uma delas.
 *
 * Exige, cumulativamente:
 *  - telefone confirmado (`verifiedAt`) e repasse autorizado pelo dono do número (`consentAt`);
 *  - estado de entrega não REVOKED nem EXPIRED (pedido cancelado pelo cliente ou já vencido não circula);
 *  - `createdAt` e `consentAt` dentro da janela de 7 dias (JANELA_ENTREGA_DIAS);
 *  - telefone não apagado pela retenção LGPD (ver src/lib/retencao.ts): um lead anonimizado nunca é repassado.
 *
 * Não afrouxa nenhuma trava existente; só as reúne. Os pontos de uso continuam checando o que é específico
 * deles (ex.: estado da LeadDelivery, profissional elegível, cobrança ligada).
 */
import { JANELA_ENTREGA_DIAS } from "./pedidos";

/** Marcador não telefônico usado pela retenção ao anonimizar o telefone do cliente. */
export const PREFIXO_TELEFONE_APAGADO = "anon-";

/** O whatsapp do lead ainda é um telefone? Um telefone real é só dígitos; o marcador anon-<hash> não é. */
export function telefoneApagado(whatsapp: string | null | undefined): boolean {
  return !whatsapp || !/^\d{8,}$/.test(whatsapp);
}

export interface LeadParaRepasse {
  verifiedAt: Date | null;
  consentAt: Date | null;
  createdAt: Date;
  deliveryState: string;
  whatsapp: string;
}

/** Decisão única: este pedido pode ser oferecido a um profissional / ter o telefone liberado AGORA? */
export function podeRepassar(lead: LeadParaRepasse, agora: Date = new Date()): boolean {
  if (!lead.verifiedAt || !lead.consentAt) return false;
  if (lead.deliveryState === "REVOKED" || lead.deliveryState === "EXPIRED") return false;
  if (telefoneApagado(lead.whatsapp)) return false;
  const limite = agora.getTime() - JANELA_ENTREGA_DIAS * 86400000;
  if (lead.createdAt.getTime() < limite) return false;
  if (lead.consentAt.getTime() < limite) return false;
  return true;
}
