/**
 * Configuração de monetização (AdSense, afiliados e medição de origem).
 *
 * TUDO DESLIGADO POR PADRÃO: sem variável, o site não carrega script de terceiros, não mostra
 * anúncio, não mostra bloco de afiliado, não mostra banner de cookies e não grava medição.
 *
 * As páginas são estáticas: estas variáveis são lidas no BUILD (no Coolify, marcar como variável de
 * build; vale no próximo deploy). A rota /ads.txt é a única que lê no momento do pedido.
 * `lerConfigMonetizacao` recebe o ambiente como parâmetro de propósito: o Next só troca no build
 * as leituras literais de `process.env.NEXT_PUBLIC_*`, e assim a mesma função serve ao build e à rota.
 */

type Env = Record<string, string | undefined>;

export type ConfigMonetizacao = {
  adsense: { ativo: boolean; client: string | null; slot: string | null };
  afiliados: {
    mercadoLivre: { tool: string; word: string } | null;
    amazon: { tag: string } | null;
    ativo: boolean;
  };
  /** Mede origem do tráfego e cliques, só depois do aceite do visitante. */
  medicao: boolean;
  /** Existe alguma coisa não essencial que depende de consentimento: mostra o banner. */
  bannerNecessario: boolean;
};

const CLIENT_ADSENSE = /^ca-pub-\d{10,20}$/;
const SLOT_ADSENSE = /^\d{6,20}$/;
const ML_TOOL = /^\d{1,20}$/;
const ML_WORD = /^[A-Za-z0-9_-]{1,60}$/;
const AMAZON_TAG = /^[A-Za-z0-9-]{3,40}$/;

const verdadeiro = (v: string | undefined) => (v ?? "").trim().toLowerCase() === "true";
const limpo = (v: string | undefined) => (v ?? "").trim();

export function lerConfigMonetizacao(env: Env = process.env): ConfigMonetizacao {
  const clientBruto = limpo(env.NEXT_PUBLIC_ADSENSE_CLIENT);
  const slotBruto = limpo(env.NEXT_PUBLIC_ADSENSE_SLOT);
  const client = CLIENT_ADSENSE.test(clientBruto) ? clientBruto : null;
  const slot = SLOT_ADSENSE.test(slotBruto) ? slotBruto : null;
  // Anúncio só com a flag, o ID do editor e o ID do bloco, todos válidos.
  const adsAtivo = verdadeiro(env.ADSENSE_ENABLED) && !!client && !!slot;

  const tool = limpo(env.AFILIADO_ML_MATT_TOOL);
  const word = limpo(env.AFILIADO_ML_MATT_WORD);
  const mercadoLivre = ML_TOOL.test(tool) && ML_WORD.test(word) ? { tool, word } : null;
  // Compatível com a variável antiga (TAG_AMAZON), que nunca foi usada no código.
  const tag = limpo(env.AFILIADO_AMAZON_TAG) || limpo(env.TAG_AMAZON);
  const amazon = AMAZON_TAG.test(tag) ? { tag } : null;

  const medicao = verdadeiro(env.MEDICAO_ORIGEM_ENABLED);

  return {
    adsense: { ativo: adsAtivo, client, slot },
    afiliados: { mercadoLivre, amazon, ativo: !!(mercadoLivre || amazon) },
    medicao,
    bannerNecessario: adsAtivo || medicao,
  };
}

/** Linha do ads.txt do Google a partir do ID do editor (ca-pub-123 → pub-123). Null sem ID válido. */
export function linhaAdsTxt(env: Env = process.env): string | null {
  const { client } = lerConfigMonetizacao(env).adsense;
  if (!client) return null;
  return `google.com, ${client.replace(/^ca-/, "")}, DIRECT, f08c47fec0942fa0\n`;
}
