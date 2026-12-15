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
process.env.WHATSAPP_APP_SECRET = 'test-secret';
process.env.WHATSAPP_VERIFY_TOKEN = 'test-verify';
delete process.env.PORTFOLIO_ENABLED; // padrão: ligado

require.extensions['.ts'] = (module, filename) => {
  const source = fs.readFileSync(filename, 'utf8');
  module._compile(ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true,
  } }).outputText, filename);
};
const { createHmac } = require('node:crypto');
const { NextRequest } = require('next/server');
const sharp = require('sharp');
const { prisma } = require('../src/lib/db.ts');
const fotos = require('../src/lib/perfil-publico/fotos.ts');
const { buscarPerfilPublico, listarPerfisPublicosSitemap } = require('../src/lib/perfil-publico/dados.ts');
const { tratarComandoPerfil, tratarFotoRecebida, limparBio } = require('../src/lib/perfil-publico/comandos.ts');
const { tratarComandoModeracaoFoto, lerComandoModeracao } = require('../src/lib/perfil-publico/moderacao.ts');
const { interpretarData, interpretarDias, disponibilidadeVisivel } = require('../src/lib/perfil-publico/disponibilidade.ts');
const { criarLinkEdicao, consumirLinkEdicao, COOKIE_SESSAO } = require('../src/lib/perfil-publico/sessao.ts');
const edicao = require('../src/lib/perfil-publico/edicao.ts');
const { registrarEntrada, janelaAberta } = require('../src/lib/contato-whatsapp.ts');
const { canonicoWhatsApp } = require('../src/lib/public-request.ts');
const { processarOutbox } = require('../src/lib/outbox.ts');
const imagemRoute = require('../src/app/pedreiro/[slug]/foto/[codigo]/route.ts');
const previaRoute = require('../src/app/pedreiro/foto-previa/[codigo]/route.ts');
const entrarRoute = require('../src/app/pedreiro/editar/entrar/route.ts');
const acaoRoute = require('../src/app/pedreiro/editar/acao/route.ts');
const metaWebhook = require('../src/app/api/whatsapp/webhook/route.ts');

// Webhook assinado (como a Meta envia): legenda de imagem nunca pode virar comando de texto.
function webhookImagem(id, caption) {
  const body = JSON.stringify({ object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: {
    metadata: { phone_number_id: 'test-phone' },
    messages: [{ id, from: '5511988887777', type: 'image', image: { id: 'media-123', caption }, timestamp: String(Math.floor(Date.now() / 1000)) }],
  } }] }] });
  const sig = 'sha256=' + createHmac('sha256', 'test-secret').update(body).digest('hex');
  return metaWebhook.POST(new NextRequest('https://pedreirosbr.com.br/api/whatsapp/webhook', { method: 'POST', body, headers: { 'x-hub-signature-256': sig, 'content-type': 'application/json' } }));
}

let IMG_JPEG, IMG_ORIENT, IMG_GIF, IMG_AVIF, IMG_GPS;
before(async () => {
  IMG_JPEG = await sharp({ create: { width: 800, height: 600, channels: 3, background: { r: 120, g: 90, b: 60 } } }).jpeg().toBuffer();
  IMG_ORIENT = await sharp({ create: { width: 2000, height: 1000, channels: 3, background: { r: 10, g: 20, b: 30 } } })
    .withMetadata({ orientation: 6 }).jpeg().toBuffer();
  IMG_GIF = await sharp({ create: { width: 40, height: 40, channels: 3, background: { r: 1, g: 2, b: 3 } } }).gif().toBuffer();
  IMG_AVIF = await sharp({ create: { width: 60, height: 60, channels: 3, background: { r: 5, g: 6, b: 7 } } }).avif().toBuffer();
  // Entrada COM GPS conhecido (IFD3): GPSDateStamp distintivo para comprovar na entrada e ausência na saída.
  IMG_GPS = await sharp({ create: { width: 1200, height: 800, channels: 3, background: { r: 30, g: 60, b: 90 } } })
    .withExif({ IFD0: { Copyright: 'PBRTEST' }, IFD3: { GPSLatitudeRef: 'S', GPSLongitudeRef: 'W', GPSDateStamp: '2020:07:15' } }).jpeg().toBuffer();
});

async function limpar() {
  await prisma.photoModerationLog.deleteMany();
  await prisma.profilePhoto.deleteMany();
  await prisma.perfilEditSession.deleteMany();
  await prisma.verificationRequest.deleteMany();
  await prisma.outboundMessage.deleteMany();
  await prisma.contatoWhatsapp.deleteMany();
  await prisma.requestLimit.deleteMany();
  await prisma.creditoMovimento.deleteMany(); await prisma.extraCompra.deleteMany(); await prisma.professional.deleteMany();
}

const PRO = {
  id: 'pro-foto', nome: 'João da Silva', whatsapp: '11988887777', territorySlug: 'uberlandia-mg',
  status: 'capturado', verifiedAt: new Date(), perfilPublicoOptIn: true, slug: 'joao-abc23',
};
async function criarPro(extra = {}) { return prisma.professional.create({ data: { ...PRO, ...extra } }); }

