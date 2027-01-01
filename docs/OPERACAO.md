# PedreirosBR — operação e limites desta versão

Responsável informado: JEAFEX Tecnologia Ltda., CNPJ 64.368.760/0001-39, contato@jeafex.com.br.

## Fluxo

1. A consulta à calculadora e a geração de PDF não exigem telefone.
2. Pedidos de cópia por WhatsApp geram um link de confirmação de 30 minutos. O cadastro só se confirma quando a mensagem assinada pela Meta vem do próprio número.
3. Compartilhar telefone e pedido com um profissional exige autorização separada, enviada na própria mensagem de confirmação ("AUTORIZO CONTATO"). Cada pedido vai a um único profissional. Se não houver profissional apto, o pedido fica disponível por 7 dias e depois é marcado `EXPIRED` pelo worker: não é mais entregue, mas continua contando no histórico.
4. **Modelo (desde 08/12/2026).** Não se vende mais "vaga exclusiva por cidade". O pedreiro tem perfil grátis e recebe contatos de clientes (opt-in `recebePedidos`): os primeiros `PEDIDOS_GRATIS_LIMITE` grátis, depois por cliente (`PRECO_POR_CLIENTE_CENTAVOS`) ou assinatura (`ASSINATURA_VALOR_CENTAVOS`). A oferta antiga (convite da fila + cobrança de vaga) está **travada em `false` no código** (a flag `OFERTA_VAGA_CIDADE_ENABLED` é ignorada); o código legado fica dormente só para honrar assinaturas já existentes. Ver `docs/ATIVACAO_COBRANCA.md` e `src/lib/proposta.ts`.
5. Mensagens ficam na outbox. `SENT` significa aceitação pela API; `DELIVERED` depende de callback. Callbacks antecipados são persistidos e reconciliados.

## Configuração

Segredos ficam no Coolify, nunca no Git. `WHATSAPP_TOKEN`, `WHATSAPP_APP_SECRET`, `WHATSAPP_PHONE_NUMBER_ID` e `WHATSAPP_VERIFY_TOKEN` são independentes. O PIN de registro deve permanecer no cofre do operador, não é usado pela aplicação em runtime.

Callback: `https://pedreirosbr.com.br/api/whatsapp/webhook`, campo `messages`, objeto `whatsapp_business_account`. Assinar o aplicativo na WABA exclusiva do PedreirosBR após validar o callback.

Worker no agendador do Coolify, dentro do container da aplicação, a cada minuto: `node /app/scripts/run-jobs.cjs`. O script lê `INTERNAL_JOB_TOKEN` do ambiente e chama o endpoint local. Não coloque tokens em comandos ou logs.

Health: `/api/health`, com consulta ao banco. Resposta 200 não comprova funcionamento da Meta ou Asaas.

## Cobranças

Oferta antiga (vaga por cidade, R$ 97/mês): **travada em `false` no código** — `ofertaVagaCidadeHabilitada()` retorna sempre `false` e a variável `OFERTA_VAGA_CIDADE_ENABLED` é **ignorada** (não reativa a venda de vaga por deploy). O código legado permanece dormente só para honrar assinaturas já existentes (webhook/cancelamento compartilhados). `ASAAS_ENV` deve ser explícito. Nunca usar a chave de produção para teste de cobrança. A cobrança por cliente e a assinatura (sem vaga) são o modelo atual.

Falhas financeiras ambíguas permanecem em `CREATING`/`REVIEW`. Não apague esses registros para tentar novamente. Verifique a assinatura no provedor antes de qualquer ajuste.

## Atendimento e manutenção

- Cancelamento e pedidos de privacidade são atendidos por e-mail. A página não promete exclusão automática. O operador deve conferir titularidade, cancelar no provedor quando aplicável, atualizar registros locais e responder ao solicitante.
- `SENDING` abandonado e `REVIEW` exigem análise; não reenviar cegamente após timeout. A outbox não prova entrega sem callback.
- O token de sistema foi gerado com validade limitada; programar rotação antes do vencimento e testar novo token antes de substituir o anterior.
- O backup pré-publicação foi restaurado em container isolado em 08/09/2026. Uma restauração comprovada não substitui backup recorrente, retenção e simulação periódica.
- Calculadoras são estimativas preliminares, não cotações locais ou projeto técnico. Coeficientes ainda precisam de homologação técnica antes de alegações de precisão.
- As páginas de privacidade e termos descrevem o funcionamento informado; revisão jurídica e rotina operacional continuam necessárias.

