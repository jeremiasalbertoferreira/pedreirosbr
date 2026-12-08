# Ledger de créditos (fase 12)

O PedreirosBR tem **um** ledger de créditos EXTRAS por profissional: a tabela `CreditoMovimento`.
O **saldo** é a soma dos `delta`. Nenhuma linha é editada depois de criada (log imutável).

## O que NÃO muda

Os **N clientes grátis iniciais** (`PEDIDOS_GRATIS_LIMITE`, padrão 10) **continuam** sendo o contador
DERIVADO de `LeadDelivery` (entregas `GRATIS`/`ENTREGUE`), contado por profissional. O ledger **não**
conta, migra nem altera esses grátis — ele cuida só dos créditos EXTRAS.

## Ordem de uso numa entrega

Em `comprometerEntrega` (src/lib/modelo-novo.ts), para cada contato distribuído a um profissional:

1. **grátis iniciais** (enquanto `reservados < PEDIDOS_GRATIS_LIMITE`) — entrega `GRATIS`;
2. **crédito extra do ledger** (saldo > 0) — entrega `CREDITO`, **telefone entregue, SEM cobrança**,
   **independe de a cobrança estar ligada**;
3. **oferta paga** (`PAGO`) — só com a cobrança ligada e depois dos grátis confirmados.

A **assinatura** mantém precedência: um assinante em dia recebe tudo pela assinatura e **não gasta
crédito** (a assinatura só é liberada depois de esgotar os grátis, então na prática ela vem antes de
qualquer crédito existir).

O consumo é **atômico e idempotente**: acontece dentro da transação de `comprometerEntrega`, que
serializa as decisões do profissional com `SELECT ... FOR UPDATE`. Duas entregas concorrentes **nunca**
gastam o mesmo crédito, o saldo **nunca fica negativo**, e o índice único `deliveryId` garante no máximo
**um** consumo por entrega.

## Tipos de movimento

| tipo              | delta | quando |
|-------------------|-------|--------|
| `GRATIS_INICIAL`  | +N    | reservado para o futuro (hoje os grátis iniciais seguem derivados; nada grava este tipo). |
| `INDICACAO`       | +`INDICACAO_CREDITOS` | o indicado PUBLICA o perfil. |
| `CREDITO_72H`     | +1    | contato PAGO sem resposta do cliente (72 h–7 d). |
| `AJUSTE_OPERADOR` | ±N    | ajuste manual do operador, com motivo. |
| `CONSUMO`         | −1    | uma entrega gastou um crédito (`deliveryId` único). |

## Indicação

- O pedreiro indica outro pelo link `/para-pedreiros?indicado_por=<slug>` (slug do perfil público de
  quem indica) **ou** pelo comando `INDICADO POR <slug>` no WhatsApp, **antes de publicar o perfil**.
- O vínculo é gravado **uma vez** em `Professional.indicadoPorProfessionalId` (só na criação do cadastro
  ou pelo comando; nunca sobrescreve, nunca depois de publicado).
- Quando o **indicado publica** o perfil (`PUBLICAR PERFIL`), quem indicou ganha `INDICACAO_CREDITOS`
  (padrão **2**), **uma vez por indicado** (idempotente pela chave `ind:<indicadoId>`).
- **Auto-indicação bloqueada**: mesmo cadastro, mesmo telefone ou mesmo CPF entre indicador e indicado
  não gera crédito.

## Crédito "cliente não respondeu" (72 h)

- Comando `CLIENTE NAO RESPONDEU` no WhatsApp.
- Vale **só** para um contato **PAGO** entregue (`LeadDelivery` `PAGO`/`ENTREGUE`), **entre 72 h e 7 dias**
  depois da entrega.
- **Não estorna o Pix** — é um **crédito** (+1) para o próximo contato.
- No máximo `CREDITO_72H_MAX_30D` (padrão **1**) por 30 dias por pedreiro; uma vez por entrega
  (chave `c72:<deliveryId>`).
- Flag `CREDITO_72H_ENABLED` (padrão **true**). Desligada, o comando responde que está indisponível.

## Ajuste do operador

`POST /api/internal/operations` (token do worker):

```json
{ "acao": "ajuste_credito", "professionalId": "<id>", "delta": 2, "motivo": "cortesia de suporte" }
```

Nunca deixa o saldo negativo: um débito maior que o saldo é limitado ao saldo disponível.

## MEUS PEDIDOS

Mostra os grátis restantes **e** o saldo de créditos (quando > 0). `MEUS CREDITOS` é um apelido de
`MEUS PEDIDOS`.

## Variáveis de ambiente (todas com padrão seguro)

| variável | padrão | efeito |
|----------|--------|--------|
| `INDICACAO_CREDITOS`   | `2`    | créditos que quem indica ganha quando o indicado publica. |
| `CREDITO_72H_ENABLED`  | `true` | liga/desliga o crédito automático "cliente não respondeu". |
| `CREDITO_72H_MAX_30D`  | `1`    | máximo de créditos 72 h por pedreiro em 30 dias. |
