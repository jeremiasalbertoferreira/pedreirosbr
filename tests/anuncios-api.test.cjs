/* eslint-disable @typescript-eslint/no-require-imports -- Harness CJS instala transpiler antes de carregar os módulos TS/TSX. */
// Fase 21 — API pública v1, OpenAPI e servidor MCP do anunciante. Rede SEMPRE simulada (Asaas nunca é
// chamado de verdade). Banco descartável local. Cobre as invariantes: flags desligadas → 404; chave
// inválida/revogada/sem escopo → 401/403; o segredo só aparece na criação e só o hash fica no banco; limite
// de taxa; Idempotency-Key repete a resposta e não duplica; teto da chave → confirmacao_necessaria e nada
// aplicado, aceitar aplica uma vez; moderação igual ao painel; recarga respeita flags e não chama Asaas;
// MCP (initialize/tools-list/tools-call/erros); resposta sem PII; OpenAPI válido.
const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const ts = require('typescript');

const testUrl = new URL(process.env.TEST_DATABASE_URL || 'postgresql://invalid');
if (testUrl.hostname !== '127.0.0.1' || testUrl.pathname !== '/pedreirosbr_safety') {
  throw new Error('TEST_DATABASE_URL deve apontar para 127.0.0.1/pedreirosbr_safety');
}
process.env.DATABASE_URL = testUrl.href;
process.env.OFICIO_SLUG = 'pedreiro';
for (const ext of ['.ts', '.tsx']) require.extensions[ext] = (mod, file) => {
  mod._compile(ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true,
  } }).outputText, file);
};
void path;

const { NextRequest } = require('next/server');
const { prisma } = require('../src/lib/db.ts');
const { criarChaveApi, revogarChave, PREFIXO_BASE } = require('../src/lib/anuncios/chaves.ts');
const { aceitarProposta } = require('../src/lib/anuncios/propostas.ts');

const conta = require('../src/app/api/v1/anunciante/conta/route.ts');
const inventario = require('../src/app/api/v1/anunciante/inventario/route.ts');
const estimativa = require('../src/app/api/v1/anunciante/estimativa/route.ts');
const criativosRoute = require('../src/app/api/v1/anunciante/criativos/route.ts');
const campanhasRoute = require('../src/app/api/v1/anunciante/campanhas/route.ts');
const campanhaCodigoRoute = require('../src/app/api/v1/anunciante/campanhas/[codigo]/route.ts');
const recargasRoute = require('../src/app/api/v1/anunciante/recargas/route.ts');
const openapiRoute = require('../src/app/api/v1/openapi.json/route.ts');
const mcpRoute = require('../src/app/mcp/anunciantes/route.ts');

const SEGREDO = 'test-ads-secret';

async function limpar() {
  await prisma.requestLimit.deleteMany();
  await prisma.anuncioApiIdempotencia.deleteMany();
  await prisma.anuncioProposta.deleteMany();
  await prisma.anuncioChaveApi.deleteMany();
  await prisma.outboundMessage.deleteMany();
  await prisma.notaFiscal.deleteMany();
  await prisma.anuncioEvento.deleteMany();
  await prisma.anuncioMetricaDia.deleteMany();
  await prisma.anuncioLancamento.deleteMany();
  await prisma.anuncioRecarga.deleteMany();
  await prisma.anuncioCampanha.deleteMany();
  await prisma.anuncioCriativo.deleteMany();
  await prisma.anuncianteSessao.deleteMany();
  await prisma.anunciante.deleteMany();
}

