/* eslint-disable @typescript-eslint/no-require-imports -- Harness CJS instala transpiler antes de carregar as rotas TS. */
// Fase 11 — Escopo do cliente (perguntas curtas pelo WhatsApp após a confirmação, fotos sem EXIF, resumo
// "estimativa, não orçamento"). Rede 100% simulada (Meta nunca é chamada de verdade; IA jamais é chamada).
// Banco descartável exclusivamente local.
const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const { createHmac } = require('node:crypto');
const fs = require('node:fs');
const ts = require('typescript');
const sharp = require('sharp');

const testUrl = new URL(process.env.TEST_DATABASE_URL || 'postgresql://invalid');
if (testUrl.hostname !== '127.0.0.1' || testUrl.pathname !== '/pedreirosbr_safety') {
  throw new Error('TEST_DATABASE_URL deve apontar para 127.0.0.1/pedreirosbr_safety');
}
process.env.DATABASE_URL = testUrl.href;
require.extensions['.ts'] = (module, filename) => {
  module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true,
  } }).outputText, filename);
};

const { NextRequest } = require('next/server');
const { prisma } = require('../src/lib/db.ts');
const meta = require('../src/app/api/whatsapp/webhook/route.ts');
const { iniciarEscopo, expirarEscoposAntigos } = require('../src/lib/escopo.ts');
const { distribuirLeadModeloNovo } = require('../src/lib/modelo-novo.ts');
const { processarOutbox } = require('../src/lib/outbox.ts');
const { rodarRetencaoLgpd } = require('../src/lib/retencao.ts');
const { registrarEntrada } = require('../src/lib/contato-whatsapp.ts');

const CLIENTE_FROM = '5511988887777';
const CLIENTE_ZAP = '11988887777';
let calls;
let fotoBytes; // JPEG com EXIF, servido como mídia da Meta nos testes

function json(data) { return new Response(JSON.stringify(data), { status: 200 }); }
function sig(raw) { return 'sha256=' + createHmac('sha256', 'test-app-secret').update(raw).digest('hex'); }

beforeEach(async () => {
  await prisma.webhookReceipt.deleteMany();
  await prisma.outboundMessage.deleteMany();
  await prisma.messageDelivery.deleteMany();
  await prisma.contatoWhatsapp.deleteMany();
  await prisma.verificationRequest.deleteMany();
  await prisma.leadFoto.deleteMany();
  await prisma.leadScope.deleteMany();
  await prisma.leadDelivery.deleteMany();
  await prisma.lead.deleteMany();
  await prisma.photoModerationLog.deleteMany();
  await prisma.profilePhoto.deleteMany();
  await prisma.billingPayment.deleteMany();
  await prisma.billingSubscription.deleteMany();
  await prisma.evento.deleteMany();
  await prisma.creditoMovimento.deleteMany(); await prisma.extraCompra.deleteMany(); await prisma.professional.deleteMany();
  await prisma.territory.deleteMany();
  await prisma.territory.create({ data: { slug: 'sao-paulo-sp', nome: 'São Paulo', tipo: 'cidade', uf: 'SP', assinaturaAtiva: true } });
  Object.assign(process.env, {
    WHATSAPP_APP_SECRET: 'test-app-secret', WHATSAPP_PHONE_NUMBER_ID: 'test-phone',
    WHATSAPP_VERIFY_TOKEN: 'test-verify', WHATSAPP_TOKEN: 'test-token',
    ESCOPO_CLIENTE_ENABLED: 'true',
  });
  // Nada de cobrança, IA, perfil público nem operador nestes testes.
  for (const k of ['ASAAS_BILLING_ENABLED', 'ASAAS_API_KEY', 'ASAAS_ENV', 'IA_API_URL', 'IA_API_KEY',
    'OWNER_ALERT_WHATSAPP', 'PERFIL_PUBLICO_ENABLED', 'PORTFOLIO_ENABLED', 'PEDIDOS_GRATIS_LIMITE']) delete process.env[k];

  fotoBytes = await sharp({ create: { width: 320, height: 240, channels: 3, background: { r: 10, g: 20, b: 30 } } })
    .jpeg().withExif({ IFD0: { ImageDescription: 'endereco secreto do cliente', Make: 'TesteCam' } }).toBuffer();

  calls = [];
  global.fetch = async (url, init) => {
    const u = new URL(url);
    const method = (init && init.method) || 'GET';
    let body = null;
    try { body = init && typeof init.body === 'string' ? JSON.parse(init.body) : null; } catch { body = null; }
    calls.push({ path: u.pathname, host: u.hostname, method, body });
    if (u.hostname === 'graph.facebook.com') {
      if (u.pathname.endsWith('/messages')) return json({ messages: [{ id: 'out-' + calls.length }] });
      if (u.pathname.endsWith('/media')) return json({ id: 'up-' + calls.length }); // upload de mídia
      if (/\/media-img-1$/.test(u.pathname) && method === 'GET') {
        return json({ url: 'https://x.fbcdn.net/i', mime_type: 'image/jpeg', file_size: fotoBytes.length });
      }
    }
    if (u.hostname === 'x.fbcdn.net') return new Response(new Uint8Array(fotoBytes), { status: 200 });
    throw new Error('Rede não permitida no teste: ' + method + ' ' + u.href);
  };
});
after(async () => {
  await prisma.outboundMessage.deleteMany();
  await prisma.leadFoto.deleteMany();
  await prisma.leadScope.deleteMany();
  await prisma.leadDelivery.deleteMany();
  await prisma.lead.deleteMany();
  await prisma.photoModerationLog.deleteMany();
  await prisma.profilePhoto.deleteMany();
  await prisma.evento.deleteMany();
  await prisma.creditoMovimento.deleteMany(); await prisma.extraCompra.deleteMany(); await prisma.professional.deleteMany();
  await prisma.territory.deleteMany();
  await prisma.$disconnect();
});

