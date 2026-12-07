/* eslint-disable @typescript-eslint/no-require-imports -- Harness CJS instala transpiler antes de carregar os módulos TS/TSX. */
// Monetização: desligada por padrão, ligada só por variável; sem rede e sem banco.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
for (const ext of ['.ts', '.tsx']) require.extensions[ext] = (mod, file) => {
  mod._compile(ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true,
  } }).outputText, file);
};
process.env.OFICIO_SLUG = 'pedreiro';
global.fetch = () => { throw new Error('monetização: nenhum teste pode usar a rede'); };
const render = c => renderToStaticMarkup(c);
const ROOT = path.join(__dirname, '..');
const VARS = ['ADSENSE_ENABLED', 'NEXT_PUBLIC_ADSENSE_CLIENT', 'NEXT_PUBLIC_ADSENSE_SLOT', 'AFILIADO_ML_MATT_TOOL', 'AFILIADO_ML_MATT_WORD', 'AFILIADO_AMAZON_TAG', 'TAG_AMAZON', 'MEDICAO_ORIGEM_ENABLED'];
async function comEnv(vars, fn) {
  for (const k of VARS) delete process.env[k];
  Object.assign(process.env, vars);
  try { return await fn(); } finally { for (const k of VARS) delete process.env[k]; }
}
const LIGADO = {
  ADSENSE_ENABLED: 'true', NEXT_PUBLIC_ADSENSE_CLIENT: 'ca-pub-1234567890123456', NEXT_PUBLIC_ADSENSE_SLOT: '1234567890',
  AFILIADO_ML_MATT_TOOL: '12345678', AFILIADO_ML_MATT_WORD: 'pedreirosbr', AFILIADO_AMAZON_TAG: 'pedreirosbr-20', MEDICAO_ORIGEM_ENABLED: 'true',
};
const cfgLib = require('../src/lib/monetizacao/config.ts');
const afil = require('../src/lib/monetizacao/afiliados.ts');
const { QUANTIDADES, getQuantidade, padroes } = require('../src/lib/quantidades/index.ts');
const { CONTEUDO_QUANTIDADE } = require('../src/lib/quantidades/conteudo.ts');
const { CONTEUDO_SERVICO } = require('../src/lib/conteudo/servicos.ts');
const { getOficioAtivo, SITE_URL } = require('../src/oficios/index.ts');

test('tudo desligado por padrão: sem variável não há anúncio, afiliado, banner nem medição', async () => {
  await comEnv({}, async () => {
    const c = cfgLib.lerConfigMonetizacao();
    assert.deepEqual(c, { adsense: { ativo: false, client: null, slot: null }, afiliados: { mercadoLivre: null, amazon: null, ativo: false }, medicao: false, bannerNecessario: false });
    assert.equal(cfgLib.linhaAdsTxt(), null);
    const { AdSlot } = require('../src/components/AdSlot.tsx');
    assert.equal(render(React.createElement(AdSlot, { posicao: 'meio' })), '');
    const { GET } = require('../src/app/ads.txt/route.ts');
    assert.equal((await GET()).status, 404);
    const page = require('../src/app/calculadoras/[slug]/page.tsx');
    for (const slug of ['concreto', 'reboco']) {
      const html = render(await page.default({ params: Promise.resolve({ slug }) }));
      assert.doesNotMatch(html, /adsbygoogle|googlesyndication|google-adsense-account|Publicidade|Materiais para esta obra/);
    }
    const layout = fs.readFileSync(path.join(ROOT, 'src/app/layout.tsx'), 'utf8');
    assert.doesNotMatch(layout, /googlesyndication/);
  });
});

test('valores inválidos são ignorados, nunca ligam nada pela metade', async () => {
  const c = cfgLib.lerConfigMonetizacao({
    ADSENSE_ENABLED: 'true', NEXT_PUBLIC_ADSENSE_CLIENT: 'pub-123', NEXT_PUBLIC_ADSENSE_SLOT: 'abc',
    AFILIADO_ML_MATT_TOOL: '12 3', AFILIADO_ML_MATT_WORD: 'ok', AFILIADO_AMAZON_TAG: 'a b', MEDICAO_ORIGEM_ENABLED: 'sim',
  });
  assert.equal(c.adsense.ativo, false);
  assert.equal(c.afiliados.ativo, false);
  assert.equal(c.medicao, false);
  // Flag ligada sem o ID do bloco: não anuncia.
  assert.equal(cfgLib.lerConfigMonetizacao({ ADSENSE_ENABLED: 'true', NEXT_PUBLIC_ADSENSE_CLIENT: 'ca-pub-1234567890123456' }).adsense.ativo, false);
  // Só o Mercado Livre, só a Amazon e a variável antiga.
  assert.equal(cfgLib.lerConfigMonetizacao({ AFILIADO_ML_MATT_TOOL: '1', AFILIADO_ML_MATT_WORD: 'x' }).afiliados.amazon, null);
  assert.deepEqual(cfgLib.lerConfigMonetizacao({ TAG_AMAZON: 'antiga-20' }).afiliados.amazon, { tag: 'antiga-20' });
  assert.equal(cfgLib.lerConfigMonetizacao({ AFILIADO_ML_MATT_TOOL: '1' }).afiliados.mercadoLivre, null);
});

