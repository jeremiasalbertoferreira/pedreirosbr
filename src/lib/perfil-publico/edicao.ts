/**
 * Edição do perfil pela página /pedreiro/editar (sessão de link mágico). Reúne o carregamento dos
 * dados e as ações de escrita, todas reaproveitando as mesmas regras dos comandos de WhatsApp
 * (limpeza da bio, lista fechada de serviços, processamento e moderação de fotos).
 *
 * Nada aqui mostra telefone de ninguém: o loader não devolve WhatsApp.
 */
import { prisma } from "../db";
import { STATUS_SEM_PERFIL } from "./dados";
import { registrarEventoNegocio } from "../metricas/eventos";
import { limparBio, BIO_MIN } from "./comandos";
import { nomesServicosPerfil, SERVICOS_PERFIL } from "./servicos";
import { interpretarData, interpretarDias, nomesDias, DIAS_SEMANA } from "./disponibilidade";
import { adicionarFotoPendente, listarFotosDoPerfil, removerFoto, type FotoEdicao, type MotivoRecusaExtra } from "./fotos";

export type DadosEdicao = {
  professionalId: string;
  nome: string;
  slug: string | null;
  publicado: boolean;
  whatsappPublico: boolean;
  bio: string | null;
  servicosIds: string[];
  servicosNomes: string[];
  disponivelAPartirDe: Date | null;
  diasAtendimento: string[];
  disponibilidadeAtualizadaEm: Date | null;
  fotos: FotoEdicao[];
  // Catálogos para a página montar os campos sem reimportar as listas:
  catalogoServicos: { id: string; nome: string }[];
  catalogoDias: { id: string; nome: string }[];
};

/** Carrega os dados do perfil para a tela de edição, ou null se o cadastro sumiu/ficou inativo. */
export async function carregarEdicao(professionalId: string): Promise<DadosEdicao | null> {
  const p = await prisma.professional.findUnique({
    where: { id: professionalId },
    select: {
      id: true, nome: true, slug: true, status: true, verifiedAt: true,
      perfilPublicoOptIn: true, perfilWhatsappPublico: true, perfilBio: true, perfilServicos: true,
      disponivelAPartirDe: true, diasAtendimento: true, disponibilidadeAtualizadaEm: true,
    },
  });
  if (!p || !p.verifiedAt || STATUS_SEM_PERFIL.includes(p.status)) return null;
  return {
    professionalId: p.id,
    nome: p.nome.trim(),
    slug: p.slug,
    publicado: p.perfilPublicoOptIn,
    whatsappPublico: p.perfilWhatsappPublico,
    bio: p.perfilBio,
    servicosIds: p.perfilServicos,
    servicosNomes: nomesServicosPerfil(p.perfilServicos),
    disponivelAPartirDe: p.disponivelAPartirDe,
    diasAtendimento: p.diasAtendimento,
    disponibilidadeAtualizadaEm: p.disponibilidadeAtualizadaEm,
    fotos: await listarFotosDoPerfil(p.id),
    catalogoServicos: SERVICOS_PERFIL.map((s) => ({ id: s.id, nome: s.nome })),
    catalogoDias: DIAS_SEMANA.map((d) => ({ id: d, nome: nomesDias([d])[0] })),
  };
}

export type ResultadoAcao = { ok: boolean; mensagem: string };

const OK = (mensagem: string): ResultadoAcao => ({ ok: true, mensagem });
const ERRO = (mensagem: string): ResultadoAcao => ({ ok: false, mensagem });

export async function salvarBio(professionalId: string, texto: string): Promise<ResultadoAcao> {
  const limpa = limparBio(texto ?? "");
  if (!limpa.bio) {
    await prisma.professional.update({ where: { id: professionalId }, data: { perfilBio: null } });
    return OK("Apresentação removida.");
  }
  if (limpa.bio.length < BIO_MIN) return ERRO(`A apresentação precisa ter pelo menos ${BIO_MIN} caracteres.`);
  await prisma.professional.update({ where: { id: professionalId }, data: { perfilBio: limpa.bio } });
  return OK(limpa.contatoRemovido ? "Apresentação salva (tiramos telefone, e-mail e links)." : "Apresentação salva.");
}

