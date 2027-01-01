import { prisma } from "./db";
import type { OutboundMessage } from "@prisma/client";
import { avisosFinanceirosHabilitados, enviarAvisoFinanceiro, enviarAvisoOperador, enviarAvisoOperadorFoto, enviarImagemWhatsApp, enviarMensagemTexto, enviarNovoLead, enviarConviteTerritorio, enviarPedidoDisponivel, enviarListaCaptacaoOperador, nomeModeloPedidoDisponivel, paraFormatoInternacional, whatsappConfigurado, type ResultadoEnvio } from "./whatsapp";
import { enviarRecrutamento, reconciliarRecrutamentoEntrega } from "./captacao/recrutamento";
import { situacaoAvisoOperador, textoAvisoFotoLivre, type SituacaoCidadeOperador } from "./aviso-operador";
import { getCidade } from "./data/cidades";
import { normalizarWhatsApp } from "./public-request";
import { janelaAberta } from "./contato-whatsapp";
import { numerosOficiais } from "./whatsapp-transicao";
import { cidadeTemAssinanteAtivo } from "./pedidos";
import { ofertaVagaCidadeHabilitada, textoAssinaturaMensal, precoPorPorteAtivo, textoNovidadePrecoPorPorte, DATA_PRECO_POR_PORTE } from "./proposta";
import { cobrancaAutomaticaHabilitada as cobrancaLigadaOutbox } from "./asaas";
import { elegivelParaEntrega, revisarEntregaPaga, liberarOfertaNaoEnviada } from "./modelo-novo";
import { estornoCreditoArg } from "./creditos";
import { podeRepassar } from "./repasse";
import { registrarEventoNegocio } from "./metricas/eventos";
import { mensagensNaoTransacionaisSuspensas } from "./metricas/whatsapp-qualidade";
import { detalhesEscopoParaProfissional, enfileirarFotosParaProfissional, escopoInterrompido } from "./escopo";
import { enfileirarCaptacao, captacaoAtiva, captacaoAindaValida, montarListaOperadorAtualizada, CAPTACAO_RETENCAO_DIAS } from "./captacao";
import { recrutamentoAtivo } from "./captacao/config";

/** Esperas, em minutos, antes da 2ª, 3ª e 4ª tentativa. Depois disso, REVIEW. */
const ESPERAS_MIN = [1, 5, 30];

/** Texto livre da oferta paga (dentro da janela de 24 h do profissional). Sem telefone do cliente.
 *  Preço por tamanho da obra (fase 19): mostra o porte/faixa antes do aceite, quando houver. */
function textoOfertaLivre(city: string, servico: string, preco: string, porteTexto?: string): string {
  return `Novo pedido em ${city}: ${servico}.${porteTexto ? ` ${porteTexto}.` : ""} Para receber o telefone deste cliente, responda QUERO ESTE — ${preco} por este cliente (Pix; você só paga depois de aceitar). ` +
    `Ou responda ASSINAR para receber todos por ${textoAssinaturaMensal()}/mês. Para dispensar, responda NAO QUERO.`;
}

/**
 * Entrega do telefone do cliente ao profissional. Modelo novo (payload.leadDeliveryId): texto livre
 * dentro da janela de 24 h, com a nota do contador de grátis/assinatura; fora da janela, modelo novo_lead.
 * Legado (sem leadDeliveryId): sempre o modelo novo_lead, como antes.
 */
async function enviarLeadOutbox(recipient: string, payload: Record<string, string>): Promise<ResultadoEnvio> {
  if (typeof payload.leadDeliveryId !== "string") {
    return enviarNovoLead(recipient, payload.city, payload.summary, payload.phone);
  }
  const nota = payload.nota ? payload.nota : "";
  // Escopo do cliente (fase 11): enriquece a ENTREGA do contato com os dados já informados (bairro, prazo,
  // medidas, nº de fotos) — lido na hora do envio, para o escopo preenchido depois da distribuição também
  // chegar. Só junto do contato (aqui há telefone), nunca na oferta sem telefone.
  const detalhes = payload.leadId ? await detalhesEscopoParaProfissional(payload.leadId) : "";
  const extra = [nota, detalhes].filter(Boolean).join("\n\n");
  const aberta = await janelaAberta(prisma, paraFormatoInternacional(recipient));
  if (aberta) {
    return enviarMensagemTexto(recipient, `Novo cliente em ${payload.city}!\n\n${payload.summary}\nWhatsApp do cliente: ${payload.phone}${extra ? `\n\n${extra}` : ""}`);
  }
  return enviarNovoLead(recipient, payload.city, `${payload.summary}${extra ? ` — ${extra}` : ""}`, payload.phone);
}

/**
 * Sem repetição cega após timeout: SENT tem ID, REVIEW exige conciliação.
 * A única repetição automática é a recusa temporária declarada pela Meta
 * (ver ResultadoEnvio.retentavel), em que nada chegou a ser entregue.
 */
