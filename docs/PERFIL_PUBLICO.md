# Perfil público do pedreiro (/pedreiro/[slug])

Página pública de cada pedreiro cadastrado, para ele mandar aos próprios clientes (apresentação, serviços,
cidade, botão de WhatsApp se ele quiser) e como atrativo para novos cadastros. Inspirada na página pública
do profissional da Clina (`/dr/:slug`), sem copiar código.

**Estado: ligado em produção desde 07/12/2026** (`PERFIL_PUBLICO_ENABLED=true`). Ainda assim, só aparece o
perfil de quem pediu para publicar (`Professional.perfilPublicoOptIn`); sem esse pedido, nenhuma página existe.
Para desligar de novo, basta `PERFIL_PUBLICO_ENABLED=false`.

## O que aparece

| Seção | Origem | Condição |
|---|---|---|
| Nome, iniciais | `Professional.nome` (cadastro) | sempre |
| Cidade onde trabalha + link para `/pedreiro-em/<cidade>` | `Professional.territorySlug` | cidade conhecida |
| Sobre (apresentação) | `perfilBio`, escrita pelo pedreiro | se preenchida |
| Serviços | `perfilServicos`, lista fechada escolhida pelo pedreiro | se preenchida |
| Botão "Chamar no WhatsApp" | `Professional.whatsapp` | só com `perfilWhatsappPublico = true` |
| Fotos de obras | `ProfilePhoto` (aprovadas), servidas por `/pedreiro/<slug>/foto/<codigo>` | com `PORTFOLIO_ENABLED` e fotos aprovadas |
| Disponibilidade (a partir de / dias) | `disponivelAPartirDe`, `diasAtendimento` | se informada e atualizada há ≤ 30 dias |
| Compartilhar no WhatsApp / copiar link | endereço da página | sempre |
| "É pedreiro? Tenha seu perfil público grátis" → `/para-pedreiros` | — | sempre (atrai cadastros) |

Avaliações ainda não aparecem (ver "Próximos passos").

## Portfólio de fotos (fase 2)

- **Armazenamento no próprio Postgres** (`ProfilePhoto`, bytes da imagem já processada). Entra no backup cifrado
  diário e não se perde no redeploy. Flag `PORTFOLIO_ENABLED` (padrão **true**; só `false` desliga). Desligado:
  nenhuma foto aparece, a rota de imagem responde 404 e nenhum envio é aceito.
- **Limites**: até 8 fotos publicadas por profissional; entrada até 6 MB; saída WebP com no máximo 1600 px no lado
  maior e ~400 KB. Se não couber nem reduzindo a qualidade, reduzimos as dimensões (1600→…→640); se ainda assim
  não couber, a imagem é recusada. Processamento com `sharp`.
- **Formatos**: só **JPG, PNG e WebP**. HEIC/HEIF e AVIF são recusados (o `libvips` do build não traz o
  decodificador HEVC; o WhatsApp normalmente já entrega JPEG) — a resposta pede o reenvio em JPG/PNG/WebP.
- **Sem metadados**: a saída WebP não carrega EXIF/GPS (o `sharp` não copia metadados; aplicamos `rotate()` antes,
  para respeitar a orientação, e não chamamos `withMetadata`).
- **Idempotência e atomicidade**: cada foto de WhatsApp guarda o id da mensagem da Meta (`mensagemId`, único);
  um retry não duplica. A gravação (foto + auditoria + aviso) roda numa transação serializada por profissional
  com `pg_advisory_xact_lock`, então o teto de 8 não é ultrapassado nem sob concorrência.
- **Moderação prévia**: toda foto vai à moderação como PENDENTE e só aparece depois de APROVADA. O operador
  (`OWNER_ALERT_WHATSAPP`) é avisado pelo caminho de aviso ao operador (texto livre dentro da janela de 24 h;
  fora dela, o modelo próprio **`aviso_operador_foto`** — **não** o `aviso_operador` de lead, cujo corpo fala em
  consentimento do cliente, texto falso para foto). O aviso traz um **link de prévia privada** para conferir a foto
  ANTES de aprovar: `/pedreiro/foto-previa/<codigo>?t=<token>` (token aleatório por foto, só hash no banco, validade
  72 h; resposta `no-store` + `X-Robots-Tag: noindex`). Modera por WhatsApp, só do número do operador: `APROVAR FOTO
  <codigo>` / `REMOVER FOTO <codigo>`. `REMOVER FOTO` também despublica foto já aprovada. O código é curto e aleatório
  (nunca o id interno). Toda ação fica em `PhotoModerationLog` (quem, quando, sem bytes).
