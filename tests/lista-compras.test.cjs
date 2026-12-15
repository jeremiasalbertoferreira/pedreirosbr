/* eslint-disable @typescript-eslint/no-require-imports -- Harness CJS instala transpiler antes de carregar os módulos TS/TSX. */
// Fase 18 — lista de materiais do pedido, kits por serviço, Amazon pronta, AdSense desligado e /anuncie.
// Rede SEMPRE simulada (nunca Meta/Asaas). Banco descartável local, no estilo de tests/metricas.test.cjs.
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
global.fetch = () => { throw new Error('lista-compras: nenhum teste pode usar a rede'); };
const render = (c) => renderToStaticMarkup(c);
const ROOT = path.join(__dirname, '..');

const { NextRequest } = require('next/server');
const { prisma } = require('../src/lib/db.ts');
const leadRoute = require('../src/app/api/lead/route.ts');
const { confirmarWhatsApp, criarVerificacao } = require('../src/lib/verification.ts');
const listaLib = require('../src/lib/lista-compras.ts');
const { materiaisDoServico } = require('../src/lib/monetizacao/materiais.ts');
const { calcularServico } = require('../src/lib/calc/servico.ts');
const { getUF } = require('../src/lib/data/ufs.ts');
const { getOficioAtivo, SITE_URL } = require('../src/oficios/index.ts');
const { sanitizarEventoTrafego } = require('../src/lib/monetizacao/trafego.ts');
const kit = require('../src/lib/conteudo/kits.ts');
const afil = require('../src/lib/monetizacao/afiliados.ts');

const VARS = ['LISTA_COMPRAS_CLIENTE', 'ADSENSE_ENABLED', 'NEXT_PUBLIC_ADSENSE_CLIENT', 'NEXT_PUBLIC_ADSENSE_SLOT', 'AFILIADO_ML_MATT_TOOL', 'AFILIADO_ML_MATT_WORD', 'AFILIADO_AMAZON_TAG', 'TAG_AMAZON', 'MEDICAO_ORIGEM_ENABLED'];
const AFIL_ML = { AFILIADO_ML_MATT_TOOL: '12345678', AFILIADO_ML_MATT_WORD: 'pedreirosbr' };
function comEnv(vars, fn) {
  const antes = {};
  for (const k of VARS) { antes[k] = process.env[k]; delete process.env[k]; }
  Object.assign(process.env, vars);
  const restaura = () => { for (const k of VARS) { if (antes[k] === undefined) delete process.env[k]; else process.env[k] = antes[k]; } };
  try { const r = fn(); if (r && typeof r.then === 'function') return r.finally(restaura); restaura(); return r; }
  catch (e) { restaura(); throw e; }
}

function postLead(body) {
  return leadRoute.POST(new NextRequest('http://localhost/api/lead', { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }));
}

async function ehNotFound(fn) {
  try { await fn(); return false; }
  catch (e) { return /NEXT_NOT_FOUND|NEXT_HTTP_ERROR_FALLBACK;404/.test(String(e && (e.digest || e.message))); }
}

beforeEach(async () => {
  await prisma.outboundMessage.deleteMany();
  await prisma.verificationRequest.deleteMany();
  await prisma.requestLimit.deleteMany();
  await prisma.evento.deleteMany();
  await prisma.leadDelivery.deleteMany();
  await prisma.lead.deleteMany();
  await prisma.territory.deleteMany();
  for (const k of VARS) delete process.env[k];
});
after(async () => { await prisma.$disconnect(); });

/* ---------- módulo lista-compras (puro) ---------- */

test('kill switch LISTA_COMPRAS_CLIENTE: ligado por padrão, só "off" desliga', () => {
  assert.equal(listaLib.listaComprasClienteAtiva({}), true);
  assert.equal(listaLib.listaComprasClienteAtiva({ LISTA_COMPRAS_CLIENTE: 'on' }), true);
  assert.equal(listaLib.listaComprasClienteAtiva({ LISTA_COMPRAS_CLIENTE: 'qualquer' }), true);
  assert.equal(listaLib.listaComprasClienteAtiva({ LISTA_COMPRAS_CLIENTE: 'off' }), false);
  assert.equal(listaLib.listaComprasClienteAtiva({ LISTA_COMPRAS_CLIENTE: 'OFF' }), false);
});

