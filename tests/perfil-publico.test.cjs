/* eslint-disable @typescript-eslint/no-require-imports -- Harness CJS com transpiler TS, como nos outros testes. */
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

// Banco simulado: só as operações que o perfil usa. Nenhuma conexão real.
const linhas = [];
const casa = (row, where) => Object.entries(where).every(([k, v]) => {
  if (v && typeof v === 'object' && !(v instanceof Date)) {
    if ('in' in v) return v.in.includes(row[k]);
    if ('notIn' in v) return !v.notIn.includes(row[k]);
    if ('not' in v) return v.not === null ? row[k] !== null && row[k] !== undefined : row[k] !== v.not;
  }
  return (row[k] ?? null) === (v ?? null);
});
const fotosLinhas = [];
const fakePrisma = {
  professional: {
    findFirst: async ({ where }) => linhas.find(r => casa(r, where)) ?? null,
    findMany: async ({ where }) => linhas.filter(r => casa(r, where)),
    findUnique: async ({ where }) => linhas.find(r => casa(r, where)) ?? null,
    update: async ({ where, data }) => { const r = linhas.find(x => x.id === where.id); Object.assign(r, data); return r; },
    updateMany: async ({ where, data }) => {
      const alvo = linhas.filter(r => casa(r, where));
      if (data.slug && linhas.some(r => r.slug === data.slug && !alvo.includes(r))) {
        const e = new Error('unique'); e.code = 'P2002';
        Object.setPrototypeOf(e, require('@prisma/client').Prisma.PrismaClientKnownRequestError.prototype);
        throw e;
      }
      alvo.forEach(r => Object.assign(r, data));
      return { count: alvo.length };
    },
  },
  // Portfólio: só o necessário para a galeria e o sitemap (fotos aprovadas por profissional).
  profilePhoto: {
    findMany: async ({ where }) => fotosLinhas.filter(r => casa(r, where)),
    count: async ({ where }) => fotosLinhas.filter(r => casa(r, where)).length,
  },
  // Extras (fase 19): sem compras neste teste — destaque/selo nunca aparecem aqui.
  extraCompra: {
    findMany: async () => [],
    findFirst: async () => null,
    count: async () => 0,
  },
};
const dbPath = require.resolve('../src/lib/db.ts');
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { prisma: fakePrisma } };

const { perfilPublicoHabilitado } = require('../src/lib/perfil-publico/config.ts');
const { lerComandoPerfil, limparBio, tratarComandoPerfil } = require('../src/lib/perfil-publico/comandos.ts');
const { interpretarServicos } = require('../src/lib/perfil-publico/servicos.ts');
const { gerarSlugPerfil, slugPerfilValido } = require('../src/lib/perfil-publico/slug.ts');
const { buscarPerfilPublico, listarPerfisPublicosSitemap } = require('../src/lib/perfil-publico/dados.ts');

function pedreiro(extra = {}) {
  return { id: 'p1', nome: 'João da Silva', whatsapp: '11988887777', cpf: '52998224725', slug: null, territorySlug: 'uberlandia-mg',
    oficio: 'pedreiro', status: 'capturado', verifiedAt: new Date(), perfilPublicoOptIn: false, perfilPublicoOptInEm: null,
    perfilWhatsappPublico: false, perfilBio: null, perfilServicos: [], updatedAt: new Date(), ...extra };
}
function reset(rows = []) { linhas.length = 0; linhas.push(...rows); fotosLinhas.length = 0; }
function fotoAprovada(professionalId, codigo) {
  return { id: 'f-' + codigo, professionalId, codigo, status: 'APROVADA', largura: 1200, altura: 900, ordem: 0, criadaEm: new Date() };
}

