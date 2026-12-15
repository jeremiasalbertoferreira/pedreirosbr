/* eslint-disable @typescript-eslint/no-require-imports -- Harness CJS instala transpiler antes de carregar as rotas TS/TSX. */
// Fase 8 — Perfil 2.0 (rascunho por WhatsApp, prévia + PUBLICAR, perfil EXEMPLO, multi-ofício, bloco por
// cidade, "Pedir orçamento a [Nome]"). Rede 100% simulada. Banco descartável exclusivamente local.
const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const { createHmac } = require('node:crypto');
const fs = require('node:fs');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

const testUrl = new URL(process.env.TEST_DATABASE_URL || 'postgresql://invalid');
if (testUrl.hostname !== '127.0.0.1' || testUrl.pathname !== '/pedreirosbr_safety') {
  throw new Error('TEST_DATABASE_URL deve apontar para 127.0.0.1/pedreirosbr_safety');
}
process.env.DATABASE_URL = testUrl.href;
for (const ext of ['.ts', '.tsx']) require.extensions[ext] = (mod, file) => {
  mod._compile(ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true,
  } }).outputText, file);
};
process.env.OFICIO_SLUG = 'pedreiro';

const { NextRequest } = require('next/server');
const { prisma } = require('../src/lib/db.ts');
const meta = require('../src/app/api/whatsapp/webhook/route.ts');
const { distribuirLeadModeloNovo } = require('../src/lib/modelo-novo.ts');
const { processarOutbox } = require('../src/lib/outbox.ts');
const { registrarEntrada } = require('../src/lib/contato-whatsapp.ts');
const { buscarPerfilPublico, listarPerfisPublicadosDaCidade, buscarPerfilPrevia } = require('../src/lib/perfil-publico/dados.ts');
const { interpretarEspecialidades, nomesEspecialidades } = require('../src/oficios/especialidades.ts');
const { iaConfigurada } = require('../src/lib/perfil-publico/onboarding.ts');
const { criarLinkPrevia, resolverPrevia } = require('../src/lib/perfil-publico/previa.ts');
const { buscarFotoPreviaPerfil } = require('../src/lib/perfil-publico/fotos.ts');
const { definirPublicacao } = require('../src/lib/perfil-publico/edicao.ts');
const { criarVerificacao } = require('../src/lib/verification.ts');

const CPF = '52998224725';
let calls;

beforeEach(async () => {
  await prisma.webhookReceipt.deleteMany();
  await prisma.outboundMessage.deleteMany();
  await prisma.messageDelivery.deleteMany();
  await prisma.contatoWhatsapp.deleteMany();
  await prisma.verificationRequest.deleteMany();
  await prisma.photoModerationLog.deleteMany();
  await prisma.profilePhoto.deleteMany();
  await prisma.leadDelivery.deleteMany();
  await prisma.lead.deleteMany();
  await prisma.billingPayment.deleteMany();
  await prisma.billingSubscription.deleteMany();
  await prisma.evento.deleteMany();
  await prisma.territory.deleteMany();
  await prisma.creditoMovimento.deleteMany(); await prisma.extraCompra.deleteMany(); await prisma.professional.deleteMany();
  await prisma.territory.create({ data: { slug: 'sao-paulo-sp', nome: 'São Paulo', tipo: 'cidade', uf: 'SP', assinaturaAtiva: true } });
  Object.assign(process.env, {
    WHATSAPP_APP_SECRET: 'test-app-secret', WHATSAPP_PHONE_NUMBER_ID: 'test-phone',
    WHATSAPP_VERIFY_TOKEN: 'test-verify', WHATSAPP_TOKEN: 'test-token',
    ASAAS_ENV: 'sandbox', ASAAS_API_KEY: 'test-key', ASAAS_BILLING_ENABLED: 'true',
    PERFIL_PUBLICO_ENABLED: 'true',
  });
  delete process.env.PEDIDOS_GRATIS_LIMITE;
  delete process.env.OWNER_ALERT_WHATSAPP;
  delete process.env.IA_API_URL;
  delete process.env.IA_API_KEY;
  calls = [];
  global.fetch = async (url, init) => {
    const u = new URL(url);
    let body = null;
    try { body = init?.body && typeof init.body === 'string' ? JSON.parse(init.body) : null; } catch { body = null; }
    calls.push({ path: u.pathname, host: u.hostname, method: init?.method, body });
    if (u.hostname === 'graph.facebook.com' && u.pathname.endsWith('/messages')) return json({ messages: [{ id: 'out-' + calls.length }] });
    throw new Error('Rede não permitida no teste: ' + (init?.method || 'GET') + ' ' + u.href);
  };
});
after(async () => {
  // Deixa o banco limpo para a próxima suíte (o banco descartável é compartilhado entre as suítes no CI):
  // apaga na ordem das FKs para não deixar LeadDelivery órfão travando o delete de Professional.
  await prisma.outboundMessage.deleteMany();
  await prisma.leadDelivery.deleteMany();
  await prisma.lead.deleteMany();
  await prisma.billingPayment.deleteMany();
  await prisma.billingSubscription.deleteMany();
  await prisma.photoModerationLog.deleteMany();
  await prisma.profilePhoto.deleteMany();
  await prisma.evento.deleteMany();
  await prisma.verificationRequest.deleteMany();
  await prisma.creditoMovimento.deleteMany(); await prisma.extraCompra.deleteMany(); await prisma.professional.deleteMany();
  await prisma.territory.deleteMany();
  await prisma.$disconnect();
});

