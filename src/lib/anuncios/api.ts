/**
 * Camada de serviço da API pública v1 e do servidor MCP do anunciante (fase 21). TODA regra vive aqui e nas
 * funções de serviço da fase 20 (campanhas, criativos, recarga, relatórios) — a rota REST e o MCP são cascas
 * finas que só autenticam, limitam a taxa, cuidam da idempotência e chamam estas funções. Assim humano e
 * agente seguem EXATAMENTE as mesmas regras: moderação, preços, mínimos, segmentação, saldo e teto.
 *
 * NUNCA devolve dado pessoal: do anunciante só o que é dele (nome de exibição, categoria, CNPJ mascarado);
 * nunca dado de cliente/pedreiro/pedido; nunca o segredo da chave.
 */
import { prisma } from "../db";
import { SITE_URL } from "../../oficios";
import {
  POSICOES, PORTES, adsCpcMinCentavos, adsOrcamentoDiarioMinCentavos, adsRecargaMinCentavos,
  adsRecargaMaxCentavos, adsPrecoCidadeCentavos, adsPrecoCapitalCentavos, adsPrecoCategoriaCentavos,
  adsPatrocinioLocalMax, diaSaoPaulo,
} from "./config";
import { servicoSlugsValidos, servicoValido, cidadeValida } from "./catalogo";
import { CATEGORIAS } from "./categorias";
import { mascararCnpj } from "./documento";
import { saldoReal } from "./saldo";
import { criarCriativo, editarCriativo, LOGO_MAX_ENTRADA_BYTES } from "./criativos";
import {
  criarCampanha, ativarCampanha, editarCampanhaCpc, pausarCampanha, encerrarCampanha,
  estimativaExibicoes, vagasPatrocinioLocal, type TipoCampanha,
} from "./campanhas";
import { criarRecarga } from "./recarga";
import { relatorioApi, type AgruparRelatorio } from "./relatorios";
import { avaliarTeto } from "./teto";
import { criarProposta, estadoProposta, type AcaoProposta } from "./propostas";
import { ApiErro } from "./erros";

export const UFS = ["AC","AL","AP","AM","BA","CE","DF","ES","GO","MA","MT","MS","MG","PA","PB","PR","PE","PI","RJ","RN","RS","RO","RR","SC","SP","SE","TO"];

export interface Contexto {
  anuncianteId: string;
  chaveId: string;
  tetoGastoDiarioCentavos: number;
}

const PAINEL_URL = `${SITE_URL}/anuncie/painel`;

/** Mensagens pt-BR estáveis para os erros das funções de serviço. */
const MSG_SERVICO: Record<string, string> = {
  criativo_invalido: "Criativo não encontrado.",
  campanha_invalida: "Campanha não encontrada.",
  tipo_invalido: "Tipo de campanha inválido.",
  posicoes_invalidas: "Posições inválidas para este tipo de campanha.",
  nome_invalido: "Nome inválido.",
  servico_invalido: "Serviço inválido.",
  servico_unico_obrigatorio: "Patrocínio de categoria exige exatamente um serviço.",
  geo_invalido: "Segmentação geográfica inválida.",
  uf_invalida: "UF inválida.",
  cidade_invalida: "Cidade inválida (use o slug, ex.: osasco-sp).",
  raio_invalido: "Raio inválido (0 a 100 km).",
  lance_abaixo_minimo: "Lance abaixo do mínimo.",
  orcamento_abaixo_minimo: "Orçamento diário abaixo do mínimo.",
  logo_invalido: "Logo inválido (PNG/JPG/WebP até 300 KB).",
  anunciante_invalido: "Anunciante inválido.",
  nada_a_editar: "Nada a editar.",
  estado_invalido: "A campanha não está num estado que permita esta operação.",
  criativo_nao_aprovado: "O criativo da campanha não está aprovado.",
  anunciante_inativo: "Conta do anunciante indisponível.",
  sem_saldo: "Sem saldo para ativar o patrocínio.",
  cidade_cheia: "A cidade já atingiu o número máximo de patrocinadores.",
  categoria_ocupada: "Esta categoria já tem patrocinador.",
  ja_tem_patrocinio_local: "Você já tem um patrocínio local ativo nesta cidade.",
  vitrine_desabilitada: "A vitrine de anúncios está desligada.",
};