test('/ads.txt sai da env: linha do Google com o ID do editor, mesmo com a flag de anúncio desligada', async () => {
  await comEnv({ NEXT_PUBLIC_ADSENSE_CLIENT: 'ca-pub-1234567890123456' }, async () => {
    const { GET } = require('../src/app/ads.txt/route.ts');
    const r = await GET();
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type'), /^text\/plain/);
    assert.equal(await r.text(), 'google.com, pub-1234567890123456, DIRECT, f08c47fec0942fa0\n');
    // Meta de verificação no layout (sem script): lida da mesma config.
    assert.match(fs.readFileSync(path.join(ROOT, 'src/app/layout.tsx'), 'utf8'), /"google-adsense-account": monetizacao\.adsense\.client/);
  });
});

test('anúncio ligado: renderiza o componente de cliente, mas sem aceite não há script, nem espaço', async () => {
  await comEnv(LIGADO, async () => {
    const { AdSlot } = require('../src/components/AdSlot.tsx');
    // O servidor monta o bloco, mas ele só aparece no navegador, depois do aceite de publicidade.
    assert.equal(render(React.createElement(AdSlot, { posicao: 'meio' })), '');
    assert.equal(render(React.createElement(AdSlot, { posicao: 'meio', indexavel: false })), '');
    const page = require('../src/app/calculadoras/[slug]/page.tsx');
    const html = render(await page.default({ params: Promise.resolve({ slug: 'tijolos-e-blocos' }) }));
    assert.doesNotMatch(html, /googlesyndication|<ins|Publicidade/);
    // O ID do editor entra na página só como props do componente de cliente (para carregar depois do aceite).
    assert.equal(cfgLib.lerConfigMonetizacao().bannerNecessario, true);
  });
});

test('posicionamento: anúncio nunca na home, na cidade nem perto do formulário; sempre depois de blocos de texto', () => {
  for (const f of ['src/app/page.tsx', 'src/app/pedreiro-em/[cidade]/page.tsx', 'src/components/Calculadora.tsx', 'src/components/CalculadoraQuantidade.tsx', 'src/components/OrcamentoForm.tsx', 'src/components/CadastroProfissional.tsx']) {
    assert.doesNotMatch(fs.readFileSync(path.join(ROOT, f), 'utf8'), /AdSlot/, f);
  }
  const src = fs.readFileSync(path.join(ROOT, 'src/app/calculadoras/[slug]/page.tsx'), 'utf8');
  for (const trecho of src.split('<AdSlot').slice(0, -1)) {
    // O que vem imediatamente antes de cada anúncio é um bloco de texto, não o formulário.
    const antes = trecho.trimEnd();
    assert.ok(/<\/section>\s*(\{\/\*[^]*?\*\/\})?$/.test(antes) || /<DicasDeUso[^]*\/>\}?$/.test(antes), `anúncio colado ao formulário: ${antes.slice(-80)}`);
    assert.doesNotMatch(antes.slice(-120), /<Calculadora/);
  }
});

test('consentimento: sem escolha, vencido ou de outra versão = sem decisão; nada opcional antes do aceite', () => {
  const c = require('../src/lib/monetizacao/consentimento.ts');
  const agora = 1_800_000_000_000;
  const ok = JSON.stringify({ v: 1, ts: agora - 1000, medicao: true, publicidade: false, oferecidas: ['medicao'] });
  assert.deepEqual(c.interpretarConsentimento(ok, agora), { v: 1, ts: agora - 1000, medicao: true, publicidade: false, oferecidas: ['medicao'] });
  assert.equal(c.interpretarConsentimento(null, agora), null);
  assert.equal(c.interpretarConsentimento('lixo', agora), null);
  assert.equal(c.interpretarConsentimento(JSON.stringify({ v: 2, ts: agora, medicao: true }), agora), null);
  assert.equal(c.interpretarConsentimento(JSON.stringify({ v: 1, ts: agora - 181 * 86400000, medicao: true }), agora), null);
  assert.equal(c.interpretarConsentimento(JSON.stringify({ v: 1, ts: agora + 3_600_000, medicao: true }), agora), null);
  // Valores que não são exatamente true não valem como aceite.
  assert.equal(c.interpretarConsentimento(JSON.stringify({ v: 1, ts: agora, medicao: 'true', publicidade: 1 }), agora).medicao, false);
  // Categoria nova ligada depois: o banner volta a perguntar.
  const so = c.interpretarConsentimento(ok, agora);
  assert.equal(c.cobreCategorias(so, { medicao: true, publicidade: false }), true);
  assert.equal(c.cobreCategorias(so, { medicao: true, publicidade: true }), false);
  assert.equal(c.cobreCategorias(null, { medicao: true, publicidade: false }), false);
  // No servidor (e na primeira renderização) nada aparece: banner, anúncio e medição.
  const { ConsentimentoCookies } = require('../src/components/ConsentimentoCookies.tsx');
  const { AnuncioAdSense } = require('../src/components/AnuncioAdSense.tsx');
  const { MedicaoTrafego } = require('../src/components/MedicaoTrafego.tsx');
  assert.equal(render(React.createElement(ConsentimentoCookies, { medicao: true, publicidade: true })), '');
  assert.equal(render(React.createElement(AnuncioAdSense, { client: 'ca-pub-1234567890123456', slot: '1234567890', posicao: 'meio' })), '');
  assert.equal(render(React.createElement(MedicaoTrafego)), '');
});

