# Captação sob demanda — "Passo 1" (fase 15)

Quando um pedido autorizado cai numa cidade **sem profissional apto**, o sistema busca sozinho,
de forma **assíncrona**, candidatos locais (pedreiros/empreiteiros) na **Google Places API (New)** e
entrega ao **operador** os melhores, com link `wa.me` pronto. **O operador decide chamar.** Nada é
enviado automaticamente a candidato, e o telefone do cliente **nunca** sai para candidato/profissional
não cadastrado.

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

Para não sugerir negócio de outro município, os resultados do Places são filtrados pela localidade (o
endereço precisa conter o nome da cidade ou o token da UF); candidatos sem endereço informado são mantidos
(o operador vê o restante e decide).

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

## Testes

`npm run test:captacao` cobre: parsing/ranking do Places; normalização de telefone (DDD válido, celular
com 9, fixo, DDI, inválidos) e codificação do `wa.me` (links decodificados, sem telefone do cliente);
filtro de localidade; cache (hit/miss/expirado e **falha não vira cache negativo**); deduplicação
(profissional cadastrado, recusou, place_id, telefone do próprio cliente); fail-safe (sem chave,
429/timeout/500/vazio) com o aviso ao operador (template `aviso_operador`, 4 parâmetros) **inalterado nos
quatro modos**; a busca **só no worker** (webhook não chama o Places); pedido nominal/`/ir` sem captação;
revalidação da companheira no envio; limpeza/retenção; ponta a ponta de Goiânia; e o dry-run sem efeito
colateral.
