# Experimentos com holdout (fase 12)

Flags de experimento de produto com **holdout de 10%**, para medir receita por pedido entre os braços sem
abrir mão de um grupo de controle estável.

## Como funciona

- Cada experimento é **registrado em código** (`EXPERIMENTOS` em `src/lib/experimentos.ts`) e começa
  **DESLIGADO**. Só o dono liga/desliga.
- O estado (on/off + `percentualHoldout`) vive na tabela `Experimento`. A **atribuição** é feita em código.
- **Atribuição determinística** por `hash(sujeito + chave)`, onde o sujeito costuma ser
  `professionalId|leadId`. Os primeiros `percentualHoldout`% (padrão **10%**) caem **sempre no controle**
  (holdout); o resto se divide entre as variantes. Como é determinístico, o mesmo sujeito vê sempre o mesmo
  braço e o holdout é **estável** entre execuções.
- **Desligado = comportamento atual idêntico**: todo mundo é controle e **não há exposição registrada**.
- **Ligado**: a exposição vira um `Evento` (`experimento_exposicao`, sem PII) com `experimento`,
  `variante` e `holdout`, para comparar receita por pedido em cada braço.

## Ligar/desligar (só o dono)

`POST /api/internal/operations` (token do worker):

```json
{ "acao": "ligar_experimento", "chave": "preco_por_porte", "percentualHoldout": 10 }
{ "acao": "desligar_experimento", "chave": "preco_por_porte" }
```

O `GET /api/internal/operations` lista o estado de cada experimento registrado.

## Experimentos registrados

### `preco_por_porte` — implementado, DESLIGADO

O preço do contato varia pelo **porte** do pedido:

| porte   | padrão | variável |
|---------|--------|----------|
| pequeno | R$ 20  | `PRECO_PORTE_PEQUENO_CENTAVOS` (2000) |
| médio   | R$ 30  | `PRECO_PORTE_MEDIO_CENTAVOS` (3000) |
| grande  | R$ 45  | `PRECO_PORTE_GRANDE_CENTAVOS` (4500) |

**Piso**: nenhum porte fica **abaixo de `PRECO_POR_CLIENTE_CENTAVOS`** (padrão R$ 20). O porte é derivado
do snapshot do cálculo (`Lead.resultado`): valor estimado ou área; sem sinal, "pequeno" (conservador, cai
no piso). O profissional **vê o preço antes do QUERO ESTE**, como hoje — a oferta mostra o valor que será
cobrado (o persistido na entrega).

Desligado ou no holdout: o preço é `PRECO_POR_CLIENTE_CENTAVOS` — **idêntico ao de hoje**.

### `ate_3_orcamentos` — SÓ registrado/documentado, SEM comportamento

Hipótese: oferecer o mesmo pedido a **até 3 profissionais**. **Não implementado** — ligar não muda nada
(a atribuição cai no controle). Exige **consentimento v3 no PLURAL** do cliente (o texto atual é singular:
"seu contato vai para UM profissional por vez"). Enquanto o consentimento plural não existir e não for
implementado, este experimento fica apenas registrado para planejamento.

## Variáveis de ambiente (todas com padrão seguro)

| variável | padrão | efeito |
|----------|--------|--------|
| `PRECO_PORTE_PEQUENO_CENTAVOS` | `2000` | preço do porte pequeno (nunca abaixo do piso). |
| `PRECO_PORTE_MEDIO_CENTAVOS`   | `3000` | preço do porte médio. |
| `PRECO_PORTE_GRANDE_CENTAVOS`  | `4500` | preço do porte grande. |

O piso é sempre `PRECO_POR_CLIENTE_CENTAVOS` (ver docs/MONETIZACAO.md / src/lib/proposta.ts).
