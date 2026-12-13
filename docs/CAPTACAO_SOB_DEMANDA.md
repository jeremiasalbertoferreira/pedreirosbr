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
   `CAPTACAO` (idempotente por `leadId`). O aviso ao operador **não espera** por isso.
2. O worker (`/api/internal/jobs` → `processarOutbox`) processa o job: revalida que o pedido segue
   vivo e sem profissional, busca candidatos (cache de 30 dias ou Places), normaliza telefones,
   deduplica, exclui quem não deve aparecer e ranqueia os 5 melhores.
3. Os candidatos são gravados em `CandidatoCaptacao` e uma **mensagem companheira** ao operador é
   enfileirada (texto livre), logo depois do aviso, com os links `wa.me`.
4. Fora da janela de 24 h a Meta pode recusar texto livre: a mensagem vai para `REVIEW` (sem
   retentativa infinita), mas os candidatos ficam **sempre visíveis no painel do operador**
   (`/admin/painel`), com os mesmos links.

### Quem fica de fora da busca

- Contato próprio (`/ir`): nem gera aviso ao operador, então nunca capta.
- Pedido expirado/revogado/anonimizado/duplicado, ou que **já teve entrega/oferta** a um profissional.
- Telefones de **profissionais já cadastrados** (comparando normalizado) e candidatos já marcados
  **recusou** (por `place_id` ou telefone). Negócios fechados, sem telefone ou telefone inválido também.

### O convite ao candidato

Texto curto e honesto, gerado a partir de `src/lib/proposta.ts`, **sem** dado pessoal do cliente,
**sem** "exclusivo"/"vaga", **sem** garantia de contratação/quantidade. Exemplo:

> Olá! Tudo bem? Sou do PedreirosBR. Entrou um pedido de orçamento de Construção de muro em Goiânia/GO
> (84 m², estimado entre R$ 9.398 e R$ 12.008) e estamos procurando profissional na cidade. Você atende
> esse tipo de serviço? O cadastro é gratuito em pedreirosbr.com.br e os primeiros 10 contatos de clientes
> saem sem custo.

A última frase (a "oferta") muda conforme `CAPTACAO_MODELO_COBRANCA` (abaixo) e é só **texto/medição** —
não muda cobrança, preço, distribuição nem Asaas.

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

## Termos do Google

Os termos do Places permitem **cachear o conteúdo do Places por até 30 dias**; o `place_id` pode ser
guardado indefinidamente. O cache guarda só os resultados normalizados e quando a busca rodou; as
exclusões (profissional cadastrado, recusou) e o ranking são sempre recalculados na leitura.

## Testes

`npm run test:captacao` cobre: parsing/ranking do Places, normalização de telefone e codificação do
`wa.me`, cache (hit/miss/expirado), deduplicação, fail-safe (sem chave/429/timeout/500), ponta a ponta
de Goiânia, o aviso ao operador inalterado e o dry-run sem efeito colateral.
