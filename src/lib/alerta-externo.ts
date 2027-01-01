/**
 * Alerta FORA do WhatsApp (e-mail). Existe porque todo aviso ao operador saía pelo próprio WhatsApp: se o
 * WhatsApp parasse (token vencido, número movido, conta restrita), o aviso da parada parava junto.
 *
 * Desligado por padrão: só envia com as três variáveis preenchidas e válidas (`ALERTA_EMAIL_API_KEY`,
 * `ALERTA_EMAIL_DE`, `ALERTA_EMAIL_PARA`). O envio é um POST no formato da API do Resend
 * (`https://api.resend.com/emails`); `ALERTA_EMAIL_API_URL` troca o endereço por outro compatível.
 *
 * Regras: nunca lança, nunca registra a chave nem os endereços, e o texto que chega aqui é sempre
 * agregado (estado, contagem, motivo) — quem chama não passa telefone, nome, CPF nem conteúdo de mensagem.
 * Cada alerta tem uma CHAVE: a mesma chave só sai uma vez (reserva em `SystemState`). Se o envio falhar, a
 * reserva é desfeita para a próxima execução tentar de novo.
 */
import type { Prisma, PrismaClient } from "@prisma/client";

type Db = PrismaClient | Prisma.TransactionClient;
type Env = Record<string, string | undefined>;

export const ALERTA_EXTERNO_PREFIXO = "alerta-externo:";
const URL_PADRAO = "https://api.resend.com/emails";
const EMAIL = /^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]+$/;
/** Remetente: "nome <email>" ou só o e-mail. */
const REMETENTE = /^(?:[^<>"\r\n]{1,80}\s)?<?([^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]+)>?$/;
const DIAS_GUARDA = 30;

export interface ConfigAlertaExterno {
  url: string;
  chave: string;
  de: string;
  para: string[];
}

/** Configuração válida ou null (desligado). Qualquer campo ausente ou inválido desliga o canal inteiro. */
export function configAlertaExterno(env: Env = process.env): ConfigAlertaExterno | null {
  const chave = (env.ALERTA_EMAIL_API_KEY ?? "").trim();
  const de = (env.ALERTA_EMAIL_DE ?? "").trim();
  const para = (env.ALERTA_EMAIL_PARA ?? "").split(",").map(e => e.trim()).filter(Boolean);
  const url = (env.ALERTA_EMAIL_API_URL ?? "").trim() || URL_PADRAO;
  if (!chave || !de || !para.length || para.length > 3) return null;
  if (!REMETENTE.test(de) || !para.every(e => EMAIL.test(e))) return null;
  try {
    if (new URL(url).protocol !== "https:") return null;
  } catch {
    return null;
  }
  return { url, chave, de, para };
}

export function alertaExternoConfigurado(env: Env = process.env): boolean {
  return configAlertaExterno(env) !== null;
}

/** Envia o e-mail. true só com resposta 2xx. Nunca lança. */
export async function enviarAlertaExterno(assunto: string, texto: string, env: Env = process.env): Promise<boolean> {
  const cfg = configAlertaExterno(env);
  if (!cfg) return false;
  try {
    const resp = await fetch(cfg.url, {
      method: "POST",
      signal: AbortSignal.timeout(10_000),
      headers: { Authorization: `Bearer ${cfg.chave}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: cfg.de, to: cfg.para, subject: `[PedreirosBR] ${assunto}`.slice(0, 200), text: texto.slice(0, 4000) }),
    });
    if (!resp.ok) console.error("[alerta-externo] envio recusado:", resp.status);
    return resp.ok;
  } catch {
    console.error("[alerta-externo] falha de rede no envio");
    return false;
  }
}

export type ResultadoAlertaExterno = "enviado" | "repetido" | "desligado" | "falhou";

/**
 * Envia o alerta desta chave no máximo uma vez. A reserva vem antes do envio (duas execuções simultâneas
 * não mandam em dobro); envio que falha desfaz a reserva. Nunca lança.
 */
export async function alertarForaDoWhatsappUmaVez(db: Db, chave: string, assunto: string, texto: string): Promise<ResultadoAlertaExterno> {
  if (!alertaExternoConfigurado()) return "desligado";
  const key = `${ALERTA_EXTERNO_PREFIXO}${chave}`.slice(0, 190);
  try {
    const reserva = await db.systemState.createMany({ data: [{ key, value: new Date().toISOString() }], skipDuplicates: true });
    if (!reserva.count) return "repetido";
    if (await enviarAlertaExterno(assunto, texto)) return "enviado";
    await db.systemState.deleteMany({ where: { key } }).catch(() => {});
    return "falhou";
  } catch {
    return "falhou";
  }
}

/** Apaga as reservas antigas (30 dias): servem só para não repetir o mesmo alerta. Nunca lança. */
export async function limparAlertasExternosAntigos(db: Db, agora: Date = new Date()): Promise<number> {
  try {
    const r = await db.systemState.deleteMany({
      where: { key: { startsWith: ALERTA_EXTERNO_PREFIXO }, updatedAt: { lt: new Date(agora.getTime() - DIAS_GUARDA * 86400000) } },
    });
    return r.count;
  } catch {
    return 0;
  }
}