function json(data) { return new Response(JSON.stringify(data), { status: 200 }); }
function sig(raw) { return 'sha256=' + createHmac('sha256', 'test-app-secret').update(raw).digest('hex'); }

function webhook(message, { from = '5511999990001', id = 'wamid-' + Math.random().toString(36).slice(2) } = {}) {
  const body = { object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: {
    metadata: { phone_number_id: 'test-phone' }, messages: [{ id, from, timestamp: String(Math.floor(Date.now() / 1000)), ...message }],
  } }] }] };
  const raw = JSON.stringify(body);
  return meta.POST(new NextRequest('http://localhost/api/whatsapp/webhook', { method: 'POST', body: raw,
    headers: { 'x-hub-signature-256': sig(raw), 'content-type': 'application/json' } }));
}
const texto = (body, opts) => webhook({ type: 'text', text: { body } }, opts);
const audio = (opts) => webhook({ type: 'audio', text: { body: '' }, audio: { id: 'media-audio-1', mime_type: 'audio/ogg' } }, opts);
const imagem = (caption, opts) => webhook({ type: 'image', text: { body: caption || '' }, image: { id: 'media-img-1', mime_type: 'image/jpeg', caption } }, opts);
const textosEnviados = () => calls.filter(c => c.path.endsWith('/messages') && c.body?.type === 'text').map(c => c.body.text.body);

async function criarProfissional(extra = {}) {
  return prisma.professional.create({ data: {
    id: extra.id || 'p1', nome: extra.nome || 'João da Silva', whatsapp: extra.whatsapp || '11999990001',
    territorySlug: 'sao-paulo-sp', status: extra.status || 'capturado', verifiedAt: new Date(),
    recebePedidos: extra.recebePedidos !== undefined ? extra.recebePedidos : true, cpf: extra.cpf || null,
    perfilPublicoOptIn: extra.perfilPublicoOptIn || false, perfilPublicoOptInEm: extra.perfilPublicoOptInEm || null,
    slug: extra.slug || null, perfilBio: extra.perfilBio || null, perfilServicos: extra.perfilServicos || [],
    perfilOficios: extra.perfilOficios || [], updatedAt: new Date(),
  } });
}
let leadSeq = 0;
function criarLead(extra = {}) {
  leadSeq++;
  return prisma.lead.create({ data: {
    whatsapp: extra.whatsapp || ('1195555' + String(1000 + leadSeq)), territorySlug: 'sao-paulo-sp',
    servico: 'orcamento', origem: 'perfil_nominal', verifiedAt: new Date(), consentAt: new Date(),
    deliveryState: 'WAITING_PROFESSIONAL', resultado: { summary: 'Pedido de orçamento em teste' }, ...extra,
  } });
}
async function entregar(leadId) { const r = await distribuirLeadModeloNovo(leadId); await processarOutbox(); return r; }
async function esgotarGratis(id = 'p1') {
  const limite = Number(process.env.PEDIDOS_GRATIS_LIMITE ?? '10');
  for (let i = 0; i < limite; i++) {
    const l = await criarLead();
    await prisma.leadDelivery.create({ data: { leadId: l.id, professionalId: id, tipo: 'GRATIS', estado: 'ENTREGUE', entregueEm: new Date() } });
  }
}