function criarLead(extra = {}) {
  return prisma.lead.create({ data: {
    whatsapp: extra.whatsapp || CLIENTE_ZAP, territorySlug: 'sao-paulo-sp', servico: extra.servico || 'reboco',
    origem: extra.origem || 'calculadora', alcanceKm: 0, verifiedAt: new Date(), consentAt: new Date(),
    deliveryState: extra.deliveryState || 'WAITING_PROFESSIONAL',
    resultado: extra.resultado || { summary: 'Reboco de parede em São Paulo: R$ 1.234–R$ 1.567 (40 m²)', materials: '' },
    ...extra,
  } });
}
function criarProfissional(extra = {}) {
  return prisma.professional.create({ data: {
    id: extra.id || 'p1', nome: extra.nome || 'João da Silva', whatsapp: extra.whatsapp || '11999990001',
    territorySlug: 'sao-paulo-sp', status: extra.status || 'capturado', verifiedAt: new Date(),
    recebePedidos: extra.recebePedidos !== undefined ? extra.recebePedidos : true, updatedAt: new Date(),
  } });
}
function webhook(message, id) {
  const body = { object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: {
    metadata: { phone_number_id: 'test-phone' },
    messages: [{ id: id || ('wamid-' + Math.random().toString(36).slice(2)), from: CLIENTE_FROM, timestamp: String(Math.floor(Date.now() / 1000)), ...message }],
  } }] }] };
  const raw = JSON.stringify(body);
  return meta.POST(new NextRequest('http://localhost/api/whatsapp/webhook', { method: 'POST', body: raw,
    headers: { 'x-hub-signature-256': sig(raw), 'content-type': 'application/json' } }));
}
const responder = (body, id) => webhook({ type: 'text', text: { body } }, id);
const enviarFoto = (id) => webhook({ type: 'image', text: { body: '' }, image: { id: 'media-img-1', mime_type: 'image/jpeg' } }, id);

const scopeDe = (leadId) => prisma.leadScope.findUnique({ where: { leadId } });
async function textoDoOutbox(key) { const m = await prisma.outboundMessage.findUnique({ where: { key } }); return m ? m.payload.text : null; }

// ---------------------------------------------------------------------------