test('token da lista: aleatório, 256 bits (64 hex) e único', () => {
  const a = listaLib.gerarListaToken(), b = listaLib.gerarListaToken();
  assert.match(a, /^[a-f0-9]{64}$/);
  assert.notEqual(a, b);
});

test('listaDoResultado só aceita itens bem formados; lixo vira lista vazia', () => {
  assert.deepEqual(listaLib.listaDoResultado(null), []);
  assert.deepEqual(listaLib.listaDoResultado({ materiaisLista: 'x' }), []);
  const r = listaLib.listaDoResultado({ materiaisLista: [
    { rotulo: 'Cimento', termo: 'cimento CP II 50kg', curto: 'cimento', quantidade: '7 sacos' },
    { rotulo: '', termo: 'x' }, { termo: 'sem rotulo' }, 42,
  ] });
  assert.equal(r.length, 1);
  assert.deepEqual(r[0], { rotulo: 'Cimento', termo: 'cimento CP II 50kg', curto: 'cimento', quantidade: '7 sacos' });
});

test('listaDisponivel: precisa de token, não anonimizado, dentro de 60 dias e kill switch ligado', () => {
  const base = { listaToken: 'a'.repeat(64), dadosApagadosEm: null, createdAt: new Date('2026-12-01T00:00:00Z') };
  const dentro = new Date('2026-12-20T00:00:00Z'), fora = new Date('2027-03-01T00:00:00Z');
  assert.equal(listaLib.listaDisponivel(base, dentro, {}), true);
  assert.equal(listaLib.listaDisponivel(base, fora, {}), false, 'mais de 60 dias');
  assert.equal(listaLib.listaDisponivel({ ...base, listaToken: null }, dentro, {}), false);
  assert.equal(listaLib.listaDisponivel({ ...base, dadosApagadosEm: new Date() }, dentro, {}), false);
  assert.equal(listaLib.listaDisponivel(base, dentro, { LISTA_COMPRAS_CLIENTE: 'off' }), false);
});

/* ---------- a lista é montada no servidor, nunca vinda do cliente ---------- */

test('a lista é gerada no SERVIDOR a partir das medidas validadas; lista enviada pelo navegador é ignorada', async () => {
  const resp = await postLead({ servico: 'reboco', territorySlug: 'sao-paulo-sp', uf: 'SP', whatsapp: '11955551234',
    valores: { area: 40, acabamento: 'liso' }, quoteConsent: true, origem: 'calculadora_cta', consentVersion: '2026-12-09',
    // Tentativa de injeção: o servidor NÃO pode confiar nisso.
    materiaisLista: [{ rotulo: 'HACK', termo: 'hack', curto: 'hack' }], lista: { codigo: 'x', materiais: [{ rotulo: 'HACK', termo: 'hack' }] } });
  const data = await resp.json();
  assert.equal(data.ok, true);
  const lead = await prisma.lead.findFirst({ where: { whatsapp: '11955551234' } });
  const esperado = materiaisDoServico(calcularServico(getOficioAtivo().servicos.find(s => s.slug === 'reboco'), { area: 40, acabamento: 'liso' }, getUF('SP')));
  assert.deepEqual(lead.resultado.materiaisLista, JSON.parse(JSON.stringify(esperado)));
  assert.ok(!JSON.stringify(lead.resultado.materiaisLista).includes('HACK'));
  // Token aleatório de 64 hex, nunca o id interno, e devolvido ao navegador para o bloco da confirmação.
  assert.match(lead.listaToken, /^[a-f0-9]{64}$/);
  assert.notEqual(lead.listaToken, lead.id);
  assert.equal(data.lista.codigo, lead.listaToken);
  assert.deepEqual(data.lista.materiais, JSON.parse(JSON.stringify(esperado)));
});

test('pedido sem cálculo não tem lista; kill switch off não gera token', async () => {
  // Pedido legado/sem cálculo: /api/lead só grava lista quando há cálculo. Simulamos criando direto sem token.
  const lead = await prisma.lead.create({ data: { servico: 'reboco', territorySlug: 'sao-paulo-sp', whatsapp: '11955550000', origem: 'link_pedreiro', resultado: { summary: 'x' } } });
  assert.equal(lead.listaToken, null);
  // Kill switch off: a mesma rota não gera token nem devolve lista.
  const resp = await comEnv({ LISTA_COMPRAS_CLIENTE: 'off' }, () => postLead({ servico: 'reboco', territorySlug: 'sao-paulo-sp', uf: 'SP', whatsapp: '11955551235',
    valores: { area: 40, acabamento: 'liso' }, quoteConsent: true, origem: 'calculadora_cta', consentVersion: '2026-12-09' }));
  const data = await resp.json();
  assert.equal(data.ok, true);
  assert.equal(data.lista, undefined);
  const criado = await prisma.lead.findFirst({ where: { whatsapp: '11955551235' } });
  assert.equal(criado.listaToken, null);
});

