/**
 * D+14 "fechou? por quanto?" (fase 7). 14 dias depois da ENTREGA do contato, o PROFISSIONAL recebe UMA
 * pergunta: "O serviço com o cliente de [serviço] em [bairro/cidade] fechou? Responda FECHOU 1500,
 * NAO FECHOU ou AINDA NAO." A resposta vira o evento fechamento_respondido (valor em centavos, sem PII)
 * e aparece no painel. Uma pergunta por entrega, NUNCA repetida.
 *
 * Fora da janela de 24 h a pergunta só sai pelo modelo aprovado WHATSAPP_TEMPLATE_FECHAMENTO; vazio =
 * não envia e a entrega fica PENDENTE (registrada), tentando de novo quando a janela abrir. É mensagem
 * NÃO transacional: suspensa quando o disjuntor de qualidade do WhatsApp estiver ligado (RED/flag).
 */
import type { PrismaClient } from "@prisma/client";
import { prisma } from "../db";
import { getCidade } from "../data/cidades";
import { janelaAberta } from "../contato-whatsapp";
import { paraFormatoInternacional, enviarMensagemTexto, enviarFechamentoTemplate, nomeModeloFechamento, whatsappConfigurado } from "../whatsapp";
import { mensagensNaoTransacionaisSuspensas } from "./whatsapp-qualidade";
import { registrarEventoNegocio } from "./eventos";

type Env = Record<string, string | undefined>;

/** Dias após a entrega para perguntar. Padrão 14 (env com faixa segura). */
export function fechamentoDias(env: Env = process.env): number {
  const n = Number(env.FECHAMENTO_DIAS ?? "14");
  return Number.isInteger(n) && n >= 1 && n <= 180 ? n : 14;
}

function labelCidade(territorySlug: string): string {
  const c = getCidade(territorySlug);
  return c ? `${c.nome}/${c.uf}` : territorySlug;
}

/** Texto livre da pergunta (dentro da janela de 24 h do profissional). */
function textoPergunta(servico: string, cidade: string): string {
  return `O serviço com o cliente de ${servico} em ${cidade} fechou? ` +
    `Responda FECHOU e o valor (ex.: FECHOU 1500), NAO FECHOU ou AINDA NAO. Isso nos ajuda a mandar pedidos melhores.`;
}

export type RespostaFechamento = { resposta: "FECHOU" | "NAO_FECHOU" | "AINDA_NAO"; valorCentavos: number | null };

/**
 * Interpreta a resposta do profissional. "FECHOU 1500" → 150000 centavos; "FECHOU" sem valor → valor nulo;
 * "NAO FECHOU"/"AINDA NAO" → sem valor. Aceita acentos, pontuação e separador de milhar do valor.
 * Devolve null se não for uma resposta de fechamento.
 */
export function interpretarRespostaFechamento(texto: string): RespostaFechamento | null {
  const t = texto.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();
  if (/^(nao|n) ?fechou\b/.test(t) || t === "nao fechou" || t === "nao fechei") return { resposta: "NAO_FECHOU", valorCentavos: null };
  if (/^(ainda nao|ainda|nao sei)\b/.test(t)) return { resposta: "AINDA_NAO", valorCentavos: null };
  if (/^fech(ou|ei|amos|ado)\b/.test(t) || t === "fechou") {
    // Pega o primeiro número (reais). Aceita "1.500", "1500", "r$ 1500", "1500,00".
    const m = t.replace(/r\$\s*/g, "").match(/(\d[\d.]*)(?:,(\d{1,2}))?/);
    if (!m) return { resposta: "FECHOU", valorCentavos: null };
    const reais = parseInt(m[1].replace(/\./g, ""), 10);
    if (!Number.isFinite(reais) || reais < 0 || reais > 100000000) return { resposta: "FECHOU", valorCentavos: null };
    const cent = m[2] ? parseInt(m[2].padEnd(2, "0"), 10) : 0;
    return { resposta: "FECHOU", valorCentavos: reais * 100 + cent };
  }
  return null;
}

/**
 * Worker: envia a pergunta D+14 às entregas ENTREGUE há >= N dias que ainda não foram perguntadas.
 * Uma por entrega. Dentro da janela, texto livre; fora, só pelo modelo (vazio → fica PENDENTE). Suspenso
 * quando o disjuntor de qualidade está ligado (não transacional). Devolve quantas perguntas saíram.
 */