test('fluxo completo sem IA: perguntas numeradas, respostas gravadas e resumo com número', async () => {
  const lead = await criarLead();
  await iniciarEscopo(lead.id);
  // Serviço presente no pedido → primeiro passo é MEDIDAS.
  assert.equal((await scopeDe(lead.id)).estado, 'MEDIDAS');
  const q1 = await textoDoOutbox(`escopo:q:${lead.id}:MEDIDAS`);
  assert.match(q1, /tamanho aproximado/i);
  assert.match(q1, /PULAR/);
  assert.match(q1, /1\) Até 10 m²/);
  assert.ok((await prisma.evento.findMany({ where: { tipo: 'escopo_iniciado', leadId: lead.id } })).length === 1);

  await responder('3', 'm-med');
  let s = await scopeDe(lead.id);
  assert.equal(s.estado, 'BAIRRO');
  assert.equal(s.medidas, 'Entre 30 e 60 m²'); // coerente com os 40 m² da simulação

  await responder('Jardim das Flores', 'm-bairro');
  s = await scopeDe(lead.id);
  assert.equal(s.estado, 'PRAZO');
  assert.equal(s.bairro, 'Jardim das Flores');

  await responder('1', 'm-prazo');
  s = await scopeDe(lead.id);
  assert.equal(s.estado, 'FOTOS');
  assert.equal(s.prazo, 'O quanto antes');

  await responder('PRONTO', 'm-pronto');
  s = await scopeDe(lead.id);
  assert.equal(s.estado, 'CONCLUIDO');
  assert.ok(s.concluidoEm);

  const resumo = await textoDoOutbox(`escopo:fim:${lead.id}`);
  assert.match(resumo, /estimativa, não orçamento/);
  assert.match(resumo, /o valor final é combinado com o profissional/);
  assert.match(resumo, /Pela simulação que você fez no site/); // número atribuído à simulação, não às respostas
  assert.match(resumo, /R\$ 1\.234/); // número vem da calculadora (há medidas)
  assert.match(resumo, /Jardim das Flores/);
  assert.equal((await prisma.evento.findMany({ where: { tipo: 'escopo_concluido', leadId: lead.id } })).length, 1);
});

test('PULAR em cada passo conclui sem gravar nada, e o resumo mantém os rótulos', async () => {
  const lead = await criarLead();
  await iniciarEscopo(lead.id);
  for (const [i, estado] of ['MEDIDAS', 'BAIRRO', 'PRAZO', 'FOTOS'].entries()) {
    assert.equal((await scopeDe(lead.id)).estado, estado);
    await responder('PULAR', 'pular-' + i);
  }
  const s = await scopeDe(lead.id);
  assert.equal(s.estado, 'CONCLUIDO');
  assert.equal(s.medidas, null);
  assert.equal(s.bairro, null);
  assert.equal(s.prazo, null);
  const resumo = await textoDoOutbox(`escopo:fim:${lead.id}`);
  assert.match(resumo, /estimativa, não orçamento/);
  assert.match(resumo, /o valor final é combinado com o profissional/);
});

test('resumo tem número SÓ com medidas: pedido sem faixa de custo não mostra R$', async () => {
  const lead = await criarLead({ servico: 'tijolos-e-blocos', resultado: { summary: 'Tijolos e blocos em São Paulo: Peças a comprar — 300 peças', materials: '' } });
  await iniciarEscopo(lead.id);
  for (const [i] of ['MEDIDAS', 'BAIRRO', 'PRAZO', 'FOTOS'].entries()) await responder('PULAR', 'q-' + i);
  const resumo = await textoDoOutbox(`escopo:fim:${lead.id}`);
  assert.match(resumo, /estimativa, não orçamento/);
  assert.match(resumo, /o valor final é combinado com o profissional/);
  assert.doesNotMatch(resumo, /R\$/, 'sem faixa de custo da calculadora, nenhum número aparece');
});

test('resposta livre a passo fechado, SEM IA, é reperguntada (não aceita)', async () => {
  const lead = await criarLead();
  await iniciarEscopo(lead.id);
  await responder('mais ou menos grande', 'livre-1');
  const s = await scopeDe(lead.id);
  assert.equal(s.estado, 'MEDIDAS', 'segue no mesmo passo');
  assert.equal(s.medidas, null);
  // Nenhuma chamada de IA foi feita (IA não configurada): a rede só viu /messages da Meta.
  assert.equal(calls.filter(c => c.path.includes('chat/completions')).length, 0);
});

test('foto do cliente sai sem EXIF (WebP), ligada ao pedido, e gera evento foto_recebida', async () => {
  // Sanidade: o JPEG de entrada TEM EXIF.
  assert.ok((await sharp(fotoBytes).metadata()).exif, 'entrada tem EXIF');
  const lead = await criarLead();
  await prisma.leadScope.create({ data: { leadId: lead.id, estado: 'FOTOS' } });
  await enviarFoto('foto-1');
  const fotos = await prisma.leadFoto.findMany({ where: { leadId: lead.id } });
  assert.equal(fotos.length, 1);
  const m = await sharp(Buffer.from(fotos[0].bytes)).metadata();
  assert.equal(m.format, 'webp');
  assert.ok(!m.exif, 'saída sem EXIF');
  assert.ok(!m.gps, 'saída sem GPS');
  assert.equal((await prisma.evento.findMany({ where: { tipo: 'foto_recebida', leadId: lead.id } })).length, 1);
});

