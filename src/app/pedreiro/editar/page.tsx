import type { Metadata } from "next";
import Link from "next/link";
import { cookies } from "next/headers";
import { COOKIE_SESSAO, sessaoAtual } from "../../../lib/perfil-publico/sessao";
import { perfilPublicoHabilitado, portfolioHabilitado } from "../../../lib/perfil-publico/config";
import { carregarEdicao } from "../../../lib/perfil-publico/edicao";
import { urlPerfil } from "../../../lib/perfil-publico/dados";
import { urlLinkPessoal, urlCartaoAnuncio, textoAnuncioPronto } from "../../../lib/perfil-publico/anuncio";
import { ofertaProTexto, avisoPrecoPorteVigente, textoNovidadePrecoPorPorte } from "../../../lib/proposta";
import { extrasParaPainel } from "../../../lib/extras";

// Página de uso logado, sempre dinâmica e nunca indexada.
export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: { absolute: "Editar perfil | PedreirosBR" }, robots: { index: false, follow: false } };

const CARTAO = "rounded-2xl border border-ink/10 bg-white p-5 sm:p-7";
const BOTAO = "inline-flex min-h-11 items-center justify-center rounded-xl bg-accent px-5 py-2.5 font-display font-bold text-white hover:bg-accent-dark";
const CAMPO = "w-full rounded-xl border border-ink/20 bg-paper p-3 text-ink";

function Aviso({ ok, texto }: { ok: boolean; texto: string }) {
  return (
    <div className={`rounded-xl border p-3 text-sm ${ok ? "border-success/40 bg-success-soft text-success-dark" : "border-accent/40 bg-warning-soft text-ink"}`}>
      {texto}
    </div>
  );
}

