# Ferramentas do pedreiro (fase 10)

Três ferramentas voltadas ao profissional. Nenhuma variável de ambiente nova: tudo reaproveita as flags
existentes (`PERFIL_PUBLICO_ENABLED`, a cobrança de `proposta.ts`/disjuntor, os valores de `proposta.ts`).

## 1. Link pessoal `/ir/[slug]` — contato trazido pelo próprio pedreiro (sempre grátis)

- O pedreiro divulga onde quiser o seu link `/ir/[slug]`. A página (só com o perfil **publicado**; caso
  contrário 404) mostra "Peça orçamento a [Nome]" com o mesmo formulário nominal (consentimento v2 nominal).
- O pedido criado por esse link é um **contato próprio**: nasce com `Lead.origem = "link_pedreiro"` e
  `preferredProfessionalId` do dono do link. Na distribuição ele vira o tipo novo `PROPRIO` em `LeadDelivery`:
  - vai **só** ao dono do link;
  - **nunca cobra** (`valorCentavos` nulo) e **não consome** os clientes grátis (não é `GRATIS`);
  - entrega o telefone após verificação + consentimento, pela mesma trava única (`podeRepassar`);
  - fica livre do teto diário (é um contato do próprio profissional).
- Se o dono do link não puder receber (desligou `recebePedidos`, cadastro inativo etc.), o cliente é
  perguntado (fallback nominal) e **só vai a outro com o SIM** — e aí pelo medidor normal (grátis/pago).
- **Anti-abuso:** o tipo `PROPRIO` só nasce de `/api/lead/proprio` (a única porta que grava
  `origem = "link_pedreiro"`, no servidor). A API comum (`/api/lead`) e a nominal (`/api/lead/nominal`)
  fixam a própria origem e nunca produzem `PROPRIO`. Limite por IP/telefone como nos demais pedidos.
- **Anúncio pronto:** pelo comando `MEU LINK` (WhatsApp) e na área do pedreiro (`/pedreiro/editar`), o
  profissional recebe o link, um texto curto pronto para Status/grupos e um cartão (imagem PNG gerada no
  servidor em `/ir/[slug]/cartao`, com nome, ofícios e cidade — **sem telefone**). Evento `link_pedreiro_gerado`
  por uso.

## 2. Orçamento em PDF (área logada + comando `ORCAMENTO`)

- `ORCAMENTO` no WhatsApp devolve o link mágico da área logada (mesma sessão de `EDITAR PERFIL`, 2 h). Lá,
  em `/pedreiro/editar/orcamento`, o pedreiro escolhe um serviço e informa as medidas → **quantidades e
  materiais vêm das calculadoras** (`src/lib/quantidades`). **Mão de obra e todos os valores são digitados
  pelo próprio pedreiro** — nunca inventados.
- O PDF sai com nome/ofícios do profissional, validade e rodapé **"Feito no PedreirosBR — perfil: <link> ·
  orçamento do profissional"**. É gerado no navegador (jsPDF); **nada do cliente final é gravado no servidor**.
- Download direto e botão "enviar pelo WhatsApp" (abre `wa.me` com um texto; o PDF baixado é anexado pelo
  próprio pedreiro — não enviamos nada pelo nosso número).

## 3. Oferta do Pro no onboarding

- Na mensagem de boas-vindas (após a verificação) e na área do pedreiro, uma explicação honesta do Pro
  (assinatura mensal pelo valor de `proposta.ts`, recebe os clientes sem pagar por contato, cancela quando
  quiser). Fonte única: `ofertaProTexto()` em `src/lib/proposta.ts`.
- **Só aparece com a cobrança ATIVA** (`estadoCobranca === "ativa"`). Com a cobrança pausada (disjuntor) ou
  em implantação, devolve "" — não oferece. Sem urgência falsa. O comando `ASSINAR` já existe.