const NAO_ENCONTRADO = new Set(["criativo_invalido", "campanha_invalida"]);

/** Converte o erro de uma função de serviço num ApiErro estável. */
function falhaServico(erro?: string): never {
  if (erro && NAO_ENCONTRADO.has(erro)) throw new ApiErro("nao_encontrado", MSG_SERVICO[erro]);
  throw new ApiErro("entrada_invalida", (erro && MSG_SERVICO[erro]) || `Entrada inválida (${erro ?? "desconhecida"}).`);
}

function exigirString(v: unknown, campo: string, max = 300): string {
  if (typeof v !== "string" || v.trim() === "" || v.length > max) throw new ApiErro("entrada_invalida", `Campo "${campo}" inválido.`);
  return v;
}
function opcionalLista(v: unknown): string[] {
  if (v == null) return [];
  if (Array.isArray(v)) return v.map((x) => String(x));
  if (typeof v === "string") return v.split(",").map((s) => s.trim()).filter(Boolean);
  throw new ApiErro("entrada_invalida", "Lista inválida.");
}
function inteiroOpcional(v: unknown, campo: string): number | null {
  if (v == null || v === "") return null;
  const n = Number(v);
  if (!Number.isInteger(n)) throw new ApiErro("entrada_invalida", `Campo "${campo}" precisa ser um inteiro (centavos).`);
  return n;
}

/** Decodifica o logo em base64 (opcional), aplicando o limite de tamanho. */
function decodarLogo(logoBase64: unknown): Buffer | null {
  if (logoBase64 == null || logoBase64 === "") return null;
  if (typeof logoBase64 !== "string" || logoBase64.length > Math.ceil(LOGO_MAX_ENTRADA_BYTES * 1.4) + 64) {
    throw new ApiErro("entrada_invalida", "Logo inválido (PNG/JPG/WebP até 300 KB).");
  }
  const buf = Buffer.from(logoBase64, "base64");
  if (buf.length === 0 || buf.length > LOGO_MAX_ENTRADA_BYTES) throw new ApiErro("entrada_invalida", "Logo inválido (PNG/JPG/WebP até 300 KB).");
  return buf;
}

// ───────────────────────────── Leitura ─────────────────────────────

export async function verConta(ctx: Contexto) {
  const a = await prisma.anunciante.findUnique({ where: { id: ctx.anuncianteId } });
  if (!a) throw new ApiErro("nao_encontrado", "Conta não encontrada.");
  const saldo = await saldoReal(ctx.anuncianteId);
  return {
    conta: {
      nomeExibicao: a.nomeExibicao,
      categoria: a.categoria,
      status: a.status,
      saldoCentavos: saldo,
      cnpjMascarado: mascararCnpj(a.cnpj),
      criadaEm: a.createdAt.toISOString(),
    },
  };
}

export async function verInventario(ctx: Contexto, input: { cidade?: string | null; servico?: string | null } = {}) {
  const precos = {
    cpcMinCentavos: adsCpcMinCentavos(),
    orcamentoDiarioMinCentavos: adsOrcamentoDiarioMinCentavos(),
    recargaMinCentavos: adsRecargaMinCentavos(),
    recargaMaxCentavos: adsRecargaMaxCentavos(),
    patrocinioLocalCidadeCentavos: adsPrecoCidadeCentavos(),
    patrocinioLocalCapitalCentavos: adsPrecoCapitalCentavos(),
    patrocinioCategoriaCentavos: adsPrecoCategoriaCentavos(),
  };
  const resultado: Record<string, unknown> = {
    posicoes: [...POSICOES],
    portes: [...PORTES],
    produtos: [
      { tipo: "PATROCINIO_LOCAL", descricao: "Patrocínio local por cidade (rodízio, prioridade sobre CPC).", precoMensalCidadeCentavos: precos.patrocinioLocalCidadeCentavos, precoMensalCapitalCentavos: precos.patrocinioLocalCapitalCentavos, maxPorCidade: adsPatrocinioLocalMax() },
      { tipo: "PATROCINIO_CATEGORIA", descricao: "Patrocínio de categoria por serviço (1 por serviço, Brasil todo).", precoMensalCentavos: precos.patrocinioCategoriaCentavos },
      { tipo: "CPC", descricao: "Leilão de segundo preço por posição; você paga por clique.", lanceMinCentavos: precos.cpcMinCentavos, orcamentoDiarioMinCentavos: precos.orcamentoDiarioMinCentavos },
    ],
    precos,
    recarga: { minCentavos: precos.recargaMinCentavos, maxCentavos: precos.recargaMaxCentavos, formaDePagamento: "pix", observacao: "A recarga cria uma cobrança Pix; quem paga é um humano." },
    ufsAceitas: UFS,
    servicosAceitos: [...servicoSlugsValidos()].sort(),
    categoriasAceitas: CATEGORIAS,
  };
  const cidade = input.cidade?.trim();
  if (cidade) {
    if (!cidadeValida(cidade)) throw new ApiErro("entrada_invalida", "Cidade inválida (use o slug, ex.: osasco-sp).");
    resultado.vagasPatrocinioLocal = { cidade, ...(await vagasPatrocinioLocal(cidade)) };
  }
  const servico = input.servico?.trim();
  if (servico) {
    if (!servicoValido(servico)) throw new ApiErro("entrada_invalida", "Serviço inválido.");
    const ocupada = await prisma.anuncioCampanha.count({ where: { tipo: "PATROCINIO_CATEGORIA", status: "ATIVA", servicos: { has: servico } } });
    resultado.vagaPatrocinioCategoria = { servico, ocupada: ocupada > 0, disponivel: ocupada === 0 };
  }
  return resultado;
}

