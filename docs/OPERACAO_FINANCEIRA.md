# Renovação, atraso e conciliação

## Modelo novo (fase 3): cobrança avulsa por cliente e assinatura sem vaga

Desde 08/12/2026 o produto cobra por **contato de cliente** (cobrança avulsa Pix, só depois de
`QUERO ESTE`) ou por **assinatura mensal sem vaga** (`ASSINAR`). Conciliação específica:

- **Cobrança avulsa (contato de cliente).** Registro durável em `LeadDelivery` ANTES do POST ao Asaas
  (`cobrancaEstado`: `CRIANDO` → `EMITIDA`; `REVIEW` em timeout/ambiguidade, bloqueando novo POST).
  `externalReference` da cobrança é o id da `LeadDelivery`. Idempotente: repetir `QUERO ESTE` não gera
  segunda cobrança. Pagamento confirmado (`PAYMENT_RECEIVED`/`CONFIRMED`) entrega o telefone **uma vez**.
  Pagamento de oferta já vencida (pedido > 7 dias) ou de pedido já atendido por outro: **não entrega**,
  marca `cobrancaEstado=REVIEW` e avisa o operador (`alert:pagamento-revisao:*`) — **estorno é manual**
  (o sistema não faz reembolso automático). Oferta sem resposta, ou cobrança não paga, em 24 h: o worker
  cancela a cobrança (DELETE) e o pedido segue ao próximo apto.
- **Assinatura nova (sem vaga).** Reaproveita a máquina de `BillingSubscription` (registro durável,
  webhook, inadimplência, `CANCELAR ASSINATURA`), mas **sem `TerritorySeat`** e sem demanda mínima.
  Em dia = pagamento confirmado do ciclo atual e não cancelado (`status=assinante`). Inadimplente volta
  à regra por cliente. O cancelamento não libera cidade (não há vaga); só encerra a recorrência.
- As cobranças avulsas e a assinatura usam a **mesma conta Asaas compartilhada**: cobranças de outros
  sistemas (sem `LeadDelivery`/`BillingSubscription` correspondente) continuam ignoradas pelo webhook.

As regras de renovação/atraso abaixo valem para qualquer assinatura (nova ou a legada de vaga).

## Extras pagos do profissional (fase 19): destaque, prioridade e selo

Compras **opcionais** por Pix avulso pelo mesmo cliente Asaas (`externalReference` da cobrança = `extra:<id>`),
sem renovação automática. Registro durável em `ExtraCompra` ANTES do POST (`AGUARDANDO_CPF` → `EMITINDO` →
`AGUARDANDO_PAGAMENTO`; `REVIEW` em timeout/ambiguidade). O webhook só ativa com vínculo **estrito**
(paymentId, customer, valor, ambiente); senão `REVIEW`, sem ativar. **Nunca** libera telefone de cliente.

- **Destaque / Prioridade:** pagamento confirmado → `ATIVO` por `EXTRA_DURACAO_DIAS` (30). Comprar de novo um
  ativo **estende a partir do fim atual** (nova linha, não sobrepõe). Vencidos viram `EXPIRADO` no worker.
- **Selo "Identidade conferida":** pagamento confirmado → `AGUARDANDO_OPERADOR` (fila no painel
  `/admin/painel` e aviso ao operador). O operador confere a identidade **pela conversa** (o sistema não
  recebe nem guarda foto de documento) e decide por WhatsApp: `APROVAR SELO <código>` (selo no perfil) ou
  `RECUSAR SELO <código>`. Recusado → `REEMBOLSO_PENDENTE`: **o dono estorna manualmente** no Asaas (o
  sistema não faz reembolso automático). Estorno/chargeback de um extra pago (`PAYMENT_REFUNDED`) desativa a
  compra e registra.
- Cobrança de extra não paga em 24 h é cancelada (DELETE) pelo worker, como a cobrança por contato.
- O painel do operador mostra a **fila do selo**, os **extras ativos**, as **pendências** (`REEMBOLSO_PENDENTE`
  / `REVIEW`) e a **receita de extras do mês**. Eventos de negócio sem PII: `extra_oferecido`, `extra_emitido`,
  `extra_pago`, `extra_expirado`, `selo_aprovado`, `selo_recusado`.


## Oferta antiga (vaga por cidade) — desligada por padrão

O restante deste documento descreve a assinatura de **vaga por cidade** (modelo antigo). Desde 08/12/2026
ela está **travada em `false` no código**: `ofertaVagaCidadeHabilitada()` retorna sempre `false` e a variável
`OFERTA_VAGA_CIDADE_ENABLED` é **ignorada** (não religa por deploy). O fluxo remanescente existe apenas para
honrar assinaturas já existentes (webhook e `CANCELAR ASSINATURA` compartilhados); a assinatura mensal de
R$ 97 **sem vaga** (modelo novo) segue valendo.