export default async function EditarPerfilPage({ searchParams }: { searchParams: Promise<{ ok?: string; erro?: string }> }) {
  const sp = await searchParams;
  const container = "mx-auto max-w-2xl space-y-5 py-6 sm:py-10";

  if (!perfilPublicoHabilitado()) {
    return (
      <div className={container}>
        <div className={CARTAO}><p className="text-ink-soft">A edição de perfil está indisponível no momento.</p></div>
      </div>
    );
  }

  const cookieStore = await cookies();
  const sessao = await sessaoAtual(cookieStore.get(COOKIE_SESSAO)?.value);
  if (!sessao) {
    // Botão que já abre o WhatsApp com a mensagem pronta, em vez de pedir para digitar (fase 14, F17).
    const numero = process.env.WHATSAPP_PUBLIC_NUMBER ?? "5511952133575";
    const linkPedirAcesso = `https://wa.me/${numero}?text=${encodeURIComponent("EDITAR PERFIL")}`;
    return (
      <div className={container}>
        <header className={CARTAO}>
          <h1 className="font-display text-2xl font-black text-ink">Editar seu perfil</h1>
          <p className="mt-2 text-ink-soft">
            {sp.erro ?? "Para editar seu perfil, peça o link pelo WhatsApp cadastrado. Ele abre esta página por 2 horas."}
          </p>
          <a
            href={linkPedirAcesso}
            target="_blank"
            rel="noopener noreferrer"
            className="mt-4 inline-flex min-h-12 items-center justify-center rounded-xl bg-success px-5 py-3 font-display font-bold text-white hover:bg-success-dark"
          >
            Abrir WhatsApp e pedir o link
          </a>
          <div className="mt-5 border-t border-ink/10 pt-4">
            <p className="text-sm font-semibold text-ink">No seu perfil você edita:</p>
            <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-ink-soft">
              <li>Fotos de obras</li>
              <li>Serviços que você faz</li>
              <li>Disponibilidade e apresentação</li>
            </ul>
          </div>
          <p className="mt-4 text-sm text-ink-soft">O link para abrir vale por 30 minutos e é de uso único; depois de aberto, a sessão de edição dura 2 horas. Por segurança, não é possível entrar sem o link. Se o seu venceu ou já foi usado, toque no botão acima para receber outro.</p>
        </header>
      </div>
    );
  }

  const dados = await carregarEdicao(sessao.professionalId);
  if (!dados) {
    return (
      <div className={container}>
        <div className={CARTAO}><p className="text-ink-soft">Seu cadastro não está ativo. Cadastre-se de novo em <Link className="underline" href="/para-pedreiros">para-pedreiros</Link>.</p></div>
      </div>
    );
  }

  const csrf = sessao.csrf;
  // Pré-preenche a data COM o ano (dd/mm/aaaa): ao salvar só os dias, o ano salvo é preservado
  // (sem o ano, uma data passada seria empurrada para o ano seguinte).
  const d = dados.disponivelAPartirDe;
  const dataAtual = d ? `${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")}/${d.getFullYear()}` : "";
  const diasAtual = dados.diasAtendimento.join(",");
  const portfolioOn = portfolioHabilitado();
  const ofertaPro = ofertaProTexto();
  const extras = await extrasParaPainel(sessao.professionalId);
  const numeroWhats = process.env.WHATSAPP_PUBLIC_NUMBER ?? "5511952133575";
  const linkExtra = (comando: string) => `https://wa.me/${numeroWhats}?text=${encodeURIComponent(comando)}`;

  return (
    <div className={container}>
      <header className={CARTAO}>
        <h1 className="font-display text-2xl font-black text-ink">Editar o perfil de {dados.nome}</h1>
        <p className="mt-2 text-ink-soft">
          {dados.publicado && dados.slug
            ? <>Seu perfil está no ar: <a className="underline" href={urlPerfil(dados.slug)} target="_blank" rel="noopener noreferrer">{urlPerfil(dados.slug)}</a></>
            : "Seu perfil ainda não está publicado."}
        </p>
        <form action="/pedreiro/editar/sair" method="post" className="mt-3">
          <button type="submit" className="text-sm font-semibold text-ink-soft underline">Sair</button>
        </form>
      </header>

      {sp.ok && <Aviso ok texto={sp.ok} />}
      {sp.erro && <Aviso ok={false} texto={sp.erro} />}

      {/* Aviso de novidade (fase 19): preço por tamanho da obra. Discreto, por 30 dias a partir da mudança. */}
      {avisoPrecoPorteVigente() && (
        <div className="rounded-xl border border-line bg-paper p-3 text-sm text-ink-soft">{textoNovidadePrecoPorPorte()}</div>
      )}

      {/* Apresentação */}
      <section className={CARTAO}>
        <h2 className="font-display text-xl font-black text-ink">Apresentação</h2>
        <form action="/pedreiro/editar/acao" method="post" className="mt-3 space-y-3">
          <input type="hidden" name="csrf" value={csrf} />
          <input type="hidden" name="acao" value="bio" />
          <textarea name="bio" rows={5} maxLength={600} defaultValue={dados.bio ?? ""} className={CAMPO}
            placeholder="Conte sua experiência (ex.: faço reboco e alvenaria há 15 anos). De 20 a 600 caracteres, sem telefone, e-mail ou links." />
          <button type="submit" className={BOTAO}>Salvar apresentação</button>
        </form>
      </section>

      {/* Serviços */}
      <section className={CARTAO}>
        <h2 className="font-display text-xl font-black text-ink">Serviços</h2>
        <form action="/pedreiro/editar/acao" method="post" className="mt-3 space-y-3">
          <input type="hidden" name="csrf" value={csrf} />
          <input type="hidden" name="acao" value="servicos" />
          <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {dados.catalogoServicos.map((s) => (
              <li key={s.id}>
                <label className="flex items-center gap-2 text-ink">
                  <input type="checkbox" name="servicos" value={s.id} defaultChecked={dados.servicosIds.includes(s.id)} className="h-4 w-4" />
                  {s.nome}
                </label>
              </li>
            ))}
          </ul>
          <button type="submit" className={BOTAO}>Salvar serviços</button>
        </form>
      </section>

      {/* Disponibilidade */}
      <section className={CARTAO}>
        <h2 className="font-display text-xl font-black text-ink">Disponibilidade</h2>
        <p className="mt-1 text-sm text-ink-soft">Só para exibição no perfil. Some depois de 30 dias sem atualizar.</p>
        <form action="/pedreiro/editar/acao" method="post" className="mt-3 space-y-3">
          <input type="hidden" name="csrf" value={csrf} />
          <input type="hidden" name="acao" value="disponibilidade" />
          <label className="block text-sm font-semibold text-ink">
            Disponível a partir de (dia/mês)
            <input type="text" name="data" defaultValue={dataAtual} placeholder="ex.: 15/03" className={`${CAMPO} mt-1`} />
          </label>
          <label className="block text-sm font-semibold text-ink">
            Dias de atendimento
            <input type="text" name="dias" defaultValue={diasAtual} placeholder="ex.: seg,ter,qua,qui,sex" className={`${CAMPO} mt-1`} />
          </label>
          <button type="submit" className={BOTAO}>Salvar disponibilidade</button>
        </form>
      </section>

      {/* Fotos */}
      {portfolioOn && (
        <section className={CARTAO}>
          <h2 className="font-display text-xl font-black text-ink">Fotos de obras</h2>
          {dados.fotos.length > 0 ? (
            <ul className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3">
              {dados.fotos.map((f) => (
                <li key={f.codigo} className="overflow-hidden rounded-xl border border-ink/10 bg-paper-deep p-2">
                  {f.status === "APROVADA" && dados.slug ? (
                    // eslint-disable-next-line @next/next/no-img-element -- imagem servida por rota própria
                    <img src={`${urlPerfil(dados.slug)}/foto/${f.codigo}`} alt="Foto de obra" width={f.largura} height={f.altura} className="h-32 w-full rounded-lg object-cover" />
                  ) : (
                    <div className="flex h-32 w-full items-center justify-center rounded-lg bg-accent-soft text-center text-xs text-ink-soft">Em conferência</div>
                  )}
                  <form action="/pedreiro/editar/acao" method="post" className="mt-2">
                    <input type="hidden" name="csrf" value={csrf} />
                    <input type="hidden" name="acao" value="remover-foto" />
                    <input type="hidden" name="codigo" value={f.codigo} />
                    <button type="submit" className="text-sm font-semibold text-danger underline">Remover</button>
                  </form>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-2 text-ink-soft">Você ainda não enviou fotos.</p>
          )}
          <form action="/pedreiro/editar/acao" method="post" encType="multipart/form-data" className="mt-4 space-y-3 border-t border-ink/10 pt-4">
            <input type="hidden" name="csrf" value={csrf} />
            <input type="hidden" name="acao" value="foto" />
            <label className="block text-sm font-semibold text-ink">
              Enviar uma foto (JPG, PNG ou WebP, até 6 MB)
              <input type="file" name="foto" accept="image/jpeg,image/png,image/webp" className={`${CAMPO} mt-1`} />
            </label>
            <label className="flex items-start gap-2 text-sm text-ink">
              <input type="checkbox" name="licenca" value="on" className="mt-1 h-4 w-4" />
              Declaro que a foto é minha ou tenho autorização para usá-la e que ela não mostra rosto nem endereço que identifique um cliente.
            </label>
            <button type="submit" className={BOTAO}>Enviar foto</button>
          </form>
          <p className="mt-3 text-xs text-ink-soft">As fotos passam por conferência antes de aparecer no seu perfil.</p>
        </section>
      )}

      {/* Orçamento em PDF */}
      <section className={CARTAO}>
        <h2 className="font-display text-xl font-black text-ink">Orçamento em PDF</h2>
        <p className="mt-1 text-sm text-ink-soft">Monte um orçamento com o seu nome: as quantidades e materiais vêm das calculadoras; você digita a mão de obra e os valores.</p>
        <Link href="/pedreiro/editar/orcamento" className={`${BOTAO} mt-3`}>Gerar orçamento em PDF</Link>
      </section>

      {/* Seu link pessoal (só com perfil publicado) */}
      {dados.publicado && dados.slug && (
        <section className={CARTAO}>
          <h2 className="font-display text-xl font-black text-ink">Seu link pessoal</h2>
          <p className="mt-1 text-sm text-ink-soft">Divulgue onde quiser (Status, grupos, bio). Quem pedir orçamento por ele chega direto a você, de graça, e não gasta seus clientes grátis.</p>
          <p className="mt-3 break-all rounded-xl bg-paper p-3 text-ink">{urlLinkPessoal(dados.slug)}</p>
          <p className="mt-4 text-sm font-semibold text-ink">Texto pronto para copiar e colar (Status, grupos):</p>
          <pre className="mt-1 whitespace-pre-wrap rounded-xl bg-paper p-3 text-sm text-ink">{textoAnuncioPronto(dados.nome, dados.slug, dados.territorySlug)}</pre>
          <p className="mt-3 text-sm text-ink-soft">
            Imagem para o Status (sem seu telefone):{" "}
            <a className="underline" href={urlCartaoAnuncio(dados.slug)} target="_blank" rel="noopener noreferrer">baixar cartão</a>
          </p>
          <p className="mt-1 text-sm text-ink-soft">Pelo WhatsApp, envie <strong>MEU LINK</strong> para receber o link e este texto.</p>
        </section>
      )}

      {/* Extras pagos opcionais (fase 19): destaque, prioridade e selo. Sempre mostra o estado e a data de fim
          das compras feitas; o botão de pedir só aparece quando a oferta está disponível. */}
      <section className={CARTAO}>
        <h2 className="font-display text-xl font-black text-ink">Extras (opcional)</h2>
        <p className="mt-1 text-sm text-ink-soft">
          Compras avulsas por Pix, sem renovação automática. Nada é cobrado sem você confirmar pelo WhatsApp.
          {!extras.habilitado && " No momento não é possível pedir novos extras por aqui; os que você já tem continuam valendo até o fim."}
        </p>
        <ul className="mt-3 space-y-3">
          {extras.itens.map((e) => (
            <li key={e.tipo} className="rounded-xl border border-ink/10 bg-paper p-3">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <span className="font-semibold text-ink">{e.label}</span>
                <span className="text-sm text-ink-soft">{e.preco} · {e.duracao}</span>
              </div>
              <p className="mt-1 text-sm text-ink-soft">{e.efeito}</p>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <span className="text-xs text-ink-soft">Situação: {e.situacaoTexto}.</span>
                {extras.habilitado && (
                  <a href={linkExtra(e.tipo)} target="_blank" rel="noopener noreferrer" className="text-sm font-semibold text-accent-dark underline">Pedir pelo WhatsApp</a>
                )}
              </div>
            </li>
          ))}
        </ul>
      </section>

      {/* Oferta do Pro (só com a cobrança ativa) */}
      {ofertaPro && (
        <section className={`${CARTAO} border-accent/30 bg-accent-soft`}>
          <h2 className="font-display text-xl font-black text-ink">PedreirosBR Pro</h2>
          <p className="mt-2 text-ink">{ofertaPro}</p>
        </section>
      )}

      {/* Publicação */}
      <section className={CARTAO}>
        <h2 className="font-display text-xl font-black text-ink">Publicação</h2>
        {dados.publicado ? (
          <form action="/pedreiro/editar/acao" method="post" className="mt-3">
            <input type="hidden" name="csrf" value={csrf} />
            <input type="hidden" name="acao" value="despublicar" />
            <button type="submit" className={BOTAO}>Despublicar (tirar do ar)</button>
            <p className="mt-3 text-xs text-ink-soft">Para publicar de novo, envie PUBLICAR PERFIL pelo seu WhatsApp.</p>
          </form>
        ) : (
          <p className="mt-3 text-sm text-ink-soft">
            Seu perfil está em rascunho. Para colocá-lo no ar, envie <strong>PUBLICAR PERFIL</strong> pelo seu
            WhatsApp — a publicação é confirmada pelo seu número.
          </p>
        )}
      </section>
    </div>
  );
}