export async function estimarAlcance(_ctx: Contexto, input: { posicao?: string; cidade?: string | null; servico?: string | null }) {
  const posicao = input.posicao;
  if (posicao && !(POSICOES as readonly string[]).includes(posicao)) throw new ApiErro("entrada_invalida", "Posição inválida.");
  const cidade = input.cidade?.trim() || null;
  const servico = input.servico?.trim() || null;
  if (cidade && !cidadeValida(cidade)) throw new ApiErro("entrada_invalida", "Cidade inválida (use o slug).");
  if (servico && !servicoValido(servico)) throw new ApiErro("entrada_invalida", "Serviço inválido.");
  const est = await estimativaExibicoes({ posicao, cidadeSlug: cidade, servico });
  return {
    estimativa: { impressoes: est.impressoes, texto: est.texto },
    aviso: "Estimativa com base nos últimos 30 dias, sem garantia de entrega.",
  };
}

export async function listarCriativos(ctx: Contexto) {
  const rows = await prisma.anuncioCriativo.findMany({ where: { anuncianteId: ctx.anuncianteId }, orderBy: { createdAt: "desc" }, take: 100 });
  return {
    criativos: rows.map((c) => ({
      codigo: c.codigo, titulo: c.titulo, texto: c.texto, chamada: c.chamada,
      destinoTipo: c.destinoTipo, destinoUrl: c.destinoUrl, status: c.status, motivo: c.motivo,
      temLogo: !!c.logoTamanho, criadoEm: c.createdAt.toISOString(),
    })),
  };
}

export async function listarCampanhas(ctx: Contexto) {
  const rows = await prisma.anuncioCampanha.findMany({ where: { anuncianteId: ctx.anuncianteId }, include: { criativo: { select: { codigo: true } } }, orderBy: { createdAt: "desc" }, take: 100 });
  return {
    campanhas: rows.map((c) => ({
      codigo: c.codigo, nome: c.nome, tipo: c.tipo, status: c.status, posicoes: c.posicoes,
      geoTipo: c.geoTipo, uf: c.uf, cidadeSlug: c.cidadeSlug, raioKm: c.raioKm,
      servicos: c.servicos, portes: c.portes, lanceCentavos: c.lanceCentavos,
      orcamentoDiarioCentavos: c.orcamentoDiarioCentavos, precoMensalCentavos: c.precoMensalCentavos,
      periodoFim: c.periodoFim ? c.periodoFim.toISOString() : null, renovacaoAutomatica: c.renovacaoAutomatica,
      criativoCodigo: c.criativo.codigo,
    })),
  };
}