Regra confirmada pelo responsável em 09/09/2026: pausar pedidos quando o Asaas informar atraso, manter a vaga por sete dias completos a partir do primeiro aviso processado e solicitar cancelamento se ainda estiver inadimplente. Não liberar a cidade antes de SUBSCRIPTION_DELETED autenticado. Duplicatas não prorrogam o prazo.

## Controles

- Migration aditiva `0007_billing_payment_cycles`: histórico por fatura e referência ao ciclo atual, sem importar registros de sandbox. Antes de publicar, fazer backup e testar restauração. Contratos legados sem histórico exigem conciliação antes de trocar fatura/ciclo.
- `ASAAS_OVERDUE_POLICY=pause_cancel_after_7_days` define a política. Ausência impede processamento de atraso (503 e registro FAILED), não ativa uma política silenciosamente.
- `ASAAS_OVERDUE_AUTOCANCEL_ENABLED` ausente/false impede DELETE automático; ativar somente depois da homologação. Não depende da trava de novas cobranças, pois contratos existentes precisam poder ser encerrados.
- `ASAAS_BILLING_ENABLED` e `WHATSAPP_BILLING_TEMPLATES_ENABLED` continuam independentes. Implantação não equivale à ativação comercial.
- Acrescentar somente `PAYMENT_OVERDUE` aos eventos do webhook **Pedreirosbr** depois de publicar. Não modificar o webhook Clina ou a configuração global da conta real compartilhada.
- Pagamento de fatura antiga nunca substitui ciclo mais recente. Estorno/exclusão são terminais por fatura; vencimento alterado e duas faturas no mesmo ciclo exigem revisão. Não é um sistema de apuração integral de dívida: pagamento do ciclo atual não apaga dívidas antigas.
- Antes de DELETE automático, conferir fatura remota OVERDUE e vínculo de cliente/assinatura/vencimento, conferir assinatura remota e revalidar estado local. Persistir PROCESSING antes de chamadas. Timeout, resultado incerto ou estado divergente fica REVIEW, sem repetição automática.
- Uma corrida entre o pagamento no provedor e DELETE não pode ser eliminada com transação local; precisa de conciliação humana. Não usar estas verificações como promessa de atomicidade com o Asaas.

## Consulta operacional

`GET /api/internal/operations`, autenticado com o token interno no cabeçalho Authorization. Nunca colocar o token na URL, no Git ou em mensagens. Resposta `no-store`, sem CPF, telefone, texto de mensagens ou credenciais. Retorna até 50 itens por seção e avisa quando pode haver mais.

Mostra mensagens REVIEW/SENDING antigas, assinaturas REVIEW/CREATING antigas, cancelamentos ambíguos/sem confirmação, atrasos e receipts FAILED/PROCESSING antigos. Não executa reenvios, cobranças ou cancelamentos. A consulta não é um monitor com alertas externos nem uma interface completa de atendimento.

## Procedimento de conciliação

1. Identificar o registro pelo ID no diagnóstico e conferir conta, ambiente, cliente, assinatura e fatura correspondentes no Asaas. Não consultar ou modificar dados de outra integração.
2. Consultar os logs do webhook específico no Asaas em falhas de entrega. Um receipt FAILED pode ser retomado pelo mesmo evento depois de resolver a causa; DONE nunca é reexecutado.
3. Para REVIEW/PROCESSING/SUBMITTED, estabelecer se a operação externa ocorreu. Não apagar registros para destravar nem repetir POST/DELETE de resultado desconhecido. Guardar evidência e obter revisão antes de qualquer correção manual.
4. Pagamento já recebido, estorno, mudança de vencimento ou quitação concorrente ao cancelamento exigem atendimento. Este sistema não faz reembolso automático.
5. Para mensagens, diferenciar SENT de DELIVERED. Timeout não comprova falha de envio. Não mudar REVIEW para PENDING sem reconciliar o ID/resultado externo.

## Evidência e limites

Testes locais usam PostgreSQL descartável e HTTP simulado, sem mensagens reais ou movimentação financeira. Cobrem múltiplos ciclos, evento tardio, atraso, prazo, concorrência, pagamento durante verificação, timeout e retomada de receipt. A versão precisa de homologação de entrega e da nova jornada de atraso no sandbox antes da liberação comercial.

Referências: [eventos de cobranças](https://docs.asaas.com/docs/webhook-para-cobrancas), [consulta de cobrança](https://docs.asaas.com/reference/recuperar-uma-unica-cobranca) e [remoção de assinatura](https://docs.asaas.com/reference/remover-assinatura).
