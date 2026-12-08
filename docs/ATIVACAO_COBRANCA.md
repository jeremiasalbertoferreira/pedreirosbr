# Ativação da cobrança — roteiro

> **Transitório (até a fase 3).** Desde 08/12/2026 o produto deixou de vender a "vaga exclusiva
> por cidade" (decisão do dono — ver `prompts/visao.md`). Todo o fluxo descrito neste documento
> (convite da fila, QUERO → CPF → link, assinatura de território) é a **oferta antiga** e só roda
> com a flag **`OFERTA_VAGA_CIDADE_ENABLED=true`** (padrão `false`). Com a flag ausente: nenhum
> convite é enviado, `gerarCobrancaTerritorio` devolve `oferta_vaga_desabilitada` e o QUERO apenas
> liga o recebimento de contatos (RECEBER PEDIDOS) e responde com a proposta nova. Assinaturas já
> existentes continuam honradas e o cancelamento (`CANCELAR ASSINATURA`) segue funcionando.
> O modelo novo — perfil grátis, primeiros N clientes grátis, depois por cliente ou assinatura —
> vive em `src/lib/proposta.ts`; a cobrança por cliente/assinatura nova entra na fase 3.

Versão de 8 de dezembro de 2026. A seção abaixo descreve a oferta antiga (flag `OFERTA_VAGA_CIDADE_ENABLED`):
R$ 97 por mês, um profissional por cidade, convite quando a cidade atinge a demanda mínima e há pedido aguardando.

## Como o fluxo funciona depois desta versão

1. O cliente calcula, informa o WhatsApp e envia a mensagem de confirmação do próprio
   número. A autorização de repasse viaja na mensagem ("AUTORIZO CONTATO").
2. A resposta ao cliente diz a situação real: há profissional ativo na cidade, ou ainda
   não há e o pedido fica disponível por 7 dias.
3. Com `OWNER_ALERT_WHATSAPP` preenchido, o operador recebe um aviso de cada pedido
   autorizado pelo modelo `aviso_operador`. O texto diz que é aviso ao operador, a
   situação da cidade (sem cadastro, sem profissional ativo, ou com profissional ativo),
   o resumo do pedido, o WhatsApp do cliente e que o cliente autorizou o compartilhamento.
4. Com a cidade liberada no portão de demanda (mínimo de pedidos válidos na janela, ou
   liberação manual), pedido aguardando, cobrança ligada e alguém na fila, o primeiro da
   fila recebe o `convite_territorio` e tem 48 horas para responder.
5. QUERO → (cidade fora do portão: resposta honesta, nada é cobrado, volta à fila na mesma
   posição) → o profissional lê o preço e quantos pedidos aguardam → envia CPF ou CNPJ
   (dígitos verificadores conferidos) → recebe o link de pagamento. A vaga fica reservada.
6. Pagamento confirmado → `assinante`. O worker entrega os pedidos autorizados dos últimos
   7 dias e os novos, até `PEDIDOS_POR_DIA_MAX` por dia.
7. Sem pagamento: o Asaas avisa o atraso, a reserva é cancelada
   `ASAAS_RESERVA_DIAS_SEM_PAGAMENTO` dias depois e a vez passa ao próximo. Quem já pagou
   ao menos uma mensalidade segue a regra de 7 dias.

## Antes de ligar

- [ ] Token da Meta válido. Rodar `scripts/meta-status.php`; trocar por token sem
      expiração se o atual for o de 60 dias.
- [ ] Modelos `convite_territorio`, `novo_lead`, `pagamento_confirmado` e
      `assinatura_cancelada` com estado `APPROVED` na WABA do PedreirosBR.
- [ ] Nome de exibição aprovado pela Meta.
- [ ] Agendador do Coolify rodando `node /app/scripts/run-jobs.cjs` a cada minuto.
      Conferir em `/api/health`: `"worker":"ok"`.
- [ ] Webhook do Asaas apontando para `/api/asaas/webhook`, com o token de
      `ASAAS_WEBHOOK_TOKEN`, enviando os eventos de pagamento e de assinatura.
- [ ] Portão de demanda. Definir `COBRANCA_DEMANDA_MINIMA_PEDIDOS` (padrão 3) e
      `COBRANCA_DEMANDA_JANELA_DIAS` (padrão 30). Pedido válido = pessoa distinta com
      telefone confirmado, repasse autorizado e que pediu profissional, criado na janela;
      quem só pediu cópia (`NOT_REQUESTED`), pendente, revogado (SAIR) ou repetido não conta.
      Valor inválido cai no padrão.
