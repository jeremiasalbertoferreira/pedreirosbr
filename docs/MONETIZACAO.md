# Monetização: AdSense, afiliados e medição

AdSense, afiliados e medição nascem **desligados**. Sem variável de ambiente, o site não carrega script de terceiros, não mostra anúncio, não mostra bloco de afiliado, não mostra banner de cookies e não grava medição. Fazer o deploy deste código não muda nada para o visitante, exceto: conteúdo novo nas calculadoras (explicações e perguntas frequentes), a política de cookies, as atualizações de privacidade e termos, a seção "em números" nas páginas de cidade e, na fase 18, as páginas de kits (`/materiais`), a página `/anuncie` e a lista de materiais do pedido.

**Exceção (fase 18):** a **lista de materiais do pedido** nasce **ligada** (`LISTA_COMPRAS_CLIENTE=on` por padrão; o dono aprovou). Ela não carrega script de terceiros nem depende de afiliado para existir — com afiliado ligado, ganha botões de loja; sem afiliado, mostra só a lista. Para desligar tudo que é dela, `LISTA_COMPRAS_CLIENTE=off`.

## Variáveis de ambiente

Todas são lidas no **build** (as páginas são estáticas). No Coolify: marcar como variável de build **e** de runtime; vale no próximo deploy. A única rota que lê no momento do pedido é `/ads.txt`.

| Variável | Padrão | Efeito |
|---|---|---|
| `ADSENSE_ENABLED` | `false` | Liga os anúncios. Só vale com as duas variáveis abaixo preenchidas e válidas. |
| `NEXT_PUBLIC_ADSENSE_CLIENT` | vazio | ID do editor (`ca-pub-…`). Com ele válido: `/ads.txt` passa a responder, e a meta `google-adsense-account` entra no `<head>` (verificação do site), mesmo com `ADSENSE_ENABLED=false`. |
| `NEXT_PUBLIC_ADSENSE_SLOT` | vazio | ID numérico do bloco de anúncio responsivo. |
| `AFILIADO_ML_MATT_TOOL` / `AFILIADO_ML_MATT_WORD` | vazio | Mercado Livre. Precisa dos dois. Copiar de um link gerado no painel de afiliados. |
| `AFILIADO_AMAZON_TAG` | vazio | Tag do Programa de Associados da Amazon (aceita também `TAG_AMAZON`). |
| `MEDICAO_ORIGEM_ENABLED` | `false` | Liga a medição de origem e cliques e o banner de consentimento correspondente. |
| `LISTA_COMPRAS_CLIENTE` | `on` | Lista de materiais do pedido (fase 18). `off` desliga a linha no WhatsApp, o bloco da confirmação e faz a página `/lista` responder 404. |

Valores inválidos são ignorados (o recurso fica desligado), nunca quebram a página.

## O que cada peça faz

