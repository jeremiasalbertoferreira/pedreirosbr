# WhatsApp do PedreirosBR — Setup da Meta Cloud API

> **Atualização de segurança — 08/09/2026:** o procedimento histórico abaixo não autoriza ativação direta.
> Leia primeiro [WHATSAPP_SEGURANCA.md](./WHATSAPP_SEGURANCA.md). São obrigatórios o segredo do app,
> a migration `0003_webhook_billing_safety` e a validação isolada. A cobrança automática agora fica
> desligada por padrão (`ASAAS_BILLING_ENABLED=false`) e exige ambiente explícito. Token pode expirar
> ou ser revogado; o token criado para PedreirosBR nesta configuração tem validade de 60 dias.
> Preços, categorias de modelos e limites mencionados neste guia histórico precisam ser reconferidos na Meta.

Guia completo para ativar o envio automático do resultado da calculadora
no WhatsApp de cada lead. O código já está pronto (`src/lib/whatsapp.ts`);
falta apenas criar os recursos na Meta e colar 2 variáveis no Coolify.

**Tempo estimado:** 30–40 min + aprovação do template (minutos a 24h).

---

## 1. O que você precisa em mãos

- 1 chip de celular (pré-pago serve, ~R$ 15) que **não esteja em uso no WhatsApp**
  — usado uma única vez para receber o SMS/ligação de verificação.
- Sua conta Meta/Facebook (a mesma usada para o app da Clina pode ser reutilizada).

## 2. Criar o app na Meta (se não reutilizar o da Clina)

1. Acesse https://developers.facebook.com/apps → **Criar app**
2. Tipo: **Empresa** (Business)
3. Nome: `PedreirosBR` → criar
4. No painel do app, em **Adicionar produtos**, clique em **WhatsApp → Configurar**

> Reutilizar o app da Clina é possível (o produto WhatsApp aceita vários
> números), mas um app separado isola custos e permissões. Recomendado: app novo.

## 3. Testar ANTES de ter o chip (opcional, grátis)

A Meta dá um **número de teste** que envia de verdade para até 5 números
destinatários que você cadastrar — sem chip, sem custo:

1. No produto WhatsApp → **Configuração da API** (API Setup)
2. Em "De" (From) já existe o número de teste
3. Em "Para" (To), clique em **Gerenciar lista de destinatários** e adicione
   **seu próprio celular** (vai receber um código no WhatsApp para confirmar)
4. Copie o **token temporário** (24h) e o **Phone Number ID** do número de teste
5. Configure as env vars (passo 6) com esses valores e teste o fluxo completo
   com o seu celular — só funciona enquanto o template estiver aprovado ou
   usando o template de teste `hello_world`

## 4. Registrar o número real (quando tiver o chip)

1. WhatsApp → **Configuração da API** → **Adicionar número de telefone**
2. Nome de exibição sugerido: `PedreirosBR`
3. Digite o número do chip → escolha verificação por **SMS** ou **ligação**
4. Confirme o código — pronto, o número está na Cloud API
   (o app de WhatsApp no celular **nunca mais é necessário**)

## 5. Token permanente (não expira)

O token do painel expira em 24h. Para produção, crie um token permanente:

1. Acesse https://business.facebook.com → **Configurações do negócio**
   (Business Settings) → **Usuários → Usuários de sistema**
2. **Adicionar** → nome: `pedreirosbr-api` → função: **Administrador** (ou Funcionário)
3. Clique no usuário → **Adicionar ativos** → **Aplicativos** → selecione o app
   PedreirosBR → **Controle total**
4. **Gerar novo token** → selecione o app PedreirosBR → marque as permissões:
   - `whatsapp_business_messaging`
   - `whatsapp_business_management`
5. Copie o token e guarde no 1Password (ele só aparece uma vez)

## 6. Configurar no Coolify

Coolify → projeto **PedreirosBR** → aplicação → **Environment Variables**:

| Variável | Valor |
|---|---|
| `WHATSAPP_TOKEN` | token permanente do passo 5 |
| `WHATSAPP_PHONE_NUMBER_ID` | ID do número (WhatsApp → Configuração da API, embaixo do número) |
| `WHATSAPP_TEMPLATE_NAME` | `resultado_calculadora_obra` (opcional; já é o default do código) |

Salvar → **Redeploy**. A partir daí todo lead novo recebe a mensagem na hora.

## 7. Template para aprovação (passo obrigatório)

Mensagens iniciadas pela empresa exigem template aprovado. Cadastre em:
WhatsApp → **Gerenciador de WhatsApp** → **Modelos de mensagem** → **Criar modelo**

**Exatamente assim:**

- **Nome:** `resultado_calculadora_obra`
- **Categoria:** Utilidade (Utility)
- **Idioma:** Português (BR)
- **Cabeçalho:** nenhum
- **Corpo:**

```
Olá! Sua simulação no PedreirosBR ficou pronta 🧱

*{{1}}*
Região: {{2}}

Os valores são estimativas calculadas com o CUB do seu estado + padrões de
consumo de obra. Para detalhar item a item ou simular outro serviço, acesse
pedreirosbr.com.br — é grátis.

Guarde este número: avisaremos por aqui quando houver pedreiros verificados
atendendo a sua região.
```

- **Rodapé:** `PedreirosBR • calculadoras de obra grátis`
- **Botões:** nenhum

Exemplo de preenchimento (a Meta pede amostras das variáveis):

- `{{1}}` → `Reboco de parede: R$ 1.240–R$ 1.580 (40 m²)`
- `{{2}}` → `São Paulo/SP`

Aprovação costuma sair em minutos (templates de utilidade sem marketing).

### Template 2: `convite_territorio` (LEGADO — oferta de vaga por cidade, DESATIVADO)

> **Desativado no código (fase 3).** Este convite pertence à oferta antiga de "vaga por cidade", que
> foi **travada em false no código** (`ofertaVagaCidadeHabilitada()` retorna sempre false; a variável
> `OFERTA_VAGA_CIDADE_ENABLED` é ignorada — ver `src/lib/proposta.ts`). O convite **não é mais disparado**
> por nenhuma via de produção; o template pode ser mantido/arquivado na Meta, mas não é usado. NÃO oriente
> ninguém por este fluxo. O modelo em produção é o novo (ver `docs/ATIVACAO_COBRANCA.md`): grátis por
> profissional, depois `pedido_disponivel` (oferta paga) ou assinatura via comando ASSINAR.

Disparado automaticamente quando a cidade passa no portão de demanda (mínimo de pedidos
válidos ou liberação manual) e há pedido confirmado e autorizado aguardando na
cidade: o primeiro da fila (`/para-pedreiros`) recebe o convite, um profissional por vez
(regra atual em `docs/ATIVACAO_COBRANCA.md`). Crie junto com o primeiro, aproveitando a mesma sessão:

- **Nome:** `convite_territorio`
- **Categoria:** Utilidade (Utility)
- **Idioma:** Português (BR)
- **Cabeçalho:** nenhum
- **Corpo:**

```
Olá {{1}}! Novidade do PedreirosBR 🧱

A fila de *{{2}}* abriu: a procura por pedreiro na cidade cruzou o limite
e o território vai ser ativado. Você está na posição *{{3}}* da fila.

Responda esta mensagem com QUERO para receber os detalhes e garantir sua
prioridade. Se não tiver interesse, é só ignorar — a vaga passa para o
próximo da fila.
```

- **Rodapé:** `PedreirosBR • você entrou na fila em pedreirosbr.com.br/para-pedreiros`
- **Botões:** nenhum

Amostras das variáveis:

- `{{1}}` → `João Silva`
- `{{2}}` → `Osasco/SP`
- `{{3}}` → `2`

> Se a Meta recusar como "conteúdo promocional", reenvie o mesmo texto com
> categoria **Marketing** — o convite funciona igual, só muda o preço por
> conversa (marketing custa um pouco mais que utilidade).

Env var opcional: `WHATSAPP_TEMPLATE_CONVITE` (default `convite_territorio`).