let msgCalls;
beforeEach(async () => {
  await limpar();
  process.env.PERFIL_PUBLICO_ENABLED = 'true';
  delete process.env.PORTFOLIO_ENABLED;
  msgCalls = [];
  global.fetch = async (url, init = {}) => {
    const u = new URL(url);
    if (u.hostname === 'graph.facebook.com' && /\/media-123$/.test(u.pathname)) {
      return new Response(JSON.stringify({ url: 'https://lookaside.fbcdn.net/m/media-123', mime_type: 'image/jpeg', file_size: IMG_JPEG.length }), { status: 200 });
    }
    if (u.hostname === 'lookaside.fbcdn.net') {
      return new Response(new Uint8Array(IMG_JPEG), { status: 200, headers: { 'content-type': 'image/jpeg' } });
    }
    if (u.hostname === 'graph.facebook.com' && u.pathname.endsWith('/messages')) {
      const body = init.body ? JSON.parse(init.body) : null;
      msgCalls.push(body);
      return new Response(JSON.stringify({ messages: [{ id: 'out-' + msgCalls.length }] }), { status: 200 });
    }
    throw new Error('Rede não permitida no teste: ' + u.href);
  };
});
after(async () => { await prisma.$disconnect(); });

// ---------- Processamento ----------
test('processamento: remove EXIF, respeita orientação, cabe em 400 KB; recusa AVIF/tipo/limite', async () => {
  const r = await fotos.processarImagem(IMG_ORIENT);
  assert.equal(r.ok, true);
  assert.equal(r.contentType, 'image/webp');
  assert.ok(r.altura >= r.largura, 'rotate() girou para retrato');
  assert.ok(r.largura <= fotos.MAX_LADO && r.altura <= fotos.MAX_LADO);
  assert.ok(r.tamanho <= fotos.MAX_SAIDA_BYTES, 'saída dentro do teto de 400 KB');
  const meta = await sharp(Buffer.from(r.bytes)).metadata();
  assert.equal(meta.format, 'webp');
  assert.equal(meta.exif, undefined);
  assert.ok(!meta.orientation || meta.orientation === 1);
  // Recusas (HEIC/HEIF e AVIF ficam de fora; só JPG/PNG/WebP):
  assert.equal((await fotos.processarImagem(IMG_AVIF)).motivo, 'formato_invalido', 'AVIF recusado');
  assert.equal((await fotos.processarImagem(IMG_GIF)).motivo, 'formato_invalido');
  assert.equal((await fotos.processarImagem(Buffer.alloc(fotos.MAX_ENTRADA_BYTES + 1))).motivo, 'muito_grande');
  assert.equal((await fotos.processarImagem(Buffer.from('nao e imagem'))).motivo, 'ilegivel');
  assert.equal((await fotos.processarImagem(Buffer.alloc(0))).motivo, 'vazia');
});

test('processamento: GPS presente na entrada é removido na saída', async () => {
  // Comprova o GPS na ENTRADA (GPSDateStamp distintivo no bloco EXIF).
  const metaEntrada = await sharp(IMG_GPS).metadata();
  assert.ok(metaEntrada.exif, 'entrada tem EXIF');
  assert.ok(metaEntrada.exif.toString('latin1').includes('2020:07:15'), 'entrada tem GPS conhecido');
  // Processa e comprova a AUSÊNCIA de qualquer EXIF (logo, sem GPS) na saída.
  const r = await fotos.processarImagem(IMG_GPS);
  assert.equal(r.ok, true);
  const metaSaida = await sharp(Buffer.from(r.bytes)).metadata();
  assert.equal(metaSaida.exif, undefined, 'saída não tem EXIF/GPS');
});

// ---------- Moderação prévia ----------
test('moderação: PENDENTE não aparece; só operador aprova; prévia privada vê a foto antes; remoção despublica', async () => {
  await criarPro({ perfilBio: 'Faço reboco e muro há 15 anos.' });
  const add = await fotos.registrarFoto(PRO.id, IMG_JPEG, { origem: 'whatsapp', exigeAceite: false });
  assert.equal(add.ok, true);
  const codigo = add.codigo;

  assert.deepEqual(await fotos.listarFotosAprovadas(PRO.id), []);
  assert.equal(await fotos.buscarFotoParaServir(PRO.slug, codigo), null);
  assert.equal((await buscarPerfilPublico(PRO.slug)).fotos.length, 0);
  assert.equal((await buscarPerfilPublico(PRO.slug)).indexavel, false);

  // Prévia privada do operador: com o token (do aviso) vê a foto PENDENTE; sem token, 404.
  const aviso = await prisma.outboundMessage.findFirst({ where: { kind: 'ALERT_FOTO' } });
  const token = new URL(aviso.payload.previewUrl).searchParams.get('t');
  assert.ok(await fotos.buscarFotoPrevia(codigo, token));
  assert.equal(await fotos.buscarFotoPrevia(codigo, 'f'.repeat(48)), null, 'token errado = 404');

  // Só o operador aprova.
  assert.equal(await tratarComandoModeracaoFoto('5511999990000', 'APROVAR FOTO ' + codigo, async () => {}), false);
  assert.equal((await prisma.profilePhoto.findUnique({ where: { codigo } })).status, 'PENDENTE');
  assert.equal(await tratarComandoModeracaoFoto('5531988887777', 'APROVAR FOTO ' + codigo, async () => {}), true);
  assert.equal((await prisma.profilePhoto.findUnique({ where: { codigo } })).status, 'APROVADA');

  assert.equal((await fotos.listarFotosAprovadas(PRO.id)).length, 1);
  assert.ok(await fotos.buscarFotoParaServir(PRO.slug, codigo));
  const perfil = await buscarPerfilPublico(PRO.slug);
  assert.equal(perfil.fotos.length, 1);
  assert.equal(perfil.indexavel, true);

  // Operador remove depois de aprovada: some da pública e da prévia (token zerado).
  assert.equal(await tratarComandoModeracaoFoto('5531988887777', 'REMOVER FOTO ' + codigo, async () => {}), true);
  assert.equal((await prisma.profilePhoto.findUnique({ where: { codigo } })).status, 'REMOVIDA');
  assert.equal(await fotos.buscarFotoParaServir(PRO.slug, codigo), null);
  assert.equal(await fotos.buscarFotoPrevia(codigo, token), null);

  const logs = await prisma.photoModerationLog.findMany({ where: { photoCodigo: codigo }, orderBy: { criadoEm: 'asc' } });
  assert.deepEqual(logs.map((l) => l.acao), ['ENVIADA', 'APROVADA', 'REMOVIDA']);
  assert.equal(JSON.stringify(logs).includes('bytes'), false);
});

