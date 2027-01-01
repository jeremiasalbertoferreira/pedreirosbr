# Métricas — medição de verdade (fase 7)

Este é o dicionário das métricas do funil de negócio do PedreirosBR. A fonte é a tabela `Evento`
(`src/lib/metricas/eventos.ts`), separada do organismo/SEO (`TerritoryEvent`) e da medição de origem do
visitante (`EventoTrafego`). **A tabela `Evento` NUNCA guarda telefone, nome, CPF ou qualquer PII** — só
contadores, ids internos (lead/profissional/entrega), valores em centavos e um `dados` com chaves de
catálogo (slug de serviço, tipo da oferta, origem). Gravar um evento nunca pode quebrar o fluxo principal.

As definições, fontes e fórmulas abaixo são as mesmas usadas no painel do operador (`/admin/painel`,
`src/lib/metricas/consultas.ts`) e nos alertas (`src/lib/metricas/alertas.ts`).

## Eventos do funil (tipos)

Servidor (sem cookie — é o próprio pedido/profissional):

| Evento | Quando é gravado | Fonte no código |
| --- | --- | --- |
| `pedido_criado` | o cliente envia o formulário (lead criado) | `src/app/api/lead/route.ts` |
| `pedido_verificado` | o cliente confirma o telefone pelo WhatsApp | `src/lib/verification.ts` |
| `pedido_consentido` | o dono do número autoriza o repasse (AUTORIZO CONTATO) | `src/lib/verification.ts` |
| `pedido_expirado` | o pedido passou dos 7 dias sem ser entregue | `src/lib/pedidos.ts`, `src/lib/modelo-novo.ts` |
| `oferta_enviada` | o pedido foi oferecido/entregue a um profissional (`dados.oferta` = grátis/paga/assinatura) | `src/lib/modelo-novo.ts` |
| `oferta_aceita` | o profissional aceitou a oferta paga (QUERO ESTE) | `src/lib/modelo-novo.ts` |
| `oferta_recusada` | o profissional recusou a oferta paga (NAO QUERO) | `src/lib/modelo-novo.ts` |
| `oferta_expirada` | a oferta paga não teve resposta/pagamento em 24 h | `src/lib/modelo-novo.ts` |
| `cobranca_emitida` | o Pix da oferta paga foi criado no Asaas | `src/lib/modelo-novo.ts` |
| `pagamento_confirmado` | o pagamento (avulso ou mensalidade) foi confirmado | `src/lib/modelo-novo.ts`, `src/app/api/asaas/webhook/route.ts` |
| `contato_entregue` | o telefone do cliente foi entregue ao profissional | `src/lib/outbox.ts`, `src/lib/modelo-novo.ts` |
| `profissional_cadastrado` | o profissional confirmou um cadastro novo | `src/lib/verification.ts` |
| `profissional_verificado` | o telefone do profissional foi confirmado | `src/lib/verification.ts` |
| `perfil_publicado` | o perfil público foi ao ar (PUBLICAR PERFIL) | `src/lib/perfil-publico/comandos.ts` |
| `assinatura_criada` | a assinatura mensal foi emitida (link gerado) | `src/lib/modelo-novo.ts` |
| `assinatura_cancelada` | a assinatura foi cancelada (webhook) | `src/app/api/asaas/webhook/route.ts` |
| `fechamento_respondido` | o profissional respondeu o D+14 (`dados.resposta`, `valorCentavos` se FECHOU) | `src/lib/metricas/fechamento.ts` |

Navegador (só com aceite de cookies — reaproveita `/api/evento`):

| Evento | Quando | Fonte |
| --- | --- | --- |
| `calculo_concluido` | o cálculo foi concluído na calculadora (`dados.calculadora`, cidade em `territorySlug`) | `src/components/Calculadora.tsx` |
| `cta_pedido_clique` | clique no botão "Pedir orçamento a um pedreiro com este cálculo" | `src/components/Calculadora.tsx` |

## Definições e fórmulas

- **cálculo→pedido** = `pedido_criado` / `calculo_concluido`. Mede quantos cálculos viram pedido (um
  "pedido" é um envio do formulário — lead criado, incluindo quem pediu só a cópia). Ressalva de medição:
  `calculo_concluido` só é gravado com aceite de cookies, então o denominador é um piso; a taxa tende a ser
  conservadora (erra para cima), o que torna o alerta cálculo→pedido menos propenso a falso positivo.
- **pedido consentido** = contagem de `pedido_consentido` (o dono autorizou o repasse). Nem todo pedido
  verificado é consentido (pode ter pedido só a cópia do orçamento).
- **atendimento** = (pedidos consentidos cujo lead teve `contato_entregue`) / (pedidos consentidos). É a
  fração de consentidos que efetivamente chegaram a um profissional. No painel é a coluna **Atend.**.
- **tempo até o aceite** = mediana de (`oferta_aceita` − `oferta_enviada` paga), por entrega. Coluna **Até
  aceite**.
- **RPP_lead** (receita por pedido consentido) = receita de contato (soma de `pagamento_confirmado` com
  `dados.oferta = paga`, em centavos) / pedidos consentidos.