export async function verCampanha(ctx: Contexto, codigo: string) {
  const c = await prisma.anuncioCampanha.findFirst({ where: { codigo, anuncianteId: ctx.anuncianteId }, include: { criativo: { select: { codigo: true } } } });
  if (!c) throw new ApiErro("nao_encontrado", "Campanha não encontrada.");
  return {
    campanha: {
      codigo: c.codigo, nome: c.nome, tipo: c.tipo, status: c.status, posicoes: c.posicoes,
      geoTipo: c.geoTipo, uf: c.uf, cidadeSlug: c.cidadeSlug, raioKm: c.raioKm,
      servicos: c.servicos, portes: c.portes, lanceCentavos: c.lanceCentavos,
      orcamentoDiarioCentavos: c.orcamentoDiarioCentavos, precoMensalCentavos: c.precoMensalCentavos,
      periodoFim: c.periodoFim ? c.periodoFim.toISOString() : null, renovacaoAutomatica: c.renovacaoAutomatica,
      criativoCodigo: c.criativo.codigo,
    },
  };
}

export async function listarRecargas(ctx: Contexto) {
  const rows = await prisma.anuncioRecarga.findMany({ where: { anuncianteId: ctx.anuncianteId }, orderBy: { criadaEm: "desc" }, take: 50 });
  return {
    recargas: rows.map((r) => ({
      recargaId: r.id, valorCentavos: r.valorCentavos, estado: r.estado,
      link: r.estado === "EMITIDA" ? r.invoiceUrl : null, criadaEm: r.criadaEm.toISOString(),
    })),
  };
}

export async function relatorio(ctx: Contexto, input: { de?: string; ate?: string; agrupar?: string }) {
  const re = /^\d{4}-\d{2}-\d{2}$/;
  const ate = input.ate && re.test(input.ate) ? input.ate : diaSaoPaulo();
  const de = input.de && re.test(input.de) ? input.de : diaSaoPaulo(new Date(Date.now() - 30 * 86400000));
  if (de > ate) throw new ApiErro("entrada_invalida", "Período inválido: 'de' é depois de 'ate'.");
  const agrupar = (input.agrupar ?? "dia") as AgruparRelatorio;
  if (!["dia", "campanha", "posicao", "cidade"].includes(agrupar)) throw new ApiErro("entrada_invalida", "agrupar deve ser dia|campanha|posicao|cidade.");
  return { relatorio: await relatorioApi(ctx.anuncianteId, { de, ate, agrupar }) };
}

export async function verProposta(ctx: Contexto, input: { id?: string }) {
  const id = input.id;
  if (!id || typeof id !== "string") throw new ApiErro("entrada_invalida", "Informe o id da proposta.");
  const p = await estadoProposta(ctx.anuncianteId, id);
  if (!p) throw new ApiErro("nao_encontrado", "Proposta não encontrada.");
  return { proposta: { id: p.id, estado: p.estado, resumo: p.resumo, expiraEm: p.expiraEm.toISOString(), criadaEm: p.createdAt.toISOString(), resolvidaEm: p.resolvidaEm ? p.resolvidaEm.toISOString() : null } };
}

// ───────────────────────────── Escrita ─────────────────────────────

export async function acaoCriarCriativo(ctx: Contexto, input: Record<string, unknown>) {
  const logo = decodarLogo(input.logoBase64);
  const entrada = {
    titulo: exigirString(input.titulo, "titulo", 40),
    texto: exigirString(input.texto, "texto", 90),
    chamada: exigirString(input.chamada, "chamada", 40),
    destinoTipo: exigirString(input.destinoTipo, "destinoTipo", 20),
    destinoUrl: exigirString(input.destinoUrl, "destinoUrl", 500),
    logo,
  };
  const r = await criarCriativo(ctx.anuncianteId, entrada);
  if (!r.ok) falhaServico(r.erro);
  const c = await prisma.anuncioCriativo.findUnique({ where: { id: r.criativoId! }, select: { codigo: true } });
  return { criativo: { codigo: c?.codigo ?? "", status: r.status, motivo: r.motivo ?? null } };
}