test('moderação: limite de 8 e idempotência por id da mensagem', async () => {
  await criarPro();
  for (let i = 0; i < fotos.MAX_FOTOS_PUBLICADAS; i++) {
    assert.equal((await fotos.registrarFoto(PRO.id, IMG_JPEG, { origem: 'whatsapp', exigeAceite: false })).ok, true, 'foto ' + i);
  }
  assert.equal((await fotos.registrarFoto(PRO.id, IMG_JPEG, { origem: 'whatsapp', exigeAceite: false })).motivo, 'limite');
  // Idempotência: mesmo mensagemId não cria duas fotos.
  await prisma.profilePhoto.deleteMany();
  const a = await fotos.registrarFoto(PRO.id, IMG_JPEG, { origem: 'whatsapp', mensagemId: 'wamid.X', exigeAceite: false });
  const b = await fotos.registrarFoto(PRO.id, IMG_JPEG, { origem: 'whatsapp', mensagemId: 'wamid.X', exigeAceite: false });
  assert.equal(a.codigo, b.codigo);
  assert.equal(b.jaExistia, true);
  assert.equal(await prisma.profilePhoto.count(), 1);
});

test('o próprio pedreiro remove as fotos dele; não remove de outro', async () => {
  await criarPro();
  await prisma.professional.create({ data: { id: 'outro', nome: 'Maria', whatsapp: '11955554444', territorySlug: 'uberlandia-mg', verifiedAt: new Date(), perfilPublicoOptIn: true, slug: 'maria-xyz34' } });
  const minha = (await fotos.registrarFoto(PRO.id, IMG_JPEG, { origem: 'whatsapp', exigeAceite: false })).codigo;
  const dela = (await fotos.registrarFoto('outro', IMG_JPEG, { origem: 'whatsapp', exigeAceite: false })).codigo;
  assert.equal((await fotos.removerFoto(dela, { professionalId: PRO.id, ator: 'pedreiro' })).ok, false);
  assert.equal((await fotos.removerFoto(minha, { professionalId: PRO.id, ator: 'pedreiro' })).ok, true);
});

// ---------- Rota de imagem pública ----------
async function statusImagem(slug, codigo, headers) {
  return imagemRoute.GET(new Request('https://pedreirosbr.com.br/pedreiro/' + slug + '/foto/' + codigo, { headers: headers || {} }), { params: Promise.resolve({ slug, codigo }) });
}
test('rota pública: 404 pendente/removida/inexistente/portfólio off; 200 só aprovada; no-cache + ETag; revogação após 200', async () => {
  await criarPro();
  const add = await fotos.registrarFoto(PRO.id, IMG_JPEG, { origem: 'whatsapp', exigeAceite: false });
  assert.equal((await statusImagem(PRO.slug, add.codigo)).status, 404, 'pendente');
  assert.equal((await statusImagem(PRO.slug, 'naoexiste')).status, 404);
  await fotos.aprovarFoto(add.codigo, 'operador');
  const ok = await statusImagem(PRO.slug, add.codigo);
  assert.equal(ok.status, 200);
  assert.match(ok.headers.get('cache-control'), /no-cache/);
  assert.doesNotMatch(ok.headers.get('cache-control'), /stale-while-revalidate/);
  const etag = ok.headers.get('etag');
  assert.ok(etag, 'tem ETag');
  // Revalidação: If-None-Match com o mesmo ETag → 304.
  assert.equal((await statusImagem(PRO.slug, add.codigo, { 'if-none-match': etag })).status, 304);
  assert.equal((await statusImagem('outro-slug99', add.codigo)).status, 404);
  // Revogação após 200: remover a foto faz a origem devolver 404 mesmo com o ETag conhecido.
  await fotos.removerFoto(add.codigo, { ator: 'operador' });
  assert.equal((await statusImagem(PRO.slug, add.codigo, { 'if-none-match': etag })).status, 404);
  // Portfólio off também derruba na hora.
  const add2 = await fotos.registrarFoto(PRO.id, IMG_JPEG, { origem: 'whatsapp', exigeAceite: false });
  await fotos.aprovarFoto(add2.codigo, 'operador');
  process.env.PORTFOLIO_ENABLED = 'false';
  assert.equal((await statusImagem(PRO.slug, add2.codigo)).status, 404);
  delete process.env.PORTFOLIO_ENABLED;
});

