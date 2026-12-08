# Perfil público do pedreiro (/pedreiro/[slug])

Página pública de cada pedreiro cadastrado, para ele mandar aos próprios clientes (apresentação, serviços,
cidade, botão de WhatsApp se ele quiser) e como atrativo para novos cadastros. Inspirada na página pública
do profissional da Clina (`/dr/:slug`), sem copiar código.

**Estado: desligado.** Nada muda em produção enquanto `PERFIL_PUBLICO_ENABLED` não for `true` **e** algum
pedreiro não pedir para publicar.

## O que aparece

| Seção | Origem | Condição |
|---|---|---|
| Nome, iniciais | `Professional.nome` (cadastro) | sempre |
| Cidade onde trabalha + link para `/pedreiro-em/<cidade>` | `Professional.territorySlug` | cidade conhecida |
| Sobre (apresentação) | `perfilBio`, escrita pelo pedreiro | se preenchida |
| Serviços | `perfilServicos`, lista fechada escolhida pelo pedreiro | se preenchida |
| Botão "Chamar no WhatsApp" | `Professional.whatsapp` | só com `perfilWhatsappPublico = true` |
| Compartilhar no WhatsApp / copiar link | endereço da página | sempre |
| "É pedreiro? Tenha seu perfil público grátis" → `/para-pedreiros` | — | sempre (atrai cadastros) |

Não há fotos nem avaliações nesta versão (ver "Próximos passos").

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

Não existe área logada do pedreiro no site. A edição usa o canal que já autentica o número (webhook da Meta):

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

## Banco

Migration `0012_perfil_publico`: aditiva, só colunas novas em `Professional`
(`perfilPublicoOptIn` padrão `false`, `perfilPublicoOptInEm`, `perfilWhatsappPublico` padrão `false`,
`perfilBio`, `perfilServicos`). Roda sozinha no start do container (`prisma migrate deploy`).
Rollback: `ALTER TABLE "Professional" DROP COLUMN ...` (ver o SQL).

## Para ligar (precisa do ok do Jeremias)

1. Backup do banco, merge e deploy pelo fluxo normal (branch → PR → CI → merge → Coolify).
2. No Coolify, `PERFIL_PUBLICO_ENABLED=true` em runtime (não precisa ser variável de build) e redeploy.
   Mudança de variável no Coolify precisa de aprovação.
3. O pedreiro envia `PUBLICAR PERFIL` do próprio WhatsApp. Sem isso, nenhuma página existe.

Para desligar: `PERFIL_PUBLICO_ENABLED=false` → todas as páginas de perfil voltam a 404 e saem do sitemap.

## Próximos passos (decisões do dono)

- **Fotos de obras**: precisa de armazenamento (volume no Coolify ou S3/R2), limite de tamanho, remoção de
  metadados (EXIF/GPS) e moderação. Ficou fora.
- **Avaliações**: `avaliacaoMedia`/`avaliacoes` existem no banco mas nada as preenche. Falta decidir a origem
  (cliente que recebeu pedido? formulário com verificação?) antes de mostrar.
- **Link nas páginas de cidade**: as páginas `/pedreiro-em/<cidade>` são estáticas (geradas no build); listar
  perfis ali exigiria torná-las dinâmicas ou revalidar. O perfil já linka para a página da cidade.
- **Prévia no WhatsApp**: sem imagem OG própria; dá para gerar uma por perfil depois.
- Operador publicar/editar por um pedreiro (ex.: pelo atendimento) não foi feito: só o próprio número edita.