export async function acaoAlterarCriativo(ctx: Contexto, codigo: string, input: Record<string, unknown>) {
  const atual = await prisma.anuncioCriativo.findFirst({ where: { codigo, anuncianteId: ctx.anuncianteId } });
  if (!atual) throw new ApiErro("nao_encontrado", "Criativo não encontrado.");
  const logo = decodarLogo(input.logoBase64);
  const entrada = {
    titulo: input.titulo != null ? exigirString(input.titulo, "titulo", 40) : atual.titulo,
    texto: input.texto != null ? exigirString(input.texto, "texto", 90) : atual.texto,
    chamada: input.chamada != null ? exigirString(input.chamada, "chamada", 40) : atual.chamada,
    destinoTipo: input.destinoTipo != null ? exigirString(input.destinoTipo, "destinoTipo", 20) : atual.destinoTipo,
    destinoUrl: input.destinoUrl != null ? exigirString(input.destinoUrl, "destinoUrl", 500) : atual.destinoUrl,
    logo,
  };
  const r = await editarCriativo(ctx.anuncianteId, atual.id, entrada);
  if (!r.ok) falhaServico(r.erro);
  return { criativo: { codigo, status: r.status, motivo: r.motivo ?? null } };
}

export async function acaoCriarCampanha(ctx: Contexto, input: Record<string, unknown>) {
  const criativoCodigo = exigirString(input.criativoCodigo, "criativoCodigo", 64);
  const criativo = await prisma.anuncioCriativo.findFirst({ where: { codigo: criativoCodigo, anuncianteId: ctx.anuncianteId }, select: { id: true } });
  if (!criativo) throw new ApiErro("nao_encontrado", "Criativo não encontrado.");
  const tipo = input.tipo as TipoCampanha;
  const r = await criarCampanha(ctx.anuncianteId, {
    criativoId: criativo.id,
    nome: exigirString(input.nome, "nome", 120),
    tipo,
    posicoes: opcionalLista(input.posicoes),
    geoTipo: input.geoTipo != null ? String(input.geoTipo) : undefined,
    uf: input.uf != null ? String(input.uf) : null,
    cidadeSlug: input.cidadeSlug != null ? String(input.cidadeSlug) : null,
    raioKm: inteiroOpcional(input.raioKm, "raioKm"),
    servicos: opcionalLista(input.servicos),
    portes: opcionalLista(input.portes),
    lanceCentavos: inteiroOpcional(input.lanceCentavos, "lanceCentavos"),
    orcamentoDiarioCentavos: inteiroOpcional(input.orcamentoDiarioCentavos, "orcamentoDiarioCentavos"),
    renovacaoAutomatica: input.renovacaoAutomatica == null ? undefined : !!input.renovacaoAutomatica,
  });
  if (!r.ok) falhaServico(r.erro);
  const c = await prisma.anuncioCampanha.findUnique({ where: { id: r.campanhaId! }, select: { codigo: true, status: true } });
  return { campanha: { codigo: c?.codigo ?? "", status: c?.status ?? r.status } };
}

type ResultadoConfirmacao = { confirmacaoNecessaria: true; resumo: string; proposta: { id: string; estado: string; expiraEm: string }; painelUrl: string };

async function propor(ctx: Contexto, acao: AcaoProposta, resumo: string): Promise<ResultadoConfirmacao> {
  const p = await criarProposta(ctx.anuncianteId, ctx.chaveId, acao, resumo);
  return { confirmacaoNecessaria: true, resumo, proposta: { id: p.id, estado: p.estado, expiraEm: p.expiraEm.toISOString() }, painelUrl: PAINEL_URL };
}

