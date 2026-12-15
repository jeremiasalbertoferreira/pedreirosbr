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

`POST /api/internal/operations`:

```json
{ "acao": "ligar_experimento", "chave": "preco_por_porte", "percentualHoldout": 10 }
{ "acao": "desligar_experimento", "chave": "preco_por_porte" }
```

**Autorização**: quando `OWNER_OPERATIONS_TOKEN` está definido, ligar/desligar experimento exige o token do
DONO — o token do worker (`INTERNAL_JOB_TOKEN`), sozinho, **não** pode mexer na flag. Sem
`OWNER_OPERATIONS_TOKEN`, cai no token do worker (padrão seguro).

**Piso do holdout**: `percentualHoldout` só aceita valores entre **10 e 90**. Não é possível zerar o
holdout por aqui — os 10% de controle são a garantia desta fase. Omitir o campo usa 10%.

O `GET /api/internal/operations` lista o estado de cada experimento registrado.

## Experimentos registrados

### `preco_por_porte` — implementado, SEM EFEITO com `PRECO_POR_PORTE=on` (padrão da fase 19)

> **Fase 19:** desde 15/12/2026 o preço por tamanho da obra passou a valer para **TODOS** os contatos PAGO
> (sem holdout), controlado por `PRECO_POR_PORTE` (padrão `on`) — ver `docs/MONETIZACAO.md`. Com
> `PRECO_POR_PORTE=on`, este experimento fica **sem efeito**: `precoDoContato` precifica por porte direto e
> **não atribui braço nem registra exposição**. O experimento continua **registrado** (o endpoint de
> operações não quebra) e só volta a ter efeito com `PRECO_POR_PORTE=off` (quando o preço vira fixo e o
> experimento decide, como antes). Os padrões por porte mudaram na fase 19 (ver tabela).

O preço do contato varia pelo **porte** do pedido:

| porte   | padrão | variável |
|---------|--------|----------|
| pequeno | R$ 20  | `PRECO_PORTE_PEQUENO_CENTAVOS` (2000) |
| médio   | R$ 35  | `PRECO_PORTE_MEDIO_CENTAVOS` (3500) |
| grande  | R$ 50  | `PRECO_PORTE_GRANDE_CENTAVOS` (5000) |

**Piso**: nenhum porte fica **abaixo de `PRECO_POR_CLIENTE_CENTAVOS`** (que agora tem piso de R$ 20 na
própria config — ver src/lib/proposta.ts). O porte é derivado de um **sinal numérico que o SERVIDOR grava**
em `Lead.resultado` na criação do pedido (src/app/api/lead/route.ts): `valorMaxCentavos` (teto estimado da
faixa) e `areaM2` (área efetiva). São os únicos sinais numéricos persistidos — o resto de `resultado` é
texto (`summary`/`materials`). Sem sinal (pedido legado, calculadora de quantidade sem área, link /ir sem
cálculo), "pequeno" (conservador, cai no piso). O profissional **vê o preço antes do QUERO ESTE**, como
hoje — a oferta mostra o valor que será cobrado (o persistido na entrega).

Desligado ou no holdout: o preço é `PRECO_POR_CLIENTE_CENTAVOS` — **idêntico ao de hoje**.

A **exposição** (`experimento_exposicao`) é registrada quando a oferta **sai** ao profissional (outbox),
uma vez por entrega e com `deliveryId` — não na seleção —, para não contar ofertas retidas/canceladas
antes de ele ver o preço.

### `ate_3_orcamentos` — SÓ registrado/documentado, SEM comportamento

Hipótese: oferecer o mesmo pedido a **até 3 profissionais**. **Não implementado** — ligar não muda nada
(a atribuição cai no controle). Exige **consentimento v3 no PLURAL** do cliente (o texto atual é singular:
"seu contato vai para UM profissional por vez"). Enquanto o consentimento plural não existir e não for
implementado, este experimento fica apenas registrado para planejamento.

## Variáveis de ambiente (todas com padrão seguro)

| variável | padrão | efeito |
|----------|--------|--------|
| `PRECO_PORTE_PEQUENO_CENTAVOS` | `2000` | preço do porte pequeno (nunca abaixo do piso). |
| `PRECO_PORTE_MEDIO_CENTAVOS`   | `3500` | preço do porte médio. |
| `PRECO_PORTE_GRANDE_CENTAVOS`  | `5000` | preço do porte grande. |
| `PRECO_POR_PORTE`              | `on`   | fase 19: `on` aplica o preço por porte a todos os contatos PAGO; `off` volta ao preço fixo `PRECO_POR_CLIENTE_CENTAVOS` e reativa o experimento. |

O piso é sempre `PRECO_POR_CLIENTE_CENTAVOS` e há um teto de segurança por porte de **R$ 200** (um valor de
env acima disso cai no padrão). Ver docs/MONETIZACAO.md / src/lib/proposta.ts.
