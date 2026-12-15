/* eslint-disable @typescript-eslint/no-require-imports -- Local TS/TSX render harness, no external I/O. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
for (const ext of ['.ts', '.tsx']) require.extensions[ext] = (mod, file) => {
  mod._compile(ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
    jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true,
  } }).outputText, file);
};
process.env.OFICIO_SLUG = 'pedreiro';
// SEO é decidido por indexavel(célula) em runtime (fase 13). Este teste roda SEM banco: sem DATABASE_URL,
// a coleta de sinais falha e cai no fail-safe (mantém index), de forma determinística — igual ao passo de
// CI de SEO, que não recebe banco. A decisão por dados reais é coberta em tests/celulas.test.cjs (com banco).
delete process.env.DATABASE_URL;
const SEO_VARS = ['SEO_NOINDEX_CIDADES', 'SEO_NOINDEX_CIDADES_LISTA', 'SEO_INDEX_CIDADES_SEMPRE'];
for (const k of SEO_VARS) delete process.env[k];
global.fetch = () => { throw new Error('SEO render tests must not make network requests'); };
const render = component => renderToStaticMarkup(component);
const { SITE_URL } = require('../src/oficios/index.ts');
const { CIDADES } = require('../src/lib/data/cidades.ts');
const { UFS } = require('../src/lib/data/ufs.ts');

test('all existing city URLs stay in the sitemap (fail-safe index); custo-da-obra UFs included; dates not fabricated', async () => {
  const sitemap = await require('../src/app/sitemap.ts').default();
  // Sem banco → fail-safe mantém todas as cidades indexadas; mais as 27 páginas de custo por UF (fase 13).
  assert.equal(sitemap.length, 867 + 2 + require('../src/lib/materiais-kit/conteudo.ts').KITS_LISTA.length + 27 + require('../src/lib/quantidades/index.ts').QUANTIDADES.length);
  assert.equal(new Set(sitemap.map(x => x.url)).size, sitemap.length);
  for (const c of CIDADES) assert.ok(sitemap.some(x => x.url === `${SITE_URL}/pedreiro-em/${c.slug}`));
  for (const u of UFS) assert.ok(sitemap.some(x => x.url === `${SITE_URL}/custo-da-obra/${u.uf.toLowerCase()}`), u.uf);
  for (const path of ['metodologia', 'contato', 'termos', 'politica-de-privacidade', 'exclusao-de-dados']) {
    assert.ok(sitemap.some(x => x.url === `${SITE_URL}/${path}`));
  }
  assert.equal(sitemap.filter(x => x.lastModified).length, 1);
  assert.equal(sitemap.find(x => x.lastModified).lastModified, '2026-12-05');
});

test('public static pages have their own canonical, not an inherited home canonical', async () => {
  for (const path of ['', 'calculadoras', 'contato', 'termos', 'politica-de-privacidade', 'exclusao-de-dados', 'metodologia', 'para-pedreiros', 'quanto-cobrar', 'orcamento']) {
    const page = require(`../src/app/${path ? path + '/' : ''}page.tsx`);
    // Páginas que leem a cobrança em runtime (fase 3b) usam generateMetadata em vez de `metadata` fixo.
    const meta = page.metadata ?? await page.generateMetadata();
    assert.equal(new URL(meta.alternates.canonical, SITE_URL).href.replace(/\/$/, ''), `${SITE_URL}${path ? '/' + path : ''}`);
  }
});

test('city page communicates state estimates and does not publish hidden FAQs or pretend to be a local provider', async () => {
  const page = require('../src/app/pedreiro-em/[cidade]/page.tsx');
  for (const slug of ['sao-paulo-sp', 'osasco-sp', 'curitiba-pr', 'brasilia-df']) {
    const params = Promise.resolve({ cidade: slug });
    const html = render(await page.default({ params }));
    assert.match(html, /Não é uma pesquisa de preços/);
    assert.match(html, /mesmos fatores internos/);
    assert.match(html, /metodologia/);
    assert.match(html, /"@type":"WebPage"/);
    assert.doesNotMatch(html, /"@type":"(?:FAQPage|Service)"/);
    assert.doesNotMatch(html, /Sinduscon|50–60%/);
    assert.equal((await page.generateMetadata({ params })).alternates.canonical, `${SITE_URL}/pedreiro-em/${slug}`);
  }
});

test('city title and description answer the search with an estimate, still labelled as one', async () => {
  const page = require('../src/app/pedreiro-em/[cidade]/page.tsx');
  for (const c of CIDADES) {
    const meta = await page.generateMetadata({ params: Promise.resolve({ cidade: c.slug }) });
    const title = meta.title.absolute;
    assert.ok(title.startsWith(`Pedreiro em ${c.nome} (${c.uf}): diária estimada de R$ `), title);
    assert.match(meta.description, /^Valor da diária de pedreiro em .+: estimativa de R\$ \d+ a R\$ \d+, referência de [A-Z]{2}\./);
    assert.ok(meta.description.length <= 170, `${c.slug}: descrição com ${meta.description.length} caracteres`);
    assert.doesNotMatch(title + meta.description, /garant|melhor preço|mais barato|oficial/i);
  }
  // Os números do título são os mesmos da página.
  const meta = await page.generateMetadata({ params: Promise.resolve({ cidade: 'fortaleza-ce' }) });
  const html = render(await page.default({ params: Promise.resolve({ cidade: 'fortaleza-ce' }) }));
  const [, min, max] = meta.title.absolute.match(/R\$ (\d+) a R\$ (\d+)/);
  assert.ok(html.includes(`R$ ${min} e R$ ${max}`) && html.includes(`R$ ${min} a R$ ${max}/dia`));
});

test('city page lets the visitor calculate in place, with the city preselected, and invites local professionals', async () => {
  const page = require('../src/app/pedreiro-em/[cidade]/page.tsx');
  const html = render(await page.default({ params: Promise.resolve({ cidade: 'osasco-sp' }) }));
  assert.match(html, /Calcule sua obra em Osasco/);
  assert.match(html, /href="#calcular"/);
  // A calculadora já nasce em Osasco e só oferece cidades de São Paulo.
  assert.match(html, /<option value="osasco-sp" selected="">Osasco<\/option>/);
  assert.doesNotMatch(html, /<option value="curitiba-pr"/);
  assert.equal(html.match(/role="tab"/g).length, 5);
  assert.match(html, /href="\/para-pedreiros"/);
  assert.match(html, /Sem garantia de quantidade de pedidos/);
  // O cadastro do profissional fica na própria página, já com a cidade escolhida.
  const cadastro = html.slice(html.indexOf('id="para-profissionais"'));
  assert.match(cadastro, /aria-label="Cidade onde trabalha"/);
  assert.match(cadastro, /<option value="osasco-sp" class="text-ink" selected="">Osasco<\/option>/);
  assert.match(cadastro, /Criar meu perfil grátis/);
  assert.match(cadastro, /não inicia cobrança/);
  assert.doesNotMatch(cadastro, /vaga exclusiva|vaga da cidade/i);
});

test('calculator schema describes the visible tool; FAQ and HowTo in the schema are exactly the visible text', async () => {
  const page = require('../src/app/calculadoras/[slug]/page.tsx');
  const { CONTEUDO_SERVICO } = require('../src/lib/conteudo/servicos.ts');
  for (const slug of ['reboco', 'muro', 'pintura', 'telhado', 'banheiro']) {
    const html = render(await page.default({ params: Promise.resolve({ slug }) }));
    assert.match(html, /"@type":"WebApplication"/);
    assert.match(html, /"@type":"FAQPage"/);
    assert.match(html, /"@type":"HowTo"/);
    assert.match(html, /sem cotação local/);
    for (const f of CONTEUDO_SERVICO[slug].faq) {
      // Texto na página (HTML escapado) e no JSON-LD.
      assert.ok(html.includes(f.pergunta.replace(/&/g, '&amp;')), `${slug}: pergunta visível`);
      assert.ok(html.includes(JSON.stringify(f.resposta).slice(1, -1).replace(/</g, '\\u003c')), `${slug}: resposta no schema`);
    }
  }
});

test('AI summary matches the actual methodology, without unsupported official-price claims', async () => {
  const text = await require('../src/app/llms.txt/route.ts').GET().text();
  assert.match(text, /Não há pesquisa municipal comprovada/);
  assert.match(text, /metodologia/);
  assert.doesNotMatch(text, /com base em dados públicos regionais|e orçamentos reais da plataforma/);
});

test('professional form keeps visible labels and explains consent without changing billing consent', () => {
  const { CadastroProfissional } = require('../src/components/CadastroProfissional.tsx');
  const { propostaFormulario } = require('../src/lib/proposta.ts');
  const html = render(React.createElement(CadastroProfissional, { ufs: UFS, cidades: CIDADES, proposta: propostaFormulario() }));
  // Dois aceites: termos (obrigatório) + opt-in de receber contatos (opcional). Seis labels ao todo.
  assert.equal((html.match(/<label/g) || []).length, 6);
  assert.match(html, /não inicia cobrança/);
  assert.match(html, /Quero receber contatos de clientes/);
  assert.match(html, /cadastro-proximo-passo/);
  assert.doesNotMatch(html, /Trabalhe numa cidade vizinha/);
  assert.doesNotMatch(html, /vaga exclusiva|vaga da cidade/i);
});

test('home and professional guide no longer promise multiple providers or a universal profit margin', () => {
  const home = render(React.createElement(require('../src/app/page.tsx').default));
  assert.match(home, /único profissional/);
  assert.doesNotMatch(home, /orçamentos reais para comparar|Cliente aparece|Descubra em 30 segundos/);
  const guide = render(React.createElement(require('../src/app/quanto-cobrar/page.tsx').default));
  assert.doesNotMatch(guide, /FAQPage|Cobre entre|10–20%|paga mais e reclama menos/);
});

test('mobile navigation stays visible and www redirect excludes APIs and Next assets', () => {
  const layout = fs.readFileSync(require('node:path').join(__dirname, '../src/app/layout.tsx'), 'utf8');
  assert.doesNotMatch(layout, /hidden rounded-lg/);
  assert.match(layout, /Pular para o conteúdo/);
  const config = require('../next.config.ts').default;
  const [rule] = config.redirects();
  assert.equal(rule.permanent, true);
  assert.equal(rule.has[0].value, 'www.pedreirosbr.com.br');
  assert.match(rule.source, /api/);
  assert.match(rule.source, /_next/);
});

test('JSON-LD não permite fechar a tag de script com dados', () => {
  const { JsonLd } = require('../src/components/JsonLd.tsx');
  const html = render(React.createElement(JsonLd, { data: { name: '</script><script>alert(1)</script>' } }));
  assert.equal(html.match(/<\/script>/g).length, 1);
  assert.ok(html.includes('\\u003c/script>'));
});

// --- Noindex controlado das páginas de cidade (SEO_NOINDEX_CIDADES) ---
const noindexLib = require('../src/lib/seo/noindex-cidades.ts');
async function comEnv(vars, fn) {
  for (const k of SEO_VARS) delete process.env[k];
  Object.assign(process.env, vars);
  try { return await fn(); } finally { for (const k of SEO_VARS) delete process.env[k]; }
}
function espia(retorno = new Set()) {
  const chamadas = [];
  const fn = async slugs => { chamadas.push(slugs); return typeof retorno === 'function' ? retorno(slugs) : retorno; };
  fn.chamadas = chamadas;
  return fn;
}
const cidadeUrl = slug => `${SITE_URL}/pedreiro-em/${slug}`;

test('indexação: modo off não aplica override de lista; fail-safe mantém todas as cidades indexadas (sem robots)', async () => {
  const page = require('../src/app/pedreiro-em/[cidade]/page.tsx');
  const todos = CIDADES.map(c => c.slug);
  const warn = console.warn; console.warn = () => {};
  const err = console.error; console.error = () => {};
  try {
    for (const vars of [{}, { SEO_NOINDEX_CIDADES: 'off', SEO_NOINDEX_CIDADES_LISTA: 'osasco-sp' }, { SEO_NOINDEX_CIDADES: 'talvez', SEO_NOINDEX_CIDADES_LISTA: 'osasco-sp' }]) {
      await comEnv(vars, async () => {
        const sitemap = await require('../src/app/sitemap.ts').default();
        assert.equal(sitemap.length, 867 + 2 + require('../src/lib/materiais-kit/conteudo.ts').KITS_LISTA.length + 27 + require('../src/lib/quantidades/index.ts').QUANTIDADES.length);
        for (const c of CIDADES) assert.ok(sitemap.some(x => x.url === cidadeUrl(c.slug)));
        for (const c of CIDADES) {
          const meta = await page.generateMetadata({ params: Promise.resolve({ cidade: c.slug }) });
          assert.equal('robots' in meta, false, c.slug);
          assert.equal(meta.alternates.canonical, cidadeUrl(c.slug));
        }
        const consulta = espia();
        assert.equal((await noindexLib.cidadesComNoindex(todos, { consulta })).size, 0);
        assert.equal(consulta.chamadas.length, 0);
      });
    }
  } finally { console.warn = warn; console.error = err; }
});

test('indexação: override por env (SEO_NOINDEX_CIDADES=lista) aplica noindex, follow só às listadas, mantendo 200 e canonical', async () => {
  const page = require('../src/app/pedreiro-em/[cidade]/page.tsx');
  const err = console.error; console.error = () => {};
  try {
  await comEnv({ SEO_NOINDEX_CIDADES: 'lista', SEO_NOINDEX_CIDADES_LISTA: ' Osasco-SP, curitiba-pr ,,nao-existe' }, async () => {
    for (const slug of ['osasco-sp', 'curitiba-pr']) {
      const meta = await page.generateMetadata({ params: Promise.resolve({ cidade: slug }) });
      assert.deepEqual(meta.robots, { index: false, follow: true });
      assert.equal(meta.alternates.canonical, cidadeUrl(slug));
      assert.ok(meta.title.absolute.startsWith('Pedreiro em '));
    }
    assert.equal('robots' in await page.generateMetadata({ params: Promise.resolve({ cidade: 'sao-paulo-sp' }) }), false);
    const html = render(await page.default({ params: Promise.resolve({ cidade: 'osasco-sp' }) }));
    assert.match(html, /Calcule sua obra em Osasco/);

    const sitemap = await require('../src/app/sitemap.ts').default();
    assert.equal(sitemap.length, 867 + 2 + require('../src/lib/materiais-kit/conteudo.ts').KITS_LISTA.length + 27 - 2 + require('../src/lib/quantidades/index.ts').QUANTIDADES.length);
    assert.equal(new Set(sitemap.map(x => x.url)).size, sitemap.length);
    assert.ok(!sitemap.some(x => x.url === cidadeUrl('osasco-sp') || x.url === cidadeUrl('curitiba-pr')));
    assert.ok(sitemap.some(x => x.url === cidadeUrl('sao-paulo-sp')));

    const consulta = espia();
    assert.deepEqual([...await noindexLib.cidadesComNoindex(CIDADES.map(c => c.slug), { consulta })].sort(), ['curitiba-pr', 'osasco-sp']);
    assert.equal(consulta.chamadas.length, 0);
  });
  } finally { console.error = err; }
});

test('noindex de cidades: SEO_INDEX_CIDADES_SEMPRE vence a lista e a regra sem conteúdo', async () => {
  const env = { SEO_NOINDEX_CIDADES: 'lista', SEO_NOINDEX_CIDADES_LISTA: 'osasco-sp,curitiba-pr', SEO_INDEX_CIDADES_SEMPRE: 'OSASCO-SP' };
  assert.equal(await noindexLib.deveNoindexCidade('osasco-sp', { env }), false);
  assert.equal(await noindexLib.deveNoindexCidade('curitiba-pr', { env }), true);
  const consulta = espia();
  const semConteudo = { ...env, SEO_NOINDEX_CIDADES: 'sem-conteudo' };
  assert.equal(await noindexLib.deveNoindexCidade('osasco-sp', { env: semConteudo, consulta }), false);
  assert.equal(consulta.chamadas.length, 0);
  await comEnv(env, async () => {
    const page = require('../src/app/pedreiro-em/[cidade]/page.tsx');
    assert.equal('robots' in await page.generateMetadata({ params: Promise.resolve({ cidade: 'osasco-sp' }) }), false);
  });
});

test('noindex de cidades: modo sem-conteudo usa a consulta, com lista forçada e proteção', async () => {
  const env = { SEO_NOINDEX_CIDADES: 'sem-conteudo' };
  let consulta = espia(new Set(['sao-paulo-sp']));
  assert.deepEqual([...await noindexLib.cidadesComNoindex(['sao-paulo-sp', 'osasco-sp'], { env, consulta })], ['osasco-sp']);
  assert.deepEqual(consulta.chamadas, [['sao-paulo-sp', 'osasco-sp']]);

  consulta = espia(new Set(['sao-paulo-sp']));
  const forcada = await noindexLib.cidadesComNoindex(['sao-paulo-sp', 'osasco-sp'], { env: { ...env, SEO_NOINDEX_CIDADES_LISTA: 'sao-paulo-sp' }, consulta });
  assert.deepEqual([...forcada].sort(), ['osasco-sp', 'sao-paulo-sp']);
  assert.deepEqual(consulta.chamadas, [['osasco-sp']]);

  consulta = espia(new Set(['sao-paulo-sp']));
  const protegida = await noindexLib.cidadesComNoindex(['sao-paulo-sp', 'osasco-sp'], { env: { ...env, SEO_INDEX_CIDADES_SEMPRE: 'osasco-sp' }, consulta });
  assert.equal(protegida.size, 0);
  assert.deepEqual(consulta.chamadas, [['sao-paulo-sp']]);
});

test('noindex de cidades: falha ao consultar o banco mantém index (fail-safe), salvo lista forçada', async () => {
  const env = { SEO_NOINDEX_CIDADES: 'sem-conteudo', SEO_NOINDEX_CIDADES_LISTA: 'curitiba-pr' };
  const erro = console.error; console.error = () => {};
  try {
    const lanca = () => { throw new Error('banco fora'); };
    const rejeita = async () => { throw new Error('timeout'); };
    for (const consulta of [lanca, rejeita]) {
      const r = await noindexLib.cidadesComNoindex(['sao-paulo-sp', 'osasco-sp', 'curitiba-pr'], { env, consulta });
      assert.deepEqual([...r], ['curitiba-pr']);
      assert.equal(await noindexLib.deveNoindexCidade('osasco-sp', { env, consulta }), false);
    }
  } finally { console.error = erro; }
});

test('noindex de cidades: listas normalizadas aceitam só slugs de cidade existentes', () => {
  const cfg = noindexLib.lerConfigNoindex({
    SEO_NOINDEX_CIDADES: ' LISTA ',
    SEO_NOINDEX_CIDADES_LISTA: ' Osasco-SP ,, ,nao-existe,osasco-sp/jardim-rosa,curitiba-pr',
    SEO_INDEX_CIDADES_SEMPRE: 'SAO-PAULO-SP,',
  });
  assert.equal(cfg.modo, 'lista');
  assert.deepEqual([...cfg.lista].sort(), ['curitiba-pr', 'osasco-sp']);
  assert.deepEqual([...cfg.sempre], ['sao-paulo-sp']);
  assert.equal(noindexLib.lerConfigNoindex({}).modo, 'off');
});

test('indexação: sitemap é dinâmico (reflete runtime/disjuntor, sem ISR); a página de cidade é force-dynamic sem ISR', () => {
  // Fase 13: o sitemap decide a indexação em runtime (indexavel + disjuntor), então é force-dynamic,
  // nunca ISR (revalidate) — reflete mudanças de sinais e do disjuntor sem redeploy.
  const sitemap = fs.readFileSync('src/app/sitemap.ts', 'utf8');
  assert.match(sitemap, /export const dynamic\s*=\s*["']force-dynamic["']/, 'sitemap deve ser force-dynamic');
  assert.doesNotMatch(sitemap, /export const revalidate\b/, 'sitemap não deve usar ISR');
  assert.equal(require('../src/app/sitemap.ts').dynamic, 'force-dynamic');
  assert.equal(require('../src/app/sitemap.ts').revalidate, undefined);
  // A página de cidade mostra o estado da cobrança e por isso lê o ambiente a cada requisição
  // (fase 3b): force-dynamic, nunca ISR (revalidate). O noindex (off por padrão) continua sem mudar nada.
  const fonte = fs.readFileSync('src/app/pedreiro-em/[cidade]/page.tsx', 'utf8');
  assert.match(fonte, /export const dynamic\s*=\s*["']force-dynamic["']/, 'página de cidade deve ser force-dynamic');
  assert.doesNotMatch(fonte, /export const revalidate\b/, 'página de cidade não deve usar ISR');
  const page = require('../src/app/pedreiro-em/[cidade]/page.tsx');
  assert.equal(page.dynamic, 'force-dynamic');
  assert.equal(page.revalidate, undefined);
});

test('noindex de cidades: consulta lenta cai no fail-safe (index)', async () => {
  const env = { SEO_NOINDEX_CIDADES: 'sem-conteudo' };
  const erro = console.error; console.error = () => {};
  try {
    const lenta = () => new Promise(resolve => setTimeout(() => resolve(new Set()), 1000));
    const r = await noindexLib.cidadesComNoindex(['sao-paulo-sp', 'osasco-sp'], { env, consulta: lenta, timeoutMs: 20 });
    assert.equal(r.size, 0);
  } finally { console.error = erro; }
});

test('noindex de cidades: banco vazio (nenhuma cidade com conteúdo) é anomalia e mantém index', async () => {
  const env = { SEO_NOINDEX_CIDADES: 'sem-conteudo', SEO_NOINDEX_CIDADES_LISTA: 'curitiba-pr' };
  const todos = CIDADES.map(c => c.slug);
  const erros = []; const erro = console.error; console.error = (...a) => erros.push(a.join(' '));
  try {
    const vazio = await noindexLib.cidadesComNoindex(todos, { env, consulta: espia(new Set()) });
    assert.deepEqual([...vazio], ['curitiba-pr']);
    assert.equal(erros.length, 1);
    assert.match(erros[0], /anomalia/);
    // Poucas cidades consultadas sem conteúdo é um resultado legítimo, não anomalia.
    const poucas = await noindexLib.cidadesComNoindex(['sao-paulo-sp', 'osasco-sp'], { env, consulta: espia(new Set()) });
    assert.deepEqual([...poucas].sort(), ['osasco-sp', 'sao-paulo-sp']);
    // Com algum conteúdo, as demais recebem noindex normalmente.
    const algum = await noindexLib.cidadesComNoindex(todos, { env, consulta: espia(new Set(['sao-paulo-sp'])) });
    assert.equal(algum.size, todos.length - 1);
    assert.equal(algum.has('sao-paulo-sp'), false);
  } finally { console.error = erro; }
});

test('noindex de cidades: slug de bairro é normalizado para a cidade', () => {
  assert.equal(noindexLib.cidadeDoTerritorio('osasco-sp/jardim-rosa'), 'osasco-sp');
  assert.equal(noindexLib.cidadeDoTerritorio('osasco-sp'), 'osasco-sp');
});
