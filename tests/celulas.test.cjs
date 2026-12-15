/* eslint-disable @typescript-eslint/no-require-imports -- Harness CJS instala transpiler antes de carregar os módulos TS/TSX. */
// Fase 13 — célula cidade × ofício: indexavel(), máquina de estados (worker + histórico), páginas SINAPI
// por UF. Sem rede (nenhuma chamada a Meta/Asaas). Banco descartável exclusivamente local.
const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const { renderToStaticMarkup } = require('react-dom/server');

const testUrl = new URL(process.env.TEST_DATABASE_URL || 'postgresql://invalid');
if (testUrl.hostname !== '127.0.0.1' || testUrl.pathname !== '/pedreirosbr_safety') {
  throw new Error('TEST_DATABASE_URL deve apontar para 127.0.0.1/pedreirosbr_safety');
}
process.env.DATABASE_URL = testUrl.href;
process.env.OFICIO_SLUG = 'pedreiro';
process.env.PERFIL_PUBLICO_ENABLED = 'true'; // critério (a) só conta perfis publicados com o recurso ligado
for (const k of ['SEO_NOINDEX_CIDADES', 'SEO_NOINDEX_CIDADES_LISTA', 'SEO_INDEX_CIDADES_SEMPRE']) delete process.env[k];
process.env.INDEX_CACHE_TTL_MS = '0'; // sem cache entre chamadas no teste
global.fetch = () => { throw new Error('os testes de células não devem fazer requisições de rede'); };

for (const ext of ['.ts', '.tsx']) require.extensions[ext] = (mod, file) => {
  mod._compile(ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
    jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true,
  } }).outputText, file);
};
const render = (c) => renderToStaticMarkup(c);

const { prisma } = require('../src/lib/db.ts');
const { indexavel, criteriosIndexacao, contarCriterios } = require('../src/lib/celulas/indexavel.ts');
const { proximoEstado } = require('../src/lib/celulas/estados.ts');
const { lerLimiaresCelula, lerCriteriosIndexacao } = require('../src/lib/celulas/config.ts');
const { atualizarCelulas } = require('../src/lib/celulas/worker.ts');
const indexacao = require('../src/lib/seo/indexacao.ts');
const { SITE_URL } = require('../src/oficios/index.ts');
const { SINAPI, SINAPI_FONTE, SINAPI_MES_REFERENCIA, getSinapi } = require('../src/lib/data/sinapi.ts');

async function limparBanco() {
  await prisma.celulaEvento.deleteMany();
  await prisma.celula.deleteMany();
  await prisma.evento.deleteMany();
  await prisma.leadDelivery.deleteMany();
  await prisma.lead.deleteMany();
  await prisma.creditoMovimento.deleteMany();
  // Billing tem FK ON DELETE RESTRICT para Professional: apagar a cadeia antes dos profissionais
  // (o banco de teste é compartilhado; outras suites podem ter deixado assinaturas/faturas/notas).
  await prisma.notaFiscal.deleteMany();
  await prisma.billingPayment.deleteMany();
  await prisma.billingSubscription.deleteMany();
  await prisma.extraCompra.deleteMany(); await prisma.professional.deleteMany();
  await prisma.systemState.deleteMany();
  indexacao._limparCacheIndexacao();
}
beforeEach(limparBanco);
after(async () => { await prisma.$disconnect(); });

let seqWa = 0;
async function perfilPublicado(territorySlug, extra = {}) {
  seqWa++;
  return prisma.professional.create({ data: {
    nome: `Pro ${seqWa}`, whatsapp: `1190000${String(seqWa).padStart(4, '0')}`,
    slug: `pro-${seqWa}`, territorySlug, oficio: 'pedreiro',
    perfilPublicoOptIn: true, verifiedAt: new Date(), ...extra,
  } });
}
async function evento(tipo, territorySlug, extra = {}) {
  return prisma.evento.create({ data: { tipo, territorySlug, oficio: 'pedreiro', ...extra } });
}

// --- indexavel() puro ---------------------------------------------------------------------------------

