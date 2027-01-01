# Captação sob demanda — "Passo 1" (fase 15)

Quando um pedido autorizado cai numa cidade **sem profissional apto**, o sistema busca sozinho,
de forma **assíncrona**, candidatos locais (pedreiros/empreiteiros) na **Google Places API (New)** e
entrega ao **operador** os melhores, com link `wa.me` pronto. Na fase 15, **o operador decide chamar** e
nada é enviado automaticamente a candidato. O telefone do cliente **nunca** sai para candidato/profissional
não cadastrado.

> **Fase 17:** há agora um **recrutamento automático OPCIONAL** (desligado por padrão, atrás de flag), que
> contata o candidato sozinho por um **número SEPARADO** do oficial — ver "Ponta a ponta (fase 17)" mais
> abaixo. O número oficial continua sem nunca falar com candidato.

É um complemento ao aviso ao operador de hoje: o aviso continua saindo **exatamente igual** (mesmo
template `aviso_operador`, mesmos 4 parâmetros). A busca roda fora do caminho do pedido e, se der errado,
simplesmente não acontece — o pedido e o aviso não são afetados.

## Como funciona

1. O aviso ao operador de um pedido **sem entrega/oferta a nenhum profissional** enfileira um job
   `CAPTACAO` (idempotente por `leadId`), **só quando o recurso está ativo** (flag + chave). O aviso ao
   operador **não espera** por isso — a gravação do job é só um `INSERT` idempotente.
2. **Só o worker** (`/api/internal/jobs` → `processarCaptacoesPendentes`) processa o job: a busca no
   Places (até 8 s) **nunca** roda no caminho do webhook, então jamais atrasa a resposta ao cliente. O
   worker revalida que o pedido segue vivo, não nominal-restrito, não `/ir` e sem profissional; busca
   candidatos (cache ou Places), normaliza telefones, deduplica, exclui quem não deve aparecer e ranqueia
   os 5 melhores.
3. Os candidatos são gravados em `CandidatoCaptacao` e uma **mensagem companheira** ao operador é
   enfileirada (texto livre), com os links `wa.me`. No envio, a companheira é **revalidada**: se o pedido
   já foi atendido/cancelado nesse meio-tempo, ela é descartada (não sugere pedido resolvido).
4. Fora da janela de 24 h a Meta pode recusar texto livre: a mensagem vai para `REVIEW` (sem
   retentativa infinita), mas os candidatos **em aberto com contato ainda disponível** ficam visíveis no
   painel do operador (`/admin/painel`), agrupados por cidade × serviço, com os mesmos links `wa.me`.
   Candidatos já limpos pela retenção (conteúdo do Google removido após 30 dias) são ocultados — ver
   "Termos do Google e retenção".

### Quem fica de fora da busca

- Contato próprio (`/ir`): nem gera aviso ao operador, então nunca capta.
- Pedido expirado/revogado/anonimizado/duplicado, ou que **já teve entrega/oferta** a um profissional.
- Telefones de **profissionais já cadastrados** (comparando normalizado) e candidatos já marcados
  **recusou** (por `place_id` ou telefone enquanto houver telefone; **só por `place_id` depois da limpeza
  de 30 dias** — ver "Termos do Google e retenção"). Negócios fechados, sem telefone ou telefone inválido também.

### O convite ao candidato

Texto curto e honesto, gerado a partir de `src/lib/proposta.ts`, **sem** dado pessoal do cliente,
**sem** "exclusivo"/"vaga", **sem** garantia de contratação/quantidade. Exemplo:

> Olá! Tudo bem? Sou do PedreirosBR. Entrou um pedido de orçamento de Construção de muro em Goiânia/GO
> (84 m², estimado entre R$ 9.398 e R$ 12.008) e estamos procurando profissional na cidade. Você atende
> esse tipo de serviço? O cadastro é gratuito em pedreirosbr.com.br e os primeiros 10 contatos de clientes
> saem sem custo.

A última frase (a "oferta") é **sempre verdadeira com a cobrança efetiva**: enquanto a cobrança está em
implantação ou pausada, o convite diz só o que vale (os primeiros contatos grátis, nada cobrado). Só com a
cobrança **ativa** o `CAPTACAO_MODELO_COBRANCA` muda a ênfase: `per_lead` usa "a partir de R$ X por
contato" (porque o preço por porte pode ser maior que o piso), `subscription` apresenta a assinatura como
**opção** (mantendo os grátis), e `percentage` — que não tem fluxo real — cai na oferta verdadeira
(grátis). É só **texto/medição**: não muda cobrança, preço, distribuição nem Asaas.

