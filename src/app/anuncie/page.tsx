import type { Metadata } from "next";
import Link from "next/link";
import { SITE_URL } from "../../oficios";
import { ANUNCIE } from "../../lib/anuncie/conteudo";
import { reaisDeCentavos } from "../../lib/proposta";
import {
  adsHabilitado, adsApiHabilitada, adsPrecoCidadeCentavos, adsPrecoCapitalCentavos, adsPrecoCategoriaCentavos,
  adsCpcMinCentavos, adsOrcamentoDiarioMinCentavos, adsRecargaMinCentavos, adsRecargaMaxCentavos,
} from "../../lib/anuncios/config";
import { CATEGORIAS } from "../../lib/anuncios/categorias";

export const metadata: Metadata = {
  title: ANUNCIE.titulo,
  description: ANUNCIE.descricao,
  alternates: { canonical: `${SITE_URL}/anuncie` },
};

export const dynamic = "force-dynamic";

function ExemploPeca() {
  return (
    <div className="rounded-xl border-2 border-warning bg-warning-soft p-3">
      <p className="font-semibold text-warning-dark" style={{ fontSize: "12px" }}>
        Patrocinado · Anúncio de Loja Exemplo (peça de exemplo) · <span className="underline">Por que este anúncio?</span>
      </p>
      <div className="mt-2">
        <p className="font-semibold text-ink">Material de obra com entrega na sua cidade</p>
        <p className="text-sm text-ink-soft">Cimento, areia, brita e ferragem. Retire na loja ou receba em casa.</p>
        <p className="mt-1 text-sm font-semibold text-accent underline">Ver ofertas</p>
      </div>
    </div>
  );
}

