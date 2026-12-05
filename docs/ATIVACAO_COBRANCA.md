# Ativação da cobrança — roteiro

Versão de 5 de dezembro de 2026. Vale para o modelo confirmado: R$ 97 por mês, um
profissional por cidade, convite a partir do primeiro pedido confirmado.

## Como o fluxo funciona depois desta versão

1. O cliente calcula, informa o WhatsApp e envia a mensagem de confirmação do próprio
   número. A autorização de repasse viaja na mensagem ("AUTORIZO CONTATO").
2. A resposta ao cliente diz a situação real: há profissional ativo na cidade, ou ainda
   não há e o pedido fica disponível por 7 dias.
3. Com `OWNER_ALERT_WHATSAPP` preenchido, o operador recebe um aviso de cada pedido
   autorizado (modelo `novo_lead`, resumo iniciado por "[aviso ao operador]").
4. Havendo pedido aguardando, cobrança ligada e alguém na fila, o primeiro da fila recebe
   o `convite_territorio` e tem 48 horas para responder.
5. QUERO → o profissional lê o preço e quantos pedidos aguardam → envia CPF ou CNPJ
   (dígitos verificadores conferidos) → recebe o link de pagamento. A vaga fica reservada.
6. Pagamento confirmado → `assinante`. O worker entrega os pedidos autorizados dos últimos
   7 dias e os novos, até `PEDIDOS_POR_DIA_MAX` por dia.
7. Sem pagamento: o Asaas avisa o atraso, a reserva é cancelada
   `ASAAS_RESERVA_DIAS_SEM_PAGAMENTO` dias depois e a vez passa ao próximo. Quem já pagou
   ao menos uma mensalidade segue a regra de 7 dias.

## Antes de ligar

- [ ] Token da Meta válido. Rodar `scripts/meta-status.php`; trocar por token sem
      expiração se o atual for o de 60 dias.
- [ ] Modelos `convite_territorio`, `novo_lead`, `pagamento_confirmado` e
      `assinatura_cancelada` com estado `APPROVED` na WABA do PedreirosBR.
- [ ] Nome de exibição aprovado pela Meta.
- [ ] Agendador do Coolify rodando `node /app/scripts/run-jobs.cjs` a cada minuto.
      Conferir em `/api/health`: `"worker":"ok"`.
- [ ] Webhook do Asaas apontando para `/api/asaas/webhook`, com o token de
      `ASAAS_WEBHOOK_TOKEN`, enviando os eventos de pagamento e de assinatura.
- [ ] Uma assinatura de ponta a ponta no sandbox do Asaas (`ASAAS_ENV=sandbox`): convite,
      QUERO, CPF, link, pagamento simulado, entrega de pedido, cancelamento.

## Variáveis para ligar no Coolify

| Variável | Valor | Efeito |
|---|---|---|
| `ASAAS_ENV` | `production` | Usa a conta real. Trocar junto com `ASAAS_API_KEY` e `ASAAS_WEBHOOK_TOKEN` de produção |
| `ASAAS_BILLING_ENABLED` | `true` | Libera convites e emissão de cobrança |
| `ASAAS_OVERDUE_POLICY` | `pause_cancel_after_7_days` | Sem ela o aviso de atraso é recusado |
| `ASAAS_OVERDUE_AUTOCANCEL_ENABLED` | `true` | Cancela quem não paga e libera a cidade |
| `WHATSAPP_BILLING_TEMPLATES_ENABLED` | `true` | Envia "pagamento confirmado" e "assinatura cancelada" |
| `OWNER_ALERT_WHATSAPP` | seu número com DDD | Aviso de cada pedido autorizado |
| `ASAAS_NOTIFICACOES_CLIENTE` | `true`, se aceitar o custo | Avisos do Asaas ao assinante nas mensalidades seguintes |

Valores com `$` precisam de `is_literal: true` no Coolify.

## Depois de ligar

- `/api/internal/operations` (com o token do worker) mostra `pedidosAguardando` por cidade,
  quantos profissionais há na fila de cada uma e `pedidosSemFila`: pedidos em cidades sem
  ninguém para convidar. Esses só são atendidos se um profissional se cadastrar em 7 dias.
- `attentionRequired: true` pede conferência: mensagens em `REVIEW`, cobranças em `REVIEW`
  ou webhooks com falha.

## Limites conhecidos

- **Mensalidades seguintes.** O sistema envia só o link da primeira. Sem
  `ASAAS_NOTIFICACOES_CLIENTE`, o assinante que paga por Pix ou boleto não é lembrado e
  tende a atrasar. Um modelo próprio de aviso de fatura exigiria aprovação na Meta.
- **Retorno de quem cancelou.** Quem teve a assinatura ou a reserva cancelada não volta à
  fila sozinho: o registro financeiro anterior bloqueia nova emissão até conciliação manual.
- **Texto do modelo `novo_lead`.** Diz "agora há pouco". Pedidos de dias anteriores levam a
  data no resumo ("pedido feito em 03/12"); convém ajustar o texto do modelo na Meta.
- **Cidades sem fila.** O convite depende de haver profissional cadastrado na cidade do
  pedido. Sem cadastro, o pedido expira em 7 dias, e o cliente foi avisado disso.
- **Preço em texto.** "R$ 97" está escrito nas páginas e nos termos. Mudar
  `ASAAS_VALOR_ASSINATURA` sem mudar os textos cria divergência.