test('flag: desligada por padrão; só "true" liga', () => {
  assert.equal(perfilPublicoHabilitado({}), false);
  assert.equal(perfilPublicoHabilitado({ PERFIL_PUBLICO_ENABLED: 'false' }), false);
  assert.equal(perfilPublicoHabilitado({ PERFIL_PUBLICO_ENABLED: '1' }), false);
  assert.equal(perfilPublicoHabilitado({ PERFIL_PUBLICO_ENABLED: ' TRUE ' }), true);
});

test('comandos: frases exatas; texto livre não vira comando; BIO: preserva acentos', () => {
  assert.deepEqual(lerComandoPerfil('perfil'), { tipo: 'ajuda' });
  assert.deepEqual(lerComandoPerfil('Publicar perfil!'), { tipo: 'publicar' });
  assert.deepEqual(lerComandoPerfil('DESPUBLICAR PERFIL'), { tipo: 'despublicar' });
  assert.deepEqual(lerComandoPerfil('mostrar whatsapp no perfil'), { tipo: 'mostrar_whatsapp' });
  assert.deepEqual(lerComandoPerfil('Bio: Faço reboco e alvenaria há 15 anos em Uberlândia'), { tipo: 'bio', texto: 'Faço reboco e alvenaria há 15 anos em Uberlândia' });
  assert.deepEqual(lerComandoPerfil('SERVIÇOS: reboco, muro'), { tipo: 'servicos', texto: 'reboco, muro' });
  for (const t of ['quero ver meu perfil', 'SAIR', 'QUERO', 'cancelar assinatura', 'meu perfil está bonito']) assert.equal(lerComandoPerfil(t), null, t);
});

test('bio: tira telefone, e-mail e links; limita tamanho', () => {
  const r = limparBio('Pedreiro há 20 anos. Ligue (34) 98888-7777 ou j@email.com, veja www.obras.com.br');
  assert.doesNotMatch(r.bio, /98888|email\.com|obras\.com/);
  assert.match(r.bio, /Pedreiro há 20 anos/);
  assert.equal(r.contatoRemovido, true);
  const longa = limparBio('a'.repeat(700));
  assert.equal(longa.bio.length, 600);
  assert.equal(longa.truncada, true);
});

test('serviços: lista fechada, por palavra inteira', () => {
  assert.deepEqual(interpretarServicos('reboco, muro e pintura').ids, ['reboco', 'muro', 'pintura']);
  assert.deepEqual(interpretarServicos('contrapiso').ids, ['contrapiso']);
  const r = interpretarServicos('telhado; jardinagem');
  assert.deepEqual(r.ids, ['telhado']);
  assert.deepEqual(r.desconhecidos, ['jardinagem']);
});

test('slug: primeiro nome + código aleatório, sem telefone, formato válido', () => {
  const s = gerarSlugPerfil('João da Silva');
  assert.match(s, /^joao-[a-z2-9]{5}$/);
  assert.ok(slugPerfilValido(s));
  assert.equal(slugPerfilValido('../x'), false);
  assert.equal(slugPerfilValido('Joao'), false);
});

test('flag desligada: nenhum perfil é lido, sitemap de perfis vazio, comando ignorado sem alterar nada', async () => {
  delete process.env.PERFIL_PUBLICO_ENABLED;
  reset([pedreiro({ slug: 'joao-abc23', perfilPublicoOptIn: true })]);
  assert.equal(await buscarPerfilPublico('joao-abc23'), null);
  assert.deepEqual(await listarPerfisPublicosSitemap(), []);
  const respostas = [];
  assert.equal(await tratarComandoPerfil('5534988887777', 'DESPUBLICAR PERFIL', async (...a) => respostas.push(a)), false);
  assert.equal(linhas[0].perfilPublicoOptIn, true);
  assert.equal(respostas.length, 0);
  const perfis = await require('../src/app/sitemap-perfis.xml/route.ts').GET();
  assert.equal(perfis.status, 404);
});