export default function Anuncie() {
  const auto = adsHabilitado();
  const apiLigada = adsApiHabilitada();
  const contatoHref = `mailto:${ANUNCIE.cta.email}?subject=${encodeURIComponent("Anunciar no PedreirosBR")}`;
  return (
    <article className="mx-auto max-w-3xl space-y-6 py-12 text-ink-soft">
      <div data-answer-block>
        <h1 className="font-display text-3xl font-bold text-ink">{ANUNCIE.h1}</h1>
        <p className="mt-2">{ANUNCIE.intro}</p>
      </div>

      <section>
        <h2 className="text-xl font-semibold text-ink">Quem usa o site</h2>
        <p className="mt-2">{ANUNCIE.publico}</p>
      </section>

      {!auto && (
        <section>
          <h2 className="text-xl font-semibold text-ink">Formatos em preparação</h2>
          <ul className="mt-3 space-y-3">
            {ANUNCIE.formatos.map((f) => (
              <li key={f.titulo} className="rounded-2xl border border-ink/10 bg-white p-4">
                <p className="font-semibold text-ink">{f.titulo}</p>
                <p className="mt-1 text-sm">{f.texto}</p>
              </li>
            ))}
          </ul>
        </section>
      )}

      {auto && (
        <>
          <section>
            <h2 className="text-xl font-semibold text-ink">Como aparece o anúncio</h2>
            <p className="mt-2">Anúncio nativo em texto, sempre identificado como “Patrocinado”, com o nome da sua empresa. Nunca se confunde com um profissional, com uma avaliação ou com o conteúdo do site.</p>
            <div className="mt-3"><ExemploPeca /></div>
          </section>

          <section>
            <h2 className="text-xl font-semibold text-ink">Onde seu anúncio pode aparecer</h2>
            <ul className="mt-3 list-disc space-y-2 pl-6">
              <li><strong>Junto da lista de materiais</strong>, logo depois do cálculo de material.</li>
              <li><strong>Na página da cidade</strong>, abaixo da calculadora.</li>
              <li><strong>Na página do serviço</strong> (“Oferecido por”), para patrocínio de categoria.</li>
              <li><strong>Na confirmação do pedido</strong>, depois de a pessoa enviar o orçamento.</li>
            </ul>
            <p className="mt-2 text-sm">Segmentação por contexto: cidade, raio, serviço e porte da obra. Sem cookie, sem perfil, sem rastrear pessoas.</p>
          </section>

          <section>
            <h2 className="text-xl font-semibold text-ink">Preços (preço de fundador)</h2>
            <ul className="mt-3 list-disc space-y-2 pl-6">
              <li><strong>Patrocínio local</strong>: {reaisDeCentavos(adsPrecoCidadeCentavos())}/mês por cidade ({reaisDeCentavos(adsPrecoCapitalCentavos())}/mês em capital).</li>
              <li><strong>Patrocínio de categoria</strong>: {reaisDeCentavos(adsPrecoCategoriaCentavos())}/mês por serviço, Brasil todo (1 por serviço).</li>
              <li><strong>Desempenho (CPC)</strong>: lance mínimo {reaisDeCentavos(adsCpcMinCentavos())}, orçamento diário mínimo {reaisDeCentavos(adsOrcamentoDiarioMinCentavos())}. Leilão de segundo preço.</li>
              <li><strong>Recarga de saldo (Pix)</strong>: de {reaisDeCentavos(adsRecargaMinCentavos())} a {reaisDeCentavos(adsRecargaMaxCentavos())} por recarga. Pré-pago, sem fidelidade, o saldo não expira.</li>
            </ul>
            <p className="mt-2 text-sm">O saldo não usado é devolvido a pedido (fale com a gente). Emitimos NFS-e por recarga paga.</p>
          </section>

          <section>
            <h2 className="text-xl font-semibold text-ink">Regras</h2>
            <p className="mt-2 text-sm">Aceitamos só ramos ligados a obra: {CATEGORIAS.map((c) => c.label).join(", ")}.</p>
            <p className="mt-2 text-sm">Não aceitamos crédito/empréstimo, apostas, bebida, tabaco, armas, saúde/remédio, política, cripto, conteúdo adulto, plataformas concorrentes de intermediação de serviços nem promessas de “pedidos garantidos”. Todo criativo passa por moderação.</p>
          </section>

          <section>
            <h2 className="text-xl font-semibold text-ink">Para agentes de IA</h2>
            <p className="mt-2 text-sm">
              Seu agente de IA pode criar e administrar campanhas por conta própria, com as <strong>mesmas regras, moderação, preços e limites</strong> deste painel. Oferecemos uma <strong>API REST v1</strong> e um <strong>servidor MCP</strong> (Model Context Protocol) próprios.
            </p>
            <ul className="mt-3 list-disc space-y-2 pl-6 text-sm">
              <li>Crie uma <strong>chave de API</strong> no <Link className="underline" href="/anuncie/painel">painel</Link> (seção “API e agentes de IA”), com escopo (leitura ou gestão) e <strong>teto de gasto diário</strong>.</li>
              <li>Conecte seu cliente MCP (Claude, ChatGPT, Cursor e outros) ao endpoint <code>{SITE_URL}/mcp/anunciantes</code> usando a chave no cabeçalho <code>Authorization: Bearer</code>.</li>
              <li>Para a API REST, a base é <code>{SITE_URL}/api/v1/anunciante</code> e a especificação <strong>OpenAPI 3.1</strong> está em <a className="underline" href="/api/v1/openapi.json">/api/v1/openapi.json</a>.</li>
              <li>Toda operação que <strong>gasta acima do teto</strong> da chave não é aplicada sozinha: vira uma confirmação para um humano aprovar no painel (modelo “propor e confirmar”). A recarga só cria a cobrança Pix — quem paga é um humano.</li>
            </ul>
            <p className="mt-2 text-xs text-ink-soft">{apiLigada ? "A API e o MCP estão ligados." : "A API e o MCP ainda não estão ligados publicamente; a documentação acima já vale quando forem ligados."}</p>
          </section>

          <section className="rounded-2xl bg-ink p-6 text-paper">
            <h2 className="font-display text-xl font-black">Comece agora</h2>
            <p className="mt-2 text-sm text-paper/80">Sua empresa contrata e administra o próprio espaço, sozinha.</p>
            <div className="mt-4 flex flex-wrap gap-3">
              <Link href="/anuncie/cadastro" className="inline-flex min-h-11 items-center rounded-xl bg-accent px-5 py-2.5 font-display font-bold text-white hover:bg-accent-dark">Criar conta de anunciante</Link>
              <Link href="/anuncie/entrar" className="inline-flex min-h-11 items-center rounded-xl border border-paper/40 px-5 py-2.5 font-display font-bold text-paper hover:bg-paper/10">Entrar</Link>
            </div>
            <p className="mt-3 text-xs text-paper/70">
              Veja a <Link className="underline" href="/anuncie/transparencia">transparência</Link> e os <Link className="underline" href="/anuncie/termos">termos do anunciante</Link>.
            </p>
          </section>
        </>
      )}

      <section>
        <h2 className="text-xl font-semibold text-ink">Como protegemos quem usa o site</h2>
        <ul className="mt-3 list-disc space-y-2 pl-6">
          {ANUNCIE.protecoes.map((p) => <li key={p}>{p}</li>)}
        </ul>
      </section>

      {!auto && <p className="rounded-xl bg-paper-deep p-4 text-sm">{ANUNCIE.emBreve}</p>}

      <section className="rounded-2xl bg-ink p-6 text-paper">
        <h2 className="font-display text-xl font-black">{ANUNCIE.cta.rotulo}</h2>
        <p className="mt-2 text-sm text-paper/80">{ANUNCIE.cta.texto}</p>
        <a href={contatoHref} className="mt-4 inline-flex min-h-11 items-center rounded-xl bg-accent px-5 py-2.5 font-display font-bold text-white hover:bg-accent-dark">
          {ANUNCIE.cta.rotulo}
        </a>
        <p className="mt-3 text-xs text-paper/70">
          Ou escreva para <a className="underline" href={`mailto:${ANUNCIE.cta.email}`}>{ANUNCIE.cta.email}</a>. Veja também a página de <Link className="underline" href="/contato">contato</Link>.
        </p>
      </section>
    </article>
  );
}