function reais(c: number): string {
  return (c / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

export async function acaoAlterarCampanha(ctx: Contexto, codigo: string, input: Record<string, unknown>): Promise<Record<string, unknown> | ResultadoConfirmacao> {
  const campanha = await prisma.anuncioCampanha.findFirst({ where: { codigo, anuncianteId: ctx.anuncianteId } });
  if (!campanha) throw new ApiErro("nao_encontrado", "Campanha não encontrada.");
  const operacao = String(input.operacao ?? "");

  if (operacao === "pausar") {
    const r = await pausarCampanha(ctx.anuncianteId, campanha.id);
    if (!r.ok) falhaServico(r.erro);
    return { campanha: { codigo, status: "PAUSADA" } };
  }
  if (operacao === "encerrar") {
    const r = await encerrarCampanha(ctx.anuncianteId, campanha.id);
    if (!r.ok) falhaServico(r.erro);
    return { campanha: { codigo, status: "ENCERRADA" } };
  }
  if (operacao === "ativar" || operacao === "retomar") {
    // Ativar/retomar compromete gasto diário: respeita o teto (propor-e-confirmar).
    const { passaDoTeto, projetadoCentavos } = await avaliarTeto({
      anuncianteId: ctx.anuncianteId, tetoCentavos: ctx.tetoGastoDiarioCentavos,
      campanhaId: campanha.id, campanhaProjetada: campanha,
    });
    if (passaDoTeto) {
      return propor(ctx, { tipo: "ativar_campanha", campanhaId: campanha.id },
        `Ativar a campanha "${campanha.nome}" (${campanha.tipo}). Compromisso diário estimado ${reais(projetadoCentavos)} passa do teto da chave ${reais(ctx.tetoGastoDiarioCentavos)}.`);
    }
    const r = await ativarCampanha(ctx.anuncianteId, campanha.id);
    if (!r.ok) falhaServico(r.erro);
    return { campanha: { codigo, status: r.status ?? "ATIVA" } };
  }
  if (operacao === "editar") {
    // Edição de CPC (lance/orçamento/segmentação). Se a campanha está ATIVA e o novo orçamento diário faria o
    // compromisso passar do teto → propor-e-confirmar; senão aplica.
    if (campanha.tipo !== "CPC") throw new ApiErro("entrada_invalida", "Só campanhas CPC aceitam editar lance/orçamento/segmentação.");
    const patch: Record<string, unknown> = {};
    const lance = inteiroOpcional(input.lanceCentavos, "lanceCentavos");
    const orc = inteiroOpcional(input.orcamentoDiarioCentavos, "orcamentoDiarioCentavos");
    if (lance != null) patch.lanceCentavos = lance;
    if (orc != null) patch.orcamentoDiarioCentavos = orc;
    if (input.posicoes != null) patch.posicoes = opcionalLista(input.posicoes);
    if (input.servicos != null) patch.servicos = opcionalLista(input.servicos);
    if (input.portes != null) patch.portes = opcionalLista(input.portes);
    if (input.geoTipo != null) {
      patch.geoTipo = String(input.geoTipo);
      patch.uf = input.uf != null ? String(input.uf) : null;
      patch.cidadeSlug = input.cidadeSlug != null ? String(input.cidadeSlug) : null;
      patch.raioKm = inteiroOpcional(input.raioKm, "raioKm");
    }
    if (Object.keys(patch).length === 0) throw new ApiErro("entrada_invalida", "Nada a alterar.");
    const novoOrc = orc != null ? orc : campanha.orcamentoDiarioCentavos;
    if (campanha.status === "ATIVA") {
      const { passaDoTeto, projetadoCentavos } = await avaliarTeto({
        anuncianteId: ctx.anuncianteId, tetoCentavos: ctx.tetoGastoDiarioCentavos,
        campanhaId: campanha.id, campanhaProjetada: campanha, orcamentoOverride: novoOrc,
      });
      if (passaDoTeto) {
        return propor(ctx, { tipo: "alterar_campanha", campanhaId: campanha.id, patch },
          `Alterar a campanha "${campanha.nome}". Compromisso diário estimado ${reais(projetadoCentavos)} passa do teto da chave ${reais(ctx.tetoGastoDiarioCentavos)}.`);
      }
    }
    const r = await editarCampanhaCpc(ctx.anuncianteId, campanha.id, patch);
    if (!r.ok) falhaServico(r.erro);
    return { campanha: { codigo, status: r.status ?? campanha.status } };
  }
  throw new ApiErro("entrada_invalida", "operacao deve ser pausar|retomar|ativar|encerrar|editar.");
}

export async function acaoCriarRecarga(ctx: Contexto, input: Record<string, unknown>) {
  const valor = inteiroOpcional(input.valorCentavos, "valorCentavos");
  if (valor == null) throw new ApiErro("entrada_invalida", "Informe valorCentavos (inteiro).");
  const r = await criarRecarga(ctx.anuncianteId, valor);
  if (!r.ok) {
    if (r.erro === "valor_fora_da_faixa") throw new ApiErro("entrada_invalida", "Valor fora da faixa permitida de recarga.");
    if (r.erro === "recarga_em_revisao") throw new ApiErro("indisponivel", "Há uma recarga em revisão; aguarde a conciliação.");
    throw new ApiErro("indisponivel", "Recargas indisponíveis no momento.");
  }
  return { recarga: { recargaId: r.recargaId, estado: "EMITIDA", link: r.link, observacao: "Cobrança Pix criada. O pagamento é feito por um humano." } };
}
