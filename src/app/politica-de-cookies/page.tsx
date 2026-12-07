import type { Metadata } from "next";
import Link from "next/link";
import { lerConfigMonetizacao } from "../../lib/monetizacao/config";
import { PreferenciasCookiesLink } from "../../components/PreferenciasCookiesLink";

export const metadata: Metadata = {
  title: "Política de cookies",
  description: "Quais cookies e armazenamentos o PedreirosBR usa, o que só é ativado com o seu aceite (publicidade e medição) e como mudar a sua escolha.",
  alternates: { canonical: "/politica-de-cookies" },
};

const config = lerConfigMonetizacao();

export default function Cookies() {
  return (
    <article className="mx-auto max-w-3xl space-y-6 py-12 text-ink-soft">
      {/* REVISAR (Jeremias / assessoria jurídica): rascunho. As linhas das tabelas devem bater com o que está ativo em produção. */}
      <h1 className="font-display text-3xl font-bold text-ink">Política de cookies</h1>
      <p>Atualizada em 6 de dezembro de 2026. Responsável: JEAFEX Tecnologia Ltda., CNPJ 64.368.760/0001-39. Contato: <a className="underline" href="mailto:contato@jeafex.com.br">contato@jeafex.com.br</a>. Veja também a <Link className="underline" href="/politica-de-privacidade">política de privacidade</Link>.</p>

      <h2 className="text-xl font-semibold text-ink">O que são</h2>
      <p>Cookies e o armazenamento local do navegador são pequenos registros que um site guarda no seu aparelho. Usamos o mínimo para o site funcionar e, só com o seu aceite, para medição e publicidade.</p>

      <h2 className="text-xl font-semibold text-ink">Essenciais (sempre ativos)</h2>
      <div className="overflow-x-auto"><table className="w-full text-left text-sm">
        <thead className="text-ink"><tr><th className="py-2 pr-4">Nome</th><th className="py-2 pr-4">Para que serve</th><th className="py-2">Duração</th></tr></thead>
        <tbody className="divide-y divide-ink/10">
          <tr><td className="py-2 pr-4 font-mono text-xs">pbr_consentimento</td><td className="py-2 pr-4">Guarda a sua escolha sobre cookies (armazenamento local do navegador, não vai para o nosso servidor).</td><td className="py-2">180 dias</td></tr>
          <tr><td className="py-2 pr-4">Proteção de formulários</td><td className="py-2 pr-4">Limites de uso por origem para evitar abuso. Guardamos só um código irreversível (hash), nunca o IP em texto.</td><td className="py-2">Até 1 hora</td></tr>
        </tbody>
      </table></div>

      <h2 className="text-xl font-semibold text-ink">Medição de origem e cliques (só com aceite)</h2>
      <p>Registramos, sem cookie e sem gravar IP, a página vista, a origem da visita (parâmetros utm e domínio de quem indicou), qual calculadora foi usada (só o nome da calculadora, nunca as medidas digitadas) e os cliques em links de lojas e anúncios exibidos. Não há identificador do visitante: não conseguimos ligar um registro a outro nem a você. Guardamos por até 13 meses.</p>
      <div className="overflow-x-auto"><table className="w-full text-left text-sm">
        <thead className="text-ink"><tr><th className="py-2 pr-4">Nome</th><th className="py-2 pr-4">Para que serve</th><th className="py-2">Duração</th></tr></thead>
        <tbody className="divide-y divide-ink/10">
          <tr><td className="py-2 pr-4 font-mono text-xs">pbr_visita_registrada</td><td className="py-2 pr-4">Evita contar a mesma visita mais de uma vez (armazenamento da sessão do navegador).</td><td className="py-2">Até fechar a aba</td></tr>
        </tbody>
      </table></div>

      <h2 className="text-xl font-semibold text-ink">Publicidade: Google AdSense (só com aceite)</h2>
      <p>Quando a publicidade está ativa e você aceita, o Google carrega scripts e grava cookies próprios (por exemplo, para exibir anúncios, limitar repetições, medir resultados e prevenir fraude). Esses cookies pertencem ao Google e seguem a <a className="underline" href="https://policies.google.com/technologies/cookies?hl=pt-BR">política de cookies do Google</a>. Se você recusar, o site não carrega nenhum script de anúncio. Se retirar o aceite, a página recarrega para remover o script.</p>

      <h2 className="text-xl font-semibold text-ink">Links de afiliados</h2>
      <p>Links para Mercado Livre e Amazon são identificados como patrocinados. O PedreirosBR não grava cookie por causa deles. Ao clicar, você sai do site e a loja passa a usar os próprios cookies, conforme a política dela. Se você comprar, a loja pode pagar uma comissão ao PedreirosBR, sem custo extra para você.</p>

      <h2 className="text-xl font-semibold text-ink">Como mudar a sua escolha</h2>
      <p>
        {config.bannerNecessario
          ? <>Use o botão <PreferenciasCookiesLink /> no rodapé de qualquer página. </>
          : <>Hoje não há anúncios nem medição ativos neste site, por isso o aviso de cookies não é exibido. Quando forem ativados, ele aparece e o botão &ldquo;Preferências de cookies&rdquo; fica no rodapé. </>}
        Também é possível apagar o armazenamento do site nas configurações do navegador.
      </p>
    </article>
  );
}
