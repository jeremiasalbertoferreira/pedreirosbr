/* eslint-disable @typescript-eslint/no-require-imports -- Harness CJS com transpiler TS, como nos outros testes. */
const { test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');

// Banco descartável exclusivamente local (nunca produção). Mesma trava dos outros testes de banco.
const testUrl = new URL(process.env.TEST_DATABASE_URL || 'postgresql://invalid');
if (testUrl.hostname !== '127.0.0.1' || testUrl.pathname !== '/pedreirosbr_safety') {
  throw new Error('TEST_DATABASE_URL deve apontar para 127.0.0.1/pedreirosbr_safety');
}
process.env.DATABASE_URL = testUrl.href;
process.env.OFICIO_SLUG = 'pedreiro';
process.env.PERFIL_PUBLICO_ENABLED = 'true';
process.env.WHATSAPP_TOKEN = 'test-token';
process.env.WHATSAPP_PHONE_NUMBER_ID = 'test-phone';
process.env.OWNER_ALERT_WHATSAPP = '31988887777';
delete process.env.PORTFOLIO_ENABLED; // padrão: ligado

require.extensions['.ts'] = (module, filename) => {
  const source = fs.readFileSync(filename, 'utf8');
  module._compile(ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true,
  } }).outputText, filename);
};

const sharp = require('sharp');
const { prisma } = require('../src/lib/db.ts');
const fotos = require('../src/lib/perfil-publico/fotos.ts');
const { buscarPerfilPublico, listarPerfisPublicosSitemap } = require('../src/lib/perfil-publico/dados.ts');
const { tratarComandoPerfil, tratarFotoRecebida } = require('../src/lib/perfil-publico/comandos.ts');
const { tratarComandoModeracaoFoto, lerComandoModeracao } = require('../src/lib/perfil-publico/moderacao.ts');
const { interpretarData, interpretarDias, disponibilidadeVisivel } = require('../src/lib/perfil-publico/disponibilidade.ts');
const { criarLinkEdicao, consumirLinkEdicao, sessaoAtual } = require('../src/lib/perfil-publico/sessao.ts');
const edicao = require('../src/lib/perfil-publico/edicao.ts');
const imagemRoute = require('../src/app/pedreiro/[slug]/foto/[codigo]/route.ts');

let IMG_JPEG, IMG_ORIENT, IMG_GIF;
before(async () => {
  IMG_JPEG = await sharp({ create: { width: 800, height: 600, channels: 3, background: { r: 120, g: 90, b: 60 } } }).jpeg().toBuffer();
  // 2000x1000 com orientação EXIF 6 (girar 90°) e metadados — para testar rotate() + remoção de EXIF.
  IMG_ORIENT = await sharp({ create: { width: 2000, height: 1000, channels: 3, background: { r: 10, g: 20, b: 30 } } })
    .withMetadata({ orientation: 6 }).jpeg().toBuffer();
  IMG_GIF = await sharp({ create: { width: 40, height: 40, channels: 3, background: { r: 1, g: 2, b: 3 } } }).gif().toBuffer();
});

async function limpar() {
  await prisma.photoModerationLog.deleteMany();
  await prisma.profilePhoto.deleteMany();
  await prisma.perfilEditSession.deleteMany();
  await prisma.verificationRequest.deleteMany();
  await prisma.outboundMessage.deleteMany();
  await prisma.contatoWhatsapp.deleteMany();
  await prisma.requestLimit.deleteMany();
  await prisma.professional.deleteMany();
}

const PRO = {
  id: 'pro-foto', nome: 'João da Silva', whatsapp: '11988887777', territorySlug: 'uberlandia-mg',
  status: 'capturado', verifiedAt: new Date(), perfilPublicoOptIn: true, slug: 'joao-abc23',
};
async function criarPro(extra = {}) {
  return prisma.professional.create({ data: { ...PRO, ...extra } });
}