test('afiliados: links de busca com tag, rel patrocinado e aviso junto; sem tag o bloco não existe', async () => {
  const { MateriaisParaObra } = require('../src/components/MateriaisParaObra.tsx');
  const ml = { tool: '12345678', word: 'pedreirosbr' };
  const amazon = { tag: 'pedreirosbr-20' };
  assert.equal(afil.linkMercadoLivre('bloco cerâmico 11,5x19x29', ml), 'https://lista.mercadolivre.com.br/bloco-ceramico-11-5x19x29?matt_tool=12345678&matt_word=pedreirosbr');
  assert.equal(afil.linkAmazon('cimento CP II 50kg', amazon), 'https://www.amazon.com.br/s?k=cimento+CP+II+50kg&tag=pedreirosbr-20');
  assert.equal(afil.termoDeBusca('Cimento CP-II (sacos 50kg)'), 'cimento cp-ii 50kg');
  const materiais = [{ rotulo: 'Cimento', termo: 'cimento CP II 50kg', quantidade: '7 sacos' }];
  const html = render(React.createElement(MateriaisParaObra, { materiais, afiliados: { mercadoLivre: ml, amazon, ativo: true }, calculadora: 'concreto' }));
  assert.match(html, /Materiais para esta obra/);
  assert.match(html, /Links de afiliado/);
  assert.match(html, /Como Associado da Amazon/);
  const links = html.match(/<a [^>]*>/g);
  assert.equal(links.length, 2);
  for (const a of links) { assert.match(a, /rel="sponsored nofollow noopener noreferrer"/); assert.match(a, /target="_blank"/); }
  // Só Amazon: um link por item. Sem nada: vazio. Sem material: vazio.
  assert.equal(render(React.createElement(MateriaisParaObra, { materiais, afiliados: { mercadoLivre: null, amazon, ativo: true }, calculadora: 'concreto' })).match(/<a /g).length, 1);
  assert.equal(render(React.createElement(MateriaisParaObra, { materiais, afiliados: { mercadoLivre: null, amazon: null, ativo: false }, calculadora: 'concreto' })), '');
  assert.equal(render(React.createElement(MateriaisParaObra, { materiais: [], afiliados: { mercadoLivre: ml, amazon, ativo: true }, calculadora: 'concreto' })), '');
});

test('materiais saem do resultado de cada calculadora: termos claros, sem preço, e vazio onde não há o que comprar online', () => {
  const { materiaisDaQuantidade, materiaisDoServico } = require('../src/lib/monetizacao/materiais.ts');
  const esperadoVazio = new Set(['inclinacao-de-telhado', 'escada', 'metros-quadrados']);
  for (const calc of QUANTIDADES) {
    const v = padroes(calc);
    const m = materiaisDaQuantidade(calc.slug, v, calc.calcular(v));
    if (esperadoVazio.has(calc.slug)) { assert.equal(m.length, 0, calc.slug); continue; }
    assert.ok(m.length >= 1, calc.slug);
    for (const item of m) {
      assert.ok(item.termo.length >= 3 && item.termo.length <= 80, `${calc.slug}: ${item.termo}`);
      assert.doesNotMatch(item.termo + (item.quantidade ?? ''), /R\$|NaN|undefined/);
    }
  }
  const concreto = getQuantidade('concreto');
  const r = concreto.calcular(padroes(concreto));
  assert.equal(materiaisDaQuantidade('concreto', padroes(concreto), r)[0].quantidade, '15 sacos de 50 kg');
  const tijolos = getQuantidade('tijolos-e-blocos');
  assert.equal(materiaisDaQuantidade('tijolos-e-blocos', { ...padroes(tijolos), peca: 'concreto-14x19x39' }, tijolos.calcular(padroes(tijolos)))[0].termo, 'bloco de concreto 14x19x39');
  const { calcularServico } = require('../src/lib/calc/servico.ts');
  const { getUF } = require('../src/lib/data/ufs.ts');
  const reboco = getOficioAtivo().servicos.find(s => s.slug === 'reboco');
  const res = calcularServico(reboco, { area: 40, acabamento: 'liso' }, getUF('SP'));
  const m = materiaisDoServico(res);
  assert.ok(m.length >= 3 && m.length <= 5);
  assert.ok(m.some(x => x.termo === 'cimento CP II 50kg'));
});

