# Perfil 2.0 (fase 8)

Onboarding do perfil por WhatsApp (texto ou áudio), prévia privada + PUBLICAR, perfil EXEMPLO, multi-ofício,
bloco "Pedreiros em [cidade]" e "Pedir orçamento a [Nome]". Tudo opt-in e honesto: nenhum perfil vai ao ar
sem o `PUBLICAR` do próprio titular, e nenhum perfil nasce de dado raspado.

## Onboarding por WhatsApp → rascunho

Depois de verificado, o profissional monta o perfil pelo WhatsApp. Por **texto**: `BIO:` (apresentação),
`SERVICOS:`, `OFICIOS:`, `DISPONIVEL`/`DIAS`, e fotos de obra (reaproveitam o portfólio da fase 2 — WebP, sem
EXIF, moderação do operador; nada mudou na moderação). Por **áudio**: o profissional manda uma nota de voz
contando o que faz, as regiões e há quanto tempo trabalha.

Tudo isso é **rascunho**: `perfilPublicoOptIn = false`. Não é público.

### Áudio (IA opcional, desligada por padrão)

Só com `IA_API_KEY` **e** `IA_API_URL` configuradas (API compatível com OpenAI) o áudio é transcrito e
resumido numa apresentação curta, honesta, só com o que a pessoa disse (sem inventar, sem "verificado"/
"garantido"). **Sem IA (padrão), o áudio recebe um pedido para mandar por texto e NADA de rede é chamado.**

| Variável | Padrão | Efeito |
| --- | --- | --- |
| `IA_API_URL` | (vazio) | Base da API compatível com OpenAI (ex.: `https://.../v1`). Sem ela, áudio pede texto. |
| `IA_API_KEY` | (vazio) | Chave da API de IA. Nunca é lida/impressa/gravada fora da chamada. Sem ela, áudio pede texto. |
| `IA_MODELO_TRANSCRICAO` | `whisper-1` | Modelo de transcrição (`/audio/transcriptions`). |
| `IA_MODELO_RESUMO` | `gpt-4o-mini` | Modelo de redação do resumo (`/chat/completions`), temperatura 0.2. |

Decisão do dono (estado/decisoes-dono.md): "sem IA paga, só texto". Por isso a IA nasce **desligada**; ligar
é uma escolha explícita por ambiente.

## Prévia privada + PUBLICAR

- `PREVIA` gera um **link privado** (`/pedreiro/previa/<token>`) que mostra exatamente como o perfil vai
  ficar. Link de uso limitado (validade 72 h), `noindex`, nunca em sitemap, guardado só em hash
  (`VerificationRequest` kind `PERFIL_PREVIEW`).
- `PUBLICAR` (ou `PUBLICAR PERFIL`) do **próprio número do titular** coloca no ar. `PUBLICAR` de outro número
  não publica (o comando só age sobre o cadastro do remetente).
- `APAGAR PERFIL` despublica **e apaga na hora** apresentação, serviços, ofícios, disponibilidade e as fotos
  (bytes descartados), preservando o registro de moderação. `DESPUBLICAR PERFIL` continua só escondendo.

## Perfil EXEMPLO

`/pedreiro/exemplo` — estático, fictício, com a faixa grande "EXEMPLO — perfil fictício para mostrar como
fica", sem telefone real, sem pedido real, `noindex` e fora do sitemap. Linkado em `/para-pedreiros` e na
mensagem de onboarding.

## Multi-ofício

Coluna nova `Professional.perfilOficios String[]` (migração aditiva, nasce vazia). Lista fechada em
`src/oficios/especialidades.ts`. Aparece no perfil e no Schema.org (`knowsAbout`). Por enquanto é **só
informação** — o roteamento por ofício entra na fase 9.

## Bloco "Pedreiros em [cidade]"

Em `/pedreiro-em/[cidade]`, um bloco com os perfis **publicados** da cidade. Ordem: quem indicou
disponibilidade primeiro; depois, atividade mais recente (`updatedAt`). Com ≥1 perfil aparece com texto
honesto; sem perfil, a página mostra só o CTA normal (nada de lista vazia). Respeita `PERFIL_PUBLICO_ENABLED`.

## "Pedir orçamento a [Nome]"

Botão no perfil público (texto "Pedir orçamento", nunca "Contratar") → `/pedreiro/[slug]/orcamento` →
`POST /api/lead/nominal`. O cliente aceita o consentimento v2 na versão **nominal** (nomeia o profissional) e
confirma pelo WhatsApp como hoje.

- Colunas novas em `Lead` (migração aditiva, nulas): `preferredProfessionalId` e `nominalFallback`.
- O pedido vai **primeiro ao profissional nomeado**, no **mesmo medidor** (grátis → R$ por cliente →
  assinatura) e com a **mesma trava única de repasse** (`podeRepassar`).
- Se o nomeado não estiver apto, recusar (`NAO QUERO`) ou a oferta expirar, o **cliente é perguntado** se
  aceita outro profissional (`nominalFallback = PERGUNTADO`). **Só com o `SIM` do cliente** o pedido vai à
  distribuição normal (`LIBERADO`); `NÃO` encerra (`REVOKED`). Nunca é entregue a outro sem esse `SIM`.
- Schema.org `HomeAndConstructionBusiness` no perfil publicado, só com o que o profissional publicou. Sem
  "verificado"/"garantido": preço, prazo e execução são combinados com o profissional.

## Flags relevantes (resumo)

- `PERFIL_PUBLICO_ENABLED` (já existente): liga o perfil público, a prévia, o bloco por cidade e o pedido
  nominal. Desligada (padrão), tudo isso fica indisponível e o webhook não muda.
- `PORTFOLIO_ENABLED` (já existente): portfólio de fotos.
- `IA_API_URL` / `IA_API_KEY` / `IA_MODELO_TRANSCRICAO` / `IA_MODELO_RESUMO`: onboarding por áudio (acima).