test('indexavel: 2 de 5 critérios → false; 3 de 5 → true', () => {
  const cfg = lerCriteriosIndexacao();
  // (d) conteúdo próprio + (e) população ≥100 mil = 2 critérios → não basta.
  const dois = { perfisPublicados: 0, calculosJanela: 0, consentidosJanela: 0, conteudoLocalProprio: true, populacao: 200000 };
  assert.equal(contarCriterios(criteriosIndexacao(dois, cfg)), 2);
  assert.equal(indexavel(dois, cfg), false);
  // + (a) 1 perfil publicado = 3 critérios → indexa.
  const tres = { ...dois, perfisPublicados: 1 };
  assert.equal(contarCriterios(criteriosIndexacao(tres, cfg)), 3);
  assert.equal(indexavel(tres, cfg), true);
  // Outra combinação de 3: cálculos + consentido + conteúdo próprio (cidade pequena).
  const tresPequena = { perfisPublicados: 0, calculosJanela: 5, consentidosJanela: 1, conteudoLocalProprio: true, populacao: 40000 };
  assert.deepEqual(criteriosIndexacao(tresPequena, cfg), { a: false, b: true, c: true, d: true, e: false });
  assert.equal(indexavel(tresPequena, cfg), true);
});

test('indexavel: cidade sem profissional e sem dado próprio = noindex', () => {
  const cfg = lerCriteriosIndexacao();
  const nada = { perfisPublicados: 0, calculosJanela: 0, consentidosJanela: 0, conteudoLocalProprio: false, populacao: 40000 };
  assert.equal(contarCriterios(criteriosIndexacao(nada, cfg)), 0);
  assert.equal(indexavel(nada, cfg), false);
  // Cidade grande sem profissional e sem conteúdo próprio: só (e) = 1 critério → noindex.
  const soPop = { ...nada, populacao: 300000 };
  assert.equal(contarCriterios(criteriosIndexacao(soPop, cfg)), 1);
  assert.equal(indexavel(soPop, cfg), false);
});

// --- indexação (overrides + coletor injetado) ---------------------------------------------------------

test('indexação: coletor injetado; disjuntor e SEMPRE vencem; página de cidade recebe noindex quando não indexável', async () => {
  // Coletor simulado: só sao-paulo-sp tem 1 perfil publicado (a); mais d+e (grande) = 3 → indexável.
  const coletor = async (slugs) => {
    const m = new Map();
    for (const s of slugs) m.set(s, { perfisPublicados: s === 'sao-paulo-sp' ? 1 : 0, calculosJanela: 0, consentidosJanela: 0 });
    return m;
  };
  const set1 = await indexacao.cidadesIndexaveis({ coletor });
  assert.equal(set1.has('sao-paulo-sp'), true);
  assert.equal(set1.has('guarulhos-sp'), false); // grande, sem sinal: só d+e = 2 → noindex

  // Disjuntor do operador (seo:noindex_forcado) tira sao-paulo-sp mesmo sendo indexável.
  const set2 = await indexacao.cidadesIndexaveis({ coletor, forcado: new Set(['sao-paulo-sp']) });
  assert.equal(set2.has('sao-paulo-sp'), false);

  // Override SEO_INDEX_CIDADES_SEMPRE indexa guarulhos mesmo sem sinal.
  const set3 = await indexacao.cidadesIndexaveis({ coletor, env: { ...process.env, SEO_INDEX_CIDADES_SEMPRE: 'guarulhos-sp' } });
  assert.equal(set3.has('guarulhos-sp'), true);

  // Precedência: o DISJUNTOR vence o SEMPRE (remoção de emergência prevalece sobre "sempre indexar").
  const set4 = await indexacao.cidadesIndexaveis({ coletor, forcado: new Set(['guarulhos-sp']), env: { ...process.env, SEO_INDEX_CIDADES_SEMPRE: 'guarulhos-sp' } });
  assert.equal(set4.has('guarulhos-sp'), false);

  // deveIndexarCidade coerente com cidadesIndexaveis.
  assert.equal(await indexacao.deveIndexarCidade('guarulhos-sp', { coletor }), false);
  assert.equal(await indexacao.deveIndexarCidade('sao-paulo-sp', { coletor }), true);
});