// ---------------------------------------------------------------------------
// 1) Multi-ofício (lista fechada)
// ---------------------------------------------------------------------------
test('multi-ofício: lista fechada; texto livre não casa; aparece no perfil', async () => {
  const { ids, desconhecidos } = interpretarEspecialidades('pedreiro, azulejista e pintura, cozinheiro');
  assert.deepEqual(ids, ['pedreiro', 'azulejista', 'pintura']);
  assert.ok(desconhecidos.includes('cozinheiro'));
  assert.deepEqual(nomesEspecialidades(['pintura', 'pedreiro']), ['Pedreiro (geral)', 'Pintura']); // ordem da lista
  assert.deepEqual(nomesEspecialidades(['inexistente']), []);

  await criarProfissional({ perfilPublicoOptIn: true, slug: 'joao-abc12', perfilBio: 'Pedreiro há 10 anos, reboco e muro.', perfilServicos: ['reboco'], perfilOficios: ['pedreiro', 'azulejista'] });
  await prisma.profilePhoto.create({ data: { professionalId: 'p1', codigo: 'foto1aa', status: 'APROVADA', bytes: Buffer.from([1]), largura: 10, altura: 10, tamanhoBytes: 1, origem: 'upload' } });
  const p = await buscarPerfilPublico('joao-abc12');
  assert.deepEqual(p.oficios, ['Pedreiro (geral)', 'Azulejista / revestimento']);
});

// ---------------------------------------------------------------------------
// 2) Rascunho nunca é público; PUBLICAR de outro número não publica; APAGAR remove na hora
// ---------------------------------------------------------------------------
test('rascunho não é público; PUBLICAR de outro número não publica; só o titular publica', async () => {
  await criarProfissional({ whatsapp: '11999990001' });
  await texto('BIO: Sou pedreiro há 12 anos, faço alvenaria e reboco na zona leste de São Paulo.');
  let p = await prisma.professional.findUnique({ where: { id: 'p1' } });
  assert.equal(p.perfilPublicoOptIn, false, 'rascunho não vai ao ar sozinho');
  assert.ok(p.perfilBio && p.perfilBio.length >= 20);
  assert.equal(p.slug, null, 'sem slug enquanto não publica');

  // PUBLICAR PERFIL de OUTRO número (sem cadastro): não publica o p1.
  await texto('PUBLICAR PERFIL', { from: '5511988887777' });
  p = await prisma.professional.findUnique({ where: { id: 'p1' } });
  assert.equal(p.perfilPublicoOptIn, false, 'PUBLICAR de outro número não publica o perfil alheio');

  // PUBLICAR do titular: publica e passa a aparecer.
  await texto('PUBLICAR');
  p = await prisma.professional.findUnique({ where: { id: 'p1' } });
  assert.equal(p.perfilPublicoOptIn, true);
  assert.ok(p.slug);
  const pub = await buscarPerfilPublico(p.slug);
  assert.ok(pub && pub.bio);
});

test('APAGAR PERFIL despublica e apaga textos e fotos na hora', async () => {
  await criarProfissional({ perfilPublicoOptIn: true, perfilPublicoOptInEm: new Date(), slug: 'joao-del12', perfilBio: 'Apresentação do João para apagar depois.', perfilServicos: ['reboco', 'muro'], perfilOficios: ['pedreiro'] });
  await prisma.profilePhoto.create({ data: { professionalId: 'p1', codigo: 'fotodel', status: 'APROVADA', bytes: Buffer.from([1, 2, 3, 4]), largura: 10, altura: 10, tamanhoBytes: 4, origem: 'upload' } });

  await texto('APAGAR PERFIL');
  const p = await prisma.professional.findUnique({ where: { id: 'p1' } });
  assert.equal(p.perfilPublicoOptIn, false);
  assert.equal(p.perfilBio, null);
  assert.deepEqual(p.perfilServicos, []);
  assert.deepEqual(p.perfilOficios, []);
  const foto = await prisma.profilePhoto.findUnique({ where: { codigo: 'fotodel' } });
  assert.equal(foto.status, 'REMOVIDA');
  assert.equal(foto.tamanhoBytes, 0, 'bytes descartados na hora');
  // Não aparece mais no público.
  assert.equal(await buscarPerfilPublico('joao-del12'), null);
});

