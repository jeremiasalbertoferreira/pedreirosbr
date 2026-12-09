# Aparência e usabilidade (fase 14)

Correções de **forma** a partir da auditoria de UX (08/12/2026). Não mudam regra de negócio,
cobrança, consentimento nem texto legal — só hierarquia, contraste, legibilidade, alvos de toque,
navegação e acessibilidade (WCAG AA). Mobile primeiro.

Nenhuma variável de ambiente nova foi criada nesta fase.

## Tokens de design (src/app/globals.css)

Além das cores já existentes (`paper`, `paper-deep`, `ink`, `ink-soft`, `accent`, `accent-dark`,
`accent-soft`), foram adicionados tokens semânticos para substituir cores Tailwind soltas e
opacidades em texto (causa dos erros de contraste no Lighthouse — F07/F15):

| Token | Valor | Uso |
|---|---|---|
| `--color-accent-on-dark` | `#FB923C` | texto/eyebrow laranja **sobre fundo escuro** (`ink`), ≈ 7:1 |
| `--color-success` | `#15803D` | WhatsApp / confirmação (substitui `green-700`) |
| `--color-success-dark` | `#166534` | hover/sombra do botão de sucesso |
| `--color-success-soft` | `#F0FDF4` | fundo claro de sucesso |
| `--color-danger` | `#B91C1C` | erro / remover (substitui `red-600/700`) |
| `--color-danger-soft` | `#FEF2F2` | fundo claro de erro |
| `--color-warning-soft` | `#FFF7ED` | fundo de atenção (substitui `orange-50`) |
| `--color-line` | `rgba(28,25,23,.12)` | borda padrão (substitui `border-orange-*`) |

Tipografia de corpo: `body` passou a ter `font-size: 1rem` (16 px) e `line-height: 1.6`, para o
público de baixa letramento digital (F14).

## Viewport acessível (src/app/layout.tsx)

`export const viewport` com `width: device-width`, `initialScale: 1` e `themeColor`. **Não** restringe
a escala máxima nem desabilita o zoom do usuário (WCAG 1.4.4 / 1.4.10).

## Banner de cookies (src/components/ConsentimentoCookies.tsx) — F01

- Botões "Aceitar tudo" e "Recusar opcionais" lado a lado (`grid grid-cols-2`), largura total e
  mesmo peso visual (LGPD/ANPD). "Escolher o que permitir" virou link pequeno abaixo.
- No mobile, o banner reserva espaço igual à sua altura no fim do corpo, via a variável CSS
  `--altura-banner-cookies` (ajustada pelo próprio componente), para não cobrir rodapé nem CTAs.
- No desktop (≥ 640 px) ele flutua no canto inferior esquerdo (`sm:max-w-md`), sem empurrar conteúdo.
- O texto de consentimento e toda a lógica de gravação/validação foram **preservados** sem alteração.

## Página 404 (src/app/not-found.tsx) — F16

404 em pt-BR dentro do layout do site: "Não achamos esta página", botões "Calcular minha obra" e
"Voltar ao início". `metadata.title` próprio e `robots: noindex` (o Next já injeta noindex no 404).

## Editar perfil sem sessão (src/app/pedreiro/editar/page.tsx) — F17

Botão verde "Abrir WhatsApp e pedir o link" (`https://wa.me/<WHATSAPP_PUBLIC_NUMBER>?text=EDITAR%20PERFIL`,
mesmo padrão de `src/lib/verification.ts`) e lista do que se edita (fotos, serviços, disponibilidade).
Cobre também o caso de link vencido/usado. `WHATSAPP_PUBLIC_NUMBER` já existia; não é nova.

## Testes

`tests/ux.test.cjs` (`npm run test:ux`, também no CI) cobre o que é verificável estaticamente ou por
render: viewport acessível e zoom não travado, `lang="pt-BR"` e link "pular para o conteúdo", `alt` em
toda `<img>`, 404 em pt-BR com noindex e um único H1, banner compacto com "Recusar" de mesmo peso,
tokens de contraste e tipografia de corpo, numerais decorativos com `aria-hidden`, alvos de toque do
rodapé e ausência de cores Tailwind soltas nos arquivos revisados.
