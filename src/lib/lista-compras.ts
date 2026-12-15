/**
 * Lista de materiais do PEDIDO (fase 18). Quem pede orçamento a partir de uma calculadora recebe a lista
 * de materiais estimada do próprio cálculo, com links para comparar preço. É um SERVIÇO ("guarde sua lista"),
 * não uma venda. A lista é sempre montada NO SERVIDOR (ver src/app/api/lead/route.ts), nunca vinda do navegador.
 *
 * Onde a lista aparece:
 *  - página pública /lista/[codigo] (token aleatório, noindex, sem PII);
 *  - bloco discreto na confirmação do pedido no site (reutiliza MateriaisParaObra);
 *  - uma única linha na resposta automática ao CONFIRMAR do cliente no WhatsApp (dentro da janela de 24 h).
 *
 * Kill switch: LISTA_COMPRAS_CLIENTE (padrão "on"). "off" desliga a linha do WhatsApp, o bloco da confirmação
 * e faz a página /lista responder 404. A lista fica disponível enquanto o pedido existir e não tiver passado
 * LISTA_COMPRAS_DIAS (60) da criação; depois, 404. Se a retenção LGPD anonimizar o pedido, a lista some junto.
 */
import { randomBytes } from "node:crypto";
import type { MaterialBusca } from "./monetizacao/afiliados";

type Env = Record<string, string | undefined>;

/** Dias em que a lista do pedido fica disponível, a partir da criação. Depois, a página responde 404. */
export const LISTA_COMPRAS_DIAS = 60;

/** Kill switch da lista de materiais do cliente. Padrão ligado; só "off" (sem distinção de caixa) desliga. */
export function listaComprasClienteAtiva(env: Env = process.env): boolean {
  return (env.LISTA_COMPRAS_CLIENTE ?? "on").trim().toLowerCase() !== "off";
}

/** Token aleatório de 256 bits (32 bytes) para a URL /lista/[codigo]. Nunca o id interno nem o código do pedido. */
export function gerarListaToken(): string {
  return randomBytes(32).toString("hex");
}

/** Extrai e valida a lista estruturada guardada em Lead.resultado.materiaisLista. Formato inesperado → []. */
export function listaDoResultado(resultado: unknown): MaterialBusca[] {
  if (!resultado || typeof resultado !== "object") return [];
  const bruto = (resultado as Record<string, unknown>).materiaisLista;
  if (!Array.isArray(bruto)) return [];
  const itens: MaterialBusca[] = [];
  for (const x of bruto) {
    if (!x || typeof x !== "object") continue;
    const m = x as Record<string, unknown>;
    if (typeof m.rotulo === "string" && typeof m.termo === "string" && m.rotulo && m.termo) {
      itens.push({
        rotulo: m.rotulo,
        termo: m.termo,
        ...(typeof m.curto === "string" ? { curto: m.curto } : {}),
        ...(typeof m.quantidade === "string" ? { quantidade: m.quantidade } : {}),
      });
    }
  }
  return itens;
}

type LeadParaLista = { listaToken: string | null; dadosApagadosEm: Date | null; createdAt: Date };

/**
 * O pedido ainda tem lista disponível para exibir? Precisa ter token, não estar anonimizado (retenção LGPD),
 * estar dentro da janela de 60 dias da criação e a lista do cliente estar ligada. Vale para a página /lista,
 * o bloco da confirmação e a linha do WhatsApp — a decisão é a mesma em todos.
 */
export function listaDisponivel(lead: LeadParaLista, agora: Date = new Date(), env: Env = process.env): boolean {
  if (!lead.listaToken || lead.dadosApagadosEm) return false;
  if (!listaComprasClienteAtiva(env)) return false;
  const corte = lead.createdAt.getTime() + LISTA_COMPRAS_DIAS * 86400000;
  return agora.getTime() <= corte;
}

/** URL pública da lista de um pedido, a partir do token. */
export function urlLista(siteUrl: string, token: string): string {
  return `${siteUrl}/lista/${token}`;
}
