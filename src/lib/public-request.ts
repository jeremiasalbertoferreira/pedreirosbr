import { createHash } from "node:crypto";
import { prisma } from "./db";
import { lerCorpoLimitado } from "./webhook-security";

export const CONSENT_VERSION = "2026-09-08";
/**
 * Consentimento do cliente v2 (fase 6). Texto curto e claro de que o contato vai a UM profissional por
 * vez, que ele pode pagar uma taxa para receber o contato, que só quem aceitar recebe o telefone e que o
 * pedido vale por 7 dias. Os formulários passam a enviar SÓ esta versão; a anterior continua válida para
 * pedidos já criados e é aceita pela API durante o período de transição abaixo (não invalida pedidos antigos).
 */
export const CONSENT_VERSION_CLIENTE = "2026-12-09";
/**
 * Fim do período de transição em que a API ainda aceita a versão legada do consentimento do cliente em
 * pedidos NOVOS. Depois desta data, só a v2 é aceita na entrada; pedidos já gravados com a versão legada
 * continuam válidos (não reprocessamos nem invalidamos). Documentado em RESULTADO.md / política.
 */
export const CONSENT_LEGADO_ACEITO_ATE = new Date("2027-03-09T00:00:00.000Z");
/** Versões de consentimento do cliente aceitas em pedidos NOVOS, considerando a data de corte da legada. */
export function consentVersionsClienteAceitas(agora: Date = new Date()): string[] {
  return agora < CONSENT_LEGADO_ACEITO_ATE ? [CONSENT_VERSION_CLIENTE, CONSENT_VERSION] : [CONSENT_VERSION_CLIENTE];
}
/** Texto único do aceite do cliente (v2). Usado em formulários, confirmação no WhatsApp, termos e política. */
export const TEXTO_CONSENTIMENTO_CLIENTE =
  "Seu contato vai para UM profissional por vez. O profissional pode pagar uma taxa ao PedreirosBR para " +
  "receber seu contato. Se ele não aceitar, podemos oferecer a outro profissional; só quem aceitar recebe " +
  "seu telefone. O pedido vale por 7 dias.";
/**
 * Versão NOMINAL do consentimento do cliente (v2, fase 8): quando o pedido é feito pelo botão
 * "Pedir orçamento a [Nome]" no perfil público. Mesma versão de consentimento (CONSENT_VERSION_CLIENTE);
 * só o texto nomeia o profissional e deixa claro que, se ele não aceitar, outro só recebe com o SIM do cliente.
 */
export function textoConsentimentoNominal(nome: string): string {
  const primeiro = (nome || "").trim().split(/\s+/)[0] || "o profissional";
  return (
    `Seu contato vai para ${primeiro}. O profissional pode pagar uma taxa ao PedreirosBR para receber seu ` +
    `contato. Se ${primeiro} não aceitar, só oferecemos a outro profissional se você autorizar; e só quem ` +
    `aceitar recebe seu telefone. O pedido vale por 7 dias.`
  );
}
/**
 * Versão do consentimento para o LINK PESSOAL /ir (fase 10). Mesma versão v2 (CONSENT_VERSION_CLIENTE); o
 * texto deixa claro que o contato vai DIRETO ao profissional escolhido, SEM custo para ele (não há etapa de
 * pagar/aceitar), e que só vai a outro se o cliente autorizar. Reflete exatamente o que o código faz (PROPRIO).
 */
export function textoConsentimentoProprio(nome: string): string {
  const primeiro = (nome || "").trim().split(/\s+/)[0] || "o profissional";
  return (
    `Seu contato vai direto para ${primeiro}, sem custo para ele. Se ${primeiro} não puder atender, só ` +
    `oferecemos a outro profissional se você autorizar; e só quem aceitar recebe seu telefone. O pedido vale por 7 dias.`
  );
}
/**
 * Versão do consentimento do cadastro de profissional. Subiu com o modelo novo (perfil grátis,
 * primeiros N clientes grátis, depois por cliente ou assinatura, sempre com aceite antes de cobrar;
 * sem exclusividade). O aceite dos termos é obrigatório; o opt-in de receber contatos é opcional.
 */
export const CONSENT_VERSION_PROFISSIONAL = "2026-12-08";
/**
 * Forma canônica de um número nacional (DDD + número, sem o 55).
 * Fora dos DDDs 11–19, 21, 22, 24, 27 e 28 a Meta costuma identificar o mesmo
 * celular SEM o nono dígito. Guardar e comparar sempre com o 9 evita que a
 * confirmação falhe só por causa dessa diferença de formato.
 */
export function canonicoWhatsApp(nacional: string) {
  return /^[1-9]\d[6-9]\d{7}$/.test(nacional) ? `${nacional.slice(0, 2)}9${nacional.slice(2)}` : nacional;
}
export function normalizarWhatsApp(input: unknown) {
  const raw = String(input ?? "").replace(/\D/g, "");
  const value = raw.startsWith("55") && raw.length >= 12 ? raw.slice(2) : raw;
  return /^[1-9]\d\d{8,9}$/.test(value) ? canonicoWhatsApp(value) : null;
}
/**
 * IP visto pelo proxy do Coolify (última entrada de X-Forwarded-For; as anteriores
 * são informadas pelo próprio visitante e não são confiáveis). Sem o cabeçalho
 * não há como limitar por origem, então devolve null.
 */
export function ipDoCliente(req: Request) {
  const ip = (req.headers.get("x-forwarded-for") ?? "").split(",").pop()?.trim() ?? "";
  return /^[0-9a-fA-F.:]{3,45}$/.test(ip) ? ip : null;
}
/** Limite por origem. O IP só entra na chave, que é gravada como hash. */
export async function limitarPorIp(req: Request, escopo: string, max: number, minutes = 60) {
  const ip = ipDoCliente(req);
  return ip ? limitar(`ip:${escopo}:${ip}`, max, minutes) : true;
}
export async function corpoPublico(req: Request) {
  const origin = req.headers.get("origin");
  if (origin && origin !== new URL(req.url).origin && origin !== "https://pedreirosbr.com.br" && origin !== "https://www.pedreirosbr.com.br") throw new Error("origem_invalida");
  const body = JSON.parse((await lerCorpoLimitado(req, 16384)).toString("utf8"));
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("payload_invalido");
  return body;
}
export async function limitar(chave: string, max = 5, minutes = 60) {
  const window = Math.floor(Date.now() / (minutes * 60000));
  const key = createHash("sha256").update(`${chave}:${window}`).digest("hex");
  const row = await prisma.requestLimit.upsert({ where: { key },
    create: { key, expiresAt: new Date((window + 1) * minutes * 60000) }, update: { count: { increment: 1 } },
  });
  return row.count <= max;
}