- **ARPU_total** = receita total (soma de `pagamento_confirmado`, avulso + mensalidade, da janela) /
  **base de profissionais ativos** (profissional com `verifiedAt`, `recebePedidos = true` e ≥1 ação em 30
  dias — a mesma coluna **Ativos** do painel, fonte `Professional` + eventos com `professionalId`). No
  painel aparece a **Receita** e os **Ativos** por cidade; o ARPU é receita / ativos daquela leitura.
  Receita é gravada por `paymentId` UMA vez (via a criação idempotente da `NotaFiscal`), independentemente
  do ciclo da assinatura e de o telefone ter sido ou não entregue — um Pix pago cujo pedido venceu entra
  na receita mesmo indo a revisão.
- **ativos** = profissional verificado, com `recebePedidos` ligado e ≥1 ação (evento com `professionalId`)
  nos últimos 30 dias. Coluna **Ativos**.
- **publicação** = perfis publicados (`perfilPublicoOptIn = true`) / profissionais cadastrados. Coluna
  **Publicados** (contagem) e o alerta usa a fração.
- **fechamento e ticket (D+14)** = respostas de fechamento (`fechamento_respondido`); a coluna
  **Fechamentos** mostra `FECHOU/total`. **Ticket** = média do `valorCentavos` das respostas FECHOU com
  valor. É a melhor proxy de valor de obra fechada por contato entregue.

## Janelas

O painel mostra 7/30/90 dias (seletor). Os alertas usam janelas específicas (ver abaixo). Todas as janelas
são por `createdAt` do evento.

## Alertas (os "kills")

Limiares no arquivo único `src/lib/metricas/limiares.ts` (todos com padrão seguro, ajustáveis por env). Cada
alerta só dispara respeitando o mínimo de amostra, e só **na mudança de estado** (não repete). Calculados
pelo worker 1x/dia e enviados ao operador pelo canal de aviso existente; o estado fica em `SystemState`
(`alertas:estado`) e aparece no painel.

| Alerta | Condição | Mínimo de amostra | Env |
| --- | --- | --- | --- |
| cálculo→pedido baixo | taxa < 2,5% | ≥ 200 cálculos | `ALERTA_CALC_PEDIDO_MIN`, `ALERTA_CALC_PEDIDO_AMOSTRA` |
| publicação baixa | publicados/cadastrados < 30% | ≥ 20 cadastros | `ALERTA_PUBLICACAO_MIN`, `ALERTA_PUBLICACAO_CADASTROS` |
| atendimento baixo | atendimento < 60% (30 dias) | ≥ 10 consentidos (30 dias) | `ALERTA_ATENDIMENTO_MIN`, `ALERTA_ATENDIMENTO_CONSENTIDOS` |
| cidade parada | ≥ 3 ativos e 0 pedido em 45 dias | — | `ALERTA_CIDADE_ATIVOS_MIN`, `ALERTA_CIDADE_SEM_PEDIDO_DIAS` |
| poucos Pro | assinantes/publicados < 10% | ≥ 20 publicados | `ALERTA_PRO_MIN`, `ALERTA_PRO_PUBLICADOS` |
| RPP_lead baixo | RPP_lead < R$ 20 | ≥ 30 consentidos | `ALERTA_RPP_LEAD_MIN_CENTAVOS`, `ALERTA_RPP_LEAD_CONSENTIDOS` |

Aviso fora da janela de 24 h: o texto livre ao operador pode não ser entregue pela Meta (vai a REVIEW na
outbox); o **painel é o registro durável** do alerta. Não criamos modelo aprovado novo para alerta genérico
(há `aviso_operador`, de conteúdo específico, que não serve para alerta genérico).

## Painel do operador (`/admin/painel`)

- Acesso: o número de `OWNER_ALERT_WHATSAPP` manda **PAINEL** ao WhatsApp do serviço e recebe um link mágico
  de uso único (mesmo mecanismo de sessão do perfil), válido por 30 minutos, que abre uma sessão em cookie
  httpOnly. Sem sessão → **404**. Página `noindex`, `force-dynamic`. Nenhum token novo em env.
- Conteúdo: tabela por cidade (7/30/90 dias) com cálculos, cliques no CTA, pedidos, consentidos, ofertas,
  aceites, entregas, receita, atendimento %, mediana até o aceite, ativos, publicados, fechamentos e ticket;
  totais; o estado do disjuntor da cobrança e da qualidade do WhatsApp; e os alertas ativos.

## Monitor de qualidade do WhatsApp

Rotina diária (`src/lib/metricas/whatsapp-qualidade.ts`): consulta a Graph API do número
(`quality_rating`, `messaging_limit_tier`, `status`) e dos modelos da WABA (`name`, `status`, `category`),
grava em `SystemState` e, **na mudança de estado**, avisa o operador e mostra no painel. Disjuntor: qualidade
**RED** (ou a flag `whatsapp:qualidade:disjuntor` em `SystemState`) **suspende as mensagens não
transacionais** (D+14, convites, avisos de marketing); ofertas de pedido, entrega de contato e cobrança
continuam. **YELLOW** só gera alerta. A WABA é a própria do PedreirosBR (`WHATSAPP_WABA_ID`, padrão
`1607116050902503`). Nos testes a rede é simulada; nunca chamamos a Meta de verdade.

Os avisos deste monitor também saem **por e-mail** quando o alerta por e-mail está configurado, uma vez por
mudança — pelo WhatsApp eles só são enfileirados com a janela de 24 h do operador aberta. Entre uma rotina
diária e outra, a **sonda** (`src/lib/metricas/whatsapp-sonda.ts`) confere a cada 15 minutos se a Meta ainda
aceita o token e o número. Ver "Vigilância própria" em `docs/OPERACAO.md`.