test('no máximo 3 fotos por pedido; idempotente pelo id da mensagem', async () => {
  const lead = await criarLead();
  await prisma.leadScope.create({ data: { leadId: lead.id, estado: 'FOTOS' } });
  await enviarFoto('f1');
  await enviarFoto('f1'); // retry da mesma mensagem não duplica
  assert.equal(await prisma.leadFoto.count({ where: { leadId: lead.id } }), 1);
  await enviarFoto('f2');
  await enviarFoto('f3');
  await enviarFoto('f4'); // acima do limite: ignorada
  assert.equal(await prisma.leadFoto.count({ where: { leadId: lead.id } }), 3);
});

test('escopo NÃO muda quem recebe nem a cobrança: a distribuição já aconteceu e segue intacta', async () => {
  await criarProfissional({ recebePedidos: true });
  const lead = await criarLead();
  const r = await distribuirLeadModeloNovo(lead.id);
  assert.equal(r.distribuido, true);
  assert.equal(r.tipo, 'GRATIS');
  const antes = await prisma.leadDelivery.findMany({ where: { leadId: lead.id } });
  assert.equal(antes.length, 1);

  await iniciarEscopo(lead.id);
  await responder('2', 'e-1');
  await responder('Centro', 'e-2');

  const depois = await prisma.leadDelivery.findMany({ where: { leadId: lead.id } });
  assert.equal(depois.length, 1, 'o escopo não cria nem remove entregas');
  assert.equal(depois[0].id, antes[0].id);
  assert.equal(depois[0].tipo, 'GRATIS');
  assert.equal(await prisma.billingSubscription.count(), 0, 'nenhuma cobrança nasce do escopo');
});

test('fotos vão ao profissional SÓ junto com a entrega do contato', async () => {
  await criarProfissional({ recebePedidos: true, whatsapp: '11999990001' });
  const lead = await criarLead();
  await prisma.leadScope.create({ data: { leadId: lead.id, estado: 'FOTOS' } });
  await enviarFoto('fdel-1');
  assert.equal(await prisma.leadFoto.count({ where: { leadId: lead.id } }), 1);
  // Antes de qualquer entrega: nenhuma foto foi enfileirada ao profissional.
  assert.equal(await prisma.outboundMessage.count({ where: { kind: 'LEAD_FOTO' } }), 0);

  await registrarEntrada(prisma, '5511999990001', new Date()); // janela do profissional aberta (ele escreveu)
  await distribuirLeadModeloNovo(lead.id); // cria a entrega grátis + a mensagem do contato
  await processarOutbox();                 // envia o telefone → entrega confirmada → enfileira a foto
  const fotoJobs = await prisma.outboundMessage.findMany({ where: { kind: 'LEAD_FOTO' } });
  assert.equal(fotoJobs.length, 1, 'a foto é enfileirada só após a entrega do contato');
  assert.equal(fotoJobs[0].recipient, '11999990001');

  calls.length = 0;
  await processarOutbox(); // envia a imagem ao profissional (upload + mensagem)
  assert.ok(calls.some(c => c.host === 'graph.facebook.com' && c.path.endsWith('/media') && c.method === 'POST'), 'fez upload da mídia');
  const enviado = await prisma.outboundMessage.findUnique({ where: { key: fotoJobs[0].key } });
  assert.equal(enviado.state, 'SENT');
});

test('SAIR interrompe o escopo em qualquer passo: revoga o pedido e apaga as fotos', async () => {
  const lead = await criarLead();
  await prisma.leadScope.create({ data: { leadId: lead.id, estado: 'FOTOS' } });
  await enviarFoto('fsair-1');
  assert.equal(await prisma.leadFoto.count({ where: { leadId: lead.id } }), 1);

  await responder('SAIR', 'sair-1');
  const s = await scopeDe(lead.id);
  assert.equal(s.estado, 'ABANDONADO');
  const l = await prisma.lead.findUnique({ where: { id: lead.id } });
  assert.equal(l.deliveryState, 'REVOKED');
  assert.equal(l.consentAt, null);
  assert.equal(await prisma.leadFoto.count({ where: { leadId: lead.id } }), 0, 'fotos apagadas no SAIR');
});