let fetchCalls;
beforeEach(async () => {
  await limpar();
  Object.assign(process.env, {
    ADS_HABILITADO: 'true', ADS_API_HABILITADA: 'true', ADS_SEGREDO: SEGREDO,
    ASAAS_ENV: 'sandbox', ASAAS_API_KEY: 'test-key', ASAAS_BILLING_ENABLED: 'true', ASAAS_WEBHOOK_TOKEN: 'tok',
  });
  for (const k of ['ADS_COBRANCA_HABILITADA', 'ADS_API_LIMITE_LEITURA_MIN', 'ADS_API_LIMITE_ESCRITA_MIN',
    'ADS_API_LIMITE_FALHA_AUTH_MIN', 'COBRANCA_DISJUNTOR_PAUSADA']) delete process.env[k];
  fetchCalls = [];
  global.fetch = async (url, init) => {
    const u = new URL(url);
    fetchCalls.push({ path: u.pathname, method: init && init.method });
    // Só Asaas sandbox é permitido; qualquer outra chamada é um erro de teste.
    assert.equal(u.hostname, 'api-sandbox.asaas.com', 'rede inesperada: ' + u.href);
    if (u.pathname === '/v3/customers' && init.method === 'GET') return json({ data: [], hasMore: false });
    if (u.pathname === '/v3/customers' && init.method === 'POST') return json({ id: 'cus_test' });
    if (u.pathname === '/v3/payments' && init.method === 'POST') return json({ id: 'pay_1', invoiceUrl: 'https://sandbox.asaas.com/i/pay_1' });
    if (/^\/v3\/payments\/[^/]+$/.test(u.pathname)) return json({ id: 'pay_1', invoiceUrl: 'https://sandbox.asaas.com/i/pay_1' });
    throw new Error('Rede não permitida: ' + init.method + ' ' + u.pathname);
  };
});
after(async () => { await prisma.$disconnect(); });

function json(data) { return new Response(JSON.stringify(data), { status: 200 }); }

let seq = 0;
async function novoAnunciante(over = {}) {
  seq++;
  return prisma.anunciante.create({ data: {
    codigo: 'an' + seq, cnpj: String(10000000000000 + seq), razaoSocial: 'Empresa ' + seq, nomeExibicao: over.nome || ('Loja ' + seq),
    emailContato: 'a' + seq + '@ex.com', whatsappResponsavel: '1199999' + String(1000 + seq), categoria: 'materiais-construcao',
    status: over.status || 'ATIVO', verificadoEm: new Date(), termosVersao: '2026-12-15', termosAceitosEm: new Date(),
  } });
}
async function novoCriativo(anuncianteId, over = {}) {
  seq++;
  return prisma.anuncioCriativo.create({ data: {
    codigo: 'cr' + seq, anuncianteId, titulo: over.titulo || 'Material de obra', texto: over.texto || 'Cimento e areia com entrega.',
    chamada: over.chamada || 'Ver ofertas', destinoTipo: over.destinoTipo || 'site', destinoUrl: over.destinoUrl || 'https://loja.com.br',
    status: over.status || 'APROVADO', logoTamanho: over.logoTamanho ?? null,
  } });
}
async function novaCampanha(anuncianteId, criativoId, over = {}) {
  seq++;
  return prisma.anuncioCampanha.create({ data: {
    codigo: 'cp' + seq, anuncianteId, criativoId, nome: over.nome || ('Campanha ' + seq), tipo: over.tipo || 'CPC',
    status: over.status || 'RASCUNHO', posicoes: over.posicoes || ['materiais'], geoTipo: over.geoTipo || 'BRASIL',
    servicos: over.servicos || [], portes: over.portes || [],
    lanceCentavos: over.lanceCentavos ?? 100, orcamentoDiarioCentavos: over.orcamentoDiarioCentavos ?? 1000,
    precoMensalCentavos: over.precoMensalCentavos ?? null,
  } });
}
async function criarChave(anuncianteId, escopos = ['gestao'], teto = 100000000) {
  const r = await criarChaveApi(anuncianteId, { nome: 'chave', escopos, tetoGastoDiarioCentavos: teto });
  assert.ok(r.ok, 'criar chave: ' + JSON.stringify(r));
  return r;
}

