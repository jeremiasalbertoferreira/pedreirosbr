import { Prisma } from "@prisma/client";
import { prisma } from "../db";
import { normalizarComando } from "../comandos-whatsapp";
import { canonicoWhatsApp } from "../public-request";
import { perfilPublicoHabilitado, portfolioHabilitado } from "./config";
import { interpretarServicos, nomesServicosPerfil, SERVICOS_PERFIL } from "./servicos";
import { gerarSlugPerfil } from "./slug";
import { STATUS_SEM_PERFIL, urlPerfil } from "./dados";
import { interpretarData, interpretarDias, nomesDias, formatarDataDisponivel } from "./disponibilidade";
import { criarLinkEdicao } from "./sessao";
import { criarLinkPrevia } from "./previa";
import { registrarFoto, aceitarLicencaFoto, contarFotosPublicadas, listarFotosDoPerfil, removerFoto, apagarPerfilCompleto, MAX_FOTOS_PUBLICADAS, type MotivoRecusaExtra } from "./fotos";
import { baixarMidiaWhatsApp, baixarAudioWhatsApp } from "../whatsapp";
import type { MidiaImagem, MidiaAudio } from "../whatsapp-payload";
import { registrarEventoNegocio } from "../metricas/eventos";
import { creditarIndicacaoAoPublicar } from "../creditos";
import { interpretarEspecialidades, nomesEspecialidades, ESPECIALIDADES } from "../../oficios/especialidades";
import { transcreverEResumirAudio, iaConfigurada } from "./onboarding";
import { SITE_URL } from "../../oficios";

export const BIO_MAX = 600;
export const BIO_MIN = 20;

export type ComandoPerfil =
  | { tipo: "ajuda" }
  | { tipo: "publicar" }
  | { tipo: "despublicar" }
  | { tipo: "apagar" }
  | { tipo: "previa" }
  | { tipo: "mostrar_whatsapp" }
  | { tipo: "ocultar_whatsapp" }
  | { tipo: "bio"; texto: string }
  | { tipo: "apagar_bio" }
  | { tipo: "servicos"; texto: string }
  | { tipo: "limpar_servicos" }
  | { tipo: "oficios"; texto: string }
  | { tipo: "limpar_oficios" }
  | { tipo: "disponivel"; texto: string }
  | { tipo: "dias"; texto: string }
  | { tipo: "editar" }
  | { tipo: "foto_ajuda" }
  | { tipo: "fotos_status" }
  | { tipo: "remover_foto"; codigo: string }
  | { tipo: "aceitar_licenca_foto"; codigo?: string };

/** Tira só o prefixo do comando ("BIO:") e devolve o resto como a pessoa escreveu (acentos preservados). */
function depoisDoPrefixo(texto: string, prefixo: RegExp): string | null {
  const limpo = texto.trim();
  const semAcento = limpo.normalize("NFD").replace(/\p{M}/gu, "");
  // NFD pode mudar o tamanho em casos raros; só usamos o índice se o tamanho bate.
  const base = semAcento.length === limpo.length ? limpo : semAcento;
  const m = prefixo.exec(semAcento);
  return m ? base.slice(m[0].length).trim() : null;
}

/**
 * Comandos de perfil pelo WhatsApp. Exatos: a frase inteira, ou o prefixo BIO:/SERVICOS: seguido do conteúdo.
 * "Quero ver meu perfil" não é comando.
 */
