import type { Ref } from "react";

/**
 * Peça de anúncio nativa "Patrocinado" (fase 20) — componente de APRESENTAÇÃO, puro e sem hooks, para ser
 * testável e reutilizável (pelo AnuncioNativo client e por páginas). Cumpre a identificação publicitária
 * (CDC art. 36 / CONAR art. 28): rótulo "Patrocinado" visível acima do conteúdo (fonte ≥ 12 px), "Anúncio
 * de <anunciante>", link "Por que este anúncio?" para /anuncie/transparencia, caixa visualmente distinta
 * (borda e fundo) nunca com aparência de perfil, e links com rel="sponsored noopener noreferrer" + _blank.
 */
export interface PecaAnuncioDados {
  titulo: string;
  texto: string;
  chamada: string;
  nomeAnunciante: string;
  logoUrl: string | null;
  urlClique: string;
  /** patrocínio de categoria → a faixa diz "Oferecido por" (mantendo o rótulo "Patrocinado"). */
  categoria?: boolean;
}

export function PecaAnuncio({ peca, innerRef }: { peca: PecaAnuncioDados; innerRef?: Ref<HTMLElement> }) {
  return (
    <aside
      ref={innerRef}
      data-anuncio="patrocinado"
      aria-label="Anúncio patrocinado"
      className="my-4 rounded-xl border-2 border-warning bg-warning-soft p-3"
    >
      <p className="font-semibold text-warning-dark" style={{ fontSize: "12px", lineHeight: "1rem" }}>
        Patrocinado · Anúncio de {peca.nomeAnunciante} ·{" "}
        <a className="underline" href="/anuncie/transparencia">Por que este anúncio?</a>
      </p>
      {peca.categoria && (
        <p className="text-xs font-semibold text-ink-soft" style={{ fontSize: "12px" }}>Oferecido por {peca.nomeAnunciante}</p>
      )}
      <a
        href={peca.urlClique}
        target="_blank"
        rel="sponsored noopener noreferrer"
        className="mt-2 flex items-center gap-3 no-underline"
      >
        {peca.logoUrl && (
          // eslint-disable-next-line @next/next/no-img-element -- logo servido por rota própria com cache; sem otimizador
          <img src={peca.logoUrl} alt="" width={48} height={48} className="h-12 w-12 shrink-0 rounded object-contain" />
        )}
        <span className="min-w-0">
          <span className="block font-semibold text-ink">{peca.titulo}</span>
          <span className="block text-sm text-ink-soft">{peca.texto}</span>
          <span className="mt-1 inline-block text-sm font-semibold text-accent underline">{peca.chamada}</span>
        </span>
      </a>
    </aside>
  );
}

/** Aviso da própria casa quando a posição está sem anunciante (ver /api/anuncios/servir). */
export interface EspacoDisponivelDados {
  titulo: string;
  texto: string;
  chamada: string;
  urlClique: string;
}

/**
 * Espaço de anúncio disponível — NÃO é publicidade de terceiro, então não leva o rótulo "Patrocinado" nem
 * rel="sponsored": é um aviso do próprio site, com aparência discreta (borda tracejada), rótulo próprio e
 * link interno para /anuncie na mesma aba. Componente puro, como PecaAnuncio.
 */
export function EspacoAnuncioDisponivel({ peca }: { peca: EspacoDisponivelDados }) {
  return (
    <aside
      data-anuncio="espaco-disponivel"
      aria-label="Espaço de anúncio disponível"
      className="my-4 rounded-xl border-2 border-dashed border-line p-3"
    >
      <p className="font-semibold text-ink-soft" style={{ fontSize: "12px", lineHeight: "1rem" }}>
        Espaço para anunciante · aviso do PedreirosBR
      </p>
      <a href={peca.urlClique} className="mt-2 block no-underline">
        <span className="block font-semibold text-ink">{peca.titulo}</span>
        <span className="block text-sm text-ink-soft">{peca.texto}</span>
        <span className="mt-1 inline-block text-sm font-semibold text-accent underline">{peca.chamada}</span>
      </a>
    </aside>
  );
}