function reqGet(pathname, seg, headers = {}) {
  const h = { ...headers };
  if (seg) h.authorization = 'Bearer ' + seg;
  return new NextRequest('http://localhost' + pathname, { headers: h });
}
function reqPost(pathname, seg, body, idem, headers = {}) {
  const h = { 'content-type': 'application/json', ...headers };
  if (seg) h.authorization = 'Bearer ' + seg;
  if (idem) h['idempotency-key'] = idem;
  return new NextRequest('http://localhost' + pathname, { method: 'POST', headers: h, body: JSON.stringify(body) });
}
function reqPatch(pathname, seg, body, idem) {
  const h = { 'content-type': 'application/json' };
  if (seg) h.authorization = 'Bearer ' + seg;
  if (idem) h['idempotency-key'] = idem;
  return new NextRequest('http://localhost' + pathname, { method: 'PATCH', headers: h, body: JSON.stringify(body) });
}
async function corpoDe(resp) { return JSON.parse(await resp.text()); }
function mcp(body, seg, headers = {}) {
  const h = { 'content-type': 'application/json', ...headers };
  if (seg) h.authorization = 'Bearer ' + seg;
  return new NextRequest('http://localhost/mcp/anunciantes', { method: 'POST', headers: h, body: typeof body === 'string' ? body : JSON.stringify(body) });
}

// ───────────────────────────── Flags ─────────────────────────────

test('flags desligadas → 404 em REST, MCP e OpenAPI', async () => {
  const a = await novoAnunciante();
  const { segredo } = await criarChave(a.id);
  process.env.ADS_API_HABILITADA = 'false';
  assert.equal((await conta.GET(reqGet('/api/v1/anunciante/conta', segredo))).status, 404);
  assert.equal((await openapiRoute.GET()).status, 404);
  const r = await mcpRoute.POST(mcp({ jsonrpc: '2.0', id: 1, method: 'initialize' }, segredo));
  assert.equal(r.status, 404);

  // Sem a vitrine ligada, a API também fica 404 mesmo com ADS_API_HABILITADA.
  process.env.ADS_API_HABILITADA = 'true';
  process.env.ADS_HABILITADO = 'false';
  assert.equal((await conta.GET(reqGet('/api/v1/anunciante/conta', segredo))).status, 404);
});

// ───────────────────────────── Autenticação/escopo ─────────────────────────────

test('chave ausente/inválida → 401; revogada → 401; sem escopo de gestão → 403', async () => {
  const a = await novoAnunciante();
  const { segredo } = await criarChave(a.id, ['leitura']);

  assert.equal((await conta.GET(reqGet('/api/v1/anunciante/conta', null))).status, 401);
  assert.equal((await conta.GET(reqGet('/api/v1/anunciante/conta', 'Bearer-lixo'))).status, 401);
  assert.equal((await conta.GET(reqGet('/api/v1/anunciante/conta', PREFIXO_BASE + '00000000_' + '0'.repeat(32)))).status, 401);

  // Chave de leitura lê, mas não escreve (escopo).
  assert.equal((await conta.GET(reqGet('/api/v1/anunciante/conta', segredo))).status, 200);
  const cr = await criativosRoute.POST(reqPost('/api/v1/anunciante/criativos', segredo,
    { titulo: 'X', texto: 'Y', chamada: 'Ver ofertas', destinoTipo: 'site', destinoUrl: 'https://loja.com.br' }, 'k1'));
  assert.equal(cr.status, 403);
  assert.equal((await corpoDe(cr)).erro.codigo, 'sem_escopo');

  // Revogar → 401.
  const { segredo: seg2, chave } = await criarChave(a.id, ['leitura']);
  await revogarChave(a.id, chave.id);
  assert.equal((await conta.GET(reqGet('/api/v1/anunciante/conta', seg2))).status, 401);
});