test('indexavel: b+c+e (cidade grande com cálculos e pedido, sem perfil) indexa — e o disjuntor imune a banco', async () => {
  const cfg = lerCriteriosIndexacao();
  // (b) ≥5 cálculos + (c) ≥1 consentido + (e) pop≥100k = 3 critérios, mesmo sem perfil publicado (a).
  const bce = { perfisPublicados: 0, calculosJanela: 5, consentidosJanela: 1, conteudoLocalProprio: false, populacao: 300000 };
  assert.equal(contarCriterios(criteriosIndexacao(bce, cfg)), 3);
  assert.equal(indexavel(bce, cfg), true);
});

test('indexação: falha de medição não desindexa; override por env (lista) imune a banco segue valendo', async () => {
  const quebra = async () => { throw new Error('banco fora'); };
  const err = console.error; console.error = () => {};
  try {
    indexacao._limparCacheIndexacao();
    // Partida fria com falha de coleta: mantém index (não derruba páginas), exceto o override de noindex por env.
    const set = await indexacao.cidadesIndexaveis({ coletor: quebra, env: { ...process.env, SEO_NOINDEX_CIDADES: 'lista', SEO_NOINDEX_CIDADES_LISTA: 'osasco-sp' } });
    assert.equal(set.has('sao-paulo-sp'), true);
    assert.equal(set.has('osasco-sp'), false); // override por env, imune a banco
    // Disjuntor injetado continua excluindo mesmo com a coleta falhando.
    const set2 = await indexacao.cidadesIndexaveis({ coletor: quebra, forcado: new Set(['guarulhos-sp']) });
    assert.equal(set2.has('guarulhos-sp'), false);
    assert.equal(set2.has('sao-paulo-sp'), true);
  } finally { console.error = err; }
});

test('sitemap: só cidades indexáveis (fase 13), por dados reais, com as 27 páginas de custo por UF', async () => {
  // sao-paulo-sp (grande) + 1 perfil publicado → indexável; guarulhos-sp (grande) sem nada → noindex.
  await perfilPublicado('sao-paulo-sp');
  // mucuri-ba é pequena (<100 mil): precisa de (a)+(c) além de (d) para somar 3.
  await perfilPublicado('mucuri-ba');
  await evento('pedido_consentido', 'mucuri-ba');
  indexacao._limparCacheIndexacao();

  const sitemap = await require('../src/app/sitemap.ts').default();
  const urls = new Set(sitemap.map((x) => x.url));
  assert.equal(urls.has(`${SITE_URL}/pedreiro-em/sao-paulo-sp`), true);
  assert.equal(urls.has(`${SITE_URL}/pedreiro-em/mucuri-ba`), true);
  assert.equal(urls.has(`${SITE_URL}/pedreiro-em/guarulhos-sp`), false);
  for (const s of SINAPI) assert.equal(urls.has(`${SITE_URL}/custo-da-obra/${s.uf.toLowerCase()}`), true, s.uf);

  // Disjuntor ao vivo (sem redeploy): tirar sao-paulo-sp do índice reflete no sitemap dinâmico.
  await indexacao.definirNoindexForcado(prisma, ['sao-paulo-sp'], 'teste');
  indexacao._limparCacheIndexacao();
  const urls2 = new Set((await require('../src/app/sitemap.ts').default()).map((x) => x.url));
  assert.equal(urls2.has(`${SITE_URL}/pedreiro-em/sao-paulo-sp`), false);
  assert.equal(urls2.has(`${SITE_URL}/pedreiro-em/mucuri-ba`), true);
  assert.deepEqual(await indexacao.estadoNoindexForcado(prisma), ['sao-paulo-sp']);
});

// --- máquina de estados (pura) ------------------------------------------------------------------------