## Validação

`TEST_DATABASE_URL` deve apontar exclusivamente para `127.0.0.1/pedreirosbr_safety`. Aplicar migrations no banco descartável, gerar Prisma Client e executar `node --test tests/safety.test.cjs`. Rede de Meta/Asaas é simulada nesse conjunto; não usar variáveis reais nos testes.

Em 08/09/2026: 30 testes passaram, incluindo confirmação de titularidade, consentimento, concorrência na fila e reserva, duplicação de webhooks, callbacks fora de ordem e bloqueio de cobranças repetidas. O PDF de três páginas foi revisado visualmente e mostra centavos. A Meta confirmou a linha como `CONNECTED/CLOUD_API`; o usuário confirmou o recebimento do template de teste.

Estas evidências não significam que pagamentos, operação comercial, cancelamento e todos os fluxos em produção já estejam homologados.

## Atualização de segurança — 08/09/2026

- Next.js e eslint-config-next atualizados para 16.3.4; sharp 0.35.4 e deepmerge-ts 8.0.0 fixados por override, com Prisma generate/migrate e testes de integração para verificar compatibilidade.
- Dependências transitivas DOMPurify, nanoid, brace-expansion e js-yaml atualizadas dentro das versões compatíveis. Auditoria completa do lockfile: zero vulnerabilidades conhecidas naquele momento; isso não é garantia de ausência de falhas.
- Boletins: https://github.com/advisories/GHSA-2xp9-vwfh-vxw4 e https://github.com/advisories/GHSA-ggr8-5vv4-36mx.
- Outbox consulta o relógio UTC do PostgreSQL para selecionar mensagens vencidas. O 31º teste cobre relógio da aplicação atrasado e preservação de agendamentos futuros.
- DATABASE_URL, ASAAS_API_KEY e ASAAS_WEBHOOK_TOKEN devem ser exclusivamente runtime no Coolify, assim como os segredos Meta. Build e Prisma generate foram validados sem DATABASE_URL.
- Imagens e caches antigos podem conter argumentos de build legados. A correção da configuração não apaga cópias históricas; revisar acesso e rotacionar as credenciais afetadas de forma coordenada antes da ativação financeira.

## Atualização da auditoria — 19/11/2026

Correções aplicadas a partir do parecer de auditoria de 19/11/2026. Cada item tem teste em `tests/safety.test.cjs` ou `tests/seo.test.cjs`.