export function lerComandoPerfil(texto: string): ComandoPerfil | null {
  const n = normalizarComando(texto);
  if (["perfil", "meu perfil", "perfil publico", "meu perfil publico"].includes(n)) return { tipo: "ajuda" };
  if (["publicar", "publicar perfil", "publicar meu perfil", "ativar perfil", "ativar meu perfil"].includes(n)) return { tipo: "publicar" };
  if (["apagar perfil", "apagar meu perfil", "excluir perfil", "excluir meu perfil", "deletar perfil"].includes(n)) return { tipo: "apagar" };
  if (["previa", "previa do perfil", "ver previa", "previa perfil", "preview", "ver como fica"].includes(n)) return { tipo: "previa" };
  if (["despublicar perfil", "despublicar meu perfil", "ocultar perfil", "ocultar meu perfil", "desativar perfil"].includes(n)) return { tipo: "despublicar" };
  if (["mostrar whatsapp no perfil", "mostrar meu whatsapp no perfil", "mostrar whatsapp perfil"].includes(n)) return { tipo: "mostrar_whatsapp" };
  if (["ocultar whatsapp do perfil", "ocultar meu whatsapp do perfil", "ocultar whatsapp perfil"].includes(n)) return { tipo: "ocultar_whatsapp" };
  if (["apagar bio", "apagar minha bio", "remover bio"].includes(n)) return { tipo: "apagar_bio" };
  if (["limpar servicos", "apagar servicos", "remover servicos"].includes(n)) return { tipo: "limpar_servicos" };
  if (["limpar oficios", "apagar oficios", "remover oficios", "limpar especialidades", "apagar especialidades"].includes(n)) return { tipo: "limpar_oficios" };
  if (["editar perfil", "editar meu perfil", "quero editar perfil", "editar"].includes(n)) return { tipo: "editar" };
  if (["foto", "enviar foto", "adicionar foto", "mandar foto", "enviar fotos"].includes(n)) return { tipo: "foto_ajuda" };
  if (["fotos", "minhas fotos", "ver fotos", "status das fotos"].includes(n)) return { tipo: "fotos_status" };
  // Aceite da licença da foto (resposta à declaração curta quando a imagem vem sem legenda FOTO).
  // Preferimos "SIM <codigo>", que vincula o aceite a uma foto específica. SIM sem código só vale
  // quando há exatamente uma foto aguardando (resolvido em tratarComandoPerfil/aceitarLicencaFoto).
  const simComCodigo = /^sim[\s:]+([a-z0-9]{4,16})$/.exec(n);
  if (simComCodigo) return { tipo: "aceitar_licenca_foto", codigo: simComCodigo[1] };
  if (["sim", "sim confirmo", "confirmo", "aceito", "autorizo", "sim autorizo"].includes(n)) return { tipo: "aceitar_licenca_foto" };
  const bio = depoisDoPrefixo(texto, /^bio\s*[:\-]\s*/i);
  if (bio !== null) return { tipo: "bio", texto: bio };
  const servicos = depoisDoPrefixo(texto, /^(?:servicos|servico)\s*[:\-]\s*/i);
  if (servicos !== null) return { tipo: "servicos", texto: servicos };
  const oficios = depoisDoPrefixo(texto, /^(?:oficios|oficio|especialidades|especialidade)\s*[:\-]\s*/i);
  if (oficios !== null) return { tipo: "oficios", texto: oficios };
  // Comandos com argumento após a palavra: DISPONIVEL <dd/mm|HOJE>, DIAS <lista>, REMOVER FOTO <codigo>.
  const semAcento = texto.normalize("NFD").replace(/\p{M}/gu, "").trim();
  const remFoto = /^remover\s+foto\b[\s:.\-]*([a-z0-9]{4,16})\s*$/i.exec(semAcento);
  if (remFoto) return { tipo: "remover_foto", codigo: remFoto[1].toLowerCase() };
  const disp = /^disponivel\b[\s:.\-]*(.*)$/i.exec(semAcento);
  if (disp) return { tipo: "disponivel", texto: disp[1].trim() };
  const dias = /^dias\b[\s:.\-]*(.*)$/i.exec(semAcento);
  if (dias) return { tipo: "dias", texto: dias[1].trim() };
  return null;
}

const CONTROLE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u200B-\u200F\u202A-\u202E]/g;

const TELEFONE = /(?:\+?55\s*)?\(?\b\d{2}\)?[\s.-]*9?\d{4}[\s.-]*\d{4}\b/g;
// Telefone local SEM DDD, com prefixos comuns (tel/zap/fone/cel/whats/contato/número): 8 ou 9 dígitos,
// com separador opcional (espaço/ponto/hífen), cobrindo "98888-7777", "8888 7777", "988887777".
const TELEFONE_LOCAL = /\b9?\d{4}[\s.\-]?\d{4}\b/g;
const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
const LINK = /\b(?:https?:\/\/|www\.)\S+|\b[\w-]+\.(?:com|com\.br|net|org|br)\b\S*/gi;

/**
 * Limpa a bio: sem caracteres de controle, espaços repetidos reduzidos, no máximo BIO_MAX caracteres.
 * Telefone, e-mail e links escritos na bio são removidos: o contato só aparece pelo botão de WhatsApp,
 * que tem escolha própria (perfilWhatsappPublico).
 */