- **Licença (dois estados de entrada)**: a legenda **exatamente** `FOTO` ao enviar a imagem = aceite explícito da
  declaração (foto própria/autorizada, sem rosto nem endereço de cliente); a foto entra **PENDENTE** e vai à
  moderação. Imagem **sem** essa legenda fica **`AGUARDANDO_ACEITE`** (não vai à moderação, não conta no teto de 8)
  e só é promovida a PENDENTE quando o pedreiro responde **`SIM <codigo>`** (ou `SIM` quando há exatamente uma
  aguardando) — o aceite é vinculado àquela foto. O aceite registra `licencaAceitaEm`, a versão da declaração e a
  origem (`legenda`|`sim`|`web`). Limite de **2** imagens `AGUARDANDO_ACEITE` por profissional; as que passam de 24 h
  sem o SIM são apagadas pelo worker interno (bytes fora do banco, auditoria preservada). Pela página de edição, a
  declaração é um checkbox obrigatório (origem `web`). O próprio pedreiro pode remover suas fotos.
- **Remoção e retenção**: remover uma foto (pelo operador ou pelo próprio pedreiro) **apaga os bytes** no Postgres
  na hora e mantém só o registro de moderação (sem bytes). As cópias de segurança diárias cifradas ainda podem
  conter a imagem por até **7 dias** (ciclo de retenção dos backups), depois expiram.
- **Rota de imagem pública**: `/pedreiro/<slug>/foto/<codigo>` serve os bytes só se o portfólio está ligado, o
  perfil está publicado/ativo, o slug bate, a foto está APROVADA e dentro do teto de 8; 404 caso contrário. Cache
  `no-cache, must-revalidate` com `ETag`: o cache guarda mas **revalida com a origem em todo acesso** (que confere o
  estado), então remoção/despublicação/flag off tiram a imagem na hora. `304` só quando o `ETag` bate e a foto ainda
  está publicável.

## Disponibilidade (só de exibição)

`disponivelAPartirDe` (data) e `diasAtendimento` (dias da semana), com "atualizado em". **Não influencia a
distribuição de pedidos.** A página oculta a disponibilidade se tiver mais de 30 dias sem atualização.

## Edição pela página (link mágico)

`EDITAR PERFIL` (WhatsApp do próprio pedreiro) devolve um link de uso único (token guardado só em hash, validade
30 min, no padrão do `VerificationRequest`) que abre `/pedreiro/editar` com uma sessão curta (cookie httpOnly,
secure, sameSite=lax, 2 h; `PerfilEditSession`, guardada só em hash). Lá o pedreiro edita bio, serviços,
disponibilidade, envia/remove fotos (upload multipart, mesmos limites e processamento) e vê o status de moderação.
Proteções: checagem de origem + sameSite + token CSRF (double-submit) e limite de requisições (`RequestLimit`).
A página nunca mostra telefone de ninguém.

## Regras de privacidade (LGPD)

Um perfil só é servido quando **todas** valem:

1. `PERFIL_PUBLICO_ENABLED=true` (runtime);
2. `perfilPublicoOptIn = true` (o próprio pedreiro enviou PUBLICAR PERFIL do WhatsApp cadastrado);
3. `verifiedAt` preenchido (número confirmado);
4. `status` diferente de `recusado` e `expirado`;
5. `slug` preenchido.

- Telefone: só vira botão com `perfilWhatsappPublico = true`, escolha separada. CPF nunca é lido pela página.
- O endereço (`slug`) é sorteado na primeira publicação: primeiro nome + 5 caracteres aleatórios
  (ex.: `/pedreiro/joao-k7m2p`). Não usa telefone nem id e não é sequencial. Fica guardado se ele despublicar,
  então republicar volta no mesmo link.
- A bio passa por limpeza: telefone, e-mail e links escritos nela são removidos, para o contato só sair pelo botão.
- Despublicar vale no pedido seguinte (a rota é dinâmica, sem cache).
- Privacidade: seção "Perfil público do profissional (opcional)" em `/politica-de-privacidade`.

## Como o pedreiro edita (pelo WhatsApp do PedreirosBR)

Há duas formas de editar: pelo WhatsApp (abaixo) e por uma página de edição com link mágico (comando
`EDITAR PERFIL` → link de uso único de 30 min que abre `/pedreiro/editar` numa sessão curta de 2 h). Pelo
WhatsApp, a edição usa o canal que já autentica o número (webhook da Meta):

| Enviar | Efeito |
|---|---|
| `PERFIL` | estado do perfil, link e lista de comandos |
| `PUBLICAR PERFIL` | publica (cria o endereço na primeira vez) e devolve o link + link para compartilhar |
| `DESPUBLICAR PERFIL` | tira do ar (dados guardados) |
| `BIO: <texto>` | grava a apresentação (20 a 600 caracteres) |
| `APAGAR BIO` | remove a apresentação |
| `SERVICOS: reboco, muro, pintura` | grava os serviços reconhecidos da lista |
| `LIMPAR SERVICOS` | remove os serviços |
| `MOSTRAR WHATSAPP NO PERFIL` | mostra o botão de WhatsApp |
| `OCULTAR WHATSAPP DO PERFIL` | esconde o botão |
| imagem com legenda **exatamente** `FOTO` | aceite explícito da licença → foto entra **PENDENTE** (vai à moderação) |
| imagem **sem** a legenda `FOTO` | fica **`AGUARDANDO_ACEITE`**; responde o código e pede `SIM <codigo>` (expira em 24 h) |
| `SIM <codigo>` (ou `SIM` quando há só uma aguardando) | confirma a licença daquela foto e a envia à moderação |
| `FOTOS` | lista as fotos e os códigos, com o status |
| `REMOVER FOTO <codigo>` | remove uma foto do próprio perfil (apaga os bytes, mantém a auditoria) |
| `DISPONIVEL 15/03` / `DISPONIVEL HOJE` | informa a data a partir da qual atende |
| `DIAS seg,ter,qua` | informa os dias de atendimento (tolerante a acento/maiúscula; "dias úteis", "todos os dias") |
| `EDITAR PERFIL` | link de uso único para editar tudo pelo site (`/pedreiro/editar`) |