- **Anúncio (`AdSlot`)**: aparece em calculadoras e nas páginas de kit (`/materiais/[servico]`), sempre depois dos blocos de texto e das perguntas frequentes, longe do formulário e do resultado (o botão "Calcular" e o resultado ficam no topo). Nunca na home, nas páginas de cidade, em formulários, na `/lista` nem em páginas noindex. O espaço é reservado (altura mínima) só depois do aceite, e antes de o anúncio chegar, para não haver salto de layout. Sem aceite de publicidade, nada é renderizado nem carregado.
- **Banner de consentimento (LGPD)**: aparece só se anúncio ou medição estiverem ligados. "Recusar opcionais" é tão visível quanto "Aceitar tudo". Escolha guardada no navegador por 180 dias; o rodapé tem "Preferências de cookies" para mudar. Retirar o aceite de publicidade recarrega a página.
- **Afiliados**: após calcular, o bloco "Materiais para esta obra" lista os materiais da própria conta, com links de **busca** no Mercado Livre e na Amazon (`rel="sponsored nofollow noopener noreferrer"`, nova aba), e o aviso de afiliado no próprio bloco. Sem tag configurada, o bloco não existe (nas calculadoras). O aviso base (`AVISO_AFILIADO`) **não** traz mais a frase da Amazon; ela (`AVISO_AMAZON`, "Como Associado da Amazon, ganhamos com compras qualificadas.") só aparece quando há link da Amazon no bloco — ver `avisoAfiliado(temAmazon)` em `src/lib/monetizacao/afiliados.ts`. Assim, com só o Mercado Livre ligado (estado atual), a frase da Amazon nunca é exibida.
  - **Onde aparece**: em todas as calculadoras de serviço (home, `/calculadoras/<slug>`, páginas de cidade `/pedreiro-em/*` e `/quanto-cobrar`) e nas de quantidade. A configuração é lida no build por `lerConfigMonetizacao()` em cada página e passada como `afiliados` à calculadora.
  - **Posição e botões**: o bloco vem logo abaixo do resultado (acima da lista longa de materiais e do pedido por WhatsApp). Cada item tem um botão de 44 px de altura: "Ver cimento no Mercado Livre" (o nome curto vem de `curto` em `MaterialBusca`).
  - **Termos de busca** (`src/lib/monetizacao/materiais.ts`): só o que se compra em loja online, em embalagem de venda. Cimento em saco de 50 kg, areia e brita em saco de 20 kg, vergalhão em barra de 12 m, tinta em lata de 18 L. Concreto usinado não vai para a busca: no muro, o cimento do concreto da cinta e das colunas é somado ao cimento do assentamento. As conversões para embalagem são **estimativas** e aparecem escritas no texto: areia 1,5 t/m³ e brita 1,45 t/m³ (as mesmas massas da calculadora de areia, brita e terra) e 350 kg de cimento por m³ de argamassa (o valor usual de partida da calculadora de concreto). Quando mudar um desses valores, mude a constante em `materiais.ts` e o texto da calculadora correspondente.
  - **Etiqueta por calculadora (preparado, desligado)**: hoje todo link usa `AFILIADO_ML_MATT_WORD`. `ETIQUETA_POR_CALCULADORA` em `src/lib/monetizacao/afiliados.ts` está vazio; para medir uma calculadora à parte no painel do Mercado Livre, crie a etiqueta no painel e acrescente `{ reboco: "etiqueta-criada" }` ali. Etiqueta fora do formato `[A-Za-z0-9_-]{1,60}` é ignorada e o link volta à da env. Não confirmei no painel se o `matt_word` precisa existir como etiqueta antes de ser usado.
- **Medição**: quatro eventos (`visita` uma vez por sessão com utm/referrer, `calculo`, `clique_afiliado`, `anuncio_exibido`), gravados em `EventoTrafego` (migration 0011, aditiva). `calculo` é "uma calculadora foi usada" (serviço ou quantidade): leva só a página e o nome da calculadora, nunca as medidas digitadas, e passa pelo mesmo canal com aceite e flag (a contagem `calculo` de `TerritoryEvent`, das calculadoras de serviço, continua separada e sem aceite). `clique_afiliado` leva parceiro, item (termo buscado), página e calculadora. Sem cookie, sem IP, sem identificador, só depois do aceite de medição, com limite por origem. Apagados após 13 meses pelo job interno.
- **Cliques em anúncio**: o Google não deixa o site ver cliques dentro do anúncio. Cliques e receita ficam no relatório do AdSense; aqui medimos só "anúncio exibido".

## Lista de materiais do pedido (fase 18)

Quem pede orçamento a partir de uma calculadora recebe a **lista de materiais estimada do próprio cálculo**, para comparar preço. É serviço ("guarde sua lista"), não venda; nada de pop-up ou insistência.

