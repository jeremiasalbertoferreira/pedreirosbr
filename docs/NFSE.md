# NFS-e — nota fiscal de serviço (lado do código)

A fase 6 implementou **só o lado do código** da NFS-e. O PedreirosBR **não configura nada fiscal
sozinho**: a parte abaixo depende de decisões do dono e do contador.

## O que o código já faz

- Quando o webhook do Asaas confirma um pagamento (cobrança avulsa de contato de cliente **ou** mensalidade
  de assinatura), o sistema cria, de forma **idempotente**, uma linha em `NotaFiscal`
  (`origem = PAGAMENTO_AVULSO | MENSALIDADE`, `paymentId` único, `valorCentavos`, `professionalId`). Repetir
  o webhook não duplica a nota. Isso **não altera** a lógica de entrega do contato.
- A nota **nunca** guarda CPF/CNPJ (já está no Asaas) nem telefone de cliente.
- Estado inicial:
  - **PENDENTE_CONFIG** — falta configuração fiscal (o padrão de hoje). Emissão **manual**.
  - **PENDENTE** — há configuração fiscal; pronta para emitir.
- Com `NFSE_AUTOMATICA=true` **e** a configuração fiscal presente, o worker emite as notas PENDENTE pelo
  endpoint de notas fiscais do Asaas (`src/lib/nfse.ts`, `emissorAsaas`) e grava `EMITIDA` + `numero`, ou
  `ERRO` para conferência. Sem a flag ou sem config, o worker é **no-op** e nunca chama rede (inclusive em teste).
- `/api/internal/operations` (GET, token do worker) lista as notas PENDENTE_CONFIG / PENDENTE / ERRO
  (sem telefone/CPF) e informa `nfseAutomaticaEnabled` e `nfseConfigurada`.

## Variáveis de ambiente

| Variável | Padrão | Efeito |
| --- | --- | --- |
| `NFSE_AUTOMATICA` | `false` | Liga a emissão automática pelo worker. Só funciona com a config abaixo e o Asaas pronto. |
| `NFSE_SERVICO_CODIGO` | — | Código do serviço municipal (item da lista de serviços / CNAE do município). |
| `NFSE_SERVICO_DESCRICAO` | — | Descrição do serviço que aparece na nota. |
| `NFSE_ISS_ALIQUOTA` | — | Alíquota do ISS (%), número entre 0 e 100. |

Faltando qualquer uma das três de configuração, a nota fica **PENDENTE_CONFIG** e nada é emitido.

## O que o dono / contador precisa definir (parte fiscal — NÃO feita aqui)

1. **Regime tributário e inscrição municipal** da JEAFEX Tecnologia Ltda. para emitir NFS-e no município.
2. **Item da lista de serviços (LC 116/2003) e CNAE** correspondentes ao serviço prestado (intermediação /
   publicidade / assinatura de software — confirmar com o contador).
3. **Alíquota de ISS** aplicável no município.
4. **Configuração fiscal no Asaas** (certificado digital / integração de notas fiscais, dados do emitente,
   habilitação da emissão de NFS-e na conta). A conta Asaas é **compartilhada com outro produto**: alinhar
   antes de ligar a emissão automática.
5. Enquanto 1–4 não estiverem prontos, emitir as notas **manualmente pelo Emissor Nacional** (as notas
   ficam listadas como PENDENTE_CONFIG em `/api/internal/operations`).

Só depois de tudo definido e testado em sandbox, ligar `NFSE_AUTOMATICA=true` com as três variáveis de
configuração preenchidas.