let fetchCalls;
beforeEach(async () => {
  await limpar();
  process.env.PERFIL_PUBLICO_ENABLED = 'true';
  delete process.env.PORTFOLIO_ENABLED;
  fetchCalls = [];
  global.fetch = async (url, init = {}) => {
    const u = new URL(url);
    fetchCalls.push({ url: u.href, host: u.hostname, path: u.pathname, method: init.method || 'GET' });
    if (u.hostname === 'graph.facebook.com' && /\/media-123$/.test(u.pathname)) {
      return new Response(JSON.stringify({ url: 'https://lookaside.fbcdn.net/m/media-123', mime_type: 'image/jpeg', file_size: IMG_JPEG.length }), { status: 200 });
    }
    if (u.hostname === 'lookaside.fbcdn.net') {
      return new Response(IMG_JPEG, { status: 200, headers: { 'content-type': 'image/jpeg' } });
    }
    if (u.hostname === 'graph.facebook.com' && u.pathname.endsWith('/messages')) {
      return new Response(JSON.stringify({ messages: [{ id: 'out-' + fetchCalls.length }] }), { status: 200 });
    }
    throw new Error('Rede não permitida no teste: ' + u.href);
  };
});
after(async () => { await prisma.$disconnect(); });

// ---------- Processamento ----------
test('processamento: remove EXIF, respeita orientação e reduz ao limite; saída WebP', async () => {
  const r = await fotos.processarImagem(IMG_ORIENT);
  assert.equal(r.ok, true);
  assert.equal(r.contentType, 'image/webp');
  // 2000x1000 com orientação 6 (girar 90°) vira 1000x2000 e é reduzido para caber em 1600 no lado maior.
  assert.ok(r.altura >= r.largura, 'rotate() deve ter girado para retrato');
  assert.ok(r.largura <= fotos.MAX_LADO && r.altura <= fotos.MAX_LADO);
  assert.ok(r.tamanho <= fotos.MAX_SAIDA_BYTES);
  const meta = await sharp(Buffer.from(r.bytes)).metadata();
  assert.equal(meta.format, 'webp');
  assert.equal(meta.exif, undefined, 'saída não pode ter EXIF');
  assert.ok(!meta.orientation || meta.orientation === 1, 'orientação já aplicada, sem tag residual');
});

test('processamento: recusa entrada acima de 6 MB, tipo não suportado e imagem ilegível', async () => {
  assert.equal((await fotos.processarImagem(Buffer.alloc(fotos.MAX_ENTRADA_BYTES + 1))).motivo, 'muito_grande');
  assert.equal((await fotos.processarImagem(IMG_GIF)).motivo, 'formato_invalido');
  assert.equal((await fotos.processarImagem(Buffer.from('isto não é uma imagem'))).motivo, 'ilegivel');
  assert.equal((await fotos.processarImagem(Buffer.alloc(0))).motivo, 'vazia');
});

// ---------- Moderação prévia ----------
test('moderação: foto entra PENDENTE, não aparece até aprovar; só operador aprova; remoção despublica', async () => {
  await criarPro({ perfilBio: 'Faço reboco e muro há 15 anos.' });
  const add = await fotos.adicionarFotoPendente(PRO.id, IMG_JPEG, 'whatsapp');
  assert.equal(add.ok, true);
  const codigo = add.codigo;

  // Pendente: não entra na galeria nem na rota de imagem.
  assert.deepEqual(await fotos.listarFotosAprovadas(PRO.id), []);
  assert.equal(await fotos.buscarFotoParaServir(PRO.slug, codigo), null);
  const perfilAntes = await buscarPerfilPublico(PRO.slug);
  assert.equal(perfilAntes.fotos.length, 0);
  assert.equal(perfilAntes.indexavel, false, 'sem foto aprovada, continua noindex');

  // Só o operador aprova. Um não-operador não vira moderação.
  const respN = [];
  assert.equal(await tratarComandoModeracaoFoto('5511999990000', 'APROVAR FOTO ' + codigo, async (_p, t) => respN.push(t)), false);
  assert.equal((await prisma.profilePhoto.findUnique({ where: { codigo } })).status, 'PENDENTE');

  const resp = [];
  assert.equal(await tratarComandoModeracaoFoto('5531988887777', 'APROVAR FOTO ' + codigo, async (_p, t) => resp.push(t)), true);
  assert.equal((await prisma.profilePhoto.findUnique({ where: { codigo } })).status, 'APROVADA');

  // Agora aparece.
  assert.equal((await fotos.listarFotosAprovadas(PRO.id)).length, 1);
  const servir = await fotos.buscarFotoParaServir(PRO.slug, codigo);
  assert.ok(servir && servir.contentType === 'image/webp');
  const perfilDepois = await buscarPerfilPublico(PRO.slug);
  assert.equal(perfilDepois.fotos.length, 1);
  assert.equal(perfilDepois.indexavel, true);

  // Operador remove (despublica) mesmo depois de aprovada.
  assert.equal(await tratarComandoModeracaoFoto('5531988887777', 'REMOVER FOTO ' + codigo, async () => {}), true);
  assert.equal((await prisma.profilePhoto.findUnique({ where: { codigo } })).status, 'REMOVIDA');
  assert.equal(await fotos.buscarFotoParaServir(PRO.slug, codigo), null);

  // Registro de moderação guardado, sem bytes.
  const logs = await prisma.photoModerationLog.findMany({ where: { photoCodigo: codigo }, orderBy: { criadoEm: 'asc' } });
  assert.deepEqual(logs.map((l) => l.acao), ['ENVIADA', 'APROVADA', 'REMOVIDA']);
  assert.equal(JSON.stringify(logs).includes('bytes'), false);
});