test('escopo abandonado expira em 24 h, sem efeito colateral', async () => {
  const lead = await criarLead();
  await prisma.leadScope.create({ data: { leadId: lead.id, estado: 'MEDIDAS' } });
  await prisma.leadFoto.create({ data: { leadId: lead.id, codigo: 'leadfoto1', bytes: Buffer.from([1, 2, 3]), largura: 10, altura: 10, tamanhoBytes: 3, ordem: 0 } });
  // Simula 25 h sem atividade.
  await prisma.leadScope.update({ where: { leadId: lead.id }, data: { atualizadoEm: new Date(Date.now() - 25 * 3600000) } });
  const n = await expirarEscoposAntigos();
  assert.equal(n, 1);
  assert.equal((await scopeDe(lead.id)).estado, 'EXPIRADO');
  assert.equal(await prisma.leadFoto.count({ where: { leadId: lead.id } }), 0);
  // Sem efeito colateral no pedido.
  assert.equal((await prisma.lead.findUnique({ where: { id: lead.id } })).deliveryState, 'WAITING_PROFESSIONAL');
});

test('retenção LGPD apaga as fotos do escopo e limpa os textos do pedido', async () => {
  const lead = await criarLead({ deliveryState: 'EXPIRED' });
  await prisma.leadScope.create({ data: { leadId: lead.id, estado: 'CONCLUIDO', bairro: 'Centro', medidas: 'Entre 10 e 30 m²' } });
  await prisma.leadFoto.create({ data: { leadId: lead.id, codigo: 'leadfoto2', bytes: Buffer.from([1, 2, 3]), largura: 10, altura: 10, tamanhoBytes: 3, ordem: 0 } });
  // updatedAt no passado para entrar na retenção (estado sem finalidade). SQL cru porque @updatedAt do
  // Prisma ignora valor manual em update.
  await prisma.$executeRaw`UPDATE "Lead" SET "updatedAt" = ${new Date(Date.now() - 400 * 86400000)} WHERE id = ${lead.id}`;
  await rodarRetencaoLgpd(prisma);
  assert.equal(await prisma.leadFoto.count({ where: { leadId: lead.id } }), 0);
  const s = await scopeDe(lead.id);
  assert.equal(s.bairro, null);
  assert.equal(s.medidas, null);
});

test('número de duplo papel (profissional + cliente) responde o escopo e SAIR o interrompe', async () => {
  await criarProfissional({ whatsapp: CLIENTE_ZAP, recebePedidos: true, status: 'capturado' });
  const lead = await criarLead(); // mesmo número do profissional, papel de cliente
  await iniciarEscopo(lead.id);
  assert.equal((await scopeDe(lead.id)).estado, 'MEDIDAS');
  await responder('3', 'dr-1'); // tratado como resposta do escopo, não como comando de profissional
  let s = await scopeDe(lead.id);
  assert.equal(s.estado, 'BAIRRO');
  assert.equal(s.medidas, 'Entre 30 e 60 m²');
  await responder('SAIR', 'dr-sair');
  s = await scopeDe(lead.id);
  assert.equal(s.estado, 'ABANDONADO', 'SAIR interrompe o escopo mesmo no número de duplo papel');
  assert.equal((await prisma.lead.findUnique({ where: { id: lead.id } })).deliveryState, 'REVOKED');
});

test('foto de duplo papel no passo FOTOS vai ao escopo, não ao portfólio', async () => {
  process.env.PERFIL_PUBLICO_ENABLED = 'true'; // portfólio do perfil ligado por padrão
  await criarProfissional({ whatsapp: CLIENTE_ZAP, recebePedidos: true, status: 'capturado' });
  const lead = await criarLead();
  await prisma.leadScope.create({ data: { leadId: lead.id, estado: 'FOTOS' } });
  await enviarFoto('dr-foto');
  assert.equal(await prisma.leadFoto.count({ where: { leadId: lead.id } }), 1, 'virou foto do pedido');
  assert.equal(await prisma.profilePhoto.count(), 0, 'não foi para o portfólio do perfil');
});

