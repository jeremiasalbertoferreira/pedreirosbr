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
| `ADS_HABILITADO` | `false` | Liga o servidor de anúncios e o autoatendimento em `/anuncie`. Desligado → 204 e `/anuncie` fica como a fase 18. Aceita `demanda`: fica desligado até haver cidades suficientes com demanda real e então liga sozinho (seção "Ligar pela demanda"). |
| `ADS_DEMANDA_CIDADES_MIN` | `10` | Só no modo `demanda`: cidades com demanda real (célula em DEMANDA, IGNICAO ou LIQUIDA) para a vitrine ligar. Faixa 1–5000. |
| `ADS_ESPACO_VAZIO_HABILITADO` | `false` | Posição `cidade` sem anunciante mostra o aviso da casa "Sua loja aqui", só em cidade com demanda real. |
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

## Ligar pela demanda (`ADS_HABILITADO=demanda`)

Em vez de escolher o dia, deixe o site decidir. Com `ADS_HABILITADO=demanda`:

- A vitrine nasce **desligada** (mesmo comportamento de `false`).
- A cada execução do worker, o site conta as cidades cuja célula (docs/CELULAS.md) está em `DEMANDA`,
  `IGNICAO` ou `LIQUIDA` — pelo menos um pedido autorizado em 30 dias ou o mínimo de cálculos locais.
  `FECHADA` e `DORMENTE` não contam.
- Quando a contagem chega a `ADS_DEMANDA_CIDADES_MIN`, a vitrine **liga**: `/anuncie` vira autoatendimento
  e as peças aprovadas passam a ser servidas. A decisão é gravada em `SystemState` (`anuncios:ativacao`),
  com a data e a contagem, e o dono recebe um e-mail (se o alerta por e-mail estiver configurado).
- **Ligou, fica ligada.** Se a demanda cair depois, a vitrine não desliga sozinha: um anunciante que pagou
  não pode ter a peça escondida porque a contagem oscilou.
- **Para desligar:** `ADS_HABILITADO=false`. A variável sempre vence a decisão gravada. Voltar a `demanda`
  depois religa na hora, porque a decisão continua gravada.
- A recarga por Pix continua atrás de `ADS_COBRANCA_HABILITADA`, `ASAAS_BILLING_ENABLED` e do disjuntor. A
  API v1 e o MCP continuam atrás de `ADS_API_HABILITADA`. Nada disso liga sozinho.
- Depois de um restart, a vitrine fica fechada por até um minuto, até o worker recarregar a decisão.

`/api/internal/operations` mostra em `anuncios` o modo, se está ligada, quantas cidades têm demanda agora e
o mínimo configurado — dá para ver a distância até ligar.

### Espaço vazio que se anuncia (`ADS_ESPACO_VAZIO_HABILITADO=true`)

Sem anunciante, a posição `cidade` (página `/pedreiro-em/<cidade>`, abaixo da calculadora) ficava em branco,
e nenhum lojista ficava sabendo que o espaço existe. Com a flag ligada, e **só em cidade com demanda real**,
o espaço mostra um aviso do próprio site: "Sua loja aqui, em <cidade>", com link para `/anuncie`.

- Não é publicidade de terceiro: leva o rótulo "Espaço para anunciante · aviso do PedreirosBR", borda
  tracejada, sem "Patrocinado" e sem `rel="sponsored"`.
- Não tem token: não conta impressão, não cobra clique, não entra em relatório.
- Nunca aparece no lugar de uma peça paga, nem com a vitrine desligada, nem nas outras posições.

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

## Fora de escopo (fase 20)
CPM; lead form; Pix Automático (mandato); consulta CNPJ obrigatória; OAuth 2.1. A API pública, as chaves de API
e o servidor MCP foram entregues na fase 21 (abaixo).

---

# Fase 21 — API pública v1, OpenAPI e servidor MCP do anunciante (para agentes de IA)

A empresa (ou o agente de IA dela) cria e administra campanhas por conta própria, com as **mesmas regras,
moderação, preços, mínimos, segmentação, saldo, limites e teto** do painel humano. Toda a regra vive em
`src/lib/anuncios/*` e é reaproveitada pela API REST e pelo MCP (as rotas são cascas finas).

