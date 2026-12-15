# Aparência e usabilidade (fase 14)

Correções de **forma** a partir da auditoria de UX (08/12/2026) e das duas revisões seguintes. Não mudam
regra de negócio, cobrança, consentimento (a caixa de autorização continua nascendo desmarcada) nem texto
legal — só hierarquia, contraste, legibilidade, alvos de toque, navegação, estados vazios e carregamento.
Mobile primeiro, acessibilidade WCAG AA.

Nenhuma variável de ambiente nova foi criada. `WHATSAPP_PUBLIC_NUMBER` (usada no F17) já existia.

## Tokens de design (src/app/globals.css)

Tokens semânticos para substituir cores Tailwind soltas e opacidades em texto (F07/F15):

| Token | Valor | Uso |
|---|---|---|
| `--color-accent-on-dark` | `#FB923C` | texto/eyebrow laranja sobre fundo escuro (`ink`) |
| `--color-success` / `-dark` / `-soft` | `#15803D` / `#166534` / `#F0FDF4` | WhatsApp, confirmação (substitui green-*) |
| `--color-danger` / `-soft` / `-on-dark` | `#B91C1C` / `#FEF2F2` / `#FCA5A5` | erro/remover; `on-dark` é o vermelho claro p/ fundo escuro |
| `--color-warning` / `-dark` / `-soft` | `#B45309` / `#92400E` / `#FFF7ED` | atenção (substitui orange-50/yellow-*) |
| `--color-line` | `rgba(28,25,23,.12)` | borda padrão (substitui border-orange-*/neutral-200) |

**Regra global de cor:** todo o `src/` usa só tokens do tema. Nenhuma classe Tailwind de cor crua
(`orange/green/red/neutral/amber/...-NNN`) permanece — garantido por `tests/ux.test.cjs` varrendo `src/**/*.{ts,tsx}`.

Tipografia de corpo: `body` em 16 px com `line-height: 1.6` (F14).

## Foco visível em qualquer fundo (F07)

O contorno de foco não usa mais `currentColor` (ficava branco e invisível no botão verde sobre cartão
claro). Agora é um **anel duplo**: contorno escuro (`--color-ink`) + halo claro (`--color-paper`) — um deles
sempre contrasta, tanto em fundo claro quanto escuro.

## Viewport acessível (src/app/layout.tsx)

`width=device-width`, `initialScale=1`, `themeColor`. Não restringe a escala máxima nem desabilita o zoom
(WCAG 1.4.4 / 1.4.10).

## Cabeçalho (F04)

Uma linha no mobile: logo + CTA de cliente **"Calcular obra"** + menu `<details>` (sem JS) com Calcular
obra · Sou pedreiro · Orçamento em PDF · Quanto cobrar. No desktop, navegação inline. As ferramentas do
pedreiro saíram do destaque do cabeçalho para a área "Sou pedreiro".

## Banner de cookies (F01)

Primeira vista curta (o detalhe completo e a política de privacidade ficam no painel "Escolher");
"Aceitar tudo" e "Recusar opcionais" com **estilo idêntico** (nenhum destacado — LGPD/ANPD); flutua no canto
inferior esquerdo no desktop (`sm:max-w-md`); no mobile reserva espaço igual à sua altura no corpo via
`--altura-banner-cookies`, medido por `ResizeObserver` (remede só em mudança real). Texto e lógica de
consentimento preservados.

## Funil da calculadora (F02/F22)

O CTA primário **"Pedir orçamento a um pedreiro com este cálculo"** vem logo abaixo do preço — antes dos
afiliados e das listas longas. Após "Calcular", o resultado rola para o topo e o foco vai ao preço
(`role=status`, `tabIndex=-1`). O formulário de pedido (abaixo) já leva o cálculo; o aceite e a escolha da
cidade (se faltar) continuam sendo atos afirmativos com a caixa desmarcada.

## Página 404 (F16) e edição de perfil (F17)

404 em pt-BR com H1, CTAs e noindex. Na edição sem sessão e na página de link inválido/vencido há botão
verde "Abrir WhatsApp e pedir o link" (`wa.me/<WHATSAPP_PUBLIC_NUMBER>?text=EDITAR%20PERFIL`); os dois prazos
ficam explícitos (link 30 min / uso único; sessão 2 horas).

## Imagens de compartilhamento (F03/F21)

`opengraph-image.tsx` (next/og, 1200×630, layout comum em `src/lib/og.tsx`) para home, cidade (nome + faixa
da diária) e serviço. `twitter:card=summary_large_image` no layout. Antes o link no WhatsApp saía sem prévia.

## Estado vazio da cidade (F05)

