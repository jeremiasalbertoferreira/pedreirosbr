/**
 * Ferramentas do servidor MCP do anunciante (fase 21). Cada ferramenta chama a MESMA função de serviço da API
 * REST (src/lib/anuncios/api.ts) — portanto com as mesmas regras, moderação, preços, limites e o teto
 * (propor-e-confirmar). As descrições são em pt-BR e dizem claramente o que custa dinheiro. O inputSchema é
 * JSON Schema estrito (additionalProperties: false). As ferramentas que gastam têm annotations coerentes.
 */
import type { Escopo, ChaveAutenticada } from "./chaves";
import { temEscopo } from "./chaves";
import { ApiErro } from "./erros";
import { POSICOES } from "./config";
import type { Contexto } from "./api";
import {
  verConta, verInventario, estimarAlcance, listarCriativos, acaoCriarCriativo, listarCampanhas,
  acaoCriarCampanha, acaoAlterarCampanha, relatorio, acaoCriarRecarga, verProposta,
} from "./api";

export const MCP_PROTOCOL_VERSION = "2025-11-25";
export const MCP_SERVER_NAME = "pedreirosbr-anuncios";
export const MCP_SERVER_VERSION = "1.0.0";

type Args = Record<string, unknown>;

interface Ferramenta {
  name: string;
  title: string;
  description: string;
  escopo: Escopo;
  inputSchema: object;
  annotations: Record<string, unknown>;
  chamar: (ctx: Contexto, args: Args) => Promise<unknown>;
}

function schema(props: Record<string, object>, required: string[] = []): object {
  return { type: "object", properties: props, required, additionalProperties: false };
}
const S_STRING = { type: "string" };
const S_INT = { type: "integer" };
const S_LISTA = { type: "array", items: { type: "string" } };

const leitura = { readOnlyHint: true, openWorldHint: false } as const;
const gastaDinheiro = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true } as const;
const criaSemGasto = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } as const;

