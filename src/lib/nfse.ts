/**
 * NFS-e — só o lado do código (fase 6). NÃO configura nada fiscal: apenas registra uma NotaFiscal quando
 * um pagamento é confirmado pelo webhook (de forma idempotente, sem alterar a lógica de entrega) e deixa
 * pronta a emissão automática atrás de flags.
 *
 * Emissão de verdade só acontece com NFSE_AUTOMATICA=true E a configuração fiscal presente
 * (NFSE_SERVICO_CODIGO, NFSE_SERVICO_DESCRICAO, NFSE_ISS_ALIQUOTA). Sem isso, a nota nasce/fica
 * PENDENTE_CONFIG e a emissão é manual (Emissor Nacional) — ver docs/NFSE.md. NUNCA chama rede em teste:
 * `emitirNotasPendentes` é no-op enquanto a automação estiver desligada ou sem config.
 *
 * NUNCA grava CPF/CNPJ do profissional aqui (já está no Asaas) nem telefone de cliente.
 */
import type { Prisma, PrismaClient } from "@prisma/client";
import { asaasConfigurado } from "./asaas";

type Db = PrismaClient | Prisma.TransactionClient;
type Env = Record<string, string | undefined>;

export type OrigemNota = "PAGAMENTO_AVULSO" | "MENSALIDADE";

export interface ConfigNfse {
  servicoCodigo: string;
  servicoDescricao: string;
  issAliquota: number;
}

/** Configuração fiscal mínima para emitir. Sem qualquer um dos campos, devolve null (nota fica PENDENTE_CONFIG). */
export function configNfse(env: Env = process.env): ConfigNfse | null {
  const servicoCodigo = (env.NFSE_SERVICO_CODIGO ?? "").trim();
  const servicoDescricao = (env.NFSE_SERVICO_DESCRICAO ?? "").trim();
  const issBruto = (env.NFSE_ISS_ALIQUOTA ?? "").trim();
  const issAliquota = Number(issBruto);
  if (!servicoCodigo || !servicoDescricao || issBruto === "" || !Number.isFinite(issAliquota) || issAliquota < 0 || issAliquota > 100) {
    return null;
  }
  return { servicoCodigo, servicoDescricao, issAliquota };
}

/** Emissão automática ligada (padrão desligada). Só emite de verdade com config presente e Asaas pronto. */
export function nfseAutomaticaHabilitada(env: Env = process.env): boolean {
  return (env.NFSE_AUTOMATICA ?? "").trim().toLowerCase() === "true" && !!configNfse(env) && asaasConfigurado();
}

/**
 * Registra (idempotente) a NotaFiscal de um pagamento confirmado. paymentId é único: repetir o webhook não
 * duplica. Estado inicial: PENDENTE se há configuração fiscal, senão PENDENTE_CONFIG. Devolve se criou agora.
 */
export async function registrarNotaFiscal(db: Db, dados: { origem: OrigemNota; paymentId: string; valorCentavos: number; professionalId: string }): Promise<boolean> {
  const estado = configNfse() ? "PENDENTE" : "PENDENTE_CONFIG";
  const r = await db.notaFiscal.createMany({ data: [{ ...dados, estado }], skipDuplicates: true });
  return r.count > 0;
}

/** Emissor de NFS-e: interface mínima para desacoplar o provedor. */
export interface EmissorNfse {
  emitir(nota: { paymentId: string; valorCentavos: number; professionalId: string; origem: string }, config: ConfigNfse): Promise<{ numero?: string }>;
}

/** Implementação Asaas (endpoint de notas fiscais). Só é chamada por emitirNotasPendentes com a automação ligada. */
export const emissorAsaas: EmissorNfse = {
  async emitir(nota, config) {
    const base = process.env.ASAAS_ENV === "sandbox" ? "https://api-sandbox.asaas.com/v3" : "https://api.asaas.com/v3";
    const resp = await fetch(`${base}/invoices`, {
      method: "POST", cache: "no-store", redirect: "error", signal: AbortSignal.timeout(10_000),
      headers: { access_token: process.env.ASAAS_API_KEY!, "Content-Type": "application/json" },
      body: JSON.stringify({
        payment: nota.paymentId,
        serviceDescription: config.servicoDescricao,
        observations: "PedreirosBR",
        value: nota.valorCentavos / 100,
        deductions: 0,
        effectiveDate: new Date().toISOString().slice(0, 10),
        municipalServiceCode: config.servicoCodigo,
        taxes: { iss: config.issAliquota, retainIss: false },
      }),
    });
    if (!resp.ok) throw new Error(`asaas_nfse_http_${resp.status}`);
    const json = await resp.json() as { number?: string; id?: string };
    return { numero: json.number ?? json.id };
  },
};

/**
 * Worker: emite as notas PENDENTE quando a automação está ligada e configurada. No-op (0, sem rede) se
 * NFSE_AUTOMATICA não estiver ligada ou faltar config — é o padrão, inclusive em teste. Bounded por execução.
 */
export async function emitirNotasPendentes(db: PrismaClient, emissor: EmissorNfse = emissorAsaas, max = 25): Promise<number> {
  const config = configNfse();
  if (!nfseAutomaticaHabilitada() || !config) return 0;
  const pendentes = await db.notaFiscal.findMany({ where: { estado: "PENDENTE" }, take: max, orderBy: { createdAt: "asc" } });
  let emitidas = 0;
  for (const nota of pendentes) {
    // Reserva a nota (PENDENTE → EMITINDO implícito via condição) para não emitir duas vezes em corrida.
    const claimed = await db.notaFiscal.updateMany({ where: { id: nota.id, estado: "PENDENTE" }, data: { estado: "EMITIDA", emitidaEm: new Date() } });
    if (!claimed.count) continue;
    try {
      const { numero } = await emissor.emitir({ paymentId: nota.paymentId, valorCentavos: nota.valorCentavos, professionalId: nota.professionalId, origem: nota.origem }, config);
      await db.notaFiscal.update({ where: { id: nota.id }, data: { numero: numero ?? null } });
      emitidas++;
    } catch (e) {
      // Falha na emissão: marca ERRO para conferência manual; nunca repete o POST às cegas.
      await db.notaFiscal.update({ where: { id: nota.id }, data: { estado: "ERRO", emitidaEm: null, erro: (e as Error).message?.slice(0, 200) ?? "erro" } }).catch(() => {});
    }
  }
  return emitidas;
}