/* ---------- página /lista/[codigo] ---------- */

const listaPage = require('../src/app/lista/[codigo]/page.tsx');
async function criarLeadComLista(extra = {}) {
  const token = listaLib.gerarListaToken();
  const materiais = [
    { rotulo: 'Cimento CP II (saco de 50 kg)', termo: 'cimento CP II 50kg', curto: 'cimento', quantidade: '20 sacos de 50 kg' },
    { rotulo: 'Areia média lavada', termo: 'areia média lavada 20kg', curto: 'areia média', quantidade: '1,2 m³' },
  ];
  await prisma.lead.create({ data: { servico: 'reboco', territorySlug: 'sao-paulo-sp', whatsapp: '11955559876',
    origem: 'calculadora', descricao: 'Pedido secreto do cliente', listaToken: token,
    resultado: { summary: 'Reboco', materiaisLista: materiais }, ...extra } });
  return token;
}

test('página /lista: mostra serviço, cidade, data e a lista; sem PII; token inválido → 404', async () => {
  const token = await criarLeadComLista();
  const html = await comEnv(AFIL_ML, async () => render(await listaPage.default({ params: Promise.resolve({ codigo: token }) })));
  assert.match(html, /Sua lista de materiais/);
  assert.match(html, /São Paulo/);
  assert.match(html, /Cimento CP II/);
  assert.match(html, /Estimativa feita pela calculadora/);
  // Nada pessoal: sem telefone, sem a descrição livre do cliente.
  assert.doesNotMatch(html, /11955559876|Pedido secreto do cliente/);
  // Links de loja com a tag; com só ML, sem a frase da Amazon.
  assert.match(html, /lista\.mercadolivre\.com\.br/);
  assert.doesNotMatch(html, /Como Associado da Amazon/);
  // Token inexistente e fora de formato → 404.
  assert.equal(await ehNotFound(() => listaPage.default({ params: Promise.resolve({ codigo: 'f'.repeat(64) }) })), true);
  assert.equal(await ehNotFound(() => listaPage.default({ params: Promise.resolve({ codigo: 'nao-hex' }) })), true);
});

test('página /lista: 404 com mais de 60 dias e com o kill switch off; sem afiliado mostra a lista sem botões', async () => {
  const velho = await criarLeadComLista({ createdAt: new Date(Date.now() - 61 * 86400000) });
  assert.equal(await ehNotFound(() => listaPage.default({ params: Promise.resolve({ codigo: velho }) })), true);
  const token = await criarLeadComLista({ whatsapp: '11955559001' });
  assert.equal(await comEnv({ LISTA_COMPRAS_CLIENTE: 'off' }, () => ehNotFound(() => listaPage.default({ params: Promise.resolve({ codigo: token }) }))), true);
  // Sem afiliado configurado: a página ainda mostra a lista, sem botões de loja.
  const html = await comEnv({}, async () => render(await listaPage.default({ params: Promise.resolve({ codigo: token }) })));
  assert.match(html, /Cimento CP II/);
  assert.doesNotMatch(html, /mercadolivre|amazon\.com/);
});

test('página /lista com Amazon: botão da Amazon e a frase exigida aparecem', async () => {
  const token = await criarLeadComLista({ whatsapp: '11955559002' });
  const html = await comEnv({ ...AFIL_ML, AFILIADO_AMAZON_TAG: 'pedreirosbr-20' }, async () => render(await listaPage.default({ params: Promise.resolve({ codigo: token }) })));
  assert.match(html, /amazon\.com\.br\/s\?k=/);
  assert.match(html, /tag=pedreirosbr-20/);
  assert.match(html, /Como Associado da Amazon/);
});

/* ---------- linha no WhatsApp (resposta ao CONFIRMAR) ---------- */