- **Nono dígito.** Telefones são guardados e comparados na forma canônica (DDD + 9 + 8 dígitos). A Meta costuma identificar celulares de fora dos DDDs 11–19, 21, 22, 24, 27 e 28 sem o nono dígito; antes disso a confirmação falhava nesses casos. As respostas continuam indo para o identificador que a Meta enviou.
- **Fila.** Convite sem resposta expira em 48 h (variável opcional `FILA_CONVITE_HORAS`) e o profissional passa a `expirado`; a vez segue para o próximo. Quem já tem cobrança ou vaga reservada não expira por esse prazo. `expirado` e `recusado` voltam ao fim da fila ao se cadastrar de novo, e recebem um novo convite.
- **Recusa.** Só a resposta isolada (SAIR, PARAR, NÃO, NÃO QUERO) tira da fila. Outras frases recebem uma orientação por hora.
- **Outbox.** Recusa temporária declarada pela Meta (HTTP 429 ou 5xx com objeto de erro) é repetida após 1, 5 e 30 minutos; depois disso, `REVIEW`. Timeout, erro de rede e resposta sem identificador continuam indo direto para `REVIEW`, sem repetição.
- **Limites públicos.** `/api/lead` e `/api/profissional`: 20 por hora por origem, além do limite por telefone. `/api/evento`: 120 por hora por origem e 600 por hora por território. A origem é a última entrada de `X-Forwarded-For` (a que o proxy do Coolify acrescenta) e só entra em uma chave gravada como hash. Se um CDN for colocado na frente do site, essa leitura precisa ser revista.
- **Evento.** O nome do território vem da base interna e `meta` aceita apenas os campos que o site envia.
- **Retenção.** Pedido nunca confirmado pelo WhatsApp é apagado em 7 dias pelo worker. O prazo de guarda dos confirmados continua sem definição e depende de decisão do responsável.
- **Diagnóstico.** `/api/internal/operations` passa a listar vaga reservada há mais de 5 dias sem nenhuma fatura registrada.
- **Dependências.** Next.js e eslint-config-next 16.4.6; sharp 0.35.5 por override; `npm audit` sem itens conhecidos naquele momento. O otimizador de imagens foi desligado (`images.unoptimized`), porque o site não usa `next/image`.
- **CI.** `.github/workflows/ci.yml` roda lint, tipos, migrations, testes, build e `npm audit` em todo pull request e em `main`. O Coolify publica a partir de `main`; para o CI valer como trava, alterações devem entrar por pull request.

Não alterado nesta rodada, por depender de decisão do responsável ou de acesso que a aplicação não tem: backup recorrente do banco fora da VPS, alerta automático para itens em revisão, retorno de assinante cancelado à fila, prazo de guarda dos cadastros confirmados e visibilidade do repositório.

## Calculadoras de quantidade — lote 1 (19/11/2026)

Doze calculadoras em `/calculadoras/<slug>`, definidas em `src/lib/quantidades/index.ts`: tijolos e blocos, concreto, pisos e azulejos, telhas, inclinação de telhado, escada, metros quadrados, drywall, areia/brita/terra, contrapiso, forro de PVC e cerca.

- São contas geométricas, sem preço, sem fator por estado, sem rede e sem coleta de telefone.
  Com a medição de origem ligada e só depois do aceite do visitante, o uso da calculadora é contado (nome da calculadora e página, nunca as medidas digitadas); ver `docs/MONETIZACAO.md`.
- Todo número que depende de produto (telhas por m², consumo de cimento, densidade do rejunte, tamanho de rolo) é campo editável com um valor usual de partida. Nenhum é apresentado como norma.
- Cada página publica a fórmula, um exemplo calculado no servidor e o que a conta não considera.
- O botão "Enviar lista pelo WhatsApp" abre o WhatsApp do próprio visitante, sem número de destino, com a lista e o endereço da calculadora.
- Para criar outra: acrescentar um item em `QUANTIDADES` e um teste com valor conferido à mão em `tests/quantidades.test.cjs`. Página, sitemap, listagens e `llms.txt` saem do registro.

No mesmo lote, o pedido por WhatsApp das calculadoras de preço passou a oferecer a escolha da cidade para quem calculou só com a referência do estado. A cidade continua opcional, porque a base tem 851 municípios.

## Páginas de cidade: título, descrição e calculadora no lugar (19/11/2026)

Motivo, pelos dados do Search Console (propriedade `https://pedreirosbr.com.br/`, ativa desde julho):

| Linha de base | Últimos 28 dias até 17/11/2026 | 28 dias anteriores |
|---|---|---|
| Cliques | 481 | 298 |
| Impressões | 39,1 mil | 23,1 mil |
| CTR | 1,2% | 1,3% |
| Posição média | 5,6 | 5,7 |

- Quase todo o tráfego entra pelas páginas `/pedreiro-em/<cidade>`; 860 páginas indexadas, sem ação manual.
- As buscas visíveis são de dois tipos: contratar ("pedreiro fortaleza", "pedreiros perto de mim") e preço ("valor da diária de um pedreiro em curitiba"). Nas de preço o site aparecia entre a 4ª e a 8ª posição com CTR perto de 0,5%.

O que mudou:

- Título: `Pedreiro em <cidade> (<UF>): diária estimada de R$ X a R$ Y`, sem o sufixo do site. O começo do título foi mantido.
- Descrição: começa por "Valor da diária de pedreiro em <cidade>: estimativa de R$ X a R$ Y, referência de <UF>".
- Os números são os mesmos da página e seguem marcados como estimativa estadual. Os avisos da página não mudaram.
- A calculadora passou a ficar dentro da página de cidade, com a cidade já escolhida, o que torna o pedido por WhatsApp encaminhável sem passo extra.
- Bloco para o profissional da cidade entrar na fila.

Como medir: comparar CTR e cliques das páginas de cidade no Search Console três a quatro semanas depois da publicação, contra a linha de base acima. Se a posição média piorar de forma clara, o título anterior está no histórico do Git.

## Noindex controlado das páginas de cidade (05/12/2026)

Mecanismo pronto e **desligado**. As 851 páginas `/pedreiro-em/<cidade>` são quase iguais e o Google pode tratá-las como conteúdo raso. A decisão de ligar só deve ser tomada depois de ler o Search Console.

Variáveis (lidas no **build**; no Coolify, marcar como variável de build):

| Variável | Valores | Efeito |
|---|---|---|
| `SEO_NOINDEX_CIDADES` | `off` (padrão), `sem-conteudo`, `lista` | Ausente, vazio ou valor desconhecido = `off`: nada muda e o banco não é consultado. |
| `SEO_NOINDEX_CIDADES_LISTA` | slugs separados por vírgula | Modo `lista`: só essas cidades recebem noindex. Modo `sem-conteudo`: noindex forçado, somado às cidades sem conteúdo. |
| `SEO_INDEX_CIDADES_SEMPRE` | slugs separados por vírgula | Nunca recebem noindex, em qualquer modo (vence as outras duas). |

Slugs das listas são normalizados (espaços e maiúsculas) e só valem os de cidades existentes (bairros com `/` são ignorados nas listas).

Escopo: o mecanismo vale só para a página da cidade (`/pedreiro-em/<cidade>`) e a entrada dela no sitemap. Nenhuma outra página muda (hoje não há rota pública de bairro).

Ordem de decisão por cidade: `off` → index; está em `SEO_INDEX_CIDADES_SEMPRE` → index; modo `lista` → noindex só se estiver na lista; modo `sem-conteudo` → noindex se estiver na lista ou se não tiver conteúdo próprio.

Regra "sem conteúdo próprio": a cidade **tem** conteúdo próprio se existir no banco qualquer um destes sinais para o slug:

1. `Territory.paginaAtiva = true` da cidade **ou de um bairro dela** (o organismo cruzou o limiar de substância);
2. `TerritorySeat` da cidade, enquanto a vaga existir (paga ou ainda aguardando pagamento; a vaga é apagada quando a reserva cai ou a assinatura é cancelada);
3. `Professional` com `verifiedAt` preenchido (profissional confirmado pelo WhatsApp);
4. `Lead` com `verifiedAt` preenchido (pedido confirmado).

Todo `territorySlug`/`slug` lido do banco é reduzido ao slug da cidade (`osasco-sp/jardim-rosa` → `osasco-sp`), para atividade em bairro contar para a cidade. Profissional e pedido sem `verifiedAt` não contam, para spam não "comprar" indexação. Hoje a página não exibe esses dados: a regra usa atividade real como sinal de que a cidade merece ficar no índice. Consequência consciente: em `sem-conteudo`, o `<meta robots>` público revela, de forma indireta, quais cidades têm atividade (sem dado pessoal).

Fail-safe (sempre index, com `console.error` no log do build):

- qualquer erro ao consultar o banco, inclusive banco inacessível ou ausência de `DATABASE_URL` no build;
- consulta que passa de 10 s;
- anomalia: nenhuma de 50 ou mais cidades consultadas tem conteúdo (banco vazio ou errado, como staging ou restore).

Nunca desindexar por falha. As cidades forçadas por `SEO_NOINDEX_CIDADES_LISTA` continuam noindex.

