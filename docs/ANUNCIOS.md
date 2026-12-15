# PedreirosBR — Vitrine de anúncios autoatendida (fase 20)

Este documento descreve o que foi implementado na fase 20 (núcleo da vitrine de anúncios), as variáveis de
ambiente, como ligar, como moderar, como devolver saldo e SQL de leitura. A pesquisa/especificação de produto
original está no fim, na seção **ESPECIFICAÇÃO**.

Código: `src/lib/anuncios/*` (lógica reutilizável, sem regra de negócio nas rotas, para a API/MCP da próxima
fase reaproveitar), `src/app/anuncie/*` (páginas e fluxos), `src/app/api/anuncios/*` e `src/app/a/c/[token]`
(servidor de anúncios, impressão, clique, logo), `src/components/AnuncioNativo.tsx` + `PecaAnuncio.tsx`.

## Princípios (invariantes)
1. **Desligado por padrão.** Sem `ADS_HABILITADO=true` nenhuma peça é servida (o servidor lê a env a cada
   requisição, rota dinâmica `no-store`); `/anuncie` continua existindo e explica o produto. Sem
   `ADS_COBRANCA_HABILITADA=true` (e o disjuntor/`cobrancaAutomaticaHabilitada()`) nenhuma recarga é emitida.
2. **Anúncio nunca altera** a escolha/ordem de profissionais, o roteamento, a distribuição de pedidos, os
   preços ao pedreiro, as calculadoras, os textos editoriais ou os perfis. Nenhum módulo de anúncios é
   importado por `roteamento.ts`/`distribuicao.ts`/`pedidos.ts` (teste estático em `tests/anuncios.test.cjs`).
3. **Sem dado pessoal ao anunciante.** O servidor recebe só posição, cidade (slug), serviço (slug) e faixa de
   porte. O anunciante vê apenas agregados (impressões, cliques, contatos por dia, posição e cidade).
4. O **Destaque** pago do profissional (fase 19) é outro produto; o anúncio de empresa nunca aparece dentro da
   lista de profissionais nem com aparência de perfil.
5. **Identificação publicitária** (CDC art. 36 / CONAR art. 28): toda peça mostra "Patrocinado" (fonte ≥ 12 px),
   "Anúncio de <anunciante>" e o link "Por que este anúncio?" para `/anuncie/transparencia`, em caixa distinta,
   com links `rel="sponsored noopener noreferrer"` e `target=_blank`.

## Posições
`materiais` (depois do resultado das calculadoras de serviço e de quantidade, com faixa de porte a partir do
total estimado: pequeno < R$ 5 mil, médio R$ 5–30 mil, grande > R$ 30 mil), `cidade` (`/pedreiro-em/[cidade]`,
abaixo da calculadora), `servico` (`/calculadoras/[slug]`, "Oferecido por" — patrocínio de categoria ou CPC),
`pedido_confirmado` (tela de sucesso do pedido, abaixo da confirmação e da lista de materiais; só cidade+serviço).

## Produtos
- **Patrocínio local** (`PATROCINIO_LOCAL`): por cidade, até `ADS_PATROCINIO_LOCAL_MAX` por cidade, rodízio
  uniforme; preço `ADS_PRECO_CIDADE_CENTAVOS` (capital: `ADS_PRECO_CAPITAL_CENTAVOS`). Prioridade sobre CPC.
- **Patrocínio de categoria** (`PATROCINIO_CATEGORIA`): 1 por serviço, Brasil todo; `ADS_PRECO_CATEGORIA_CENTAVOS`.
  Prioridade máxima na posição `servico`.
- **CPC** (`CPC`): leilão de segundo preço por posição; score = lance × CTR suavizado `(cliques+1)/(impressões+100)`;
  preço = `min(lance, ceil(score_2 / CTR_vencedor) + 1)`, piso `ADS_CPC_MIN_CENTAVOS`.