export async function processarOutbox(opts: { incluirRecrutamento?: boolean } = {}) {
  if (!whatsappConfigurado()) return { processed: 0 };
  // Convites de recrutamento (fase 17) drenam SÓ no worker: o webhook não os envia (evita que um webhook
  // do número oficial — ou de id desconhecido — dispare convites a candidato). O teto/horário já são no envio.
  const incluirRecrutamento = opts.incluirRecrutamento === true;
  // Usar o relógio do banco em UTC (formato do Prisma) evita atrasos por
  // arredondamento de milissegundos ou diferença de horário entre servidores.
  // Prioriza a oferta ao profissional e a entrega do telefone (OFERTA/LEAD) sobre o resto (fase 9: a oferta
  // deve sair logo após o consentimento). Dentro de cada prioridade, o mais antigo primeiro.
  const pending = await prisma.$queryRaw<OutboundMessage[]>`
    SELECT * FROM "OutboundMessage"
    WHERE state = 'PENDING' AND "nextAttemptAt" <= (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::timestamp(3)
      AND (kind <> 'BILLING' OR ${avisosFinanceirosHabilitados()})
      AND kind <> 'CAPTACAO'
      AND (kind <> 'RECRUTAMENTO' OR ${incluirRecrutamento})
      -- Fase 22: CAPTACAO_OP também só drena no WORKER (incluirRecrutamento), DEPOIS de enfileirar/enviar os
      -- convites de RECRUTAMENTO — assim o aviso nunca induz contato manual a quem será convidado automaticamente.
      AND (kind <> 'CAPTACAO_OP' OR ${incluirRecrutamento})
    ORDER BY CASE
        WHEN kind IN ('OFERTA', 'LEAD') THEN 0
        WHEN kind = 'RECRUTAMENTO' THEN 1
        WHEN kind = 'CAPTACAO_OP' THEN 3
        ELSE 2 END, "createdAt" ASC LIMIT 10
  `;
  let processed = 0;
  for (const job of pending) {
    const claimed = await prisma.outboundMessage.updateMany({ where: { key: job.key, state: "PENDING" }, data: { state: "SENDING", attempts: { increment: 1 } } });
    if (!claimed.count) continue;
    const payload = job.payload as Record<string, string>;
    // Pergunta de fallback nominal ao CLIENTE (fase 8): texto livre, só sai na janela de 24 h do cliente.
    // Fora da janela, adia (tenta de novo em 1 h) em vez de falhar: o pedido continua PERGUNTADO (coerente)
    // e, se a janela não reabrir, expira naturalmente nos 7 dias. Nunca libera o pedido a outro sem o SIM.
    if (job.kind === "TEXT" && job.key.startsWith("nominal-ask:")) {
      if (!(await janelaAberta(prisma, paraFormatoInternacional(job.recipient)))) {
        await prisma.outboundMessage.update({ where: { key: job.key }, data: { state: "PENDING", nextAttemptAt: new Date(Date.now() + 3600000) } });
        continue;
      }
    }
    // Escopo do cliente (fase 11): uma pergunta/resumo pendente NÃO deve sair se o cliente cancelou (SAIR/
    // APAGAR) ou o escopo expirou entre o enfileiramento e o envio. Descarta o job nesse caso.
    if (job.kind === "TEXT" && job.key.startsWith("escopo:")) {
      const leadIdEscopo = job.key.split(":")[2];
      if (leadIdEscopo && (await escopoInterrompido(leadIdEscopo))) {
        await prisma.outboundMessage.delete({ where: { key: job.key } });
        continue;
      }
    }
    // Disjuntor de qualidade do WhatsApp (fase 7): convite é mensagem NÃO transacional. Com RED/flag,
    // segura o envio (tenta de novo em 1 h) sem marcar REVIEW. Ofertas/entrega/cobrança não passam aqui.
    if (job.kind === "INVITE" && mensagensNaoTransacionaisSuspensas()) {
      await prisma.outboundMessage.update({ where: { key: job.key }, data: { state: "PENDING", nextAttemptAt: new Date(Date.now() + 3600000) } });
      continue;
    }
    // Trava da oferta antiga: convite de vaga por cidade pendente não é enviado com a flag desligada.
    if (job.kind === "INVITE" && !ofertaVagaCidadeHabilitada()) {
      await prisma.outboundMessage.update({ where: { key: job.key }, data: { state: "REVIEW" } });
      continue;
    }
    // Mensagem companheira da captação: revalida no envio que o pedido ainda está sem profissional (não foi
    // atendido/cancelado entre a busca e o envio). Se não, descarta o job — nunca sugere pedido já resolvido.
    if (job.kind === "TEXT" && job.key.startsWith("captacao-msg:")) {
      const leadIdCap = job.key.split(":")[2];
      // Fase 16: a companheira carrega nomes/telefones do Places. `createdAt` = data de obtenção do conteúdo;
      // se já passou de 30 dias, o conteúdo está vencido pela retenção — descarta sem enviar.
      const vencida = Date.now() - job.createdAt.getTime() > CAPTACAO_RETENCAO_DIAS * 86400000;
      if (vencida || (leadIdCap && !(await captacaoAindaValida(leadIdCap)))) {
        await prisma.outboundMessage.delete({ where: { key: job.key } });
        continue;
      }
    }
    // Lista ao operador pelo MODELO captacao_candidatos_operador (fase 17). Funciona fora da janela de 24 h.
    // Revalida vencimento (30 dias de obtenção) e que o pedido segue sem profissional; descarta se não.
    if (job.kind === "CAPTACAO_OP") {
      const leadIdOp = typeof payload.leadId === "string" ? payload.leadId : job.key.split(":")[2];
      const vencida = Date.now() - job.createdAt.getTime() > CAPTACAO_RETENCAO_DIAS * 86400000;
      if (vencida || (leadIdOp && !(await captacaoAindaValida(leadIdOp)))) {
        await prisma.outboundMessage.delete({ where: { key: job.key } });
        continue;
      }
      const operador = normalizarWhatsApp(process.env.OWNER_ALERT_WHATSAPP);
      if (!operador || operador !== normalizarWhatsApp(job.recipient)) {
        await prisma.outboundMessage.update({ where: { key: job.key }, data: { state: "REVIEW" } });
        continue;
      }
      // Fase 22: reavalia NO ENVIO o estado real de cada candidato e REAPLICA as exclusões da captação
      // original (opt-out/terminal/conteúdo limpo), usando os ids EXATOS gravados — nunca mistura candidatos
      // de outros pedidos nem reexpõe o telefone do cliente, e nunca induz contato em dobro.
      let lista = payload.lista;
      let texto = payload.texto ?? "";
      // Quem este aviso apresenta para abordagem manual. Sem reconstrução (payload armazenado), a lista é toda
      // manual: vale o conjunto original.
      let manuais: string[] = Array.isArray((payload as Record<string, unknown>).candidatoIds)
        ? ((payload as Record<string, unknown>).candidatoIds as string[]).filter((x) => typeof x === "string") : [];
      if (leadIdOp) {
        const candidatoIds = Array.isArray((payload as Record<string, unknown>).candidatoIds)
          ? ((payload as Record<string, unknown>).candidatoIds as string[]) : undefined;
        let atualizado: Awaited<ReturnType<typeof montarListaOperadorAtualizada>> | null = null;
        let falhou = false;
        try { atualizado = await montarListaOperadorAtualizada(leadIdOp, candidatoIds); }
        catch { falhou = true; }
        if (falhou) {
          // Com recrutamento ATIVO não dá para arriscar o payload manual possivelmente desatualizado: adia.
          if (recrutamentoAtivo()) {
            await prisma.outboundMessage.update({ where: { key: job.key }, data: { state: "PENDING", nextAttemptAt: new Date(Date.now() + 5 * 60000) } });
            processed++;
            continue;
          }
          // Recrutamento desligado: o payload manual armazenado está correto; segue com ele.
        } else if (atualizado) {
          if (atualizado.vazio) {
            // Nenhum candidato válido restou (todos saíram/limparam): não há a quem sugerir — descarta o aviso.
            await prisma.outboundMessage.delete({ where: { key: job.key } });
            processed++;
            continue;
          }
          lista = atualizado.lista;
          texto = atualizado.texto;
          manuais = atualizado.manuaisIds;
        }
      }
      // Trava do contato em dobro: grava ANTES de enviar quem o aviso manda abordar à mão. A partir daqui o
      // convite automático desses candidatos não sai mais (apresentadoComoManual), mesmo que a fila do convite
      // só volte a funcionar na próxima execução. Se a gravação falhar, o aviso NÃO sai sem a trava: fica para
      // daqui a 5 minutos.
      const payloadBase = job.payload as Record<string, unknown>;
      const gravarManuais = (ids: string[]) => prisma.outboundMessage.update({ where: { key: job.key }, data: { payload: { ...payloadBase, manuais: ids } } });
      try { await gravarManuais(manuais); } catch {
        await prisma.outboundMessage.update({ where: { key: job.key }, data: { state: "PENDING", nextAttemptAt: new Date(Date.now() + 5 * 60000) } });
        processed++;
        continue;
      }
      const res = await enviarListaCaptacaoOperador(job.recipient, payload.servico, payload.cidadeUf, lista, payload.painelUrl);
      if (res.ok && res.messageId) {
        await prisma.outboundMessage.update({ where: { key: job.key }, data: { state: "SENT", messageId: res.messageId } });
        await reconciliarEntrega(res.messageId);
        processed++;
        continue;
      }
      // Retentável (429/5xx): segue a política do outbox (espera e tenta de novo); esgotado → REVIEW.
      if (!res.ok && res.retentavel) {
        const espera = ESPERAS_MIN[job.attempts];
        // A Meta recusou (429/5xx com objeto de erro): o aviso NÃO saiu. Solta a trava — ninguém foi apresentado.
        await gravarManuais([]).catch(() => {});
        await prisma.outboundMessage.update({ where: { key: job.key }, data: espera !== undefined
          ? { state: "PENDING", nextAttemptAt: new Date(Date.now() + espera * 60000) } : { state: "REVIEW" } });
        processed++;
        continue;
      }
      // Só cai no texto livre numa recusa DEFINITIVA do modelo (HTTP 4xx, ex.: modelo ainda não aprovado).
      // Resultado AMBÍGUO (timeout/rede: a Meta pode ter aceitado o modelo) vai a REVIEW — nunca envia duas
      // vezes a mesma lista (M4). Fallback vale só na janela aberta do operador.
      const definitiva = /^http_4\d\d$/.test(res.motivo ?? "");
      if (!definitiva) {
        await prisma.outboundMessage.update({ where: { key: job.key }, data: { state: "REVIEW" } });
        processed++;
        continue;
      }
      const livre = await enviarMensagemTexto(job.recipient, texto);
      // Modelo E texto livre recusados de forma definitiva (4xx): o operador não viu a lista. Solta a trava,
      // senão um modelo rejeitado na Meta deixaria todo candidato sem convite automático para sempre.
      if (!livre.ok && /^http_4\d\d$/.test(livre.motivo ?? "")) await gravarManuais([]).catch(() => {});
      await prisma.outboundMessage.update({ where: { key: job.key }, data: {
        state: livre.ok && livre.messageId ? "SENT" : "REVIEW", messageId: livre.messageId,
      } });
      if (livre.messageId) await reconciliarEntrega(livre.messageId);
      processed++;
      continue;
    }
    // Recrutamento automático do candidato (fase 17): SEMPRE pelo número de recrutamento (nunca o oficial),
    // com todas as travas NO ENVIO (flag+número, dedup/opt-out, profissional/operador, horário, teto). Uma
    // tentativa, sem retentar: enviado→SENT, falhou→REVIEW, adiar(horário/teto)→PENDING, descartar→remove.
    if (job.kind === "RECRUTAMENTO") {
      const candId = typeof payload.candidatoId === "string" ? payload.candidatoId : "";
      const r = await enviarRecrutamento(candId);
      if (r.tipo === "enviado") {
        await prisma.outboundMessage.update({ where: { key: job.key }, data: { state: "SENT", messageId: r.messageId } });
        // Fase 22: callback de entrega/leitura/falha pode ter chegado ANTES de o messageId ser gravado aqui.
        // Reconcilia com MessageDelivery (persistido pelo callback) para refletir DELIVERED/REVIEW + auditoria.
        if (r.messageId) await reconciliarRecrutamentoEntrega(r.messageId).catch(() => {});
      } else if (r.tipo === "falhou") {
        await prisma.outboundMessage.update({ where: { key: job.key }, data: { state: "REVIEW" } });
      } else if (r.tipo === "adiar") {
        await prisma.outboundMessage.update({ where: { key: job.key }, data: { state: "PENDING", nextAttemptAt: r.ate } });
      } else {
        await prisma.outboundMessage.delete({ where: { key: job.key } });
      }
      processed++;
      continue;
    }
    let billingCity = "";
    if (job.kind === "BILLING") {
      const billing = await prisma.billingSubscription.findUnique({ where: { professionalId: payload.professionalId }, include: { professional: true } });
      const valid = billing?.subscriptionId === payload.subscriptionId && billing.professional.whatsapp === job.recipient &&
        (payload.action === "CANCELLED" ? billing.state === "CANCELLED" && billing.cancellationState === "CONFIRMED" :
          payload.action === "PAID" && billing.state === "READY" && billing.activePaymentId === payload.paymentId &&
          billing.professional.status === "assinante" && !["PROCESSING", "SUBMITTED", "REVIEW"].includes(billing.cancellationState ?? ""));
      if (!valid) {
        await prisma.outboundMessage.update({ where: { key: job.key }, data: { state: "REVIEW" } });
        continue;
      }
      // Derivar da assinatura verificada, inclusive para jobs antigos sem city.
      // Nunca extrair parâmetros do texto livre armazenado no payload.
      const city = getCidade(billing.territorySlug);
      billingCity = city ? `${city.nome}/${city.uf}` : billing.territorySlug;
    }
    // Modelo novo: entrega de telefone validada pela LeadDelivery (sem assento). O pedido precisa
    // seguir válido (consentido, verificado, dentro do prazo). Grátis/assinatura entram como ENVIANDO
    // (viram ENTREGUE só quando a Meta confirmar o envio, abaixo); PAGO já vem ENTREGUE após o pagamento.
    if (job.kind === "LEAD" && typeof payload.leadDeliveryId === "string") {
      const entrega = await prisma.leadDelivery.findUnique({ where: { id: payload.leadDeliveryId }, include: { lead: true, professional: true } });
      const estadoOk = !!entrega && (entrega.estado === "ENVIANDO" || entrega.estado === "ENTREGUE");
      const leadOk = !!entrega && estadoOk && entrega.professional.whatsapp === job.recipient &&
        elegivelParaEntrega(entrega.professional, entrega.lead, { exigeRecebePedidos: entrega.tipo !== "PAGO" });
      if (!entrega || !leadOk) {
        // Pausado (PARAR PEDIDOS), cidade mudada, pedido vencido ou consentimento revogado antes do envio:
        // um grátis/assinatura NÃO consome a cota sem o contato chegar. Cancela a entrega e devolve o
        // pedido à fila (vai a outro apto). PAGO segue para revisão (o pagador precisa ser atendido).
        if (entrega && (entrega.tipo === "GRATIS" || entrega.tipo === "ASSINATURA" || entrega.tipo === "PROPRIO" || entrega.tipo === "CREDITO")) {
          await prisma.$transaction([
            prisma.leadDelivery.updateMany({ where: { id: entrega.id, estado: { in: ["ENVIANDO", "ENTREGUE"] } }, data: { estado: "CANCELADO", entregueEm: null } }),
            prisma.lead.updateMany({ where: { id: entrega.leadId, deliveryState: "QUEUED" }, data: { deliveryState: "WAITING_PROFESSIONAL" } }),
            prisma.outboundMessage.delete({ where: { key: job.key } }),
            // Crédito (fase 12): o contato não chegou → devolve o crédito consumido (idempotente).
            ...(entrega.tipo === "CREDITO" ? [prisma.creditoMovimento.createMany(estornoCreditoArg(entrega.professionalId, entrega.id))] : []),
          ]);
          processed++;
          continue;
        }
        // PAGO: o cliente já pagou, mas o pedido deixou de ser repassável (SAIR/expiração entre o pagamento e
        // o envio). Não entrega o telefone; manda a cobrança ao mesmo fluxo de conciliação/estorno (REVIEW
        // financeiro + aviso ao operador), para não ficar um Pix pago sem contato e fora da fila financeira.
        if (entrega) await revisarEntregaPaga(entrega.id);
        await prisma.outboundMessage.update({ where: { key: job.key }, data: { state: "REVIEW" } });
        continue;
      }
    } else if (job.kind === "OFERTA") {
      // Oferta paga sem telefone. Só vale enquanto o pedido está OFERECIDO e o profissional segue apto na hora
      // do envio: mesma checagem de aptidão da seleção (verificado, não bloqueado, cidade no alcance do
      // pedido, recebePedidos, consentimento vivo) — assim um profissional bloqueado/pausado após a seleção
      // não recebe a oferta. elegivelParaEntrega traz o status bloqueado e o alcance autorizado do pedido.
      const entrega = await prisma.leadDelivery.findUnique({ where: { id: payload.leadDeliveryId }, include: { lead: true, professional: true } });
      const viva = !!entrega && entrega.estado === "OFERECIDO" && entrega.professional.whatsapp === job.recipient &&
        elegivelParaEntrega(entrega.professional, entrega.lead, { exigeRecebePedidos: true });
      // Revalida a cobrança: se foi desligada depois de a oferta nascer, não cobra — vai a revisão.
      if (!viva || !cobrancaLigadaOutbox()) {
        // Não prende o pedido: libera a oferta não enviada (volta à fila para o próximo apto) e arquiva o job.
        if (entrega) await liberarOfertaNaoEnviada(entrega.id, entrega.leadId);
        await prisma.outboundMessage.update({ where: { key: job.key }, data: { state: "REVIEW" } });
        continue;
      }
      const aberta = await janelaAberta(prisma, paraFormatoInternacional(job.recipient));
      // Fora da janela e sem o modelo pedido_disponivel configurado: NÃO envia. Deixa a oferta
      // pendente (tenta de novo em 1 h) e avisa o operador uma vez por dia. Nunca entrega telefone aqui.
      if (!aberta && !nomeModeloPedidoDisponivel()) {
        await prisma.outboundMessage.update({ where: { key: job.key }, data: { state: "PENDING", nextAttemptAt: new Date(Date.now() + 3600000) } });
        const operador = normalizarWhatsApp(process.env.OWNER_ALERT_WHATSAPP);
        if (operador) {
          const dia = new Date().toISOString().slice(0, 10);
          await prisma.outboundMessage.createMany({ skipDuplicates: true, data: [{
            key: `alert:oferta-sem-modelo:${dia}`, recipient: operador, kind: "TEXT",
            payload: { text: "PedreirosBR — operador: há oferta(s) de pedido paga aguardando envio fora da janela de 24 h, mas o modelo WHATSAPP_TEMPLATE_PEDIDO_DISPONIVEL não está configurado. Configure o modelo pedido_disponivel para enviar. Nada foi entregue." },
          }] });
        }
        processed++;
        continue;
      }
      // Aviso de novidade do preço por tamanho da obra (fase 19b): UMA vez por profissional cadastrado ANTES
      // da mudança, na primeira oferta PAGA enviada em texto livre (dentro da janela) depois do deploy.
      // Marcador durável (Professional.avisoPrecoPorteEm), sem PII. Fora da janela (template) não cabe a linha.
      // Dispara assim que o preço por porte está ativo (vale no deploy), uma vez por profissional cadastrado
      // ANTES da mudança (createdAt < DATA). Não gatilha pela data corrente: o preço já mudou no deploy, então
      // avisar silenciaria menos do que esperar 15/12. Marcador durável evita repetição.
      const mostrarNovidade = aberta && precoPorPorteAtivo() &&
        !entrega.professional.avisoPrecoPorteEm && entrega.professional.createdAt < DATA_PRECO_POR_PORTE;
      const textoOferta = mostrarNovidade
        ? `${textoNovidadePrecoPorPorte()}\n\n${textoOfertaLivre(payload.city, payload.servico, payload.preco, payload.porteTexto)}`
        : textoOfertaLivre(payload.city, payload.servico, payload.preco, payload.porteTexto);
      const resultadoOferta = aberta
        ? await enviarMensagemTexto(job.recipient, textoOferta)
        : await enviarPedidoDisponivel(job.recipient, payload.city, payload.porteTexto ? `${payload.porteTexto} — ${payload.servico}` : payload.servico, payload.preco, textoAssinaturaMensal());
      if (resultadoOferta.ok && resultadoOferta.messageId) {
        await prisma.leadDelivery.update({ where: { id: payload.leadDeliveryId }, data: { ofertaEnviadaEm: new Date() } }).catch(() => {});
        if (mostrarNovidade) await prisma.professional.update({ where: { id: entrega.professionalId }, data: { avisoPrecoPorteEm: new Date() } }).catch(() => {});
        // Funil (fase 7): a oferta PAGA foi efetivamente enviada (sem telefone). Grava com deliveryId e
        // cidade — base do "tempo até o aceite" (pareado com oferta_aceita por deliveryId no painel).
        await registrarEventoNegocio({ tipo: "oferta_enviada", territorySlug: entrega.lead.territorySlug,
          leadId: payload.leadId, professionalId: payload.professionalId, deliveryId: payload.leadDeliveryId,
          dados: { oferta: "paga", servico: entrega.lead.servico } });
        // Experimento de preço (fase 12): exposição medida AGORA (o profissional viu o preço), uma vez por
        // entrega, com deliveryId. Só quando o braço viajou no payload (experimento ligado).
        if (typeof payload.experimento === "string") {
          const holdoutRaw = (payload as Record<string, unknown>).holdout;
          await registrarEventoNegocio({ tipo: "experimento_exposicao", territorySlug: entrega.lead.territorySlug,
            leadId: payload.leadId, professionalId: payload.professionalId, deliveryId: payload.leadDeliveryId,
            dados: { experimento: payload.experimento, variante: String(payload.variante),
              holdout: holdoutRaw === true || holdoutRaw === "true",
              ...(typeof payload.porte === "string" ? { porte: payload.porte } : {}) } });
        }
      }
      // Falha no envio da oferta: não prende o pedido até os 7 dias — libera a oferta ainda OFERECIDO para
      // seguir ao próximo apto. A oferta não leva telefone, então reofertar não vaza contato.
      if (!(resultadoOferta.ok && resultadoOferta.messageId)) await liberarOfertaNaoEnviada(entrega.id, entrega.leadId);
      await prisma.outboundMessage.update({ where: { key: job.key }, data: {
        state: resultadoOferta.ok && resultadoOferta.messageId ? "SENT" : "REVIEW", messageId: resultadoOferta.messageId,
      } });
      if (resultadoOferta.messageId) await reconciliarEntrega(resultadoOferta.messageId);
      processed++;
      continue;
    }
    if (job.kind === "LEAD_FOTO") {
      // Foto do escopo do cliente (fase 11). Revalida NA HORA DO ENVIO que a entrega do contato A ESTE
      // profissional segue ENTREGUE e o pedido ainda é repassável — se o callback marcou a entrega como
      // falha e o pedido voltou à fila (indo a outro profissional), a foto NÃO sai para o destinatário errado.
      const foto = await prisma.leadFoto.findUnique({ where: { id: String(payload.leadFotoId ?? "") } });
      const entregaFoto = typeof payload.leadDeliveryId === "string"
        ? await prisma.leadDelivery.findUnique({ where: { id: payload.leadDeliveryId }, include: { lead: true, professional: true } })
        : null;
      const fotoValida = !!foto && !foto.apagadaEm && foto.bytes.length > 0 && !!entregaFoto &&
        entregaFoto.estado === "ENTREGUE" && entregaFoto.professional.whatsapp === job.recipient && podeRepassar(entregaFoto.lead);
      if (!fotoValida) {
        await prisma.outboundMessage.update({ where: { key: job.key }, data: { state: "REVIEW" } });
        continue;
      }
      // Mídia livre só sai na janela de 24 h do profissional (não há template de mídia aprovado). Fechada,
      // adia (tenta de novo em 1 h) em vez de falhar: o telefone já foi entregue à parte, a foto espera.
      if (!(await janelaAberta(prisma, paraFormatoInternacional(job.recipient)))) {
        await prisma.outboundMessage.update({ where: { key: job.key }, data: { state: "PENDING", nextAttemptAt: new Date(Date.now() + 3600000) } });
        continue;
      }
      const legenda = `Foto enviada pelo cliente${payload.city ? ` — pedido em ${payload.city}` : ""}.`;
      const envio = await enviarImagemWhatsApp(job.recipient, Buffer.from(foto.bytes), foto.contentType, legenda);
      const esperaFoto = !envio.ok && envio.retentavel ? ESPERAS_MIN[job.attempts] : undefined;
      if (esperaFoto !== undefined) {
        await prisma.outboundMessage.update({ where: { key: job.key }, data: { state: "PENDING", nextAttemptAt: new Date(Date.now() + esperaFoto * 60000) } });
        processed++;
        continue;
      }
      await prisma.outboundMessage.update({ where: { key: job.key }, data: {
        state: envio.ok && envio.messageId ? "SENT" : "REVIEW", messageId: envio.messageId,
      } });
      if (envio.messageId) await reconciliarEntrega(envio.messageId);
      processed++;
      continue;
    }
    if (job.kind === "LEAD" && typeof payload.leadDeliveryId !== "string") {
      const pro = await prisma.professional.findUnique({ where: { id: payload.professionalId } });
      const seat = pro ? await prisma.territorySeat.findUnique({ where: { territorySlug: pro.territorySlug } }) : null;
      // Carrega o pedido inteiro (QUEUED na cidade do profissional) e aplica a trava única de repasse:
      // consentimento vivo, dentro de 7 dias, não revogado/expirado e telefone não apagado (fase 6).
      const lead = payload.leadId ? await prisma.lead.findFirst({
        where: { id: payload.leadId, territorySlug: pro?.territorySlug, deliveryState: "QUEUED" },
      }) : null;
      const repassavel = !!lead && podeRepassar(lead);
      // O pedido não é elegível agora (profissional pausado por PARAR PEDIDOS, sem assento, etc.) mas o
      // envio NÃO começou: devolve o pedido à fila (WAITING_PROFESSIONAL) e remove este job, para que a
      // distribuição reenfileire quando o profissional voltar — e para que a expiração de 7 dias o alcance.
      // REVIEW fica reservado a envios incertos (falha/timeout depois de tentar enviar).
      if (repassavel && (pro?.status !== "assinante" || !pro.verifiedAt || !pro.recebePedidos || seat?.professionalId !== pro.id)) {
        await prisma.$transaction([
          prisma.lead.updateMany({ where: { id: lead!.id, deliveryState: "QUEUED" }, data: { deliveryState: "WAITING_PROFESSIONAL" } }),
          prisma.outboundMessage.delete({ where: { key: job.key } }),
        ]);
        continue;
      }
      // O pedido sumiu, venceu, foi revogado, anonimizado ou perdeu o consentimento: nada a entregar.
      if (!repassavel) {
        await prisma.outboundMessage.update({ where: { key: job.key }, data: { state: "REVIEW" } });
        continue;
      }
      // Envia o telefone ATUAL do lead (nunca o que ficou no payload, que pode estar defasado/apagado).
      payload.phone = lead!.whatsapp;
    }
    let telefoneDoPedido = "";
    let situacaoOperador: SituacaoCidadeOperador | undefined;
    let resumoOperador = payload.summary;
    let resultadoFoto: ResultadoEnvio | undefined;
    if (job.kind === "ALERT_FOTO") {
      // Aviso ao operador sobre uma foto nova para moderar. Só sai para o número configurado.
      const operador = normalizarWhatsApp(process.env.OWNER_ALERT_WHATSAPP);
      const codigo = String(payload.codigo ?? "");
      if (!operador || operador !== normalizarWhatsApp(job.recipient) || !/^[a-z0-9]{4,16}$/.test(codigo)) {
        await prisma.outboundMessage.update({ where: { key: job.key }, data: { state: "REVIEW" } });
        continue;
      }
      // Dentro da janela de 24h do operador, texto livre; fora dela, o modelo aprovado. O link de prévia
      // (privado, no-store/noindex) vai na mensagem para o operador conferir a foto antes de decidir.
      const previewUrl = typeof payload.previewUrl === "string" ? payload.previewUrl : undefined;
      const aberta = await janelaAberta(prisma, paraFormatoInternacional(operador));
      resultadoFoto = aberta
        ? await enviarMensagemTexto(operador, textoAvisoFotoLivre(codigo, previewUrl))
        : await enviarAvisoOperadorFoto(operador, codigo, previewUrl);
    }
    if (job.kind === "ALERT") {
      // Aviso interno ao operador sobre pedido autorizado. O telefone do cliente é lido
      // na hora do envio e só segue para o número configurado como operador.
      const lead = await prisma.lead.findUnique({ where: { id: payload.leadId } });
      const operador = normalizarWhatsApp(process.env.OWNER_ALERT_WHATSAPP);
      // Não avisar sobre pedido expirado, revogado, fora do prazo ou anonimizado: o telefone não circula.
      const vivoParaAviso = !!lead && podeRepassar(lead) && lead.deliveryState !== "DUPLICATE";
      if (!vivoParaAviso || !operador || operador !== normalizarWhatsApp(job.recipient)) {
        await prisma.outboundMessage.update({ where: { key: job.key }, data: { state: "REVIEW" } });
        continue;
      }
      telefoneDoPedido = lead.whatsapp;
      const temAssinanteAtivo = await cidadeTemAssinanteAtivo(prisma, lead.territorySlug);
      const profissionaisCadastrados = await prisma.professional.count({ where: { territorySlug: lead.territorySlug } });
      situacaoOperador = situacaoAvisoOperador({ profissionaisCadastrados, temAssinanteAtivo });
      // Modelo novo: diz ao operador o estado real — entregue (grátis/assinante), oferta paga enviada,
      // oferta paga ainda pendente de envio, ou sem profissional apto.
      if (!ofertaVagaCidadeHabilitada()) {
        const entrega = await prisma.leadDelivery.findFirst({
          where: { leadId: lead.id, estado: { in: ["ENVIANDO", "OFERECIDO", "AGUARDANDO_PAGAMENTO", "ENTREGUE"] } },
          orderBy: { createdAt: "desc" }, select: { tipo: true, estado: true, ofertaEnviadaEm: true },
        });
        const comoFoi = entrega?.tipo === "ASSINATURA" ? "assinante" : entrega?.tipo === "PAGO" ? "pago" : entrega?.tipo === "PROPRIO" ? "contato próprio" : entrega?.tipo === "CREDITO" ? "crédito" : "grátis";
        let linha: string;
        if (!entrega) linha = "Sem profissional apto no momento; o pedido aguarda.";
        else if (entrega.estado === "ENTREGUE" || entrega.estado === "ENVIANDO") linha = `Encaminhado a um profissional (${comoFoi}).`;
        else if (entrega.ofertaEnviadaEm) linha = "Oferta paga enviada a um profissional; aguardando QUERO ESTE/pagamento.";
        else linha = "Oferta paga a um profissional pendente de envio.";
        resumoOperador = `${payload.summary} — ${linha}`;
        // Captação sob demanda (fase 15): pedido autorizado SEM profissional apto (sem entrega/oferta a
        // ninguém). Só enfileira quando o recurso está ATIVO (flag + chave): sem a chave, nada acontece —
        // nenhuma linha de outbox. O job é assíncrono (worker) e idempotente por leadId; NÃO espera nem
        // afeta este aviso ao operador, que sai exatamente como hoje.
        if (!entrega && captacaoAtiva()) await enfileirarCaptacao(lead.id, operador);
      }
    }
    const result = job.kind === "BILLING" ? await enviarAvisoFinanceiro(job.recipient, payload.action, billingCity)
      : job.kind === "ALERT_FOTO" ? resultadoFoto!
      : job.kind === "ALERT" ? await enviarAvisoOperador(job.recipient, payload.city, resumoOperador, telefoneDoPedido, situacaoOperador!)
      : job.kind === "TEXT" ? await enviarMensagemTexto(job.recipient, payload.text)
      : job.kind === "LEAD" ? await enviarLeadOutbox(job.recipient, payload)
      : job.kind === "INVITE" ? await enviarConviteTerritorio(job.recipient, payload.name, payload.city, 1)
      : { ok: false, messageId: undefined } as ResultadoEnvio;
    const espera = !result.ok && result.retentavel ? ESPERAS_MIN[job.attempts] : undefined;
    if (espera !== undefined) {
      await prisma.outboundMessage.update({ where: { key: job.key }, data: {
        state: "PENDING", nextAttemptAt: new Date(Date.now() + espera * 60000),
      } });
      processed++;
      continue;
    }
    // Falha DEFINITIVA (HTTP 4xx) numa entrega grátis/assinatura: nada foi entregue, não consome a cota.
    // Cancela a entrega e devolve o pedido à fila. Resposta AMBÍGUA (timeout/rede/5xx) NÃO redistribui: a
    // Meta pode ter aceitado o envio — fica em REVIEW para o operador, sem reexpor o mesmo pedido a outro.
    const falhaDefinitiva = !result.ok && /^http_4\d\d$/.test(result.motivo ?? "");
    if (job.kind === "LEAD" && typeof payload.leadDeliveryId === "string" && falhaDefinitiva) {
      const entrega = await prisma.leadDelivery.findUnique({ where: { id: payload.leadDeliveryId } });
      if (entrega && (entrega.tipo === "GRATIS" || entrega.tipo === "ASSINATURA" || entrega.tipo === "PROPRIO" || entrega.tipo === "CREDITO")) {
        await prisma.$transaction([
          prisma.leadDelivery.updateMany({ where: { id: entrega.id, estado: { in: ["ENVIANDO", "ENTREGUE"] } }, data: { estado: "CANCELADO", entregueEm: null } }),
          prisma.lead.updateMany({ where: { id: payload.leadId, deliveryState: "QUEUED" }, data: { deliveryState: "WAITING_PROFESSIONAL" } }),
          prisma.outboundMessage.delete({ where: { key: job.key } }),
          ...(entrega.tipo === "CREDITO" ? [prisma.creditoMovimento.createMany(estornoCreditoArg(entrega.professionalId, entrega.id))] : []),
        ]);
        processed++;
        continue;
      }
    }
    // Envio aceito pela Meta (id presente): grátis/assinatura CONFIRMA a entrega (ENVIANDO → ENTREGUE).
    // Só agora a cota é consumida. PAGO já estava ENTREGUE desde o pagamento.
    if (job.kind === "LEAD" && typeof payload.leadDeliveryId === "string" && result.ok && result.messageId) {
      await prisma.leadDelivery.updateMany({ where: { id: payload.leadDeliveryId, estado: "ENVIANDO" }, data: { estado: "ENTREGUE", entregueEm: new Date() } });
      // Funil (fase 7): o telefone foi EFETIVAMENTE enviado. Grava contato_entregue (todos os tipos) COM
      // cidade e deliveryId — é o fluxo dominante (grátis). Para grátis/assinatura, a mensagem é a própria
      // oferta: grava também oferta_enviada. PAGO já teve oferta_enviada no envio da OFERTA.
      const tipo = typeof payload.tipo === "string" ? payload.tipo : undefined;
      const oferta = tipo === "ASSINATURA" ? "assinatura" : tipo === "PAGO" ? "paga" : tipo === "PROPRIO" ? "proprio" : tipo === "CREDITO" ? "credito" : "gratis";
      const slug = typeof payload.territorySlug === "string" ? payload.territorySlug : null;
      await registrarEventoNegocio({ tipo: "contato_entregue", territorySlug: slug, leadId: payload.leadId, professionalId: payload.professionalId, deliveryId: payload.leadDeliveryId, dados: { oferta } });
      // Escopo (fase 11): as fotos do cliente vão ao profissional SÓ agora, junto com a entrega do contato,
      // amarradas ao leadDeliveryId para revalidação no envio.
      if (typeof payload.leadId === "string" && typeof payload.professionalId === "string") {
        await enfileirarFotosParaProfissional(payload.leadId, payload.professionalId, payload.leadDeliveryId, job.recipient, payload.city).catch(() => {});
      }
      if (tipo === "GRATIS" || tipo === "ASSINATURA" || tipo === "PROPRIO" || tipo === "CREDITO") {
        await registrarEventoNegocio({ tipo: "oferta_enviada", territorySlug: slug, leadId: payload.leadId, professionalId: payload.professionalId, deliveryId: payload.leadDeliveryId, dados: { oferta } });
      }
    }
    await prisma.outboundMessage.update({ where: { key: job.key }, data: {
      state: result.ok && result.messageId ? "SENT" : "REVIEW", messageId: result.messageId,
    } });
    if (result.messageId) await reconciliarEntrega(result.messageId);
    processed++;
  }
  return { processed };
}