test('máquina de estados: cada transição do prompt, por sinais simulados', () => {
  const cfg = lerLimiaresCelula();
  const base = { consentidosDemanda: 0, calculosDemanda: 0, perfisPublicados: 0, ativos: 0, atendimento: null, consentidosLiquida: 0, consentidosSemPedido: 0, temAtividade: true };

  // FECHADA quieta segue FECHADA (não adormece).
  assert.equal(proximoEstado('FECHADA', { ...base, temAtividade: false }, cfg).estado, 'FECHADA');
  // FECHADA → DEMANDA por 1 consentido OU por ≥20 cálculos.
  assert.equal(proximoEstado('FECHADA', { ...base, consentidosDemanda: 1 }, cfg).estado, 'DEMANDA');
  assert.equal(proximoEstado('FECHADA', { ...base, calculosDemanda: 20 }, cfg).estado, 'DEMANDA');
  assert.equal(proximoEstado('FECHADA', { ...base, calculosDemanda: 19 }, cfg).estado, 'FECHADA');
  // DEMANDA → IGNICAO por 1 perfil publicado OU por 3 ativos.
  assert.equal(proximoEstado('DEMANDA', { ...base, consentidosSemPedido: 1, perfisPublicados: 1 }, cfg).estado, 'IGNICAO');
  assert.equal(proximoEstado('DEMANDA', { ...base, consentidosSemPedido: 1, ativos: 3 }, cfg).estado, 'IGNICAO');
  // IGNICAO → LIQUIDA: 3 ativos E atendimento ≥60% E ≥5 consentidos.
  const liq = { ...base, ativos: 3, atendimento: 0.6, consentidosLiquida: 5, consentidosDemanda: 5, consentidosSemPedido: 5 };
  assert.equal(proximoEstado('IGNICAO', liq, cfg).estado, 'LIQUIDA');
  // atendimento abaixo de 60% não vira LIQUIDA (cai para IGNICAO: tem ativos).
  assert.equal(proximoEstado('IGNICAO', { ...liq, atendimento: 0.59 }, cfg).estado, 'IGNICAO');
  // qualquer (não-FECHADA) → DORMENTE: 90 dias SEM NADA (sem atividade, sem perfil, sem ativo).
  assert.equal(proximoEstado('IGNICAO', { ...base, temAtividade: false }, cfg).estado, 'DORMENTE');
  // Perfil publicado é substância: célula com perfil e sem atividade NÃO adormece (segue IGNICAO).
  assert.equal(proximoEstado('IGNICAO', { ...base, perfisPublicados: 1, temAtividade: false }, cfg).estado, 'IGNICAO');
  // → DORMENTE: com ativos, mas sem pedido na janela (45 dias).
  assert.equal(proximoEstado('LIQUIDA', { ...base, ativos: 3, consentidosSemPedido: 0 }, cfg).estado, 'DORMENTE');
  // DORMENTE volta a subir quando o sinal reaparece.
  assert.equal(proximoEstado('DORMENTE', { ...base, consentidosDemanda: 1, consentidosSemPedido: 1 }, cfg).estado, 'DEMANDA');

  // Não pula estados: FECHADA com TODOS os sinais sobe só um passo (DEMANDA), não LIQUIDA.
  assert.equal(proximoEstado('FECHADA', { ...liq }, cfg).estado, 'DEMANDA');
  // DEMANDA com todos os sinais sobe um passo (IGNICAO), não LIQUIDA.
  assert.equal(proximoEstado('DEMANDA', { ...liq }, cfg).estado, 'IGNICAO');
});

// --- worker (banco + histórico) -----------------------------------------------------------------------