Com noindex ativo para uma cidade: a página continua respondendo 200, com o mesmo conteúdo e o mesmo canonical, ganha `<meta name="robots" content="noindex, follow">` e sai do `sitemap.xml`.

Quando vale: página e sitemap continuam **estáticos**, gerados no `next build` (sem ISR). A decisão é tomada no build e fica fixa até o próximo deploy:

- As três variáveis precisam chegar ao build. O `Dockerfile` declara `ARG` para elas; no Coolify, marcar como variável de build. Só como variável de runtime elas **não têm efeito** (fica `off`).
- Mudar uma variável só vale no próximo deploy, e vale para as 851 páginas e o sitemap ao mesmo tempo. Página e sitemap usam a mesma consulta (uma por processo de build), então não divergem.
- Cada deploy repete a decisão com a configuração da vez; não há oscilação entre deploys.
- Modo `sem-conteudo`: precisa de `DATABASE_URL` acessível **no build**, o que hoje contraria a regra acima de manter `DATABASE_URL` só em runtime. Na configuração atual, ligar `sem-conteudo` cai no fail-safe (tudo indexado, só a lista forçada recebe noindex, `console.error` no log do build). Usar `sem-conteudo` exige primeiro decidir, à parte, expor o banco ao build. Se isso for feito, o retrato do banco é o do momento do build: uma cidade que ganha conteúdo só volta ao índice no próximo deploy. O modo prático hoje é `lista`.
- Em `off` (padrão), o build é o mesmo de antes: nenhuma consulta, nenhuma regeneração em runtime e o mesmo `Cache-Control`.

Por que não ISR: com `revalidate`, as 851 páginas passariam a ser renderizadas no servidor com o ambiente de produção (ex.: `OFICIO_SLUG`, flags lidas por componentes), e não com o do build, o que mudaria a página mesmo em `off`.

Prazo no Google: o noindex só é lido quando o Google rastreia a URL de novo, e tirar a URL do sitemap ao mesmo tempo torna esse recrawl mais lento (os links internos compensam em parte). A saída do índice pode levar semanas. Acompanhar pelo relatório "Excluída pela tag noindex" no Search Console.

Antes de ligar:

- A leitura do Search Console de 6/12/2026 e a recomendação (`lista` + 495 em `SEO_INDEX_CIDADES_SEMPRE` + 356 em `SEO_NOINDEX_CIDADES_LISTA`) estão em [docs/MONETIZACAO.md](./MONETIZACAO.md) e nas listas `docs/seo-index-cidades-sempre.txt` e `docs/seo-noindex-cidades-lista.txt`. As páginas de cidade concentram 97% dos cliques (1.545 de 1.594, de 6/9 a 3/12/2026); não ligar `sem-conteudo` sem a lista `SEMPRE`.
- O modo prático hoje continua sendo `lista` (o `sem-conteudo` precisa do banco no build).
- Com o modo ligado, `scripts/check-public-seo.cjs` (que espera 866 URLs) precisa de ajuste.

Como reverter: `SEO_NOINDEX_CIDADES=off` (ou remover a variável de build) e fazer redeploy. Sem migration, sem dados alterados.

## Monetização

AdSense, afiliados e medição de origem ficam desligados por padrão. Variáveis, passo a passo para ligar e como ler a medição: [docs/MONETIZACAO.md](./MONETIZACAO.md).

## Lista de materiais do pedido e kits (fase 18)

A lista de materiais do pedido nasce **ligada** (o dono aprovou). Para **desligar** tudo que é dela — a linha no WhatsApp, o bloco da confirmação no site e a página pública — defina no Coolify `LISTA_COMPRAS_CLIENTE=off` (build e runtime) e redeploy. Com `off`, a página `/lista/[codigo]` passa a responder 404 mesmo para pedidos que já tinham token.