O envio acontece sozinho: pedido confirmado e autorizado aguardando na cidade →
o worker chama `src/lib/fila.ts::notificarFilaCidade`, que convida o primeiro com
status "capturado" e o marca como "contatado". Sem resposta em 48 h, a vez passa
ao próximo.

### Template 3: `novo_lead` (distribuição — entrega do produto ao assinante)

Disparado quando um lead que marcou "quero orçamentos" chega numa cidade
com assinante ativo. É a mensagem que o pedreiro pagou para receber:

- **Nome:** `novo_lead`
- **Categoria:** Utilidade (Utility)
- **Idioma:** Português (BR)
- **Cabeçalho:** nenhum
- **Corpo:**

```
Novo cliente em {{1}}! 🧱

Serviço: {{2}}
WhatsApp do cliente: {{3}}

Ele pediu orçamento de pedreiros da região agora há pouco. Chame primeiro —
quem responde rápido, fecha. Boa obra!
```

- **Rodapé:** `PedreirosBR • cliente consentiu em receber orçamentos`
- **Botões:** nenhum

Amostras:

- `{{1}}` → `Osasco/SP`
- `{{2}}` → `Reboco de parede: R$ 1.240–R$ 1.580 (40 m²)`
- `{{3}}` → `11987654321`

Env var opcional: `WHATSAPP_TEMPLATE_LEAD` (default `novo_lead`).

> No modelo novo (fase 3), dentro da janela de 24 h do profissional a entrega do
> telefone é feita em **texto livre** (com a nota de quantos clientes grátis restam ou
> "você é assinante"); `novo_lead` é usado só fora da janela. O template não muda.

### Template 3b: `pedido_disponivel` (oferta paga — SEM telefone do cliente)

Modelo novo (fase 3). Disparado quando o profissional **já usou seus clientes grátis** e
**não tem assinatura ativa**: ele recebe a OFERTA de um pedido (serviço, cidade e preço),
**sem o telefone**, e decide se paga por aquele cliente. Usado só **fora da janela de 24 h**
do profissional (dentro da janela a oferta vai em texto livre). Enquanto este modelo **não**
estiver aprovado/configurado em `WHATSAPP_TEMPLATE_PEDIDO_DISPONIVEL`, a oferta fora da janela
**não é enviada**: fica pendente e o operador é avisado uma vez por dia (ver
`src/lib/outbox.ts`). O modelo nunca contém telefone de cliente.

- **Nome:** `pedido_disponivel`
- **Categoria:** Utilidade (Utility)
- **Idioma:** Português (BR)
- **Cabeçalho:** nenhum
- **Corpo:**

```
Novo pedido em {{1}}: {{2}}.

Para receber o telefone deste cliente, responda QUERO ESTE — {{3}} por este cliente
(Pix; você só paga depois de aceitar). Ou responda ASSINAR para receber todos os
clientes por {{4}}/mês, sem pagar por contato. Para dispensar, responda NAO QUERO.
```

- **Rodapé:** `PedreirosBR • você só paga se aceitar`
- **Botões:** nenhum

Variáveis (NUNCA telefone do cliente):

- `{{1}}` → cidade, ex.: `Osasco/SP`
- `{{2}}` → serviço, ex.: `Reboco de parede`
- `{{3}}` → preço por cliente, ex.: `R$ 20`
- `{{4}}` → mensalidade da assinatura, ex.: `R$ 97`

Env var: `WHATSAPP_TEMPLATE_PEDIDO_DISPONIVEL` (sem default). Sem ela, a oferta só sai
em texto livre (janela aberta); fora da janela fica pendente até o modelo ser configurado.

### Template 4: `aviso_operador` (aviso interno ao operador)

Disparado quando um pedido é confirmado e autorizado, para o número em
`OWNER_ALERT_WHATSAPP`. Não reutiliza `novo_lead`: aquele texto é escrito
para o profissional ("para seu atendimento", "combine com ele") e confunde
quem opera o serviço.

