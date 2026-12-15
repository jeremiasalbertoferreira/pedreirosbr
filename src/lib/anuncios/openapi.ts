/**
 * Documento OpenAPI 3.1 da API pública v1 do anunciante (fase 21). Gerado a partir das mesmas definições da
 * API (preços/mínimos do config, posições, escopos). Público e SEM segredo: descreve o contrato, não expõe
 * dado. Servido em /api/v1/openapi.json. Mantido à mão (sem dependência nova), validado no teste.
 */
import { SITE_URL } from "../../oficios";
import { POSICOES } from "./config";

const erroSchema = {
  type: "object",
  required: ["erro"],
  properties: {
    erro: {
      type: "object",
      required: ["codigo", "mensagem"],
      properties: { codigo: { type: "string" }, mensagem: { type: "string" } },
    },
  },
};

function respostaPadrao(descricao: string, schema?: object) {
  return {
    "200": { description: descricao, content: { "application/json": { schema: schema ?? { type: "object" } } } },
    "401": { description: "Não autenticado", content: { "application/json": { schema: { $ref: "#/components/schemas/Erro" } } } },
    "403": { description: "Sem escopo", content: { "application/json": { schema: { $ref: "#/components/schemas/Erro" } } } },
    "404": { description: "Desligado ou não encontrado", content: { "application/json": { schema: { $ref: "#/components/schemas/Erro" } } } },
    "422": { description: "Entrada inválida", content: { "application/json": { schema: { $ref: "#/components/schemas/Erro" } } } },
    "429": { description: "Limite de taxa", content: { "application/json": { schema: { $ref: "#/components/schemas/Erro" } } } },
  };
}

const idempotencyHeader = {
  name: "Idempotency-Key",
  in: "header",
  required: true,
  schema: { type: "string", maxLength: 200 },
  description: "Chave única por chave de API (24 h). Repetir devolve a mesma resposta, sem reaplicar.",
};

const bodyJson = (schema: object) => ({ required: true, content: { "application/json": { schema } } });