// ---------------------------------------------------------------------------
// 3) Onboarding por áudio
// ---------------------------------------------------------------------------
test('sem IA configurada, áudio pede texto e NADA de IA/mídia é chamado', async () => {
  assert.equal(iaConfigurada({}), false);
  await criarProfissional({ whatsapp: '11999990001' });
  await audio();
  // Nenhuma chamada a transcrição nem a download de mídia; só o envio da resposta ao WhatsApp.
  assert.equal(calls.filter(c => c.path.includes('/audio/transcriptions') || c.path.includes('/chat/completions')).length, 0);
  assert.equal(calls.filter(c => c.host === 'graph.facebook.com' && c.path.includes('/media-audio-1')).length, 0);
  assert.ok(calls.some(c => c.path.endsWith('/messages')), 'respondeu pedindo texto');
  const p = await prisma.professional.findUnique({ where: { id: 'p1' } });
  assert.equal(p.perfilBio, null, 'áudio sem IA não gera bio');
});

test('com IA configurada (simulada), áudio vira rascunho de bio; IA nunca é chamada de verdade', async () => {
  process.env.IA_API_URL = 'https://ia.example.com/v1';
  process.env.IA_API_KEY = 'chave-fake';
  assert.equal(iaConfigurada(), true);
  // Download da mídia simulado (nunca a rede real); a transcrição é injetada (IA nunca é chamada).
  global.fetch = async (url) => {
    const u = new URL(url);
    if (u.hostname === 'graph.facebook.com' && u.pathname.endsWith('/media-audio-1')) return json({ url: 'https://x.fbcdn.net/a', mime_type: 'audio/ogg', file_size: 3 });
    if (u.hostname === 'x.fbcdn.net') return new Response(Buffer.from([1, 2, 3]), { status: 200 });
    throw new Error('Rede não permitida: ' + u.href);
  };
  const transcrever = async () => ({ ok: true, bio: 'Sou pedreiro há 12 anos, faço alvenaria e reboco na zona leste.' });
  const { tratarAudioRecebido } = require('../src/lib/perfil-publico/comandos.ts');
  await criarProfissional({ whatsapp: '11999990001' });
  const respostas = [];
  // injeta transcrição simulada e um "responder" próprio: nenhuma rede de IA.
  const ok = await tratarAudioRecebido('5511999990001', { id: 'media-audio-1', mime: 'audio/ogg' }, async (_, t) => { respostas.push(t); }, { transcrever });
  assert.equal(ok, true);
  const p = await prisma.professional.findUnique({ where: { id: 'p1' } });
  assert.ok(p.perfilBio && p.perfilBio.includes('alvenaria'));
  assert.equal(p.perfilPublicoOptIn, false, 'rascunho do áudio não publica sozinho');
  assert.ok(respostas[0].includes('PUBLICAR') || respostas[0].toLowerCase().includes('rascunho'));
});

// ---------------------------------------------------------------------------
// 4) Perfil EXEMPLO + sitemap
// ---------------------------------------------------------------------------
test('/pedreiro/exemplo tem a faixa EXEMPLO, é noindex e fica fora do sitemap', async () => {
  const exemplo = require('../src/app/pedreiro/exemplo/page.tsx');
  assert.equal(exemplo.metadata.robots.index, false);
  const html = renderToStaticMarkup(React.createElement(exemplo.default));
  assert.match(html, /EXEMPLO — perfil fictício/);
  assert.doesNotMatch(html, /Contratar/);

  const sitemap = (await require('../src/app/sitemap.ts').default());
  const urls = sitemap.map(e => e.url);
  assert.ok(!urls.some(u => u.endsWith('/pedreiro/exemplo')), 'exemplo fora do sitemap');
  assert.ok(!urls.some(u => u.includes('/pedreiro/previa')), 'prévia fora do sitemap');
});

// ---------------------------------------------------------------------------
// 5) Bloco "Pedreiros em [cidade]" — só publicados
// ---------------------------------------------------------------------------
test('bloco da cidade lista só perfis publicados e ativos', async () => {
  await criarProfissional({ id: 'pub', whatsapp: '11999990010', perfilPublicoOptIn: true, perfilPublicoOptInEm: new Date(), slug: 'maria-pub11', perfilBio: 'Publicada', perfilServicos: ['reboco'], perfilOficios: ['pedreiro'] });
  await criarProfissional({ id: 'rascunho', whatsapp: '11999990011', perfilPublicoOptIn: false, slug: 'jose-rasc11', perfilBio: 'Rascunho não público' });
  await criarProfissional({ id: 'inativo', whatsapp: '11999990012', status: 'expirado', perfilPublicoOptIn: true, perfilPublicoOptInEm: new Date(), slug: 'ex-inat11', perfilBio: 'Inativo' });

  const cartoes = await listarPerfisPublicadosDaCidade('sao-paulo-sp');
  assert.deepEqual(cartoes.map(c => c.slug), ['maria-pub11']);

  // Flag desligada: lista vazia (a página então mostra só o CTA normal).
  process.env.PERFIL_PUBLICO_ENABLED = 'false';
  assert.deepEqual(await listarPerfisPublicadosDaCidade('sao-paulo-sp'), []);
});