test('rota de prévia privada: no-store + noindex; 404 sem token/ token errado', async () => {
  await criarPro();
  const add = await fotos.registrarFoto(PRO.id, IMG_JPEG, { origem: 'whatsapp', exigeAceite: false });
  const aviso = await prisma.outboundMessage.findFirst({ where: { kind: 'ALERT_FOTO' } });
  const token = new URL(aviso.payload.previewUrl).searchParams.get('t');
  const prev = async (cod, t) => previaRoute.GET(new Request('https://pedreirosbr.com.br/pedreiro/foto-previa/' + cod + (t ? '?t=' + t : '')), { params: Promise.resolve({ codigo: cod }) });
  const ok = await prev(add.codigo, token);
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('cache-control'), 'no-store, max-age=0');
  assert.match(ok.headers.get('x-robots-tag'), /noindex/);
  assert.equal((await prev(add.codigo, null)).status, 404);
  assert.equal((await prev(add.codigo, 'a'.repeat(48))).status, 404);
});

// ---------- Licença por WhatsApp ----------
test('licença: legenda FOTO = aceite imediato (PENDENTE + aviso); sem legenda = AGUARDANDO_ACEITE até SIM', async () => {
  await criarPro();
  const resp = [];
  const responder = async (_p, t) => resp.push(t);
  // Com legenda FOTO: entra PENDENTE e avisa o operador.
  assert.equal(await tratarFotoRecebida('5511988887777', { id: 'media-123' }, responder, 'FOTO', 'wamid.1'), true);
  const f1 = await prisma.profilePhoto.findFirst({ where: { mensagemId: 'wamid.1' } });
  assert.equal(f1.status, 'PENDENTE');
  assert.ok(f1.licencaAceitaEm);
  assert.equal(await prisma.outboundMessage.count({ where: { kind: 'ALERT_FOTO' } }), 1);

  // Sem legenda: fica AGUARDANDO_ACEITE, sem aviso, pede SIM.
  await prisma.profilePhoto.deleteMany();
  await prisma.outboundMessage.deleteMany();
  assert.equal(await tratarFotoRecebida('5511988887777', { id: 'media-123' }, responder, '', 'wamid.2'), true);
  const f2 = await prisma.profilePhoto.findFirst({ where: { mensagemId: 'wamid.2' } });
  assert.equal(f2.status, 'AGUARDANDO_ACEITE');
  assert.equal(f2.licencaAceitaEm, null);
  assert.equal(await prisma.outboundMessage.count({ where: { kind: 'ALERT_FOTO' } }), 0);
  assert.match(resp.at(-1), /SIM/);

  // Responde SIM: promove a PENDENTE e avisa.
  assert.equal(await tratarComandoPerfil('5511988887777', 'SIM', responder), true);
  assert.equal((await prisma.profilePhoto.findFirst({ where: { mensagemId: 'wamid.2' } })).status, 'PENDENTE');
  assert.equal(await prisma.outboundMessage.count({ where: { kind: 'ALERT_FOTO' } }), 1);
});

test('SIM sem foto aguardando não é tratado como comando de perfil (não engole)', async () => {
  await criarPro();
  assert.equal(await tratarComandoPerfil('5511988887777', 'SIM', async () => {}), false);
});

test('aceite expira em 24 h', async () => {
  await criarPro();
  await tratarFotoRecebida('5511988887777', { id: 'media-123' }, async () => {}, '', 'wamid.old');
  await prisma.profilePhoto.updateMany({ where: { mensagemId: 'wamid.old' }, data: { criadaEm: new Date(Date.now() - 25 * 3600000) } });
  const r = await fotos.aceitarLicencaFoto(PRO.id);
  assert.equal(r.ok, false);
  assert.equal(r.motivo, 'nenhuma');
});

test('imagem no RASCUNHO (antes de publicar) é aceita (fase 8: onboarding por WhatsApp)', async () => {
  // Fase 8: o profissional monta o perfil pelo WhatsApp (texto/áudio/fotos) ANTES de publicar. A foto entra
  // no rascunho e passa por conferência; só aparece no perfil público depois de aprovada E publicado.
  await criarPro({ perfilPublicoOptIn: false });
  const resp = [];
  await tratarFotoRecebida('5511988887777', { id: 'media-123' }, async (_p, t) => resp.push(t), 'FOTO', 'wamid.np');
  assert.equal(await prisma.profilePhoto.count(), 1, 'foto entra no rascunho mesmo sem publicar');
  assert.match(resp.at(-1), /confer/i);
});