A página `/lista/[codigo]` é `noindex,nofollow`, está em `Disallow: /lista/` no `robots.txt` e fica fora do sitemap; o `codigo` é um token aleatório de 256 bits (nunca o id do pedido). A lista fica disponível por 60 dias a partir do pedido (`LISTA_COMPRAS_DIAS` em `src/lib/lista-compras.ts`) e some quando a retenção LGPD anonimiza o pedido. Os kits `/materiais/[servico]` e o índice `/materiais` são páginas indexáveis de conteúdo próprio e não têm variável para desligar (são conteúdo, como as calculadoras). A página `/anuncie` ("Anuncie / Seja parceiro") é estática, indexável, sem formulário e não coleta dado pessoal. Detalhes em [docs/MONETIZACAO.md](./MONETIZACAO.md).

## Disjuntor da cobrança (fase 6)

Decisão do dono (08/12/2026): a cobrança **continua ligada**. O disjuntor só existe para pausar rápido se
preciso. Padrão (nada setado) = cobrança normal.

Duas formas de pausar, que convergem numa **única decisão** (dobrada em `cobrancaAutomaticaHabilitada`,
na réplica `cobrancaLigada` de `pedidos.ts` e em `modeloPorClienteAtivo` de `proposta.ts`):

- **Env `COBRANCA_DISJUNTOR_PAUSADA=true`** — pausa dura, imediata e durável (sobrevive a restart). Para
  uma parada garantida por deploy.
- **Ao vivo, sem redeploy** — POST autenticado (mesmo token do worker) em `/api/internal/operations`:

  ```sh
  curl -X POST https://pedreirosbr.com.br/api/internal/operations \
    -H "authorization: Bearer $INTERNAL_JOB_TOKEN" -H 'content-type: application/json' \
    -d '{"acao":"pausar_cobranca","operador":"jeremias"}'
  # retomar:
  curl -X POST ... -d '{"acao":"retomar_cobranca","operador":"jeremias"}'
  ```

  Grava quem/quando em `SystemState` (`cobranca:disjuntor`). O estado atual aparece no GET de
  `/api/internal/operations` em `cobrancaDisjuntor`.

Pausado: nenhuma cobrança **nova** é emitida (avulsa ou assinatura nova) e o profissional além do limite
grátis **não** recebe oferta paga (igual a "billing desligado"). Cobranças **já emitidas** seguem
conciliando pelo webhook e, se pagas no prazo, entregam. Cancelamentos e conciliação continuam funcionando.
Páginas e mensagens ficam honestas: dizem que a cobrança está **temporariamente pausada** (fonte única em
`src/lib/proposta.ts`). Os clientes grátis seguem iguais.

Nota de processo único: o estado ao vivo fica num cache do processo, recarregado a cada tick do worker e no
toggle. Após um restart frio, páginas que só leem texto podem levar poucos segundos até o primeiro
tick/weebhook aquecer o cache; o caminho de emissão sempre recarrega antes de decidir. Para uma pausa
garantida mesmo em restart, use o env.

## Retenção de dados do cliente — LGPD (fase 6)

O worker roda, **no máximo 1x/dia** (marca em `SystemState` `retencao:lastRunAt`), uma rotina que
**anonimiza** o telefone e a descrição livre de pedidos sem finalidade. Nunca apaga a linha do pedido
(assim um pedido com vínculo financeiro, FK restrict, nunca precisa ser removido); troca o telefone por um
marcador não telefônico (`anon-<hash>`, pseudônimo estável que preserva a contagem por pessoa distinta),
zera a descrição e marca `dadosApagadosEm`. A trava de repasse nunca repassa um lead anonimizado.

Prazos (a partir de `createdAt`, env com padrão seguro):

- Expirados / revogados (SAIR) / sem autorização de repasse: após `RETENCAO_LGPD_DIAS` (30).
- Entregues: mantém o telefone `RETENCAO_LGPD_ENTREGUE_DIAS` (90) após a entrega e depois anonimiza.

Telefones de profissionais **não** entram nesta rotina. A política de privacidade descreve esses prazos.

## NFS-e

Emissão **manual** com o contador (decisão do dono 08/12/2026). O código só registra a pendência da nota
(tabela `NotaFiscal`) quando um pagamento é confirmado; não emite nota nem pede configuração fiscal. As
pendências aparecem em `/api/internal/operations`. Ver [docs/NFSE.md](./NFSE.md).