export function documentoOpenApi(): object {
  return {
    openapi: "3.1.0",
    info: {
      title: "PedreirosBR — API do anunciante v1",
      version: "1.0.0",
      description: "API pública para anunciantes (e seus agentes de IA) criarem e administrarem campanhas, com as mesmas regras, moderação, preços e limites do painel humano. Autenticação por Bearer com chave de API criada em /anuncie/painel. Escopos: leitura e gestao. Escritas exigem Idempotency-Key.",
    },
    servers: [{ url: SITE_URL }],
    security: [{ bearerAuth: [] }],
    tags: [{ name: "anunciante", description: "Conta, inventário, criativos, campanhas, relatórios e recargas." }],
    paths: {
      "/api/v1/anunciante/conta": {
        get: { tags: ["anunciante"], summary: "Dados da conta (nome de exibição, categoria, status, saldo, CNPJ mascarado).", operationId: "verConta", responses: respostaPadrao("Conta") },
      },
      "/api/v1/anunciante/inventario": {
        get: {
          tags: ["anunciante"], summary: "Posições, produtos, preços, mínimos, UFs/serviços aceitos e vagas.", operationId: "verInventario",
          parameters: [
            { name: "cidade", in: "query", required: false, schema: { type: "string" }, description: "Slug de cidade para ver vagas de patrocínio local." },
            { name: "servico", in: "query", required: false, schema: { type: "string" }, description: "Slug de serviço para ver a vaga de patrocínio de categoria." },
          ],
          responses: respostaPadrao("Inventário"),
        },
      },
      "/api/v1/anunciante/estimativa": {
        get: {
          tags: ["anunciante"], summary: "Estimativa de exibições (últimos 30 dias, sem garantia).", operationId: "estimarAlcance",
          parameters: [
            { name: "posicao", in: "query", required: false, schema: { type: "string", enum: [...POSICOES] } },
            { name: "cidade", in: "query", required: false, schema: { type: "string" } },
            { name: "servico", in: "query", required: false, schema: { type: "string" } },
          ],
          responses: respostaPadrao("Estimativa"),
        },
      },
      "/api/v1/anunciante/criativos": {
        get: { tags: ["anunciante"], summary: "Lista criativos.", operationId: "listarCriativos", responses: respostaPadrao("Criativos") },
        post: {
          tags: ["anunciante"], summary: "Cria um criativo (passa por moderação; pode custar nada, mas habilita gasto).", operationId: "criarCriativo",
          parameters: [idempotencyHeader], security: [{ bearerAuth: ["gestao"] }],
          requestBody: bodyJson({
            type: "object", required: ["titulo", "texto", "chamada", "destinoTipo", "destinoUrl"],
            properties: {
              titulo: { type: "string", maxLength: 40 }, texto: { type: "string", maxLength: 90 },
              chamada: { type: "string" }, destinoTipo: { type: "string", enum: ["site", "whatsapp"] },
              destinoUrl: { type: "string" }, logoBase64: { type: "string", description: "Logo PNG/JPG/WebP em base64, até 300 KB." },
            },
          }),
          responses: respostaPadrao("Criativo criado"),
        },
      },
      "/api/v1/anunciante/criativos/{codigo}": {
        patch: {
          tags: ["anunciante"], summary: "Edita um criativo (volta à moderação).", operationId: "alterarCriativo",
          parameters: [{ name: "codigo", in: "path", required: true, schema: { type: "string" } }, idempotencyHeader], security: [{ bearerAuth: ["gestao"] }],
          requestBody: bodyJson({ type: "object", properties: { titulo: { type: "string" }, texto: { type: "string" }, chamada: { type: "string" }, destinoTipo: { type: "string" }, destinoUrl: { type: "string" }, logoBase64: { type: "string" } } }),
          responses: respostaPadrao("Criativo atualizado"),
        },
      },
      "/api/v1/anunciante/campanhas": {
        get: { tags: ["anunciante"], summary: "Lista campanhas.", operationId: "listarCampanhas", responses: respostaPadrao("Campanhas") },
        post: {
          tags: ["anunciante"], summary: "Cria uma campanha (rascunho; ativar depois custa dinheiro).", operationId: "criarCampanha",
          parameters: [idempotencyHeader], security: [{ bearerAuth: ["gestao"] }],
          requestBody: bodyJson({
            type: "object", required: ["criativoCodigo", "nome", "tipo", "posicoes"],
            properties: {
              criativoCodigo: { type: "string" }, nome: { type: "string", maxLength: 120 },
              tipo: { type: "string", enum: ["CPC", "PATROCINIO_LOCAL", "PATROCINIO_CATEGORIA"] },
              posicoes: { type: "array", items: { type: "string", enum: [...POSICOES] } },
              geoTipo: { type: "string", enum: ["BRASIL", "UF", "CIDADE", "RAIO"] }, uf: { type: "string" },
              cidadeSlug: { type: "string" }, raioKm: { type: "integer" }, servicos: { type: "array", items: { type: "string" } },
              portes: { type: "array", items: { type: "string" } }, lanceCentavos: { type: "integer" }, orcamentoDiarioCentavos: { type: "integer" },
            },
          }),
          responses: respostaPadrao("Campanha criada"),
        },
      },
      "/api/v1/anunciante/campanhas/{codigo}": {
        get: { tags: ["anunciante"], summary: "Detalhe de uma campanha.", operationId: "verCampanha", parameters: [{ name: "codigo", in: "path", required: true, schema: { type: "string" } }], responses: respostaPadrao("Campanha") },
        patch: {
          tags: ["anunciante"], summary: "Pausar/retomar/encerrar/editar lance/orçamento/segmentação. Pode pedir confirmação humana (teto).", operationId: "alterarCampanha",
          parameters: [{ name: "codigo", in: "path", required: true, schema: { type: "string" } }, idempotencyHeader], security: [{ bearerAuth: ["gestao"] }],
          requestBody: bodyJson({
            type: "object", required: ["operacao"],
            properties: {
              operacao: { type: "string", enum: ["pausar", "retomar", "ativar", "encerrar", "editar"] },
              lanceCentavos: { type: "integer" }, orcamentoDiarioCentavos: { type: "integer" },
              posicoes: { type: "array", items: { type: "string" } }, servicos: { type: "array", items: { type: "string" } },
              portes: { type: "array", items: { type: "string" } }, geoTipo: { type: "string" }, uf: { type: "string" },
              cidadeSlug: { type: "string" }, raioKm: { type: "integer" },
            },
          }),
          responses: respostaPadrao("Campanha alterada ou confirmação necessária"),
        },
      },
      "/api/v1/anunciante/relatorios": {
        get: {
          tags: ["anunciante"], summary: "Relatório agregado por dia/campanha/posição/cidade.", operationId: "relatorio",
          parameters: [
            { name: "de", in: "query", required: false, schema: { type: "string", format: "date" } },
            { name: "ate", in: "query", required: false, schema: { type: "string", format: "date" } },
            { name: "agrupar", in: "query", required: false, schema: { type: "string", enum: ["dia", "campanha", "posicao", "cidade"] } },
          ],
          responses: respostaPadrao("Relatório"),
        },
      },
      "/api/v1/anunciante/recargas": {
        get: { tags: ["anunciante"], summary: "Lista recargas.", operationId: "listarRecargas", responses: respostaPadrao("Recargas") },
        post: {
          tags: ["anunciante"], summary: "Cria uma cobrança Pix de recarga (quem paga é humano) e devolve o link.", operationId: "criarRecarga",
          parameters: [idempotencyHeader], security: [{ bearerAuth: ["gestao"] }],
          requestBody: bodyJson({ type: "object", required: ["valorCentavos"], properties: { valorCentavos: { type: "integer" } } }),
          responses: respostaPadrao("Recarga criada"),
        },
      },
      "/api/v1/anunciante/propostas/{id}": {
        get: { tags: ["anunciante"], summary: "Estado de uma confirmação pendente (propor-e-confirmar).", operationId: "verProposta", parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], responses: respostaPadrao("Proposta") },
      },
    },
    components: {
      securitySchemes: {
        bearerAuth: { type: "http", scheme: "bearer", description: "Chave de API do anunciante (pbr_ads_...). Crie em /anuncie/painel." },
      },
      schemas: { Erro: erroSchema },
    },
  };
}