test('medição: o servidor só aceita campos conhecidos, em formato conhecido, e não guarda IP nem identificador', () => {
  const { sanitizarEventoTrafego } = require('../src/lib/monetizacao/trafego.ts');
  const ok = sanitizarEventoTrafego({ tipo: 'visita', pagina: '/calculadoras/concreto?utm_source=x#a', origem: 'Google', meio: 'cpc', campanha: 'Natal 2026', referrerHost: 'www.google.com', parceiro: 'amazon', item: 'x', calculadora: 'concreto', ip: '1.2.3.4', userAgent: 'x' });
  assert.deepEqual(ok, { tipo: 'visita', pagina: '/calculadoras/concreto', origem: 'google', meio: 'cpc', campanha: 'natal 2026', referrerHost: 'www.google.com', parceiro: null, item: null, calculadora: 'concreto' });
  assert.equal('ip' in ok, false);
  const clique = sanitizarEventoTrafego({ tipo: 'clique_afiliado', pagina: '/calculadoras/concreto', parceiro: 'mercadolivre', item: 'cimento cp ii 50kg', calculadora: 'concreto' });
  assert.equal(clique.parceiro, 'mercadolivre'); assert.equal(clique.item, 'cimento cp ii 50kg');
  assert.equal(sanitizarEventoTrafego({ tipo: 'clique_afiliado', pagina: '/', parceiro: 'outra-loja' }).parceiro, null);
  // Recusa: tipo desconhecido, página fora do formato, corpo que não é objeto.
  for (const ruim of [null, [], 'x', { tipo: 'pageview', pagina: '/' }, { tipo: 'visita', pagina: 'https://evil.example/' }, { tipo: 'visita', pagina: '/a b' }, { tipo: 'visita' }]) assert.equal(sanitizarEventoTrafego(ruim), null);
  // Campos fora do formato viram null, sem derrubar o evento; referrer do próprio site é descartado.
  const sujo = sanitizarEventoTrafego({ tipo: 'visita', pagina: '/', origem: '<script>', meio: 'x'.repeat(200), referrerHost: 'pedreirosbr.com.br', calculadora: 'nao-existe' });
  assert.deepEqual([sujo.origem, sujo.meio, sujo.referrerHost, sujo.calculadora], [null, null, null, null]);
});

test('conteúdo das calculadoras: perguntas e dicas em todas, sem repetição entre páginas, números conferidos na própria conta', () => {
  const respostas = new Set();
  for (const calc of QUANTIDADES) {
    const c = CONTEUDO_QUANTIDADE[calc.slug];
    assert.ok(c && c.faq.length >= 3 && c.dicas.length >= 2, calc.slug);
    for (const f of [...c.faq]) {
      assert.ok(f.pergunta.endsWith('?') && f.resposta.length > 80, `${calc.slug}: ${f.pergunta}`);
      assert.ok(!respostas.has(f.resposta), `resposta repetida: ${f.pergunta}`);
      respostas.add(f.resposta);
      assert.doesNotMatch(f.resposta, /R\$|garantid|melhor preço|segundo estudos|pesquisa mostra/i);
    }
  }
  for (const s of getOficioAtivo().servicos) {
    const c = CONTEUDO_SERVICO[s.slug];
    assert.ok(c && c.faq.length >= 3 && c.comoCalcular.length >= 3 && c.dicas.length >= 2, s.slug);
  }
  const rodar = (slug, mudar = {}) => { const q = getQuantidade(slug); return q.calcular({ ...padroes(q), ...mudar }); };
  const linha = (r, rotulo) => r.linhas.find(l => l.rotulo === rotulo).valor;
  // tijolos: peças por m² citadas no texto
  assert.equal(linha(rodar('tijolos-e-blocos'), 'Peças por m²'), '25');
  assert.equal(linha(rodar('tijolos-e-blocos', { peca: 'ceramico-9x19x29' }), 'Peças por m²'), '16,7');
  assert.equal(linha(rodar('tijolos-e-blocos', { peca: 'concreto-14x19x39' }), 'Peças por m²'), '12,5');
  // concreto: 2 m³ + 5% = 2,1 m³ e 350 kg/m³ = 7 sacos por m³
  assert.equal(rodar('concreto').principal.valor, '2,1 m³');
  assert.equal(linha(rodar('concreto', { comprimento: 1, largura: 1, espessura: 100, perda: 0 }), 'Cimento estimado'), '7 sacos de 50 kg');
  // pisos: 20 m² + 10% = 22 m², caixas de 2,5 m² = 9
  assert.equal(rodar('pisos-e-azulejos').principal.valor, '22 m²');
  assert.equal(linha(rodar('pisos-e-azulejos'), 'Caixas'), '9 caixas');
  // telhas: fator 1,044 com 30%
  assert.match(linha(rodar('telhas'), 'Área inclinada do telhado'), /fator 1,044/);
  // inclinação: 30% = 16,7° e 100% = 45°
  assert.equal(rodar('inclinacao-de-telhado').principal.valor, '30% (16,7°)');
  assert.match(rodar('inclinacao-de-telhado', { inclinacao: 100 }).principal.valor, /\(45°\)/);
  // escada: 280 / 17,5 = 16 espelhos, piso de 29 cm
  assert.equal(rodar('escada').principal.valor, '16 espelhos de 17,5 cm');
  assert.equal(linha(rodar('escada'), 'Profundidade de cada piso'), '29 cm');
  // drywall: 1,2 x 2,4 = 2,88 m²
  assert.ok(Math.abs(1 / (1.2 * 2.4) - 0.347) < 0.001);
  // areia: 5 x 4 x 5 cm = 1 m³ + 10% = 1,1 m³; 1 m³ = 55,6 latas
  assert.equal(rodar('areia-brita-e-terra').principal.valor, '1,1 m³');
  assert.equal((1000 / 18).toFixed(1), '55.6');
  // contrapiso: 20 m² x 3 cm = 0,6 m³ + 5% = 0,63 m³ (arredondado a 2 casas na página)
  assert.equal(rodar('contrapiso').principal.valor, '0,63 m³');
  assert.equal(linha(rodar('contrapiso', { caimento: 1, distancia: 3 }), 'Espessura no ponto mais alto'), '6 cm');
  // forro: perímetro 4 x 3 = 14 m
  assert.match(linha(rodar('forro-pvc'), 'Rodaforro'), /^14 m/);
  // cerca: 50 m / 2,5 = 21 mourões; 5 fios x 50 m + 5% = 263 m
  assert.equal(rodar('cerca').principal.valor, '21 mourões');
  assert.match(rodar('cerca').linhas[0].valor, /^263 m$/);
  // serviços: coeficientes citados existem no motor
  const { calcReboco, calcMuro, calcPintura, calcTelhado } = require('../src/lib/calc/engines.ts');
  const { getUF } = require('../src/lib/data/ufs.ts');
  const sp = getUF('SP');
  const rb = calcReboco(100, 1, sp);
  assert.equal(rb.materiais[0].quantidade, 20); // 10 kg/m² ÷ 50 kg
  assert.equal(rb.materiais[1].quantidade, 3); // 0,03 m³/m²
  assert.equal(calcMuro(10, 1, 1, sp).materiais[0].quantidade, 130); // 13 blocos/m²
  assert.equal(calcMuro(10, 1, 1.15, sp).materiais[0].quantidade, 167); // 16,7 tijolos/m²
  assert.equal(calcPintura(60, 2, 1, sp).materiais[0].quantidade, 1); // 12 L = 1 lata de 18 L
  const tel = calcTelhado(100, 1, sp);
  assert.ok(Math.abs(tel.materiais[0].quantidade - 16 * Math.sqrt(1 + 0.35 ** 2) * 100) < 0.1); // 16 telhas por m² de telhado
  assert.ok(Math.abs(Math.sqrt(1 + 0.35 ** 2) - 1.06) < 0.001);
});