## Captação de ponta a ponta (fase 17, 14/12/2026)

Fecha o ciclo da captação (ver [docs/CAPTACAO_SOB_DEMANDA.md](./CAPTACAO_SOB_DEMANDA.md)):

- **Lista ao operador por modelo.** Pedido sem profissional → a lista de candidatos locais sai pelo modelo
  `captacao_candidatos_operador` (do número oficial, para `OWNER_ALERT_WHATSAPP`), que **funciona fora da
  janela de 24 h**. Se o modelo falhar sem ser retentável, tenta uma vez o texto livre; os dois falhando →
  revisão. O painel `/admin/painel` segue mostrando os candidatos.
- **Filtro de localidade mais estrito.** O candidato só entra se o endereço tiver o nome da cidade (palavra
  inteira) ou se estiver a ≤ 40 km por coordenadas. UF igual não basta.
- **Recrutamento automático (desligado por padrão).** Contata o candidato sozinho por um **número
  SEPARADO** — o oficial **nunca** fala com candidato. Ligar exige, nesta ordem: (1) segundo número
  registrado na WABA e na Cloud API; (2) os dois modelos `APPROVED`
  (`captacao_candidatos_operador` e `convite_profissional_captacao`); (3)
  `WHATSAPP_RECRUTAMENTO_PHONE_NUMBER_ID` definido e `CAPTACAO_RECRUTAMENTO_HABILITADO=true`.
  Travas: uma tentativa por candidato (para sempre), opt-out durável (SAIR), teto diário
  (`CAPTACAO_RECRUTAMENTO_MAX_DIA`, padrão 20) e janela de horário (`CAPTACAO_RECRUTAMENTO_HORARIO`, padrão
  `8-20`, Brasília). O painel mostra o estado do recrutamento (ligado/desligado e por quê), convites de
  hoje / teto e o status por candidato.
- **Webhook.** Mesmo endpoint e mesma assinatura (`WHATSAPP_APP_SECRET`); o roteamento é por
  `metadata.phone_number_id`. O número de recrutamento tem fluxo **isolado** (não executa os comandos do
  oficial). O onboarding responde com o link `/para-pedreiros?ref=…&cidade=…&servico=…`, que pré-preenche o
  cadastro e vincula o candidato ao profissional.

## Vitrine de anúncios (fase 20)

Autoatendimento de anunciantes (lojas/marcas de obra). Desligada por padrão (`ADS_HABILITADO`); recarga Pix
atrás de `ADS_COBRANCA_HABILITADA` + disjuntor. O painel do operador (`/admin/painel`, seção **Anúncios**) mostra
o estado, a fila de criativos `EM_ANALISE` (aprovar/reprovar), as recargas em REVISAO, o saldo em custódia, a
receita do mês e as top campanhas; suspender anunciante e devolver saldo também ficam ali. Detalhes, envs,
como ligar, como moderar, como devolver saldo e SQL de leitura em **docs/ANUNCIOS.md**.

## Vigilância própria: sonda do WhatsApp e alerta por e-mail (31/12/2026)

Motivo: todo aviso ao operador saía pelo próprio WhatsApp. Se o WhatsApp parasse — token vencido, número
movido para outra conta, permissão retirada —, o aviso da parada parava junto; `/api/health` só olhava
banco e worker; e o monitor diário de qualidade mantinha o último estado em silêncio quando a Meta não
respondia. Os cadastros dependem dessas mensagens automáticas, então a parada passava despercebida.

**Sonda** (`src/lib/metricas/whatsapp-sonda.ts`, no worker):

- A cada `WHATSAPP_SONDA_MINUTOS` (padrão 15), lê o número oficial na Graph API com o mesmo token do envio.
  É só leitura: não envia mensagem e não muda nada na Meta.
- Traduz a resposta num motivo: `ok`, `token_invalido`, `numero_inacessivel` (o sintoma de número movido
  para outra conta ou app), `sem_permissao`, `numero_desconectado`, `numero_banido`, `limite_meta`,
  `meta_indisponivel`, `erro_rede`.