test('flag ligada: só perfil publicado, confirmado e ativo; WhatsApp só com escolha própria; CPF nunca', async () => {
  process.env.PERFIL_PUBLICO_ENABLED = 'true';
  try {
    reset([
      pedreiro({ slug: 'joao-abc23', perfilPublicoOptIn: true, perfilBio: 'Faço reboco e muro.', perfilServicos: ['reboco', 'muro'] }),
      pedreiro({ id: 'p2', whatsapp: '34911112222', slug: 'maria-xyz34', perfilPublicoOptIn: false }),
      pedreiro({ id: 'p3', whatsapp: '34911113333', slug: 'pedro-xyz35', perfilPublicoOptIn: true, status: 'recusado' }),
      pedreiro({ id: 'p4', whatsapp: '34911114444', slug: 'ana-xyz356', perfilPublicoOptIn: true, verifiedAt: null }),
      pedreiro({ id: 'p5', whatsapp: '34911115555', slug: 'bia-xyz357', perfilPublicoOptIn: true, perfilWhatsappPublico: true, perfilBio: 'Muros e calçadas.' }),
    ]);
    // Indexável = bio + ao menos 1 foto aprovada (portfólio ligado por padrão): joao e bia entram no sitemap.
    fotosLinhas.push(fotoAprovada('p1', 'joaofoto1'), fotoAprovada('p5', 'biafoto1'));
    const p = await buscarPerfilPublico('joao-abc23');
    assert.equal(p.nome, 'João da Silva');
    assert.equal(p.cidade.nome, 'Uberlândia');
    assert.deepEqual(p.servicos, ['Reboco e chapisco', 'Construção de muro']);
    assert.equal(p.whatsappUrl, null);
    assert.equal(JSON.stringify(p).includes('52998224725'), false);
    assert.equal(JSON.stringify(p).includes('988887777'), false);
    assert.equal((await buscarPerfilPublico('bia-xyz357')).whatsappUrl, 'https://wa.me/5534911115555');
    for (const s of ['maria-xyz34', 'pedro-xyz35', 'ana-xyz356', 'nao-existe']) assert.equal(await buscarPerfilPublico(s), null, s);
    const sm = (await listarPerfisPublicosSitemap()).map(x => x.slug).sort();
    assert.deepEqual(sm, ['bia-xyz357', 'joao-abc23']);
    const resp = await require('../src/app/sitemap-perfis.xml/route.ts').GET();
    assert.equal(resp.status, 200);
    const xml = await resp.text();
    assert.match(xml, /<loc>https:\/\/pedreirosbr\.com\.br\/pedreiro\/joao-abc23<\/loc>/);
    assert.doesNotMatch(xml, /maria-xyz34|pedro-xyz35|ana-xyz356/);
  } finally { delete process.env.PERFIL_PUBLICO_ENABLED; }
});

test('página: renderiza perfil publicado com SEO, JSON-LD e OG; sem WhatsApp quando não escolhido', async () => {
  process.env.PERFIL_PUBLICO_ENABLED = 'true';
  try {
    reset([pedreiro({ slug: 'joao-abc23', perfilPublicoOptIn: true, perfilPublicoOptInEm: new Date(), perfilBio: 'Faço reboco e muro há 15 anos.', perfilServicos: ['reboco'] })]);
    const page = require('../src/app/pedreiro/[slug]/page.tsx');
    const params = Promise.resolve({ slug: 'joao-abc23' });
    const html = renderToStaticMarkup(await page.default({ params }));
    assert.match(html, /<h1[^>]*>João da Silva<\/h1>/);
    assert.match(html, /Pedreiro em/);
    assert.match(html, /Uberlândia/);
    assert.match(html, /Faço reboco e muro há 15 anos/);
    assert.match(html, /Reboco e chapisco/);
    assert.match(html, /"@type":"ProfilePage"/);
    assert.match(html, /"@type":"Person"/);
    assert.match(html, /Compartilhar no WhatsApp/);
    assert.match(html, /Tenha seu perfil público grátis/);
    assert.doesNotMatch(html, /Chamar João no WhatsApp/);
    assert.doesNotMatch(html, /wa\.me\/55/);
    const meta = await page.generateMetadata({ params });
    assert.equal(meta.alternates.canonical, 'https://pedreirosbr.com.br/pedreiro/joao-abc23');
    assert.equal(meta.openGraph.type, 'profile');

    linhas[0].perfilWhatsappPublico = true;
    const html2 = renderToStaticMarkup(await page.default({ params: Promise.resolve({ slug: 'joao-abc23' }) }));
    assert.match(html2, /Chamar João no WhatsApp/);
    assert.match(html2, /https:\/\/wa\.me\/5511988887777\?text=/);
  } finally { delete process.env.PERFIL_PUBLICO_ENABLED; }
});