test('oferta paga não leva fotos: fotos só com a entrega do contato', async () => {
  Object.assign(process.env, { PEDIDOS_GRATIS_LIMITE: '1', ASAAS_BILLING_ENABLED: 'true', ASAAS_API_KEY: 'k', ASAAS_ENV: 'sandbox' });
  await criarProfissional({ recebePedidos: true, whatsapp: '11999990001' });
  // Único grátis já consumido: o próximo contato é oferta PAGA.
  const gasto = await criarLead({ whatsapp: '11955550000' });
  await prisma.leadDelivery.create({ data: { leadId: gasto.id, professionalId: 'p1', tipo: 'GRATIS', estado: 'ENTREGUE', entregueEm: new Date() } });
  const lead = await criarLead();
  await prisma.leadScope.create({ data: { leadId: lead.id, estado: 'FOTOS' } });
  await prisma.leadFoto.create({ data: { leadId: lead.id, codigo: 'ofoto1', bytes: Buffer.from([1, 2, 3]), largura: 10, altura: 10, tamanhoBytes: 3, ordem: 0 } });
  const r = await distribuirLeadModeloNovo(lead.id);
  assert.equal(r.tipo, 'PAGO');
  const entrega = await prisma.leadDelivery.findFirst({ where: { leadId: lead.id } });
  assert.equal(entrega.estado, 'OFERECIDO');
  assert.equal(await prisma.outboundMessage.count({ where: { kind: 'OFERTA' } }), 1);
  assert.equal(await prisma.outboundMessage.count({ where: { kind: 'LEAD_FOTO' } }), 0, 'oferta (sem telefone) não leva fotos');
});

test('foto é adiada quando a janela do profissional está fechada (sem template de mídia)', async () => {
  await criarProfissional({ recebePedidos: true, whatsapp: '11999990001' });
  const lead = await criarLead();
  await prisma.leadScope.create({ data: { leadId: lead.id, estado: 'FOTOS' } });
  await prisma.leadFoto.create({ data: { leadId: lead.id, codigo: 'wfoto1', bytes: Buffer.from([1, 2, 3]), largura: 10, altura: 10, tamanhoBytes: 3, ordem: 0 } });
  // Sem registrarEntrada: a janela de 24 h do profissional está FECHADA.
  await distribuirLeadModeloNovo(lead.id);
  await processarOutbox(); // contato entregue por template → enfileira a foto
  const job = await prisma.outboundMessage.findFirst({ where: { kind: 'LEAD_FOTO' } });
  assert.ok(job, 'foto enfileirada após a entrega');
  calls.length = 0;
  await processarOutbox(); // janela fechada → adia, não envia mídia
  const after = await prisma.outboundMessage.findUnique({ where: { key: job.key } });
  assert.equal(after.state, 'PENDING');
  assert.ok(after.nextAttemptAt > new Date(), 'reagendada para depois');
  assert.ok(!calls.some(c => c.path.endsWith('/media') && c.method === 'POST'), 'não tentou enviar a imagem fora da janela');
});

test('upload de foto depois de SAIR não é gravado (escopo interrompido)', async () => {
  const lead = await criarLead();
  await prisma.leadScope.create({ data: { leadId: lead.id, estado: 'FOTOS' } });
  await responder('SAIR', 'us-sair');
  assert.equal((await scopeDe(lead.id)).estado, 'ABANDONADO');
  await enviarFoto('us-foto'); // escopo já terminou → imagem ignorada
  assert.equal(await prisma.leadFoto.count({ where: { leadId: lead.id } }), 0, 'nenhuma foto gravada após SAIR');
});

test('pedido sem serviço conhecido (marcador) pergunta o tipo de serviço primeiro', async () => {
  const lead = await criarLead({ servico: 'orcamento', resultado: { summary: 'Pedido de orçamento', materials: '' } });
  await iniciarEscopo(lead.id);
  assert.equal((await scopeDe(lead.id)).estado, 'SERVICO');
  const q = await textoDoOutbox(`escopo:q:${lead.id}:SERVICO`);
  assert.match(q, /Qual serviço você precisa/);
  await responder('1', 'sv-1');
  const s = await scopeDe(lead.id);
  assert.equal(s.estado, 'MEDIDAS');
  assert.ok(s.servicoTexto, 'serviço escolhido foi gravado');
});

test('bairro com telefone/e-mail/link é sanitizado antes de guardar', async () => {
  const lead = await criarLead();
  await prisma.leadScope.create({ data: { leadId: lead.id, estado: 'BAIRRO' } });
  await responder('Centro, zap 11 98888-7777, email a@b.com', 'bz-1');
  const s = await scopeDe(lead.id);
  assert.match(s.bairro, /Centro/);
  assert.doesNotMatch(s.bairro, /8888|a@b\.com/, 'telefone e e-mail removidos do bairro');
});

test('ESCOPO_CLIENTE_ENABLED desligado: nenhum escopo é iniciado', async () => {
  process.env.ESCOPO_CLIENTE_ENABLED = 'false';
  const lead = await criarLead();
  await iniciarEscopo(lead.id);
  assert.equal(await prisma.leadScope.count({ where: { leadId: lead.id } }), 0);
});