Código: `src/lib/anuncios/chaves.ts` (chaves/auth), `teto.ts` (compromisso diário), `propostas.ts`
(propor-e-confirmar), `api.ts` (funções de serviço compartilhadas), `api-http.ts` (casca HTTP: flags, auth,
limite, idempotência, erro estável), `erros.ts`, `openapi.ts`, `mcp.ts`; rotas em `src/app/api/v1/*` e
`src/app/mcp/anunciantes`. Teste: `tests/anuncios-api.test.cjs`.

## Invariantes (fase 21)
1. **Desligado por padrão.** Sem `ADS_HABILITADO=true` **e** `ADS_API_HABILITADA=true`, a API e o MCP respondem
   `404 {erro:{codigo:"desligado"}}` e nada muda. `GET /api/v1/openapi.json` também fica 404.
2. **Mesmas regras do painel.** Cada rota chama a mesma função de serviço (moderação, preços do config, mínimos,
   segmentação, saldo nunca negativo, flags de cobrança e disjuntor). Nenhuma rota pula verificação do painel.
3. **Sem dado pessoal.** A API só devolve o que é do anunciante (nome de exibição, categoria, **CNPJ mascarado**),
   nunca dado de cliente/pedreiro/pedido, e **nunca o segredo da chave** depois de criada (só o hash fica no banco).
4. **Agente não gasta sem limite.** Cada chave tem `tetoGastoDiarioCentavos`. Ativar/retomar campanha ou subir
   orçamento que faça o **compromisso diário estimado** passar do teto → resposta `confirmacaoNecessaria` com uma
   `proposta` e `painelUrl`, **sem aplicar** (modelo propor-e-confirmar). A recarga só **cria** a cobrança Pix e
   devolve o link — quem paga é humano.
5. **Erro estável** `{erro:{codigo,mensagem}}`, sem stack. Códigos: `desligado`, `nao_autenticado`, `sem_escopo`,
   `limite_de_taxa`, `nao_encontrado`, `entrada_invalida`, `metodo_nao_suportado`, `idempotencia_em_conflito`,
   `indisponivel`, `erro_interno`.

## Chaves de API (`AnuncioChaveApi`)
Prefixo público `pbr_ads_` + 8 chars; o segredo completo (`prefixo_` + 32 chars) é mostrado **uma única vez** na
criação; o banco guarda só o `hash` sha256. Escopos `leitura` e `gestao` (gestão inclui leitura). Até **5 chaves
ativas** por anunciante. Autenticação por `Authorization: Bearer <segredo>` com comparação do hash em tempo
constante. Limite de taxa por chave (leitura/escrita) e por IP para falhas de autenticação. Gerencie no painel
(`/anuncie/painel`, seção **API e agentes de IA**): criar, listar (prefixo, escopo, teto, último uso) e revogar.

## Propor-e-confirmar (`AnuncioProposta`)
Operação do agente que passaria do teto vira uma `AnuncioProposta` **PENDENTE** (expira em 48 h) com a operação
normalizada e um resumo legível. No painel, a seção **Confirmações pendentes** permite **aceitar** (aplica a
operação uma única vez, com as regras do painel) ou **recusar** (CSRF em cada POST). `GET
/api/v1/anunciante/propostas/{id}` consulta o estado.

## API REST v1 (`/api/v1/anunciante/…`, JSON, dinâmica, `no-store`)
| Método e rota | Escopo | O que faz |
|---|---|---|
| `GET /conta` | leitura | nome de exibição, categoria, status, saldo, CNPJ mascarado |
| `GET /inventario?cidade&servico` | leitura | posições, produtos, preços/mínimos do config, UFs/serviços aceitos, vagas |
| `GET /estimativa?posicao&cidade&servico` | leitura | estimativa de exibições (30 d), com aviso "sem garantia" |
| `GET/POST /criativos`, `PATCH /criativos/{codigo}` | leitura/gestão | listar, criar (moderação), editar (volta à moderação); logo por base64 ou multipart |
| `GET/POST /campanhas`, `GET/PATCH /campanhas/{codigo}` | leitura/gestão | criar (rascunho); pausar/retomar/ativar/encerrar/editar (respeita o teto) |
| `GET /relatorios?de&ate&agrupar=dia\|campanha\|posicao\|cidade` | leitura | agregados sem PII |
| `GET/POST /recargas` | leitura/gestão | listar; criar cobrança Pix e devolver o link (humano paga) |
| `GET /propostas/{id}` | leitura | estado de uma confirmação pendente |
| `GET /api/v1/openapi.json` | público | especificação OpenAPI 3.1 (sem segredo) |

