# Roteamento de pedidos (fase 9)

Como o PedreirosBR escolhe **quem** recebe cada pedido de cliente e **em que ordem**. Vale no modelo novo
(um profissional por pedido, grátis → pago → assinatura). Nada aqui muda o consentimento, a cobrança ou a
trava única de repasse (fase 6): o roteamento só decide a fila de candidatos.

## Quem é candidato

Um profissional é candidato a um pedido quando, cumulativamente:

- está **verificado**, **não bloqueado/banido** e com **recebimento ligado** (`recebePedidos`);
- a cidade-sede dele **atende o pedido**: é a **mesma cidade** do pedido ou uma cidade **dentro do raio**
  (distância em linha reta — haversine — entre as sedes das duas cidades, do IBGE);
- está **disponível segundo o perfil** (ver abaixo);
- tem **ofício compatível**, quando o pedido tiver ofício (ver abaixo);
- ainda **não recebeu nem recusou/expirou** este pedido, e não tem outra oferta paga em aberto.

### Ordem dos candidatos

1. **Mesma cidade antes de vizinha.** Só se recorre às cidades vizinhas quando não há (ou se esgotaram) os
   aptos da própria cidade.
2. Entre os de mesmo nível: **rodízio justo** — quem recebeu/foi oferecido um pedido há mais tempo vai
   primeiro; empate resolvido por um id estável. Assim dois aptos iguais se alternam. A **assinatura não dá
   prioridade de fila**: ela decide só o *tipo* da entrega (ver abaixo), nunca fura o rodízio de quem espera
   há mais tempo na mesma cidade.
3. **Pedido nominal** (fase 8, "Pedir orçamento a [Nome]") continua indo primeiro ao profissional nomeado;
   só vai a outro se o cliente autorizar (SIM).

## Disponibilidade

A disponibilidade do perfil (fase 2) passou a influenciar o roteamento, mas **só para barrar** um caso claro:
o profissional declarou **"disponível a partir de"** uma data **no futuro** e essa informação ainda está
**fresca** (atualizada há no máximo 30 dias, o mesmo critério que a mostra na página pública). Nesse caso ele
não recebe pedidos agora.

Fora disso — sem data, data no passado, ou informação com mais de 30 dias — o profissional **continua
candidato** (fail-open). Os **dias de atendimento** (`diasAtendimento`) **não barram** o roteamento: o pedido
vale por 7 dias e o dia é combinado entre profissional e cliente. Esse cuidado evita esvaziar uma cidade por
causa de um perfil que simplesmente não preencheu a disponibilidade.

## Ofício

O pedido pode ter um **ofício** (`Lead.oficio`, opcional — um id de `src/oficios/especialidades.ts`). Quando
**tem** ofício, só são candidatos os profissionais compatíveis:

- profissional **sem especialidade marcada** (generalista) casa com qualquer ofício;
- profissional marcado como **"pedreiro" (geral)** casa com qualquer ofício;
- senão, o ofício do pedido precisa estar entre as especialidades do perfil (`perfilOficios`).

Quando o pedido **não tem** ofício, não há filtro de ofício. A rota `/api/lead` **deriva o ofício do serviço
da calculadora** quando há correspondência confiável (`oficioDoServico`, em `src/oficios/especialidades.ts`);
serviços sem correspondência clara ficam **sem ofício** (null). Como generalista e "pedreiro (geral)" casam
com tudo, só é filtrado quem marcou especialidades estritas que excluem o ofício do pedido. A coluna
`Lead.oficio` é nula e aditiva (migração segura em produção).

## Alcance autorizado (consentimento)

O cliente autoriza o compartilhamento "com um profissional da sua cidade **ou de uma cidade próxima da
região**". Esse alcance é **congelado no pedido** (`Lead.alcanceKm`) no momento da criação, com o valor de
`ROTEAMENTO_RAIO_KM` vigente — e é esse valor, não o env do momento da distribuição, que a seleção e o envio
usam. Assim o pedido **nunca vai além do que o cliente consentiu**, mesmo que o operador mude o raio depois.