export const FERRAMENTAS: Ferramenta[] = [
  {
    name: "ver_conta", title: "Ver conta", escopo: "leitura",
    description: "Mostra os dados da sua conta de anunciante: nome de exibição, categoria, status, saldo (centavos) e CNPJ mascarado. Não custa nada.",
    inputSchema: schema({}), annotations: { title: "Ver conta", ...leitura },
    chamar: (ctx) => verConta(ctx),
  },
  {
    name: "ver_inventario", title: "Ver inventário", escopo: "leitura",
    description: "Lista posições, produtos, preços e mínimos (do catálogo oficial), UFs e serviços aceitos. Com 'cidade' mostra vagas de patrocínio local; com 'servico' mostra a vaga de patrocínio de categoria. Não custa nada.",
    inputSchema: schema({ cidade: S_STRING, servico: S_STRING }), annotations: { title: "Ver inventário", ...leitura },
    chamar: (ctx, a) => verInventario(ctx, { cidade: str(a.cidade), servico: str(a.servico) }),
  },
  {
    name: "estimar_alcance", title: "Estimar alcance", escopo: "leitura",
    description: "Estimativa de exibições (últimos 30 dias, SEM garantia de entrega) para uma posição/cidade/serviço. Não custa nada.",
    inputSchema: schema({ posicao: { type: "string", enum: [...POSICOES] }, cidade: S_STRING, servico: S_STRING }),
    annotations: { title: "Estimar alcance", ...leitura },
    chamar: (ctx, a) => estimarAlcance(ctx, { posicao: str(a.posicao), cidade: str(a.cidade), servico: str(a.servico) }),
  },
  {
    name: "listar_criativos", title: "Listar criativos", escopo: "leitura",
    description: "Lista seus criativos com status de moderação. Não custa nada.",
    inputSchema: schema({}), annotations: { title: "Listar criativos", ...leitura },
    chamar: (ctx) => listarCriativos(ctx),
  },
  {
    name: "criar_criativo", title: "Criar criativo", escopo: "gestao",
    description: "Cria um criativo (texto nativo + logo opcional em base64). Passa por moderação automática. Não cobra sozinho, mas é o passo anterior a campanhas que gastam.",
    inputSchema: schema({
      titulo: { type: "string", maxLength: 40 }, texto: { type: "string", maxLength: 90 },
      chamada: S_STRING, destinoTipo: { type: "string", enum: ["site", "whatsapp"] }, destinoUrl: S_STRING,
      logoBase64: { type: "string", description: "Logo PNG/JPG/WebP em base64, até 300 KB." },
    }, ["titulo", "texto", "chamada", "destinoTipo", "destinoUrl"]),
    annotations: { title: "Criar criativo", ...criaSemGasto },
    chamar: (ctx, a) => acaoCriarCriativo(ctx, a),
  },
  {
    name: "listar_campanhas", title: "Listar campanhas", escopo: "leitura",
    description: "Lista suas campanhas e seus estados. Não custa nada.",
    inputSchema: schema({}), annotations: { title: "Listar campanhas", ...leitura },
    chamar: (ctx) => listarCampanhas(ctx),
  },
  {
    name: "criar_campanha", title: "Criar campanha", escopo: "gestao",
    description: "Cria uma campanha em RASCUNHO (CPC, patrocínio local ou de categoria). Criar não gasta; ATIVAR (alterar_campanha com operacao=ativar) é que compromete gasto.",
    inputSchema: schema({
      criativoCodigo: S_STRING, nome: { type: "string", maxLength: 120 },
      tipo: { type: "string", enum: ["CPC", "PATROCINIO_LOCAL", "PATROCINIO_CATEGORIA"] },
      posicoes: { type: "array", items: { type: "string", enum: [...POSICOES] } },
      geoTipo: { type: "string", enum: ["BRASIL", "UF", "CIDADE", "RAIO"] }, uf: S_STRING, cidadeSlug: S_STRING,
      raioKm: S_INT, servicos: S_LISTA, portes: S_LISTA, lanceCentavos: S_INT, orcamentoDiarioCentavos: S_INT,
    }, ["criativoCodigo", "nome", "tipo", "posicoes"]),
    annotations: { title: "Criar campanha (rascunho)", ...criaSemGasto },
    chamar: (ctx, a) => acaoCriarCampanha(ctx, a),
  },
  {
    name: "alterar_campanha", title: "Alterar campanha", escopo: "gestao",
    description: "Pausa, retoma/ativa, encerra ou edita lance/orçamento/segmentação de uma campanha. ATIVAR/RETOMAR e subir orçamento GASTAM DINHEIRO: se o compromisso diário estimado passar do teto da sua chave, a operação NÃO é aplicada e devolve uma confirmação a aprovar no painel (propor-e-confirmar).",
    inputSchema: schema({
      codigo: S_STRING, operacao: { type: "string", enum: ["pausar", "retomar", "ativar", "encerrar", "editar"] },
      lanceCentavos: S_INT, orcamentoDiarioCentavos: S_INT, posicoes: S_LISTA, servicos: S_LISTA, portes: S_LISTA,
      geoTipo: S_STRING, uf: S_STRING, cidadeSlug: S_STRING, raioKm: S_INT,
    }, ["codigo", "operacao"]),
    annotations: { title: "Alterar campanha", ...gastaDinheiro },
    chamar: (ctx, a) => {
      const codigo = str(a.codigo);
      if (!codigo) throw new ApiErro("entrada_invalida", "Informe o 'codigo' da campanha.");
      return acaoAlterarCampanha(ctx, codigo, a);
    },
  },
  {
    name: "relatorio", title: "Relatório", escopo: "leitura",
    description: "Relatório agregado (impressões, cliques, contatos, gasto) por dia, campanha, posição ou cidade, numa janela de datas. Não custa nada.",
    inputSchema: schema({ de: { type: "string", description: "YYYY-MM-DD" }, ate: { type: "string", description: "YYYY-MM-DD" }, agrupar: { type: "string", enum: ["dia", "campanha", "posicao", "cidade"] } }),
    annotations: { title: "Relatório", ...leitura },
    chamar: (ctx, a) => relatorio(ctx, { de: str(a.de), ate: str(a.ate), agrupar: str(a.agrupar) }),
  },
  {
    name: "criar_recarga", title: "Criar recarga (Pix)", escopo: "gestao",
    description: "Cria uma cobrança Pix para adicionar saldo e devolve o LINK de pagamento. O agente NÃO paga: quem paga o Pix é um humano. Não debita o saldo nem compromete gasto.",
    inputSchema: schema({ valorCentavos: S_INT }, ["valorCentavos"]),
    annotations: { title: "Criar recarga (Pix)", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    chamar: (ctx, a) => acaoCriarRecarga(ctx, a),
  },
  {
    name: "ver_proposta", title: "Ver proposta", escopo: "leitura",
    description: "Mostra o estado de uma confirmação pendente (propor-e-confirmar) pelo id. Não custa nada.",
    inputSchema: schema({ id: S_STRING }, ["id"]), annotations: { title: "Ver proposta", ...leitura },
    chamar: (ctx, a) => verProposta(ctx, { id: str(a.id) ?? "" }),
  },
];

function str(v: unknown): string | undefined {
  return typeof v === "string" ? v : undefined;
}

const PORNOME = new Map(FERRAMENTAS.map((f) => [f.name, f]));

/** A ferramenta é de gestão (escrita)? Usado para escolher o limite de taxa. */
export function ferramentaEhGestao(nome: string): boolean {
  return PORNOME.get(nome)?.escopo === "gestao";
}

/** Payload de tools/list (name, title, description, inputSchema, annotations). */
export function ferramentasParaLista() {
  return FERRAMENTAS.map((f) => ({ name: f.name, title: f.title, description: f.description, inputSchema: f.inputSchema, annotations: f.annotations }));
}

/**
 * Executa tools/call: confere o escopo da chave para a ferramenta e chama a função de serviço. Lança ApiErro
 * (o chamador transforma em resultado isError). Ferramenta inexistente → ApiErro nao_encontrado.
 */
export async function chamarFerramenta(chave: ChaveAutenticada, args: Args, nome: string): Promise<unknown> {
  const f = PORNOME.get(nome);
  if (!f) throw new ApiErro("nao_encontrado", `Ferramenta "${nome}" não existe.`);
  if (f.escopo === "gestao" && !temEscopo(chave, "gestao")) throw new ApiErro("sem_escopo", "A chave não tem escopo de gestão para esta ferramenta.");
  const ctx: Contexto = { anuncianteId: chave.anuncianteId, chaveId: chave.chaveId, tetoGastoDiarioCentavos: chave.tetoGastoDiarioCentavos };
  return f.chamar(ctx, args ?? {});
}