test('o segredo só sai na criação e só o hash fica no banco', async () => {
  const a = await novoAnunciante();
  const { segredo, chave } = await criarChave(a.id, ['gestao'], 5000);
  assert.ok(segredo.startsWith(PREFIXO_BASE));
  const row = await prisma.anuncioChaveApi.findUnique({ where: { id: chave.id } });
  assert.notEqual(row.hash, segredo);
  assert.equal(row.hash, crypto.createHash('sha256').update(segredo).digest('hex'));
  // Nenhum campo do banco guarda o segredo em claro.
  assert.ok(!JSON.stringify(row).includes(segredo.split('_').pop()));
  // A listagem no painel (conta) não devolve segredo nem hash.
  const r = await conta.GET(reqGet('/api/v1/anunciante/conta', segredo));
  const texto = await r.clone().text();
  assert.ok(!texto.includes(segredo));
});

// ───────────────────────────── Sem PII ─────────────────────────────

test('nenhuma resposta devolve PII (CNPJ cheio, WhatsApp, e-mail, razão social)', async () => {
  const a = await novoAnunciante();
  const { segredo } = await criarChave(a.id, ['leitura']);
  const r = await conta.GET(reqGet('/api/v1/anunciante/conta', segredo));
  const body = await corpoDe(r);
  assert.equal(body.conta.cnpjMascarado.includes('*'), true);
  const texto = JSON.stringify(body);
  assert.ok(!texto.includes(a.cnpj), 'não vaza CNPJ');
  assert.ok(!texto.includes(a.whatsappResponsavel), 'não vaza WhatsApp');
  assert.ok(!texto.includes(a.emailContato), 'não vaza e-mail');
  assert.ok(!texto.includes(a.razaoSocial), 'não vaza razão social');
});

// ───────────────────────────── Limite de taxa ─────────────────────────────

test('limite de taxa por chave (leitura) → 429 ao estourar', async () => {
  process.env.ADS_API_LIMITE_LEITURA_MIN = '2';
  const a = await novoAnunciante();
  const { segredo } = await criarChave(a.id, ['leitura']);
  assert.equal((await conta.GET(reqGet('/api/v1/anunciante/conta', segredo))).status, 200);
  assert.equal((await conta.GET(reqGet('/api/v1/anunciante/conta', segredo))).status, 200);
  const r3 = await conta.GET(reqGet('/api/v1/anunciante/conta', segredo));
  assert.equal(r3.status, 429);
  assert.equal((await corpoDe(r3)).erro.codigo, 'limite_de_taxa');
});

// ───────────────────────────── Idempotência ─────────────────────────────

test('Idempotency-Key repete a resposta e não duplica campanha', async () => {
  const a = await novoAnunciante();
  const cri = await novoCriativo(a.id);
  const { segredo } = await criarChave(a.id, ['gestao']);
  const body = { criativoCodigo: cri.codigo, nome: 'Camp', tipo: 'CPC', posicoes: ['materiais'], lanceCentavos: 100, orcamentoDiarioCentavos: 1000 };
  const r1 = await campanhasRoute.POST(reqPost('/api/v1/anunciante/campanhas', segredo, body, 'idem-1'));
  const b1 = await corpoDe(r1);
  assert.equal(r1.status, 200);
  assert.ok(b1.campanha.codigo);
  // Mesma chave de idempotência → mesma resposta, sem criar outra campanha.
  const r2 = await campanhasRoute.POST(reqPost('/api/v1/anunciante/campanhas', segredo, body, 'idem-1'));
  const b2 = await corpoDe(r2);
  assert.deepEqual(b2, b1);
  assert.equal(await prisma.anuncioCampanha.count({ where: { anuncianteId: a.id } }), 1);
  // Escrita SEM Idempotency-Key → 422.
  const semKey = await campanhasRoute.POST(reqPost('/api/v1/anunciante/campanhas', segredo, body));
  assert.equal(semKey.status, 422);
  // Chave de idempotência diferente → cria outra.
  await campanhasRoute.POST(reqPost('/api/v1/anunciante/campanhas', segredo, body, 'idem-2'));
  assert.equal(await prisma.anuncioCampanha.count({ where: { anuncianteId: a.id } }), 2);
});