export async function salvarServicos(professionalId: string, ids: string[]): Promise<ResultadoAcao> {
  const validos = SERVICOS_PERFIL.filter((s) => ids.includes(s.id)).map((s) => s.id);
  await prisma.professional.update({ where: { id: professionalId }, data: { perfilServicos: validos } });
  return OK(validos.length ? `Serviços salvos: ${nomesServicosPerfil(validos).join("; ")}.` : "Lista de serviços limpa.");
}

export async function salvarDisponibilidade(professionalId: string, dataTexto: string, diasTexto: string): Promise<ResultadoAcao> {
  const limpar = (dataTexto ?? "").trim() === "" && (diasTexto ?? "").trim() === "";
  if (limpar) {
    await prisma.professional.update({
      where: { id: professionalId },
      data: { disponivelAPartirDe: null, diasAtendimento: [], disponibilidadeAtualizadaEm: null },
    });
    return OK("Disponibilidade removida do perfil.");
  }
  let data: Date | null = null;
  if ((dataTexto ?? "").trim()) {
    data = interpretarData(dataTexto);
    if (!data) return ERRO("Data inválida. Use o formato dia/mês (ex.: 15/03) ou deixe em branco.");
  }
  const dias = (diasTexto ?? "").trim() ? interpretarDias(diasTexto).dias : [];
  await prisma.professional.update({
    where: { id: professionalId },
    data: { disponivelAPartirDe: data, diasAtendimento: dias, disponibilidadeAtualizadaEm: new Date() },
  });
  return OK("Disponibilidade atualizada.");
}

export async function definirPublicacao(professionalId: string, publicar: boolean): Promise<ResultadoAcao> {
  if (publicar) {
    const r = await prisma.professional.updateMany({
      where: { id: professionalId, perfilPublicoOptIn: false, slug: { not: null } },
      data: { perfilPublicoOptIn: true, perfilPublicoOptInEm: new Date() },
    });
    const p = await prisma.professional.findUnique({ where: { id: professionalId }, select: { slug: true, perfilPublicoOptIn: true, territorySlug: true } });
    if (!p?.slug) return ERRO("Publique o perfil primeiro pelo WhatsApp (PUBLICAR PERFIL): o endereço é criado por lá.");
    // Funil (fase 7): só na transição de oculto → no ar (não em re-publicação).
    if (r.count) await registrarEventoNegocio({ tipo: "perfil_publicado", territorySlug: p.territorySlug, professionalId });
    return OK("Perfil publicado.");
  }
  await prisma.professional.update({ where: { id: professionalId }, data: { perfilPublicoOptIn: false, perfilPublicoOptInEm: null } });
  return OK("Perfil despublicado (saiu do ar).");
}

function mensagemRecusa(motivo: MotivoRecusaExtra): string {
  switch (motivo) {
    case "limite": return "Você já tem o máximo de fotos no perfil. Remova uma antes de enviar outra.";
    case "muito_grande": return "A imagem passou de 6 MB. Envie uma versão menor.";
    case "desligado": return "O envio de fotos está indisponível no momento.";
    default: return "Não consegui ler essa imagem. Envie uma foto em JPG, PNG ou WebP.";
  }
}

/** Upload de foto pela página. A licença (foto própria/autorizada, sem rosto/endereço de cliente) deve vir aceita. */
export async function adicionarFotoUpload(professionalId: string, bytes: Buffer, licencaAceita: boolean): Promise<ResultadoAcao> {
  if (!licencaAceita) return ERRO("Marque a declaração sobre a foto (sua/autorizada, sem rosto ou endereço de cliente) antes de enviar.");
  const r = await adicionarFotoPendente(professionalId, bytes, "upload");
  if (!r.ok) return ERRO(mensagemRecusa(r.motivo));
  return OK("Foto enviada. Ela passa por conferência antes de aparecer no perfil.");
}

export async function removerFotoDoPerfil(professionalId: string, codigo: string): Promise<ResultadoAcao> {
  const r = await removerFoto(codigo, { professionalId, ator: "pedreiro" });
  return r.ok ? OK("Foto removida.") : ERRO("Não encontrei essa foto no seu perfil.");
}