// ---------------------------------------------------------------------------
// 6) Pedido NOMINAL ("Pedir orçamento a [Nome]")
// ---------------------------------------------------------------------------
test('nominal: vai ao nomeado de graça (conta no medidor do próprio profissional)', async () => {
  await criarProfissional({ cpf: CPF });              // p1 apto
  await criarProfissional({ id: 'p2', whatsapp: '11999990002', cpf: CPF }); // outro apto
  const lead = await criarLead({ preferredProfessionalId: 'p1' });
  const r = await entregar(lead.id);
  assert.equal(r.tipo, 'GRATIS');
  assert.equal(r.professionalId, 'p1');
  const entregas = await prisma.leadDelivery.findMany({ where: { leadId: lead.id } });
  assert.equal(entregas.length, 1);
  assert.equal(entregas[0].professionalId, 'p1');
  assert.equal(await prisma.leadDelivery.count({ where: { professionalId: 'p1', tipo: 'GRATIS', estado: 'ENTREGUE' } }), 1);
  assert.equal(await prisma.leadDelivery.count({ where: { professionalId: 'p2' } }), 0);
});

test('nominal: depois do limite do nomeado vira oferta paga (não vai a outro)', async () => {
  process.env.PEDIDOS_GRATIS_LIMITE = '1';
  await criarProfissional({ cpf: CPF });
  await criarProfissional({ id: 'p2', whatsapp: '11999990002', cpf: CPF });
  await esgotarGratis('p1');
  const lead = await criarLead({ preferredProfessionalId: 'p1' });
  const r = await distribuirLeadModeloNovo(lead.id);
  assert.equal(r.tipo, 'PAGO');
  assert.equal(r.professionalId, 'p1');
  const [oferta] = await prisma.leadDelivery.findMany({ where: { leadId: lead.id } });
  assert.equal(oferta.estado, 'OFERECIDO');
  assert.equal(await prisma.leadDelivery.count({ where: { professionalId: 'p2' } }), 0);
});

test('nominal: assinante em dia recebe (sem cobrança por cliente)', async () => {
  await criarProfissional({ id: 'p1', whatsapp: '11999990001', status: 'assinante', cpf: CPF });
  await prisma.billingSubscription.create({ data: { professionalId: 'p1', territorySlug: 'sao-paulo-sp', environment: 'sandbox', state: 'READY', activePaymentId: 'pay_x' } });
  // Fase 12 (ordem grátis → crédito → assinatura → pago): o assinante já tem o grátis esgotado.
  process.env.PEDIDOS_GRATIS_LIMITE = '1';
  await prisma.leadDelivery.create({ data: { leadId: (await criarLead({ whatsapp: '11955550099' })).id, professionalId: 'p1', tipo: 'GRATIS', estado: 'ENTREGUE', entregueEm: new Date() } });
  const lead = await criarLead({ preferredProfessionalId: 'p1' });
  const r = await entregar(lead.id);
  assert.equal(r.tipo, 'ASSINATURA');
  assert.equal(r.professionalId, 'p1');
});