test('worker: recalcula estados de dados reais e grava o histórico das transições', async () => {
  const agora = new Date();
  // FECHADA → DEMANDA: 1 pedido consentido.
  await evento('pedido_consentido', 'sao-paulo-sp');
  const r1 = await atualizarCelulas(prisma, 'pedreiro', agora);
  assert.ok(r1.transicoes >= 1);
  let celula = await prisma.celula.findUnique({ where: { territorySlug_oficio: { territorySlug: 'sao-paulo-sp', oficio: 'pedreiro' } } });
  assert.equal(celula.estado, 'DEMANDA');
  let hist = await prisma.celulaEvento.findMany({ where: { celulaId: celula.id }, orderBy: { criadoEm: 'asc' } });
  assert.equal(hist.length, 1);
  assert.equal(hist[0].de, null);
  assert.equal(hist[0].para, 'DEMANDA');

  // DEMANDA → IGNICAO: publica um perfil.
  await perfilPublicado('sao-paulo-sp');
  await atualizarCelulas(prisma, 'pedreiro', new Date(agora.getTime() + 1000));
  celula = await prisma.celula.findUnique({ where: { territorySlug_oficio: { territorySlug: 'sao-paulo-sp', oficio: 'pedreiro' } } });
  assert.equal(celula.estado, 'IGNICAO');
  hist = await prisma.celulaEvento.findMany({ where: { celulaId: celula.id }, orderBy: { criadoEm: 'asc' } });
  assert.equal(hist.length, 2);
  assert.equal(hist[1].de, 'DEMANDA');
  assert.equal(hist[1].para, 'IGNICAO');

  // Idempotente: sem novidade, nenhuma transição nova.
  await atualizarCelulas(prisma, 'pedreiro', new Date(agora.getTime() + 2000));
  hist = await prisma.celulaEvento.findMany({ where: { celulaId: celula.id } });
  assert.equal(hist.length, 2);
});

test('worker: célula ativa sem sinal cai para DORMENTE, com histórico', async () => {
  const antiga = new Date(Date.now() - 100 * 86400000);
  const celula = await prisma.celula.create({ data: { territorySlug: 'curitiba-pr', oficio: 'pedreiro', estado: 'IGNICAO', desde: antiga, motivo: 'semente' } });
  await atualizarCelulas(prisma, 'pedreiro', new Date());
  const dep = await prisma.celula.findUnique({ where: { id: celula.id } });
  assert.equal(dep.estado, 'DORMENTE');
  const hist = await prisma.celulaEvento.findMany({ where: { celulaId: celula.id }, orderBy: { criadoEm: 'asc' } });
  assert.equal(hist.at(-1).de, 'IGNICAO');
  assert.equal(hist.at(-1).para, 'DORMENTE');
});

// --- páginas /custo-da-obra/[uf] ----------------------------------------------------------------------

test('custo-da-obra: 27 páginas por UF com valor e fonte; UF inválida → 404', async () => {
  const page = require('../src/app/custo-da-obra/[uf]/page.tsx');
  assert.equal(SINAPI.length, 27);
  for (const s of SINAPI) {
    const params = Promise.resolve({ uf: s.uf.toLowerCase() });
    const meta = await page.generateMetadata({ params });
    assert.equal(meta.alternates.canonical, `${SITE_URL}/custo-da-obra/${s.uf.toLowerCase()}`);
    const html = render(await page.default({ params }));
    // valor (parte numérica, R$/m²) e mês de referência presentes
    const numero = s.valor.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    assert.ok(html.includes(numero), `${s.uf}: valor ${numero}`);
    assert.ok(html.includes(SINAPI_MES_REFERENCIA), `${s.uf}: mês de referência`);
    // fonte pública (link) e texto honesto
    assert.ok(html.includes(SINAPI_FONTE.url), `${s.uf}: link da fonte`);
    assert.match(html, /referência de custo de construção/);
    assert.match(html, /não é um orçamento/);
    assert.match(html, /"@type":"Dataset"/);
  }
  // UF inválida → notFound() lança.
  await assert.rejects(() => page.default({ params: Promise.resolve({ uf: 'xx' }) }));
  assert.deepEqual(await page.generateMetadata({ params: Promise.resolve({ uf: 'xx' }) }), {});
  // getSinapi é insensível a maiúsculas e cobre as 27.
  assert.ok(getSinapi('sp') && getSinapi('SP'));
});