- **Nome:** `aviso_operador`
- **Categoria:** Utilidade (Utility)
- **Idioma:** Português (BR)
- **Cabeçalho:** nenhum
- **Corpo:**

```
Aviso ao operador — PedreirosBR.

{{1}}

{{2}}
WhatsApp do cliente: {{3}}

O cliente autorizou o compartilhamento deste contato. {{4}} Use somente para este atendimento.
```

- **Rodapé:** nenhum
- **Botões:** nenhum

Amostras:

- `{{1}}` → `Não há profissional cadastrado em Curitiba/PR.`
- `{{2}}` → `Reboco de parede em Curitiba: R$ 1.617–R$ 2.067 (40 m²)`
- `{{3}}` → `11955550001`
- `{{4}}` → `Fale com o cliente ou procure um profissional para a cidade.`

Outros valores de `{{1}}` e `{{4}}`, conforme a cidade no momento do envio:

- Sem profissional ativo, mas com alguém cadastrado/na fila: `Não há profissional ativo em São Paulo/SP.` e `Fale com o cliente ou acompanhe a fila da cidade.`
- Com profissional ativo: `Há profissional ativo em São Paulo/SP.` e `O pedido também pode ser encaminhado ao profissional da cidade.`

Env var opcional: `WHATSAPP_TEMPLATE_ALERT` (default `aviso_operador`).
Cadastre e aprove este modelo na Meta antes de publicar a versão que o utiliza.

> Este modelo é só para **pedido de cliente** (lead). O aviso de **foto de perfil** para moderar usa um
> modelo próprio (abaixo) — nunca reutilize `aviso_operador` para foto, pois o corpo dele afirma que um
> cliente autorizou compartilhar contato, o que é falso num aviso de foto.

### Modelo `aviso_operador_foto` (moderação de fotos do perfil, fase 2)

- **Nome:** `aviso_operador_foto`
- **Categoria:** Utilidade (Utility)
- **Idioma:** Português (BR)
- **Corpo:**

```
Aviso ao operador — PedreirosBR.

{{1}}

{{2}}

{{3}}
```

- `{{1}}` → `Nova foto de perfil para moderar.`
- `{{2}}` → `Foto abc123 aguardando moderação.`
- `{{3}}` → `Prévia: https://pedreirosbr.com.br/pedreiro/foto-previa/abc123?t=... — depois APROVAR FOTO abc123 ou REMOVER FOTO abc123.`

Sem telefone de cliente e sem afirmar consentimento algum. Env var opcional: `WHATSAPP_TEMPLATE_ALERT_FOTO`
(default `aviso_operador_foto`). Enquanto ele não estiver aprovado na Meta, o aviso de foto **fora** da janela
de 24 h fica em revisão na outbox; o aviso **dentro** da janela é texto livre e não depende deste modelo.

### Modelos da captação de ponta a ponta (fase 17)

Dois modelos novos, idioma **Português (BR)**, nomes fixos (sobrescrevíveis por env). O corpo abaixo é o
que foi submetido à Meta — mantenha-o exato.

#### `captacao_candidatos_operador` (UTILITY) — lista ao operador

Sai do **número oficial**, para `OWNER_ALERT_WHATSAPP`, e funciona **fora da janela de 24 h**. 4 parâmetros.

```
Aviso ao operador — PedreirosBR. Pedido sem profissional cadastrado: {{1}} em {{2}}. Candidatos locais encontrados: {{3}}. Para ver todos e marcar o resultado, acesse {{4}} ou responda CONTATADO ou RECUSOU seguido do código.
```

- `{{1}}` → serviço, ex.: `Construção de muro`
- `{{2}}` → Cidade/UF, ex.: `Ibirité/MG`
- `{{3}}` → lista numa linha só (até ~700 caracteres, truncada por candidato inteiro), ex.:
  `1) Construções Silva, nota 4,8 (23 avaliações), wa.me/5531999990000, código K7P2Q; 2) …`
- `{{4}}` → `https://pedreirosbr.com.br/admin/painel`

