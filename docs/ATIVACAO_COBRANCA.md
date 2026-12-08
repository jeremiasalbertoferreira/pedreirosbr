# Ativação da cobrança — roteiro (modelo novo, fase 3)

Versão de 8 de dezembro de 2026. Desde 08/12/2026 o produto **não vende mais a "vaga exclusiva
por cidade"** (decisão do dono — ver `prompts/visao.md`). O modelo em produção é:

- O pedreiro entra de graça (perfil público grátis) e liga o recebimento de contatos
  (`RECEBER PEDIDOS`, ou a caixa opcional no cadastro → `Professional.recebePedidos`).
- Ele recebe os primeiros **`PEDIDOS_GRATIS_LIMITE`** clientes de graça, **contados por profissional**
  (nunca por cidade). O contador é **derivado**: `count(LeadDelivery tipo=GRATIS, estado=ENTREGUE)`.
- Depois dos grátis, e só com **`ASAAS_BILLING_ENABLED=true`**, ele decide ANTES de cada cobrança:
  **R$ por cliente** (`QUERO ESTE` → cobrança avulsa Pix; só recebe o telefone depois de pagar) ou
  **assinatura mensal** (`ASSINAR`, recebe todos sem pagar por contato). Ninguém é cobrado sem
  `QUERO ESTE`/`ASSINAR` explícito.
- **Sem exclusividade:** um profissional por pedido (o consentimento do cliente é singular). Se houver
  mais de um apto na cidade, o pedido vai a um só — assinante em dia primeiro, depois rodízio justo.
- Pedido de cliente só é repassado dentro de **7 dias** (`JANELA_ENTREGA_DIAS`); depois expira e o
  telefone não vai a ninguém.

> **Oferta antiga (vaga por cidade), DESATIVADA no código.** O fluxo de "vaga a R$ 97/mês, um por
> cidade" (convite `convite_territorio`, QUERO → CPF → assinatura de território, assento `TerritorySeat`,
> portão de demanda) foi **travado em false no código**: `ofertaVagaCidadeHabilitada()` retorna sempre
> false e a variável **`OFERTA_VAGA_CIDADE_ENABLED` é ignorada** (não reativa por deploy). O código
> permanece no repositório, dormente, só para honrar assinaturas já existentes (webhook e `CANCELAR
> ASSINATURA` seguem funcionando). Ver "Oferta antiga" no fim.

## Como o fluxo novo funciona

1. O cliente calcula, informa o WhatsApp e envia a confirmação do próprio número; a autorização de
   repasse viaja na mensagem ("AUTORIZO CONTATO").
2. A resposta ao cliente diz a situação real: há profissional apto na cidade, ou ainda não há e o
   pedido fica disponível por 7 dias. Nunca promete prazo nem contato garantido.
3. Logo após a autorização, o pedido é distribuído a UM profissional apto. Com `OWNER_ALERT_WHATSAPP`
   preenchido, o operador recebe um aviso de cada pedido autorizado, dizendo **se foi a um profissional
   (grátis/pago/assinatura) ou se ficou sem profissional apto**.
4. **Grátis** (contador < limite): entrega o telefone na hora (texto livre se a janela de 24 h do
   profissional estiver aberta; senão, modelo `novo_lead`), com a nota "Este foi o Nº de M clientes grátis".
   Ao chegar ao penúltimo marco e ao esgotar, a própria nota explica o que muda (R$ por cliente ou assinatura).
5. **Assinante em dia:** entrega o telefone, sem cobrança por cliente.
6. **Depois dos grátis, sem assinatura, e só com `ASAAS_BILLING_ENABLED=true`:** OFERTA sem telefone
   (serviço, cidade, preço). `QUERO ESTE` → cobrança avulsa Pix (pede CPF/CNPJ se faltar) → link →
   pagamento confirmado → entrega o telefone. `NAO QUERO` dispensa e o pedido segue ao próximo apto.
   Oferta sem resposta, ou cobrança não paga, em **24 h** → cancelada, pedido ao próximo. Pagamento
   depois de o pedido expirar ou de outro já ter recebido → **não entrega**, marca em revisão e avisa
   o operador (estorno manual).
