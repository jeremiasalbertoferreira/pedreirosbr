/* eslint-disable @typescript-eslint/no-require-imports -- Harness CJS instala transpiler antes de carregar os módulos TS/TSX. */
// Fase 20 — vitrine de anúncios autoatendida. Rede SEMPRE simulada (Asaas/Meta). Banco descartável local.
// Cobre as invariantes: flags, CNPJ, moderação, segmentação, prioridade, rodízio/teto, leilão, clique/fraude,
// saldo não negativo, SEM_SALDO, orçamento diário, webhook de recarga (vínculo exato/idempotente/revisão),
// disjuntor/flags da recarga, patrocínio (ativação/renovação), rótulo "Patrocinado"/rel, sem PII, isolamento
// do módulo e sessão/CSRF do painel do anunciante.
const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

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
const ROOT = path.join(__dirname, '..');

const { NextRequest } = require('next/server');
const { prisma } = require('../src/lib/db.ts');
const asaas = require('../src/app/api/asaas/webhook/route.ts');
const servirRoute = require('../src/app/api/anuncios/servir/route.ts');
const impressaoRoute = require('../src/app/api/anuncios/impressao/route.ts');
const { escolherPeca } = require('../src/lib/anuncios/servir.ts');
const { assinarToken } = require('../src/lib/anuncios/tokens.ts');
const { avaliarCriativo } = require('../src/lib/anuncios/politica.ts');
const { cnpjAnuncianteValido, normalizarCnpjAnuncio } = require('../src/lib/anuncios/documento.ts');
const { cadastrarAnunciante } = require('../src/lib/anuncios/anunciante.ts');
const { criarCampanha, ativarCampanha } = require('../src/lib/anuncios/campanhas.ts');
const { aplicarLancamento, saldoReal, debitarClique } = require('../src/lib/anuncios/saldo.ts');
const { registrarClique, registrarImpressao } = require('../src/lib/anuncios/medicao.ts');
const { definirDisjuntor } = require('../src/lib/disjuntor.ts');
const { criarRecarga } = require('../src/lib/anuncios/recarga.ts');
const { renovarPatrociniosDevidos } = require('../src/lib/anuncios/worker.ts');
const { consumirLoginAnunciante, sessaoAnunciante, criarTokenLoginAnunciante } = require('../src/lib/anuncios/sessao.ts');
const { PecaAnuncio } = require('../src/components/PecaAnuncio.tsx');

const SEGREDO = 'test-ads-secret';
let calls, paySeq;

async function limpar() {
  await prisma.webhookReceipt.deleteMany();
  await prisma.outboundMessage.deleteMany();
  await prisma.notaFiscal.deleteMany();
  await prisma.anuncioEvento.deleteMany();
  await prisma.anuncioMetricaDia.deleteMany();
  await prisma.anuncioLancamento.deleteMany();
  await prisma.anuncioRecarga.deleteMany();
  await prisma.anuncioCampanha.deleteMany();
  await prisma.anuncioCriativo.deleteMany();
  await prisma.anuncianteSessao.deleteMany();
  await prisma.verificationRequest.deleteMany();
  await prisma.anunciante.deleteMany();
  // Limpa também ExtraCompra/LeadDelivery: ambos têm paymentId; em teste os paymentId simulados (pay_1…)
  // se repetem entre suítes e colidiriam com a correlação do webhook de recarga por paymentId.
  await prisma.extraCompra.deleteMany();
  await prisma.leadDelivery.deleteMany();
  await prisma.lead.deleteMany();
}

beforeEach(async () => {
  await limpar();
  Object.assign(process.env, {
    ASAAS_ENV: 'sandbox', ASAAS_API_KEY: 'test-key', ASAAS_BILLING_ENABLED: 'true', ASAAS_WEBHOOK_TOKEN: 'test-webhook-token',
    ADS_HABILITADO: 'true', ADS_COBRANCA_HABILITADA: 'true', ADS_SEGREDO: SEGREDO,
  });
  for (const k of ['COBRANCA_DISJUNTOR_PAUSADA', 'ADS_CLIQUES_COBRADOS_MAX_VISITANTE_DIA', 'ADS_PATROCINIO_LOCAL_MAX',
    'ADS_CONSULTA_CNPJ', 'OWNER_ALERT_WHATSAPP', 'RETENCAO_PSEUDONIMO_SEGREDO']) delete process.env[k];
  calls = []; paySeq = 0;
  global.fetch = async (url, init) => {
    const u = new URL(url);
    calls.push({ path: u.pathname, method: init.method, body: init.body ? JSON.parse(init.body) : null });
    assert.equal(u.hostname, 'api-sandbox.asaas.com');
    if (u.pathname === '/v3/customers' && init.method === 'GET') return json({ data: [], hasMore: false });
    if (u.pathname === '/v3/customers' && init.method === 'POST') return json({ id: 'cus_test' });
    if (u.pathname === '/v3/payments' && init.method === 'POST') { paySeq++; return json({ id: 'pay_' + paySeq, invoiceUrl: 'https://sandbox.asaas.com/i/pay_' + paySeq }); }
    if (/^\/v3\/payments\/[^/]+$/.test(u.pathname) && init.method === 'GET') return json({ id: u.pathname.split('/').pop(), invoiceUrl: 'https://sandbox.asaas.com/i/x' });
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
    customerIdAsaas: over.customerIdAsaas,
  } });
}
async function creditar(anuncianteId, centavos) {
  return aplicarLancamento({ anuncianteId, tipo: 'CREDITO_RECARGA', valorCentavos: centavos, referencia: 'seed:' + anuncianteId + ':' + Math.random() });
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
    status: over.status || 'ATIVA', posicoes: over.posicoes || ['materiais'], geoTipo: over.geoTipo || 'BRASIL',
    uf: over.uf ?? null, cidadeSlug: over.cidadeSlug ?? null, raioKm: over.raioKm ?? null,
    servicos: over.servicos || [], portes: over.portes || [],
    lanceCentavos: over.lanceCentavos ?? null, orcamentoDiarioCentavos: over.orcamentoDiarioCentavos ?? null,
    precoMensalCentavos: over.precoMensalCentavos ?? null, periodoInicio: over.periodoInicio ?? null, periodoFim: over.periodoFim ?? null,
  } });
}
function reqComUa(ua = 'Mozilla/5.0 (iPhone)', ip = '200.1.2.3') {
  return new Request('http://localhost/a/c/x', { headers: { 'user-agent': ua, 'x-forwarded-for': ip } });
}
function tokenClique(campanhaId, v = 50, over = {}) {
  return assinarToken({ c: campanhaId, p: 'materiais', cid: '', s: '', v, t: 'clk', exp: Date.now() + 600000, ...over }, SEGREDO);
}
function asaasAvulsa(event, id, payment, date = '2026-12-16 12:00:00') {
  const body = { id, event, dateCreated: date, payment };
  return asaas.POST(new NextRequest('http://localhost/api/asaas/webhook', { method: 'POST', headers: { 'asaas-access-token': 'test-webhook-token' }, body: JSON.stringify(body) }));
}
function servir(params) {
  const q = new URLSearchParams(params).toString();
  return servirRoute.GET(new NextRequest('http://localhost/api/anuncios/servir?' + q));
}

