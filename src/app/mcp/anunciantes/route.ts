/**
 * Servidor MCP do anunciante (fase 21). Transporte Streamable HTTP (MCP 2025-11-25) implementado à mão, sem
 * dependência nova: JSON-RPC 2.0 por POST, resposta application/json; GET → 405; sem sessão obrigatória;
 * aceita o cabeçalho MCP-Protocol-Version. Valida Origin quando presente (proteção contra DNS rebinding).
 * Autenticação por Bearer com a chave de API (mesmas regras/escopos da REST). Métodos: initialize,
 * notifications/initialized, ping, tools/list, tools/call. As ferramentas chamam as funções de serviço da API.
 */
import { NextRequest, NextResponse } from "next/server";
import { limitar, ipDoCliente } from "../../../lib/public-request";
import { adsApiHabilitada, adsApiLimiteLeituraMin, adsApiLimiteEscritaMin, adsApiLimiteFalhaAuthMin } from "../../../lib/anuncios/config";
import { autenticarChave, bearerDoHeader, type ChaveAutenticada } from "../../../lib/anuncios/chaves";
import { ApiErro, corpoErro } from "../../../lib/anuncios/erros";
import {
  MCP_PROTOCOL_VERSION, MCP_SERVER_NAME, MCP_SERVER_VERSION, ferramentasParaLista, chamarFerramenta, ferramentaEhGestao,
} from "../../../lib/anuncios/mcp";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store", "Content-Type": "application/json; charset=utf-8" };

// Códigos JSON-RPC: padrão + server-defined (-32000..-32099).
const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const AUTH_ERROR = -32001;

type Id = string | number | null;
function rpcResult(id: Id, result: unknown, status = 200): NextResponse {
  return new NextResponse(JSON.stringify({ jsonrpc: "2.0", id, result }), { status, headers: NO_STORE });
}
function rpcErro(id: Id, code: number, message: string, status = 200): NextResponse {
  return new NextResponse(JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } }), { status, headers: NO_STORE });
}

/** Origin permitido (só é checado quando presente — clientes não-browser não mandam Origin). */
function origemPermitida(req: NextRequest): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return true;
  try {
    const o = new URL(origin);
    return o.origin === req.nextUrl.origin || o.hostname === "pedreirosbr.com.br" || o.hostname === "www.pedreirosbr.com.br" || o.hostname === "localhost" || o.hostname === "127.0.0.1";
  } catch { return false; }
}

export async function GET() {
  return new NextResponse(JSON.stringify(corpoErro("metodo_nao_suportado", "Use POST com JSON-RPC 2.0. Veja /anuncie (seção Para agentes de IA).")), {
    status: 405, headers: { ...NO_STORE, Allow: "POST" },
  });
}

export async function POST(req: NextRequest) {
  if (!adsApiHabilitada()) return new NextResponse(JSON.stringify(corpoErro("desligado")), { status: 404, headers: NO_STORE });
  if (!origemPermitida(req)) return new NextResponse(JSON.stringify(corpoErro("sem_escopo", "Origem não permitida.")), { status: 403, headers: NO_STORE });

  let corpo: unknown;
  try {
    corpo = JSON.parse(await req.text());
  } catch {
    return rpcErro(null, PARSE_ERROR, "JSON inválido (parse error).");
  }
  if (!corpo || typeof corpo !== "object" || Array.isArray(corpo)) return rpcErro(null, INVALID_REQUEST, "Requisição JSON-RPC inválida.");
  const msg = corpo as { jsonrpc?: unknown; id?: Id; method?: unknown; params?: unknown };
  const id: Id = (typeof msg.id === "string" || typeof msg.id === "number") ? msg.id : null;
  if (msg.jsonrpc !== "2.0" || typeof msg.method !== "string") return rpcErro(id, INVALID_REQUEST, "Requisição JSON-RPC inválida.");
  const method = msg.method;
  const params = (msg.params && typeof msg.params === "object" && !Array.isArray(msg.params)) ? msg.params as Record<string, unknown> : {};

  // Handshake sem autenticação.
  if (method === "initialize") {
    return rpcResult(id, {
      protocolVersion: MCP_PROTOCOL_VERSION,
      serverInfo: { name: MCP_SERVER_NAME, version: MCP_SERVER_VERSION },
      capabilities: { tools: { listChanged: false } },
      instructions: "Anuncie no PedreirosBR com as mesmas regras do painel humano. Crie uma chave de API em /anuncie/painel (seção API e agentes de IA) e envie-a no cabeçalho Authorization: Bearer. Ferramentas que gastam dinheiro pedem confirmação humana quando passam do teto da chave.",
    });
  }
  if (method === "notifications/initialized" || method.startsWith("notifications/")) {
    // Notificação: sem resposta JSON-RPC.
    return new NextResponse(null, { status: 202, headers: { "Cache-Control": "no-store" } });
  }
  if (method === "ping") return rpcResult(id, {});

  // A partir daqui exige autenticação por Bearer.
  if (method === "tools/list" || method === "tools/call") {
    const chave = await autenticarChave(bearerDoHeader(req.headers.get("authorization")));
    if (!chave) {
      const ip = ipDoCliente(req);
      if (ip) await limitar(`ads-api-authfail:${ip}`, adsApiLimiteFalhaAuthMin(), 1);
      return rpcErro(id, AUTH_ERROR, "Chave de API ausente ou inválida. Crie uma chave em /anuncie/painel (seção API e agentes de IA) e envie-a no cabeçalho Authorization: Bearer.");
    }

    if (method === "tools/list") {
      if (!(await limitar(`ads-api:${chave.chaveId}:r`, adsApiLimiteLeituraMin(), 1))) return rpcErro(id, AUTH_ERROR, "Muitas requisições. Tente novamente em instantes.", 429);
      return rpcResult(id, { tools: ferramentasParaLista() });
    }

    // tools/call
    const nome = typeof params.name === "string" ? params.name : "";
    const args = (params.arguments && typeof params.arguments === "object" && !Array.isArray(params.arguments)) ? params.arguments as Record<string, unknown> : {};
    const escrita = ferramentaEhGestao(nome);
    const max = escrita ? adsApiLimiteEscritaMin() : adsApiLimiteLeituraMin();
    if (!(await limitar(`ads-api:${chave.chaveId}:${escrita ? "w" : "r"}`, max, 1))) return rpcErro(id, AUTH_ERROR, "Muitas requisições. Tente novamente em instantes.", 429);
    return tratarChamada(id, chave, nome, args);
  }

  return rpcErro(id, METHOD_NOT_FOUND, `Método "${method}" não suportado.`);
}

/** tools/call: chama a ferramenta e devolve o resultado MCP; erros viram resultado isError (não erro de protocolo). */
async function tratarChamada(id: Id, chave: ChaveAutenticada, nome: string, args: Record<string, unknown>): Promise<NextResponse> {
  try {
    const resultado = await chamarFerramenta(chave, args, nome);
    return rpcResult(id, {
      content: [{ type: "text", text: JSON.stringify(resultado) }],
      structuredContent: resultado,
      isError: false,
    });
  } catch (e) {
    const envelope = e instanceof ApiErro ? corpoErro(e.codigo, e.mensagemPublica) : corpoErro("erro_interno");
    return rpcResult(id, {
      content: [{ type: "text", text: JSON.stringify(envelope) }],
      structuredContent: envelope,
      isError: true,
    });
  }
}