Regras de parâmetro da Meta respeitadas pelo código: sem quebra de linha, sem tabulação, sem mais de 4
espaços seguidos, não vazio. Env opcional: `WHATSAPP_TEMPLATE_CAPTACAO_OPERADOR`
(default `captacao_candidatos_operador`). Enquanto o modelo não estiver aprovado, a lista fora da janela cai
no texto livre (uma vez) e, se também falhar, fica em revisão — ver `docs/CAPTACAO_SOB_DEMANDA.md`.

#### `convite_profissional_captacao` (MARKETING) — convite ao candidato

Sai **sempre pelo SEGUNDO número** (recrutamento), **nunca** pelo oficial. Corpo com 2 parâmetros, **rodapé
fixo** e **dois botões de resposta rápida**: `SIM` e `SAIR`.

```
Olá! Aqui é o PedreirosBR, site que liga clientes a pedreiros da região. Entrou um pedido de orçamento de {{1}} em {{2}} e ainda não temos profissional cadastrado aí. Você atende esse tipo de serviço? O cadastro é gratuito. Responda SIM para receber o link de cadastro ou SAIR para não receber mais mensagens.
```

- `{{1}}` → serviço · `{{2}}` → Cidade/UF · **nunca** telefone/nome/endereço do cliente.
- Env opcional: `WHATSAPP_TEMPLATE_RECRUTAMENTO` (default `convite_profissional_captacao`).

#### Segundo número (recrutamento)

Registre um **segundo número** na **mesma WABA** e na Cloud API (passos 4–5), separado do oficial. Copie o
**Phone Number ID** dele para `WHATSAPP_RECRUTAMENTO_PHONE_NUMBER_ID`. O número oficial **nunca** fala com
candidato; se o id de recrutamento faltar ou for igual ao oficial, nada é enviado a candidato. Para ligar o
recrutamento depois dos modelos aprovados: `CAPTACAO_RECRUTAMENTO_HABILITADO=true`. O webhook é o **mesmo**
endpoint e a **mesma** assinatura (`WHATSAPP_APP_SECRET`); o roteamento é por `metadata.phone_number_id`.

Dois limites protegem o número de recrutamento (aplicados no envio, horário de Brasília):

- `CAPTACAO_RECRUTAMENTO_MAX_DIA` (padrão 20; faixa 1–100): teto de convites por dia.
- `CAPTACAO_RECRUTAMENTO_HORARIO` (padrão `8-20`): só envia dentro dessa janela; fora dela, o convite fica
  para a próxima janela (não perde).

Começar com um teto baixo (ex.: 20/dia) e a janela comercial protege a qualidade e a reputação do número
novo. Convites são enviados **só pelo worker** (nunca por um webhook), e cada candidato recebe no máximo
**um** convite — para sempre.

## 9. Webhook — receber o "QUERO" do pedreiro

Para o ciclo fechar (convite → resposta → interessado), cadastre o webhook:

1. No app Meta → produto **WhatsApp → Configuração → Webhook**
2. **URL de retorno de chamada:** `https://pedreirosbr.com.br/api/whatsapp/webhook`
3. **Token de verificação:** invente uma string forte (ex.: `uuidgen`) e coloque
   a mesma no Coolify como `WHATSAPP_VERIFY_TOKEN` → redeploy
4. Clique em **Verificar e salvar** (a Meta chama o GET do endpoint; se falhar,
   confira se o redeploy já subiu)
5. Em **Campos de webhook**, assine: **`messages`**

Comportamento do webhook no MODELO NOVO (`src/app/api/whatsapp/webhook/route.ts`):

- **RECEBER PEDIDOS** liga o recebimento de contatos; **PARAR PEDIDOS** pausa (não cancela assinatura).
- **QUERO ESTE** aceita a oferta paga de um cliente → pede CPF/CNPJ se faltar → cria cobrança avulsa Pix
  e envia o link. Só isto (ou ASSINAR) inicia cobrança.