// ===========================================================================
// 1. Flags
// ===========================================================================
test('ADS_HABILITADO desligado: servidor não entrega peça (204)', async () => {
  delete process.env.ADS_HABILITADO;
  const a = await novoAnunciante(); await creditar(a.id, 10000);
  const c = await novoCriativo(a.id); await novaCampanha(a.id, c.id, { lanceCentavos: 100, orcamentoDiarioCentavos: 1000 });
  const r = await servir({ posicao: 'materiais' });
  assert.equal(r.status, 204);
});
test('sem ADS_SEGREDO nem RETENCAO_PSEUDONIMO_SEGREDO: não serve', async () => {
  delete process.env.ADS_SEGREDO;
  const a = await novoAnunciante(); await creditar(a.id, 10000);
  const c = await novoCriativo(a.id); await novaCampanha(a.id, c.id, { lanceCentavos: 100, orcamentoDiarioCentavos: 1000 });
  assert.equal((await servir({ posicao: 'materiais' })).status, 204);
});
test('ADS_COBRANCA_HABILITADA desligada: nenhuma recarga é emitida', async () => {
  delete process.env.ADS_COBRANCA_HABILITADA;
  const a = await novoAnunciante();
  const r = await criarRecarga(a.id, 10000);
  assert.equal(r.ok, false);
  assert.equal(r.erro, 'cobranca_desabilitada');
  assert.equal(await prisma.anuncioRecarga.count(), 0);
});

