import { randomBytes, createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "./db";
import { CONSENT_VERSION, canonicoWhatsApp, normalizarWhatsApp } from "./public-request";
import { descricaoPropostaPedreiro, ofertaVagaCidadeHabilitada, ofertaProTexto } from "./proposta";
import { getOficioAtivo, SITE_URL } from "../oficios";
import { listaDisponivel, listaDoResultado, urlLista } from "./lista-compras";
import { JANELA_ENTREGA_DIAS, cidadeTemAssinanteAtivo, contarPedidosValidos, recontarLeadsTerritorio } from "./pedidos";
import { distribuirLeadModeloNovo } from "./modelo-novo";
import { registrarEventoNegocio, type EntradaEvento } from "./metricas/eventos";
import { iniciarEscopo, escopoClienteHabilitado } from "./escopo";
import { marcarCandidatoCadastrado, vincularCandidatoPorRef } from "./captacao";
import { confirmarEntradaAnunciante } from "./anuncios/anunciante";

/**
 * A autorização de repasse viaja na própria mensagem que a pessoa envia.
 * Marcar a caixa no site não basta: quem preenche o formulário pode não ser o
 * dono do telefone. O dono lê "AUTORIZO CONTATO" no texto antes de enviar.
 */
export const SUFIXO_AUTORIZACAO = "AUTORIZO CONTATO";

export async function criarVerificacao(kind: string, whatsapp: string, data: Prisma.InputJsonValue, opts: { autorizaContato?: boolean } = {}) {
  const token = randomBytes(24).toString("hex");
  await prisma.verificationRequest.create({ data: {
    tokenHash: createHash("sha256").update(token).digest("hex"), kind, whatsapp, data,
    expiresAt: new Date(Date.now() + 30 * 60000),
  } });
  const number = process.env.WHATSAPP_PUBLIC_NUMBER ?? "5511952133575";
  const comando = `CONFIRMAR ${token}${opts.autorizaContato ? ` ${SUFIXO_AUTORIZACAO}` : ""}`;
  return `https://wa.me/${number}?text=${encodeURIComponent(comando)}`;
}

export async function confirmarWhatsApp(sender: string, text: string): Promise<boolean> {
  if (!/^confirmar\b/i.test(text.trim())) return false;
  const match = /^confirmar ([a-f0-9]{48})( autorizo contato)?$/i.exec(text.trim().replace(/\s+/g, " "));
  const autorizouNaMensagem = !!match?.[2];
  const tokenHash = match ? createHash("sha256").update(match[1]).digest("hex") : null;
  // A Meta pode entregar o remetente sem o nono dígito; o cadastro guarda a forma canônica.
  const whatsapp = canonicoWhatsApp(sender.slice(2));
  let distribuirDepois: string | null = null;
  // Escopo do cliente (fase 11): iniciado APÓS o commit (como a distribuição), sem segurar a transação do
  // negócio. Só para pedido autorizado e com a flag ligada; iniciarEscopo revalida e é idempotente.
  let iniciarEscopoDepois: string | null = null;
  // Captação (fase 15): telefone do profissional que acabou de confirmar — se bater com um candidato
  // sugerido, marca-o como "cadastrado" (best-effort, fora da transação do negócio).
  let marcarCadastradoDepois: string | null = null;
  // Recrutamento (fase 17): ref do convite — vincula o candidato ao cadastro mesmo com telefone diferente.
  let vincularRefDepois: string | null = null;
  // Eventos do funil (fase 7): coletados dentro da transação e gravados DEPOIS do commit — nunca
  // seguram nem derrubam a transação do negócio.
  const eventos: EntradaEvento[] = [];
  await prisma.$transaction(async tx => {
    const request = tokenHash ? await tx.verificationRequest.findUnique({ where: { tokenHash } }) : null;
    // A repeated, already completed confirmation must not produce another reply.
    if (request?.whatsapp === whatsapp && request.consumedAt) return;
    if (!request || request.whatsapp !== whatsapp || request.expiresAt <= new Date()) {
      // Uniform guidance avoids exposing whether a token exists or who owns it.
      // At most one queued warning per sender/hour, including concurrent retries.
      const warningKey = createHash("sha256").update(`${sender}:${Math.floor(Date.now() / 3600000)}`).digest("hex");
      await tx.outboundMessage.createMany({ skipDuplicates: true, data: [{
        key: `verification-help:${warningKey}`, recipient: sender, kind: "TEXT", payload: {
          text: "Não foi possível usar esta confirmação. O link pode ter vencido (validade de 30 minutos), estar incompleto ou ter sido aberto com outro número. Volte à calculadora em https://pedreirosbr.com.br e solicite um novo link. Para cadastro de profissional, acesse https://pedreirosbr.com.br/para-pedreiros. Envie a mensagem completa pelo mesmo WhatsApp informado no formulário. Esta tentativa não confirmou nem alterou seu cadastro e não gerou cobrança.",
        },
      }] });
      return;
    }
    // A request can only have been loaded when its token hash was parsed.
    if (!tokenHash) return;
    const claimed = await tx.verificationRequest.updateMany({ where: { tokenHash, consumedAt: null }, data: { consumedAt: new Date() } });
    if (!claimed.count) return;
    const data = request.data as Record<string, string>;
    let response: string;
    // Lista de materiais (fase 18): linha anexada ao FIM da resposta ao CONFIRMAR, montada à parte para
    // sobreviver ao corte de tamanho (a URL com o token nunca é truncada no meio).
    let linhaListaExtra = "";
    if (request.kind === "PROFESSIONAL") {
      const existing = await tx.professional.findUnique({ where: { whatsapp } });
      const billing = existing ? await tx.billingSubscription.findUnique({ where: { professionalId: existing.id } }) : null;
      // Opt-in opcional do cadastro: "Quero receber contatos de clientes". Só liga quando marcado;
      // nunca desliga por aqui (desligar é só pelo comando PARAR PEDIDOS).
      const querReceber = (request.data as Record<string, unknown>).recebePedidos === true;
      // Versão aceita no cadastro, gravada no próprio pedido. Um link legado (emitido antes do deploy,
      // sem o campo) viu os termos ANTERIORES: registramos a versão legada, nunca a nova.
      const versaoAceita = typeof data.consentVersion === "string" ? data.consentVersion : CONSENT_VERSION;
      const primeiroNome = data.nome.split(" ")[0];
      if (billing && existing!.territorySlug !== data.territorySlug) {
        response = "Seu telefone foi confirmado, mas sua cidade tem uma assinatura ou reserva vinculada. A mudança de cidade precisa de atendimento; seu cadastro atual foi preservado.";
      } else {
        const optIn = querReceber ? { recebePedidos: true, recebePedidosEm: new Date(), recebePedidosVersao: versaoAceita, recebePedidosOrigem: "cadastro" } : {};
        // Funil: cadastro novo (não existia antes) e verificação do telefone do profissional.
        if (!existing) eventos.push({ tipo: "profissional_cadastrado", territorySlug: data.territorySlug });
        eventos.push({ tipo: "profissional_verificado", territorySlug: data.territorySlug });
        await tx.professional.upsert({ where: { whatsapp }, create: {
          nome: data.nome, whatsapp, territorySlug: data.territorySlug, origem: "para-pedreiros",
          verifiedAt: new Date(), consentAt: new Date(), consentVersion: versaoAceita,
          // Indicação (fase 12): vínculo gravado só na CRIAÇÃO (cadastro novo). Não altera um cadastro
          // existente que apenas reconfirma. O crédito é concedido quando este profissional publicar.
          ...(typeof data.indicadoPorId === "string" && data.indicadoPorId ? { indicadoPorProfessionalId: data.indicadoPorId } : {}),
          ...optIn,
        }, update: {
          nome: data.nome, territorySlug: data.territorySlug, verifiedAt: new Date(), consentAt: new Date(), consentVersion: versaoAceita,
          ...optIn,
          ...(existing && ["recusado", "expirado"].includes(existing.status) ? { status: "capturado", createdAt: new Date() } : {}),
          ...(existing && existing.territorySlug !== data.territorySlug ? { createdAt: new Date(), status: "capturado" } : {}),
        } });
        marcarCadastradoDepois = whatsapp;
        if (typeof data.ref === "string" && data.ref) vincularRefDepois = data.ref;
        const proposta = descricaoPropostaPedreiro();
        // Oferta do Pro (fase 10): só entra quando a cobrança está ATIVA (ofertaProTexto devolve "" caso
        // contrário — pausada/implantação não oferece). Sem urgência falsa; o comando ASSINAR já existe.
        const pro = ofertaProTexto();
        const proLinha = pro ? ` ${pro}` : "";
        // Onboarding do perfil (fase 8): o pedreiro monta o perfil aqui pelo WhatsApp (texto ou áudio),
        // vê a prévia e só publica com PUBLICAR. Mostramos o exemplo de como fica.
        const montarPerfil =
          "Seu perfil é grátis: me conte por aqui o que você faz, os bairros que atende e há quanto tempo trabalha " +
          "(pode mandar um ÁUDIO ou escrever começando com BIO:), e mande até 3 fotos de obra. Veja como fica: " +
          "pedreirosbr.com.br/pedreiro/exemplo. Quando gostar, envie PREVIA para ver o seu e PUBLICAR PERFIL para colocar no ar.";
        response = querReceber
          ? `Cadastro confirmado no PedreirosBR, ${primeiroNome}! ${montarPerfil} Você marcou que quer receber os contatos de clientes da sua cidade. ${proposta}${proLinha} Para parar quando quiser, envie PARAR PEDIDOS.`
          : `Cadastro confirmado no PedreirosBR, ${primeiroNome}! ${montarPerfil} Quando quiser receber os contatos de clientes, envie RECEBER PEDIDOS. ${proposta}${proLinha}`;
      }
    } else if (request.kind === "ANUNCIANTE_ENTRAR") {
      // Anunciante (fase 20): ativa a conta e responde, na mesma conversa, com o link de acesso ao painel.
      // Não toca em nenhum outro kind. Sem PII; sem mensagem que não seja resposta a esta.
      response = await confirmarEntradaAnunciante(tx, request.data as Record<string, unknown>, whatsapp);
    } else {
      const lead = await tx.lead.findUniqueOrThrow({ where: { id: data.leadId } });
      // Vale a autorização que o próprio dono do número enviou, não a caixa marcada no formulário.
      const autorizado = !!lead.consentAt && autorizouNaMensagem;
      await tx.lead.update({ where: { id: lead.id }, data: {
        verifiedAt: new Date(), deliveryState: autorizado ? "WAITING_PROFESSIONAL" : "NOT_REQUESTED",
        ...(lead.consentAt && !autorizado ? { consentAt: null, descricao: null } : {}),
      } });
      // Funil: telefone confirmado (todo pedido) e, quando o dono autorizou o repasse, pedido consentido.
      eventos.push({ tipo: "pedido_verificado", territorySlug: lead.territorySlug, leadId: lead.id, dados: { servico: lead.servico } });
      if (autorizado) eventos.push({ tipo: "pedido_consentido", territorySlug: lead.territorySlug, leadId: lead.id, dados: { servico: lead.servico } });
      // Pedido NOMINAL (fase 8): nomeia o profissional escolhido e repete a regra do SIM, coerente com o que
      // o cliente leu no formulário ("vai primeiro para [Nome]").
      const nomeado = autorizado && lead.preferredProfessionalId
        ? await tx.professional.findUnique({ where: { id: lead.preferredProfessionalId }, select: { nome: true } })
        : null;
      // Alcance autorizado (fase 9): quando o pedido pode ir além da própria cidade (raio > 0), o texto diz
      // "cidade ou de uma cidade próxima da região", coerente com o que o cliente marcou. Pedido só-cidade
      // (nominal ou legado, alcance 0) mantém a linguagem de cidade.
      const regiao = (lead.alcanceKm ?? 0) > 0 ? " ou de uma cidade próxima da região" : "";
      // Contato PRÓPRIO (fase 10): o pedido nasceu do link pessoal /ir do profissional. Vai DIRETO a ele, de
      // graça (ele não paga taxa) — o texto reflete isso e não promete a etapa de pagar/aceitar.
      const ehProprioLead = lead.origem === "link_pedreiro";
      // O cliente recebe a situação real da cidade, não uma promessa em aberto.
      const situacao = !autorizado
        ? "Seu telefone não será compartilhado com profissionais."
        : nomeado && ehProprioLead
          ? `Você autorizou enviar este pedido e seu WhatsApp para ${nomeado.nome.split(" ")[0]} em ${data.city}. Seu contato vai direto para ${nomeado.nome.split(" ")[0]}, que você escolheu — ele recebe sem custo e chama você por aqui. Se ${nomeado.nome.split(" ")[0]} não puder atender, só oferecemos a outro profissional se você responder SIM quando perguntarmos. O pedido vale por ${JANELA_ENTREGA_DIAS} dias. Não há garantia de atendimento ou contratação. Para cancelar, responda SAIR.`
        : nomeado
          ? `Você autorizou enviar este pedido e seu WhatsApp para ${nomeado.nome.split(" ")[0]} em ${data.city}. Seu contato vai primeiro para ${nomeado.nome.split(" ")[0]}; ele pode pagar uma taxa ao PedreirosBR para recebê-lo e só o recebe se aceitar. Se ${nomeado.nome.split(" ")[0]} não aceitar, só oferecemos a outro profissional se você responder SIM quando perguntarmos. O pedido vale por ${JANELA_ENTREGA_DIAS} dias. Não há garantia de atendimento ou contratação. Para cancelar, responda SAIR.`
          : await cidadeTemAssinanteAtivo(tx, lead.territorySlug)
          ? `Você autorizou compartilhar este pedido e seu WhatsApp com o PedreirosBR em ${data.city}. Seu contato vai para um profissional por vez da sua cidade${regiao}; o profissional pode pagar uma taxa ao PedreirosBR para recebê-lo. Se ele não aceitar, podemos oferecer a outro; só quem aceitar recebe seu telefone e chama você por aqui. O pedido vale por ${JANELA_ENTREGA_DIAS} dias. Não há garantia de atendimento ou contratação. Para cancelar a autorização, responda SAIR.`
          : `Você autorizou compartilhar este pedido e seu WhatsApp com o PedreirosBR em ${data.city}. Ainda não há profissional disponível nessa cidade para receber seu pedido agora. Seu contato vai para um profissional por vez da sua cidade${regiao}; o profissional pode pagar uma taxa ao PedreirosBR para recebê-lo e só quem aceitar recebe seu telefone. Seu pedido fica disponível por ${JANELA_ENTREGA_DIAS} dias; depois disso expira e seus dados não são repassados a ninguém. Para cancelar a autorização, responda SAIR.`;
      // Só pediu cópia: não é pedido válido; o contador da cidade é refeito a partir da tabela.
      if (!autorizado) await recontarLeadsTerritorio(tx, lead.territorySlug);
      // Pedido do link /ir não traz estimativa (não há cálculo): o disclaimer de estimativa fica de fora.
      const disclaimer = ehProprioLead ? "" : "Estimativa orientativa do PedreirosBR, não orçamento técnico. Confirme quantidades e preços com um profissional. ";
      response = `${data.summary}\n\n${data.materials || ""}\n\n${disclaimer}${situacao}`.replace(/\n{3,}/g, "\n\n");
      // Lista de materiais do pedido (fase 18): UMA linha, só aqui (resposta à mensagem que o próprio cliente
      // acabou de enviar, janela de 24 h aberta), só quando há lista disponível (há cálculo, token, dentro de
      // 60 dias e com o kill switch ligado). Não é mensagem separada, não usa template, nunca é reenviada nem
      // sai fora da janela, e nunca vai a quem não confirmou. Pedido sem cálculo (link /ir, nominal) não tem lista.
      const itensLista = listaDisponivel(lead) ? listaDoResultado(lead.resultado) : [];
      if (itensLista.length > 0 && lead.listaToken) {
        linhaListaExtra = `\n\nSua lista de materiais estimada, para conferir com o profissional e comparar preços: ${urlLista(SITE_URL, lead.listaToken)}`;
        eventos.push({ tipo: "lista_compras_oferecida", territorySlug: lead.territorySlug, leadId: lead.id, dados: { servico: lead.servico } });
      }
      if (autorizado) {
        // Territory.leads vem sempre da tabela Lead (pedidos válidos, pessoas distintas), nunca de incremento.
        const pessoas = await contarPedidosValidos(tx, lead.territorySlug, { dias: null });
        const aberta = pessoas >= getOficioAtivo().limiares.assinaturaPorTerritorio;
        // Uma cidade aberta não volta a fechar: os convites dependem do portão de demanda e de haver pedido aguardando (fila.ts).
        await tx.territory.upsert({ where: { slug: lead.territorySlug }, create: {
          slug: lead.territorySlug, nome: data.city, uf: data.uf, tipo: "cidade", leads: pessoas, assinaturaAtiva: aberta,
        }, update: { leads: pessoas, ...(aberta ? { assinaturaAtiva: true } : {}) } });
        // Modelo novo: distribui logo após o commit (fora da transação), para a oferta/entrega
        // existir e o aviso ao operador já refletir se foi a um profissional ou ficou sem.
        if (!ofertaVagaCidadeHabilitada()) distribuirDepois = lead.id;
        if (escopoClienteHabilitado()) iniciarEscopoDepois = lead.id;
        // Aviso ao operador: nenhum pedido autorizado fica sem que alguém saiba dele. EXCETO o contato PRÓPRIO
        // (link /ir): ele vai SÓ ao dono do link, então o telefone do cliente nunca é enviado ao operador — o
        // alerta (que leva o telefone) não é enfileirado. Antes do SIM do fallback, o único destino possível
        // do telefone é o dono do link.
        const operador = normalizarWhatsApp(process.env.OWNER_ALERT_WHATSAPP);
        if (operador && !ehProprioLead) {
          await tx.outboundMessage.createMany({ skipDuplicates: true, data: [{
            key: `alert:lead:${lead.id}`, recipient: operador, kind: "ALERT",
            payload: { leadId: lead.id, city: `${data.city}/${data.uf}`, summary: String(data.summary).slice(0, 400) },
          }] });
        }
      }
    }
    // Corta o miolo e preserva a linha da lista inteira (a URL com o token nunca é truncada).
    const texto = (linhaListaExtra ? response.slice(0, 3900 - linhaListaExtra.length) : response.slice(0, 3900)) + linhaListaExtra;
    await tx.outboundMessage.create({ data: { key: `verification:${tokenHash}`, recipient: sender, kind: "TEXT", payload: { text: texto } } });
  });
  // Funil (fase 7): grava os eventos coletados DEPOIS do commit. Nunca quebra o fluxo.
  for (const ev of eventos) await registrarEventoNegocio(ev);
  // Distribui o pedido recém-autorizado (modelo novo). Idempotente: os índices de LeadDelivery
  // impedem entrega dupla; o worker reprocessa caso esta chamada falhe.
  if (distribuirDepois) await distribuirLeadModeloNovo(distribuirDepois).catch(() => {});
  // Escopo do cliente (fase 11): depois da distribuição, abre o fluxo de perguntas (idempotente, não lança).
  if (iniciarEscopoDepois) await iniciarEscopo(iniciarEscopoDepois).catch(() => {});
  // Captação (fase 15): best-effort, nunca quebra o cadastro.
  if (marcarCadastradoDepois) await marcarCandidatoCadastrado(marcarCadastradoDepois).catch(() => {});
  // Recrutamento (fase 17): vínculo por ref do convite (telefone do cadastro pode diferir do Places).
  if (vincularRefDepois && marcarCadastradoDepois) await vincularCandidatoPorRef(vincularRefDepois, marcarCadastradoDepois).catch(() => {});
  return true;
}