- **NAO QUERO** dispensa a oferta; o pedido segue ao próximo profissional apto.
- **ASSINAR** inicia a assinatura mensal (só depois de esgotar os clientes grátis); pede CPF se faltar.
- **CANCELAR ASSINATURA** (ou CANCELAR) encerra a assinatura em um passo.
- **MEUS PEDIDOS** responde a situação (grátis restantes, assinatura).
- Mensagem só com dígitos (CPF/CNPJ) conclui a cobrança/assinatura que está aguardando documento.
- Qualquer outra frase → orientação curta, no máximo uma por hora; o cadastro não muda.

Também recebe as respostas dos CLIENTES (confirmação do pedido e SAIR) e as fotos do portfólio.

## 10. Asaas — cobrança por cliente e assinatura (modelo novo)

Depois dos clientes grátis, o profissional decide: **QUERO ESTE** gera uma cobrança avulsa Pix por
aquele cliente (só recebe o telefone após o pagamento); **ASSINAR** cria uma assinatura mensal (recebe
todos sem pagar por contato). Sem vaga por cidade, sem exclusividade. O webhook do Asaas confirma o
pagamento e libera a entrega/ativação.

### Setup (~15 min)

1. Crie a conta em https://www.asaas.com (ou use a sandbox https://sandbox.asaas.com para testar).
2. **Integrações → Chave de API** → gere a chave.
3. No Coolify (PedreirosBR → Environment Variables):

| Variável | Valor |
|---|---|
| `ASAAS_API_KEY` | chave gerada no passo 2 |
| `ASAAS_ENV` | `sandbox` para testar / `production` para valer |
| `ASAAS_BILLING_ENABLED` | `true` para habilitar a cobrança por cliente e a assinatura |
| `ASAAS_WEBHOOK_TOKEN` | string forte inventada por você (ex.: `uuidgen`) |
| `WHATSAPP_TEMPLATE_PEDIDO_DISPONIVEL` | `pedido_disponivel` (oferta paga fora da janela de 24 h) |

Os valores (R$ por cliente, mensalidade, clientes grátis) vêm de `src/lib/proposta.ts`
(`PRECO_POR_CLIENTE_CENTAVOS`, `ASSINATURA_VALOR_CENTAVOS` — fallback do legado `ASAAS_VALOR_ASSINATURA`,
`PEDIDOS_GRATIS_LIMITE`). Ver `docs/ATIVACAO_COBRANCA.md`.

4. **Integrações → Webhooks** na Asaas:
   - URL: `https://pedreirosbr.com.br/api/asaas/webhook`
   - Token de autenticação: o mesmo de `ASAAS_WEBHOOK_TOKEN`
   - Eventos: pagamentos (recebido, confirmado, atraso, estornado, excluído) e assinaturas. Inclui as
     cobranças avulsas de "contato de cliente" (identificadas por externalReference = id da LeadDelivery).
5. Redeploy no Coolify.

### Fluxo automático resultante

```
cliente autoriza o pedido → vai a UM profissional apto (assinante → grátis → oferta paga)
grátis/assinante: telefone entregue na hora (texto livre na janela, senão modelo novo_lead)
esgotou o grátis, sem assinatura: OFERTA sem telefone (texto livre / pedido_disponivel)
  → QUERO ESTE → cobrança avulsa Pix → pagamento → telefone entregue
  → ASSINAR → assinatura mensal → pagamento → recebe todos sem cobrança por cliente
```

> O fluxo antigo "convite_territorio → QUERO → assinatura de vaga por cidade" está DESATIVADO no
> código (ver §Template 2 e `src/lib/proposta.ts`). Não use.

\* A distribuição dos leads ao assinante é a última peça (rota de entrega dos
leads novos da cidade direto no WhatsApp do assinante) — ver update 18 na
minha mente da VPS.

### Status do profissional

`capturado` → `contatado` → `interessado` → `assinante` · `recusado` · `expirado` · `cancelado`

## 8. Teste end-to-end

Com as envs configuradas e o template aprovado:

```bash
curl -X POST https://pedreirosbr.com.br/api/lead \
  -H "Content-Type: application/json" \
  -d '{"servico":"reboco","territorySlug":"sao-paulo-sp","nomeTerritorio":"São Paulo","uf":"SP","whatsapp":"11987654321","origem":"teste","resumo":"Reboco de parede: R$ 1.240–R$ 1.580 (40 m²)"}'
```