- **Como nasce**: no `POST /api/lead`, quando há cálculo, o servidor monta a lista com as **mesmas** funções da calculadora (`materiaisDoServico` / `materiaisDaQuantidade` em `src/lib/monetizacao/materiais.ts`), a partir das medidas que ele já valida. **Nunca** confia em lista vinda do navegador. A lista é gravada em `Lead.resultado.materiaisLista` e um token aleatório de 256 bits vai em `Lead.listaToken` (coluna nova, nula, única; migração aditiva `20261214220000_fase18_lead_lista_token`). Sem cálculo (link `/ir`, nominal, legado) → sem lista, nada muda.
- **Página `/lista/[codigo]`**: `codigo` é o token (nunca o id interno nem o código do pedido). `noindex,nofollow`, fora do sitemap, em `robots.txt` (`Disallow: /lista/`). **Não mostra nada pessoal** (sem nome, telefone, endereço ou descrição): só serviço, cidade/UF, data, a lista e os botões de loja, com o aviso de afiliado. Sem afiliado, mostra a lista sem botões. Token inválido/inexistente, pedido com mais de **60 dias** (`LISTA_COMPRAS_DIAS`), kill switch `off` ou pedido anonimizado pela retenção → **404**.
- **Confirmação no site**: bloco discreto "Sua lista de materiais" (reutiliza `MateriaisParaObra`) e o link "Guardar a lista", **abaixo** do botão de confirmar no WhatsApp, sem cor de destaque (`src/components/ListaConfirmacao.tsx`).
- **WhatsApp (só transacional)**: na resposta automática ao CONFIRMAR do cliente (`src/lib/verification.ts`, dentro da janela de 24 h aberta pela própria mensagem), acrescenta **uma única linha** com o link `/lista/<codigo>`, só quando há lista. Não é mensagem separada, não usa template, nunca é reenviada nem sai fora da janela, nunca vai a quem não confirmou e nunca a pedidos antigos.
- **E-mail**: fora de escopo. O projeto não coleta e-mail do cliente nem envia e-mail — nada disso foi criado nesta fase.
- **Medição**: cliques na página saem como `clique_afiliado` com `pagina = "/lista"` (o token **nunca** entra na medição — `sanitizarEventoTrafego` colapsa `/lista/<token>` em `/lista`). Quando a linha sai no WhatsApp, grava-se um `Evento` de negócio sem PII `lista_compras_oferecida` (`leadId`, `servico`).
- **Kill switch**: `LISTA_COMPRAS_CLIENTE` (padrão `on`; `off` desliga a linha, o bloco e a página). O dono aprovou ligar.

## Kits de materiais por serviço (fase 18)

Páginas indexáveis `/materiais/[servico]` (reboco, muro, pintura, telhado) e o índice `/materiais`. Cada kit tem três grupos — **Materiais** (com o consumo por m²/unidade da **própria** calculadora, citando as constantes de `src/lib/calc/engines.ts`/`materiais.ts`), **Ferramentas** e **EPI** —, botões de loja (mesmas regras dos afiliados), aviso de afiliado no bloco, CTA para a calculadora e para pedir orçamento, e FAQ curtas. Conteúdo em `src/lib/materiais-kit/conteudo.ts` (fonte única). SEO: título/descrição próprios, canonical, JSON-LD (`BreadcrumbList` + `ItemList` + `FAQPage`), entrada no sitemap, link da calculadora do serviço ("Ver o kit completo de <serviço>") e da `/lista`. O `AdSlot` pode aparecer (mesmas regras de hoje; desligado → nada). A etiqueta do ML por página de kit usa o mesmo mecanismo `ETIQUETA_POR_CALCULADORA` (a chave é o slug do serviço) — nada extra é preciso.

## Amazon pronta (sem ligar) — passo para ligar

Todas as superfícies de afiliado (calculadoras de serviço e de quantidade, `/lista`, `/materiais`) já mostram o botão da Amazon ao lado do Mercado Livre **quando** `AFILIADO_AMAZON_TAG` for válida, e nada da Amazon sem tag. Para ligar:

1. No Coolify, defina `AFILIADO_AMAZON_TAG` com a tag do Programa de Associados (formato `[A-Za-z0-9-]{3,40}`, ex.: `pedreirosbr-20`), marcando como variável de **build e de runtime** (as páginas são estáticas). Aceita também a variável antiga `TAG_AMAZON`.
2. Redeploy. Confira uma calculadora, uma `/lista` e um kit: o botão "na Amazon" aparece e a frase "Como Associado da Amazon…" passa a ser exibida (e some de novo se a tag for removida).

