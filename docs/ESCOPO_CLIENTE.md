# Escopo do cliente (fase 11)

Depois que o cliente **confirma** o pedido pelo WhatsApp (a janela de 24 h está aberta, porque ele acabou de
falar conosco), um fluxo curto de perguntas levanta o escopo do serviço. É uma **máquina de estados** em
`src/lib/escopo.ts`: ela decide os passos, as transições e quando o escopo conclui.

## O que é perguntado

Em ordem, cada passo com a opção **PULAR**:

1. **Tipo de serviço** — só se faltar no pedido (pedido de calculadora já tem serviço; este passo quase nunca aparece).
2. **Medidas aproximadas** — opções numeradas (faixas de tamanho).
3. **Bairro** — texto curto, sanitizado.
4. **Prazo desejado** — opções numeradas.
5. **Fotos** — até 3 fotos opcionais (uma por vez); responda **PRONTO** para concluir.

No fim, o cliente recebe um resumo com a **faixa de custo da calculadora** (nunca da IA), com o rótulo literal
**"estimativa, não orçamento"** e **"o valor final é combinado com o profissional"**. O número só aparece quando
há medidas (faixa de custo calculada); sem medidas, não há número.

## Regras

- **Não atrasa a distribuição.** O pedido já consentido entra na fila normal em `verification.ts`, como
  sempre. O escopo roda em paralelo e só **enriquece** a oferta/entrega ao profissional se os dados chegarem
  antes do envio (`detalhesEscopoParaProfissional`).
- **Fotos só vão ao profissional junto com a entrega do contato** (quando o telefone é efetivamente
  entregue). Nunca na oferta paga (que não tem telefone). As fotos são processadas como o portfólio do perfil
  (`sharp` → WebP, **EXIF/GPS removidos**, ~400 KB), guardadas no Postgres ligadas ao pedido.
- **SAIR/APAGAR** do cliente funcionam em qualquer passo: revogam o pedido que aguarda e interrompem o escopo,
  apagando as fotos já enviadas.
- **Escopo abandonado expira em 24 h** sem atividade (worker `expirarEscoposAntigos`), sem efeito colateral.
- **Retenção LGPD (fase 6):** as fotos e os textos livres do escopo (medidas/bairro/serviço/prazo) são
  apagados junto com a anonimização do pedido (`src/lib/retencao.ts`).
- **Sem PII nos eventos:** `escopo_iniciado`, `escopo_concluido`, `foto_recebida` gravam só o tipo do evento,
  a cidade (`territorySlug`) e o `leadId` — nunca telefone, nome, serviço ou medida.

## IA (opcional)

Com `IA_API_KEY`/`IA_API_URL` configuradas (as mesmas da fase 8), a IA tem um papel só: **extrair** de um
texto livre qual das opções fechadas o cliente quis dizer (quando ele não respondeu com o número). Ela
**nunca** calcula valor nem escreve o número: a faixa de custo vem sempre das calculadoras e o resumo é
determinístico (texto fixo + os dados coletados + os rótulos literais). Sem IA (padrão), as perguntas são
fechadas, com opções numeradas, e nada de rede é chamado. Os testes nunca chamam a IA de verdade.

## Variáveis de ambiente

| Variável | Padrão | Efeito |
| --- | --- | --- |
| `ESCOPO_CLIENTE_ENABLED` | `false` | Liga o fluxo de escopo do cliente. Desligado (padrão seguro), nada muda: o cliente que escreve recebe a ajuda de sempre e nenhuma pergunta é feita. |

As variáveis de IA (`IA_API_KEY`, `IA_API_URL`, `IA_MODELO_RESUMO`) são as mesmas da fase 8 e continuam com
padrão desligado.

## Testes

`tests/escopo.test.cjs` (`npm run test:escopo`): fluxo completo sem IA, PULAR em cada passo, foto sem EXIF,
resumo com os rótulos e número só com medidas, escopo não altera distribuição nem cobrança, fotos só com a
entrega, SAIR interrompe, expiração em 24 h e limpeza pela retenção LGPD. Rede (Meta) 100% simulada; IA nunca
é chamada.
