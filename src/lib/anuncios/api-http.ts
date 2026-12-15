/**
 * Casca HTTP da API REST v1 do anunciante (fase 21). Centraliza: flags (adsApiHabilitada), autenticação por
 * Bearer, limite de taxa por chave (leitura/escrita) e por IP (falhas de auth), escopo de gestão nas escritas,
 * Idempotency-Key obrigatória nas escritas (único por chave; repetição devolve a MESMA resposta e não reaplica)
 * e o envelope de erro estável { erro: { codigo, mensagem } } sem stack. As rotas só chamam estas funções.
 */
import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "../db";
import { limitar, ipDoCliente } from "../public-request";
import { adsApiHabilitada, adsApiLimiteLeituraMin, adsApiLimiteEscritaMin, adsApiLimiteFalhaAuthMin } from "./config";
import { autenticarChave, temEscopo, bearerDoHeader, type Escopo, type ChaveAutenticada } from "./chaves";
import { ApiErro, corpoErro, statusDoCodigo, type CodigoErro } from "./erros";
import type { Contexto } from "./api";

const NO_STORE = { "Cache-Control": "no-store" };

/**
 * Lê o corpo de uma escrita como objeto. Aceita JSON (application/json) e multipart/form-data (um arquivo
 * "logo" vira input.logoBase64; os demais campos viram strings). Corpo inválido → ApiErro entrada_invalida.
 */
export async function corpoDaRequisicao(req: NextRequest): Promise<Record<string, unknown>> {
  const ct = (req.headers.get("content-type") ?? "").toLowerCase();
  if (ct.includes("multipart/form-data") || ct.includes("application/x-www-form-urlencoded")) {
    let form: FormData;
    try { form = await req.formData(); } catch { throw new ApiErro("entrada_invalida", "Formulário inválido."); }
    const obj: Record<string, unknown> = {};
    for (const [k, v] of form.entries()) {
      if (v instanceof File) {
        if (k === "logo" && v.size > 0) obj.logoBase64 = Buffer.from(await v.arrayBuffer()).toString("base64");
      } else {
        obj[k] = v;
      }
    }
    return obj;
  }
  // JSON (padrão). Corpo vazio é tratado como objeto vazio.
  const texto = (await req.text()).trim();
  if (!texto) return {};
  let body: unknown;
  try { body = JSON.parse(texto); } catch { throw new ApiErro("entrada_invalida", "JSON inválido."); }
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new ApiErro("entrada_invalida", "O corpo precisa ser um objeto JSON.");
  return body as Record<string, unknown>;
}

function erroResp(codigo: CodigoErro, mensagem?: string): NextResponse {
  return NextResponse.json(corpoErro(codigo, mensagem), { status: statusDoCodigo(codigo), headers: NO_STORE });
}

export interface OpcoesApi {
  escopo: Escopo; // leitura | gestao
  escrita: boolean; // POST/PATCH → exige Idempotency-Key
}

function ctxDe(chave: ChaveAutenticada): Contexto {
  return { anuncianteId: chave.anuncianteId, chaveId: chave.chaveId, tetoGastoDiarioCentavos: chave.tetoGastoDiarioCentavos };
}

/**
 * Executa um handler da API já autenticado/limitado. O handler devolve o corpo JSON (ou lança ApiErro). O
 * `req` é passado adiante para o handler ler o corpo quando precisar.
 */
export async function responderApi(
  req: NextRequest,
  opts: OpcoesApi,
  handler: (ctx: Contexto, req: NextRequest) => Promise<unknown>,
): Promise<NextResponse> {
  // 1) Flags: desligado → 404 "desligado".
  if (!adsApiHabilitada()) return erroResp("desligado");

  // 2) Autenticação por Bearer. Falha → conta no limite por IP e responde 401 (ou 429 se o IP estourou).
  const bearer = bearerDoHeader(req.headers.get("authorization"));
  const chave = await autenticarChave(bearer);
  if (!chave) {
    const ip = ipDoCliente(req);
    const dentro = ip ? await limitar(`ads-api-authfail:${ip}`, adsApiLimiteFalhaAuthMin(), 1) : true;
    return dentro ? erroResp("nao_autenticado") : erroResp("limite_de_taxa");
  }

  // 3) Limite de taxa por chave (leitura vs escrita).
  const max = opts.escrita ? adsApiLimiteEscritaMin() : adsApiLimiteLeituraMin();
  const sufixo = opts.escrita ? "w" : "r";
  if (!(await limitar(`ads-api:${chave.chaveId}:${sufixo}`, max, 1))) return erroResp("limite_de_taxa");

  // 4) Escopo de gestão nas escritas.
  if (opts.escrita && !temEscopo(chave, "gestao")) return erroResp("sem_escopo");

  const ctx = ctxDe(chave);

  // 5) Escrita: Idempotency-Key obrigatória, única por chave, repetível (mesma resposta, não reaplica).
  if (opts.escrita) {
    const idem = (req.headers.get("idempotency-key") ?? "").trim();
    if (!idem || idem.length > 200) return erroResp("entrada_invalida", "Cabeçalho Idempotency-Key obrigatório (até 200 caracteres).");
    return comIdempotencia(ctx, chave.chaveId, idem, () => executar(ctx, req, handler));
  }

  return executar(ctx, req, handler);
}

/** Roda o handler e transforma o retorno/exceção em resposta JSON estável. */
async function executar(ctx: Contexto, req: NextRequest, handler: (ctx: Contexto, req: NextRequest) => Promise<unknown>): Promise<NextResponse> {
  try {
    const corpo = await handler(ctx, req);
    return NextResponse.json(corpo, { status: 200, headers: NO_STORE });
  } catch (e) {
    if (e instanceof ApiErro) return erroResp(e.codigo, e.mensagemPublica);
    return erroResp("erro_interno");
  }
}

/**
 * Idempotência: reivindica (chaveId, idempotencyKey) antes de rodar; se já existe concluída, devolve a resposta
 * guardada; se existe mas ainda em processamento (statusHttp 0) → 409. Guarda a resposta ao fim.
 */
async function comIdempotencia(_ctx: Contexto, chaveId: string, idempotencyKey: string, rodar: () => Promise<NextResponse>): Promise<NextResponse> {
  let registro;
  try {
    registro = await prisma.anuncioApiIdempotencia.create({ data: { chaveId, idempotencyKey, statusHttp: 0, respostaJson: {} } });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      const existente = await prisma.anuncioApiIdempotencia.findUnique({ where: { chaveId_idempotencyKey: { chaveId, idempotencyKey } } });
      if (existente && existente.statusHttp > 0) {
        return NextResponse.json(existente.respostaJson, { status: existente.statusHttp, headers: { ...NO_STORE, "Idempotent-Replayed": "true" } });
      }
      return erroResp("idempotencia_em_conflito", "Requisição com esta Idempotency-Key ainda está sendo processada.");
    }
    throw error;
  }
  const resp = await rodar();
  const bodyText = await resp.clone().text();
  let body: unknown = {};
  try { body = JSON.parse(bodyText); } catch { body = {}; }
  await prisma.anuncioApiIdempotencia.update({ where: { id: registro.id }, data: { statusHttp: resp.status, respostaJson: body as object } }).catch(() => {});
  return resp;
}
