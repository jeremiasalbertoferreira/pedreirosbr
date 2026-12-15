"use client";

import { useId } from "react";
import { avisoAfiliado, REL_AFILIADO, linkAmazon, linkMercadoLivre, type MaterialBusca, type Parceiro } from "../lib/monetizacao/afiliados";
import { registrarTrafego } from "../lib/monetizacao/cliente";
import type { ConfigMonetizacao } from "../lib/monetizacao/config";

type Props = {
  materiais: MaterialBusca[];
  afiliados: ConfigMonetizacao["afiliados"];
  calculadora: string;
  /** título do bloco (padrão "Materiais para esta obra"); nos kits é o nome do grupo (Materiais/Ferramentas/EPI). */
  titulo?: string;
  /** mostra a lista mesmo sem afiliado configurado (sem botões) — página /lista e bloco da confirmação. */
  mostrarSemAfiliado?: boolean;
  /** página a registrar na medição; sem ela, usa window.location.pathname. Em /lista passamos "/lista"
   *  de propósito, para o token NUNCA entrar na medição de cliques. */
  pagina?: string;
  /** nota de rodapé do bloco (só aparece quando há links de loja). Padrão: a nota das calculadoras. */
  notaRodape?: string;
};

const NOTA_RODAPE_PADRAO =
  "Os termos de busca vêm das medidas que você informou. Quantidades em sacos ou barras são estimativas: confira a especificação e a embalagem do produto antes de comprar.";

/**
 * "Materiais para esta obra": links de BUSCA nas lojas, montados a partir do resultado do cálculo.
 * Sem material não renderiza nada. Sem tag de afiliado: por padrão não renderiza; com `mostrarSemAfiliado`
 * mostra a lista sem botões (ainda é útil). O aviso de afiliado fica dentro do bloco, junto dos links, e a
 * frase da Amazon só aparece quando há link da Amazon. Os links são marcados como patrocinados.
 */
export function MateriaisParaObra({ materiais, afiliados, calculadora, titulo = "Materiais para esta obra", mostrarSemAfiliado = false, pagina, notaRodape = NOTA_RODAPE_PADRAO }: Props) {
  const headingId = useId();
  if (materiais.length === 0) return null;
  if (!afiliados.ativo && !mostrarSemAfiliado) return null;
  // `calculadora` é o slug; `pagina`, quando dado, evita vazar o caminho real (token da /lista) na medição.
  const clicou = (parceiro: Parceiro, termo: string) => registrarTrafego({ tipo: "clique_afiliado", parceiro, item: termo, calculadora, ...(pagina ? { pagina } : {}) });
  // Botão com 44 px de altura (alvo de toque confortável no celular).
  const botao = "inline-flex min-h-11 items-center rounded-lg border border-accent/40 bg-accent-soft px-3.5 py-2 text-sm font-semibold text-accent-dark underline-offset-2 hover:underline";
  return (
    <section aria-labelledby={headingId} className="mt-5 rounded-2xl border border-ink/15 bg-white p-5">
      <h3 id={headingId} className="font-display text-lg font-bold text-ink">{titulo}</h3>
      {afiliados.ativo && <p className="mt-1 text-xs text-ink-soft">{avisoAfiliado(!!afiliados.amazon)}</p>}
      <ul className="mt-3 divide-y divide-ink/10 text-sm">
        {materiais.map((m) => {
          const nome = m.curto ?? m.rotulo.toLowerCase();
          return (
            <li key={m.termo} className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
              <span className="text-ink">
                {m.rotulo}
                {m.quantidade ? <span className="block text-ink-soft sm:inline"> ({m.quantidade})</span> : null}
              </span>
              <span className="flex flex-wrap gap-2">
                {afiliados.mercadoLivre && (
                  <a
                    href={linkMercadoLivre(m.termo, afiliados.mercadoLivre, calculadora)}
                    target="_blank" rel={REL_AFILIADO}
                    onClick={() => clicou("mercadolivre", m.termo)}
                    className={botao}
                  >
                    Ver {nome} no Mercado Livre<span className="sr-only"> (link de afiliado, abre em nova aba)</span>
                  </a>
                )}
                {afiliados.amazon && (
                  <a
                    href={linkAmazon(m.termo, afiliados.amazon)}
                    target="_blank" rel={REL_AFILIADO}
                    onClick={() => clicou("amazon", m.termo)}
                    className={botao}
                  >
                    Ver {nome} na Amazon<span className="sr-only"> (link de afiliado, abre em nova aba)</span>
                  </a>
                )}
              </span>
            </li>
          );
        })}
      </ul>
      {afiliados.ativo && <p className="mt-3 text-xs text-ink-soft">{notaRodape}</p>}
    </section>
  );
}