test('moderação: limite de 8 fotos publicadas por profissional', async () => {
  await criarPro();
  for (let i = 0; i < fotos.MAX_FOTOS_PUBLICADAS; i++) {
    assert.equal((await fotos.adicionarFotoPendente(PRO.id, IMG_JPEG, 'whatsapp')).ok, true, 'foto ' + i);
  }
  assert.equal((await fotos.adicionarFotoPendente(PRO.id, IMG_JPEG, 'whatsapp')).motivo, 'limite');
});

test('o próprio pedreiro remove as fotos dele; não remove de outro', async () => {
  await criarPro();
  await prisma.professional.create({ data: { id: 'outro', nome: 'Maria', whatsapp: '11955554444', territorySlug: 'uberlandia-mg', verifiedAt: new Date(), perfilPublicoOptIn: true, slug: 'maria-xyz34' } });
  const minha = (await fotos.adicionarFotoPendente(PRO.id, IMG_JPEG, 'whatsapp')).codigo;
  const dela = (await fotos.adicionarFotoPendente('outro', IMG_JPEG, 'whatsapp')).codigo;
  assert.equal((await fotos.removerFoto(dela, { professionalId: PRO.id, ator: 'pedreiro' })).ok, false);
  assert.equal((await fotos.removerFoto(minha, { professionalId: PRO.id, ator: 'pedreiro' })).ok, true);
});

// ---------- Rota de imagem ----------
async function statusImagem(slug, codigo) {
  const resp = await imagemRoute.GET(new Request('https://pedreirosbr.com.br/pedreiro/' + slug + '/foto/' + codigo), { params: Promise.resolve({ slug, codigo }) });
  return resp.status;
}
test('rota de imagem: 404 para foto pendente/removida/inexistente e com portfólio desligado; 200 só aprovada', async () => {
  await criarPro();
  const add = await fotos.adicionarFotoPendente(PRO.id, IMG_JPEG, 'whatsapp');
  assert.equal(await statusImagem(PRO.slug, add.codigo), 404, 'pendente');
  assert.equal(await statusImagem(PRO.slug, 'naoexiste'), 404);
  await fotos.aprovarFoto(add.codigo, 'operador');
  assert.equal(await statusImagem(PRO.slug, add.codigo), 200, 'aprovada');
  // Slug errado não serve a foto.
  assert.equal(await statusImagem('outro-slug99', add.codigo), 404);
  // Portfólio desligado: 404 mesmo aprovada.
  process.env.PORTFOLIO_ENABLED = 'false';
  assert.equal(await statusImagem(PRO.slug, add.codigo), 404);
  delete process.env.PORTFOLIO_ENABLED;
});