test('nominal: nomeado NÃO apto → pergunta ao cliente; sem SIM nunca vai a outro; SIM libera', async () => {
  await criarProfissional({ id: 'p1', whatsapp: '11999990001', cpf: CPF, recebePedidos: false }); // nomeado pausado → não apto
  await criarProfissional({ id: 'p2', whatsapp: '11999990002', cpf: CPF });                        // outro apto
  const lead = await criarLead({ whatsapp: '11955551234', preferredProfessionalId: 'p1' });

  const r = await distribuirLeadModeloNovo(lead.id);
  assert.equal(r.distribuido, false);
  let l = await prisma.lead.findUnique({ where: { id: lead.id } });
  assert.equal(l.nominalFallback, 'PERGUNTADO');
  assert.equal(await prisma.leadDelivery.count({ where: { leadId: lead.id } }), 0, 'nada entregue sem apto nem SIM');
  assert.ok(await prisma.outboundMessage.findFirst({ where: { key: `nominal-ask:${lead.id}` } }), 'cliente foi perguntado');

  // Distribuir de novo (worker): continua sem ir a outro profissional sem o SIM.
  await distribuirLeadModeloNovo(lead.id);
  assert.equal(await prisma.leadDelivery.count({ where: { leadId: lead.id } }), 0);

  // SIM ANTES de a pergunta ter sido enviada NÃO é honrado (o cliente não poderia tê-la respondido).
  await registrarEntrada(prisma, '5511955551234', new Date());
  await texto('SIM', { from: '5511955551234' });
  l = await prisma.lead.findUnique({ where: { id: lead.id } });
  assert.equal(l.nominalFallback, 'PERGUNTADO', 'SIM ignorado enquanto a pergunta não saiu');
  assert.equal(await prisma.leadDelivery.count({ where: { leadId: lead.id } }), 0);

  // A pergunta é enviada (outbox) e o cliente responde SIM → libera e vai ao próximo apto (p2), de graça.
  await processarOutbox();
  await texto('SIM', { from: '5511955551234' });
  l = await prisma.lead.findUnique({ where: { id: lead.id } });
  assert.equal(l.nominalFallback, 'LIBERADO');
  const entregas = await prisma.leadDelivery.findMany({ where: { leadId: lead.id } });
  assert.equal(entregas.length, 1);
  assert.equal(entregas[0].professionalId, 'p2');
});

test('nominal: cliente responde NÃO → encerra (REVOKED), ninguém recebe', async () => {
  await criarProfissional({ id: 'p1', whatsapp: '11999990001', cpf: CPF, recebePedidos: false });
  await criarProfissional({ id: 'p2', whatsapp: '11999990002', cpf: CPF });
  const lead = await criarLead({ whatsapp: '11955551299', preferredProfessionalId: 'p1' });
  await distribuirLeadModeloNovo(lead.id);
  await registrarEntrada(prisma, '5511955551299', new Date()); // janela do cliente aberta ANTES do envio (texto livre só sai na janela)
  await processarOutbox(); // envia a pergunta ao cliente (pré-condição para aceitar a resposta)
  await texto('NÃO', { from: '5511955551299' });
  const l = await prisma.lead.findUnique({ where: { id: lead.id } });
  assert.equal(l.nominalFallback, 'RECUSADO');
  assert.equal(l.deliveryState, 'REVOKED');
  assert.equal(await prisma.leadDelivery.count({ where: { leadId: lead.id } }), 0);
});

test('nominal: recusa do nomeado (NAO QUERO) não vai a outro sem o SIM do cliente', async () => {
  process.env.PEDIDOS_GRATIS_LIMITE = '1';
  await criarProfissional({ cpf: CPF });                              // p1 nomeado
  await criarProfissional({ id: 'p2', whatsapp: '11999990002', cpf: CPF });
  await esgotarGratis('p1');
  const lead = await criarLead({ whatsapp: '11955551300', preferredProfessionalId: 'p1' });
  await distribuirLeadModeloNovo(lead.id); // vira oferta paga OFERECIDO a p1
  await registrarEntrada(prisma, '5511999990001', new Date()); // janela aberta ANTES do envio
  await processarOutbox();                 // envia a oferta e marca ofertaEnviadaEm
  await texto('NAO QUERO'); // p1 recusa
  // Pedido volta à distribuição; como p1 já tem entrega (RECUSADA), pergunta ao cliente — não vai a p2.
  await distribuirLeadModeloNovo(lead.id);
  const l = await prisma.lead.findUnique({ where: { id: lead.id } });
  assert.equal(l.nominalFallback, 'PERGUNTADO');
  assert.equal(await prisma.leadDelivery.count({ where: { leadId: lead.id, professionalId: 'p2' } }), 0);
});

// ---------------------------------------------------------------------------
// 7) Invariante antigo: pedido COMUM (sem nomeado) distribui normal
// ---------------------------------------------------------------------------
test('invariante: pedido comum (sem preferredProfessionalId) segue a distribuição normal', async () => {
  await criarProfissional({ cpf: CPF });
  const lead = await criarLead({ origem: 'calculadora', servico: 'reboco' }); // sem preferredProfessionalId
  const r = await entregar(lead.id);
  assert.equal(r.distribuido, true);
  assert.equal(r.professionalId, 'p1');
});