Hoje a conta da Amazon está bloqueada, então a tag fica vazia e nada da Amazon aparece. Nada aqui define tag nenhuma.

## Preço por tamanho da obra e extras do profissional (fase 19)

Ordem do dono (14/12/2026): a plataforma pode ganhar em mais pontos, **sempre entregando valor e sem
pressão**. Tudo é opcional, explicado antes, sem urgência falsa nem renovação automática escondida. Os
invariantes do modelo não mudam: 10 clientes grátis por profissional, assinatura de R$ 97/mês, ordem
grátis → crédito → assinatura → pago, nenhuma cobrança por contato antes dos grátis, telefone do cliente só
com direito.

### Preço por tamanho da obra (substitui o R$ 20 fixo por cliente)

O preço de um contato PAGO varia com o **porte** do pedido, derivado do sinal numérico que o servidor grava
em `Lead.resultado` (`valorMaxCentavos`/`areaM2`, ver `porteDoPedido` em `src/lib/proposta.ts`):

| porte   | faixa (estimativa da obra) | padrão |
|---------|----------------------------|--------|
| pequena | abaixo de R$ 1.500         | R$ 20 (`PRECO_PORTE_PEQUENO_CENTAVOS`) |
| média   | R$ 1.500 a R$ 4.999        | R$ 35 (`PRECO_PORTE_MEDIO_CENTAVOS`) |
| grande  | R$ 5.000 ou mais           | R$ 50 (`PRECO_PORTE_GRANDE_CENTAVOS`) |

Sem valor estimado, usa a área (≥ 100 m² grande, ≥ 30 m² média); sem sinal nenhum, pequena (conservador).
**Piso** = `PRECO_POR_CLIENTE_CENTAVOS` (R$ 20): nenhum porte fica abaixo. **Teto de segurança** por porte de
R$ 200 (um valor de env acima disso cai no padrão). O profissional **vê o porte e o preço antes de aceitar**
(a oferta mostra, ex.: "Obra média (estimativa entre R$ 1.500 e R$ 5.000): R$ 35 para receber o contato").

- `PRECO_POR_PORTE` (padrão **`on`**): `on` aplica o preço por porte a TODOS os contatos PAGO (sem holdout);
  `off` volta ao preço fixo `PRECO_POR_CLIENTE_CENTAVOS`, **idêntico ao de hoje**. Com `on`, o experimento
  `preco_por_porte` fica sem efeito (ver docs/EXPERIMENTOS.md).
- Ofertas/cobranças já emitidas **não são repreçadas** (vale o `LeadDelivery.valorCentavos` persistido).
- Assinatura e créditos **não mudam**: 1 crédito = 1 cliente de qualquer porte; o assinante recebe qualquer
  porte sem pagar por contato (ver docs/CREDITOS.md).
- Textos (páginas, mensagens, termos): a fonte única `src/lib/proposta.ts` passa a dizer "de R$ 20 a R$ 50
  por cliente, conforme o tamanho da obra (você vê o valor antes de aceitar)". Com `PRECO_POR_PORTE=off`,
  volta ao texto fixo.
- **Aviso de novidade** (dentro do produto, sem disparo): (a) uma linha a mais na primeira oferta PAGA de
  cada profissional cadastrado **antes de 15/12/2026** (marcador durável `Professional.avisoPrecoPorteEm`,
  sem PII, só em texto livre dentro da janela); (b) banner discreto no painel do profissional e em
  `/para-pedreiros` por 30 dias a partir da mudança (`avisoPrecoPorteVigente`).

### Extras pagos opcionais do profissional

Três compras **opcionais**, por Pix avulso pelo **mesmo fluxo Asaas** (cliente por `externalReference=`
`professionalId`, etapa de CPF/CNPJ), sem renovação automática. Não são cobrança por contato — o profissional
pede por comando (EXTRAS lista; DESTAQUE/PRIORIDADE/SELO pedem, com confirmação por SIM) — e por isso podem
ser pedidos antes mesmo dos grátis. Modelo `ExtraCompra` (migração aditiva); `externalReference` da cobrança
é `extra:<id>`; o webhook só ativa com correspondência **estrita** (paymentId, customer, valor, ambiente),
senão REVIEW. Só emite com a cobrança automática habilitada e o disjuntor não pausado.

