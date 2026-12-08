import { Prisma } from "@prisma/client";
import { prisma } from "../db";
import { normalizarComando } from "../comandos-whatsapp";
import { canonicoWhatsApp } from "../public-request";
import { perfilPublicoHabilitado } from "./config";
import { interpretarServicos, nomesServicosPerfil, SERVICOS_PERFIL } from "./servicos";
import { gerarSlugPerfil } from "./slug";
import { STATUS_SEM_PERFIL, urlPerfil } from "./dados";

export const BIO_MAX = 600;
export const BIO_MIN = 20;

export type ComandoPerfil =
  | { tipo: "ajuda" }
  | { tipo: "publicar" }
  | { tipo: "despublicar" }
  | { tipo: "mostrar_whatsapp" }
  | { tipo: "ocultar_whatsapp" }
  | { tipo: "bio"; texto: string }
  | { tipo: "apagar_bio" }
  | { tipo: "servicos"; texto: string }
  | { tipo: "limpar_servicos" };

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
  if (["publicar perfil", "publicar meu perfil", "ativar perfil", "ativar meu perfil"].includes(n)) return { tipo: "publicar" };
  if (["despublicar perfil", "despublicar meu perfil", "ocultar perfil", "ocultar meu perfil", "desativar perfil"].includes(n)) return { tipo: "despublicar" };
  if (["mostrar whatsapp no perfil", "mostrar meu whatsapp no perfil", "mostrar whatsapp perfil"].includes(n)) return { tipo: "mostrar_whatsapp" };
  if (["ocultar whatsapp do perfil", "ocultar meu whatsapp do perfil", "ocultar whatsapp perfil"].includes(n)) return { tipo: "ocultar_whatsapp" };
  if (["apagar bio", "apagar minha bio", "remover bio"].includes(n)) return { tipo: "apagar_bio" };
  if (["limpar servicos", "apagar servicos", "remover servicos"].includes(n)) return { tipo: "limpar_servicos" };
  const bio = depoisDoPrefixo(texto, /^bio\s*[:\-]\s*/i);
  if (bio !== null) return { tipo: "bio", texto: bio };
  const servicos = depoisDoPrefixo(texto, /^(?:servicos|servico)\s*[:\-]\s*/i);
  if (servicos !== null) return { tipo: "servicos", texto: servicos };
  return null;
}

const CONTROLE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u200B-\u200F\u202A-\u202E]/g;

const TELEFONE = /(?:\+?55\s*)?\(?\b\d{2}\)?[\s.-]*9?\d{4}[\s.-]*\d{4}\b/g;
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
  bio = bio.replace(EMAIL, " ").replace(LINK, " ").replace(TELEFONE, " ");
  const contatoRemovido = bio !== antes;
  bio = bio.replace(/[ \t]+/g, " ").replace(/ *\n */g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  if (bio.length <= BIO_MAX) return { bio, truncada: false, contatoRemovido };
  return { bio: bio.slice(0, BIO_MAX).trim(), truncada: true, contatoRemovido };
}

function ajuda(p: { slug: string | null; publicado: boolean; whatsappPublico: boolean; bio: string | null; servicos: string[] }): string {
  const link = p.slug ? urlPerfil(p.slug) : null;
  const estado = p.publicado && link
    ? `Seu perfil está PUBLICADO: ${link}`
    : link
      ? `Seu perfil está DESPUBLICADO (ninguém consegue abrir ${link}).`
      : "Você ainda não tem perfil público.";
  const servicos = nomesServicosPerfil(p.servicos);
  return [
    "🧱 Seu perfil público no PedreirosBR",
    estado,
    `Apresentação: ${p.bio ? "preenchida" : "vazia"}`,
    `Serviços: ${servicos.length ? servicos.join("; ") : "nenhum"}`,
    `Botão de WhatsApp no perfil: ${p.whatsappPublico ? "visível" : "oculto"}`,
    "",
    "Para mudar, envie:",
    p.publicado ? "• DESPUBLICAR PERFIL" : "• PUBLICAR PERFIL",
    "• BIO: seguido da sua apresentação (20 a 600 caracteres, sem telefone, e-mail ou links)",
    "• SERVICOS: seguido dos serviços, separados por vírgula",
    p.whatsappPublico ? "• OCULTAR WHATSAPP DO PERFIL" : "• MOSTRAR WHATSAPP NO PERFIL",
    "",
    "Publicar é escolha sua: só aparece o que você mandar aqui, e você pode despublicar quando quiser.",
  ].join("\n");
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

  const resposta = await (async (): Promise<string> => {
    if (!p.verifiedAt) {
      return "Para usar o perfil público, confirme seu cadastro pelo WhatsApp em pedreirosbr.com.br/para-pedreiros.";
    }
    if (STATUS_SEM_PERFIL.includes(p.status)) {
      return "Seu cadastro não está ativo na fila, então o perfil público fica indisponível. Para voltar, cadastre-se de novo em pedreirosbr.com.br/para-pedreiros.";
    }
    switch (comando.tipo) {
      case "publicar": {
        let slug = p.slug;
        for (let tentativa = 0; !slug && tentativa < 5; tentativa++) {
          const candidato = gerarSlugPerfil(p.nome);
          try {
            const r = await prisma.professional.updateMany({ where: { id: p.id, slug: null }, data: { slug: candidato } });
            if (r.count) slug = candidato;
            else slug = (await prisma.professional.findUnique({ where: { id: p.id }, select: { slug: true } }))?.slug ?? null;
          } catch (e) {
            // Colisão do código aleatório (unique): tenta outro.
            if (!(e instanceof Prisma.PrismaClientKnownRequestError) || e.code !== "P2002") throw e;
          }
        }
        if (!slug) return "Não conseguimos criar o endereço do seu perfil agora. Tente de novo em alguns minutos.";
        await prisma.professional.updateMany({
          where: { id: p.id, perfilPublicoOptIn: false },
          data: { perfilPublicoOptIn: true, perfilPublicoOptInEm: new Date() },
        });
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
      case "ajuda":
      default:
        return ajuda({ slug: p.slug, publicado: p.perfilPublicoOptIn, whatsappPublico: p.perfilWhatsappPublico, bio: p.perfilBio, servicos: p.perfilServicos });
    }
  })();

  try {
    await responder(de, resposta);
  } catch {
    console.error("[perfil-publico] resposta do comando de perfil não enviada");
  }
  return true;
}