async function confirmarLead({ comLista = true, autorizado = false, env = {} } = {}) {
  await prisma.territory.create({ data: { slug: 'sao-paulo-sp', nome: 'São Paulo', tipo: 'cidade', uf: 'SP' } });
  const token = comLista ? listaLib.gerarListaToken() : null;
  const materiais = [{ rotulo: 'Cimento CP II (saco de 50 kg)', termo: 'cimento CP II 50kg', curto: 'cimento', quantidade: '20 sacos de 50 kg' }];
  const lead = await prisma.lead.create({ data: { servico: 'reboco', territorySlug: 'sao-paulo-sp', whatsapp: '11955557777',
    origem: 'calculadora', ...(autorizado ? { consentAt: new Date() } : {}),
    ...(token ? { listaToken: token } : {}), resultado: { summary: 'Reboco em São Paulo', materiaisLista: comLista ? materiais : undefined } } });
  const url = await criarVerificacao('LEAD', '11955557777', { leadId: lead.id, summary: 'Reboco em São Paulo', materials: 'Cimento: 20 sacos', city: 'São Paulo', uf: 'SP' }, { autorizaContato: autorizado });
  const tok = decodeURIComponent(url.split('text=')[1]).replace('CONFIRMAR ', '').replace(' AUTORIZO CONTATO', '');
  await comEnv(env, () => confirmarWhatsApp('5511955557777', `CONFIRMAR ${tok}${autorizado ? ' AUTORIZO CONTATO' : ''}`));
  const msgs = await prisma.outboundMessage.findMany({ where: { recipient: '5511955557777', kind: 'TEXT' } });
  return { lead, token, texto: msgs.map(m => (m.payload || {}).text || '').join('\n') };
}

test('WhatsApp: a linha da lista sai UMA vez na resposta ao CONFIRMAR, só com lista', async () => {
  const { token, texto } = await confirmarLead({ comLista: true });
  const linha = `https://pedreirosbr.com.br/lista/${token}`;
  assert.ok(texto.includes('Sua lista de materiais estimada'), 'tem a linha da lista');
  assert.equal(texto.split(linha).length - 1, 1, 'a URL aparece exatamente uma vez');
  const ev = await prisma.evento.findMany({ where: { tipo: 'lista_compras_oferecida' } });
  assert.equal(ev.length, 1);
  assert.equal(ev[0].dados.servico, 'reboco');
  // Sem PII no evento.
  assert.ok(!JSON.stringify(ev[0]).includes('11955557777'));
});

test('WhatsApp: CONFIRMAR repetido não reenvia a linha (idempotente); a URL chega inteira no outbox', async () => {
  await prisma.territory.create({ data: { slug: 'sao-paulo-sp', nome: 'São Paulo', tipo: 'cidade', uf: 'SP' } });
  const token = listaLib.gerarListaToken();
  const materiais = [{ rotulo: 'Cimento CP II (saco de 50 kg)', termo: 'cimento CP II 50kg', curto: 'cimento', quantidade: '20 sacos' }];
  const lead = await prisma.lead.create({ data: { servico: 'reboco', territorySlug: 'sao-paulo-sp', whatsapp: '11955557777',
    origem: 'calculadora', listaToken: token, resultado: { summary: 'Reboco', materiaisLista: materiais } } });
  const url = await criarVerificacao('LEAD', '11955557777', { leadId: lead.id, summary: 'Reboco', materials: 'Cimento', city: 'São Paulo', uf: 'SP' }, {});
  const tok = decodeURIComponent(url.split('text=')[1]).replace('CONFIRMAR ', '');
  // Duas confirmações (retry do cliente): a segunda cai na trava de idempotência (consumedAt), nada novo sai.
  await confirmarWhatsApp('5511955557777', `CONFIRMAR ${tok}`);
  await confirmarWhatsApp('5511955557777', `CONFIRMAR ${tok}`);
  const msgs = await prisma.outboundMessage.findMany({ where: { recipient: '5511955557777', kind: 'TEXT' } });
  const linha = `https://pedreirosbr.com.br/lista/${token}`;
  const texto = msgs.map(m => (m.payload || {}).text || '').join('\n');
  assert.equal(texto.split(linha).length - 1, 1, 'a URL sai uma única vez, mesmo com CONFIRMAR repetido');
  // A mensagem gravada no outbox (o que o worker enviará) carrega o link completo.
  assert.ok(msgs.some(m => (m.payload || {}).text.includes(linha)));
  assert.equal((await prisma.evento.findMany({ where: { tipo: 'lista_compras_oferecida' } })).length, 1);
});