// ───────────────────────────── Teto / propor-e-confirmar ─────────────────────────────

test('ativar que passa do teto → confirmacao_necessaria e nada aplicado; aceitar aplica uma vez', async () => {
  const a = await novoAnunciante();
  const cri = await novoCriativo(a.id, { status: 'APROVADO' });
  // Teto R$ 5,00; campanha CPC com orçamento diário R$ 1.000 (muito acima).
  const camp = await novaCampanha(a.id, cri.id, { status: 'RASCUNHO', orcamentoDiarioCentavos: 100000, lanceCentavos: 100 });
  const { segredo } = await criarChave(a.id, ['gestao'], 500);

  const r = await campanhaCodigoRoute.PATCH(reqPatch('/api/v1/anunciante/campanhas/' + camp.codigo, segredo, { operacao: 'ativar' }, 'at-1'), { params: Promise.resolve({ codigo: camp.codigo }) });
  const body = await corpoDe(r);
  assert.equal(r.status, 200);
  assert.equal(body.confirmacaoNecessaria, true);
  assert.ok(body.proposta.id);
  assert.ok(body.painelUrl.includes('/anuncie/painel'));
  // Nada aplicado: campanha segue RASCUNHO e há 1 proposta PENDENTE.
  assert.equal((await prisma.anuncioCampanha.findUnique({ where: { id: camp.id } })).status, 'RASCUNHO');
  const prop = await prisma.anuncioProposta.findUnique({ where: { id: body.proposta.id } });
  assert.equal(prop.estado, 'PENDENTE');

  // Aceitar no painel aplica uma vez.
  const ac1 = await aceitarProposta(a.id, prop.id);
  assert.equal(ac1.ok, true);
  assert.equal(ac1.aplicado.ok, true);
  assert.equal((await prisma.anuncioCampanha.findUnique({ where: { id: camp.id } })).status, 'ATIVA');
  // Aceitar de novo não reaplica.
  const ac2 = await aceitarProposta(a.id, prop.id);
  assert.equal(ac2.ok, false);
});

test('ativar dentro do teto aplica direto (sem proposta)', async () => {
  const a = await novoAnunciante();
  const cri = await novoCriativo(a.id, { status: 'APROVADO' });
  const camp = await novaCampanha(a.id, cri.id, { status: 'RASCUNHO', orcamentoDiarioCentavos: 1000, lanceCentavos: 100 });
  const { segredo } = await criarChave(a.id, ['gestao'], 100000);
  const r = await campanhaCodigoRoute.PATCH(reqPatch('/api/v1/anunciante/campanhas/' + camp.codigo, segredo, { operacao: 'ativar' }, 'at-ok'), { params: Promise.resolve({ codigo: camp.codigo }) });
  const body = await corpoDe(r);
  assert.equal(body.campanha.status, 'ATIVA');
  assert.equal(await prisma.anuncioProposta.count({ where: { anuncianteId: a.id } }), 0);
});

// ───────────────────────────── Moderação igual ao painel ─────────────────────────────

test('criativo com termo proibido é REPROVADO via API e via MCP (igual ao painel)', async () => {
  const a = await novoAnunciante();
  const { segredo } = await criarChave(a.id, ['gestao']);
  const proibido = { titulo: 'Aposta garantida', texto: 'Faça aposta e ganhe', chamada: 'Ver ofertas', destinoTipo: 'site', destinoUrl: 'https://loja.com.br' };
  const r = await criativosRoute.POST(reqPost('/api/v1/anunciante/criativos', segredo, proibido, 'mod-1'));
  const body = await corpoDe(r);
  assert.equal(body.criativo.status, 'REPROVADO');
  assert.ok(body.criativo.motivo);

  const m = await mcpRoute.POST(mcp({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'criar_criativo', arguments: proibido } }, segredo));
  const mb = await corpoDe(m);
  assert.equal(mb.result.isError, false);
  assert.equal(mb.result.structuredContent.criativo.status, 'REPROVADO');
});