Escritas (`POST`/`PATCH`) exigem escopo `gestao` e o cabeçalho **`Idempotency-Key`** (único por chave; repetir a
mesma chave devolve a mesma resposta e não reaplica).

## Servidor MCP (`/mcp/anunciantes`)
Streamable HTTP (MCP 2025-11-25) por JSON-RPC 2.0 feito à mão (sem dependência nova): `POST` responde
`application/json`; `GET` → 405; sem sessão obrigatória; aceita `MCP-Protocol-Version`; valida `Origin` quando
presente (anti DNS rebinding). Métodos: `initialize` (serverInfo `pedreirosbr-anuncios`, `capabilities.tools`),
`notifications/initialized`, `ping`, `tools/list`, `tools/call`. Autenticação por Bearer com a chave de API (sem
chave → erro JSON-RPC que explica como criar a chave em `/anuncie/painel`). Ferramentas (inputSchema estrito,
descrições em pt-BR dizendo o que custa dinheiro): `ver_conta`, `ver_inventario`, `estimar_alcance`,
`listar_criativos`, `criar_criativo`, `listar_campanhas`, `criar_campanha`, `alterar_campanha`, `relatorio`,
`criar_recarga`, `ver_proposta`. As que gastam têm `annotations` com `destructiveHint`/`openWorldHint` e
devolvem a mensagem de confirmação quando passam do teto.

### Como conectar (Claude, ChatGPT, Cursor e outros clientes MCP)
1. Crie uma chave no painel (`/anuncie/painel` → **API e agentes de IA**) com escopo e teto diário.
2. Aponte o cliente MCP para o endpoint `https://pedreirosbr.com.br/mcp/anunciantes` (transporte HTTP) com o
   cabeçalho `Authorization: Bearer <segredo>`.
3. Para a API REST, a base é `https://pedreirosbr.com.br/api/v1/anunciante` e a especificação está em
   `/api/v1/openapi.json`.
> Citamos a API e o MCP em `/llms.txt` quando ligados; isso **não promete** que buscadores/assistentes vão usar.

## Variáveis de ambiente (fase 21)
| Env | Padrão | Efeito |
|---|---|---|
| `ADS_API_HABILITADA` | `false` | Liga a API v1 e o MCP. Exige TAMBÉM `ADS_HABILITADO=true`. Desligado → 404 "desligado". |
| `ADS_API_LIMITE_LEITURA_MIN` | `120` | Limite de requisições de leitura por chave, por minuto. |
| `ADS_API_LIMITE_ESCRITA_MIN` | `30` | Limite de requisições de escrita por chave, por minuto. |
| `ADS_API_LIMITE_FALHA_AUTH_MIN` | `30` | Limite de falhas de autenticação por IP, por minuto. |

## Migração (fase 21)
Aditiva (só tabelas novas): `AnuncioChaveApi`, `AnuncioProposta`, `AnuncioApiIdempotencia`. Nenhuma coluna
existente mudou; seguro para produção com dados.

## Fora de escopo (fase 21)
OAuth 2.1, Pix Automático/mandato, MCP do cliente (intermediação), CPM, lead form.

---

# ESPECIFICAÇÃO (pesquisa de produto — Esteira-01, 14/12/2026)

Rótulos: **MEDIDO** (nosso dado), **FONTE** (página pública), **HIPÓTESE** (premissa a validar).

## 1. Como os grandes fazem (o que copiar e o que não copiar)
- **Mercado Ads / Amazon Sponsored Products / Google Ads**: CPC em leilão, anúncio nativo no lugar da intenção
  de compra, selo "Patrocinado"; automático por padrão, manual para quem quer controle. Amazon/Google já têm
  **MCP Server** oficial — a API e o MCP são o produto, com as mesmas regras e limites da interface humana;
  modo "propor e confirmar" para o agente (gasto novo acima do teto pede confirmação humana).