test('WhatsApp: a linha da lista nunca é truncada, mesmo com a resposta no limite de tamanho', async () => {
  await prisma.territory.create({ data: { slug: 'sao-paulo-sp', nome: 'São Paulo', tipo: 'cidade', uf: 'SP' } });
  const token = listaLib.gerarListaToken();
  const lead = await prisma.lead.create({ data: { servico: 'reboco', territorySlug: 'sao-paulo-sp', whatsapp: '11955557777',
    origem: 'calculadora', listaToken: token, resultado: { summary: 'x', materiaisLista: [{ rotulo: 'Cimento', termo: 'cimento CP II 50kg', curto: 'cimento' }] } } });
  // summary gigante (acima do limite de 3900): o corte não pode comer a URL do fim.
  const url = await criarVerificacao('LEAD', '11955557777', { leadId: lead.id, summary: 'A'.repeat(4200), materials: '', city: 'São Paulo', uf: 'SP' }, {});
  const tok = decodeURIComponent(url.split('text=')[1]).replace('CONFIRMAR ', '');
  await confirmarWhatsApp('5511955557777', `CONFIRMAR ${tok}`);
  const msg = await prisma.outboundMessage.findFirst({ where: { recipient: '5511955557777', kind: 'TEXT' } });
  const linha = `https://pedreirosbr.com.br/lista/${token}`;
  assert.ok(msg.payload.text.endsWith(linha), 'a resposta termina com a URL completa da lista');
  assert.ok(msg.payload.text.length <= 3900 + 2, 'respeita o tamanho máximo usado');
});

test('WhatsApp: sem lista (pedido sem cálculo) e com kill switch off, nenhuma linha sai', async () => {
  const semLista = await confirmarLead({ comLista: false });
  assert.doesNotMatch(semLista.texto, /Sua lista de materiais estimada/);
  assert.equal((await prisma.evento.findMany({ where: { tipo: 'lista_compras_oferecida' } })).length, 0);
  await prisma.evento.deleteMany(); await prisma.outboundMessage.deleteMany(); await prisma.lead.deleteMany(); await prisma.territory.deleteMany();
  const off = await confirmarLead({ comLista: true, env: { LISTA_COMPRAS_CLIENTE: 'off' } });
  assert.doesNotMatch(off.texto, /Sua lista de materiais estimada/);
  assert.equal((await prisma.evento.findMany({ where: { tipo: 'lista_compras_oferecida' } })).length, 0);
});

/* ---------- medição: o token nunca entra na medição ---------- */

test('medição: /lista/<token> é colapsado para "/lista" (o token nunca é guardado)', () => {
  assert.equal(sanitizarEventoTrafego({ tipo: 'clique_afiliado', pagina: '/lista/' + 'a'.repeat(64), parceiro: 'mercadolivre', item: 'cimento cp ii 50kg', calculadora: 'reboco' }).pagina, '/lista');
  assert.equal(sanitizarEventoTrafego({ tipo: 'visita', pagina: '/lista/abc123?x=1' }).pagina, '/lista');
  assert.equal(sanitizarEventoTrafego({ tipo: 'visita', pagina: '/lista' }).pagina, '/lista');
});

/* ---------- aviso da Amazon condicional (item 3) ---------- */

test('aviso de afiliado: frase da Amazon só quando há link da Amazon', () => {
  assert.doesNotMatch(afil.AVISO_AFILIADO, /Como Associado da Amazon/);
  assert.equal(afil.avisoAfiliado(false), afil.AVISO_AFILIADO);
  assert.match(afil.avisoAfiliado(true), /Como Associado da Amazon/);
  const { MateriaisParaObra } = require('../src/components/MateriaisParaObra.tsx');
  const materiais = [{ rotulo: 'Cimento', termo: 'cimento CP II 50kg', curto: 'cimento' }];
  const soMl = render(React.createElement(MateriaisParaObra, { materiais, afiliados: { mercadoLivre: { tool: '1', word: 'x' }, amazon: null, ativo: true }, calculadora: 'reboco' }));
  assert.doesNotMatch(soMl, /Como Associado da Amazon/);
  assert.match(soMl, /Links de afiliado/);
  const comAmazon = render(React.createElement(MateriaisParaObra, { materiais, afiliados: { mercadoLivre: null, amazon: { tag: 'pedreirosbr-20' }, ativo: true }, calculadora: 'reboco' }));
  assert.match(comAmazon, /Como Associado da Amazon/);
});

/* ---------- kits de materiais ---------- */

const kitPage = require('../src/app/materiais/[servico]/page.tsx');
const materiaisIndex = require('../src/app/materiais/page.tsx');