// ───────────────────────────── Recarga ─────────────────────────────

test('recarga respeita flags/disjuntor e não chama Asaas quando desligada', async () => {
  const a = await novoAnunciante();
  const { segredo } = await criarChave(a.id, ['gestao']);
  // Cobrança desligada (padrão): não emite, não chama Asaas.
  const r = await recargasRoute.POST(reqPost('/api/v1/anunciante/recargas', segredo, { valorCentavos: 10000 }, 'rec-1'));
  assert.equal(r.status, 503);
  assert.equal(fetchCalls.length, 0, 'não chama Asaas com cobrança desligada');

  // Ligada: cria a cobrança (Asaas simulado) e devolve o link; idempotência repete a resposta sem duplicar.
  process.env.ADS_COBRANCA_HABILITADA = 'true';
  const r2 = await recargasRoute.POST(reqPost('/api/v1/anunciante/recargas', segredo, { valorCentavos: 10000 }, 'rec-2'));
  const b2 = await corpoDe(r2);
  assert.equal(r2.status, 200);
  assert.ok(b2.recarga.link.includes('asaas.com'));
  const r3 = await recargasRoute.POST(reqPost('/api/v1/anunciante/recargas', segredo, { valorCentavos: 10000 }, 'rec-2'));
  assert.deepEqual(await corpoDe(r3), b2);
  assert.equal(await prisma.anuncioRecarga.count({ where: { anuncianteId: a.id } }), 1);
});

// ───────────────────────────── MCP ─────────────────────────────