test('páginas de calculadora: FAQ e HowTo no schema batem com o texto visível, canonical próprio e sitemap coerente', async () => {
  const page = require('../src/app/calculadoras/[slug]/page.tsx');
  for (const calc of QUANTIDADES) {
    const html = render(await page.default({ params: Promise.resolve({ slug: calc.slug }) }));
    assert.match(html, /"@type":"FAQPage"/);
    assert.match(html, /"@type":"HowTo"/);
    for (const f of CONTEUDO_QUANTIDADE[calc.slug].faq) {
      assert.ok(html.includes(JSON.stringify(f.resposta).slice(1, -1)), `${calc.slug}: schema`);
      const visivel = f.resposta.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#x27;');
      assert.ok(html.includes(`>${visivel}</dd>`), `${calc.slug}: resposta visível`);
    }
    for (const passo of calc.comoCalculamos) assert.ok(html.includes(JSON.stringify(passo).slice(1, -1)), `${calc.slug}: passo no HowTo`);
    assert.equal((await page.generateMetadata({ params: Promise.resolve({ slug: calc.slug }) })).alternates.canonical, `${SITE_URL}/calculadoras/${calc.slug}`);
  }
  const sitemap = await require('../src/app/sitemap.ts').default();
  assert.ok(sitemap.some(x => x.url === `${SITE_URL}/politica-de-cookies`));
  assert.equal(new Set(sitemap.map(x => x.url)).size, sitemap.length);
  const cookies = require('../src/app/politica-de-cookies/page.tsx');
  assert.equal(cookies.metadata.alternates.canonical, '/politica-de-cookies');
});

