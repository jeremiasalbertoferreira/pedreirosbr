/**
 * Configuração da vitrine de anúncios (fase 20). TUDO lido do ambiente em tempo de execução, com padrão
 * SEGURO (desligado), validação e faixa. Valores e textos públicos de preço vêm SÓ deste módulo.
 *
 * Dois interruptores independentes, ambos desligados por padrão:
 *   - ADS_HABILITADO: sem isto nenhuma peça é servida; o cadastro/painel respondem "em breve". Aceita também
 *     o valor "demanda": a vitrine fica desligada até existirem cidades suficientes com demanda real e então
 *     liga sozinha (ver ativacao.ts). A decisão fica num cache do processo, como o disjuntor da cobrança.
 *   - ADS_COBRANCA_HABILITADA: sem isto nenhuma recarga é emitida (além do disjuntor e de
 *     cobrancaAutomaticaHabilitada(), que também bloqueiam a recarga).
 */
import { createHmac } from "node:crypto";

type Env = Record<string, string | undefined>;

const LIGADO = new Set(["true", "1", "on", "sim"]);

/** Flag on/off (padrão desligado). */
function flag(valor: string | undefined): boolean {
  return LIGADO.has((valor ?? "").trim().toLowerCase());
}

/** Inteiro dentro da faixa [min, max], ou o padrão (fail-closed). */
function inteiroEntre(valor: string | undefined, min: number, max: number, padrao: number): number {
  if (valor === undefined || valor.trim() === "") return padrao;
  const n = Number(valor);
  return Number.isInteger(n) && n >= min && n <= max ? n : padrao;
}

export type ModoAds = "desligado" | "ligado" | "demanda";

/** Modo da vitrine: ligado à mão, por demanda, ou desligado (padrão; valor desconhecido também desliga). */
export function modoAds(env: Env = process.env): ModoAds {
  const v = (env.ADS_HABILITADO ?? "").trim().toLowerCase();
  if (LIGADO.has(v)) return "ligado";
  return v === "demanda" ? "demanda" : "desligado";
}

// Última decisão conhecida do modo "demanda" (SystemState `anuncios:ativacao`). Começa desligada: depois de
// um restart frio a vitrine fica fechada até o primeiro tick do worker recarregar (fail-closed).
let ativacaoPorDemanda = false;

/** Atualiza o cache do processo. Só ativacao.ts chama. */
export function definirAtivacaoAdsPorDemanda(ligado: boolean): void {
  ativacaoPorDemanda = ligado;
}

/** Servir anúncios está ligado? (padrão não). No modo "demanda", vale a decisão guardada pelo worker. */
export function adsHabilitado(env: Env = process.env): boolean {
  const modo = modoAds(env);
  return modo === "ligado" || (modo === "demanda" && ativacaoPorDemanda);
}

/** Cidades com demanda real exigidas para a vitrine ligar sozinha no modo "demanda" (padrão 10; 1–5000). */
export function adsDemandaCidadesMin(env: Env = process.env): number {
  return inteiroEntre(env.ADS_DEMANDA_CIDADES_MIN, 1, 5000, 10);
}

/**
 * Espaço vazio se anuncia? (padrão não). Ligado, a posição `cidade` sem anunciante mostra um aviso da
 * própria casa ("Sua loja aqui") nas cidades com demanda real. Só vale com a vitrine ligada.
 */
export function adsEspacoVazioHabilitado(env: Env = process.env): boolean {
  return flag(env.ADS_ESPACO_VAZIO_HABILITADO);
}

/** Emitir recarga de saldo está ligado? (padrão não). O disjuntor e cobrancaAutomaticaHabilitada também valem. */
export function adsCobrancaHabilitada(env: Env = process.env): boolean {
  return flag(env.ADS_COBRANCA_HABILITADA);
}

/**
 * API pública v1 e servidor MCP do anunciante estão ligados? (padrão não). Exige TAMBÉM adsHabilitado():
 * sem a vitrine ligada não há o que a API exponha. Desligado → a API e o MCP respondem 404/"desligado".
 */
export function adsApiHabilitada(env: Env = process.env): boolean {
  return adsHabilitado(env) && flag(env.ADS_API_HABILITADA);
}

/** Limite de requisições de LEITURA por chave, por minuto (padrão 120). */
export function adsApiLimiteLeituraMin(env: Env = process.env): number {
  return inteiroEntre(env.ADS_API_LIMITE_LEITURA_MIN, 1, 100000, 120);
}
/** Limite de requisições de ESCRITA por chave, por minuto (padrão 30). */
export function adsApiLimiteEscritaMin(env: Env = process.env): number {
  return inteiroEntre(env.ADS_API_LIMITE_ESCRITA_MIN, 1, 100000, 30);
}
/** Limite de FALHAS de autenticação por IP, por minuto (padrão 30). */
export function adsApiLimiteFalhaAuthMin(env: Env = process.env): number {
  return inteiroEntre(env.ADS_API_LIMITE_FALHA_AUTH_MIN, 1, 100000, 30);
}

