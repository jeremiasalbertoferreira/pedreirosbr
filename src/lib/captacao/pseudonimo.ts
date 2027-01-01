/**
 * Pseudônimo do telefone (HMAC) e consulta da SAÍDA durável do recrutamento.
 *
 * Fica num módulo próprio para que a captação (index.ts) e o recrutamento (recrutamento.ts) usem a MESMA
 * resposta à pergunta "esta pessoa pediu para não ser contatada?". Antes, só o convite automático consultava a
 * saída durável; a lista ao operador não, e alguém que respondeu SAIR podia reaparecer como candidato a
 * abordar à mão num pedido de outro serviço.
 *
 * Nunca guardamos o telefone em claro no registro durável: só o HMAC.
 */
import { createHmac, randomBytes } from "node:crypto";
import { prisma } from "../db";
import { normalizarWhatsApp } from "../public-request";

const SALT_KEY = "recrutamento:pseudonimo-salt";
let saltCache: string | null = null; // sal do SystemState em cache (só quando não há segredo no env)

/** Segredo do HMAC: RETENCAO_PSEUDONIMO_SEGREDO (o mesmo da retenção) ou um sal estável no SystemState. */
async function segredoHash(): Promise<string> {
  const env = (process.env.RETENCAO_PSEUDONIMO_SEGREDO ?? "").trim();
  if (env) return env;
  if (saltCache) return saltCache;
  await prisma.systemState.createMany({ data: [{ key: SALT_KEY, value: randomBytes(32).toString("hex") }], skipDuplicates: true });
  const row = await prisma.systemState.findUnique({ where: { key: SALT_KEY } });
  saltCache = row?.value ?? "pedreirosbr-recrutamento";
  return saltCache;
}

/** HMAC-SHA256 do telefone normalizado (DDD + número). Estável e não reversível; nunca o número em claro. */
export async function hashTelefone(whatsapp: string): Promise<string> {
  const n = normalizarWhatsApp(whatsapp) ?? String(whatsapp ?? "");
  return createHmac("sha256", await segredoHash()).update(n).digest("hex");
}

/**
 * Entre os negócios informados, quais pediram SAÍDA durável (RecrutamentoContato.optOut), por telefone (HMAC)
 * OU por placeId? Devolve os telefones e placeIds a excluir. LANÇA se a consulta falhar: quem chama decide —
 * em dúvida, a lista ao operador não deve sair com alguém que pode ter pedido para não ser contatado.
 */
export async function saidaDuravel(negocios: { placeId?: string | null; telefone?: string | null }[]): Promise<{ telefones: Set<string>; placeIds: Set<string> }> {
  const telefones = new Set<string>();
  const placeIds = new Set<string>();
  const porHash = new Map<string, string>();
  for (const n of negocios) if (n.telefone) porHash.set(await hashTelefone(n.telefone), n.telefone);
  const ids = [...new Set(negocios.map((n) => n.placeId).filter((x): x is string => !!x))];
  if (!porHash.size && !ids.length) return { telefones, placeIds };
  const rows = await prisma.recrutamentoContato.findMany({
    where: { optOut: true, OR: [
      ...(porHash.size ? [{ telefoneHash: { in: [...porHash.keys()] } }] : []),
      ...(ids.length ? [{ placeId: { in: ids } }] : []),
    ] },
    select: { telefoneHash: true, placeId: true },
  });
  for (const r of rows) {
    const tel = porHash.get(r.telefoneHash);
    if (tel) telefones.add(tel);
    if (r.placeId) placeIds.add(r.placeId);
  }
  return { telefones, placeIds };
}