| Extra | Preço | Duração | Efeito |
|---|---|---|---|
| Destaque na cidade (`EXTRA_DESTAQUE_CENTAVOS` 2900) | R$ 29 | 30 dias | perfil aparece primeiro em `/pedreiro-em/<cidade>`, com o rótulo "Destaque"; ordem gira por dia; máx. 3 por cidade (`EXTRA_DESTAQUE_MAX_CIDADE`); exige perfil publicado; não muda roteamento. |
| Prioridade no raio (`EXTRA_PRIORIDADE_CENTAVOS` 4900) | R$ 49 | 30 dias | entre os profissionais já aptos, recebe a oferta antes dos demais; nunca torna apto quem não é, nunca muda preço; não afeta nominal/próprio. |
| Selo "Identidade conferida" (`EXTRA_SELO_CENTAVOS` 1900) | R$ 19 | enquanto o cadastro ativo | após o pagamento entra na fila do operador; aprovado → selo no perfil/cidade; recusado → `REEMBOLSO_PENDENTE` (estorno manual). |

Outras envs: `EXTRAS_PROFISSIONAL` (padrão `on`; `off` desliga oferta e emissão — extras já pagos continuam
valendo), `EXTRA_DURACAO_DIAS` (30). Comprar de novo um extra ativo **estende a partir do fim atual** (não
sobrepõe). Expiração e cancelamento de cobrança não paga em 24 h rodam no worker (`expirarExtras`). Ver
docs/ATIVACAO_COBRANCA.md e docs/OPERACAO_FINANCEIRA.md.

## Como ler a medição (SQL, somente leitura)

```sql
-- Visitas por origem, últimos 30 dias (só quem aceitou a medição)
SELECT coalesce(origem, referrerHost, 'direto') AS origem, count(*)
FROM "EventoTrafego" WHERE tipo = 'visita' AND "createdAt" > now() - interval '30 days'
GROUP BY 1 ORDER BY 2 DESC;

-- Cliques em afiliado por parceiro e calculadora
SELECT parceiro, calculadora, count(*) FROM "EventoTrafego"
WHERE tipo = 'clique_afiliado' AND "createdAt" > now() - interval '30 days' GROUP BY 1, 2 ORDER BY 3 DESC;
```

```sql
-- Funil por página: cálculos e cliques em afiliado (só quem aceitou). Mostra em qual tipo de página o bloco rende.
SELECT pagina, count(*) FILTER (WHERE tipo = 'calculo') AS calculos,
       count(*) FILTER (WHERE tipo = 'clique_afiliado') AS cliques
FROM "EventoTrafego" WHERE tipo IN ('calculo', 'clique_afiliado') AND "createdAt" > now() - interval '30 days'
GROUP BY 1 ORDER BY 2 DESC;
```

Como só conta quem aceitou, os números são uma **amostra** (não o total de visitas). Para o total, use o Search Console e os relatórios do AdSense/afiliados.

## Passo a passo para ligar (nenhum item é feito por este PR)

1. **Search Console / noindex**: a leitura de 6/12/2026 e a recomendação (`lista` + as duas listas) estão na seção abaixo e em `docs/OPERACAO.md`. Só ligar no Coolify depois de revisar; o código continua em `off`. Fazer isso **antes** de pedir o AdSense.
2. **AdSense**: cadastrar o site, pegar o `ca-pub-…`, criar um bloco de anúncio responsivo e pegar o ID. Preencher `NEXT_PUBLIC_ADSENSE_CLIENT` primeiro (gera `/ads.txt` e a meta de verificação), pedir a revisão, e só depois de aprovado preencher `NEXT_PUBLIC_ADSENSE_SLOT` e `ADSENSE_ENABLED=true`.
3. **Afiliados**: cadastro no programa de afiliados do Mercado Livre e no Programa de Associados da Amazon (exigem cadastro em nome do titular; a Amazon pode exigir vendas qualificadas nos primeiros 180 dias para manter a conta). Preencher as variáveis.
4. **Medição**: `MEDICAO_ORIGEM_ENABLED=true` junto com a ativação dos anúncios ou dos afiliados.
5. **Textos**: revisar os textos marcados abaixo.
6. Redeploy e conferir: `/ads.txt`, o banner, uma calculadora, o bloco de materiais e a política de cookies.

