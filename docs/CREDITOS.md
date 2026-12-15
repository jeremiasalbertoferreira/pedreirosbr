# Ledger de créditos (fase 12)

O PedreirosBR tem **um** ledger de créditos EXTRAS por profissional: a tabela `CreditoMovimento`.
O **saldo** é a soma dos `delta`. Nenhuma linha é editada depois de criada (log imutável).

## O que NÃO muda

Os **N clientes grátis iniciais** (`PEDIDOS_GRATIS_LIMITE`, padrão 10) **continuam** sendo o contador
DERIVADO de `LeadDelivery` (entregas `GRATIS`/`ENTREGUE`), contado por profissional. O ledger **não**
conta, migra nem altera esses grátis — ele cuida só dos créditos EXTRAS.

O **preço por tamanho da obra** (fase 19, ver docs/MONETIZACAO.md) **não afeta** o crédito: **1 crédito = 1
cliente de qualquer porte** (entrega `CREDITO`, telefone sem cobrança), e o **assinante** em dia recebe
qualquer porte sem pagar por contato. O porte só muda o valor de um contato `PAGO`.

## Ordem de uso numa entrega

Em `comprometerEntrega` (src/lib/modelo-novo.ts), para cada contato distribuído a um profissional, na
ordem da fase (`grátis → crédito → assinatura → pago`), com `PROPRIO` (link /ir) fora do medidor:

1. **grátis iniciais** (enquanto `reservados < PEDIDOS_GRATIS_LIMITE`) — entrega `GRATIS`;
2. **crédito extra do ledger** (saldo > 0) — entrega `CREDITO`, **telefone entregue, SEM cobrança**,
   **independe de a cobrança estar ligada**;
3. **assinatura** (assinante em dia) — entrega `ASSINATURA`;
4. **oferta paga** (`PAGO`) — só com a cobrança ligada e depois dos grátis confirmados.

Um **grátis em andamento** (reservado mas ainda não confirmado) não vira crédito/assinatura/pago: aguarda
a confirmação do grátis, para o contato cair no grátis se o envio em voo falhar. Na prática a assinatura
só é liberada depois de esgotar os grátis, então o passo 3 raramente convive com saldo de crédito; quando
convive, o crédito (passo 2) é consumido antes — é a ordem literal da fase.

O consumo é **atômico e idempotente**: acontece dentro da transação de `comprometerEntrega`, que
serializa as decisões do profissional com `SELECT ... FOR UPDATE`. Duas entregas concorrentes **nunca**
gastam o mesmo crédito, o saldo **nunca fica negativo**, e o índice único `deliveryId` garante no máximo
**um** consumo por entrega.

### Estorno (crédito devolvido)

Se uma entrega `CREDITO` **não se concretizar** (profissional ficou inapto antes do envio, falha
definitiva 4xx, callback `failed` da Meta, ou expiração dos 7 dias), o crédito é **devolvido** com um
movimento `ESTORNO` idempotente (chave `estorno:<deliveryId>`), na mesma transação que encerra a entrega —
o consumo não fica órfão e o pedido volta à fila.

## Tipos de movimento

| tipo              | delta | quando |
|-------------------|-------|--------|
| `GRATIS_INICIAL`  | +N    | reservado para o futuro (hoje os grátis iniciais seguem derivados; nada grava este tipo). |
| `INDICACAO`       | +`INDICACAO_CREDITOS` | o indicado PUBLICA o perfil. |
| `CREDITO_72H`     | +1    | contato PAGO sem resposta do cliente (72 h–7 d). |
| `AJUSTE_OPERADOR` | ±N    | ajuste manual do operador, com motivo. |
| `CONSUMO`         | −1    | uma entrega gastou um crédito (`deliveryId` único). |
| `ESTORNO`         | ±N    | devolução de um `CONSUMO` cujo contato não chegou, ou estorno de indicação indevida. |

## Indicação

- O pedreiro indica outro pelo link `/para-pedreiros?indicado_por=<slug>` (slug do perfil público de
  quem indica) **ou** pelo comando `INDICADO POR <slug>` no WhatsApp, **antes de publicar o perfil**.
- O vínculo é gravado **uma vez** em `Professional.indicadoPorProfessionalId` (só na criação do cadastro
  ou pelo comando; nunca sobrescreve, nunca depois de publicado).
- Quando o **indicado publica** o perfil (`PUBLICAR PERFIL`), quem indicou ganha `INDICACAO_CREDITOS`
  (padrão **2**), **uma vez por indicado** (idempotente pela chave `ind:<indicadoId>`).
- **Auto-indicação bloqueada**: mesmo cadastro, mesmo telefone ou mesmo CPF entre indicador e indicado
  não gera crédito. O telefone é sempre comparado na concessão. Como o CPF pode só aparecer depois (ao
  pagar um contato), há uma **reconciliação por CPF** (`reconciliarIndicacaoPorCpf`) quando o documento
  passa a ser conhecido: se indicador e indicado forem a mesma pessoa pelo CPF, o crédito de indicação é
  **estornado** (idempotente, chave `estorno-ind:<indicadoId>`), sem expor o documento.
- A concessão roda em **toda** publicação bem-sucedida e é idempotente (chave `ind:<indicadoId>`): se
  falhar numa publicação, um novo `PUBLICAR PERFIL` a recupera, sem duplicar.

## Crédito "cliente não respondeu" (72 h)

- Comando `CLIENTE NAO RESPONDEU` no WhatsApp.
- Vale **só** para um contato **PAGO** entregue (`LeadDelivery` `PAGO`/`ENTREGUE`), **entre 72 h e 7 dias**
  depois da entrega.
- **Não estorna o Pix** — é um **crédito** (+1) para o próximo contato.
- No máximo `CREDITO_72H_MAX_30D` (padrão **1**) por 30 dias por pedreiro; uma vez por entrega
  (chave `c72:<deliveryId>`).
- Flag `CREDITO_72H_ENABLED` (padrão **true**). Desligada, o comando responde que está indisponível.

## Ajuste do operador

`POST /api/internal/operations`:

```json
{ "acao": "ajuste_credito", "professionalId": "<id>", "delta": 2, "motivo": "cortesia de suporte" }
```

Nunca deixa o saldo negativo: um débito maior que o saldo é limitado ao saldo disponível. **Autorização:**
quando `OWNER_OPERATIONS_TOKEN` está definido, esta ação (e o toggle de experimento) exige o token do DONO
— o token do worker (`INTERNAL_JOB_TOKEN`), sozinho, não a autoriza. Sem `OWNER_OPERATIONS_TOKEN` definido,
cai no token do worker (padrão seguro, comportamento anterior).

## MEUS PEDIDOS

Mostra os grátis restantes **e** o saldo de créditos (quando > 0). `MEUS CREDITOS` é um apelido de
`MEUS PEDIDOS`.

## Variáveis de ambiente (todas com padrão seguro)

| variável | padrão | efeito |
|----------|--------|--------|
| `INDICACAO_CREDITOS`   | `2`    | créditos que quem indica ganha quando o indicado publica. |
| `CREDITO_72H_ENABLED`  | `true` | liga/desliga o crédito automático "cliente não respondeu". |
| `CREDITO_72H_MAX_30D`  | `1`    | máximo de créditos 72 h por pedreiro em 30 dias. |