Resposta esperada: `{"ok":true,"whatsappEnviado":true,...}` — e a mensagem
chega no número informado em segundos.

## 11. Trocar de app ou de conta da Meta sem perder mensagem

O webhook confere cada mensagem com a chave secreta do app (`WHATSAPP_APP_SECRET`) e só atende o
`phone_number_id` que conhece. Chave desconhecida recebe **403**; ID desconhecido recebe **200 e a mensagem se
perde**, sem reenvio da Meta. Por isso, durante a troca, o servidor pode aceitar dois de cada
(`src/lib/whatsapp-transicao.ts`):

| Variável | O que mais aceitar na entrada |
|---|---|
| `WHATSAPP_APP_SECRET_TRANSICAO` | chave secreta do outro app |
| `WHATSAPP_PHONE_NUMBER_ID_TRANSICAO` | ID do número oficial na outra conta |
| `WHATSAPP_RECRUTAMENTO_PHONE_NUMBER_ID_TRANSICAO` | ID do número de recrutamento na outra conta |

Vazias (padrão), nada muda. **Não servem para enviar**: envio usa sempre `WHATSAPP_TOKEN` e os IDs principais.
O ID de transição é ignorado se repetir um ID do outro fluxo (oficial × recrutamento).

**Antes do dia**

1. Este código no ar, com as três variáveis vazias.
2. Modelos de mensagem aprovados na conta nova. Sem eles o site recebe, mas não inicia conversa.
3. Preencher `WHATSAPP_APP_SECRET_TRANSICAO` com a chave do app novo e, se já forem conhecidos, os IDs novos.
   Reiniciar o app. O WhatsApp atual continua igual.
4. Cadastrar o webhook no app novo (§9). O token de verificação pode ser o mesmo que já está em
   `WHATSAPP_VERIFY_TOKEN`: a Meta só o usa no cadastro.

**No dia**

5. Mover os números na Meta e anotar os IDs novos, se mudarem.
6. Inverter: os valores **novos** vão para `WHATSAPP_APP_SECRET`, `WHATSAPP_TOKEN`,
   `WHATSAPP_PHONE_NUMBER_ID` e `WHATSAPP_RECRUTAMENTO_PHONE_NUMBER_ID`; os **antigos** (chave e IDs) vão para as
   `*_TRANSICAO`. Definir `WHATSAPP_WABA_ID` com a conta nova: sem ela, o monitor de qualidade usa um ID fixo da
   conta antiga. Reiniciar.
7. Mandar uma mensagem de um número próprio para cada número e conferir a resposta.

Entre os passos 5 e 6 as **respostas falham**, porque o envio ainda usa a conta antiga. O webhook devolve 503
quando não consegue responder, e a Meta tenta de novo. Mensagens iniciadas pelo site nesse intervalo podem parar em
`REVIEW`: conferir a fila depois.

**Depois**

8. Com alguns dias sem tráfego do app antigo, esvaziar as três `*_TRANSICAO` e reiniciar. Não deixar a chave
   antiga aceita para sempre.

**Voltar atrás.** Antes do passo 5, basta esvaziar as `*_TRANSICAO`. Depois dele, repor os valores no servidor
não traz os números de volta: isso depende da Meta.

Chaves, token e PIN são colados direto no Coolify. Nunca em conversa, log, commit ou PR.

## Custos

- ~1.000 conversas de utilidade/mês **grátis** por número
- Acima disso: centavos por conversa (uma "conversa" = janela de 24h por contato)
- Volume esperado do PedreirosBR no início cabe folgado na cota grátis

## Segurança / LGPD

- O lead digita o próprio número para receber o resultado — consentimento direto
- Nunca usar a lista de leads para disparos em massa (derruba a qualidade do
  número e pode banir). Mensagens futuras ("pedreiros na sua região") só para
  quem marcou a opção "quero orçamentos reais" (`descricao` no lead)