7. **Sem `ASAAS_BILLING_ENABLED=true`:** depois dos grátis o profissional **não recebe** (o pedido vai
   a outro apto com grátis, ou aguarda). Nunca cobra, nunca entrega grátis além do limite.

## Antes de ligar a cobrança nova

- [ ] Token da Meta válido (`scripts/meta-status.php`), nome de exibição aprovado.
- [ ] Modelos com estado `APPROVED` na WABA: `novo_lead` (entrega grátis/assinante fora da janela),
      `pedido_disponivel` (oferta paga fora da janela — ver `WHATSAPP_META_SETUP.md`), `aviso_operador`,
      `pagamento_confirmado` e `assinatura_cancelada`.
- [ ] **`WHATSAPP_TEMPLATE_PEDIDO_DISPONIVEL=pedido_disponivel`.** Sem ela, a oferta paga só sai dentro
      da janela de 24 h (texto livre); fora da janela fica pendente e o operador é avisado 1×/dia.
- [ ] Agendador do Coolify rodando `node /app/scripts/run-jobs.cjs` a cada minuto. Conferir em
      `/api/health`: `"worker":"ok"`.
- [ ] Webhook do Asaas em `/api/asaas/webhook`, com `ASAAS_WEBHOOK_TOKEN`, enviando eventos de pagamento
      (inclui as cobranças avulsas de contato de cliente) e de assinatura.
- [ ] Uma ponta a ponta no sandbox (`ASAAS_ENV=sandbox`): esgotar o grátis, receber a oferta, `QUERO ESTE`,
      CPF, link, pagamento simulado, entrega do telefone; e `ASSINAR`, pagamento, pedidos sem cobrança.

## Variáveis para ligar no Coolify (modelo novo)

| Variável | Valor | Efeito |
|---|---|---|
| `ASAAS_ENV` | `production` | Conta real (trocar junto com `ASAAS_API_KEY` e `ASAAS_WEBHOOK_TOKEN` de produção) |
| `ASAAS_BILLING_ENABLED` | `true` | Liga a cobrança por cliente e a assinatura nova. **Com `false`, nada é cobrado**; depois dos grátis o profissional não recebe |
| `WHATSAPP_TEMPLATE_PEDIDO_DISPONIVEL` | `pedido_disponivel` | Modelo da oferta paga fora da janela de 24 h. Sem ela, a oferta fora da janela não é enviada |
| `WHATSAPP_BILLING_TEMPLATES_ENABLED` | `true` | Envia "pagamento confirmado" e "assinatura cancelada" da assinatura |
| `ASAAS_OVERDUE_POLICY` | `pause_cancel_after_7_days` | Necessária para processar o aviso de atraso da assinatura |
| `ASAAS_OVERDUE_AUTOCANCEL_ENABLED` | `true` | Cancela assinatura inadimplente (quem fica inadimplente volta à regra por cliente) |
| `OWNER_ALERT_WHATSAPP` | seu número com DDD | Aviso de cada pedido autorizado e dos casos que pedem conferência |
| `PEDIDOS_POR_DIA_MAX` | `10` (padrão) | Teto de **entregas de telefone** por profissional em 24 h (ofertas sem telefone não contam) |
| `DISTRIBUICAO_MAX_POR_EXECUCAO` | `1000` (padrão) | Limite de segurança de pedidos distribuídos por execução do worker |
| `ASAAS_NOTIFICACOES_CLIENTE` | `true`, se aceitar o custo | Avisos do Asaas ao pagador nas mensalidades seguintes da assinatura |

Valores com `$` precisam de `is_literal: true` no Coolify.

## Variáveis da proposta (fonte única: `src/lib/proposta.ts`)