// ---------------------------------------------------------------------------
// 8) Prévia privada: mostra o rascunho mesmo sem publicar
// ---------------------------------------------------------------------------
test('prévia privada mostra o rascunho e indica que ainda não está público', async () => {
  await criarProfissional({ slug: 'joao-prev11', perfilBio: 'Rascunho em prévia, ainda não público.', perfilPublicoOptIn: false });
  const r = await buscarPerfilPrevia('p1');
  assert.ok(r);
  assert.equal(r.publicado, false);
  assert.ok(r.perfil.bio.includes('Rascunho'));
});

// ---------------------------------------------------------------------------
// 9) Correções da revisão
// ---------------------------------------------------------------------------
test('rascunho SEM slug: PREVIA cria endereço e o link privado resolve; foto aprovada do rascunho é servida', async () => {
  await criarProfissional({ slug: null, perfilBio: 'Rascunho novo, nunca publicado, sem endereço ainda.', perfilPublicoOptIn: false });
  await prisma.profilePhoto.create({ data: { professionalId: 'p1', codigo: 'drafimg', status: 'APROVADA', bytes: Buffer.from([9, 9, 9]), largura: 10, altura: 10, tamanhoBytes: 3, origem: 'whatsapp' } });

  // Buscar a prévia de um rascunho sem slug funciona (não retorna 404).
  const previa = await buscarPerfilPrevia('p1');
  assert.ok(previa, 'prévia do rascunho sem slug deve existir');
  assert.equal(previa.publicado, false);
  assert.equal(previa.perfil.fotos.length, 1);

  // Comando PREVIA pelo WhatsApp: cria o link e reserva o endereço.
  await texto('PREVIA');
  const comSlug = await prisma.professional.findUnique({ where: { id: 'p1' } });
  assert.ok(comSlug.slug, 'PREVIA reserva o endereço (slug)');

  // O link privado resolve para o profissional e a foto aprovada do rascunho é servida pela rota do token.
  const url = await criarLinkPrevia('p1', '11999990001');
  const token = url.split('/').pop();
  assert.equal(await resolverPrevia(token), 'p1');
  const foto = await buscarFotoPreviaPerfil('p1', 'drafimg');
  assert.ok(foto && foto.bytes.length === 3, 'foto aprovada do rascunho servida na prévia');
});

test('onboarding aceita FOTO no rascunho (antes de publicar)', async () => {
  await criarProfissional({ whatsapp: '11999990001', perfilPublicoOptIn: false });
  const img = await require('sharp')({ create: { width: 400, height: 300, channels: 3, background: { r: 80, g: 80, b: 80 } } }).jpeg().toBuffer();
  global.fetch = async (url) => {
    const u = new URL(url);
    if (u.hostname === 'graph.facebook.com' && u.pathname.endsWith('/media-img-1')) return json({ url: 'https://x.fbcdn.net/i', mime_type: 'image/jpeg', file_size: img.length });
    if (u.hostname === 'x.fbcdn.net') return new Response(new Uint8Array(img), { status: 200 });
    if (u.hostname === 'graph.facebook.com' && u.pathname.endsWith('/messages')) return json({ messages: [{ id: 'out' }] });
    throw new Error('Rede não permitida: ' + u.href);
  };
  await imagem('FOTO');
  const fotos = await prisma.profilePhoto.findMany({ where: { professionalId: 'p1' } });
  assert.equal(fotos.length, 1, 'foto entrou no rascunho mesmo sem publicar');
  assert.ok(['PENDENTE', 'AGUARDANDO_ACEITE'].includes(fotos[0].status));
});

test('página de edição NÃO republica: publicar é só pelo WhatsApp', async () => {
  await criarProfissional({ slug: 'joao-web11', perfilPublicoOptIn: false });
  const r = await definirPublicacao('p1', true);
  assert.equal(r.ok, false, 'web não publica');
  const p = await prisma.professional.findUnique({ where: { id: 'p1' } });
  assert.equal(p.perfilPublicoOptIn, false);
  // Despublicar pela web continua valendo.
  await prisma.professional.update({ where: { id: 'p1' }, data: { perfilPublicoOptIn: true } });
  const r2 = await definirPublicacao('p1', false);
  assert.equal(r2.ok, true);
  assert.equal((await prisma.professional.findUnique({ where: { id: 'p1' } })).perfilPublicoOptIn, false);
});