Moderação do operador (só do número `OWNER_ALERT_WHATSAPP`): `APROVAR FOTO <codigo>` e `REMOVER FOTO <codigo>`.

Só valem para profissionais cadastrados e confirmados, e só com a flag ligada. Com a flag desligada, esses
textos seguem o fluxo de sempre do webhook (fila/assinatura), sem mudança.

Serviços reconhecidos: alvenaria, reboco/chapisco, contrapiso/concretagem, pisos e revestimentos, muro,
fundação, telhado, reformas, banheiro, pintura, drywall/gesso, impermeabilização, calçadas.

## SEO

- Title: `<nome> — Pedreiro em <cidade> (<UF>) | PedreirosBR`; descrição: a bio, ou um resumo com cidade e serviços.
- Canonical e `og:url` = `https://pedreirosbr.com.br/pedreiro/<slug>`; Open Graph `profile` (prévia no WhatsApp).
- JSON-LD: `ProfilePage` com `mainEntity` `Person` (jobTitle Pedreiro, cidade) + `BreadcrumbList`.
- Sitemap: `/sitemap-perfis.xml` (separado, para `/sitemap.xml` continuar estático). Com a flag desligada responde 404;
  ligado, lista só perfis publicados. Não é anunciado no robots.txt nesta versão: o Google só o encontra se for enviado
  no Search Console (os perfis também são descobertos pelos links compartilhados).
- Endereço inexistente, despublicado ou flag desligada → 404 com `noindex`.
- Um perfil publicado só é **indexável** (entra no `/sitemap-perfis.xml` e sai do `noindex`) quando tem bio
  preenchida **e ao menos 1 foto aprovada** (limiar único, sempre). Sem isso, a página é servida mas com `noindex`
  e o sitemap não a lista. **Com `PORTFOLIO_ENABLED=false` nenhum perfil tem foto aprovada visível, então todos os
  perfis ficam `noindex` e o `/sitemap-perfis.xml` fica vazio** — é o comportamento esperado do kill-switch.

## Banco

Migration `0012_perfil_publico`: aditiva, só colunas novas em `Professional`
(`perfilPublicoOptIn` padrão `false`, `perfilPublicoOptInEm`, `perfilWhatsappPublico` padrão `false`,
`perfilBio`, `perfilServicos`). Roda sozinha no start do container (`prisma migrate deploy`).
Rollback: `ALTER TABLE "Professional" DROP COLUMN ...` (ver o SQL).

## Estado de produção

Ligado desde 07/12/2026: `PERFIL_PUBLICO_ENABLED=true` em runtime no Coolify. O pedreiro publica enviando
`PUBLICAR PERFIL` do próprio WhatsApp; sem isso, nenhuma página existe.

Para desligar: `PERFIL_PUBLICO_ENABLED=false` → todas as páginas de perfil voltam a 404 e saem do sitemap.

## Banco (fase 2)

Migrations aditivas e seguras para produção com dados (nenhuma alteração destrutiva):
- `0015_portfolio_disponibilidade`: colunas novas em `Professional` (`disponivelAPartirDe`, `diasAtendimento`
  com default `[]`, `disponibilidadeAtualizadaEm`) e três tabelas novas (`ProfilePhoto`, `PhotoModerationLog`,
  `PerfilEditSession`).
- `0016_portfolio_moderacao_aceite`: em `ProfilePhoto`, `mensagemId` (único, idempotência por mensagem da Meta)
  e o token de prévia do operador (`previewTokenHash`, `previewTokenExpiraEm`).
- `0017_portfolio_licenca_nullable`: `ProfilePhoto.licencaAceitaEm` passa a aceitar nulo (status
  `AGUARDANDO_ACEITE`, imagem sem legenda à espera do SIM).

## Próximos passos (decisões do dono)

- **Fotos de obras**: FEITO nesta fase (ver "Portfólio de fotos").
- **Avaliações**: `avaliacaoMedia`/`avaliacoes` existem no banco mas nada as preenche. Falta decidir a origem
  (cliente que recebeu pedido? formulário com verificação?) antes de mostrar.
- **Link nas páginas de cidade**: as páginas `/pedreiro-em/<cidade>` são estáticas (geradas no build); listar
  perfis ali exigiria torná-las dinâmicas ou revalidar. O perfil já linka para a página da cidade.
- **Prévia no WhatsApp**: sem imagem OG própria; dá para gerar uma por perfil depois.
- Operador publicar/editar por um pedreiro (ex.: pelo atendimento) não foi feito: só o próprio número edita.