Pedidos **legados** (criados antes desta fase, `alcanceKm` nulo) e pedidos **nominais** ("Pedir orçamento a
[Nome]") ficam restritos à **mesma cidade** (alcance 0), honrando o texto que o cliente leu. UF sem cidade
definida também fica em 0 (não há sede/raio).

## Oferta paga: prazo de aceite de 2 h

A oferta paga (sem telefone) que **não recebe QUERO ESTE em 2 h** expira e o pedido **passa ao próximo
candidato**. Esse prazo é o `OFERTA_PRAZO_ACEITE_HORAS`. O limite é aplicado dos **dois lados**, de forma
atômica: o worker só expira uma oferta que ainda está `OFERECIDO` e não entrou em emissão (`CRIANDO`), e o
próprio QUERO ESTE recusa (sem cobrar) se chegar depois do prazo — assim não há corrida entre expirar e
emitir o Pix.

Importante: a partir do QUERO ESTE, a cobrança já emitida (estado `AGUARDANDO_PAGAMENTO`) **mantém o prazo de
24 h para pagamento** — o prazo de aceite de 2 h não encurta o prazo de pagamento. Pagamento confirmado
**depois** da expiração **não entrega** o contato: vai a revisão/estorno (comportamento atual).

## Teto diário

O teto de entregas de telefone por profissional em 24 h (`PEDIDOS_POR_DIA_MAX`) continua valendo e é aplicado
**sob a trava por profissional** (contando entregas confirmadas nas últimas 24 h mais as em voo), inclusive
nas entregas nominais — assim um lote concorrente não ultrapassa o teto. A oferta paga (sem telefone) não
entra no teto.

## Máximo de profissionais por pedido

Um pedido percorre no máximo **5 profissionais**. Depois disso ele fica **aguardando** até expirar nos 7 dias
(`JANELA_ENTREGA_DIAS`); não vai a mais ninguém. Quem recusou ou teve a oferta expirada **não recebe o mesmo
pedido de novo**.

## Idempotência e sem corrida

Um pedido **nunca** tem duas ofertas ativas ao mesmo tempo — garantido pelo índice parcial único de
`LeadDelivery` (um ativo por `leadId`). A distribuição é disparada logo após o consentimento (e também pelo
worker, que roda com frequência), de forma idempotente: a oferta sai em bem menos de 5 minutos.

## Variáveis de ambiente (novas nesta fase)

| Variável | Padrão | Faixa | Efeito |
| --- | --- | --- | --- |
| `ROTEAMENTO_RAIO_KM` | `40` | `0`–`80` | Raio (km) de busca por cidades vizinhas, **congelado em cada pedido novo na criação** (`Lead.alcanceKm`). Mudar o env afeta só os pedidos criados depois; os em andamento mantêm o alcance que o cliente consentiu. Valor fora da faixa ou inválido cai no padrão (fail-closed). `0` desliga as vizinhas (só a mesma cidade). |
| `OFERTA_PRAZO_ACEITE_HORAS` | `2` | `>0`–`24` | Horas para o profissional aceitar (QUERO ESTE) uma oferta paga antes de ela expirar e o pedido passar ao próximo. Não encurta o prazo de 24 h de pagamento de uma cobrança já emitida. |

## Dados de coordenadas

As coordenadas das sedes vêm de `src/lib/data/coordenadas.ts`, **gerado** a partir da base do IBGE
(`municipios.csv`, leitura local, sem rede) cruzada por código IBGE com `src/lib/data/cidades.ts`. Para
regerar (quando CIDADES mudar):

```
node scripts/gerar-coordenadas.cjs [caminho-do-municipios.csv]
```

O arquivo gerado é **versionado**; o CI não precisa do CSV. O script falha se faltar coordenada para alguma
cidade de CIDADES (dado incompleto não entra).