test('comandos pelo WhatsApp (flag ligada): publicar cria endereço sorteado, edita bio e serviços, escolhe WhatsApp, despublica', async () => {
  process.env.PERFIL_PUBLICO_ENABLED = 'true';
  try {
    reset([pedreiro()]);
    const respostas = [];
    const responder = async (para, texto) => { respostas.push(texto); };
    const de = '5511988887777';
    assert.equal(await tratarComandoPerfil(de, 'SAIR', responder), false);
    assert.equal(await tratarComandoPerfil(de, 'PUBLICAR PERFIL', responder), true);
    const p = linhas[0];
    assert.equal(p.perfilPublicoOptIn, true);
    assert.match(p.slug, /^joao-[a-z2-9]{5}$/);
    assert.match(respostas.at(-1), new RegExp(`https://pedreirosbr\\.com\\.br/pedreiro/${p.slug}`));
    const slug = p.slug;

    await tratarComandoPerfil(de, 'BIO: Trabalho com reboco, alvenaria e muro há 15 anos. Meu zap 11 98888-7777', responder);
    assert.match(p.perfilBio, /Trabalho com reboco/);
    assert.doesNotMatch(p.perfilBio, /98888/);

    await tratarComandoPerfil(de, 'SERVICOS: reboco, muro, jardinagem', responder);
    assert.deepEqual(p.perfilServicos, ['reboco', 'muro']);
    assert.match(respostas.at(-1), /Não reconheci: jardinagem/);

    assert.equal(p.perfilWhatsappPublico, false);
    await tratarComandoPerfil(de, 'MOSTRAR WHATSAPP NO PERFIL', responder);
    assert.equal(p.perfilWhatsappPublico, true);

    await tratarComandoPerfil(de, 'PERFIL', responder);
    assert.match(respostas.at(-1), /PUBLICADO/);

    await tratarComandoPerfil(de, 'DESPUBLICAR PERFIL', responder);
    assert.equal(p.perfilPublicoOptIn, false);
    assert.equal(p.slug, slug);
    assert.equal(await buscarPerfilPublico(slug), null);

    await tratarComandoPerfil(de, 'publicar perfil', responder);
    assert.equal(p.slug, slug);
    assert.ok(await buscarPerfilPublico(slug));
  } finally { delete process.env.PERFIL_PUBLICO_ENABLED; }
});

test('privacidade descreve o perfil público opcional', () => {
  const priv = renderToStaticMarkup(React.createElement(require('../src/app/politica-de-privacidade/page.tsx').default));
  assert.match(priv, /Perfil público do profissional \(opcional\)/);
  assert.match(priv, /DESPUBLICAR PERFIL/);
});

test('privacidade descreve a busca no Google, o convite por WhatsApp e o áudio', () => {
  const priv = renderToStaticMarkup(React.createElement(require('../src/app/politica-de-privacidade/page.tsx').default));
  assert.match(priv, /Profissionais encontrados no Google e convite por WhatsApp/);
  assert.match(priv, /Google Places/);
  assert.match(priv, /uma única vez por telefone/);
  assert.match(priv, /responder SAIR não recebe outro convite/);
  assert.match(priv, /apagados em até 30 dias/);
  assert.match(priv, /não transcrevemos nem guardamos a gravação/);
});