test('kits: conteúdo com três grupos, consumo e FAQ nos serviços esperados', () => {
  for (const slug of ['reboco', 'muro', 'pintura', 'telhado']) {
    const k = kit.getKit(slug);
    assert.ok(k, slug);
    assert.ok(k.materiais.length >= 3 && k.ferramentas.length >= 3 && k.epi.length >= 3, slug);
    assert.ok(k.faq.length >= 3, slug);
    for (const m of k.materiais) assert.ok(m.termo && m.curto && m.nome, `${slug}: item sem termo/curto`);
    // Pelo menos um material cita o consumo (constante da calculadora).
    assert.ok(k.materiais.some(m => m.consumo), `${slug}: sem consumo citado`);
  }
});

test('página de kit: JSON-LD (BreadcrumbList + ItemList + FAQ), canonical e links de loja; serviço inexistente → 404', async () => {
  const html = await comEnv(AFIL_ML, async () => render(await kitPage.default({ params: Promise.resolve({ servico: 'reboco' }) })));
  assert.match(html, /"@type":"BreadcrumbList"/);
  assert.match(html, /"@type":"ItemList"/);
  assert.match(html, /"@type":"FAQPage"/);
  assert.match(html, /Materiais<\/h3>|Materiais</);
  assert.match(html, /Ferramentas/);
  assert.match(html, /EPI/);
  assert.match(html, /lista\.mercadolivre\.com\.br/);
  assert.match(html, /\/calculadoras\/reboco/);
  const meta = await kitPage.generateMetadata({ params: Promise.resolve({ servico: 'reboco' }) });
  assert.equal(meta.alternates.canonical, `${SITE_URL}/materiais/reboco`);
  assert.equal(await ehNotFound(() => kitPage.default({ params: Promise.resolve({ servico: 'inexistente' }) })), true);
  // Índice /materiais lista os kits.
  const idx = render(materiaisIndex.default());
  for (const slug of ['reboco', 'muro', 'pintura', 'telhado']) assert.match(idx, new RegExp(`/materiais/${slug}`));
});

/* ---------- AdSense desligado por padrão nas páginas novas ---------- */

test('AdSense desligado por padrão: kit, /lista e /anuncie não carregam script nem espaço', async () => {
  await comEnv({}, async () => {
    const kitHtml = render(await kitPage.default({ params: Promise.resolve({ servico: 'reboco' }) }));
    const token = await criarLeadComLista({ whatsapp: '11955553333' });
    const listaHtml = render(await listaPage.default({ params: Promise.resolve({ codigo: token }) }));
    const anuncieHtml = render(require('../src/app/anuncie/page.tsx').default());
    // Marcadores reais de anúncio do Google (a palavra "Publicidade" é conteúdo legítimo em /anuncie).
    for (const html of [kitHtml, listaHtml, anuncieHtml]) {
      assert.doesNotMatch(html, /adsbygoogle|googlesyndication/);
    }
    // O espaço reservado do anúncio (aside com rótulo "Publicidade") não aparece nas páginas novas.
    assert.doesNotMatch(kitHtml, /pbr-anuncio/);
    assert.doesNotMatch(listaHtml, /pbr-anuncio/);
  });
});

/* ---------- /anuncie no sitemap e no rodapé ---------- */

test('/anuncie e /materiais entram no sitemap e no rodapé; /anuncie não coleta dado pessoal', async () => {
  const sitemap = await require('../src/app/sitemap.ts').default();
  const urls = new Set(sitemap.map(x => x.url));
  assert.ok(urls.has(`${SITE_URL}/anuncie`));
  assert.ok(urls.has(`${SITE_URL}/materiais`));
  for (const slug of ['reboco', 'muro', 'pintura', 'telhado']) assert.ok(urls.has(`${SITE_URL}/materiais/${slug}`), slug);
  assert.equal(new Set(sitemap.map(x => x.url)).size, sitemap.length, 'sem URL repetida');
  const layout = fs.readFileSync(path.join(ROOT, 'src/app/layout.tsx'), 'utf8');
  assert.match(layout, /href="\/anuncie"/);
  // /anuncie: sem formulário nem input (não coleta dado pessoal nesta fase).
  const anuncie = render(require('../src/app/anuncie/page.tsx').default());
  assert.doesNotMatch(anuncie, /<form|<input|<textarea/);
  assert.match(anuncie, /Fale com a gente/);
});