- **ChatGPT Ads (OpenAI)**: anúncio nunca muda a resposta/ranking orgânico; separa "dados do orgânico" dos "dados
  do pago"; clique para o site converte melhor que checkout embutido (encerrado em mar/2026).
- **Perplexity / Anthropic**: confiança é o ativo; anúncio que se confunde com recomendação destrói a plataforma —
  por isso o nosso **nunca** entra no roteamento de pedidos.
- **iFood/Rappi Ads (retail media)**: o ativo é a intenção de compra no momento certo (para nós: logo depois do
  cálculo de materiais). Rappi tem autoatendimento para agências.
- **GetNinjas (moedas)**: é exatamente o que NÃO fazemos com o pedreiro (10 grátis, um por pedido, paga só se quiser).
- **Doctoralia First Class**: destaque pago com critério de qualidade mínima (é o "destaque do pedreiro" da fase 19,
  não esta frente).
- **Comércio por agentes (dez/2026)**: MCP virou padrão de ferramenta de agente; OAuth 2.1 para servidor remoto;
  pagamento por agente via AP2/UCP/ACP; no Brasil o equivalente prático do "mandato" é o **Pix Automático** (teto
  mensal autorizado uma vez). Conteúdo pago ao agente vem **separado, rotulado, sem dado pessoal**.
- **Regra brasileira (CDC art. 36 / CBAP-CONAR art. 28)**: a publicidade deve ser identificável fácil e
  imediatamente; rótulo **"Patrocinado"** em texto, acima da peça, sem fonte menor que o corpo; nome do
  anunciante; link "Por que este anúncio?"; links `rel="sponsored noopener"`; nunca anúncio disfarçado de
  profissional/avaliação/conteúdo.

## 2. O que somos hoje (MEDIDO, 14/12/2026)
Receita: zero. ~1.237 cliques do Google em 28 dias. 5 pedreiros verificados, 9 pedidos. Com esse tráfego, o
leilão CPC rende pouco no começo; o que vende cedo é **patrocínio local de preço fixo** (loja da cidade) e
**patrocínio de categoria** (marca de cimento/tinta/ferramenta). CPC e API/MCP ficam prontos para quando o
tráfego crescer, sem retrabalho.

## 3. MVP
**Princípios**: anúncio útil e relevante (só ramos de obra), no máximo 1 peça por posição, sem pop-up/vídeo com
som/rastreio entre sites; separação total do roteamento/ordem/preços/calculadoras; sem dado pessoal ao
anunciante (só agregados); tudo atrás de flag, desligado por padrão, interruptor instantâneo; humano e agente com
as mesmas regras, limites e moderação.

**Inventário (posições)**: `materiais` (abaixo do resultado da calculadora e do kit; serviço/cidade/porte),
`cidade` (`/pedreiro-em/*`), `servico` (`/calculadoras/*`, faixa "Oferecido por" para categoria; CPC se não
houver patrocinador), `pedido_confirmado` (tela de sucesso, só cidade+serviço). Fora do MVP: perfil do pedreiro,
WhatsApp ao cliente, e-mail.

**Segmentação**: geografia (Brasil/UF/cidade/raio 0–100 km via coordenadas), serviço (slugs do ofício ou todos),
porte (só em materiais: pequeno < R$ 5 mil, médio R$ 5–30 mil, grande > R$ 30 mil, pela estimativa da
calculadora). Sem segmentação por pessoa — é segmentação de **contexto**.

**Produtos e preços (de fundador, por env)**: recarga Pix R$ 50–5.000 (pré-pago, não expira, devolução a pedido,
NFS-e por recarga); CPC (lance mín. R$ 0,50, orçamento diário mín. R$ 5, leilão de 2º preço, clique repetido do
mesmo visitante em 24 h não cobra); patrocínio local R$ 39/mês (R$ 79 capital), até 3 por cidade em rodízio,
prioridade sobre CPC; patrocínio de categoria R$ 290/mês, 1 por serviço; CPM em fase posterior. Antes de comprar,
o painel mostra a **estimativa de exibições** (últimos 30 dias), com "estimativa, sem garantia".

**Cadastro só-CNPJ**: `/anuncie` pública explica tudo; formulário com CNPJ (dígitos, aceitando o **alfanumérico**),
razão social, nome de exibição, site https, e-mail, WhatsApp do responsável, categoria e aceite dos Termos; login
sem senha pela confirmação por WhatsApp (o responsável envia "CONFIRMAR <token>"); sessão curta em cookie
httpOnly; consulta pública de CNPJ (BrasilAPI) opcional por flag.

