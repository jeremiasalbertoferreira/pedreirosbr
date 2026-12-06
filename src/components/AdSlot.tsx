import { lerConfigMonetizacao } from "../lib/monetizacao/config";
import { AnuncioAdSense } from "./AnuncioAdSense";

/**
 * Espaço de anúncio. DESLIGADO por padrão: renderiza nada sem ADSENSE_ENABLED=true, NEXT_PUBLIC_ADSENSE_CLIENT
 * e NEXT_PUBLIC_ADSENSE_SLOT válidos, e mesmo ligado só aparece para quem aceitou publicidade nos cookies.
 *
 * Regras de uso (o teste de SEO confere):
 *  - só em página indexável e com conteúdo próprio (calculadoras com explicação e perguntas frequentes);
 *  - nunca em página de cidade, home, formulário, cadastro nem página noindex;
 *  - sempre DEPOIS de blocos de texto e longe do botão de calcular e do resultado, para evitar clique acidental.
 */
export function AdSlot({ posicao, indexavel = true, calculadora }: { posicao: "meio" | "fim"; indexavel?: boolean; calculadora?: string }) {
  if (!indexavel) return null;
  const { adsense } = lerConfigMonetizacao();
  if (!adsense.ativo || !adsense.client || !adsense.slot) return null;
  return <AnuncioAdSense client={adsense.client} slot={adsense.slot} posicao={posicao} calculadora={calculadora} />;
}