Para desligar tudo: esvaziar as variáveis e redeploy. Nada no banco precisa ser desfeito; a tabela `EventoTrafego` pode ser removida com `DROP TABLE "EventoTrafego";`.

## Textos para revisão (pt-BR, rascunho)

- `/politica-de-privacidade`: seção "Cookies, publicidade, afiliados e medição" (comentário `REVISAR` no código) e a frase do fornecedor.
- `/politica-de-cookies`: página nova inteira (tabelas, prazos de 180 dias e 13 meses, texto sobre o Google).
- `/termos`: parágrafo sobre publicidade e links de afiliados.
- Aviso de afiliado (`AVISO_AFILIADO` em `src/lib/monetizacao/afiliados.ts`) e a frase da Amazon (`AVISO_AMAZON`, "Como Associado da Amazon, ganhamos com compras qualificadas"), exibida só quando há link da Amazon (conferir a redação exigida no contrato da Amazon).
- Textos legais da lista de materiais do pedido e dos kits (fase 18): trechos marcados `REVISAR` em `/termos` e `/politica-de-privacidade`.
- Banner de cookies (`src/components/ConsentimentoCookies.tsx`).
- Perguntas frequentes e dicas: `src/lib/quantidades/conteudo.ts` e `src/lib/conteudo/servicos.ts`. Nenhum preço ou estatística externa foi usado; uma exceção a conferir: os intervalos de espelho e piso da ABNT NBR 9050 citados em "escada".

## Riscos e limites conhecidos

- **Mercado Livre**: o programa de afiliados prefere links gerados pelo painel e, segundo material de terceiros, links de página de busca podem não gerar comissão. Os parâmetros `matt_tool`/`matt_word` não são documentados oficialmente. Esta versão usa busca por ser o que dá para montar sem catálogo; se não render, o próximo passo é trocar por links de produtos específicos escolhidos à mão.
- **Amazon**: a busca com `tag=` é aceita pelo programa. A Amazon exige o aviso de associado perto dos links (já incluído).
- **Consentimento**: banner próprio, sem plataforma de gestão certificada (CMP). Para o público do Brasil e anúncios, isso é o que a LGPD pede; se o site passar a receber tráfego da União Europeia, do Reino Unido ou da Suíça, o Google exige uma CMP certificada para anúncios personalizados.
- **Dados**: a medição é amostra (só quem aceitou) e não é auditável como analytics completo.

## Recomendação de noindex (leitura do Search Console em 6/12/2026)

Propriedade: prefixo de URL `https://pedreirosbr.com.br/`, conta `jeremiasalbertoferreira@gmail.com` (dono). Período **finalizado**: 6/9/2026 a 3/12/2026 (o Google atrasa 2 a 3 dias). Horários abaixo no horário de Brasília.

### O que o Search Console mostrou

Totais da propriedade: **1.594 cliques**, **130.677 impressões**, CTR **1,22%**, posição média **5,91**.

Por tipo de página (filtro por URL; a soma dos cliques dá 1.595, 1 a mais que o total da propriedade, diferença normal da agregação do Google):

| Tipo | Cliques | Impressões | CTR | Posição |
|---|---:|---:|---:|---:|
| Cidades (`/pedreiro-em/`) | 1.545 | 107.525 | 1,44% | 5,31 |
| Calculadoras (`/calculadoras`) | 36 | 23.387 | 0,15% | 8,68 |
| Home | 7 | 257 | 2,72% | 8,99 |
| Guias (orçamento, para-pedreiros, contato, quanto-cobrar, metodologia, exclusão, termos) | 7 | 204 | 3,43% | 9,85 |