// ---------- Disponibilidade ----------
test('disponibilidade: parse de data e dias; some com mais de 30 dias', () => {
  const hoje = new Date(2026, 11, 8);
  assert.equal(interpretarData('hoje', hoje).getTime(), new Date(2026, 11, 8).getTime());
  assert.equal(interpretarData('15/03', hoje).getMonth(), 2);
  assert.equal(interpretarData('31/02', hoje), null);
  assert.equal(interpretarData('amanhã cedo', hoje), null);
  assert.deepEqual(interpretarDias('seg,ter,qua').dias, ['seg', 'ter', 'qua']);
  assert.deepEqual(interpretarDias('segunda a sexta').dias, ['seg', 'ter', 'qua', 'qui', 'sex']);
  assert.deepEqual(interpretarDias('dias úteis').dias, ['seg', 'ter', 'qua', 'qui', 'sex']);
  assert.equal(disponibilidadeVisivel(new Date(Date.now() - 10 * 86400000)), true);
  assert.equal(disponibilidadeVisivel(new Date(Date.now() - 31 * 86400000)), false);
  assert.equal(disponibilidadeVisivel(null), false);
});

test('comandos DISPONIVEL/DIAS gravam e aparecem no perfil; expiram após 30 dias', async () => {
  await criarPro({ perfilBio: 'Faço reboco.' });
  const resp = [];
  const responder = async (_p, t) => resp.push(t);
  const de = '5511988887777';
  assert.equal(await tratarComandoPerfil(de, 'DISPONIVEL HOJE', responder), true);
  assert.equal(await tratarComandoPerfil(de, 'DIAS seg,ter,qua', responder), true);
  let p = await buscarPerfilPublico(PRO.slug);
  assert.ok(p.disponibilidade);
  assert.deepEqual(p.disponibilidade.dias, ['Segunda', 'Terça', 'Quarta']);
  // Envelhece a atualização: a disponibilidade some da página.
  await prisma.professional.update({ where: { id: PRO.id }, data: { disponibilidadeAtualizadaEm: new Date(Date.now() - 40 * 86400000) } });
  p = await buscarPerfilPublico(PRO.slug);
  assert.equal(p.disponibilidade, null);
});

// ---------- Link mágico / sessão ----------
test('link mágico: uso único, expiração e sessão em cookie', async () => {
  await criarPro();
  const link = await criarLinkEdicao(PRO.id, PRO.whatsapp);
  const token = new URL(link).searchParams.get('t');
  assert.match(token, /^[a-f0-9]{48}$/);
  const s1 = await consumirLinkEdicao(token);
  assert.ok(s1 && s1.cookie && s1.csrf);
  // Uso único: o mesmo token não abre outra sessão.
  assert.equal(await consumirLinkEdicao(token), null);
  // A sessão criada é válida.
  const sess = await sessaoAtual(s1.cookie);
  assert.equal(sess.professionalId, PRO.id);
  assert.equal(sess.csrf, s1.csrf);
  // Sessão expirada não vale.
  await prisma.perfilEditSession.updateMany({ data: { expiresAt: new Date(Date.now() - 60000) } });
  assert.equal(await sessaoAtual(s1.cookie), null);
  // Link expirado não abre sessão.
  const link2 = await criarLinkEdicao(PRO.id, PRO.whatsapp);
  const token2 = new URL(link2).searchParams.get('t');
  await prisma.verificationRequest.updateMany({ where: { kind: 'PERFIL_EDIT' }, data: { expiresAt: new Date(Date.now() - 60000) } });
  assert.equal(await consumirLinkEdicao(token2), null);
});

test('EDITAR PERFIL devolve link de edição pelo WhatsApp', async () => {
  await criarPro();
  const resp = [];
  assert.equal(await tratarComandoPerfil('5511988887777', 'EDITAR PERFIL', async (_p, t) => resp.push(t)), true);
  assert.match(resp.at(-1), /\/pedreiro\/editar\/entrar\?t=[a-f0-9]{48}/);
  assert.equal(await prisma.verificationRequest.count({ where: { kind: 'PERFIL_EDIT' } }), 1);
});