test('cidades: bloco "em números" é próprio de cada cidade e não repete texto entre cidades', async () => {
  const page = require('../src/app/pedreiro-em/[cidade]/page.tsx');
  const trechos = new Set();
  for (const slug of ['osasco-sp', 'campinas-sp', 'curitiba-pr']) {
    const html = render(await page.default({ params: Promise.resolve({ cidade: slug }) }));
    const bloco = html.slice(html.indexOf(' em números'), html.indexOf(' em números') + 600);
    assert.match(bloco, /habitantes \(estimativa do IBGE para 2024/);
    assert.ok(!trechos.has(bloco), slug);
    trechos.add(bloco);
  }
});

test('textos legais: privacidade, cookies e termos citam AdSense, afiliados e medição, e o rodapé liga à política de cookies', () => {
  const priv = render(React.createElement(require('../src/app/politica-de-privacidade/page.tsx').default));
  assert.match(priv, /Google AdSense/); assert.match(priv, /afiliado/); assert.match(priv, /13 meses/); assert.match(priv, /politica-de-cookies/);
  const ck = render(React.createElement(require('../src/app/politica-de-cookies/page.tsx').default));
  assert.match(ck, /pbr_consentimento/); assert.match(ck, /Google AdSense/); assert.match(ck, /Mercado Livre e Amazon/); assert.match(ck, /Hoje não há anúncios nem medição ativos/);
  assert.match(render(React.createElement(require('../src/app/termos/page.tsx').default)), /links de afiliados/);
  assert.match(fs.readFileSync(path.join(ROOT, 'src/app/layout.tsx'), 'utf8'), /politica-de-cookies/);
});

/* ---------- PB-12: otimização dos links de afiliado ---------- */

/** Percorre a árvore de elementos React (sem renderizar) e devolve os elementos de um componente. */
function achar(no, nome, saida = []) {
  if (Array.isArray(no)) { no.forEach(n => achar(n, nome, saida)); return saida; }
  if (!no || typeof no !== 'object' || !no.props) return saida;
  if (typeof no.type === 'function' && no.type.name === nome) saida.push(no);
  achar(no.props.children, nome, saida);
  return saida;
}

test('afiliados chegam à home, às páginas de cidade e ao /quanto-cobrar, como em /calculadoras/[slug]', async () => {
  const paginas = {
    home: async () => require('../src/app/page.tsx').default(),
    quanto: async () => require('../src/app/quanto-cobrar/page.tsx').default(),
    calculadora: async () => require('../src/app/calculadoras/[slug]/page.tsx').default({ params: Promise.resolve({ slug: 'reboco' }) }),
  };
  const { CIDADES } = require('../src/lib/data/cidades.ts');
  const cidade = require('../src/app/pedreiro-em/[cidade]/page.tsx');
  paginas.cidade = async () => cidade.default({ params: Promise.resolve({ cidade: CIDADES[0].slug }) });
  // Ligado: toda página que tem calculadora de serviço entrega `afiliados` ativo a ela.
  await comEnv(LIGADO, async () => {
    for (const [nome, f] of Object.entries(paginas)) {
      const arvore = await f();
      const alvo = nome === 'cidade' ? achar(arvore, 'CalculadoraCidade') : achar(arvore, 'Calculadora');
      assert.ok(alvo.length >= 1, `${nome}: calculadora não encontrada`);
      for (const el of alvo) {
        assert.equal(el.props.afiliados?.ativo, true, nome);
        assert.deepEqual(el.props.afiliados.mercadoLivre, { tool: '12345678', word: 'pedreirosbr' }, nome);
      }
    }
  });
  // Desligado: o prop existe, mas inativo, e o bloco não nasce.
  await comEnv({}, async () => {
    for (const [nome, f] of Object.entries(paginas)) {
      const arvore = await f();
      const alvo = nome === 'cidade' ? achar(arvore, 'CalculadoraCidade') : achar(arvore, 'Calculadora');
      for (const el of alvo) assert.equal(el.props.afiliados?.ativo, false, nome);
    }
  });
  // A calculadora da cidade repassa `afiliados` à calculadora de serviço.
  const fonte = fs.readFileSync(path.join(ROOT, 'src/components/CalculadoraCidade.tsx'), 'utf8');
  assert.match(fonte, /<Calculadora [^>]*afiliados=\{afiliados\}/);
});

test('etiqueta (matt_word) por calculadora: padrão é a da configuração, e a etiqueta própria só vale se for válida', () => {
  const ml = { tool: '12345678', word: 'pedreirosbr' };
  assert.deepEqual(afil.ETIQUETA_POR_CALCULADORA, {}); // hoje todo link usa a etiqueta da env
  const url = (calc, mapa) => afil.linkMercadoLivre('cimento CP II 50kg', ml, calc, mapa);
  assert.equal(url('reboco'), 'https://lista.mercadolivre.com.br/cimento-cp-ii-50kg?matt_tool=12345678&matt_word=pedreirosbr');
  assert.equal(url(undefined), url('reboco'));
  assert.match(url('reboco', { reboco: 'pbr-reboco' }), /matt_word=pbr-reboco$/);
  assert.match(url('muro', { reboco: 'pbr-reboco' }), /matt_word=pedreirosbr$/); // outra calculadora: padrão
  assert.match(url('reboco', { reboco: 'tem espaço&x=1' }), /matt_word=pedreirosbr$/); // inválida: ignorada
  assert.equal(afil.etiquetaMercadoLivre('reboco', ml, { reboco: 'ok_1' }), 'ok_1');
});

test('bloco de materiais: botão claro por item, alvo de toque de 44 px, aviso junto, rel e nova aba preservados', () => {
  const { MateriaisParaObra } = require('../src/components/MateriaisParaObra.tsx');
  const ml = { tool: '12345678', word: 'pedreirosbr' };
  const materiais = [
    { rotulo: 'Cimento CP II (saco de 50 kg)', curto: 'cimento', termo: 'cimento CP II 50kg', quantidade: '7 sacos de 50 kg' },
    { rotulo: 'Rejunte', termo: 'rejunte' },
  ];
  const html = render(React.createElement(MateriaisParaObra, { materiais, afiliados: { mercadoLivre: ml, amazon: null, ativo: true }, calculadora: 'concreto' }));
  assert.match(html, /Ver cimento no Mercado Livre/);
  assert.match(html, /Ver rejunte no Mercado Livre/); // sem `curto`: usa o rótulo em minúsculas
  assert.doesNotMatch(html, /Buscar no Mercado Livre/);
  assert.ok(html.indexOf('Links de afiliado') < html.indexOf('<ul'), 'o aviso vem antes da lista de links');
  const links = html.match(/<a [^>]*>/g);
  assert.equal(links.length, 2);
  for (const a of links) {
    assert.match(a, /min-h-11/);
    assert.match(a, /rel="sponsored nofollow noopener noreferrer"/);
    assert.match(a, /target="_blank"/);
    assert.match(a, /matt_tool=12345678&amp;matt_word=pedreirosbr/);
  }
  assert.match(html, /abre em nova aba/);
});

test('o bloco aparece logo abaixo do resultado, antes da lista longa e do pedido por WhatsApp', () => {
  const serv = fs.readFileSync(path.join(ROOT, 'src/components/Calculadora.tsx'), 'utf8');
  assert.ok(serv.indexOf('<MateriaisParaObra') < serv.indexOf('Ver lista de materiais'));
  assert.ok(serv.indexOf('<MateriaisParaObra') < serv.indexOf('<WhatsappCapture'));
  const qtd = fs.readFileSync(path.join(ROOT, 'src/components/CalculadoraQuantidade.tsx'), 'utf8');
  assert.ok(qtd.indexOf('<MateriaisParaObra') < qtd.indexOf('Peça cotação desta lista'));
});

test('termos de busca: nada vago nem impossível de comprar, embalagens de venda e cimento com quantidade', () => {
  const { materiaisDaQuantidade, materiaisDoServico, numeroDoTexto } = require('../src/lib/monetizacao/materiais.ts');
  const { calcularServico } = require('../src/lib/calc/servico.ts');
  const { getUF } = require('../src/lib/data/ufs.ts');
  assert.equal(numeroDoTexto('1.234,5 m³'), 1234.5);
  assert.equal(numeroDoTexto('0,3 m³'), 0.3);
  assert.equal(numeroDoTexto('sem número'), 0);
  const servicos = getOficioAtivo().servicos;
  const valoresDe = (s) => Object.fromEntries(s.campos.map(c => [c.id, c.padrao ?? (c.tipo === 'numero' ? 10 : '')]));
  const por = {};
  for (const s of servicos) {
    const m = materiaisDoServico(calcularServico(s, valoresDe(s), getUF('SP')));
    por[s.slug] = m;
    assert.ok(m.length >= 3 && m.length <= 6, s.slug);
    assert.equal(new Set(m.map(x => x.termo)).size, m.length, `${s.slug}: termos repetidos (chave do React)`);
    for (const x of m) {
      assert.doesNotMatch(x.termo, /[/(]|cinta|colunas|piso \+ parede|\baditivo\b/i, `${s.slug}: ${x.termo}`);
      assert.ok(x.termo.length >= 4 && x.termo.length <= 80, x.termo);
      assert.ok(x.curto && x.rotulo, `${s.slug}: ${x.termo} sem nome curto`);
      assert.doesNotMatch(x.termo + x.rotulo + (x.quantidade ?? ''), /R\$|NaN|undefined|Infinity/);
    }
  }
  const termos = (slug) => por[slug].map(x => x.termo);
  // Muro: o concreto usinado sai; entram cimento (somado), vergalhão e brita ensacada.
  assert.ok(termos('muro').includes('vergalhão 8mm 12m'));
  assert.ok(termos('muro').includes('brita 1 20kg'));
  assert.match(por.muro.find(x => x.termo === 'cimento CP II 50kg').quantidade, /sacos de 50 kg \(assentamento e concreto/);
  // Areia em saco de 20 kg, com a conta à mostra.
  assert.match(por.reboco.find(x => x.termo === 'areia média lavada 20kg').quantidade, /m³ ≈ [\d.]+ sacos? de 20 kg \(estimativa, 1,5 t\/m³\)/);
  assert.ok(termos('reboco').includes('impermeabilizante para argamassa'));
  assert.ok(termos('banheiro').includes('piso porcelanato banheiro'));
  assert.ok(termos('banheiro').includes('revestimento parede banheiro azulejo'));
  assert.ok(termos('banheiro').includes('argamassa colante AC-II 20kg') || termos('banheiro').includes('argamassa colante ac-ii 20kg'));
  assert.ok(termos('pintura').includes('tinta acrílica 18l'));
  assert.ok(termos('pintura').includes('massa corrida 25kg'));
  // Cimento: quantidade onde faltava (tijolos, contrapiso), sempre rotulada como estimativa.
  const tijolos = getQuantidade('tijolos-e-blocos');
  const cimTij = materiaisDaQuantidade('tijolos-e-blocos', padroes(tijolos), tijolos.calcular(padroes(tijolos))).find(x => x.termo === 'cimento CP II 50kg');
  assert.match(cimTij.quantidade, /^≈ \d+ sacos? de 50 kg \(estimativa com 350 kg de cimento por m³/);
  const contra = getQuantidade('contrapiso');
  const cimCon = materiaisDaQuantidade('contrapiso', padroes(contra), contra.calcular(padroes(contra))).find(x => x.termo === 'cimento CP II 50kg');
  assert.match(cimCon.quantidade, /^≈ \d+ sacos? de 50 kg \(estimativa/);
  // 20 m² × 3 cm × 1,05 = 0,63 m³ × 350 kg ÷ 50 kg = 4,41 → 5 sacos
  assert.match(cimCon.quantidade, /^≈ 5 sacos de 50 kg/);
  // Areia/brita a granel: saco de 20 kg. 5 × 4 m × 5 cm × 1,10 = 1,1 m³ × 1.500 kg ÷ 20 = 82,5 → 83 sacos
  const ab = getQuantidade('areia-brita-e-terra');
  const areia = materiaisDaQuantidade('areia-brita-e-terra', padroes(ab), ab.calcular(padroes(ab)))[0];
  assert.equal(areia.termo, 'areia média lavada 20kg');
  assert.match(areia.quantidade, /≈ 83 sacos de 20 kg/);
  const brita = materiaisDaQuantidade('areia-brita-e-terra', { ...padroes(ab), material: 'brita' }, ab.calcular({ ...padroes(ab), material: 'brita' }))[0];
  assert.equal(brita.termo, 'brita 1 20kg');
  assert.deepEqual(materiaisDaQuantidade('areia-brita-e-terra', { ...padroes(ab), material: 'terra' }, ab.calcular({ ...padroes(ab), material: 'terra' })), []);
  // Telhas: o termo segue as telhas por m² da calculadora (valores de catálogo citados na própria página).
  const th = getQuantidade('telhas');
  const tel = (porM2) => materiaisDaQuantidade('telhas', { ...padroes(th), porM2 }, th.calcular({ ...padroes(th), porM2 }))[0].termo;
  assert.equal(tel(16), 'telha cerâmica romana');
  assert.equal(tel(12), 'telha americana');
  assert.equal(tel(26), 'telha colonial');
  assert.equal(tel(20), 'telha');
  // Toda calculadora de quantidade: termos únicos, nome curto e nenhum termo repetido.
  for (const calc of QUANTIDADES) {
    const v = padroes(calc);
    const m = materiaisDaQuantidade(calc.slug, v, calc.calcular(v));
    assert.equal(new Set(m.map(x => x.termo)).size, m.length, calc.slug);
    for (const x of m) assert.ok(x.curto, `${calc.slug}: ${x.termo} sem nome curto`);
  }
});

test('medição: `calculo` entra no mesmo canal com aceite; só slug e página, sem medidas; clique leva página e calculadora', async () => {
  const { sanitizarEventoTrafego, TIPOS_TRAFEGO } = require('../src/lib/monetizacao/trafego.ts');
  assert.ok(TIPOS_TRAFEGO.includes('calculo'));
  const calc = sanitizarEventoTrafego({ tipo: 'calculo', pagina: '/calculadoras/concreto', calculadora: 'concreto', parceiro: 'mercadolivre', item: 'x', meta: { largura: 4 }, comprimento: 5 });
  assert.deepEqual(calc, { tipo: 'calculo', pagina: '/calculadoras/concreto', origem: null, meio: null, campanha: null, referrerHost: null, parceiro: null, item: null, calculadora: 'concreto' });
  assert.equal(sanitizarEventoTrafego({ tipo: 'calculo', pagina: '/pedreiro-em/curitiba-pr', calculadora: 'reboco' }).calculadora, 'reboco');
  assert.equal(sanitizarEventoTrafego({ tipo: 'calculo', pagina: '/', calculadora: 'nao-existe' }).calculadora, null);
  const clique = sanitizarEventoTrafego({ tipo: 'clique_afiliado', pagina: '/pedreiro-em/curitiba-pr', parceiro: 'mercadolivre', item: 'cimento cp ii 50kg', calculadora: 'reboco' });
  assert.equal(clique.pagina, '/pedreiro-em/curitiba-pr');
  assert.equal(clique.calculadora, 'reboco');
  // Navegador: sem aceite nada sai; com aceite, o corpo leva tipo, página e calculadora (e nada mais).
  const { registrarTrafego } = require('../src/lib/monetizacao/cliente.ts');
  const { VERSAO_CONSENTIMENTO, CHAVE_CONSENTIMENTO } = require('../src/lib/monetizacao/consentimento.ts');
  const guardado = {};
  const antes = { window: global.window, fetch: global.fetch };
  const chamadas = [];
  global.window = { location: { pathname: '/quanto-cobrar' }, localStorage: { getItem: k => guardado[k] ?? null, setItem: (k, v) => { guardado[k] = v; } }, dispatchEvent() {} };
  global.fetch = (url, init) => { chamadas.push({ url, body: JSON.parse(init.body) }); return Promise.resolve({}); };
  try {
    registrarTrafego({ tipo: 'calculo', calculadora: 'reboco' });
    assert.equal(chamadas.length, 0, 'sem aceite não envia');
    guardado[CHAVE_CONSENTIMENTO] = JSON.stringify({ v: VERSAO_CONSENTIMENTO, ts: Date.now(), medicao: true, publicidade: false, oferecidas: ['medicao'] });
    registrarTrafego({ tipo: 'calculo', calculadora: 'reboco' });
    registrarTrafego({ tipo: 'clique_afiliado', parceiro: 'mercadolivre', item: 'cimento cp ii 50kg', calculadora: 'reboco' });
    assert.equal(chamadas.length, 2);
    assert.equal(chamadas[0].url, '/api/monetizacao/evento');
    assert.deepEqual(chamadas[0].body, { tipo: 'calculo', calculadora: 'reboco', pagina: '/quanto-cobrar' });
    assert.deepEqual(chamadas[1].body, { tipo: 'clique_afiliado', parceiro: 'mercadolivre', item: 'cimento cp ii 50kg', calculadora: 'reboco', pagina: '/quanto-cobrar' });
  } finally { global.window = antes.window; global.fetch = antes.fetch; if (antes.window === undefined) delete global.window; }
  // As duas calculadoras disparam `calculo` ao calcular, e o evento passa pelo mesmo canal (aceite + flag).
  for (const f of ['Calculadora', 'CalculadoraQuantidade']) {
    assert.match(fs.readFileSync(path.join(ROOT, `src/components/${f}.tsx`), 'utf8'), /registrarTrafego\(\{ tipo: "calculo", calculadora: /, f);
  }
  await comEnv({}, async () => {
    const { POST } = require('../src/app/api/monetizacao/evento/route.ts');
    const r = await POST({ headers: new Headers(), json: async () => ({ tipo: 'calculo', pagina: '/', calculadora: 'reboco' }), text: async () => '{}' });
    assert.equal(r.status, 204); // flag desligada: nada é gravado
  });
});