O valor real do modelo usado é registrado como evento de negócio (`captacao_sugerida`, sem PII) para medição.

### Fluxo do operador

- Recebe a mensagem companheira e/ou abre `/admin/painel` (seção "Captação — candidatos locais
  sugeridos"). Cada candidato tem nome, nota/avaliações, link `wa.me` e um **código** curto.
- Ao abrir o link, a conversa já vem com a mensagem pronta; o operador decide chamar.
- Para anotar o resultado pelo WhatsApp (do número `OWNER_ALERT_WHATSAPP`):
  - `CONTATADO <código>` — já falou com o candidato.
  - `RECUSOU <código>` — o candidato não quer/não serve (fica fora das próximas sugestões).
- Quando um profissional se cadastra com telefone igual ao de um candidato, o candidato é marcado
  automaticamente como `cadastrado` (best-effort).

## Variáveis de ambiente

| Variável | Padrão | Efeito |
| --- | --- | --- |
| `GOOGLE_PLACES_API_KEY` | — (ausente) | **Obrigatória para buscar.** Ausente = recurso desligado, **sem erro**: o aviso ao operador sai igual, nada é buscado. Nunca é logada. |
| `CAPTACAO_SOB_DEMANDA_HABILITADA` | `true` (ligada) | Só `false` desliga. Sem a chave acima, não tem efeito de qualquer forma. |
| `CAPTACAO_CACHE_DIAS` | `30` | Validade do cache da busca por (cidade/UF, serviço). Faixa 1–30; valor inválido → 30. Dentro do prazo, não chama a API. |
| `CAPTACAO_MODELO_COBRANCA` | `first_lead_free` | Escolhe **só o texto da oferta** do convite e a medição. Valores: `first_lead_free`, `per_lead`, `subscription`, `percentage`. Inválido → padrão. **Não muda** a cobrança real, a distribuição, os grátis (`PEDIDOS_GRATIS_LIMITE`), o Asaas nem preços. |

> O texto da oferta precisa ser **verdadeiro** com o comportamento atual. O padrão `first_lead_free`
> ("os primeiros N contatos de clientes saem sem custo") é coerente com `PEDIDOS_GRATIS_LIMITE`. Ao
> trocar o modelo, garanta que o texto corresponde ao que de fato vale para o profissional.

## Fail-safe

Sem chave, erro HTTP, timeout (8 s com `AbortController`), 429/cota ou JSON inválido: registra em log
(**sem** a chave e **sem** telefone do cliente) e segue. O aviso ao operador sai **exatamente como hoje**.
Nada é lançado para o chamador. Nenhum teste chama o Google de verdade (o `fetch` é injetável/mocado).

Uma **falha** (HTTP/timeout/rede/JSON inválido) **não vira cache negativo**: só uma resposta válida (ainda
que vazia) é cacheada, então a próxima execução tenta de novo quando o provedor se recupera. A segunda
chamada (máx. 2) só ocorre quando a primeira respondeu válida e vazia — nunca para repetir uma falha.

## Cobertura e localidade

A busca funciona para **qualquer cidade** cujo slug siga `<nome>-<uf>` (há um fallback quando a cidade não
está na base principal), e o dry-run aceita cidade/UF arbitrários. A **captação do lado da entrada de
pedidos** herda o catálogo de cidades já existente do produto — ampliar esse catálogo é tema de outra
fase (fora do escopo da 15, que não altera o comportamento de produção além do pedido).

**Filtro de localidade (fase 17, mais estrito).** A `field mask` do Places inclui `places.location`. Um
candidato só é mantido quando:

1. o **endereço contém o nome da cidade do pedido por palavra inteira**, sem acento (ex.: `ibirite` **não**
   casa `ibiritepe`); **ou**
2. há **coordenadas do candidato e da cidade** do pedido e a **distância é ≤ 40 km** (o mesmo raio do
   roteamento, `ROTEAMENTO_RAIO_KM`; reutiliza a `distanciaKm` de `src/lib/roteamento.ts`).

A aceitação **só pelo token da UF foi removida**: UF igual não basta. Candidato **sem a cidade no endereço e
sem coordenadas** (inclusive sem endereço **e** sem coordenadas) **fica de fora**. Era por esse motivo que um
negócio de Belo Horizonte aparecia num pedido de Ibirité (token "MG"); agora não aparece.

## Dry-run (sem efeito colateral)

Imprime a mensagem companheira e os links, **sem** gravar no banco, enfileirar outbox ou enviar WhatsApp:

```bash
# Com GOOGLE_PLACES_API_KEY no ambiente, busca de verdade (só leitura):
npm run captacao:dry-run -- --cidade "Goiânia" --uf GO --servico "construção de muro" --tamanho "84 m²" --faixa 9398-12008

# Sem a chave, use um fixture (resposta de exemplo do Places):
npm run captacao:dry-run -- --cidade "Goiânia" --uf GO --servico "construção de muro" \
  --tamanho "84 m²" --faixa 9398-12008 --fixture tests/fixtures/places-goiania.json
```

`--faixa` é em reais (`min-max`). Partes ausentes (`--tamanho`/`--faixa`) são omitidas no convite.

## Termos do Google e retenção (fase 16)

Os Termos de Serviço da Google Maps Platform permitem **guardar o `place_id` indefinidamente**, mas
**limitam o cache de conteúdo do Places** (nome, telefone, nota, avaliações, endereço, `mapsUri`). A
política de retenção abaixo mantém o conteúdo do Google **no máximo 30 dias**.

**Política (limpeza diária do worker, `limparCaptacaoAntiga`, idempotente e best-effort):**

1. **Candidatos que NÃO viraram cadastro** (`sugerido`, `contatado`, `recusou`): **todo** o conteúdo
   derivado do Google (nome, telefone, nota, avaliações, endereço, `mapsUri`) é **apagado em até 30 dias**
   a partir de quando foi obtido do Places (`CandidatoCaptacao.conteudoObtidoEm`). Se a mesma linha for
   reatualizada por uma busca nova, a janela reinicia a partir dessa obtenção; **dado reaproveitado do
   cache mantém a data da busca original do cache**. Linhas anteriores à fase 16 (sem `conteudoObtidoEm`)
   são tratadas de forma conservadora pela `createdAt`. Depois da limpeza fica **só** `place_id`, `status`,
   as datas e as chaves do **pedido** (`territorySlug`, `servico`, `cidade`/`uf`) — **nada de nome nem
   telefone**. Campo apagado = string vazia (nome/telefone), `null` (nota/endereço/`mapsUri`) ou `0`
   (avaliações). O `leadId` (ponteiro para o pedido do cliente) também é **desvinculado** na limpeza.
2. **Cache** (`CaptacaoBuscaCache`): entradas com mais de **30 dias** são apagadas. `CAPTACAO_CACHE_DIAS`
   tem teto de 30; valor maior é tratado como 30.
3. **Candidatos `cadastrado`**: a linha guarda **só o vínculo** com o cadastro do próprio profissional
   (`professionalId`). Os dados do profissional vêm do cadastro dele, **não do Google**. O conteúdo do
   Google é removido **assim que o candidato é vinculado** (em `marcarCandidatoCadastrado`, best-effort) e
   a limpeza também remove o que sobrar — **independentemente dos 30 dias**. Linhas `cadastrado` legadas
   (fase 15, sem `professionalId`) têm o vínculo resolvido pelo telefone **antes** de o telefone ser apagado.
4. **Mensagem companheira ao operador** (`OutboundMessage` `captacao-msg:…`): carrega nomes/telefones do
   Places. É apagada **em qualquer estado** 30 dias após a **obtenção** do conteúdo — seu `createdAt` é
   gravado como `conteudoObtidoEm`, então a retenção conta pela obtenção, não pelo envio. Além disso, o
   envio de uma companheira já vencida é **descartado** no outbox (nunca enviado).

A limpeza roda **cedo no worker** (antes da distribuição, do outbox e das buscas no Places), em **lotes
limitados**, com **cada etapa isolada** (uma falha numa etapa não impede as outras) e **nunca lança**. O
prazo é "em até 30 dias": como o worker roda periodicamente, o conteúdo é removido no primeiro ciclo a
partir dos 30 dias.

**Deduplicação depois da limpeza:** um `recusou` não volta a ser sugerido — a exclusão por `place_id`
continua funcionando mesmo com o telefone já apagado. Antes da fase 16 a dedup do candidato recusou usava
`place_id` **ou** telefone; **depois da limpeza ela é só por `place_id`** (o telefone já não existe na
linha). A exclusão de telefones de **profissionais já cadastrados** segue por comparação com a tabela
`Professional` (dado do próprio cadastro, não do Google) e não é afetada pela limpeza.

O cache guarda só os resultados normalizados e quando a busca rodou; as exclusões (profissional
cadastrado, candidato recusou, telefone do próprio cliente) e o ranking são sempre recalculados na leitura.

**Painel e comandos do operador:** um candidato já limpo não quebra o painel nem gera link `wa.me` vazio —
a linha some do painel (fica só no banco como `place_id`/status/datas) e os comandos `CONTATADO`/`RECUSOU`
pelo código respondem com um rótulo neutro quando o nome já foi removido.

## Ponta a ponta (fase 17)

A fase 17 fecha o ciclo: lista ao operador por **modelo** (funciona fora da janela de 24 h), filtro de
localidade mais estrito e **recrutamento automático** do candidato por um **número SEPARADO** do oficial.

### 1. Lista ao operador pelo modelo

A mensagem ao operador com os candidatos passa a sair pelo modelo `captacao_candidatos_operador` (UTILITY,
do **número oficial**, para `OWNER_ALERT_WHATSAPP`), que funciona **fora da janela de 24 h**. O job de
outbox (`kind` `CAPTACAO_OP`, chave `captacao-op:lead:<leadId>`) carrega os 4 parâmetros do modelo
(serviço, Cidade/UF, lista numa linha só truncada por candidato inteiro em ~700 caracteres, link do painel)
**e** o texto livre de fallback. No envio:

1. tenta o **modelo**; se der certo → `SENT`;
2. se o modelo falhar de forma **não retentável** (ex.: ainda não aprovado), tenta **uma vez** o texto
   livre (só vale se a janela estiver aberta);
3. os dois falhando → `REVIEW` (sem laço). Falha **retentável** (429/5xx) segue a política do outbox.

A revalidação no envio continua (pedido atendido/cancelado → descarta) e o painel segue como estava.

**Recuperação única.** No worker, companheiras **legadas** (`captacao-msg:*`) em `REVIEW` criadas nos
últimos **7 dias**, cujo pedido segue aberto e sem profissional e cujos candidatos ainda têm conteúdo, são
reenfileiradas **uma vez** pelo caminho do modelo (chave nova `captacao-op:lead:<leadId>`, idempotente). A
antiga é marcada `SENT` para nunca repetir.

### 2. Recrutamento automático (atrás de flag, número separado)

Quando ligado, logo depois de a captação gravar os candidatos (e para candidatos `sugerido` já existentes de
pedidos abertos, varridos pelo worker), o sistema **convida o candidato sozinho** pelo modelo MARKETING
`convite_profissional_captacao`, **sempre pelo número de recrutamento** — **nunca** pelo número oficial.
O convite leva só **serviço** e **Cidade/UF** (jamais o telefone do cliente), com dois botões (SIM/SAIR).

Travas (todas aplicadas **no envio**, pelo outbox, `kind` `RECRUTAMENTO`, chave `recrut:cand:<candidatoId>`):

- **Número separado obrigatório.** Sem `WHATSAPP_RECRUTAMENTO_PHONE_NUMBER_ID`, ou se ele for **igual** ao
  oficial, **nada** é enviado a candidato (motivo `recrutamento_sem_numero`). Não há fallback para o oficial.
- **Uma tentativa por candidato, para sempre:** dedup por `placeId` **e** por telefone (HMAC), inclusive
  entre pedidos diferentes, pela tabela durável `RecrutamentoContato`. Nunca reenvia após falha da Meta.
- **Opt-out (SAIR/PARAR/NÃO QUERO/botão SAIR):** registro durável (`placeId` + HMAC do telefone), que
  **sobrevive à limpeza de 30 dias** (não guarda nome nem telefone em claro). Quem saiu nunca mais recebe.
- Só contata candidato ligado a um pedido **ainda aberto**, sem profissional e não nominal; revalidado no
  envio. Nunca contata telefone de profissional cadastrado nem o do operador.
- **Teto diário** (`CAPTACAO_RECRUTAMENTO_MAX_DIA`) e **janela de horário** (`CAPTACAO_RECRUTAMENTO_HORARIO`,
  horário de Brasília) aplicados no envio: fora deles, o convite fica para a **próxima janela** (sem perder).
- `status` do candidato: `convidado` → `interessado` (respondeu) → `cadastrado`, ou `saiu` (opt-out).

### 3. Onboarding pelo número de recrutamento

O webhook roteia por `entry[].changes[].value.metadata.phone_number_id`:

- **oficial** (ou ausente, por compatibilidade) → tudo como hoje;
- **recrutamento** → fluxo **isolado**: não executa comandos do oficial (QUERO, CONTATADO, cobrança…);
- qualquer outro id → ignorado com 200.

No fluxo de recrutamento: **SAIR** registra opt-out (persistido ANTES de confirmar) e responde uma vez; quem
já fez opt-out **não recebe mais nenhuma resposta automática**, nem ao mandar SIM depois. **SIM/qualquer
outra mensagem** (de quem não saiu) responde, do próprio número de recrutamento, com o **link de cadastro
pré-preenchido** (`/para-pedreiros?ref=<conviteToken>&cidade=<slug>`), que pré-preenche a **cidade**. A
mensagem é honesta: **não promete pedido nem quantidade** — o profissional *pode* receber pedidos
compatíveis **quando houver**, se ativar o recebimento e verificar o número. Remetente desconhecido recebe o
link **sem** pré-preenchimento (no máx. 1/24 h); no máximo **3 respostas automáticas por telefone a cada
24 h** (um único limite por telefone).

No cadastro, além do vínculo por telefone já existente, o **ref** vincula o candidato ao cadastro
(`cadastrado` + `professionalId`, conteúdo do Google removido). O ref é o **`conviteToken`** do candidato:
uma credencial **de alta entropia (32 hex), distinta do código do operador e de USO ÚNICO** (zerada ao
vincular) — **nunca** id interno, nome nem dado do cliente, e a página **não** revela o nome do candidato.
Parâmetro inválido é ignorado sem erro. O formulário de cadastro não tem campo de serviço (o pedreiro atende
qualquer ofício), então o serviço não é pré-preenchido. Depois de cadastrado, **com o recebimento ativado e
o número verificado**, os pedidos em espera num raio de **40 km** chegam ao novo profissional pelo
roteamento de sempre; profissional não verificado nunca recebe o telefone do cliente.

### Como ligar o recrutamento (ordem)

1. **Número de recrutamento registrado na WABA e na Cloud API** (número SEPARADO do oficial, mesma WABA).
2. **Modelos `APPROVED` na Meta:** `captacao_candidatos_operador` (UTILITY) e `convite_profissional_captacao`
   (MARKETING, com os botões SIM/SAIR). Ver `docs/WHATSAPP_META_SETUP.md`.
3. Definir `WHATSAPP_RECRUTAMENTO_PHONE_NUMBER_ID` e `CAPTACAO_RECRUTAMENTO_HABILITADO=true`.

### Variáveis de ambiente (fase 17)

| Variável | Padrão | Efeito |
| --- | --- | --- |
| `WHATSAPP_TEMPLATE_CAPTACAO_OPERADOR` | `captacao_candidatos_operador` | Nome do modelo da lista ao operador. |
| `CAPTACAO_RECRUTAMENTO_HABILITADO` | `false` | Só `true` liga o recrutamento. Sem número, nada é enviado mesmo ligado. |
| `WHATSAPP_RECRUTAMENTO_PHONE_NUMBER_ID` | — (ausente) | `phone_number_id` do número de recrutamento (≠ oficial). Ausente/igual ao oficial = nada a candidato (`recrutamento_sem_numero`). |
| `WHATSAPP_TEMPLATE_RECRUTAMENTO` | `convite_profissional_captacao` | Nome do modelo do convite ao candidato. |
| `CAPTACAO_RECRUTAMENTO_MAX_DIA` | `20` | Teto de convites por dia (dia em America/Sao_Paulo). Faixa 1–100; inválido → 20. |
| `CAPTACAO_RECRUTAMENTO_HORARIO` | `8-20` | Só envia entre 8 h e 20 h de Brasília; fora disso fica para a próxima janela. |

> O HMAC do opt-out/dedup usa `RETENCAO_PSEUDONIMO_SEGREDO` (o mesmo da retenção LGPD). Sem ele, cai num sal
> aleatório estável guardado no `SystemState` (`recrutamento:pseudonimo-salt`) — documentado e seguro.

## Ajustes do recrutamento (fase 22)

Três melhorias no fluxo de captação/recrutamento, **sem novas variáveis de ambiente** (os limiares são
constantes internas, com padrão seguro) e **sem alterar os modelos da Meta nem seus parâmetros**:

1. **Aviso ao operador não induz contato em dobro.** O `CAPTACAO_OP` drena **só no worker, DEPOIS** de
   enfileirar/enviar os convites de `RECRUTAMENTO` (o webhook e a 1ª passada não o enviam) e, no envio,
   **reavalia no banco** o estado real de cada candidato usando os **ids EXATOS gravados no job**
   (`candidatoIds`) — nunca mistura candidatos de outro pedido nem reexpõe o telefone do cliente, e reaplica
   as exclusões da captação original (quem **saiu/recusou/cadastrou** ou teve o conteúdo limpo fica de fora).
   Se a reconstrução **falhar** com recrutamento ativo, o aviso é **adiado** (não envia estado possivelmente
   desatualizado); se **ninguém válido** restar, o aviso é **cancelado**. No `{{3}}` e no texto livre de
   fallback, cada candidato aparece como:
   - **convite automático enviado** (status `convidado`/`interessado` ou job `SENT`/`DELIVERED`) — sem
     `wa.me`/código, para o operador **não reabordar**; se **todos** estão nesse estado, o `{{3}}` começa com
     `[Convite automático já enviado]` e o texto livre deixa de pedir `CONTATADO`/`RECUSOU`;
   - **convite automático em fila** (job `PENDING`/`SENDING` **e recrutamento ativo**) — idem, sem abordagem;
   - **sem automático** (recrutamento desligado — inclusive job pendente que não vai sair —, falha de envio →
     `REVIEW`, ou não elegível) — mantém `wa.me/55…` e `código …`. Com **nenhum** automático, o aviso é
     **idêntico** ao manual de sempre. O texto do cabeçalho distingue "enviados", "na fila" e "enviados/na fila".

2. **Rastreio durável de entrega/leitura/falha.** `registrarStatusRecrutamento` trata `delivered`, `read` e
   `failed` do **número de recrutamento** (isolado do oficial) e grava em `MessageDelivery` **preservando a
   leitura** (guarda `READ`, com precedência `READ > DELIVERED > FAILED`, sem rebaixar) — assim a leitura é
   mantida até no callback precoce. Reconcilia o `OutboundMessage` (`RECRUTAMENTO`/`RECRUTAMENTO_LINK`:
   entregue/lido → `DELIVERED`, falha → `REVIEW`) **sem rebaixar** um já entregue (um `failed` tardio não
   derruba `DELIVERED`). O **link de cadastro** vira um registro durável `RECRUTAMENTO_LINK` **reservado ANTES
   do envio** (chave DETERMINÍSTICA por mensagem recebida `recrut:link:<hash>:<idemToken>`, sem PII; recipient
   = id do candidato) — reprocessar o mesmo webhook **não reenvia**: `SENDING`→`SENT`+`messageId` no sucesso,
   `SENDING`→`REVIEW` na recusa/ambiguidade/exceção (**erro nunca engolido**; eventos
   `recrutamento_link_enviado`/`recrutamento_link_falhou`). A auditoria por candidato (`convite*`/`link*`
   `MessageId`/`Status`/`EnviadoEm`/`EntregueEm`/`LidoEm`) só é escrita quando o `messageId` do callback
   **bate** com o gravado no candidato (um callback de link antigo não toca o link atual, e um candidato já
   limpo pela retenção não é repovoado). Tudo **limpo junto do conteúdo do Google** aos 30 dias.

3. **Filtro de resposta automática do WhatsApp Business.** Em `src/lib/captacao/resposta-auto.ts`,
   `ehRespostaAutomaticaWhatsapp(texto, { segundosDesdeConvite, rajada })`: **frase automática óbvia**
   (saudação/ausência/menu) vence primeiro — menus que citam "interesse"/"cadastro" e "já vamos te atender"
   **não** escapam; o **interesse genuíno** explícito (`sim`, `quero`, `tenho interesse`, `pode mandar`,
   `como funciona`, …) é preservado mesmo rápido/curto; rajada / saudação longa até ~20 s após o convite, e
   uma resposta **ambígua quase imediata** (≤ 8 s, pega a 1ª mensagem de uma rajada) são tratadas como
   automáticas. Resposta automática **não** marca `interessado`, **não** envia link e **não** consome a cota —
   só registra `recrutamento_resposta_automatica` (sem PII). A suppressão é **recuperável**: uma resposta real
   posterior volta a funcionar.

> Migração `fase22_recrutamento_rastreio`: **estritamente aditiva** (colunas nullable em `CandidatoCaptacao`
> e `RecrutamentoContato.ultimaRespostaEm`, sem default destrutivo). `ultimaRespostaEm` (marcador de rajada,
> útil por ~2 s) é zerado pela limpeza após 30 dias; as chaves `recrut:link:*` saem pela retenção do prefixo
> `recrut:`. Sem variáveis de ambiente novas (limiares são constantes internas com padrão seguro).

## Correções do aceite da fase 22 (31/12/2026)

O diagnóstico de 18/12 listou cinco riscos e um teste de aceite para cada. `tests/aceite-fase22.test.cjs`
implementa esses testes (42, todos passando). O que mudou, por risco:

### Resposta do candidato: só manifestação positiva recebe o link

Antes, qualquer mensagem que não fosse SAIR nem resposta automática recebia o link de cadastro e virava
`interessado`. Pior: "não tenho interesse", "não quero" e "não estou interessado" casavam as expressões de
interesse (`tenho interesse`, `quero`, `interessad`). Agora a resposta tem uma classificação única
(`classificarResposta`, em `resposta-auto.ts`):

| Classe | Exemplos | O que acontece |
|---|---|---|
| `saida` | botão SAIR, "pare de me mandar mensagem", "não quero receber" | Saída durável, status `saiu`, uma confirmação. |
| `automatica` | saudação/ausência/menu de WhatsApp Business, rajada | Ignorada. |
| `recusa` | "não tenho interesse", "não, obrigado", "agora não", "não" | Status `recusou`; sem link, sem mensagem, sem cota. |
| `interesse` | "sim", "quero", "como funciona?", "pode mandar", "ok" | Único caso que recebe o link e vira `interessado`. |
| `neutra` | "oi, bom dia", "quem é?", "não atendo esse serviço" | Sem link, status não muda; um esclarecimento por telefone a cada 24 h. |

- O esclarecimento diz quem é o PedreirosBR e pede SIM ou SAIR. Não leva link. Tem chave própria
  (`recrut-esclarece:`), então não consome a cota do link, e o teto de 1 por 24 h limita um eventual laço
  com autoresponder que o filtro não reconheceu.
- A recusa usa o mesmo status do `RECUSOU` do operador: é memória de deduplicação por telefone e place_id e
  vale para todos os serviços. Por isso "não faço/atendo esse serviço" fica **fora** da lista de recusa — é
  recusa daquele serviço, não do PedreirosBR — e cai em `neutra`.
- Um "não" antes do sinal de interesse ("não vou querer", "não sei se quero") anula o sinal.
- As listas de frases são conservadoras e vão errar em casos que ninguém previu. Os eventos
  `recrutamento_recusou` e `recrutamento_resposta_neutra` (sem PII) servem para medir a proporção de cada
  classe e rever as listas com dados reais.

### Lista ao operador: quem pediu saída ou recusou não reaparece

O convite automático já consultava a saída durável (`RecrutamentoContato.optOut`); a lista ao operador, não.
Quem respondia SAIR num pedido de muro reaparecia, com link `wa.me` para abordagem manual, num pedido de
reboco na mesma cidade. Agora as exclusões são reaplicadas de verdade (`excluirDaListaOperador`, em
`index.ts`) no ranking da captação, na reconstrução no envio e na recuperação única:

- saída durável, por telefone (HMAC) ou place_id;
- outra linha terminal (`recusou`, `cadastrado`, `saiu`) com o mesmo telefone ou place_id;
- telefone de profissional já cadastrado;
- o telefone do próprio cliente do pedido (quando o cliente também é um negócio do Places).

Se a consulta das exclusões falhar, a reconstrução lança e o outbox adia o aviso (recrutamento ligado), em
vez de mandar uma lista que pode conter quem pediu para não ser abordado.

### Falhas que não passam mais por sucesso

- **Convite recusado pela Meta** (número sem WhatsApp, modelo, limite): o candidato volta a `sugerido`, sem
  credencial de convite e com `conviteStatus=FAILED`. Antes ficava `convidado`; o aviso mandava o operador
  abordar à mão e o `CONTATADO` dele era recusado. A reserva da tentativa continua: segue sendo uma
  tentativa automática por candidato.
- **Convite com resultado incerto** (rede/5xx: a Meta pode ter aceitado): continua `convidado`, mas o
  `CONTATADO` do operador passa a ser aceito quando o convite falhou (`conviteStatus=FAILED` ou job em
  `REVIEW`). Convite que saiu normalmente continua fora do alcance do `CONTATADO`.
- **Banco falha ao reservar o envio do link**: o erro propaga, o webhook devolve 503 e a Meta reentrega a
  mensagem. Antes o erro era engolido: o link não saía, nada ia a revisão e o candidato ficava `interessado`.
  A cota do anti-laço passou para depois da reserva: tentativa que falha não consome cota, e a reentrega da
  mesma mensagem não consome duas vezes.

### Contato em dobro: quem foi apresentado à mão não recebe o convite automático

- **Trava.** Antes de enviar o aviso ao operador, o outbox grava em `payload.manuais` os ids dos candidatos
  que aquele aviso manda abordar à mão. O recrutamento consulta isso no enfileiramento e no envio
  (`apresentadoComoManual`): candidato apresentado assim não recebe mais o convite automático. Cobre o caso do
  diagnóstico — a fila do convite falha numa execução do worker, o aviso sai como manual e a fila volta na
  execução seguinte — e também o dia em que o recrutamento for ligado: quem já estava em aviso manual não é
  convidado de novo.
- **A trava é solta quando o aviso comprovadamente não saiu**: recusa da Meta por limite (429/5xx com erro),
  ou modelo e texto livre recusados de forma definitiva (4xx). Sem isso, um modelo rejeitado na Meta deixaria
  todo candidato sem convite automático. Resultado ambíguo do aviso (rede) mantém a trava.
- **Convite com resultado incerto** (rede/5xx: a Meta pode ter aceitado) ganha `conviteStatus=INCERTO` e
  aparece no aviso no grupo automático, como "convite automático enviado, entrega não confirmada", sem `wa.me`
  nem código. Antes ia para a abordagem manual. O painel continua mostrando o candidato, e o `CONTATADO` do
  operador é aceito.
- Consequência aceita: em caso de convite incerto que na verdade não chegou, aquele candidato não é abordado
  por ninguém até o operador agir pelo painel. Perder um candidato é preferível a abordar duas vezes.

### Recibos fora de ordem

- `MessageDelivery` passou a ser gravado num único comando atômico (insere, ou só sobe de posto: READ >
  DELIVERED > FAILED). Antes era ler-e-gravar: entrega e leitura simultâneas perdiam a leitura.
- Os horários de entrega e de leitura do convite e do link são gravados **uma vez**: recibo repetido não muda
  a leitura já confirmada, e a leitura não sobrescreve o horário da entrega.
- `failed` seguido de `delivered`/`read` sobe a fila de `REVIEW` para `DELIVERED`, igual à auditoria do
  candidato. `failed` tardio continua sem derrubar um convite já entregue.

## Testes

`npm run test:captacao` cobre: parsing/ranking do Places; normalização de telefone (DDD válido, celular
com 9, fixo, DDI, inválidos) e codificação do `wa.me` (links decodificados, sem telefone do cliente);
**filtro de localidade da fase 17** (cidade por palavra inteira, ≤ 40 km por coordenadas, UF sozinha não
basta, sem endereço e sem coordenadas sai); cache (hit/miss/expirado e **falha não vira cache negativo**);
deduplicação (profissional cadastrado, recusou, place_id, telefone do próprio cliente); fail-safe (sem
chave, 429/timeout/500/vazio) com o aviso ao operador (template `aviso_operador`, 4 parâmetros) **inalterado
nos quatro modos**; a busca **só no worker**; pedido nominal/`/ir` sem captação; **lista ao operador pelo
modelo com 4 parâmetros, truncamento, fallback modelo→texto→REVIEW e recuperação única**; limpeza/retenção
(inclusive novos status e chaves); ponta a ponta de Goiânia; e o dry-run sem efeito colateral.

`npm run test:recrutamento` cobre o recrutamento automático: flag desligada / sem número / número igual ao
oficial → nada enviado; o envio usa o número de recrutamento e **nunca** o oficial; teto diário; horário;
uma tentativa por candidato (placeId e telefone, entre pedidos); opt-out SAIR (texto e botão) que bloqueia e
sobrevive à limpeza; pedido resolvido → descarta; roteamento do webhook por `metadata.phone_number_id` com
isolamento do oficial; resposta SIM com link + ref; anti-laço; cadastro com ref vinculando o candidato; e
pedido em espera ≤ 40 km oferecido ao novo profissional verificado (nunca ao não verificado).

**Fase 22** acrescenta: aviso ao operador refletindo o estado real (todos no automático / misto / adiado /
recrutamento desligado), sem induzir contato em dobro; persistência de entrega/leitura/falha do convite e do
link (incluindo callback fora de ordem e falha de envio do link registrada como `REVIEW` + evento, nunca
engolida); filtro de respostas automáticas do WhatsApp Business (saudação/ausência/menu e rajada ignoradas;
`sim`/`quero`/`como funciona`/`pode mandar` preservados; resposta genuína após saudação automática funciona);
e pedido com `origem: "calculadora"` disparando a captação normalmente.