**Criativos e moderação**: texto nativo + logo opcional (título ≤ 40, texto ≤ 90, chamada, destino https ou
wa.me, logo PNG/JPG/WebP ≤ 300 KB em WebP). Verificação automática: categoria permitida; sem palavras proibidas;
sem "garantido/100%/o melhor do Brasil"; sem CAIXA ALTA excessiva; sem telefone/e-mail/URL no texto; URL https
sem encurtador e fora de lista de bloqueio; WhatsApp válido. Texto limpo → aprovado na hora; logo/atenção → fila
do operador; reprovado nunca é servido. Categorias permitidas: materiais de construção, ferramentas e
equipamentos, tintas, elétrica, hidráulica, pisos e revestimentos, locação de equipamentos/caçamba,
marcenaria/vidraçaria/serralheria, arquitetura/engenharia, cursos do ramo, seguros de obra. Proibido:
crédito/empréstimo, apostas, bebida, tabaco, armas, saúde/remédio, política, cripto, adulto, concorrentes de
intermediação e "pedidos garantidos".

**Cobrança pré-paga (Asaas)**: "Adicionar saldo" cria cliente Asaas (cpfCnpj=CNPJ) e cobrança PIX com
externalReference = id da recarga; webhook credita só com **vínculo exato** (paymentId, cliente, valor, ref,
ambiente), idempotente; divergência → revisão + aviso ao operador, nunca crédito; livro-razão com trava; saldo
nunca negativo; flag própria `ADS_COBRANCA_HABILITADA` além do disjuntor.

**Painel do anunciante**: saldo e extrato; campanhas (criar/pausar/retomar/encerrar/editar); criativos com
status de moderação; números por dia e por posição/cidade (impressões visíveis, cliques, contatos, CTR, gasto,
CPC); exportar CSV; chaves de API (fase B).

**Medição e fraude**: impressão ≥ 50% visível por 1 s (IntersectionObserver); clique por `/a/c/<token assinado>`
→ 302; dedup por `HMAC(ip+ua+dia)` guardado no máximo 48 h; robôs não contam nem cobram; teto de cliques cobrados
por visitante/dia; token de clique expira em 30 min e é de uso único para cobrança; eventos brutos 90 dias,
agregados diários permanentes.

## 4. Ordem de entrega
- **Anúncios 1 (núcleo, ESTA fase)**: modelos e migração aditiva; `/anuncie`, cadastro CNPJ, login por WhatsApp;
  painel do anunciante; campanhas CPC + patrocínio local + categoria; moderação automática + fila no painel do
  operador; recarga Pix + webhook estrito + livro-razão + NFS-e pendente; servidor nas 4 posições com
  "Patrocinado"; medição, fraude e renovação mensal no worker; termos e transparência. Tudo atrás de `ADS_HABILITADO`.
- **Anúncios 2**: chaves de API, REST v1, OpenAPI, MCP `/mcp/anunciantes`, llms.txt.
- **Anúncios 3**: MCP público do cliente com confirmação por WhatsApp e bloco "patrocinados" separado.
- **Depois**: Pix Automático (mandato), CPM, lead form, consulta CNPJ obrigatória, OAuth 2.1.

## 5. Projeção honesta (HIPÓTESE)
Dez/2026–fev/2027 (~1–5 mil visitas/mês): 0–5 patrocínios locais + 0–1 categoria; CPC quase irrelevante. Meados
de 2027 (se +30%/mês): 20–60 patrocínios locais, 3–6 categorias, CPC R$ 0,5–3 mil/mês. Meta: 1º pagante em até 60
dias depois de ligar; 10 cidades patrocinadas até mar/2027; 3 categorias até jun/2027.

## Critério das estimativas (implementação)
A estimativa de exibições usa **AnuncioMetricaDia** dos últimos 30 dias para o recorte (posição/cidade/serviço);
com menos de 30 impressões no recorte, responde "sem histórico suficiente". `EventoTrafego` não é usado (é a
medição de origem do visitante, outra base); quando o tráfego crescer, a fonte pode ser enriquecida sem mudar o
contrato.