- **Recarga pré-paga** (Pix via Asaas): `ADS_RECARGA_MIN_CENTAVOS`..`ADS_RECARGA_MAX_CENTAVOS`. Saldo não expira;
  devolução do não usado a pedido (manual, operador). NFS-e por recarga paga (origem `RECARGA_ANUNCIO`).

Patrocínio debita o mês do saldo na ativação e a cada 30 dias (renovação no worker), idempotente por período.
Encerrar patrocínio não devolve o mês corrente.

## Variáveis de ambiente (`src/lib/anuncios/config.ts`)
| Env | Padrão | Efeito |
|---|---|---|
| `ADS_HABILITADO` | `false` | Liga o servidor de anúncios e o autoatendimento em `/anuncie`. Desligado → 204 e `/anuncie` fica como a fase 18. |
| `ADS_COBRANCA_HABILITADA` | `false` | Libera a emissão de recargas Pix. Também exige o disjuntor desligado e `ASAAS_BILLING_ENABLED=true`. |
| `ADS_SEGREDO` | (vazio) | Segredo HMAC dos tokens de clique/impressão e do hash de visitante. Vazio → deriva de `RETENCAO_PSEUDONIMO_SEGREDO` (rótulo "anuncios"). Sem nenhum dos dois → não serve. |
| `ADS_CPC_MIN_CENTAVOS` | `50` | Lance mínimo do CPC (piso do preço do leilão). |
| `ADS_ORCAMENTO_DIARIO_MIN_CENTAVOS` | `500` | Orçamento diário mínimo do CPC. |
| `ADS_RECARGA_MIN_CENTAVOS` | `5000` | Recarga mínima. |
| `ADS_RECARGA_MAX_CENTAVOS` | `500000` | Recarga máxima. |
| `ADS_PRECO_CIDADE_CENTAVOS` | `3900` | Patrocínio local/mês (cidade não capital). |
| `ADS_PRECO_CAPITAL_CENTAVOS` | `7900` | Patrocínio local/mês (capital). |
| `ADS_PRECO_CATEGORIA_CENTAVOS` | `29000` | Patrocínio de categoria/mês. |
| `ADS_PATROCINIO_LOCAL_MAX` | `3` | Patrocinadores locais ativos por cidade. |
| `ADS_CLIQUES_COBRADOS_MAX_VISITANTE_DIA` | `3` | Teto diário de cliques cobrados por visitante (HMAC). |
| `ADS_CONSULTA_CNPJ` | `false` | `brasilapi` liga a consulta pública de CNPJ no cadastro (recusa situação ≠ ATIVA; falha de rede → segue e marca para revisão). |

`ASAAS_ENV`, `ASAAS_API_KEY`, `ASAAS_BILLING_ENABLED`, `ASAAS_WEBHOOK_TOKEN`, `RETENCAO_PSEUDONIMO_SEGREDO`,
`OWNER_ALERT_WHATSAPP`, `WHATSAPP_PUBLIC_NUMBER` seguem as fases anteriores (nenhuma chave/conta nova do Asaas).

## Como ligar (passo a passo)
1. Defina `ADS_SEGREDO` (ou garanta `RETENCAO_PSEUDONIMO_SEGREDO`).
2. `ADS_HABILITADO=true` → o servidor passa a entregar peças e `/anuncie` vira autoatendimento.
3. Para cobrança de recarga: `ADS_COBRANCA_HABILITADA=true` **e** `ASAAS_BILLING_ENABLED=true` e o disjuntor
   desligado. O webhook do Asaas já trata o ramo `anuncio:` (vínculo exato; idempotente).
4. Ajuste preços/limites por env se quiser sair do preço de fundador.