test('MCP: GET → 405; initialize sem auth; tools/list com todas as ferramentas e schema estrito', async () => {
  const a = await novoAnunciante();
  const { segredo } = await criarChave(a.id, ['gestao']);

  assert.equal((await mcpRoute.GET()).status, 405);

  const ini = await corpoDe(await mcpRoute.POST(mcp({ jsonrpc: '2.0', id: 1, method: 'initialize' })));
  assert.equal(ini.result.serverInfo.name, 'pedreirosbr-anuncios');
  assert.ok(ini.result.protocolVersion);
  assert.ok(ini.result.capabilities.tools);

  const lista = await corpoDe(await mcpRoute.POST(mcp({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, segredo)));
  const nomes = lista.result.tools.map((t) => t.name).sort();
  assert.deepEqual(nomes, ['alterar_campanha', 'criar_campanha', 'criar_criativo', 'criar_recarga', 'estimar_alcance', 'listar_campanhas', 'listar_criativos', 'relatorio', 'ver_conta', 'ver_inventario', 'ver_proposta'].sort());
  for (const t of lista.result.tools) {
    assert.equal(t.inputSchema.type, 'object');
    assert.equal(t.inputSchema.additionalProperties, false);
    assert.ok(typeof t.description === 'string' && t.description.length > 0);
  }
});

test('MCP: tools/call feliz e com erro; método desconhecido -32601; JSON inválido -32700; sem auth', async () => {
  const a = await novoAnunciante();
  const { segredo } = await criarChave(a.id, ['gestao']);

  // Feliz: ver_conta.
  const ok = await corpoDe(await mcpRoute.POST(mcp({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ver_conta', arguments: {} } }, segredo)));
  assert.equal(ok.result.isError, false);
  assert.ok(ok.result.structuredContent.conta.cnpjMascarado.includes('*'));
  assert.ok(!JSON.stringify(ok).includes(a.cnpj));

  // Erro de ferramenta: campanha inexistente → isError true, código estável.
  const err = await corpoDe(await mcpRoute.POST(mcp({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'alterar_campanha', arguments: { codigo: 'nao-existe', operacao: 'pausar' } } }, segredo)));
  assert.equal(err.result.isError, true);
  assert.equal(err.result.structuredContent.erro.codigo, 'nao_encontrado');

  // Ferramenta inexistente também é erro-resultado.
  const semF = await corpoDe(await mcpRoute.POST(mcp({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'inexistente', arguments: {} } }, segredo)));
  assert.equal(semF.result.isError, true);

  // Método desconhecido → -32601.
  const m601 = await corpoDe(await mcpRoute.POST(mcp({ jsonrpc: '2.0', id: 4, method: 'nao/existe' }, segredo)));
  assert.equal(m601.error.code, -32601);

  // JSON inválido → -32700.
  const m700 = await corpoDe(await mcpRoute.POST(mcp('{isso nao e json', segredo)));
  assert.equal(m700.error.code, -32700);

  // Sem auth em tools/list → erro JSON-RPC.
  const semAuth = await corpoDe(await mcpRoute.POST(mcp({ jsonrpc: '2.0', id: 5, method: 'tools/list' })));
  assert.ok(semAuth.error);
  assert.ok(/chave de api/i.test(semAuth.error.message));

  // notifications/initialized → 202 sem corpo.
  assert.equal((await mcpRoute.POST(mcp({ jsonrpc: '2.0', method: 'notifications/initialized' }, segredo))).status, 202);
});

test('MCP: teto também vale (ativar acima do teto → confirmacao_necessaria no resultado)', async () => {
  const a = await novoAnunciante();
  const cri = await novoCriativo(a.id, { status: 'APROVADO' });
  const camp = await novaCampanha(a.id, cri.id, { status: 'RASCUNHO', orcamentoDiarioCentavos: 100000 });
  const { segredo } = await criarChave(a.id, ['gestao'], 500);
  const r = await corpoDe(await mcpRoute.POST(mcp({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'alterar_campanha', arguments: { codigo: camp.codigo, operacao: 'ativar' } } }, segredo)));
  assert.equal(r.result.isError, false);
  assert.equal(r.result.structuredContent.confirmacaoNecessaria, true);
  assert.equal((await prisma.anuncioCampanha.findUnique({ where: { id: camp.id } })).status, 'RASCUNHO');
});

// ───────────────────────────── OpenAPI ─────────────────────────────

test('OpenAPI 3.1 válido com os caminhos esperados', async () => {
  const r = await openapiRoute.GET();
  assert.equal(r.status, 200);
  const doc = await corpoDe(r);
  assert.equal(doc.openapi, '3.1.0');
  assert.ok(doc.info && doc.info.title);
  assert.ok(doc.components.securitySchemes.bearerAuth);
  for (const p of ['/api/v1/anunciante/conta', '/api/v1/anunciante/inventario', '/api/v1/anunciante/estimativa',
    '/api/v1/anunciante/criativos', '/api/v1/anunciante/criativos/{codigo}', '/api/v1/anunciante/campanhas',
    '/api/v1/anunciante/campanhas/{codigo}', '/api/v1/anunciante/relatorios', '/api/v1/anunciante/recargas',
    '/api/v1/anunciante/propostas/{id}']) {
    assert.ok(doc.paths[p], 'falta caminho ' + p);
  }
  // Nenhuma rota de segredo/criação de chave exposta no OpenAPI público.
  assert.ok(!JSON.stringify(doc).includes('segredo'));
});

// ───────────────────────────── Inventário e estimativa ─────────────────────────────

test('inventário traz preços do config e vagas; estimativa avisa sem garantia', async () => {
  const a = await novoAnunciante();
  const { segredo } = await criarChave(a.id, ['leitura']);
  const inv = await corpoDe(await inventario.GET(reqGet('/api/v1/anunciante/inventario?cidade=osasco-sp', segredo)));
  assert.ok(Array.isArray(inv.posicoes));
  assert.ok(inv.precos.patrocinioCategoriaCentavos > 0);
  assert.ok(inv.vagasPatrocinioLocal);
  const est = await corpoDe(await estimativa.GET(reqGet('/api/v1/anunciante/estimativa?posicao=materiais', segredo)));
  assert.ok(/sem garantia/i.test(est.aviso));
});
