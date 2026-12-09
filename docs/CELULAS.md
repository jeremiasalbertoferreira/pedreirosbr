# Células cidade × ofício, indexação e custo da obra por UF (fase 13)

A unidade viva do organismo passa a ser a **célula**: um par `(cidade, ofício)`. Cada célula tem um
**estado** recalculado 1×/dia pelo worker a partir de dados reais (tabela `Evento`), com **histórico** de
transições. A indexação das páginas de cidade deixa de usar listas manuais: quem decide é a função
**`indexavel(célula)`**. E nascem 27 páginas de **custo da obra por UF** com dado público do IBGE/SINAPI.

Sem PII em nenhum ponto: tudo é contagem/estado.

## 1. Coluna `oficio`

- `Professional.oficio`, `Evento.oficio` e `Celula.oficio` têm padrão `"pedreiro"` — taxonomia do ofício
  VERTICAL (= `OFICIO_SLUG` da instância). A célula conta por `Evento.oficio` (vertical).
- `Lead.oficio` ganhou `@default("pedreiro")` (migração segura `SET DEFAULT`, sem rewrite). **É taxonomia
  distinta**: guarda a ESPECIALIDADE do pedido (reboco, alvenaria…, id de `especialidades.ts`), não o
  vertical. A semântica de roteamento é preservada: o código grava `oficio` EXPLICITAMENTE (null = sem
  filtro de ofício), então o default só vale para inserts que omitam a coluna — o roteamento não muda. Por
  isso os eventos (`pedido_*`) NÃO recebem `Lead.oficio`: propagá-lo corromperia a célula do vertical.
- O ofício ativo da instância vem de `OFICIO_SLUG` (padrão `pedreiro`).

## 2. Célula e máquina de estados (`src/lib/celulas/`)

Tabelas: `Celula (territorySlug, oficio, estado, desde, motivo)` — uma linha por par, única por
`(territorySlug, oficio)` — e `CelulaEvento` (histórico imutável: `de → para`, com motivo).

Estados e transições (limiares no arquivo único `src/lib/celulas/config.ts`, lidos do ambiente):

- **FECHADA → DEMANDA**: ≥1 pedido consentido em 30 dias **ou** ≥20 cálculos locais na janela.
- **DEMANDA → IGNICAO**: ≥1 perfil publicado **ou** ≥3 profissionais ativos.
- **IGNICAO → LIQUIDA**: ≥3 ativos **e** atendimento ≥60% em 30 dias **com** ≥5 consentidos.
- **qualquer (não-FECHADA) → DORMENTE**: 45 dias sem pedido com ativos, **ou** 90 dias sem nenhuma atividade.

Uma célula **FECHADA** que fica quieta continua FECHADA (não "adormece") — só adormece quem já saiu de
FECHADA. De DORMENTE a célula volta a subir quando os sinais reaparecem. "Ativo" = profissional verificado,
com recebimento ligado e ≥1 ação em 30 dias (mesma definição do painel, fase 7).

O cálculo roda no worker (`/api/internal/jobs`) **1×/dia** (guardado por `SystemState celulas:lastRunAt`),
nunca na borda da requisição. O **painel do operador** (`/admin/painel`) ganhou a coluna **Estado**.

Variáveis (padrão = decisão do dono):

```
CELULA_DEMANDA_CONSENTIDOS=1        CELULA_DEMANDA_CONSENTIDOS_DIAS=30
CELULA_DEMANDA_CALCULOS=20          CELULA_DEMANDA_CALCULOS_DIAS=30
CELULA_IGNICAO_PERFIS=1             CELULA_IGNICAO_ATIVOS=3
CELULA_LIQUIDA_ATIVOS=3            CELULA_LIQUIDA_ATENDIMENTO_MIN=0.6
CELULA_LIQUIDA_CONSENTIDOS=5       CELULA_LIQUIDA_DIAS=30
CELULA_DORMENTE_SEM_PEDIDO_DIAS=45 CELULA_DORMENTE_SEM_NADA_DIAS=90
```

## 3. `indexavel(célula)` — UMA função decide a indexação

`src/lib/celulas/indexavel.ts` é **pura**: recebe os sinais medidos e devolve `true` se a célula cumpre
**≥3 de 5** critérios:

- (a) ≥1 perfil publicado do ofício na cidade;
- (b) ≥5 cálculos locais em 90 dias;
- (c) ≥1 pedido consentido em 90 dias;
- (d) conteúdo local próprio (preço de referência da UF via SINAPI + dado próprio da cidade — população IBGE);
- (e) cidade com população ≥100 mil (IBGE).

Cidade sem nenhum profissional e sem dado próprio não soma 3 → **noindex**. Como toda cidade da base tem
dado próprio (d) e preço de referência da UF, cidades grandes (≥100 mil) já somam 2 (d+e) e precisam de **um**
sinal real (a/b/c) para indexar — isto é deliberado (anti-doorway).

`src/lib/seo/indexacao.ts` é a **única** fonte de decisão usada por `/pedreiro-em/[cidade]` (noindex da
página) e por `sitemap.ts` (só lista células indexáveis). Decide em runtime (a página já é force-dynamic),
com **cache curto** (`INDEX_CACHE_TTL_MS`, padrão 60 s).

Overrides e disjuntor (precedência de cima para baixo):

1. `seo:noindex_forcado` (SystemState, **disjuntor do operador**) — tira cidades do índice ao vivo, sem
   redeploy, via `POST /api/internal/operations` ação `seo_noindex_forcado`, body `{ "cidades": ["slug", ...] }`
   (lista vazia limpa). Exige o token do dono quando `OWNER_OPERATIONS_TOKEN` está configurado. **Vence tudo**,
   inclusive o SEMPRE — é a remoção de emergência (spam/jurídico).
2. `SEO_INDEX_CIDADES_SEMPRE` (env) — slugs que **sempre** indexam. Use para cidades de lançamento.
3. `SEO_NOINDEX_CIDADES=lista` + `SEO_NOINDEX_CIDADES_LISTA` (env) — noindex forçado por env (override legado).
4. Caso contrário, decide `indexavel(célula)`.

O **sitemap é `force-dynamic`**: reflete em runtime a decisão (sinais + disjuntor) sem redeploy, com o
mesmo cache curto (`INDEX_CACHE_TTL_MS`) da página de cidade.

**Fail-safe**: o disjuntor falha FECHADO — em erro de banco usa o último valor bom conhecido; sem ele, o
override por env `SEO_NOINDEX_CIDADES=lista` (imune a banco) é o fallback oficial de emergência. A MEDIÇÃO
falha para a última decisão boa (ou mantém index na partida fria — nunca derruba páginas por falha
transitória). Em banco de lançamento/vazio (zero atividade), as cidades sem sinal ficam noindex por regra
(anti-doorway); use `SEO_INDEX_CIDADES_SEMPRE` para abrir as cidades de lançamento.

Critérios configuráveis:

```
INDEX_PERFIL_MIN=1  INDEX_CALCULOS=5  INDEX_CALCULOS_DIAS=90
INDEX_CONSENTIDOS=1 INDEX_CONSENTIDOS_DIAS=90  INDEX_POPULACAO_MIN=100000  INDEX_MINIMO_CRITERIOS=3
```

> O módulo legado `src/lib/seo/noindex-cidades.ts` continua existindo só como biblioteca (parser das listas
> de env) e segue coberto por testes; ele **não** decide mais a indexação das páginas/sitemap.

## 4. Páginas de custo da obra por UF — `/custo-da-obra/[uf]`

27 páginas (uma por UF) com o **custo médio do m² de construção** da UF (SINAPI/IBGE), o mês de referência e
o **link da fonte**, comparação com a média dos estados, links para as calculadoras e para as cidades
indexáveis da UF, e CTA de pedido. Texto honesto: é **referência de custo de construção (obra nova), não
orçamento** nem cotação de reforma. Indexáveis, no sitemap, com `schema.org` `Dataset` + `Article`.

### Dado SINAPI (`src/lib/data/sinapi.ts`, gerado)

Arquivo **gerado** por `scripts/gerar-sinapi.cjs` a partir do extrato local do IBGE/SIDRA (tabela 2296,
"Custo médio m² - moeda corrente", por UF, último mês disponível). Não editar à mão; rode o script quando o
IBGE publicar um mês novo:

```
node scripts/gerar-sinapi.cjs [caminho-do-json]   # padrão: /home/forja/esteira-pedreirosbr/dados/sinapi-custo-m2-uf.json
```

`SINAPI_MEDIA_UFS` é a **média simples** das 27 UFs (não o agregado nacional ponderado do IBGE) — usada só
como referência de comparação, e rotulada como tal nas páginas.