// ---------- Aviso ao operador: dentro/fora da janela ----------
test('aviso de foto: texto livre dentro da janela, template fora', async () => {
  await criarPro();
  await fotos.registrarFoto(PRO.id, IMG_JPEG, { origem: 'whatsapp', exigeAceite: false }); // enfileira ALERT_FOTO
  // Janela ABERTA: operador escreveu há pouco (chave canônica internacional).
  await registrarEntrada(prisma, '5531988887777', new Date());
  await processarOutbox();
  assert.equal(msgCalls.length, 1);
  assert.equal(msgCalls[0].type, 'text');
  assert.match(msgCalls[0].text.body, /foto-previa/);

  // Agora FORA da janela: template.
  await prisma.outboundMessage.deleteMany();
  await prisma.contatoWhatsapp.deleteMany();
  msgCalls = [];
  const add2 = await fotos.registrarFoto(PRO.id, IMG_JPEG, { origem: 'whatsapp', exigeAceite: false });
  assert.ok(add2.ok);
  await processarOutbox();
  assert.equal(msgCalls.length, 1);
  assert.equal(msgCalls[0].type, 'template');
});

test('janela do operador usa chave canônica (com e sem o nono dígito)', async () => {
  // A Meta pode entregar sem o 9: o webhook grava sob a forma canônica (55 + DDD + 9 + número).
  const semNono = '551188887777'; // 12 dígitos, sem o 9
  const chave = '55' + canonicoWhatsApp(semNono.slice(2));
  assert.equal(chave, '5511988887777');
  await registrarEntrada(prisma, chave, new Date());
  // Consulta pela forma canônica do número do dono (com o 9) encontra a mesma entrada.
  assert.equal(await janelaAberta(prisma, '5511988887777'), true);
});

// ---------- Disponibilidade ----------
test('disponibilidade: parse de data e dias; some com mais de 30 dias', () => {
  const hoje = new Date(2026, 11, 8);
  assert.equal(interpretarData('hoje', hoje).getTime(), new Date(2026, 11, 8).getTime());
  assert.equal(interpretarData('15/03', hoje).getMonth(), 2);
  assert.equal(interpretarData('31/02', hoje), null);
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
  assert.equal(await tratarComandoPerfil('5511988887777', 'DISPONIVEL HOJE', responder), true);
  assert.equal(await tratarComandoPerfil('5511988887777', 'DIAS seg,ter,qua', responder), true);
  let p = await buscarPerfilPublico(PRO.slug);
  assert.ok(p.disponibilidade);
  assert.deepEqual(p.disponibilidade.dias, ['Segunda', 'Terça', 'Quarta']);
  await prisma.professional.update({ where: { id: PRO.id }, data: { disponibilidadeAtualizadaEm: new Date(Date.now() - 40 * 86400000) } });
  p = await buscarPerfilPublico(PRO.slug);
  assert.equal(p.disponibilidade, null);
});

// ---------- Link mágico pela ROTA ----------
const entrarPost = (token, headers) => entrarRoute.POST(new NextRequest('https://pedreirosbr.com.br/pedreiro/editar/entrar', {
  method: 'POST', headers: { origin: 'https://pedreirosbr.com.br', 'content-type': 'application/x-www-form-urlencoded', ...(headers || {}) }, body: 't=' + token,
}));

test('link mágico: GET mostra confirmação sem consumir; POST resgata (origem + RequestLimit), cookie seguro, uso único', async () => {
  await criarPro();
  const token = new URL(await criarLinkEdicao(PRO.id, PRO.whatsapp)).searchParams.get('t');

  // GET não consome: mostra a página de confirmação e preserva o link.
  const g = await entrarRoute.GET(new NextRequest('https://pedreirosbr.com.br/pedreiro/editar/entrar?t=' + token));
  assert.equal(g.status, 200);
  assert.match(g.headers.get('content-type'), /text\/html/);
  assert.match(await g.text(), /Abrir edição/);
  assert.equal((await prisma.verificationRequest.findFirst({ where: { kind: 'PERFIL_EDIT' } })).consumedAt, null, 'GET preserva o token');
  assert.equal(await prisma.perfilEditSession.count(), 0);

  // POST sem origem → 403 (anti-CSRF).
  assert.equal((await entrarRoute.POST(new NextRequest('https://pedreirosbr.com.br/pedreiro/editar/entrar', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 't=' + token }))).status, 403);

  // POST concorrente: uso único, só um resgate abre sessão e seta cookie.
  const [a, b] = await Promise.all([entrarPost(token), entrarPost(token)]);
  const comCookie = [a, b].filter((r) => (r.headers.get('set-cookie') || '').includes(COOKIE_SESSAO + '='));
  assert.equal(comCookie.length, 1, 'só um POST abre sessão');
  const setCookie = comCookie[0].headers.get('set-cookie');
  assert.match(setCookie, /HttpOnly/i);
  assert.match(setCookie, /Secure/i);
  assert.match(setCookie, /SameSite=lax/i);
  assert.equal(await prisma.perfilEditSession.count(), 1);
});

test('link mágico: expiração e token inválido não abrem sessão', async () => {
  await criarPro();
  const link = await criarLinkEdicao(PRO.id, PRO.whatsapp);
  const token = new URL(link).searchParams.get('t');
  await prisma.verificationRequest.updateMany({ where: { kind: 'PERFIL_EDIT' }, data: { expiresAt: new Date(Date.now() - 60000) } });
  assert.equal(await consumirLinkEdicao(token), null);
  assert.equal(await consumirLinkEdicao('z'.repeat(48)), null);
  assert.equal(await prisma.perfilEditSession.count(), 0);
});