test('pedido nominal pela API exige consentimento v2 (recusa versão legada)', async () => {
  const nominal = require('../src/app/api/lead/nominal/route.ts');
  await criarProfissional({ perfilPublicoOptIn: true, perfilPublicoOptInEm: new Date(), slug: 'joao-api11', perfilBio: 'Perfil publicado para pedir orçamento.' });
  await prisma.profilePhoto.create({ data: { professionalId: 'p1', codigo: 'apifoto', status: 'APROVADA', bytes: Buffer.from([1]), largura: 10, altura: 10, tamanhoBytes: 1, origem: 'upload' } });
  const post = (consentVersion) => nominal.POST(new NextRequest('http://localhost/api/lead/nominal', {
    method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://pedreirosbr.com.br' },
    body: JSON.stringify({ slug: 'joao-api11', whatsapp: '11955559999', quoteConsent: true, consentVersion }),
  }));
  const legado = await (await post('2026-09-08')).json();
  assert.equal(legado.ok, false, 'versão legada recusada no nominal');
  const v2 = await (await post('2026-12-09')).json();
  assert.equal(v2.ok, true);
  // A oferta/retenção não guarda PII do texto livre: o resumo é estruturado.
  const lead = await prisma.lead.findFirst({ where: { preferredProfessionalId: 'p1' } });
  assert.match(lead.resultado.summary, /Pedido de orçamento para João/);
});

test('oferta nominal paga não vaza o texto livre do cliente (sem PII no resumo encaminhado)', async () => {
  process.env.PEDIDOS_GRATIS_LIMITE = '1';
  const nominal = require('../src/app/api/lead/nominal/route.ts');
  await criarProfissional({ cpf: CPF, perfilPublicoOptIn: true, perfilPublicoOptInEm: new Date(), slug: 'joao-pii11', perfilBio: 'Publicado.' });
  await prisma.profilePhoto.create({ data: { professionalId: 'p1', codigo: 'piifoto', status: 'APROVADA', bytes: Buffer.from([1]), largura: 10, altura: 10, tamanhoBytes: 1, origem: 'upload' } });
  await esgotarGratis('p1');
  const res = await nominal.POST(new NextRequest('http://localhost/api/lead/nominal', {
    method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://pedreirosbr.com.br' },
    body: JSON.stringify({ slug: 'joao-pii11', whatsapp: '11955558888', quoteConsent: true, consentVersion: '2026-12-09', descricao: 'meu zap é 11 98888-7777 e email a@b.com' }),
  }));
  const resp = await res.json();
  assert.equal(resp.ok, true);
  const lead = await prisma.lead.findFirst({ where: { preferredProfessionalId: 'p1' } });
  // O texto livre não entra no resultado (que a oferta usa e a retenção preserva).
  assert.doesNotMatch(JSON.stringify(lead.resultado), /8888|a@b\.com/);
  // Marca o pedido verificado e aguardando, e distribui: vira oferta paga a p1.
  await prisma.lead.update({ where: { id: lead.id }, data: { verifiedAt: new Date(), deliveryState: 'WAITING_PROFESSIONAL' } });
  const r = await distribuirLeadModeloNovo(lead.id);
  assert.equal(r.tipo, 'PAGO');
  const msg = await prisma.outboundMessage.findFirst({ where: { key: `oferta:${(await prisma.leadDelivery.findFirst({ where: { leadId: lead.id } })).id}` } });
  assert.doesNotMatch(JSON.stringify(msg.payload), /8888|a@b\.com/, 'oferta sem PII do texto livre');
});

test('confirmação do pedido nominal nomeia o profissional e repete a regra do SIM', async () => {
  await criarProfissional({ nome: 'Carlos Pereira', cpf: CPF }); // p1, apto
  const lead = await criarLead({ whatsapp: '11955557777', verifiedAt: null, preferredProfessionalId: 'p1' });
  const url = await criarVerificacao('LEAD', '11955557777',
    { leadId: lead.id, summary: 'Pedido de orçamento para Carlos em São Paulo/SP', materials: '', city: 'São Paulo', uf: 'SP' }, { autorizaContato: true });
  const token = decodeURIComponent(url.split('text=')[1]).match(/CONFIRMAR ([a-f0-9]{48})/)[1];
  await texto(`CONFIRMAR ${token} AUTORIZO CONTATO`, { from: '5511955557777' });
  const confirmacao = textosEnviados().find(t => /Carlos/.test(t));
  assert.ok(confirmacao, 'a confirmação nomeia o profissional escolhido');
  assert.match(confirmacao, /primeiro para Carlos/);
  assert.match(confirmacao, /responder SIM/);
});