- [ ] Conferir `demandaPorCidade` em `/api/internal/operations`: pedidos válidos na
      janela, só cópia, mínimo exigido, `liberada` e `motivo` (`demanda` ou `manual`).
- [ ] Liberação manual, se preciso, mesmo abaixo do mínimo: `COBRANCA_CIDADES_LIBERADAS`
      com slugs separados por vírgula, ou
      `UPDATE "Territory" SET "cobrancaLiberadaEm" = now() WHERE slug = 'osasco-sp';`
      (desfazer com `= NULL`). A liberação só dispensa o mínimo: o convite ainda exige
      cidade aberta, pedido aguardando e alguém na fila.
- [ ] Contadores. Rodar `node scripts/reconciliar-contadores.cjs` (só mostra o antes e o
      depois de `Territory.leads` por cidade, sem dados pessoais) e, se houver diferença,
      `node scripts/reconciliar-contadores.cjs --aplicar`. `Territory.leads` = pessoas
      distintas com pedido válido na cidade, desde sempre; é recalculado da tabela `Lead`
      e nunca é exibido a profissionais.
      O limiar de página (substância do organismo) usa outro contador interno,
      `Territory.sinaisLead` (eventos de pedido, migration 0010), que o script não toca.
- [ ] Uma assinatura de ponta a ponta no sandbox do Asaas (`ASAAS_ENV=sandbox`): convite,
      QUERO, CPF, link, pagamento simulado, entrega de pedido, cancelamento.
- [ ] Sandbox — cancelar uma reserva **antes** de pagar a 1ª fatura (`CANCELAR`) e conferir
      no painel do Asaas se a fatura pendente (Pix/boleto) foi removida junto com a
      assinatura. Se continuar em aberto, cancelar à mão e avisar o profissional; a
      mensagem do WhatsApp já orienta a não pagar fatura em aberto.
- [ ] Sandbox — ex-assinante com reserva cancelada mandando QUERO em cidade abaixo do
      mínimo deve receber a resposta de "pedidos confirmados suficientes", sem cobrança,
      e voltar a `capturado` com o mesmo `createdAt`. Quem tem reserva viva em outra
      cidade não muda de status e recebe a mensagem própria, sem promessa de fila.

## Variáveis para ligar no Coolify

| Variável | Valor | Efeito |
|---|---|---|
| `OFERTA_VAGA_CIDADE_ENABLED` | `false` (padrão) | **Trava da oferta antiga.** Só com `true` há convite da fila e cobrança de vaga por cidade. Padrão fechado |
| `ASAAS_ENV` | `production` | Usa a conta real. Trocar junto com `ASAAS_API_KEY` e `ASAAS_WEBHOOK_TOKEN` de produção |
| `ASAAS_BILLING_ENABLED` | `true` | Libera convites e emissão de cobrança (só surte efeito com `OFERTA_VAGA_CIDADE_ENABLED=true`) |
| `ASAAS_OVERDUE_POLICY` | `pause_cancel_after_7_days` | Sem ela o aviso de atraso é recusado |
| `ASAAS_OVERDUE_AUTOCANCEL_ENABLED` | `true` | Cancela quem não paga e libera a cidade |
| `WHATSAPP_BILLING_TEMPLATES_ENABLED` | `true` | Envia "pagamento confirmado" e "assinatura cancelada" |
| `OWNER_ALERT_WHATSAPP` | seu número com DDD | Aviso de cada pedido autorizado |
| `COBRANCA_DEMANDA_MINIMA_PEDIDOS` | `3` (padrão) | Pedidos válidos na janela para a cidade receber convite ou oferta |
| `COBRANCA_DEMANDA_JANELA_DIAS` | `30` (padrão) | Janela da contagem, em dias (1 a 365) |
| `COBRANCA_CIDADES_LIBERADAS` | vazio, ou slugs | Libera cidades abaixo do mínimo |
| `ASAAS_NOTIFICACOES_CLIENTE` | `true`, se aceitar o custo | Avisos do Asaas ao assinante nas mensalidades seguintes |

Valores com `$` precisam de `is_literal: true` no Coolify.

## Variáveis da proposta nova (modelo desde 08/12/2026)

Lidas por `src/lib/proposta.ts`, com padrão seguro (parse fail-closed: valor ausente, vazio ou
inválido cai no padrão). Toda página e mensagem ao pedreiro deriva os números daqui — nunca número
fixo no texto. **Atenção:** as páginas estáticas (`/para-pedreiros`, home, `/pedreiro-em/*`, `/termos`)
leem esses valores no **build**; só as mensagens do webhook/confirmação leem em **runtime**. Trocar
uma dessas envs no Coolify exige **redeploy** para refletir nas páginas.

