# NFS-e — registro de pendências (emissão manual)

Decisão do dono (08/12/2026): as **notas são emitidas manualmente com o contador**. O código **não emite
nota automaticamente, não chama rede e não pede configuração fiscal**. Ele só **registra a pendência** de
cada pagamento confirmado, para o contador emitir à mão (Emissor Nacional) e dar baixa.

## O que o código faz

- Quando o webhook do Asaas confirma um pagamento (cobrança avulsa de contato de cliente, mensalidade
  de assinatura **ou**, na fase 20, **recarga de saldo de anúncio**), o sistema cria, de forma **idempotente**,
  uma linha em `NotaFiscal` (`origem = PAGAMENTO_AVULSO | MENSALIDADE | RECARGA_ANUNCIO`, `paymentId` único,
  `valorCentavos`, `estado = PENDENTE`). Em `RECARGA_ANUNCIO` o `professionalId` é **nulo** e o `anuncianteId`
  é preenchido (as demais origens seguem com `professionalId`). Repetir o webhook não duplica a nota. Isso
  **não altera** a lógica de entrega.
- A nota **nunca** guarda CPF/CNPJ (já está no Asaas) nem telefone de cliente.
- `/api/internal/operations` (GET, token do worker) lista as notas pendentes (PENDENTE_CONFIG / PENDENTE /
  ERRO) sem dados sensíveis, para o contador saber o que falta emitir.

Não há variáveis de ambiente de NFS-e nem emissor automático: foram retiradas por decisão do dono.

## O que o dono / contador precisa definir (parte fiscal — feita à mão)

1. Regime tributário e inscrição municipal da JEAFEX Tecnologia Ltda. para emitir NFS-e.
2. Item da lista de serviços (LC 116/2003) e CNAE correspondentes ao serviço prestado.
3. Alíquota de ISS aplicável no município.
4. Emitir cada nota pelo **Emissor Nacional** a partir da lista de pendências e dar baixa manualmente.