- Causa definitiva avisa na primeira falha. Causa passageira (rede, Meta fora, limite) só depois de
  `WHATSAPP_SONDA_FALHAS_ALERTA` seguidas (padrão 2). Um e-mail por falha e um quando voltar.
- Uma vez por dia pergunta à Meta quando o token vence (`debug_token`) e avisa com
  `WHATSAPP_TOKEN_DIAS_AVISO` dias de antecedência (padrão 7) e de novo com 2 dias ou menos. Se a Meta
  responder num formato diferente do esperado, não grava nem avisa nada. **Esta consulta não foi exercitada
  contra a Meta de verdade** (os testes simulam a rede): confira `whatsapp.token` no diagnóstico depois do
  primeiro dia. Se vier `null`, a Meta não aceitou a consulta com este tipo de token e o aviso de
  vencimento não vai funcionar — a sonda continua avisando quando o token for recusado.

**Onde ver:**

- `/api/health` ganhou o campo `whatsapp`: `ok`, `falha`, `nao_verificado` (nunca sondou, ou a última
  sondagem ficou velha) ou `nao_configurado`. O `ok` e o código 200 da resposta **não mudam**: falha do
  WhatsApp não reinicia o container nem derruba o healthcheck do deploy.
- `/api/internal/operations` (autenticado) ganhou o bloco `whatsapp`: a última sondagem com o motivo, a
  validade do token, quando chegou a última mensagem (cobre 2 dias), quando a Meta aceitou o último envio,
  quantas mensagens foram para revisão em 24 h e se o alerta por e-mail está configurado. Só estado, datas
  e contagens.

**Alerta por e-mail** (`src/lib/alerta-externo.ts`): desligado até `ALERTA_EMAIL_API_KEY`, `ALERTA_EMAIL_DE`
e `ALERTA_EMAIL_PARA` estarem preenchidas. O envio usa o formato da API do Resend. Cada alerta tem uma chave
e sai uma vez; envio que falha é tentado de novo na execução seguinte. Nenhum alerta leva telefone, nome,
CPF ou conteúdo de mensagem. O que sai por e-mail:

| Alerta | Quando |
|---|---|
| WhatsApp parou de responder / voltou | Sonda, como descrito acima. |
| Token do WhatsApp vence em N dias | Consulta diária de validade. |
| Mudança no WhatsApp | Os avisos do monitor diário: qualidade, status, limite, modelo pausado, rejeitado ou reclassificado. |
| O worker falhou | Uma execução do worker terminou com erro. No máximo um por dia. |
| A vitrine de anúncios ligou sozinha | Modo `ADS_HABILITADO=demanda`, no dia em que o limiar é atingido. |

Para ligar: criar a chave no provedor, usar um remetente de domínio verificado, preencher as três variáveis
no Coolify (runtime) e reiniciar. O diagnóstico mostra `alertaPorEmailConfigurado: true`. Para conferir que
o e-mail chega de verdade, sem esperar uma falha:

```sh
curl -X POST https://pedreirosbr.com.br/api/internal/operations \
  -H "authorization: Bearer $INTERNAL_JOB_TOKEN" -H 'content-type: application/json' \
  -d '{"acao":"testar_alerta_email"}'
```

Para desligar: esvaziar qualquer uma das três.

Limite conhecido: se o banco ou o container inteiro caírem, este aviso também não sai — ele roda dentro da
aplicação. Um monitor de fora (um serviço de uptime apontado para `/api/health`) cobre esse caso.

## Vitrine de anúncios ligada pela demanda (31/12/2026)

`ADS_HABILITADO=demanda` deixa o site decidir quando abrir a vitrine, a partir das células cidade × ofício,
e `ADS_ESPACO_VAZIO_HABILITADO=true` faz o espaço sem anunciante se anunciar nas cidades com demanda real.
Regras, limiar e como desligar em [docs/ANUNCIOS.md](./ANUNCIOS.md), seção "Ligar pela demanda".