## Como moderar (operador)
- No painel (`/admin/painel`, seção **Anúncios**): fila de criativos `EM_ANALISE` com prévia (texto/logo) e os
  botões **Aprovar**/**Reprovar** (POST autenticado pela sessão do painel + conferência de origem).
- Moderação automática (`src/lib/anuncios/politica.ts`): categoria, tamanho, palavras proibidas, superlativo,
  CAIXA ALTA, telefone/e-mail/URL no texto, destino (https sem encurtador/IP/porta/bloqueio; wa.me/55). Texto
  limpo sem logo → `APROVADO`; com logo ou alerta leve → `EM_ANALISE`; violação → `REPROVADO`. Reprovado nunca serve.
- Suspender anunciante (pausa todas as campanhas), reativar, ajustar/devolver saldo: via rota
  `/admin/painel/anuncios` usando o **código público** do anunciante.

## Como devolver saldo (manual)
O saldo não usado é devolvido a pedido. O operador lança um `ESTORNO` negativo (livro-razão) com motivo:
`ajustarSaldoManual(anuncianteId, -centavos, "Devolução de saldo", true)` (ação `devolver` em
`/admin/painel/anuncios`) e devolve o valor por fora (Pix/transferência). O saldo nunca fica negativo.

## SQL de leitura (sem PII)
```sql
-- Saldo real (soma do livro-razão) por anunciante
SELECT a.codigo, COALESCE(SUM(l."valorCentavos"),0) AS saldo_centavos
FROM "Anunciante" a LEFT JOIN "AnuncioLancamento" l ON l."anuncianteId" = a.id
GROUP BY a.codigo;

-- Receita do mês (débitos de clique + mensal)
SELECT SUM(ABS("valorCentavos")) FROM "AnuncioLancamento"
WHERE tipo IN ('DEBITO_CLIQUE','DEBITO_MENSAL') AND "createdAt" >= date_trunc('month', now());

-- Desempenho por campanha nos últimos 30 dias
SELECT c.codigo, c.tipo, SUM(m.impressoes) imp, SUM(m.cliques) cli, SUM(m.contatos) cont, SUM(m."gastoCentavos") gasto
FROM "AnuncioMetricaDia" m JOIN "AnuncioCampanha" c ON c.id = m."campanhaId"
WHERE m.dia >= to_char(now() - interval '30 days','YYYY-MM-DD')
GROUP BY c.codigo, c.tipo ORDER BY gasto DESC;

-- Recargas em revisão (conferir no Asaas; nunca credita sem vínculo exato)
SELECT a.codigo, r."valorCentavos", r."criadaEm" FROM "AnuncioRecarga" r
JOIN "Anunciante" a ON a.id = r."anuncianteId" WHERE r.estado = 'REVISAO';
```

## Migração
Aditiva: tabelas `Anunciante`, `AnuncianteSessao`, `AnuncioCriativo`, `AnuncioCampanha`, `AnuncioRecarga`,
`AnuncioLancamento`, `AnuncioEvento`, `AnuncioMetricaDia`. `NotaFiscal.professionalId` passou a ser **NULO**
(DROP NOT NULL) e ganhou `anuncianteId` (nulo) para a origem `RECARGA_ANUNCIO` — as notas antigas seguem com
`professionalId`. Índice único `(tipo, referencia)` em `AnuncioLancamento` garante idempotência de crédito/débito.

## Fora de escopo (próximas fases)
API pública, chaves de API e servidor MCP; CPM; lead form; Pix Automático (mandato); consulta CNPJ obrigatória;
OAuth 2.1. A lógica já vive em `src/lib/anuncios/` para a API/MCP reaproveitar.

---

# ESPECIFICAÇÃO (pesquisa de produto)

Veja o prompt da fase para a pesquisa completa (como os grandes fazem, comércio por agentes, regra brasileira de
identificação, inventário de posições, segmentação, produtos e preços, cadastro só-CNPJ, moderação, cobrança
pré-paga, painel, medição/fraude, API/MCP e intermediação por agentes — fases B/C/D). O núcleo (fase Anúncios 1)
entregue aqui: modelos e migração aditiva; `/anuncie`, cadastro CNPJ, login por WhatsApp; painel do anunciante;
campanhas CPC + patrocínio local + categoria; moderação automática + fila no painel do operador; recarga Pix +
webhook estrito + livro-razão + NFS-e pendente; servidor nas 4 posições com "Patrocinado"; medição, fraude e
renovação mensal no worker; termos e transparência. Tudo atrás de `ADS_HABILITADO`.