Lidas com padrão seguro (parse fail-closed). Toda página e mensagem ao pedreiro deriva os números daqui —
nunca número fixo. **Desde a fase 3b as páginas que exibem a cobrança são `force-dynamic` e leem o
ambiente a cada requisição**, igual às mensagens do webhook: ligar `ASAAS_BILLING_ENABLED` /
`ASSINATURA_VALOR_CENTAVOS` no Coolify e **fazer o redeploy** passa a valer mesmo que a imagem seja
reaproveitada (build pulado) — não é mais preciso um rebuild para o texto das páginas mudar. As páginas
afetadas: `/`, `/para-pedreiros`, `/termos`, `/quanto-cobrar` e `/pedreiro-em/[cidade]` (esta tem
`generateStaticParams`, mas `force-dynamic` prevalece e a renderiza por requisição).

| Variável | Padrão | Efeito |
|---|---|---|
| `PEDIDOS_GRATIS_LIMITE` | `10` | Clientes grátis por profissional (por pedreiro, não por cidade). Faixa 1 a 100000 |
| `PRECO_POR_CLIENTE_CENTAVOS` | `2000` | Preço de um cliente avulso, em centavos (R$ 20) |
| `ASSINATURA_VALOR_CENTAVOS` | `9700` | Assinatura mensal, em centavos (R$ 97, hipótese a validar). Ausente, cai no legado `ASAAS_VALOR_ASSINATURA` (reais) × 100 |
| `MODELO_POR_CLIENTE_ATIVO` | (vazio) | Override opcional dos textos. Vazio = reflete a realidade: textos dizem "em implantação" quando `ASAAS_BILLING_ENABLED` não é `true`, e descrevem a cobrança real quando é. `true`/`false` força o texto |

## Depois de ligar

- `/api/internal/operations` (token do worker) mostra `pedidosAguardando` por cidade, filas, mensagens
  em `REVIEW`, cobranças em `REVIEW` e webhooks com falha. `attentionRequired: true` pede conferência.
- Pagamento avulso que não pôde ser entregue (pedido vencido ou já atendido) aparece como aviso ao
  operador (`alert:pagamento-revisao:*`): conferir no Asaas e avaliar estorno manual.
- Oferta paga pendente fora da janela sem modelo configurado: aviso `alert:oferta-sem-modelo:*` 1×/dia.

## Como desligar

- `ASAAS_BILLING_ENABLED=false` (ou ausente): nenhuma cobrança nova (nem avulsa, nem assinatura).
  Os grátis continuam sendo entregues; depois dos grátis o profissional não recebe. Assinaturas
  existentes seguem valendo até o fim do ciclo/cancelamento.
- Para parar o recebimento de um profissional específico: ele envia `PARAR PEDIDOS` (não cancela
  assinatura). `CANCELAR ASSINATURA` encerra a assinatura.

## Oferta antiga (vaga por cidade) — DESATIVADA no código

`ofertaVagaCidadeHabilitada()` retorna **sempre false** e **`OFERTA_VAGA_CIDADE_ENABLED` é ignorada**
(decisão do dono, 08/12/2026): a venda de vaga NÃO reativa por deploy. Nenhum `convite_territorio` é
enviado, `gerarCobrancaTerritorio` devolve `oferta_vaga_desabilitada`, a distribuição e a confirmação ao
cliente usam o modelo novo, e o portão de demanda (`COBRANCA_DEMANDA_MINIMA_PEDIDOS`,
`COBRANCA_CIDADES_LIBERADAS`, `Territory.cobrancaLiberadaEm`) **não controla mais a entrega**. A tabela
`TerritorySeat` deixa de ser usada (fica sem uso, sem migração destrutiva). O código legado permanece
no repositório, dormente, apenas para honrar assinaturas de território já existentes (webhook e
`CANCELAR ASSINATURA` compartilhados). `ASSINATURA_VALOR_CENTAVOS` e o legado `ASAAS_VALOR_ASSINATURA`
devem permanecer coerentes, pois a cobrança legada ainda deriva de `valorAssinatura()`.