export function limparBio(texto: string): { bio: string; truncada: boolean; contatoRemovido: boolean } {
  let bio = texto.replace(CONTROLE, "");
  const antes = bio;
  bio = bio.replace(EMAIL, " ").replace(LINK, " ").replace(TELEFONE, " ").replace(TELEFONE_LOCAL, " ");
  const contatoRemovido = bio !== antes;
  bio = bio.replace(/[ \t]+/g, " ").replace(/ *\n */g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  if (bio.length <= BIO_MAX) return { bio, truncada: false, contatoRemovido };
  return { bio: bio.slice(0, BIO_MAX).trim(), truncada: true, contatoRemovido };
}

function ajuda(p: { slug: string | null; publicado: boolean; whatsappPublico: boolean; bio: string | null; servicos: string[]; oficios?: string[] }): string {
  const link = p.slug ? urlPerfil(p.slug) : null;
  const estado = p.publicado && link
    ? `Seu perfil está PUBLICADO: ${link}`
    : link
      ? `Seu perfil está em RASCUNHO (ninguém o vê ainda).`
      : "Você ainda não tem perfil público.";
  const servicos = nomesServicosPerfil(p.servicos ?? []);
  const oficios = nomesEspecialidades(p.oficios ?? []);
  return [
    "🧱 Seu perfil público no PedreirosBR",
    estado,
    `Apresentação: ${p.bio ? "preenchida" : "vazia"}`,
    `Serviços: ${servicos.length ? servicos.join("; ") : "nenhum"}`,
    `Ofícios: ${oficios.length ? oficios.join("; ") : "nenhum"}`,
    `Botão de WhatsApp no perfil: ${p.whatsappPublico ? "visível" : "oculto"}`,
    "",
    "Monte seu rascunho e veja como fica antes de publicar. Envie:",
    "• BIO: seguido da sua apresentação (20 a 600 caracteres, sem telefone, e-mail ou links) — ou mande um ÁUDIO contando o que faz",
    "• SERVICOS: seguido dos serviços, separados por vírgula",
    "• OFICIOS: seus ofícios/especialidades, separados por vírgula",
    "• FOTO + imagem: mande uma foto de obra sua (passa por conferência antes de aparecer)",
    "• DISPONIVEL 15/03 (ou DISPONIVEL HOJE) e DIAS seg,ter,qua para mostrar sua disponibilidade",
    "• PREVIA: link privado para ver como o perfil vai ficar",
    p.publicado ? "• DESPUBLICAR PERFIL (esconde) · APAGAR PERFIL (apaga textos e fotos)" : "• PUBLICAR PERFIL (coloca no ar)",
    "• EDITAR PERFIL: link para editar tudo pelo site",
    p.whatsappPublico ? "• OCULTAR WHATSAPP DO PERFIL" : "• MOSTRAR WHATSAPP NO PERFIL",
    "",
    `Veja um exemplo de como fica: ${SITE_URL}/pedreiro/exemplo`,
    "Publicar é escolha sua: nada vai ao ar sem o seu PUBLICAR, e só aparece o que você mandar aqui.",
  ].join("\n");
}

/**
 * Garante que o profissional tem um endereço (slug) sorteado, criando um se faltar. Usado por PUBLICAR e
 * por PREVIA — assim a prévia já mostra o endereço definitivo e publicar depois não troca o link.
 * Devolve o slug, ou null se não conseguiu criar (colisões seguidas do código aleatório).
 */
async function garantirSlug(id: string, nome: string, slugAtual: string | null): Promise<string | null> {
  let slug = slugAtual;
  for (let tentativa = 0; !slug && tentativa < 5; tentativa++) {
    const candidato = gerarSlugPerfil(nome);
    try {
      const r = await prisma.professional.updateMany({ where: { id, slug: null }, data: { slug: candidato } });
      if (r.count) slug = candidato;
      else slug = (await prisma.professional.findUnique({ where: { id }, select: { slug: true } }))?.slug ?? null;
    } catch (e) {
      if (!(e instanceof Prisma.PrismaClientKnownRequestError) || e.code !== "P2002") throw e;
    }
  }
  return slug;
}

/**
 * Executa um comando de perfil vindo do WhatsApp do próprio pedreiro (remetente autenticado pela Meta).
 * Devolve true se era comando de perfil e foi tratado (o webhook não segue para os outros fluxos).
 *
 * Com PERFIL_PUBLICO_ENABLED desligado devolve false sem consultar nem alterar nada: o comportamento atual do
 * webhook fica igual. Só profissionais já cadastrados e com número confirmado usam estes comandos.
 * Se a resposta não puder ser enviada, registra o erro e devolve true: o comando já foi aplicado e não deve
 * cair no fluxo de fila/assinatura.
 */
export async function tratarComandoPerfil(
  de: string,
  texto: string,
  responder: (para: string, texto: string) => Promise<void>,
): Promise<boolean> {
  if (!perfilPublicoHabilitado()) return false;
  const comando = lerComandoPerfil(texto);
  if (!comando) return false;
  const nacional = de.slice(2);
  const zap = canonicoWhatsApp(nacional);
  const profissionais = await prisma.professional.findMany({
    where: { whatsapp: { in: [...new Set([zap, nacional, de])] } }, take: 2,
  });
  // Remetente ambíguo segue o fluxo normal, que já trata esse caso.
  if (profissionais.length !== 1) return false;
  const p = profissionais[0];

  // "SIM" só é tratado como aceite de licença quando há uma foto aguardando aceite (dentro de 24 h).
  // Sem isso, devolvemos false para não engolir um "SIM" que pertença a outro fluxo do webhook.
  if (comando.tipo === "aceitar_licenca_foto") {
    if (!portfolioHabilitado() || !p.verifiedAt || STATUS_SEM_PERFIL.includes(p.status)) return false;
    const r = await aceitarLicencaFoto(p.id, comando.codigo);
    // SIM sem código e nada aguardando: não é para nós, deixa outros fluxos tratarem "SIM".
    if (!r.ok && r.motivo === "nenhuma" && !comando.codigo) return false;
    const resp = r.ok
      ? `Perfeito! Registramos sua autorização. Recebemos sua foto (código ${r.codigo}); ela passa por uma conferência rápida antes de aparecer no seu perfil. Para acompanhar, envie FOTOS.`
      : r.motivo === "ambiguo"
        ? "Você tem mais de uma foto aguardando confirmação. Responda SIM seguido do código, ex.: SIM abc123. Envie FOTOS para ver os códigos."
        : r.motivo === "nenhuma"
          ? `Não encontrei uma foto aguardando com o código ${comando.codigo}. Envie FOTOS para ver os códigos.`
          : r.motivo === "limite"
            ? mensagemRecusaFoto("limite")
            : "Não consegui registrar a foto agora. Tente enviar a imagem de novo.";
    try { await responder(de, resp); } catch { console.error("[perfil-publico] resposta de aceite não enviada"); }
    return true;
  }

  const resposta = await (async (): Promise<string> => {
    if (!p.verifiedAt) {
      return "Para usar o perfil público, confirme seu cadastro pelo WhatsApp em pedreirosbr.com.br/para-pedreiros.";
    }
    if (STATUS_SEM_PERFIL.includes(p.status)) {
      return "Seu cadastro não está ativo, então o perfil público fica indisponível. Para voltar, cadastre-se de novo em pedreirosbr.com.br/para-pedreiros.";
    }
    switch (comando.tipo) {
      case "publicar": {
        const slug = await garantirSlug(p.id, p.nome, p.slug);
        if (!slug) return "Não conseguimos criar o endereço do seu perfil agora. Tente de novo em alguns minutos.";
        const publicou = await prisma.professional.updateMany({
          where: { id: p.id, perfilPublicoOptIn: false },
          data: { perfilPublicoOptIn: true, perfilPublicoOptInEm: new Date() },
        });
        // Funil (fase 7): perfil publicado (só na transição de oculto → no ar, não em re-publicação).
        if (publicou.count) await registrarEventoNegocio({ tipo: "perfil_publicado", territorySlug: p.territorySlug, professionalId: p.id });
        // Indicação (fase 12): quem indicou ESTE profissional ganha créditos quando ele está publicado.
        // Chamado em TODA publicação bem-sucedida (não só na transição) e idempotente (chave ind:<id>): se a
        // concessão tiver falhado numa publicação anterior, um novo PUBLICAR a recupera, sem duplicar.
        await creditarIndicacaoAoPublicar(p.id);
        const link = urlPerfil(slug);
        const compartilhar = `https://wa.me/?text=${encodeURIComponent(`Meu perfil de pedreiro no PedreirosBR: ${link}`)}`;
        return [
          `Pronto! Seu perfil público está no ar: ${link}`,
          "",
          "Compartilhe com seus clientes:",
          compartilhar,
          "",
          p.perfilBio ? "" : "Dica: envie BIO: seguido de uma apresentação sua (experiência, tipo de obra).",
          p.perfilServicos.length ? "" : "Dica: envie SERVICOS: seguido dos serviços que você faz, separados por vírgula.",
          p.perfilWhatsappPublico ? "" : "O botão de WhatsApp está oculto. Para mostrar, envie MOSTRAR WHATSAPP NO PERFIL.",
          "Para tirar do ar: DESPUBLICAR PERFIL.",
        ].filter((l, i, a) => l !== "" || a[i - 1] !== "").join("\n");
      }
      case "despublicar": {
        await prisma.professional.update({ where: { id: p.id }, data: { perfilPublicoOptIn: false, perfilPublicoOptInEm: null } });
        return "Pronto: seu perfil público saiu do ar e não aparece mais no site nem no Google. Suas informações continuam guardadas; para publicar de novo no mesmo endereço, envie PUBLICAR PERFIL.";
      }
      case "apagar": {
        // APAGAR PERFIL: despublica E apaga textos/fotos na hora, numa única transação (não só esconde).
        // O endereço (slug) fica guardado, mas sem conteúdo. Pedidos/cobrança não são tocados.
        const fotosApagadas = await apagarPerfilCompleto(p.id, p.whatsapp, "pedreiro");
        return `Pronto: seu perfil saiu do ar e apagamos agora a apresentação, os serviços${fotosApagadas ? ` e ${fotosApagadas} ${fotosApagadas === 1 ? "foto" : "fotos"}` : ""}. Nada mais aparece no site nem no Google. Se quiser recomeçar, é só mandar sua apresentação com BIO: e publicar de novo.`;
      }
      case "previa": {
        await garantirSlug(p.id, p.nome, p.slug); // reserva o endereço, sem publicar
        const link = await criarLinkPrevia(p.id, p.whatsapp);
        const estado = p.perfilPublicoOptIn ? "Seu perfil já está publicado; esta prévia mostra como ele aparece." : "Seu perfil ainda NÃO está público — esta é uma prévia só sua.";
        return [
          "Veja como seu perfil vai ficar (link privado, só seu, não aparece no Google):",
          "",
          link,
          "",
          estado,
          "Gostou? Envie PUBLICAR PERFIL para colocar no ar. Quer mudar algo antes? Use BIO:, SERVICOS:, OFICIOS: ou mande uma FOTO.",
          "O link vale por 3 dias.",
        ].join("\n");
      }
      case "mostrar_whatsapp": {
        await prisma.professional.update({ where: { id: p.id }, data: { perfilWhatsappPublico: true } });
        return p.perfilPublicoOptIn
          ? "Pronto: o botão \"Chamar no WhatsApp\" aparece no seu perfil público."
          : "Anotado: quando você publicar o perfil, o botão \"Chamar no WhatsApp\" vai aparecer. Para publicar, envie PUBLICAR PERFIL.";
      }
      case "ocultar_whatsapp": {
        await prisma.professional.update({ where: { id: p.id }, data: { perfilWhatsappPublico: false } });
        return "Pronto: o botão de WhatsApp não aparece mais no seu perfil público.";
      }
      case "bio": {
        const { bio, truncada, contatoRemovido } = limparBio(comando.texto);
        if (bio.length < BIO_MIN) {
          return contatoRemovido
            ? "Tiramos telefone, e-mail e links da apresentação: o contato no perfil é só pelo botão de WhatsApp, que você liga com MOSTRAR WHATSAPP NO PERFIL. O texto que sobrou ficou curto; envie BIO: com uma apresentação de 20 a 600 caracteres."
            : `A apresentação precisa ter pelo menos ${BIO_MIN} caracteres. Envie BIO: seguido do texto.`;
        }
        await prisma.professional.update({ where: { id: p.id }, data: { perfilBio: bio } });
        return `Apresentação salva${truncada ? ` (cortamos em ${BIO_MAX} caracteres)` : ""}${contatoRemovido ? ". Tiramos telefone, e-mail e links: o contato no perfil é só pelo botão de WhatsApp" : ""}:\n\n${bio}\n\n${p.perfilPublicoOptIn && p.slug ? `Veja: ${urlPerfil(p.slug)}` : "Para colocar o perfil no ar, envie PUBLICAR PERFIL."}`;
      }
      case "apagar_bio": {
        await prisma.professional.update({ where: { id: p.id }, data: { perfilBio: null } });
        return "Pronto: tiramos a apresentação do seu perfil.";
      }
      case "servicos": {
        const { ids, desconhecidos } = interpretarServicos(comando.texto);
        if (!ids.length) {
          return `Não reconheci esses serviços. Envie SERVICOS: com itens desta lista, separados por vírgula:\n${SERVICOS_PERFIL.map((s) => s.nome).join("; ")}`;
        }
        await prisma.professional.update({ where: { id: p.id }, data: { perfilServicos: ids } });
        const aviso = desconhecidos.length ? `\n\nNão reconheci: ${desconhecidos.join(", ")}.` : "";
        return `Serviços salvos: ${nomesServicosPerfil(ids).join("; ")}.${aviso}`;
      }
      case "limpar_servicos": {
        await prisma.professional.update({ where: { id: p.id }, data: { perfilServicos: [] } });
        return "Pronto: tiramos a lista de serviços do seu perfil.";
      }
      case "oficios": {
        const { ids, desconhecidos } = interpretarEspecialidades(comando.texto);
        if (!ids.length) {
          return `Não reconheci esses ofícios. Envie OFICIOS: com itens desta lista, separados por vírgula:\n${ESPECIALIDADES.map((e) => e.nome).join("; ")}`;
        }
        await prisma.professional.update({ where: { id: p.id }, data: { perfilOficios: ids } });
        const aviso = desconhecidos.length ? `\n\nNão reconheci: ${desconhecidos.join(", ")}.` : "";
        return `Ofícios salvos: ${nomesEspecialidades(ids).join("; ")}.${aviso}\n\nIsso aparece no seu perfil. Por enquanto é só informação; não muda quem recebe seus pedidos.`;
      }
      case "limpar_oficios": {
        await prisma.professional.update({ where: { id: p.id }, data: { perfilOficios: [] } });
        return "Pronto: tiramos a lista de ofícios do seu perfil.";
      }
      case "disponivel": {
        const data = interpretarData(comando.texto);
        if (!data) {
          return "Não entendi a data. Envie DISPONIVEL HOJE ou DISPONIVEL seguido da data, no formato dia/mês (ex.: DISPONIVEL 15/03).";
        }
        await prisma.professional.update({
          where: { id: p.id },
          data: { disponivelAPartirDe: data, disponibilidadeAtualizadaEm: new Date() },
        });
        return `Pronto: seu perfil mostra que você atende a partir de ${formatarDataDisponivel(data)}. Para informar os dias da semana, envie DIAS seg,ter,qua...`;
      }
      case "dias": {
        const { dias, desconhecidos } = interpretarDias(comando.texto);
        if (!dias.length) {
          return "Não reconheci os dias. Envie DIAS seguido dos dias da semana, separados por vírgula (ex.: DIAS seg,ter,qua,qui,sex). Também entendo \"dias úteis\" e \"todos os dias\".";
        }
        await prisma.professional.update({
          where: { id: p.id },
          data: { diasAtendimento: dias, disponibilidadeAtualizadaEm: new Date() },
        });
        const aviso = desconhecidos.length ? ` Não reconheci: ${desconhecidos.join(", ")}.` : "";
        return `Dias de atendimento salvos: ${nomesDias(dias).join(", ")}.${aviso} A disponibilidade aparece no perfil por 30 dias; depois disso some até você atualizar.`;
      }
      case "editar": {
        const link = await criarLinkEdicao(p.id, p.whatsapp);
        return [
          "Aqui está seu link para editar o perfil pelo site (bio, serviços, disponibilidade e fotos):",
          "",
          link,
          "",
          "O link vale por 30 minutos e abre uma sessão de 2 horas. Não compartilhe: quem tiver o link edita seu perfil.",
        ].join("\n");
      }
      case "foto_ajuda": {
        if (!portfolioHabilitado()) return "O envio de fotos está indisponível no momento.";
        const publicadas = await contarFotosPublicadas(p.id);
        if (publicadas >= MAX_FOTOS_PUBLICADAS) {
          return `Você já tem o máximo de ${MAX_FOTOS_PUBLICADAS} fotos no perfil. Para trocar, remova uma com REMOVER FOTO seguido do código (veja em FOTOS) e envie outra.`;
        }
        return [
          "Para adicionar uma foto de obra, envie a imagem aqui pelo WhatsApp (pode escrever FOTO na legenda).",
          "",
          "Ao enviar, você declara que a foto é sua ou que tem autorização para usá-la e que ela não mostra rosto nem endereço que identifique um cliente.",
          "A foto passa por uma conferência rápida antes de aparecer no seu perfil. Você pode remover quando quiser.",
        ].join("\n");
      }
      case "fotos_status": {
        if (!portfolioHabilitado()) return "As fotos do perfil estão indisponíveis no momento.";
        const fotos = await listarFotosDoPerfil(p.id);
        if (!fotos.length) return "Você ainda não tem fotos no perfil. Para adicionar, envie uma imagem aqui pelo WhatsApp (com a legenda FOTO).";
        const linhas = fotos.map((f) => `• ${f.codigo} — ${f.status === "APROVADA" ? "no ar" : "em conferência"}`);
        return [
          `Suas fotos (${fotos.length} de ${MAX_FOTOS_PUBLICADAS}):`,
          ...linhas,
          "",
          "Para remover uma, envie REMOVER FOTO seguido do código (ex.: REMOVER FOTO " + fotos[0].codigo + ").",
        ].join("\n");
      }
      case "remover_foto": {
        if (!portfolioHabilitado()) return "As fotos do perfil estão indisponíveis no momento.";
        const r = await removerFoto(comando.codigo, { professionalId: p.id, ator: "pedreiro" });
        return r.ok
          ? `Pronto: removemos a foto ${comando.codigo} do seu perfil.`
          : `Não encontrei uma foto com o código ${comando.codigo} no seu perfil. Veja os códigos enviando FOTOS.`;
      }
      case "ajuda":
      default:
        return ajuda({ slug: p.slug, publicado: p.perfilPublicoOptIn, whatsappPublico: p.perfilWhatsappPublico, bio: p.perfilBio, servicos: p.perfilServicos, oficios: p.perfilOficios });
    }
  })();

  try {
    await responder(de, resposta);
  } catch {
    console.error("[perfil-publico] resposta do comando de perfil não enviada");
  }
  return true;
}

function mensagemRecusaFoto(motivo: MotivoRecusaExtra): string {
  switch (motivo) {
    case "limite":
      return `Você já tem o máximo de ${MAX_FOTOS_PUBLICADAS} fotos no perfil. Remova uma com REMOVER FOTO antes de enviar outra (veja os códigos em FOTOS).`;
    case "aguardando_cheio":
      return "Você já tem imagens aguardando sua confirmação. Responda SIM para publicá-las (ou aguarde) antes de enviar outra.";
    case "muito_grande":
      return "Essa imagem é muito grande (acima de 6 MB). Envie uma versão menor.";
    case "formato_invalido":
    case "ilegivel":
    case "vazia":
      return "Não consegui ler essa imagem. Envie uma foto em JPG, PNG ou WebP.";
    default:
      return "Não consegui guardar essa foto agora. Tente de novo em alguns minutos.";
  }
}

/** A legenda conta como aceite explícito da licença só quando é exatamente "FOTO" (evita aceite por engano). */
function legendaEhAceite(caption: string): boolean {
  const n = normalizarComando(caption ?? "");
  return n === "foto" || n === "fotos";
}

const DECLARACAO_CURTA =
  "Declaro que a foto é minha ou tenho autorização, e que ela não mostra rosto nem endereço de cliente.";

/**
 * Foto enviada pelo WhatsApp por quem já publicou o perfil. Baixa a imagem pela Graph API e processa.
 * Com a legenda FOTO, o envio já vale como aceite da licença e a foto entra em conferência (PENDENTE);
 * SEM legenda, fica guardada como AGUARDANDO_ACEITE e só vai à moderação quando o pedreiro responder
 * SIM à declaração curta (expira em 24 h). Idempotente pelo id da mensagem da Meta.
 *
 * Não trava o webhook: imagem de quem não é profissional confirmado/publicado é ignorada com orientação
 * curta. Com o perfil público ou o portfólio desligados, devolve false sem baixar nada.
 */
export async function tratarFotoRecebida(
  de: string,
  media: MidiaImagem,
  responder: (para: string, texto: string) => Promise<void>,
  caption = "",
  mensagemId?: string,
): Promise<boolean> {
  if (!perfilPublicoHabilitado() || !portfolioHabilitado()) return false;
  const nacional = de.slice(2);
  const zap = canonicoWhatsApp(nacional);
  const profissionais = await prisma.professional.findMany({
    where: { whatsapp: { in: [...new Set([zap, nacional, de])] } }, take: 2,
  });
  if (profissionais.length !== 1) return false; // remetente desconhecido/ambíguo: a imagem é ignorada
  const p = profissionais[0];

  const resposta = await (async (): Promise<string> => {
    if (!p.verifiedAt) {
      return "Para enviar fotos ao seu perfil, confirme seu cadastro pelo WhatsApp em pedreirosbr.com.br/para-pedreiros.";
    }
    if (STATUS_SEM_PERFIL.includes(p.status)) {
      return "Seu cadastro não está ativo, então o perfil público fica indisponível. Para voltar, cadastre-se de novo em pedreirosbr.com.br/para-pedreiros.";
    }
    // Fotos entram no RASCUNHO, antes de publicar (fase 8). Só aparecem no perfil público depois de
    // aprovadas E com o perfil publicado; enquanto isso ficam guardadas no rascunho.
    if ((await contarFotosPublicadas(p.id)) >= MAX_FOTOS_PUBLICADAS) {
      return mensagemRecusaFoto("limite");
    }
    const midia = await baixarMidiaWhatsApp(media.id);
    if (!midia.ok) {
      return midia.motivo === "muito_grande"
        ? mensagemRecusaFoto("muito_grande")
        : midia.motivo === "tipo_invalido"
          ? mensagemRecusaFoto("formato_invalido")
          : "Não consegui baixar essa imagem. Tente enviar de novo.";
    }
    const aceiteExplicito = legendaEhAceite(caption);
    const r = await registrarFoto(p.id, midia.bytes, { origem: "whatsapp", mensagemId, exigeAceite: !aceiteExplicito });
    if (!r.ok) return mensagemRecusaFoto(r.motivo);
    if (r.status === "AGUARDANDO_ACEITE") {
      return [
        `Recebi sua imagem (código ${r.codigo}). 📸 Antes de publicá-la, preciso da sua autorização.`,
        "",
        DECLARACAO_CURTA,
        "",
        `Se for isso mesmo, responda SIM ${r.codigo} para enviar à conferência. (vale por 24 horas)`,
        "Da próxima vez, pode mandar a imagem com a legenda FOTO que já entra direto.",
      ].join("\n");
    }
    return [
      `Recebemos sua foto (código ${r.codigo}). 📸`,
      `Ao enviar com a legenda FOTO você declarou: ${DECLARACAO_CURTA}`,
      "Ela passa por uma conferência rápida antes de aparecer no seu perfil (não é automático).",
      "Para acompanhar, envie FOTOS. Para remover esta, envie REMOVER FOTO " + r.codigo + ".",
    ].join("\n");
  })();

  try {
    await responder(de, resposta);
  } catch {
    console.error("[perfil-publico] resposta de foto não enviada");
  }
  return true;
}

const BIO_AUDIO_MIN = 8; // resumo de áudio pode ser mais curto que a BIO digitada, mas não vazio

/**
 * Onboarding por VOZ (fase 8): o profissional manda um áudio contando o que faz. Com IA configurada
 * (IA_API_KEY + IA_API_URL), transcreve e redige um resumo honesto para a BIO (rascunho, não público).
 * SEM IA (padrão), responde pedindo para mandar por texto e NÃO baixa nem chama nada. Idempotente não é
 * exigido aqui (o áudio não gera cobrança); só mexe no rascunho da BIO.
 *
 * Devolve true se tratou o áudio (o webhook não segue adiante). Áudio de quem não é profissional
 * confirmado/ativo é respondido com orientação curta e encerra aqui (true), para não cair noutro fluxo.
 * `transcrever` é injetável só para teste (os testes NUNCA chamam a IA de verdade).
 */
export async function tratarAudioRecebido(
  de: string,
  media: MidiaAudio,
  responder: (para: string, texto: string) => Promise<void>,
  deps: { transcrever?: typeof transcreverEResumirAudio } = {},
): Promise<boolean> {
  if (!perfilPublicoHabilitado()) return false;
  const nacional = de.slice(2);
  const zap = canonicoWhatsApp(nacional);
  const profissionais = await prisma.professional.findMany({
    where: { whatsapp: { in: [...new Set([zap, nacional, de])] } }, take: 2,
  });
  if (profissionais.length !== 1) return false; // remetente desconhecido/ambíguo: áudio ignorado
  const p = profissionais[0];

  const resposta = await (async (): Promise<string> => {
    if (!p.verifiedAt) {
      return "Para montar seu perfil, confirme seu cadastro pelo WhatsApp em pedreirosbr.com.br/para-pedreiros.";
    }
    if (STATUS_SEM_PERFIL.includes(p.status)) {
      return "Seu cadastro não está ativo, então o perfil público fica indisponível. Para voltar, cadastre-se de novo em pedreirosbr.com.br/para-pedreiros.";
    }
    // Sem IA configurada: nada de rede. Pede o texto.
    if (!iaConfigurada()) {
      return "Recebi seu áudio, mas por aqui ainda não transcrevo voz. Me conte por texto: envie BIO: seguido do que você faz, as regiões que atende e há quanto tempo trabalha. Ex.: BIO: Sou pedreiro há 12 anos, faço alvenaria e reboco na zona leste.";
    }
    const audio = await baixarAudioWhatsApp(media.id);
    if (!audio.ok) {
      return "Não consegui abrir esse áudio. Pode mandar de novo, ou me contar por texto com BIO: seguido do que você faz.";
    }
    const transcrever = deps.transcrever ?? transcreverEResumirAudio;
    const r = await transcrever(audio.bytes, audio.contentType);
    if (!r.ok) {
      return r.motivo === "sem_ia"
        ? "Recebi seu áudio, mas por aqui ainda não transcrevo voz. Me conte por texto: envie BIO: seguido do que você faz."
        : "Não consegui entender o áudio. Pode tentar de novo falando um pouco mais devagar, ou me mandar por texto com BIO: seguido do que você faz.";
    }
    const { bio, truncada } = limparBio(r.bio);
    if (bio.length < BIO_AUDIO_MIN) {
      return "Ouvi seu áudio, mas não consegui montar uma apresentação a partir dele. Me conte por texto: envie BIO: seguido do que você faz, onde atende e há quanto tempo trabalha.";
    }
    await prisma.professional.update({ where: { id: p.id }, data: { perfilBio: bio } });
    return [
      "A partir do seu áudio, montei esta apresentação (rascunho, ainda NÃO está público):",
      "",
      bio + (truncada ? " …" : ""),
      "",
      "Ficou bom? Se quiser ajustar, é só mandar outro áudio ou BIO: com o texto certo.",
      "Para ver como o perfil fica, envie PREVIA. Para colocar no ar, envie PUBLICAR PERFIL.",
    ].join("\n");
  })();

  try {
    await responder(de, resposta);
  } catch {
    console.error("[perfil-publico] resposta de áudio não enviada");
  }
  return true;
}