As páginas de cidade concentram **97% dos cliques**. Das 851 cidades do site, 818 tiveram impressão na URL canônica, 455 tiveram pelo menos 1 clique (1.545 cliques no total) e 33 não apareceram no período. Houve também 1 impressão numa URL com typo (`/pedreiro-en/senador-canedo-go`), fora do site.

O tráfego cresceu no fim do período: em setembro, 11,8 cliques/dia; em outubro, 11,6; em novembro, 24,9; nos 3 dias finalizados de dezembro, 64 cliques/dia e cerca de 5.400 impressões/dia. A leitura antiga de agosto (17% das URLs do sitemap indexadas, 1 clique em 14 dias) está superada.

Sitemap `https://pedreirosbr.com.br/sitemap.xml`: enviado em 19/11/2026 às 23:50, última leitura em 30/11/2026 às 4:09, 0 erros, 0 avisos, 878 URLs enviadas. O campo "indexadas" da API veio 0, mas isso não confere com a inspeção nem com as impressões — tratar como dado inválido.

Inspeção de URL (amostra): **15 de 16 páginas de cidade** e **as 5 calculadoras** (muro, reboco, areia-brita-e-terra, tijolos-e-blocos, concreto) estavam "Enviada e indexada", com canonical igual ao que o site declara. A exceção foi `/pedreiro-em/barra-mansa-rj` (uma das 33 cidades sem impressão): "Detectada, mas não indexada no momento".

Calculadoras têm impressão (consultas longas de quantidade, muitas em posição ruim) e pouco clique. O CTR baixo não é motivo para noindex delas.

### Valor recomendado (ainda não ligar)

- `SEO_NOINDEX_CIDADES=lista` — é o modo que funciona hoje, porque `sem-conteudo` precisa de `DATABASE_URL` no **build**, e o banco só está no runtime; nesse caso o fail-safe deixa tudo indexado. Ver `docs/OPERACAO.md`.
- `SEO_INDEX_CIDADES_SEMPRE`: as **495** cidades com ≥ 1 clique ou ≥ 50 impressões no período. Lista em `docs/seo-index-cidades-sempre.txt`. Protege **1.545 cliques** e **103.407 impressões** (96% das impressões de cidade). Inclui 40 cidades ainda sem clique, mas com 50 impressões ou mais (3.559 impressões no total; ex.: Itapetininga, Boa Vista, Toledo, Santo André).
- `SEO_NOINDEX_CIDADES_LISTA`: as **356** cidades restantes (0 clique e < 50 impressões). Lista em `docs/seo-noindex-cidades-lista.txt`. No período: **0 cliques** e **4.119 impressões**. O noindex só vale no próximo deploy, e o Google pode levar semanas para tirar a URL do índice.

Não use `sem-conteudo` sozinho: quase todo o tráfego vem de páginas de cidade, e a maior parte provavelmente ainda não tem "conteúdo próprio" no banco. Sem a lista `SEMPRE`, o modo apagaria os 1.545 cliques. Quando o banco puder ser lido no build, dá para passar a `sem-conteudo` **mantendo** a mesma `SEO_INDEX_CIDADES_SEMPRE`.

Nada disso foi aplicado no Coolify. O padrão do código continua `off`. Para montar o valor das variáveis: `grep -v '^#' docs/seo-index-cidades-sempre.txt | paste -sd, -` (o mesmo para a lista de noindex).


## Anúncios próprios contextuais (fase 20)

Além de AdSense e afiliados, o site tem uma **vitrine de anúncios autoatendida** para lojas/marcas de obra
(patrocínio local, patrocínio de categoria e CPC), sempre identificada como "Patrocinado" e sem dado pessoal
de cliente. É uma frente separada, atrás de `ADS_HABILITADO`/`ADS_COBRANCA_HABILITADA`, que nunca altera a
escolha de profissional, o roteamento, os preços ao pedreiro nem as calculadoras. Ver **docs/ANUNCIOS.md**.