/**
 * Segredo HMAC dos tokens de clique/impressão e do hash de visitante. Usa ADS_SEGREDO; se vazio, deriva de
 * RETENCAO_PSEUDONIMO_SEGREDO com HMAC e rótulo "anuncios". Sem nenhum dos dois → null: não serve anúncio.
 */
export function segredoAnuncios(env: Env = process.env): string | null {
  const direto = (env.ADS_SEGREDO ?? "").trim();
  if (direto) return direto;
  const base = (env.RETENCAO_PSEUDONIMO_SEGREDO ?? "").trim();
  if (base) return createHmac("sha256", base).update("anuncios").digest("hex");
  return null;
}

/** Faixas e preços (centavos). */
export function adsCpcMinCentavos(env: Env = process.env): number {
  return inteiroEntre(env.ADS_CPC_MIN_CENTAVOS, 1, 100000000, 50);
}
export function adsOrcamentoDiarioMinCentavos(env: Env = process.env): number {
  return inteiroEntre(env.ADS_ORCAMENTO_DIARIO_MIN_CENTAVOS, 1, 100000000, 500);
}
export function adsRecargaMinCentavos(env: Env = process.env): number {
  return inteiroEntre(env.ADS_RECARGA_MIN_CENTAVOS, 100, 100000000, 5000);
}
export function adsRecargaMaxCentavos(env: Env = process.env): number {
  return inteiroEntre(env.ADS_RECARGA_MAX_CENTAVOS, 100, 100000000, 500000);
}
export function adsPrecoCidadeCentavos(env: Env = process.env): number {
  return inteiroEntre(env.ADS_PRECO_CIDADE_CENTAVOS, 1, 100000000, 3900);
}
export function adsPrecoCapitalCentavos(env: Env = process.env): number {
  return inteiroEntre(env.ADS_PRECO_CAPITAL_CENTAVOS, 1, 100000000, 7900);
}
export function adsPrecoCategoriaCentavos(env: Env = process.env): number {
  return inteiroEntre(env.ADS_PRECO_CATEGORIA_CENTAVOS, 1, 100000000, 29000);
}
export function adsPatrocinioLocalMax(env: Env = process.env): number {
  return inteiroEntre(env.ADS_PATROCINIO_LOCAL_MAX, 1, 100, 3);
}
export function adsCliquesCobradosMaxVisitanteDia(env: Env = process.env): number {
  return inteiroEntre(env.ADS_CLIQUES_COBRADOS_MAX_VISITANTE_DIA, 1, 1000, 3);
}

/** Consulta pública de CNPJ: "brasilapi" liga; qualquer outra coisa desliga. */
export function adsConsultaCnpj(env: Env = process.env): "brasilapi" | null {
  return (env.ADS_CONSULTA_CNPJ ?? "").trim().toLowerCase() === "brasilapi" ? "brasilapi" : null;
}

/** As 27 capitais (slug de src/lib/data/cidades.ts). Preço de patrocínio local usa o preço de capital nelas. */
export const CAPITAIS = new Set<string>([
  "sao-paulo-sp", "rio-de-janeiro-rj", "brasilia-df", "fortaleza-ce", "salvador-ba",
  "belo-horizonte-mg", "manaus-am", "curitiba-pr", "recife-pe", "goiania-go",
  "belem-pa", "porto-alegre-rs", "sao-luis-ma", "maceio-al", "campo-grande-ms",
  "teresina-pi", "joao-pessoa-pb", "natal-rn", "cuiaba-mt", "aracaju-se",
  "florianopolis-sc", "porto-velho-ro", "macapa-ap", "rio-branco-ac", "boa-vista-rr",
  "palmas-to", "vitoria-es",
]);

export function ehCapital(cidadeSlug: string): boolean {
  return CAPITAIS.has(cidadeSlug);
}

/** Preço mensal do patrocínio local para uma cidade (capital × não capital). */
export function precoPatrocinioLocalCentavos(cidadeSlug: string, env: Env = process.env): number {
  return ehCapital(cidadeSlug) ? adsPrecoCapitalCentavos(env) : adsPrecoCidadeCentavos(env);
}

/** Dias de um período de patrocínio (30). */
export const PATROCINIO_PERIODO_DIAS = 30;

/** Faixa de porte (posição materiais) a partir do total estimado em centavos. */
export function porteDoTotal(totalCentavos: number | null | undefined): "pequeno" | "medio" | "grande" | null {
  if (totalCentavos == null || !Number.isFinite(totalCentavos) || totalCentavos <= 0) return null;
  if (totalCentavos < 500000) return "pequeno"; // < R$ 5 mil
  if (totalCentavos <= 3000000) return "medio"; // R$ 5-30 mil
  return "grande"; // > R$ 30 mil
}

export const PORTES = ["pequeno", "medio", "grande"] as const;
export const POSICOES = ["materiais", "cidade", "servico", "pedido_confirmado"] as const;
export type Posicao = (typeof POSICOES)[number];

/** Dia no fuso America/Sao_Paulo (YYYY-MM-DD) — chave dos agregados diários e da janela de clique por dia. */
export function diaSaoPaulo(date: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
}