test('ação de edição: origem e CSRF inválidos são barrados (403); válido salva', async () => {
  await criarPro();
  const s = await consumirLinkEdicao(new URL(await criarLinkEdicao(PRO.id, PRO.whatsapp)).searchParams.get('t'));
  const cookie = `${COOKIE_SESSAO}=${s.cookie}`;
  const base = 'https://pedreirosbr.com.br/pedreiro/editar/acao';
  const corpo = (csrf) => `csrf=${csrf}&acao=bio&bio=${encodeURIComponent('Faço reboco e alvenaria há muitos anos.')}`;
  // Sem Origin → 403.
  let r = await acaoRoute.POST(new NextRequest(base, { method: 'POST', headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' }, body: corpo(s.csrf) }));
  assert.equal(r.status, 403);
  // Origin estranha → 403.
  r = await acaoRoute.POST(new NextRequest(base, { method: 'POST', headers: { cookie, origin: 'https://mal.example', 'content-type': 'application/x-www-form-urlencoded' }, body: corpo(s.csrf) }));
  assert.equal(r.status, 403);
  // CSRF errado → 403.
  r = await acaoRoute.POST(new NextRequest(base, { method: 'POST', headers: { cookie, origin: 'https://pedreirosbr.com.br', 'content-type': 'application/x-www-form-urlencoded' }, body: corpo('errado') }));
  assert.equal(r.status, 403);
  // Válido → 303 e bio salva.
  r = await acaoRoute.POST(new NextRequest(base, { method: 'POST', headers: { cookie, origin: 'https://pedreirosbr.com.br', 'content-type': 'application/x-www-form-urlencoded' }, body: corpo(s.csrf) }));
  assert.equal(r.status, 303);
  assert.match((await prisma.professional.findUnique({ where: { id: PRO.id } })).perfilBio, /Faço reboco/);
});

test('ação de edição: corpo acima do limite responde 413', async () => {
  await criarPro();
  const s = await consumirLinkEdicao(new URL(await criarLinkEdicao(PRO.id, PRO.whatsapp)).searchParams.get('t'));
  const grande = 'x'.repeat(6 * 1024 * 1024 + 300 * 1024);
  const r = await acaoRoute.POST(new NextRequest('https://pedreirosbr.com.br/pedreiro/editar/acao', {
    method: 'POST', headers: { cookie: `${COOKIE_SESSAO}=${s.cookie}`, origin: 'https://pedreirosbr.com.br', 'content-type': 'multipart/form-data; boundary=xx' }, body: grande,
  }));
  assert.equal(r.status, 413);
});

// ---------- Indexação ----------
test('indexação: bio + foto aprovada sempre; portfólio off = noindex e sitemap vazio', async () => {
  await criarPro({ perfilBio: 'Faço reboco e muro há 15 anos.' });
  assert.deepEqual(await listarPerfisPublicosSitemap(), []); // sem foto aprovada
  const add = await fotos.registrarFoto(PRO.id, IMG_JPEG, { origem: 'whatsapp', exigeAceite: false });
  assert.deepEqual(await listarPerfisPublicosSitemap(), []); // pendente não conta
  await fotos.aprovarFoto(add.codigo, 'operador');
  assert.deepEqual((await listarPerfisPublicosSitemap()).map((x) => x.slug), [PRO.slug]);
  assert.equal((await buscarPerfilPublico(PRO.slug)).indexavel, true);
  // Portfólio desligado: noindex e sitemap vazio.
  process.env.PORTFOLIO_ENABLED = 'false';
  assert.equal((await buscarPerfilPublico(PRO.slug)).indexavel, false);
  assert.deepEqual(await listarPerfisPublicosSitemap(), []);
  delete process.env.PORTFOLIO_ENABLED;
});

// ---------- Bio: filtro de telefone ----------
test('bio: filtra telefone com DDD e também formato local de 8/9 dígitos', () => {
  for (const t of ['me chama no 98888-7777', 'zap 988887777', 'fone 8888 7777', 'tel (34) 98888-7777', 'whats +55 34 98888 7777']) {
    const r = limparBio('Pedreiro experiente, ' + t + ', atendo rápido e com capricho sempre.');
    assert.doesNotMatch(r.bio, /\d{4}[\s.\-]?\d{4}/, 'telefone deve sair: ' + t);
    assert.equal(r.contatoRemovido, true, t);
  }
});

// ---------- Edição: ações diretas ----------
test('edição: bio limpa contato; disponibilidade; upload exige licença', async () => {
  await criarPro();
  assert.equal((await edicao.salvarBio(PRO.id, 'Faço reboco e alvenaria há quinze anos. Zap 11 98888-7777')).ok, true);
  const p1 = await prisma.professional.findUnique({ where: { id: PRO.id } });
  assert.doesNotMatch(p1.perfilBio, /98888/);
  assert.equal((await edicao.salvarDisponibilidade(PRO.id, '15/03', 'seg,ter')).ok, true);
  assert.equal((await edicao.adicionarFotoUpload(PRO.id, IMG_JPEG, false)).ok, false);
  assert.equal(await prisma.profilePhoto.count(), 0);
  assert.equal((await edicao.adicionarFotoUpload(PRO.id, IMG_JPEG, true)).ok, true);
  assert.equal(await prisma.profilePhoto.count({ where: { status: 'PENDENTE' } }), 1);
});

test('moderação: comando é lido com tolerância; só número do operador', () => {
  assert.deepEqual(lerComandoModeracao('APROVAR FOTO abc23'), { acao: 'aprovar', codigo: 'abc23' });
  assert.deepEqual(lerComandoModeracao('remover foto XyZ99'), { acao: 'remover', codigo: 'xyz99' });
  assert.equal(lerComandoModeracao('aprovar foto'), null);
});

// ---------- Teto de 8 sob concorrência (advisory lock) ----------
test('teto de 8 sob concorrência: só uma foto ocupa a última vaga', async () => {
  await criarPro();
  for (let i = 0; i < 7; i++) await fotos.registrarFoto(PRO.id, IMG_JPEG, { origem: 'whatsapp', exigeAceite: false });
  const [a, b] = await Promise.all([
    fotos.registrarFoto(PRO.id, IMG_JPEG, { origem: 'whatsapp', exigeAceite: false }),
    fotos.registrarFoto(PRO.id, IMG_JPEG, { origem: 'whatsapp', exigeAceite: false }),
  ]);
  assert.equal([a, b].filter((r) => r.ok).length, 1, 'só uma ocupa a 8ª vaga');
  assert.equal([a, b].filter((r) => !r.ok && r.motivo === 'limite').length, 1);
  assert.equal(await prisma.profilePhoto.count({ where: { professionalId: PRO.id, status: { in: ['PENDENTE', 'APROVADA'] } } }), 8);
});

// ---------- AGUARDANDO_ACEITE: teto de 2 e reaping ----------
test('AGUARDANDO_ACEITE: teto de 2 por profissional e remoção física após 24h', async () => {
  await criarPro();
  assert.equal((await fotos.registrarFoto(PRO.id, IMG_JPEG, { origem: 'whatsapp', exigeAceite: true })).status, 'AGUARDANDO_ACEITE');
  assert.equal((await fotos.registrarFoto(PRO.id, IMG_JPEG, { origem: 'whatsapp', exigeAceite: true })).status, 'AGUARDANDO_ACEITE');
  assert.equal((await fotos.registrarFoto(PRO.id, IMG_JPEG, { origem: 'whatsapp', exigeAceite: true })).motivo, 'aguardando_cheio');
  await prisma.profilePhoto.updateMany({ where: { status: 'AGUARDANDO_ACEITE' }, data: { criadaEm: new Date(Date.now() - 25 * 3600000) } });
  assert.equal(await fotos.limparAguardandoExpiradas(), 2);
  assert.equal(await prisma.profilePhoto.count({ where: { status: 'AGUARDANDO_ACEITE' } }), 0);
  assert.equal(await prisma.photoModerationLog.count({ where: { acao: 'EXPIRADA' } }), 2);
});

// ---------- Licença: legenda exata, origem/versão, SIM mais recente ----------
test('licença: legenda que não é exatamente FOTO não vira aceite; FOTO registra origem/versão', async () => {
  await criarPro();
  await tratarFotoRecebida('5511988887777', { id: 'media-123' }, async () => {}, 'essa não é foto de cliente', 'wamid.neg');
  assert.equal((await prisma.profilePhoto.findFirst({ where: { mensagemId: 'wamid.neg' } })).status, 'AGUARDANDO_ACEITE');
  await tratarFotoRecebida('5511988887777', { id: 'media-123' }, async () => {}, 'FOTO', 'wamid.ok');
  const g = await prisma.profilePhoto.findFirst({ where: { mensagemId: 'wamid.ok' } });
  assert.equal(g.status, 'PENDENTE');
  assert.equal(g.licencaOrigem, 'legenda');
  assert.equal(g.licencaVersao, fotos.DECLARACAO_VERSAO);
});

test('aceite vinculado: SIM <codigo> promove a foto certa; SIM ambíguo com duas aguardando não promove nada', async () => {
  await criarPro();
  const resp = [];
  const responder = async (_p, t) => resp.push(t);
  await tratarFotoRecebida('5511988887777', { id: 'media-123' }, responder, '', 'wamid.a');
  await tratarFotoRecebida('5511988887777', { id: 'media-123' }, responder, '', 'wamid.b');
  const codA = (await prisma.profilePhoto.findFirst({ where: { mensagemId: 'wamid.a' } })).codigo;
  const codB = (await prisma.profilePhoto.findFirst({ where: { mensagemId: 'wamid.b' } })).codigo;

  // SIM genérico com DUAS aguardando: ambíguo, nada é promovido; pede o código.
  assert.equal(await tratarComandoPerfil('5511988887777', 'SIM', responder), true);
  assert.equal((await prisma.profilePhoto.findFirst({ where: { mensagemId: 'wamid.a' } })).status, 'AGUARDANDO_ACEITE');
  assert.equal((await prisma.profilePhoto.findFirst({ where: { mensagemId: 'wamid.b' } })).status, 'AGUARDANDO_ACEITE');
  assert.match(resp.at(-1), /SIM/);

  // "SIM <codigo>" promove exatamente a foto A (resposta fora de ordem), deixando B aguardando.
  assert.equal(await tratarComandoPerfil('5511988887777', 'SIM ' + codA, responder), true);
  assert.equal((await prisma.profilePhoto.findFirst({ where: { mensagemId: 'wamid.a' } })).status, 'PENDENTE');
  assert.equal((await prisma.profilePhoto.findFirst({ where: { codigo: codA } })).licencaOrigem, 'sim');
  assert.equal((await prisma.profilePhoto.findFirst({ where: { mensagemId: 'wamid.b' } })).status, 'AGUARDANDO_ACEITE');
  void codB;
});

// ---------- Disponibilidade: preservar ano ----------
test('disponibilidade: editar só os dias preserva o ano salvo', async () => {
  await criarPro();
  const ano = new Date().getFullYear();
  assert.equal((await edicao.salvarDisponibilidade(PRO.id, `05/01/${ano}`, 'seg')).ok, true);
  assert.equal((await prisma.professional.findUnique({ where: { id: PRO.id } })).disponivelAPartirDe.getFullYear(), ano);
  // Reenvia a data COM ano (como a página prefilla) ao mudar só os dias: ano preservado.
  assert.equal((await edicao.salvarDisponibilidade(PRO.id, `05/01/${ano}`, 'seg,ter')).ok, true);
  assert.equal((await prisma.professional.findUnique({ where: { id: PRO.id } })).disponivelAPartirDe.getFullYear(), ano);
});

// ---------- Redirects canônicos (standalone) ----------
test('redirects usam origem canônica (sem 0.0.0.0/localhost no Location)', async () => {
  await criarPro();
  const token = new URL(await criarLinkEdicao(PRO.id, PRO.whatsapp)).searchParams.get('t');
  // POST de resgate a partir do host interno do container standalone: Location deve ser canônico.
  const p = await entrarRoute.POST(new NextRequest('https://0.0.0.0:3000/pedreiro/editar/entrar', { method: 'POST', headers: { origin: 'https://pedreirosbr.com.br', 'content-type': 'application/x-www-form-urlencoded' }, body: 't=' + token }));
  assert.equal(p.status, 303);
  assert.match(p.headers.get('location'), /^https:\/\/pedreirosbr\.com\.br\/pedreiro\/editar/);
  assert.doesNotMatch(p.headers.get('location'), /0\.0\.0\.0|localhost/);
  // A rota de ação também: sessão ausente volta para a página pela origem canônica.
  const r2 = await acaoRoute.POST(new NextRequest('https://0.0.0.0:3000/pedreiro/editar/acao', { method: 'POST', headers: { origin: 'https://pedreirosbr.com.br', 'content-type': 'application/x-www-form-urlencoded' }, body: 'acao=bio' }));
  assert.equal(r2.status, 303);
  assert.match(r2.headers.get('location'), /^https:\/\/pedreirosbr\.com\.br\//);
  assert.doesNotMatch(r2.headers.get('location'), /0\.0\.0\.0|localhost/);
});

// ---------- Item 1: legenda de imagem nunca executa comando (webhook) ----------
test('webhook: legenda de imagem (QUERO / CANCELAR ASSINATURA / PARAR PEDIDOS) não altera nada', async () => {
  await criarPro({ recebePedidos: false, status: 'capturado' });
  for (const cap of ['QUERO', 'CANCELAR ASSINATURA', 'PARAR PEDIDOS']) {
    const r = await webhookImagem('wamid.' + cap.replace(/\s/g, ''), cap);
    assert.equal(r.status, 200);
  }
  const p = await prisma.professional.findUnique({ where: { id: PRO.id } });
  assert.equal(p.recebePedidos, false, 'QUERO na legenda não ligou o recebimento');
  assert.equal(p.status, 'capturado', 'status inalterado');
  assert.equal(await prisma.billingSubscription.count(), 0, 'CANCELAR na legenda não mexeu em cobrança');
  // As imagens entraram como AGUARDANDO_ACEITE (legenda não é FOTO), não viraram comandos.
  assert.ok((await prisma.profilePhoto.count({ where: { status: 'AGUARDANDO_ACEITE' } })) >= 1);
});

// ---------- Item 5: remoção apaga os bytes e preserva auditoria ----------
test('remoção apaga os bytes da foto e mantém o registro de moderação', async () => {
  await criarPro();
  const add = await fotos.registrarFoto(PRO.id, IMG_JPEG, { origem: 'whatsapp', exigeAceite: false });
  await fotos.aprovarFoto(add.codigo, 'operador');
  assert.ok((await prisma.profilePhoto.findUnique({ where: { codigo: add.codigo } })).bytes.length > 0);
  assert.equal((await fotos.removerFoto(add.codigo, { ator: 'operador' })).ok, true);
  const f = await prisma.profilePhoto.findUnique({ where: { codigo: add.codigo } });
  assert.equal(f.status, 'REMOVIDA');
  assert.equal(f.bytes.length, 0, 'bytes descartados');
  assert.equal(f.tamanhoBytes, 0);
  // Auditoria preservada (ENVIADA, APROVADA, REMOVIDA), sem bytes.
  const logs = await prisma.photoModerationLog.findMany({ where: { photoCodigo: add.codigo } });
  assert.ok(logs.some((l) => l.acao === 'REMOVIDA'));
});