export async function perguntarFechamentosDevidos(db: PrismaClient, agora: Date = new Date(), max = 200): Promise<number> {
  if (!whatsappConfigurado()) return 0;
  // Mensagem não transacional: não sai com o WhatsApp em RED (ou flag do operador). Tenta no próximo tick.
  if (mensagensNaoTransacionaisSuspensas()) return 0;
  const corte = new Date(agora.getTime() - fechamentoDias() * 86400000);
  const devidas = await db.leadDelivery.findMany({
    where: {
      estado: "ENTREGUE", entregueEm: { lt: corte },
      OR: [{ fechamentoEstado: null }, { fechamentoEstado: "PENDENTE" }],
    },
    include: { lead: true, professional: true }, take: max, orderBy: { entregueEm: "asc" },
  });
  const temModelo = !!nomeModeloFechamento();
  let enviadas = 0;
  for (const d of devidas) {
    const servico = (d.lead.resultado as { summary?: string } | null)?.summary ?? d.lead.servico;
    const cidade = labelCidade(d.lead.territorySlug);
    const aberta = await janelaAberta(db, paraFormatoInternacional(d.professional.whatsapp), agora);
    if (!aberta && !temModelo) {
      // Fora da janela e sem modelo: registra como PENDENTE e não envia. Tenta de novo quando abrir a janela.
      await db.leadDelivery.updateMany({ where: { id: d.id, fechamentoEstado: null }, data: { fechamentoEstado: "PENDENTE" } });
      continue;
    }
    const r = aberta
      ? await enviarMensagemTexto(d.professional.whatsapp, textoPergunta(servico, cidade))
      : await enviarFechamentoTemplate(d.professional.whatsapp, servico, cidade);
    if (r.ok) {
      // Uma pergunta por entrega: só marca PERGUNTADO a partir de null/PENDENTE (NULL não casa com notIn no SQL).
      const marcou = await db.leadDelivery.updateMany({
        where: { id: d.id, OR: [{ fechamentoEstado: null }, { fechamentoEstado: "PENDENTE" }] },
        data: { fechamentoEstado: "PERGUNTADO", fechamentoPerguntadoEm: agora },
      });
      if (marcou.count) enviadas++;
    }
    // Falha de envio: deixa como está (null/PENDENTE) para a próxima rodada; nunca marca PERGUNTADO à toa.
  }
  return enviadas;
}

/**
 * Registra a resposta do profissional a uma pergunta D+14. Atualiza a entrega PERGUNTADA mais recente dele
 * para RESPONDIDO e grava o evento fechamento_respondido (valor em centavos, sem PII). Resposta repetida
 * não duplica (o guard fechamentoEstado=PERGUNTADO só casa uma vez). Devolve o texto da confirmação, ou
 * null se não havia pergunta aberta para este profissional.
 */
export async function registrarRespostaFechamento(
  professional: { id: string; nome: string }, parsed: RespostaFechamento,
): Promise<string | null> {
  const aberta = await prisma.leadDelivery.findFirst({
    where: { professionalId: professional.id, fechamentoEstado: "PERGUNTADO" },
    orderBy: { fechamentoPerguntadoEm: "desc" }, include: { lead: true },
  });
  if (!aberta) return null;
  const marcou = await prisma.leadDelivery.updateMany({
    where: { id: aberta.id, fechamentoEstado: "PERGUNTADO" },
    data: {
      fechamentoEstado: "RESPONDIDO", fechamentoRespondidoEm: new Date(),
      fechamentoResposta: parsed.resposta, fechamentoValorCentavos: parsed.resposta === "FECHOU" ? parsed.valorCentavos : null,
    },
  });
  if (!marcou.count) return null; // corrida: já respondida; não duplica
  await registrarEventoNegocio({
    tipo: "fechamento_respondido", territorySlug: aberta.lead.territorySlug, leadId: aberta.leadId,
    professionalId: professional.id, deliveryId: aberta.id,
    valorCentavos: parsed.resposta === "FECHOU" ? parsed.valorCentavos : null,
    dados: { resposta: parsed.resposta },
  });
  const primeiroNome = professional.nome.split(" ")[0];
  if (parsed.resposta === "FECHOU") {
    const valor = parsed.valorCentavos != null
      ? ` Anotamos ${(parsed.valorCentavos / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" })}.`
      : "";
    return `Que bom, ${primeiroNome}!${valor} Obrigado por contar — isso ajuda a mandar pedidos melhores para você. 🧱`;
  }
  if (parsed.resposta === "NAO_FECHOU") {
    return `Obrigado por avisar, ${primeiroNome}. Anotamos que não fechou. Isso nos ajuda a melhorar os pedidos que enviamos.`;
  }
  return `Valeu, ${primeiroNome}. Anotamos que ainda não há definição. Se fechar, é só nos contar: FECHOU e o valor.`;
}