| Variável | Padrão | Efeito |
|---|---|---|
| `OFERTA_VAGA_CIDADE_ENABLED` | `false` | Liga a oferta antiga de vaga por cidade (convite da fila + cobrança de território). Com `false`, nada disso roda; é a trava da fase 1. |
| `MODELO_POR_CLIENTE_ATIVO` | `false` | Fase 3. Com `false`, a cobrança (por cliente/assinatura) é apresentada como "em implantação" nos textos; a fase 3 vira esta chave. |
| `PEDIDOS_GRATIS_LIMITE` | `10` | Clientes grátis por profissional (contados por pedreiro, não por cidade). Faixa 1 a 100000. |
| `PRECO_POR_CLIENTE_CENTAVOS` | `2000` | Preço de um cliente avulso, em centavos (padrão R$ 20). |
| `ASSINATURA_VALOR_CENTAVOS` | `9700` | Assinatura mensal, em centavos (padrão R$ 97, hipótese a validar). Ausente, cai no legado `ASAAS_VALOR_ASSINATURA` (reais) × 100. `valorAssinatura()` da cobrança legada também deriva daqui. |

A cobrança por cliente, o contador de grátis e a assinatura nova (sem vaga) ainda **não** existem:
entram na fase 3 (`MODELO_POR_CLIENTE_ATIVO`). Nesta fase o pedreiro só liga/desliga o recebimento de
contatos (`RECEBER PEDIDOS` / `PARAR PEDIDOS`, ou a caixa opcional no cadastro → `Professional.recebePedidos`).
`recebePedidos=false` pausa a entrega (novos e enfileirados) sem mexer na assinatura.

A janela de 24h do WhatsApp é registrada em `ContatoWhatsapp` (só número e instante da última
mensagem recebida, sem conteúdo); o helper `janelaAberta` será usado nas fases 3 e 4.

## Depois de ligar

- `/api/internal/operations` (com o token do worker) mostra `pedidosAguardando` por cidade,
  quantos profissionais há na fila de cada uma e `pedidosSemFila`: pedidos em cidades sem
  ninguém para convidar. Esses só são atendidos se um profissional se cadastrar em 7 dias.
- `demandaPorCidade` mostra, por cidade com pedido ou fila, se o portão está aberto e por quê.
- Cancelamento: `CANCELAR ASSINATURA` (ou `CANCELAR`) do WhatsApp cadastrado cancela em um
  passo; a vaga só é liberada no webhook `SUBSCRIPTION_DELETED`. Se a cobrança estiver em
  conferência (`CREATING`/`REVIEW`), o pedido fica registrado em `cancellationRequestedAt`
  e a linha aparece em `billing` no diagnóstico para o operador concluir à mão.
- Liberação manual pela variável não dispara convite na hora: ele sai no próximo pedido
  autorizado ou na próxima rodada do worker.
- `attentionRequired: true` pede conferência: mensagens em `REVIEW`, cobranças em `REVIEW`
  ou webhooks com falha.

## Limites conhecidos

- **Mensalidades seguintes.** O sistema envia só o link da primeira. Sem
  `ASAAS_NOTIFICACOES_CLIENTE`, o assinante que paga por Pix ou boleto não é lembrado e
  tende a atrasar. Um modelo próprio de aviso de fatura exigiria aprovação na Meta.
- **Retorno de quem cancelou.** Barrado pelo portão, quem só tem reserva cancelada volta à
  fila na mesma posição. Quando a cidade liberar e ele for convidado de novo, o registro
  financeiro anterior ainda bloqueia nova emissão até conciliação manual.
- **Texto do modelo `novo_lead`.** Diz "agora há pouco". Pedidos de dias anteriores levam a
  data no resumo ("pedido feito em 03/12"); convém ajustar o texto do modelo na Meta.
- **Cidades sem fila.** O convite depende de haver profissional cadastrado na cidade do
  pedido. Sem cadastro, o pedido expira em 7 dias, e o cliente foi avisado disso.
- **Preço em texto.** As páginas e as mensagens ao pedreiro agora derivam os números de
  `src/lib/proposta.ts` (`PEDIDOS_GRATIS_LIMITE`, `PRECO_POR_CLIENTE_CENTAVOS`,
  `ASSINATURA_VALOR_CENTAVOS`), nunca de número fixo no texto. `ASSINATURA_VALOR_CENTAVOS`
  ausente cai no legado `ASAAS_VALOR_ASSINATURA` (em reais) convertido para centavos. A cobrança
  da oferta antiga ainda usa `ASAAS_VALOR_ASSINATURA`: mantenha os dois coerentes enquanto a flag
  `OFERTA_VAGA_CIDADE_ENABLED` existir.