// ---------- Foto pelo WhatsApp (webhook) ----------
test('foto enviada pelo WhatsApp: baixa, processa, grava PENDENTE e avisa operador', async () => {
  await criarPro();
  const resp = [];
  const ok = await tratarFotoRecebida('5511988887777', { id: 'media-123' }, async (_p, t) => resp.push(t));
  assert.equal(ok, true);
  assert.ok(fetchCalls.some((c) => c.path.endsWith('/media-123')), 'buscou a URL da mídia');
  assert.ok(fetchCalls.some((c) => c.host === 'lookaside.fbcdn.net'), 'baixou os bytes');
  const foto = await prisma.profilePhoto.findFirst({ where: { professionalId: PRO.id } });
  assert.equal(foto.status, 'PENDENTE');
  assert.equal(foto.origem, 'whatsapp');
  assert.equal(foto.contentType, 'image/webp');
  assert.ok(foto.licencaAceitaEm);
  // Avisou o operador pela outbox (sem enviar ainda).
  assert.equal(await prisma.outboundMessage.count({ where: { kind: 'ALERT_FOTO' } }), 1);
  assert.match(resp.at(-1), new RegExp(foto.codigo));
});

test('imagem de quem não publicou perfil não vira foto', async () => {
  await criarPro({ perfilPublicoOptIn: false });
  const resp = [];
  await tratarFotoRecebida('5511988887777', { id: 'media-123' }, async (_p, t) => resp.push(t));
  assert.equal(await prisma.profilePhoto.count(), 0);
  assert.match(resp.at(-1), /PUBLICAR PERFIL/);
});

// ---------- Ações da página de edição ----------
test('edição: salvar bio limpa contato; disponibilidade; upload exige licença', async () => {
  await criarPro();
  assert.equal((await edicao.salvarBio(PRO.id, 'Faço reboco e alvenaria há quinze anos. Zap 11 98888-7777')).ok, true);
  const p1 = await prisma.professional.findUnique({ where: { id: PRO.id } });
  assert.match(p1.perfilBio, /Faço reboco/);
  assert.doesNotMatch(p1.perfilBio, /98888/);

  assert.equal((await edicao.salvarDisponibilidade(PRO.id, '15/03', 'seg,ter')).ok, true);
  const p2 = await prisma.professional.findUnique({ where: { id: PRO.id } });
  assert.deepEqual(p2.diasAtendimento, ['seg', 'ter']);
  assert.ok(p2.disponivelAPartirDe);

  // Upload sem aceitar a licença é recusado; com aceite, entra como pendente.
  assert.equal((await edicao.adicionarFotoUpload(PRO.id, IMG_JPEG, false)).ok, false);
  assert.equal(await prisma.profilePhoto.count(), 0);
  assert.equal((await edicao.adicionarFotoUpload(PRO.id, IMG_JPEG, true)).ok, true);
  assert.equal(await prisma.profilePhoto.count({ where: { status: 'PENDENTE' } }), 1);
});

// ---------- Sitemap / indexabilidade ----------
test('sitemap de perfis: só com bio E foto aprovada (coerente com noindex)', async () => {
  await criarPro({ perfilBio: 'Faço reboco e muro há 15 anos.' });
  // Só com bio, sem foto aprovada: fora do sitemap.
  assert.deepEqual(await listarPerfisPublicosSitemap(), []);
  const add = await fotos.adicionarFotoPendente(PRO.id, IMG_JPEG, 'whatsapp');
  // Pendente ainda não conta.
  assert.deepEqual(await listarPerfisPublicosSitemap(), []);
  await fotos.aprovarFoto(add.codigo, 'operador');
  const sm = await listarPerfisPublicosSitemap();
  assert.deepEqual(sm.map((x) => x.slug), [PRO.slug]);
});

test('moderação: comando é lido com tolerância; só número do operador', () => {
  assert.deepEqual(lerComandoModeracao('APROVAR FOTO abc23'), { acao: 'aprovar', codigo: 'abc23' });
  assert.deepEqual(lerComandoModeracao('remover foto XyZ99'), { acao: 'remover', codigo: 'xyz99' });
  assert.equal(lerComandoModeracao('aprovar foto'), null);
  assert.equal(lerComandoModeracao('oi'), null);
});