// ===========================================================================
// 2. CNPJ (numérico e alfanumérico) + categoria proibida
// ===========================================================================
test('CNPJ numérico válido/inválido e repetição', () => {
  assert.equal(cnpjAnuncianteValido('11222333000181'), true);
  assert.equal(cnpjAnuncianteValido('11222333000180'), false);
  assert.equal(cnpjAnuncianteValido('00000000000000'), false);
  assert.equal(normalizarCnpjAnuncio('11.222.333/0001-81'), '11222333000181');
});
test('CNPJ alfanumérico válido/inválido (DV por ASCII-48)', () => {
  // Constrói um CNPJ alfanumérico válido pelo algoritmo da Receita e confere.
  const base = '12ABC34501DE';
  const pesos1 = [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
  const pesos2 = [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
  const val = (c) => c.charCodeAt(0) - 48;
  const dv = (s, p) => { const r = p.reduce((a, w, i) => a + val(s[i]) * w, 0) % 11; return r < 2 ? 0 : 11 - r; };
  const d1 = dv(base, pesos1); const completo13 = base + d1; const d2 = dv(completo13, pesos2);
  const cnpj = base + d1 + d2;
  assert.equal(cnpjAnuncianteValido(cnpj), true);
  assert.equal(cnpjAnuncianteValido(base + d1 + ((d2 + 1) % 10)), false);
  assert.equal(cnpjAnuncianteValido('12ABC34501DEZZ'), false); // DV não numérico
});
test('cadastro recusa categoria proibida/fora da lista', async () => {
  const r = await cadastrarAnunciante({ cnpj: '11222333000181', razaoSocial: 'X', nomeExibicao: 'X', emailContato: 'x@ex.com', whatsappResponsavel: '11999990001', categoria: 'apostas', aceiteTermos: true });
  assert.equal(r.ok, false);
  assert.equal(r.erro, 'categoria_invalida');
});

// ===========================================================================
// 3. Moderação (política)
// ===========================================================================
test('política: cada regra', () => {
  const base = { titulo: 'Loja de material', texto: 'Cimento, areia e brita com entrega.', chamada: 'Ver ofertas', destinoTipo: 'site', destinoUrl: 'https://loja.com.br', categoria: 'materiais-construcao', nomeExibicao: 'Minha Loja' };
  assert.equal(avaliarCriativo(base).status, 'APROVADO');
  assert.equal(avaliarCriativo({ ...base, temLogoNovo: true }).status, 'EM_ANALISE');
  assert.equal(avaliarCriativo({ ...base, destinoTipo: 'whatsapp', destinoUrl: 'https://wa.me/5511999999999' }).status, 'APROVADO');
  assert.equal(avaliarCriativo({ ...base, categoria: 'apostas' }).status, 'REPROVADO');
  assert.equal(avaliarCriativo({ ...base, texto: 'Ligue 11 99999-9999 agora' }).status, 'REPROVADO');
  assert.equal(avaliarCriativo({ ...base, texto: 'fale em loja@ex.com' }).status, 'REPROVADO');
  assert.equal(avaliarCriativo({ ...base, texto: 'acesse loja.com.br' }).status, 'REPROVADO');
  assert.equal(avaliarCriativo({ ...base, texto: 'somos o melhor do Brasil' }).status, 'REPROVADO');
  assert.equal(avaliarCriativo({ ...base, texto: 'COMPRE TUDO AGORA MESMO BARATO JA' }).status, 'REPROVADO');
  assert.equal(avaliarCriativo({ ...base, texto: 'melhor que o getninjas' }).status, 'REPROVADO');
  assert.equal(avaliarCriativo({ ...base, destinoUrl: 'https://bit.ly/abc' }).status, 'REPROVADO');
  assert.equal(avaliarCriativo({ ...base, destinoUrl: 'http://loja.com.br' }).status, 'REPROVADO'); // não https
  assert.equal(avaliarCriativo({ ...base, destinoTipo: 'whatsapp', destinoUrl: 'https://wa.me/11999999999' }).status, 'REPROVADO'); // sem 55
  assert.equal(avaliarCriativo({ ...base, titulo: 'x'.repeat(41) }).status, 'REPROVADO');
});

// ===========================================================================
// 4. Criativo não aprovado nunca serve
// ===========================================================================
for (const st of ['EM_ANALISE', 'REPROVADO']) {
  test(`criativo ${st} nunca é servido`, async () => {
    const a = await novoAnunciante(); await creditar(a.id, 10000);
    const c = await novoCriativo(a.id, { status: st });
    await novaCampanha(a.id, c.id, { lanceCentavos: 100, orcamentoDiarioCentavos: 1000 });
    assert.equal(await escolherPeca({ posicao: 'materiais', cidade: null, servico: null, porte: null }), null);
  });
}

// ===========================================================================
// 5. Segmentação
// ===========================================================================
test('segmentação: Brasil, UF, cidade, raio, serviço, porte', async () => {
  const a = await novoAnunciante(); await creditar(a.id, 100000);
  const c = await novoCriativo(a.id);
  const mk = (over) => novaCampanha(a.id, c.id, { lanceCentavos: 100, orcamentoDiarioCentavos: 100000, ...over });
  const pedir = (ctx) => escolherPeca({ posicao: 'materiais', cidade: null, servico: null, porte: null, ...ctx });

  const brasil = await mk({});
  assert.ok(await pedir({ cidade: 'sao-paulo-sp' }));
  await prisma.anuncioCampanha.update({ where: { id: brasil.id }, data: { status: 'ENCERRADA' } });

  const uf = await mk({ geoTipo: 'UF', uf: 'SP' });
  assert.ok(await pedir({ cidade: 'sao-paulo-sp' }));
  assert.equal(await pedir({ cidade: 'rio-de-janeiro-rj' }), null);
  await prisma.anuncioCampanha.update({ where: { id: uf.id }, data: { status: 'ENCERRADA' } });

  const cid = await mk({ geoTipo: 'CIDADE', cidadeSlug: 'sao-paulo-sp' });
  assert.ok(await pedir({ cidade: 'sao-paulo-sp' }));
  assert.equal(await pedir({ cidade: 'guarulhos-sp' }), null);
  await prisma.anuncioCampanha.update({ where: { id: cid.id }, data: { status: 'ENCERRADA' } });

  const raio = await mk({ geoTipo: 'RAIO', cidadeSlug: 'sao-paulo-sp', raioKm: 30 });
  assert.ok(await pedir({ cidade: 'guarulhos-sp' })); // ~17 km
  assert.equal(await pedir({ cidade: 'rio-de-janeiro-rj' }), null); // ~360 km
  await prisma.anuncioCampanha.update({ where: { id: raio.id }, data: { status: 'ENCERRADA' } });

  const serv = await mk({ servicos: ['reboco'] });
  assert.ok(await pedir({ cidade: 'sao-paulo-sp', servico: 'reboco' }));
  assert.equal(await pedir({ cidade: 'sao-paulo-sp', servico: 'pintura' }), null);
  await prisma.anuncioCampanha.update({ where: { id: serv.id }, data: { status: 'ENCERRADA' } });

  await mk({ portes: ['grande'] });
  assert.ok(await pedir({ cidade: 'sao-paulo-sp', porte: 'grande' }));
  assert.equal(await pedir({ cidade: 'sao-paulo-sp', porte: 'pequeno' }), null);
});

// ===========================================================================
// 6. Prioridade categoria > local > CPC
// ===========================================================================
test('prioridade: categoria > local > CPC', async () => {
  const a = await novoAnunciante(); await creditar(a.id, 100000);
  const c = await novoCriativo(a.id);
  await novaCampanha(a.id, c.id, { tipo: 'CPC', posicoes: ['servico'], servicos: ['reboco'], lanceCentavos: 500, orcamentoDiarioCentavos: 100000 });
  await novaCampanha(a.id, c.id, { tipo: 'PATROCINIO_CATEGORIA', posicoes: ['servico'], servicos: ['reboco'] });
  const peca = await escolherPeca({ posicao: 'servico', cidade: null, servico: 'reboco', porte: null });
  assert.ok(peca);
  assert.equal(peca.precoCliqueCentavos, 0); // patrocínio não cobra por clique → venceu o CPC

  const a2 = await novoAnunciante(); await creditar(a2.id, 100000);
  const c2 = await novoCriativo(a2.id);
  await novaCampanha(a2.id, c2.id, { tipo: 'CPC', posicoes: ['materiais'], cidadeSlug: 'sao-paulo-sp', geoTipo: 'CIDADE', lanceCentavos: 500, orcamentoDiarioCentavos: 100000 });
  await novaCampanha(a2.id, c2.id, { tipo: 'PATROCINIO_LOCAL', posicoes: ['materiais'], geoTipo: 'CIDADE', cidadeSlug: 'sao-paulo-sp' });
  const peca2 = await escolherPeca({ posicao: 'materiais', cidade: 'sao-paulo-sp', servico: null, porte: null });
  assert.equal(peca2.precoCliqueCentavos, 0); // local venceu o CPC
});

// ===========================================================================
// 7. Patrocínio local: teto de 3 + rodízio
// ===========================================================================
test('teto de 3 patrocinadores por cidade', async () => {
  for (let i = 0; i < 4; i++) {
    const a = await novoAnunciante(); await creditar(a.id, 100000);
    const c = await novoCriativo(a.id);
    const r = await criarCampanha(a.id, { criativoId: c.id, nome: 'P' + i, tipo: 'PATROCINIO_LOCAL', posicoes: ['cidade'], cidadeSlug: 'osasco-sp' });
    const at = await ativarCampanha(a.id, r.campanhaId);
    if (i < 3) assert.equal(at.ok, true, 'o ' + i + 'º deveria ativar');
    else { assert.equal(at.ok, false); assert.equal(at.erro, 'cidade_cheia'); }
  }
});
test('rodízio uniforme entre patrocinadores locais', async () => {
  const ids = [];
  for (let i = 0; i < 2; i++) {
    const a = await novoAnunciante({ nome: 'Loja R' + i }); const c = await novoCriativo(a.id);
    const camp = await novaCampanha(a.id, c.id, { tipo: 'PATROCINIO_LOCAL', posicoes: ['cidade'], geoTipo: 'CIDADE', cidadeSlug: 'osasco-sp' });
    ids.push(camp.id);
  }
  const vistos = new Set();
  for (let i = 0; i < 6; i++) {
    const p = await escolherPeca({ posicao: 'cidade', cidade: 'osasco-sp', servico: null, porte: null });
    vistos.add(p.campanhaId);
    // registra uma impressão para o rodízio (menos servido primeiro) avançar
    await prisma.anuncioEvento.create({ data: { tipo: 'impressao', campanhaId: p.campanhaId, posicao: 'cidade', cidadeSlug: 'osasco-sp' } });
  }
  assert.equal(vistos.size, 2, 'os dois patrocinadores devem ter sido servidos no rodízio');
});

// ===========================================================================
// 8. Leilão de segundo preço
// ===========================================================================
test('leilão: segundo preço, preço ≤ lance e ≥ mínimo', async () => {
  const a = await novoAnunciante(); await creditar(a.id, 100000);
  const c = await novoCriativo(a.id);
  await novaCampanha(a.id, c.id, { tipo: 'CPC', lanceCentavos: 100, orcamentoDiarioCentavos: 100000 });
  await novaCampanha(a.id, c.id, { tipo: 'CPC', lanceCentavos: 60, orcamentoDiarioCentavos: 100000 });
  const p = await escolherPeca({ posicao: 'materiais', cidade: null, servico: null, porte: null });
  assert.ok(p.precoCliqueCentavos <= 100 && p.precoCliqueCentavos >= 50);
  assert.equal(p.precoCliqueCentavos, 61); // ceil(0.6/0.01)+1

  // Único anunciante → preço = mínimo.
  await prisma.anuncioCampanha.deleteMany();
  await novaCampanha(a.id, c.id, { tipo: 'CPC', lanceCentavos: 200, orcamentoDiarioCentavos: 100000 });
  const p2 = await escolherPeca({ posicao: 'materiais', cidade: null, servico: null, porte: null });
  assert.equal(p2.precoCliqueCentavos, 50);
});

// ===========================================================================
// 9. Clique / antifraude
// ===========================================================================
test('clique cobra uma vez; repetição 24h, robô e token vencido/adulterado não cobram', async () => {
  const a = await novoAnunciante(); await creditar(a.id, 10000);
  const c = await novoCriativo(a.id);
  const camp = await novaCampanha(a.id, c.id, { tipo: 'CPC', lanceCentavos: 100, orcamentoDiarioCentavos: 100000 });

  // cobra uma vez
  const r1 = await registrarClique(tokenClique(camp.id, 50), reqComUa());
  assert.equal(r1.cobrado, true);
  assert.equal(await saldoReal(a.id), 10000 - 50);
  // mesmo token: dedup, não cobra
  const r1b = await registrarClique(tokenClique(camp.id, 50), reqComUa()); // token novo? não — mesmo visitante
  // repetição do mesmo visitante/campanha em 24h: não cobra
  assert.equal(r1b.cobrado, false);
  assert.equal(await saldoReal(a.id), 9950);
  // robô: não cobra
  const r2 = await registrarClique(tokenClique(camp.id, 50), reqComUa('Googlebot/2.1', '9.9.9.9'));
  assert.equal(r2.cobrado, false);
  // token vencido
  const venc = assinarToken({ c: camp.id, p: 'materiais', cid: '', s: '', v: 50, t: 'clk', exp: Date.now() - 1000 }, SEGREDO);
  const r3 = await registrarClique(venc, reqComUa('Mozilla/5.0', '5.5.5.5'));
  assert.equal(r3.destino, null);
  assert.equal(r3.cobrado, false);
  // adulterado
  const adult = tokenClique(camp.id, 50) + 'x';
  assert.equal((await registrarClique(adult, reqComUa('Mozilla/5.0', '6.6.6.6'))).destino, null);
});
test('teto diário de cliques cobrados por visitante', async () => {
  process.env.ADS_CLIQUES_COBRADOS_MAX_VISITANTE_DIA = '1';
  const a = await novoAnunciante(); await creditar(a.id, 10000);
  const c = await novoCriativo(a.id);
  const c1 = await novaCampanha(a.id, c.id, { tipo: 'CPC', lanceCentavos: 100, orcamentoDiarioCentavos: 100000 });
  const c2 = await novaCampanha(a.id, c.id, { tipo: 'CPC', lanceCentavos: 100, orcamentoDiarioCentavos: 100000 });
  assert.equal((await registrarClique(tokenClique(c1.id, 50), reqComUa('Mozilla/5.0', '7.7.7.7'))).cobrado, true);
  assert.equal((await registrarClique(tokenClique(c2.id, 50), reqComUa('Mozilla/5.0', '7.7.7.7'))).cobrado, false);
});

// ===========================================================================
// 10. Saldo nunca negativo / SEM_SALDO / orçamento diário
// ===========================================================================
test('saldo nunca negativo sob cliques concorrentes', async () => {
  const a = await novoAnunciante(); await creditar(a.id, 120); // só 2 débitos de 50
  const res = await Promise.all([1, 2, 3, 4].map((i) => debitarClique(a.id, 50, 'clk-' + i)));
  const oks = res.filter((r) => r.ok).length;
  assert.equal(oks, 2);
  assert.equal(await saldoReal(a.id), 20);
  assert.ok((await saldoReal(a.id)) >= 0);
});
test('campanha sem saldo não é servida; cai para SEM_SALDO ao esgotar', async () => {
  const a = await novoAnunciante(); await creditar(a.id, 50);
  const c = await novoCriativo(a.id);
  await novaCampanha(a.id, c.id, { tipo: 'CPC', lanceCentavos: 100, orcamentoDiarioCentavos: 100000 });
  // saldo 50 < lance 100 → não serve
  assert.equal(await escolherPeca({ posicao: 'materiais', cidade: null, servico: null, porte: null }), null);
});
test('orçamento diário esgotado não serve', async () => {
  const a = await novoAnunciante(); await creditar(a.id, 100000);
  const c = await novoCriativo(a.id);
  const camp = await novaCampanha(a.id, c.id, { tipo: 'CPC', lanceCentavos: 100, orcamentoDiarioCentavos: 100 });
  // registra gasto cobrado de hoje = 100 (atinge o teto)
  await prisma.anuncioEvento.create({ data: { tipo: 'clique', campanhaId: camp.id, posicao: 'materiais', custoCentavos: 100, cobrado: true } });
  assert.equal(await escolherPeca({ posicao: 'materiais', cidade: null, servico: null, porte: null }), null);
});

// ===========================================================================
// 11. Webhook de recarga
// ===========================================================================
async function recargaEmitida(valor = 10000) {
  const a = await novoAnunciante();
  const r = await criarRecarga(a.id, valor);
  assert.equal(r.ok, true, 'recarga deveria emitir');
  const recarga = await prisma.anuncioRecarga.findUnique({ where: { id: r.recargaId } });
  return { a, recarga };
}
test('recarga com vínculo exato credita UMA vez (idempotente) e gera NFS-e', async () => {
  const { a, recarga } = await recargaEmitida(10000);
  const pay = { id: recarga.paymentId, customer: 'cus_test', value: 100, externalReference: 'anuncio:' + recarga.id };
  const r1 = await asaasAvulsa('PAYMENT_CONFIRMED', 'ev1', pay);
  assert.equal(r1.status, 200);
  assert.equal(await saldoReal(a.id), 10000);
  assert.equal((await prisma.anuncioRecarga.findUnique({ where: { id: recarga.id } })).estado, 'PAGA');
  assert.equal(await prisma.notaFiscal.count({ where: { origem: 'RECARGA_ANUNCIO', anuncianteId: a.id } }), 1);
  // Reentrega idempotente (mesmo eventId e novo eventId não duplicam o crédito).
  await asaasAvulsa('PAYMENT_CONFIRMED', 'ev1', pay);
  await asaasAvulsa('PAYMENT_RECEIVED', 'ev2', pay);
  assert.equal(await saldoReal(a.id), 10000);
});
test('divergência de valor/cliente/ref/ambiente → REVISAO sem crédito', async () => {
  for (const [nome, over] of [
    ['valor', { value: 999 }], ['cliente', { customer: 'cus_outro' }], ['ref', { externalReference: 'anuncio:xyz' }],
  ]) {
    await limpar();
    const { a, recarga } = await recargaEmitida(10000);
    const pay = { id: recarga.paymentId, customer: 'cus_test', value: 100, externalReference: 'anuncio:' + recarga.id, ...over };
    const r = await asaasAvulsa('PAYMENT_CONFIRMED', 'evdiv-' + nome, pay);
    assert.equal(r.status, 200, nome);
    assert.equal(await saldoReal(a.id), 0, 'sem crédito em ' + nome);
    assert.equal((await prisma.anuncioRecarga.findUnique({ where: { id: recarga.id } })).estado, 'REVISAO', nome);
  }
});
test('ambiente divergente (production) não credita', async () => {
  const { a, recarga } = await recargaEmitida(10000);
  process.env.ASAAS_ENV = 'production';
  const pay = { id: recarga.paymentId, customer: 'cus_test', value: 100, externalReference: 'anuncio:' + recarga.id };
  await asaasAvulsa('PAYMENT_CONFIRMED', 'evamb', pay);
  assert.equal(await saldoReal(a.id), 0);
});
test('cobrança de outro sistema (sem recarga) é ignorada com 200', async () => {
  const r = await asaasAvulsa('PAYMENT_CONFIRMED', 'evout', { id: 'pay_desconhecido', customer: 'cus_x', value: 50, externalReference: 'outro:123' });
  assert.equal(r.status, 200);
});

// ===========================================================================
// 12. Recarga: disjuntor e nunca repetir POST após timeout
// ===========================================================================
test('disjuntor pausado não emite recarga', async () => {
  process.env.COBRANCA_DISJUNTOR_PAUSADA = 'true';
  const a = await novoAnunciante();
  const r = await criarRecarga(a.id, 10000);
  assert.equal(r.ok, false);
  const paymentsPost = calls.filter((c) => c.path === '/v3/payments' && c.method === 'POST');
  assert.equal(paymentsPost.length, 0);
});
test('timeout no POST da recarga → REVISAO e nova emissão bloqueada', async () => {
  const a = await novoAnunciante();
  global.fetch = async (url, init) => {
    const u = new URL(url);
    if (u.pathname === '/v3/customers' && init.method === 'GET') return json({ data: [], hasMore: false });
    if (u.pathname === '/v3/customers' && init.method === 'POST') return json({ id: 'cus_test' });
    if (u.pathname === '/v3/payments' && init.method === 'POST') throw new Error('timeout');
    throw new Error('inesperado');
  };
  const r = await criarRecarga(a.id, 10000);
  assert.equal(r.ok, false);
  const recarga = await prisma.anuncioRecarga.findFirst({ where: { anuncianteId: a.id } });
  assert.equal(recarga.estado, 'REVISAO');
  const { gerarRecargaAnuncio } = require('../src/lib/asaas.ts');
  const r2 = await gerarRecargaAnuncio(recarga.id);
  assert.equal(r2.ok, false);
  assert.equal(r2.motivo, 'recarga_requer_revisao');
});

// ===========================================================================
// 13. Patrocínio: débito na ativação e renovação, idempotente
// ===========================================================================
test('patrocínio debita o mês na ativação e na renovação (idempotente)', async () => {
  const ini = new Date('2026-12-01T12:00:00Z');
  const a2 = await novoAnunciante(); await creditar(a2.id, 80000);
  const c2 = await novoCriativo(a2.id);
  const r2 = await criarCampanha(a2.id, { criativoId: c2.id, nome: 'Cat', tipo: 'PATROCINIO_CATEGORIA', posicoes: ['servico'], servicos: ['reboco'] });
  const at2 = await ativarCampanha(a2.id, r2.campanhaId, ini);
  assert.equal(at2.ok, true);
  assert.equal(await saldoReal(a2.id), 80000 - 29000);
  // ativar de novo (idempotência do débito por período): não debita segunda vez no mesmo período
  await ativarCampanha(a2.id, r2.campanhaId, ini);
  assert.equal(await saldoReal(a2.id), 80000 - 29000);
  // renovação no fim do período debita o próximo mês
  const camp = await prisma.anuncioCampanha.findUnique({ where: { id: r2.campanhaId } });
  const depois = new Date(camp.periodoFim.getTime() + 1000);
  await renovarPatrociniosDevidos(depois);
  assert.equal(await saldoReal(a2.id), 80000 - 29000 - 29000);
});
test('patrocínio sem saldo não ativa', async () => {
  const a = await novoAnunciante(); await creditar(a.id, 1000);
  const c = await novoCriativo(a.id);
  const r = await criarCampanha(a.id, { criativoId: c.id, nome: 'L', tipo: 'PATROCINIO_LOCAL', posicoes: ['cidade'], cidadeSlug: 'osasco-sp' });
  const at = await ativarCampanha(a.id, r.campanhaId);
  assert.equal(at.ok, false);
  assert.equal(at.erro, 'sem_saldo');
});

// ===========================================================================
// 14. Rótulo "Patrocinado" / rel / sem PII
// ===========================================================================
test('peça tem "Patrocinado", nome do anunciante, rel=sponsored e link de transparência', () => {
  const html = renderToStaticMarkup(React.createElement(PecaAnuncio, { peca: {
    titulo: 'Material', texto: 'Cimento', chamada: 'Ver ofertas', nomeAnunciante: 'Loja Alfa', logoUrl: null, urlClique: '/a/c/tok',
  } }));
  assert.match(html, /Patrocinado/);
  assert.match(html, /Anúncio de Loja Alfa/);
  assert.match(html, /rel="sponsored noopener noreferrer"/);
  assert.match(html, /target="_blank"/);
  assert.match(html, /\/anuncie\/transparencia/);
  assert.match(html, /font-size:12px/);
});
test('AnuncioNativo é usado nas 4 posições', () => {
  const arquivos = {
    materiais: ['src/components/Calculadora.tsx', 'src/components/CalculadoraQuantidade.tsx'],
    cidade: ['src/app/pedreiro-em/[cidade]/page.tsx'],
    servico: ['src/app/calculadoras/[slug]/page.tsx'],
    pedido_confirmado: ['src/components/WhatsappCapture.tsx', 'src/components/PedidoQuantidadeCta.tsx'],
  };
  for (const posicao of Object.keys(arquivos)) {
    let achou = false;
    for (const f of arquivos[posicao]) {
      const src = fs.readFileSync(path.join(ROOT, f), 'utf8');
      if (src.includes('AnuncioNativo') && src.includes(`posicao="${posicao}"`)) achou = true;
    }
    assert.ok(achou, 'posição ' + posicao + ' deve ter AnuncioNativo');
  }
});
test('resposta do servidor não contém PII e traz o nome do anunciante', async () => {
  const a = await novoAnunciante({ nome: 'Loja Beta' }); await creditar(a.id, 10000);
  const c = await novoCriativo(a.id);
  await novaCampanha(a.id, c.id, { tipo: 'CPC', lanceCentavos: 100, orcamentoDiarioCentavos: 100000 });
  const resp = await servir({ posicao: 'materiais' });
  assert.equal(resp.status, 200);
  const data = await resp.json();
  assert.equal(data.nomeAnunciante, 'Loja Beta');
  assert.ok(data.urlClique.startsWith('/a/c/'));
  // Só estes campos (os tokens são opacos, HMAC, e carregam apenas campanha/posição/cidade/serviço/preço).
  const permitidos = new Set(['titulo', 'texto', 'chamada', 'nomeAnunciante', 'logoUrl', 'destinoTipo', 'categoria', 'tokenImpressao', 'urlClique']);
  assert.deepEqual(Object.keys(data).filter((k) => !permitidos.has(k)), []);
  // Confere PII do CLIENTE (o nome do anunciante é público e intencional).
  const conteudo = JSON.stringify({ titulo: data.titulo, texto: data.texto, chamada: data.chamada, logoUrl: data.logoUrl, destinoTipo: data.destinoTipo });
  assert.ok(!/whatsapp|telefone|cpf|cnpj|leadid|visitante|\d{4,5}-?\d{4}/i.test(conteudo), 'sem PII: ' + conteudo);
});

// ===========================================================================
// 15. Isolamento: roteamento/distribuição/pedidos não importam anúncios
// ===========================================================================
test('módulo de anúncios não é importado por roteamento/distribuição/pedidos', () => {
  for (const f of ['src/lib/roteamento.ts', 'src/lib/distribuicao.ts', 'src/lib/pedidos.ts']) {
    const src = fs.readFileSync(path.join(ROOT, f), 'utf8');
    assert.ok(!/from ["'].*anuncios\//.test(src), f + ' não pode importar anuncios/');
  }
});

// ===========================================================================
// 16. Sessão / CSRF do painel do anunciante
// ===========================================================================
test('login por token de uso único abre sessão com CSRF; token já usado não reabre', async () => {
  const a = await novoAnunciante();
  const token = await criarTokenLoginAnunciante(a.id, a.whatsappResponsavel);
  const s1 = await consumirLoginAnunciante(token);
  assert.ok(s1 && s1.cookie && s1.csrf);
  const sess = await sessaoAnunciante(s1.cookie);
  assert.equal(sess.anuncianteId, a.id);
  assert.equal(sess.csrf, s1.csrf);
  assert.equal(await consumirLoginAnunciante(token), null); // uso único
});
test('ação do painel exige CSRF correto', async () => {
  const a = await novoAnunciante();
  const token = await criarTokenLoginAnunciante(a.id, a.whatsappResponsavel);
  const s = await consumirLoginAnunciante(token);
  const acao = require('../src/app/anuncie/painel/acao/route.ts');
  const form = new URLSearchParams({ csrf: 'errado', acao: 'recarga', valorReais: '100' });
  const req = new NextRequest('http://localhost/anuncie/painel/acao', { method: 'POST', headers: {
    origin: 'http://localhost', cookie: 'pbr_anunciante=' + s.cookie, 'content-type': 'application/x-www-form-urlencoded',
  }, body: form.toString() });
  const resp = await acao.POST(req);
  assert.equal(resp.status, 403);
});

// ===========================================================================
// 17. Limite de taxa do cadastro
// ===========================================================================
test('limite de taxa por IP no cadastro', async () => {
  const enviar = require('../src/app/anuncie/cadastro/enviar/route.ts');
  const headers = { origin: 'http://localhost', 'x-forwarded-for': '203.0.113.7', 'content-type': 'application/x-www-form-urlencoded' };
  let limitou = false;
  for (let i = 0; i < 12; i++) {
    const form = new URLSearchParams({ cnpj: 'invalido', razaoSocial: 'X', nomeExibicao: 'X', emailContato: 'x@ex.com', whatsappResponsavel: '11999990001', categoria: 'tintas', aceiteTermos: '1' });
    const req = new NextRequest('http://localhost/anuncie/cadastro/enviar', { method: 'POST', headers, body: form.toString() });
    const resp = await enviar.POST(req);
    if (resp.headers.get('location') && resp.headers.get('location').includes('erro=limite')) limitou = true;
  }
  assert.ok(limitou, 'deve bloquear por limite de taxa');
});

// ===========================================================================
// 18. Impressão: dedup por token
// ===========================================================================
test('impressão conta uma vez por token (dedup)', async () => {
  const a = await novoAnunciante(); await creditar(a.id, 10000);
  const c = await novoCriativo(a.id);
  const camp = await novaCampanha(a.id, c.id, { tipo: 'CPC', lanceCentavos: 100, orcamentoDiarioCentavos: 100000 });
  const tok = assinarToken({ c: camp.id, p: 'materiais', cid: '', s: '', v: 50, t: 'imp', exp: Date.now() + 600000 }, SEGREDO);
  const call = () => impressaoRoute.POST(new NextRequest('http://localhost/api/anuncios/impressao', { method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': 'Mozilla/5.0 (iPhone)' }, body: JSON.stringify({ token: tok }) }));
  await call(); await call();
  assert.equal(await prisma.anuncioEvento.count({ where: { campanhaId: camp.id, tipo: 'impressao' } }), 1);
});

// ===========================================================================
// 19. Correções da revisão (fase 20)
// ===========================================================================
test('clique leva a campanha a SEM_SALDO quando o saldo cai abaixo do lance', async () => {
  const a = await novoAnunciante(); await creditar(a.id, 120);
  const c = await novoCriativo(a.id);
  const camp = await novaCampanha(a.id, c.id, { tipo: 'CPC', lanceCentavos: 100, orcamentoDiarioCentavos: 100000 });
  const r = await registrarClique(tokenClique(camp.id, 100), reqComUa('Mozilla/5.0', '77.1.1.1'));
  assert.equal(r.cobrado, true);
  assert.equal(await saldoReal(a.id), 20);
  assert.equal((await prisma.anuncioCampanha.findUnique({ where: { id: camp.id } })).status, 'SEM_SALDO');
});
test('cache Anunciante.saldoCentavos bate com a soma do livro-razão', async () => {
  const a = await novoAnunciante(); await creditar(a.id, 500);
  const c = await novoCriativo(a.id);
  const camp = await novaCampanha(a.id, c.id, { tipo: 'CPC', lanceCentavos: 50, orcamentoDiarioCentavos: 100000 });
  await registrarClique(tokenClique(camp.id, 50), reqComUa('Mozilla/5.0', '77.2.2.2'));
  const cache = (await prisma.anunciante.findUnique({ where: { id: a.id } })).saldoCentavos;
  assert.equal(cache, await saldoReal(a.id));
  assert.equal(cache, 450);
});
test('campanha pausada/criativo reprovado não cobra o clique (peça já exibida)', async () => {
  const a = await novoAnunciante(); await creditar(a.id, 1000);
  const c = await novoCriativo(a.id);
  const camp = await novaCampanha(a.id, c.id, { tipo: 'CPC', lanceCentavos: 50, orcamentoDiarioCentavos: 100000 });
  const tok = tokenClique(camp.id, 50);
  await prisma.anuncioCampanha.update({ where: { id: camp.id }, data: { status: 'PAUSADA' } });
  const r = await registrarClique(tok, reqComUa('Mozilla/5.0', '77.3.3.3'));
  assert.equal(r.destino, 'https://loja.com.br'); // redireciona (peça foi exibida), mas não cobra
  assert.equal(r.cobrado, false);
  assert.equal(await saldoReal(a.id), 1000);
});
test('webhook: pagamento antes de persistir o paymentId é reprocessável (503)', async () => {
  const a = await novoAnunciante({ customerIdAsaas: 'cus_test' });
  const rec = await prisma.anuncioRecarga.create({ data: { anuncianteId: a.id, valorCentavos: 10000, estado: 'CRIANDO', customerId: 'cus_test', environment: 'sandbox' } });
  const resp = await asaasAvulsa('PAYMENT_CONFIRMED', 'evcedo', { id: 'pay_cedo', customer: 'cus_test', value: 100, externalReference: 'anuncio:' + rec.id });
  assert.equal(resp.status, 503);
  assert.equal(await saldoReal(a.id), 0);
});
test('recarga FALHOU paga depois: o Pix com vínculo exato ainda credita', async () => {
  const { a, recarga } = await recargaEmitida(10000);
  await prisma.anuncioRecarga.update({ where: { id: recarga.id }, data: { estado: 'FALHOU' } }); // reconciliada
  const pay = { id: recarga.paymentId, customer: 'cus_test', value: 100, externalReference: 'anuncio:' + recarga.id };
  await asaasAvulsa('PAYMENT_CONFIRMED', 'evfalhou', pay);
  assert.equal(await saldoReal(a.id), 10000);
  assert.equal((await prisma.anuncioRecarga.findUnique({ where: { id: recarga.id } })).estado, 'PAGA');
});
test('duplo envio de recarga do mesmo valor reaproveita a cobrança (um só Pix)', async () => {
  const a = await novoAnunciante();
  const r1 = await criarRecarga(a.id, 10000);
  const antes = calls.filter((c) => c.path === '/v3/payments' && c.method === 'POST').length;
  const r2 = await criarRecarga(a.id, 10000);
  const depois = calls.filter((c) => c.path === '/v3/payments' && c.method === 'POST').length;
  assert.equal(r1.recargaId, r2.recargaId);
  assert.equal(depois, antes); // não emitiu um segundo Pix
  assert.equal(await prisma.anuncioRecarga.count({ where: { anuncianteId: a.id } }), 1);
});
test('retomar patrocínio dentro do período pago NÃO debita de novo', async () => {
  const a = await novoAnunciante(); await creditar(a.id, 80000);
  const c = await novoCriativo(a.id);
  const r = await criarCampanha(a.id, { criativoId: c.id, nome: 'Cat', tipo: 'PATROCINIO_CATEGORIA', posicoes: ['servico'], servicos: ['reboco'] });
  assert.equal((await ativarCampanha(a.id, r.campanhaId)).ok, true);
  assert.equal(await saldoReal(a.id), 80000 - 29000);
  await prisma.anuncioCampanha.update({ where: { id: r.campanhaId }, data: { status: 'PAUSADA' } });
  assert.equal((await ativarCampanha(a.id, r.campanhaId)).ok, true);
  assert.equal(await saldoReal(a.id), 80000 - 29000); // sem segundo débito
});
test('impressão com a flag desligada responde 204 sem corpo (não lança)', async () => {
  delete process.env.ADS_HABILITADO;
  const resp = await impressaoRoute.POST(new NextRequest('http://localhost/api/anuncios/impressao', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: 'x' }) }));
  assert.equal(resp.status, 204);
});
test('categoria usa a faixa "Oferecido por"; patrocínio/CPC usam "Anúncio de"', () => {
  const base = { titulo: 'T', texto: 'X', chamada: 'Ver ofertas', nomeAnunciante: 'Marca Z', logoUrl: null, urlClique: '/a/c/t' };
  const cat = renderToStaticMarkup(React.createElement(PecaAnuncio, { peca: { ...base, categoria: true } }));
  assert.match(cat, /Patrocinado · Anúncio de Marca Z/); // rótulo obrigatório sempre presente
  assert.match(cat, /Oferecido por Marca Z/); // faixa extra da categoria
  const cpc = renderToStaticMarkup(React.createElement(PecaAnuncio, { peca: { ...base, categoria: false } }));
  assert.match(cpc, /Patrocinado · Anúncio de Marca Z/);
  assert.doesNotMatch(cpc, /Oferecido por/);
});
test('moderação barra telefone também no título e no nome', () => {
  const base = { titulo: 'Loja', texto: 'Cimento e areia.', chamada: 'Ver ofertas', destinoTipo: 'site', destinoUrl: 'https://loja.com.br', categoria: 'materiais-construcao', nomeExibicao: 'Loja' };
  assert.equal(avaliarCriativo({ ...base, titulo: 'Ligue 11 99999-9999' }).status, 'REPROVADO');
  assert.equal(avaliarCriativo({ ...base, nomeExibicao: 'Loja 11999999999' }).status, 'REPROVADO');
});
test('reprovar criativo pausa as campanhas que o usam', async () => {
  const a = await novoAnunciante(); await creditar(a.id, 1000);
  const c = await novoCriativo(a.id);
  const camp = await novaCampanha(a.id, c.id, { tipo: 'CPC', lanceCentavos: 50, orcamentoDiarioCentavos: 1000, status: 'ATIVA' });
  const { reprovarCriativoOperador } = require('../src/lib/anuncios/criativos.ts');
  await reprovarCriativoOperador(c.id, 'fora da política');
  assert.equal((await prisma.anuncioCampanha.findUnique({ where: { id: camp.id } })).status, 'PAUSADA');
});

// ===========================================================================
// 20. Correções da 3ª rodada de revisão
// ===========================================================================
test('orçamento diário respeitado sob cliques concorrentes de visitantes diferentes', async () => {
  const a = await novoAnunciante(); await creditar(a.id, 100000);
  const c = await novoCriativo(a.id);
  const camp = await novaCampanha(a.id, c.id, { tipo: 'CPC', lanceCentavos: 50, orcamentoDiarioCentavos: 100 });
  // 4 visitantes distintos (tokens distintos), 50 cada, orçamento 100 → nunca ultrapassa o teto diário.
  await Promise.all([1, 2, 3, 4].map((i) => registrarClique(tokenClique(camp.id, 50, { exp: Date.now() + 600000 + i }), reqComUa('Mozilla/5.0', '10.0.0.' + i))));
  const gasto = (await prisma.anuncioEvento.aggregate({ _sum: { custoCentavos: true }, where: { campanhaId: camp.id, cobrado: true } }))._sum.custoCentavos ?? 0;
  assert.ok(gasto <= 100, 'nunca ultrapassa o orçamento; gasto=' + gasto);
  assert.equal(gasto, 100, 'exatamente 2 cliques cobrados; gasto=' + gasto);
});
test('teto por visitante respeitado sob cliques concorrentes em campanhas diferentes', async () => {
  process.env.ADS_CLIQUES_COBRADOS_MAX_VISITANTE_DIA = '1';
  const a = await novoAnunciante(); await creditar(a.id, 100000);
  const c = await novoCriativo(a.id);
  const camps = await Promise.all([1, 2, 3].map(() => novaCampanha(a.id, c.id, { tipo: 'CPC', lanceCentavos: 50, orcamentoDiarioCentavos: 100000 })));
  await Promise.all(camps.map((camp) => registrarClique(tokenClique(camp.id, 50), reqComUa('Mozilla/5.0', '11.11.11.11'))));
  const cobrados = await prisma.anuncioEvento.count({ where: { tipo: 'clique', cobrado: true } });
  assert.equal(cobrados, 1);
  assert.equal(await saldoReal(a.id), 100000 - 50);
});
test('reenvio concorrente de recarga gera um só Pix', async () => {
  const a = await novoAnunciante();
  const [r1, r2] = await Promise.all([criarRecarga(a.id, 10000), criarRecarga(a.id, 10000)]);
  assert.equal(await prisma.anuncioRecarga.count({ where: { anuncianteId: a.id } }), 1);
  assert.equal(r1.recargaId, r2.recargaId);
  assert.equal(calls.filter((c) => c.path === '/v3/payments' && c.method === 'POST').length, 1);
});
test('reenvio após timeout (REVISAO) não emite novo Pix', async () => {
  const a = await novoAnunciante();
  global.fetch = async (url, init) => {
    const u = new URL(url);
    if (u.pathname === '/v3/customers' && init.method === 'GET') return json({ data: [], hasMore: false });
    if (u.pathname === '/v3/customers') return json({ id: 'cus_test' });
    if (u.pathname === '/v3/payments' && init.method === 'POST') throw new Error('timeout');
    throw new Error('inesperado');
  };
  const r1 = await criarRecarga(a.id, 10000);
  assert.equal(r1.ok, false);
  assert.equal((await prisma.anuncioRecarga.findFirst({ where: { anuncianteId: a.id } })).estado, 'REVISAO');
  const r2 = await criarRecarga(a.id, 10000); // reenvio pelo painel
  assert.equal(r2.ok, false);
  assert.equal(r2.erro, 'recarga_em_revisao');
  assert.equal(await prisma.anuncioRecarga.count({ where: { anuncianteId: a.id } }), 1);
});
test('disjuntor persistido (SystemState) bloqueia a recarga mesmo com cache frio', async () => {
  await definirDisjuntor(prisma, true, 'teste');
  const a = await novoAnunciante();
  const r = await criarRecarga(a.id, 10000);
  assert.equal(r.ok, false);
  assert.equal(calls.filter((c) => c.path === '/v3/payments' && c.method === 'POST').length, 0);
  await definirDisjuntor(prisma, false, 'teste');
});
test('webhook credita recarga em REVISAO quando o vínculo é exato (recuperação)', async () => {
  const { a, recarga } = await recargaEmitida(10000);
  await prisma.anuncioRecarga.update({ where: { id: recarga.id }, data: { estado: 'REVISAO' } });
  const pay = { id: recarga.paymentId, customer: 'cus_test', value: 100, externalReference: 'anuncio:' + recarga.id };
  await asaasAvulsa('PAYMENT_CONFIRMED', 'evrev', pay);
  assert.equal(await saldoReal(a.id), 10000);
  assert.equal((await prisma.anuncioRecarga.findUnique({ where: { id: recarga.id } })).estado, 'PAGA');
});
test('patrocínio com criativo EM_ANALISE não ativa (não debita)', async () => {
  const a = await novoAnunciante(); await creditar(a.id, 80000);
  const c = await novoCriativo(a.id, { status: 'EM_ANALISE' });
  const r = await criarCampanha(a.id, { criativoId: c.id, nome: 'Cat', tipo: 'PATROCINIO_CATEGORIA', posicoes: ['servico'], servicos: ['reboco'] });
  const at = await ativarCampanha(a.id, r.campanhaId);
  assert.equal(at.ok, false);
  assert.equal(at.erro, 'criativo_nao_aprovado');
  assert.equal(await saldoReal(a.id), 80000);
});
test('clique redireciona para home (destino null) quando o criativo está reprovado', async () => {
  const a = await novoAnunciante(); await creditar(a.id, 1000);
  const c = await novoCriativo(a.id);
  const camp = await novaCampanha(a.id, c.id, { tipo: 'CPC', lanceCentavos: 50, orcamentoDiarioCentavos: 100000 });
  const tok = tokenClique(camp.id, 50);
  await prisma.anuncioCriativo.update({ where: { id: c.id }, data: { status: 'REPROVADO' } });
  const r = await registrarClique(tok, reqComUa('Mozilla/5.0', '12.12.12.12'));
  assert.equal(r.destino, null);
  assert.equal(r.cobrado, false);
  assert.equal(await saldoReal(a.id), 1000);
});
test('robô: impressão não é contada', async () => {
  const a = await novoAnunciante(); await creditar(a.id, 1000);
  const c = await novoCriativo(a.id);
  const camp = await novaCampanha(a.id, c.id, { tipo: 'CPC', lanceCentavos: 50, orcamentoDiarioCentavos: 100000 });
  const tok = assinarToken({ c: camp.id, p: 'materiais', cid: '', s: '', v: 50, t: 'imp', exp: Date.now() + 600000 }, SEGREDO);
  await registrarImpressao(tok, reqComUa('Googlebot/2.1', '13.13.13.13'));
  assert.equal(await prisma.anuncioEvento.count({ where: { campanhaId: camp.id, tipo: 'impressao' } }), 0);
});
test('um patrocínio local ativo por anunciante na mesma cidade', async () => {
  const a = await novoAnunciante(); await creditar(a.id, 100000);
  const c = await novoCriativo(a.id);
  const r1 = await criarCampanha(a.id, { criativoId: c.id, nome: 'L1', tipo: 'PATROCINIO_LOCAL', posicoes: ['cidade'], cidadeSlug: 'osasco-sp' });
  assert.equal((await ativarCampanha(a.id, r1.campanhaId)).ok, true);
  const r2 = await criarCampanha(a.id, { criativoId: c.id, nome: 'L2', tipo: 'PATROCINIO_LOCAL', posicoes: ['cidade'], cidadeSlug: 'osasco-sp' });
  const at2 = await ativarCampanha(a.id, r2.campanhaId);
  assert.equal(at2.ok, false);
  assert.equal(at2.erro, 'ja_tem_patrocinio_local');
});