async function reconciliarEntrega(messageId: string) {
  await prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT key FROM "OutboundMessage" WHERE "messageId" = ${messageId} FOR UPDATE`;
    const job = await tx.outboundMessage.findUnique({ where: { messageId } });
    const receipt = await tx.messageDelivery.findUnique({ where: { messageId } });
    if (!job || !receipt || job.state === "DELIVERED") return;
    const delivered = receipt.state === "DELIVERED";
    await tx.outboundMessage.update({ where: { key: job.key }, data: { state: delivered ? "DELIVERED" : "REVIEW" } });
    if (job.kind === "LEAD") {
      const p = job.payload as { leadId: string; leadDeliveryId?: string };
      if (typeof p.leadDeliveryId === "string") {
        // Modelo novo. Entregue: confirma a LeadDelivery (ENVIANDO → ENTREGUE) e o pedido.
        // Falha de callback (failed) numa grátis/assinatura: cancela a entrega (devolve a cota) e
        // devolve o pedido à fila; PAGO fica em REVIEW (o pagador precisa ser atendido).
        const entrega = await tx.leadDelivery.findUnique({ where: { id: p.leadDeliveryId } });
        if (delivered) {
          await tx.leadDelivery.updateMany({ where: { id: p.leadDeliveryId, estado: "ENVIANDO" }, data: { estado: "ENTREGUE", entregueEm: new Date() } });
          await tx.lead.update({ where: { id: p.leadId }, data: { distribuido: true, deliveryState: "DELIVERED" } });
          // contato_entregue já é gravado no momento do ENVIO (acima, com cidade e deliveryId); não repetir aqui.
        } else if (entrega && (entrega.tipo === "GRATIS" || entrega.tipo === "ASSINATURA" || entrega.tipo === "PROPRIO" || entrega.tipo === "CREDITO")) {
          await tx.leadDelivery.updateMany({ where: { id: p.leadDeliveryId, estado: { in: ["ENVIANDO", "ENTREGUE"] } }, data: { estado: "CANCELADO", entregueEm: null } });
          await tx.lead.updateMany({ where: { id: p.leadId, deliveryState: "QUEUED" }, data: { deliveryState: "WAITING_PROFESSIONAL" } });
          // Crédito (fase 12): callback de falha → devolve o crédito consumido (idempotente).
          if (entrega.tipo === "CREDITO") await tx.creditoMovimento.createMany(estornoCreditoArg(entrega.professionalId, p.leadDeliveryId));
        } else {
          // PAGO cujo envio do telefone falhou no callback: marca o pedido e a COBRANÇA em revisão, para o
          // Pix pago aparecer na fila financeira de estorno (não só o pedido).
          await tx.lead.update({ where: { id: p.leadId }, data: { deliveryState: "REVIEW" } });
          if (entrega?.tipo === "PAGO") await tx.leadDelivery.updateMany({ where: { id: p.leadDeliveryId, cobrancaEstado: { not: "REVIEW" } }, data: { cobrancaEstado: "REVIEW" } });
        }
      } else {
        await tx.lead.update({ where: { id: p.leadId }, data: { distribuido: delivered, deliveryState: delivered ? "DELIVERED" : "REVIEW" } });
      }
    }
  });
}

export async function registrarEntregas(payload: unknown) {
  const body = payload as { entry?: { changes?: { value?: { metadata?: { phone_number_id?: string }; statuses?: { id?: string; status?: string }[] } }[] }[] };
  const oficiais = numerosOficiais();
  for (const e of body.entry ?? []) for (const c of e.changes ?? []) {
    if (!oficiais.includes(c.value?.metadata?.phone_number_id ?? "")) continue;
    for (const s of c.value?.statuses ?? []) {
      if (typeof s.id !== "string" || s.id.length > 512 || !["delivered", "read", "failed"].includes(s.status ?? "")) continue;
      const state = s.status === "failed" ? "FAILED" : "DELIVERED";
      await prisma.messageDelivery.upsert({ where: { messageId: s.id }, create: { messageId: s.id, state },
        update: state === "DELIVERED" ? { state } : {} });
      await reconciliarEntrega(s.id);
    }
  }
}
