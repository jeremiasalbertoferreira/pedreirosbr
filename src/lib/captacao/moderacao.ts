/**
 * Captação sob demanda (fase 15) — comandos do OPERADOR pelo WhatsApp para marcar um candidato.
 * SÓ do número OWNER_ALERT_WHATSAPP. Sem rotas públicas novas.
 *
 * Comandos: CONTATADO <código> (operador já falou com o candidato) e RECUSOU <código> (o candidato não
 * quer / não serve — fica de fora das próximas sugestões, por place_id e telefone enquanto houver telefone;
 * SÓ por place_id depois da limpeza de 30 dias, fase 16). O código é o curto, aleatório, que vai na mensagem
 * companheira (nunca o id interno). CONTATADO nunca desfaz uma recusa: a recusa é memória de deduplicação.
 */
import { prisma } from "../db";
import { normalizarWhatsApp } from "../public-request";

function ehOperador(de: string): boolean {
  const operador = normalizarWhatsApp(process.env.OWNER_ALERT_WHATSAPP);
  return !!operador && normalizarWhatsApp(de) === operador;
}

export type ComandoCaptacao = { acao: "contatado" | "recusou"; codigo: string };

export function lerComandoCaptacao(texto: string): ComandoCaptacao | null {
  const t = texto.normalize("NFD").replace(/\p{M}/gu, "").trim().toLowerCase();
  const m = /^(contatado|contatei|recusou|recusado|recusar)\b[\s:.\-]*([a-f0-9]{6,16})\s*$/.exec(t);
  if (!m) return null;
  return { acao: m[1].startsWith("contat") ? "contatado" : "recusou", codigo: m[2] };
}

/**
 * Trata CONTATADO/RECUSOU do operador. Devolve true se era um comando de captação do operador e foi
 * tratado (o webhook não segue para os outros fluxos). Fora do operador, devolve false sem alterar nada.
 * Nunca "cadastrado" por aqui — essa marca nasce do cadastro real do profissional.
 */
export async function tratarComandoCaptacao(
  de: string,
  texto: string,
  responder: (para: string, texto: string) => Promise<void>,
): Promise<boolean> {
  if (!ehOperador(de)) return false;
  const comando = lerComandoCaptacao(texto);
  if (!comando) return false;

  const alvo = await prisma.candidatoCaptacao.findUnique({ where: { codigo: comando.codigo } });
  let resposta: string;
  if (!alvo) {
    resposta = `Não encontrei candidato com o código ${comando.codigo}.`;
  } else if (alvo.status === "cadastrado") {
    // Fase 16: o nome do Google já pode ter sido removido (cadastrado só guarda o vínculo ao cadastro).
    const rotulo = alvo.nome || `O candidato ${comando.codigo}`;
    resposta = `${rotulo} já se cadastrou no PedreirosBR; nada a marcar.`;
  } else if (comando.acao === "contatado" && alvo.status === "recusou") {
    // CONTATADO NÃO desfaz uma recusa: ela é a memória de deduplicação (por place_id, mesmo após a limpeza).
    // Sem isso, trocar recusou→contatado faria o place_id voltar a ser sugerido, contrariando o próprio operador.
    const rotulo = alvo.nome || `O candidato ${comando.codigo}`;
    resposta = `${rotulo} está marcado como recusou — mantive a recusa (não vou sugerir de novo).`;
  } else {
    const novoStatus = comando.acao === "contatado" ? "contatado" : "recusou";
    // Convite automático que NÃO deu certo (recusado, falhou na entrega ou resultado incerto) devolve o
    // candidato ao operador: o aviso manda abordar à mão, então o CONTATADO precisa ser aceito. Um convite
    // que saiu normalmente continua fora do alcance do CONTATADO (o fluxo automático cuida dele).
    const conviteFalhou = alvo.status === "convidado" && (
      alvo.conviteStatus === "FAILED" || alvo.conviteStatus === "INCERTO" ||
      (await prisma.outboundMessage.findUnique({ where: { key: `recrut:cand:${alvo.id}` }, select: { state: true } }).catch(() => null))?.state === "REVIEW");
    // Escrita condicionada ao status atual (defesa contra corrida): CONTATADO só promove linha em aberto.
    const r = await prisma.candidatoCaptacao.updateMany({
      where: { codigo: comando.codigo, ...(novoStatus === "contatado" ? { status: { in: ["sugerido", "contatado", ...(conviteFalhou ? ["convidado"] : [])] } } : {}) },
      data: { status: novoStatus },
    });
    // Fase 16: candidato já limpo (conteúdo do Google removido após 30 dias) mostra rótulo neutro, sem quebrar.
    const rotulo = alvo.nome || `candidato ${comando.codigo}`;
    if (!r.count) {
      // Fase 17: CONTATADO num candidato que já saiu do fluxo do operador (convidado/interessado/saiu pelo
      // recrutamento) não altera nada — responde o estado real em vez de confirmar à toa.
      resposta = `${rotulo} está em "${alvo.status}" e não foi alterado.`;
    } else {
      resposta = novoStatus === "contatado"
        ? `Anotado: ${rotulo} marcado como contatado.`
        : `Anotado: ${rotulo} marcado como recusou — não vou sugerir de novo.`;
    }
  }
  try {
    await responder(de, resposta);
  } catch {
    console.error("[captacao] resposta ao operador não enviada");
  }
  return true;
}