Quando não há perfis publicados na cidade, um bloco "Ainda não temos pedreiro com perfil publicado em X"
convida a calcular e deixar o pedido (avisamos quando houver; vale 7 dias; sem garantia) e sugere cidades
próximas do estado.

## Cadastro do pedreiro (F06) e estado da obra (F08)

Checkbox de 24 px dentro de `<label>` de 48 px; `inputMode="tel"`; botão sempre com cor cheia + `aria-disabled`
(o clique sem aceite mostra o erro inline, em vez de parecer "apagado"). Na calculadora, o campo de estado
foi rotulado "Onde é a obra?" com aviso de que o cálculo usa a referência do estado escolhido (fim da
suposição silenciosa de SP).

## Orçamento em PDF (F18)

O gerador (jsPDF) do formulário público `/orcamento` é carregado sob demanda (`await import`), fora do bundle
inicial.

## Testes

`tests/ux.test.cjs` (`npm run test:ux`, também no CI) cobre: viewport/zoom, `lang`, skip link, `alt` em toda
`<img>`, 404 pt-BR, banner compacto com botões de peso igual, tokens e foco de contraste, regra de cor global,
posição do CTA e foco no resultado, nomes acessíveis dos campos/botões dos fluxos principais, lazy-load do PDF,
cabeçalho com CTA de cliente, imagens Open Graph e `twitter:card`, estado vazio da cidade e botão de WhatsApp
no link inválido.

## Diferimentos e exceções (rationale no histórico)

Itens da auditoria **não** feitos nesta fase, por exigirem decisão de negócio/SEO ou colidirem com testes
existentes que esta fase não deve quebrar:

- **F02 — reordenar afiliados para dentro de um `<details>` depois do pedido:** `tests/monetizacao.test.cjs`
  fixa `<MateriaisParaObra>` antes de `<WhatsappCapture>`. O CTA de pedido foi promovido para cima do preço
  (atende o essencial do F02) sem mover os afiliados para baixo do formulário, para não quebrar esse teste.
- **F05 — separar totalmente os públicos (cadastro do pedreiro fora da página do cliente) e `noindex` por
  população:** o teste de SEO exige o formulário completo de cadastro na página de cidade (`#para-profissionais`,
  rótulos, "Criar meu perfil grátis") e a indexação por célula já é decidida em runtime (fase 13). Mudar isso é
  decisão de SEO/produto. Foi adicionado o estado vazio, que não exige essas mudanças.
- **F08 — combobox de cidade pesquisável e geolocalização:** a escolha de estado foi tornada explícita; o
  autocompletar acessível de 162 cidades é um componente de cliente maior, para a próxima rodada.
- **F09 — tirar a calculadora de destaque da home:** `tests/monetizacao.test.cjs` exige um `<Calculadora>` com
  `afiliados` na home. Em vez de removê-la, os cartões de serviço foram movidos para a primeira tela (acima da
  calculadora), atendendo "expor os serviços primeiro".
- **F10/F11 — prova social e novo layout do perfil público:** fora do escopo de "forma"; dependem de dados
  reais e de decisão de produto.
- **F19/F20 (acordeão do rodapé, hero em 2 colunas) e os itens baixos (F23–F26):** melhorias de forma que
  ficaram para a próxima rodada.

> `RESULTADO.md` (resumo da entrega) fica fora do versionamento por regra do projeto (`.git/info/exclude`);
> por isso o rationale dos diferimentos vive aqui, no histórico.

## Lista de materiais do pedido e kits (fase 18) — posição discreta

A lista de materiais é **serviço**, não venda: útil, honesta, nunca insistente. Nada de pop-up, contagem regressiva ou mensagem extra.

- **Bloco "Sua lista de materiais" na confirmação** (`src/components/ListaConfirmacao.tsx`): fica **abaixo** do botão de confirmar no WhatsApp, em cartão branco neutro (sem cor de destaque), para não competir com o CTA de confirmar. O link "Guardar a lista" leva à página `/lista/<codigo>`.
- **Página `/lista/[codigo]`**: só a lista, o serviço, a cidade/UF e a data — nenhum dado pessoal. Aviso no topo ("Estimativa feita pela calculadora. Antes de comprar, confirme com o profissional…"). Botões de loja só quando há afiliado.
- **Kits `/materiais/[servico]`**: três grupos (Materiais, Ferramentas, EPI), cada um reutilizando `MateriaisParaObra`. O `AdSlot` (quando ligado) vem **depois** do conteúdo e longe dos botões, como nas calculadoras.
- **Linha no WhatsApp**: uma única linha no fim da resposta transacional ao CONFIRMAR, nunca uma mensagem à parte.
