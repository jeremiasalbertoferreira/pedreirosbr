/* eslint-disable @typescript-eslint/no-require-imports -- Harness CJS instala transpiler antes de carregar as rotas TS. */
// Fase 6 — pacote legal (consentimento v2, trava de repasse, retenção LGPD, disjuntor, NFS-e lado código).
// Rede 100% simulada, no estilo de tests/safety.test.cjs e tests/modelo-novo.test.cjs. Banco descartável local.
const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');

const testUrl = new URL(process.env.TEST_DATABASE_URL || 'postgresql://invalid');
if (testUrl.hostname !== '127.0.0.1' || testUrl.pathname !== '/pedreirosbr_safety') {
  throw new Error('TEST_DATABASE_URL deve apontar para 127.0.0.1/pedreirosbr_safety');
}
process.env.DATABASE_URL = testUrl.href;
require.extensions['.ts'] = (module, filename) => {
  const source = fs.readFileSync(filename, 'utf8');
  module._compile(ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true,
  } }).outputText, filename);
};
const { NextRequest } = require('next/server');
const { prisma } = require('../src/lib/db.ts');
const asaas = require('../src/app/api/asaas/webhook/route.ts');
const ops = require('../src/app/api/internal/operations/route.ts');
const { podeRepassar, telefoneApagado } = require('../src/lib/repasse.ts');
const { distribuirLeadModeloNovo, elegivelParaEntrega, aceitarOfertaPaga } = require('../src/lib/modelo-novo.ts');
const { gerarCobrancaCliente } = require('../src/lib/asaas.ts');
const { processarOutbox } = require('../src/lib/outbox.ts');
const { rodarRetencaoLgpd, rodarRetencaoLgpdSeDevido, RETENCAO_KEY } = require('../src/lib/retencao.ts');
const { carregarDisjuntor, definirDisjuntor, disjuntorPausado } = require('../src/lib/disjuntor.ts');

let calls, paymentSeq, mode;
function json(data) { return new Response(JSON.stringify(data), { status: 200 }); }
const CPF = '52998224725';
const dias = (n) => new Date(Date.now() - n * 86400000);
async function setUpdated(id, date) { await prisma.$executeRaw`UPDATE "Lead" SET "updatedAt" = ${date} WHERE id = ${id}`; }

beforeEach(async () => {
  await prisma.webhookReceipt.deleteMany();
  await prisma.outboundMessage.deleteMany();
  await prisma.messageDelivery.deleteMany();
  await prisma.contatoWhatsapp.deleteMany();
  await prisma.verificationRequest.deleteMany();
  await prisma.notaFiscal.deleteMany();
  await prisma.territorySeat.deleteMany();
  await prisma.leadDelivery.deleteMany();
  await prisma.lead.deleteMany();
  await prisma.billingPayment.deleteMany();
  await prisma.billingSubscription.deleteMany();
  await prisma.territory.deleteMany();
  await prisma.creditoMovimento.deleteMany(); await prisma.extraCompra.deleteMany(); await prisma.professional.deleteMany();
  await prisma.systemState.deleteMany();
  await prisma.territory.create({ data: { slug: 'sao-paulo-sp', nome: 'São Paulo', tipo: 'cidade', uf: 'SP', assinaturaAtiva: true } });
  Object.assign(process.env, {
    WHATSAPP_APP_SECRET: 'test-app-secret', WHATSAPP_PHONE_NUMBER_ID: 'test-phone',
    WHATSAPP_VERIFY_TOKEN: 'test-verify', WHATSAPP_TOKEN: 'test-token',
    ASAAS_ENV: 'sandbox', ASAAS_API_KEY: 'test-key', ASAAS_BILLING_ENABLED: 'true',
    ASAAS_WEBHOOK_TOKEN: 'test-webhook-token', ASAAS_OVERDUE_POLICY: 'pause_cancel_after_7_days',
    INTERNAL_JOB_TOKEN: 'job-token',
  });
  delete process.env.OFERTA_VAGA_CIDADE_ENABLED;
  delete process.env.PEDIDOS_GRATIS_LIMITE;
  delete process.env.PRECO_POR_CLIENTE_CENTAVOS;
  delete process.env.COBRANCA_DISJUNTOR_PAUSADA;
  delete process.env.RETENCAO_LGPD_DIAS;
  delete process.env.RETENCAO_LGPD_ENTREGUE_DIAS;
  delete process.env.RETENCAO_PSEUDONIMO_SEGREDO;
  delete process.env.OWNER_ALERT_WHATSAPP;
  await carregarDisjuntor(prisma); // reseta o cache do disjuntor para o estado do banco (não pausado)
  calls = []; paymentSeq = 0; mode = '';
  global.fetch = async (url, init) => {
    const u = new URL(url);
    calls.push({ path: u.pathname, method: init.method, body: init.body ? JSON.parse(init.body) : null });
    if (u.hostname === 'graph.facebook.com' && u.pathname.endsWith('/messages')) return json({ messages: [{ id: 'out-' + calls.length }] });
    assert.equal(u.hostname, 'api-sandbox.asaas.com');
    if (u.pathname === '/v3/customers' && init.method === 'GET') {
      // C-B6: simula o operador pausando a cobrança NO MEIO da emissão (entre o gate inicial e o POST).
      if (mode === 'pausar-no-meio') await definirDisjuntor(prisma, true, 'jeremias');
      return json({ data: [], hasMore: false });
    }
    if (u.pathname === '/v3/customers' && init.method === 'POST') return json({ id: 'cus_test' });
    if (u.pathname === '/v3/payments' && init.method === 'POST') { paymentSeq++; return json({ id: 'pay_' + paymentSeq, invoiceUrl: 'https://sandbox.asaas.com/i/pay_' + paymentSeq }); }
    if (/^\/v3\/payments\/[^/]+$/.test(u.pathname) && init.method === 'GET') return json({ id: u.pathname.split('/').pop(), invoiceUrl: 'https://sandbox.asaas.com/i/x' });
    throw new Error('Rede não permitida no teste: ' + init.method + ' ' + u.pathname);
  };
});
after(async () => { await prisma.$disconnect(); });

async function criarProfissional(extra = {}) {
  return prisma.professional.create({ data: {
    id: extra.id || 'p1', nome: extra.nome || 'João Silva', whatsapp: extra.whatsapp || '11999990001',
    territorySlug: 'sao-paulo-sp', status: extra.status || 'capturado', verifiedAt: new Date(),
    recebePedidos: extra.recebePedidos !== undefined ? extra.recebePedidos : true,
    recebePedidosEm: new Date(), cpf: extra.cpf || null,
  } });
}
let leadSeq = 0;
function criarLead(extra = {}) {
  leadSeq++;
  return prisma.lead.create({ data: {
    whatsapp: extra.whatsapp || ('1195555' + String(1000 + leadSeq)), territorySlug: 'sao-paulo-sp',
    servico: 'reboco', origem: 'calculadora', verifiedAt: new Date(), consentAt: new Date(),
    deliveryState: 'WAITING_PROFESSIONAL', resultado: { summary: 'Reboco de parede em teste' }, ...extra,
  } });
}
async function esgotarGratis(id = 'p1') {
  for (let i = 0; i < 10; i++) {
    const l = await criarLead();
    await prisma.leadDelivery.create({ data: { leadId: l.id, professionalId: id, tipo: 'GRATIS', estado: 'ENTREGUE', entregueEm: new Date() } });
  }
}
async function ofertaPagaEmitida(lead, id = 'p1', payId = 'pay_av', estado = 'AGUARDANDO_PAGAMENTO') {
  return prisma.leadDelivery.create({ data: {
    leadId: lead.id, professionalId: id, tipo: 'PAGO', estado,
    cobrancaEstado: 'EMITIDA', paymentId: payId, customerId: 'cus_test', valorCentavos: 2000,
    environment: 'sandbox', ofertaEnviadaEm: new Date(),
  } });
}
function asaasAvulsa(id, payment, event = 'PAYMENT_RECEIVED', date = '2026-12-08 12:00:00') {
  return new NextRequest('http://localhost/api/asaas/webhook', { method: 'POST',
    headers: { 'asaas-access-token': 'test-webhook-token' }, body: JSON.stringify({ id, event, dateCreated: date, payment }) });
}
function opsPost(body, token = 'job-token') {
  return new NextRequest('http://localhost/api/internal/operations', { method: 'POST',
    headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: JSON.stringify(body) });
}
function opsGet(token = 'job-token') {
  return new NextRequest('http://localhost/api/internal/operations', { headers: { authorization: 'Bearer ' + token } });
}

// ---------------------------------------------------------------------------
// 1) Trava única de repasse
// ---------------------------------------------------------------------------
test('podeRepassar rejeita sem consentimento, fora do prazo, revogado e anonimizado', () => {
  const base = { verifiedAt: new Date(), consentAt: new Date(), createdAt: new Date(), deliveryState: 'WAITING_PROFESSIONAL', whatsapp: '11955551234' };
  assert.equal(podeRepassar(base), true);
  assert.equal(podeRepassar({ ...base, consentAt: null }), false);
  assert.equal(podeRepassar({ ...base, verifiedAt: null }), false);
  assert.equal(podeRepassar({ ...base, createdAt: dias(8) }), false);
  assert.equal(podeRepassar({ ...base, consentAt: dias(8) }), false);
  assert.equal(podeRepassar({ ...base, deliveryState: 'REVOKED' }), false);
  assert.equal(podeRepassar({ ...base, deliveryState: 'EXPIRED' }), false);
  assert.equal(podeRepassar({ ...base, whatsapp: 'anon-deadbeefdeadbeef' }), false);
  assert.equal(telefoneApagado('anon-x'), true);
  assert.equal(telefoneApagado('11955551234'), false);
});

test('pedido que não passa na trava nunca é oferecido nem elegível à entrega', async () => {
  await criarProfissional();
  for (const extra of [{ consentAt: null }, { createdAt: dias(8), consentAt: dias(8) }, { whatsapp: 'anon-deadbeefdeadbeef' }]) {
    const lead = await criarLead(extra);
    const r = await distribuirLeadModeloNovo(lead.id);
    assert.equal(r.distribuido, false);
    assert.equal(await prisma.leadDelivery.count({ where: { leadId: lead.id } }), 0);
  }
  const rev = await criarLead({ consentAt: null, deliveryState: 'REVOKED' });
  assert.equal(elegivelParaEntrega(await criarProfissional({ id: 'p2', whatsapp: '11999990002' }), rev, { exigeRecebePedidos: false }), false);
});

test('pagamento confirmado de pedido fora da trava vai a REVIEW, não entrega e registra a nota', async () => {
  await criarProfissional({ cpf: CPF });
  const lead = await criarLead({ createdAt: dias(8), consentAt: dias(8), deliveryState: 'QUEUED' });
  const oferta = await ofertaPagaEmitida(lead, 'p1', 'pay_old');
  await asaas.POST(asaasAvulsa('ev-trava', { id: 'pay_old', customer: 'cus_test', externalReference: oferta.id, value: 20 }));
  const d = await prisma.leadDelivery.findFirst();
  assert.equal(d.estado, 'AGUARDANDO_PAGAMENTO'); // não entregou
  assert.equal(d.cobrancaEstado, 'REVIEW');
  assert.equal(await prisma.outboundMessage.count({ where: { kind: 'LEAD' } }), 0);
  // C-M2: o dinheiro entrou (vínculo exato), então a pendência da nota é registrada mesmo indo a estorno.
  assert.equal(await prisma.notaFiscal.count(), 1);
});

// ---------------------------------------------------------------------------
// 2) Disjuntor da cobrança
// ---------------------------------------------------------------------------
test('padrão = cobrança normal: oferta paga nasce para quem esgotou os grátis', async () => {
  await criarProfissional();
  await esgotarGratis();
  const r = await distribuirLeadModeloNovo((await criarLead()).id);
  assert.equal(r.tipo, 'PAGO');
});

test('disjuntor pausado não emite oferta paga nem cobrança nova; grátis seguem iguais', async () => {
  await definirDisjuntor(prisma, true, 'jeremias');
  assert.equal(disjuntorPausado(), true);
  await criarProfissional();
  await esgotarGratis();
  const lead = await criarLead();
  assert.equal((await distribuirLeadModeloNovo(lead.id)).distribuido, false);
  assert.equal(await prisma.leadDelivery.count({ where: { leadId: lead.id, tipo: 'PAGO' } }), 0);
  const oferta = await prisma.leadDelivery.create({ data: { leadId: lead.id, professionalId: 'p1', tipo: 'PAGO', estado: 'OFERECIDO', ofertaEnviadaEm: new Date() } });
  const cob = await gerarCobrancaCliente(oferta.id);
  assert.equal(cob.ok, false);
  assert.equal(cob.motivo, 'cobranca_desabilitada');
  assert.equal(calls.filter(c => c.path === '/v3/payments' && c.method === 'POST').length, 0);
  await criarProfissional({ id: 'p2', whatsapp: '11999990002' });
  const leadGratis = await criarLead({ whatsapp: '11955559999' });
  assert.equal((await distribuirLeadModeloNovo(leadGratis.id)).tipo, 'GRATIS');
});

test('env COBRANCA_DISJUNTOR_PAUSADA força pausa mesmo sem estado no banco', async () => {
  process.env.COBRANCA_DISJUNTOR_PAUSADA = 'true';
  assert.equal(disjuntorPausado(), true);
  await criarProfissional({ cpf: CPF });
  await esgotarGratis();
  const oferta = await prisma.leadDelivery.create({ data: { leadId: (await criarLead()).id, professionalId: 'p1', tipo: 'PAGO', estado: 'OFERECIDO', valorCentavos: 2000, ofertaEnviadaEm: new Date() } });
  assert.equal((await gerarCobrancaCliente(oferta.id)).ok, false);
  assert.equal(calls.filter(c => c.path === '/v3/payments').length, 0);
});

test('pausa no meio da emissão (após o gate inicial) aborta o POST e libera a reserva', async () => {
  await criarProfissional({ cpf: CPF });
  await esgotarGratis();
  const lead = await criarLead();
  const oferta = await prisma.leadDelivery.create({ data: { leadId: lead.id, professionalId: 'p1', tipo: 'PAGO', estado: 'OFERECIDO', valorCentavos: 2000, ofertaEnviadaEm: new Date() } });
  mode = 'pausar-no-meio'; // a pausa acontece durante a criação do cliente no Asaas (GET /customers)
  const cob = await gerarCobrancaCliente(oferta.id);
  assert.equal(cob.ok, false);
  assert.equal(cob.motivo, 'cobranca_desabilitada');
  assert.equal(calls.filter(c => c.path === '/v3/payments' && c.method === 'POST').length, 0); // nenhum Pix criado
  const d = await prisma.leadDelivery.findUnique({ where: { id: oferta.id } });
  assert.equal(d.estado, 'OFERECIDO'); // reserva liberada
  assert.equal(d.cobrancaEstado, null);
});

test('cobrança já emitida e paga no prazo ENTREGA mesmo com o disjuntor pausado', async () => {
  await criarProfissional({ cpf: CPF });
  const lead = await criarLead({ deliveryState: 'QUEUED' });
  const oferta = await ofertaPagaEmitida(lead, 'p1', 'pay_emit');
  await definirDisjuntor(prisma, true, 'jeremias');
  await asaas.POST(asaasAvulsa('ev-pago', { id: 'pay_emit', customer: 'cus_test', externalReference: oferta.id, value: 20 }));
  const d = await prisma.leadDelivery.findUnique({ where: { id: oferta.id } });
  assert.equal(d.estado, 'ENTREGUE');
  assert.equal(await prisma.outboundMessage.count({ where: { kind: 'LEAD' } }), 1);
});

test('despausar volta ao normal: oferta paga nasce de novo', async () => {
  await definirDisjuntor(prisma, true, 'jeremias');
  await definirDisjuntor(prisma, false, 'jeremias');
  assert.equal(disjuntorPausado(), false);
  await criarProfissional();
  await esgotarGratis();
  assert.equal((await distribuirLeadModeloNovo((await criarLead()).id)).tipo, 'PAGO');
});

test('toggle do disjuntor exige token, registra quem/quando, avisa o operador e GET expõe o estado', async () => {
  process.env.OWNER_ALERT_WHATSAPP = '11988887777';
  assert.equal((await ops.POST(new NextRequest('http://localhost/api/internal/operations', { method: 'POST', body: '{}' }))).status, 403);
  assert.equal((await ops.POST(opsPost({ acao: 'xpto' }))).status, 400);
  const body = await (await ops.POST(opsPost({ acao: 'pausar_cobranca', operador: 'jeremias' }))).json();
  assert.equal(body.cobrancaDisjuntor.pausado, true);
  assert.equal(body.cobrancaDisjuntor.por, 'jeremias');
  assert.equal(disjuntorPausado(), true);
  assert.equal(await prisma.outboundMessage.count({ where: { kind: 'TEXT' } }), 1); // aviso ao operador
  const g = await (await ops.GET(opsGet())).json();
  assert.equal(g.cobrancaDisjuntor.pausado, true);
  await ops.POST(opsPost({ acao: 'retomar_cobranca', operador: 'jeremias' }));
  assert.equal(disjuntorPausado(), false);
});

// ---------------------------------------------------------------------------
// 3) Retenção LGPD (prazo medido pela transição = updatedAt)
// ---------------------------------------------------------------------------
test('retenção anonimiza EXPIRED com 31 dias (desde a transição) e preserva o de 29 dias', async () => {
  const velho = await criarLead({ deliveryState: 'EXPIRED', whatsapp: '11955551111' });
  const novo = await criarLead({ deliveryState: 'EXPIRED', whatsapp: '11955552222' });
  await setUpdated(velho.id, dias(31)); // a expiração aconteceu há 31 dias
  await setUpdated(novo.id, dias(29));
  assert.equal(await rodarRetencaoLgpd(prisma), 1);
  const v = await prisma.lead.findUnique({ where: { id: velho.id } });
  assert.ok(v.whatsapp.startsWith('anon-'));
  assert.equal(v.descricao, null);
  assert.ok(v.dadosApagadosEm);
  assert.equal((await prisma.lead.findUnique({ where: { id: novo.id } })).whatsapp, '11955552222');
});

test('retenção pega também REVOKED, DUPLICATE e REVIEW após 30 dias da transição', async () => {
  const ids = [];
  for (const estado of ['REVOKED', 'DUPLICATE', 'REVIEW']) {
    const l = await criarLead({ deliveryState: estado, whatsapp: '119555' + (3000 + ids.length) });
    await setUpdated(l.id, dias(31));
    ids.push(l.id);
  }
  assert.equal(await rodarRetencaoLgpd(prisma), 3);
  for (const id of ids) assert.ok((await prisma.lead.findUnique({ where: { id } })).whatsapp.startsWith('anon-'));
});

test('lead entregue com registro financeiro é anonimizado após 90 dias, nunca apagado', async () => {
  await criarProfissional();
  const lead = await criarLead({ deliveryState: 'DELIVERED', whatsapp: '11955553333' });
  await prisma.leadDelivery.create({ data: { leadId: lead.id, professionalId: 'p1', tipo: 'PAGO', estado: 'ENTREGUE', entregueEm: dias(91), paymentId: 'pay_fin' } });
  assert.equal(await rodarRetencaoLgpd(prisma), 1);
  const v = await prisma.lead.findUnique({ where: { id: lead.id } });
  assert.ok(v, 'o lead não pode ser apagado');
  assert.ok(v.whatsapp.startsWith('anon-'));
  assert.equal(await prisma.leadDelivery.count({ where: { leadId: lead.id } }), 1);
  // Entregue há 89 dias (dentro dos 90) não é anonimizado.
  const recente = await criarLead({ deliveryState: 'DELIVERED', whatsapp: '11955554444' });
  await prisma.leadDelivery.create({ data: { leadId: recente.id, professionalId: 'p1', tipo: 'PAGO', estado: 'ENTREGUE', entregueEm: dias(89), paymentId: 'pay_fin2' } });
  await rodarRetencaoLgpd(prisma);
  assert.equal((await prisma.lead.findUnique({ where: { id: recente.id } })).dadosApagadosEm, null);
});

test('entrega legada (DELIVERED sem LeadDelivery) é anonimizada após 90 dias por updatedAt', async () => {
  const lead = await criarLead({ deliveryState: 'DELIVERED', whatsapp: '11955555555' });
  await setUpdated(lead.id, dias(91));
  assert.equal(await rodarRetencaoLgpd(prisma), 1);
  assert.ok((await prisma.lead.findUnique({ where: { id: lead.id } })).whatsapp.startsWith('anon-'));
});

test('pseudônimo é estável por pessoa (preserva contagem) e difere entre pessoas', async () => {
  const a1 = await criarLead({ deliveryState: 'EXPIRED', whatsapp: '11955557777' });
  const a2 = await criarLead({ deliveryState: 'EXPIRED', whatsapp: '11955557777' }); // mesma pessoa
  const b = await criarLead({ deliveryState: 'EXPIRED', whatsapp: '11955558888' });
  for (const l of [a1, a2, b]) await setUpdated(l.id, dias(31));
  await rodarRetencaoLgpd(prisma);
  const m1 = (await prisma.lead.findUnique({ where: { id: a1.id } })).whatsapp;
  const m2 = (await prisma.lead.findUnique({ where: { id: a2.id } })).whatsapp;
  const mb = (await prisma.lead.findUnique({ where: { id: b.id } })).whatsapp;
  assert.equal(m1, m2);          // mesmo número → mesmo pseudônimo
  assert.notEqual(m1, mb);       // número diferente → pseudônimo diferente
  assert.ok(m1.startsWith('anon-'));
});

test('retenção apaga as cópias do telefone nas mensagens do pedido', async () => {
  const lead = await criarLead({ deliveryState: 'EXPIRED', whatsapp: '11955556000' });
  await setUpdated(lead.id, dias(31));
  // Cópia na entrega ao profissional (payload) e na confirmação enviada ao cliente (recipient).
  await prisma.outboundMessage.create({ data: { key: 'lead:x', recipient: '11999990001', kind: 'LEAD', state: 'SENT', payload: { leadId: lead.id, phone: '11955556000' } } });
  await prisma.outboundMessage.create({ data: { key: 'verification:y', recipient: '5511955556000', kind: 'TEXT', state: 'SENT', payload: { text: 'ok' } } });
  await rodarRetencaoLgpd(prisma);
  assert.equal(await prisma.outboundMessage.count(), 0);
});

test('retenção roda no máximo uma vez por dia e é exclusiva entre execuções concorrentes', async () => {
  await criarLead({ deliveryState: 'EXPIRED' });
  const resultados = await Promise.all(Array.from({ length: 8 }, () => rodarRetencaoLgpdSeDevido(prisma)));
  assert.equal(resultados.filter(r => r.rodou).length, 1); // exclusão mútua real
  assert.equal((await rodarRetencaoLgpdSeDevido(prisma)).rodou, false);
  await prisma.systemState.update({ where: { key: RETENCAO_KEY }, data: { value: dias(2).toISOString() } });
  assert.equal((await rodarRetencaoLgpdSeDevido(prisma)).rodou, true);
});

// ---------------------------------------------------------------------------
// 4) Pix pago que não pôde ser entregue entra na fila financeira (C-B5)
// ---------------------------------------------------------------------------
test('Pix pago cujo pedido foi revogado antes do envio vira revisão financeira + aviso', async () => {
  await criarProfissional({ cpf: CPF });
  const lead = await criarLead({ deliveryState: 'QUEUED', whatsapp: '11955556100' });
  const oferta = await ofertaPagaEmitida(lead, 'p1', 'pay_entregue', 'ENTREGUE');
  await prisma.leadDelivery.update({ where: { id: oferta.id }, data: { entregueEm: new Date() } });
  // A entrega do telefone foi enfileirada, mas o cliente deu SAIR (revogou) antes do envio.
  await prisma.outboundMessage.create({ data: { key: `lead:${oferta.id}`, recipient: '11999990001', kind: 'LEAD',
    payload: { leadDeliveryId: oferta.id, leadId: lead.id, professionalId: 'p1', city: 'São Paulo/SP', summary: 'Reboco', phone: lead.whatsapp } } });
  await prisma.lead.update({ where: { id: lead.id }, data: { consentAt: null, deliveryState: 'REVOKED' } });
  await processarOutbox();
  const d = await prisma.leadDelivery.findUnique({ where: { id: oferta.id } });
  assert.equal(d.cobrancaEstado, 'REVIEW'); // aparece na fila financeira de estorno
  assert.equal((await prisma.outboundMessage.findUnique({ where: { key: `lead:${oferta.id}` } })).state, 'REVIEW');
  const g = await (await ops.GET(opsGet())).json();
  assert.ok(g.entregas.some(e => e.id === oferta.id)); // listado para estorno manual
});

// ---------------------------------------------------------------------------
// 5) Preço persistido na oferta (C-M6)
// ---------------------------------------------------------------------------
test('mensagem e Pix usam o preço da oferta, não o do ambiente após mudança', async () => {
  await criarProfissional({ cpf: CPF });
  await esgotarGratis(); // só depois dos grátis há cobrança por cliente
  const lead = await criarLead({ deliveryState: 'QUEUED' });
  // Oferta sem cobrança emitida ainda (OFERECIDO), com o preço que o profissional viu (R$ 20).
  const oferta = await prisma.leadDelivery.create({ data: { leadId: lead.id, professionalId: 'p1', tipo: 'PAGO', estado: 'OFERECIDO', valorCentavos: 2000, customerId: 'cus_test', ofertaEnviadaEm: new Date() } });
  process.env.PRECO_POR_CLIENTE_CENTAVOS = '5000'; // dono mudou o preço DEPOIS da oferta
  const msg = await aceitarOfertaPaga(await prisma.professional.findUnique({ where: { id: 'p1' } }));
  assert.ok(msg.includes('R$ 20'), 'mensagem deve mostrar o preço da oferta (R$ 20)');
  assert.ok(!msg.includes('R$ 50'));
  const post = calls.find(c => c.path === '/v3/payments' && c.method === 'POST');
  assert.equal(post.body.value, 20); // Pix cobrado pelo valor persistido
  assert.equal((await prisma.leadDelivery.findUnique({ where: { id: oferta.id } })).valorCentavos, 2000);
});

// ---------------------------------------------------------------------------
// 6) NFS-e (só registro de pendência; emissão manual)
// ---------------------------------------------------------------------------
test('pagamento avulso confirmado cria 1 NotaFiscal PENDENTE e não duplica', async () => {
  await criarProfissional({ cpf: CPF });
  const lead = await criarLead({ deliveryState: 'QUEUED' });
  const oferta = await ofertaPagaEmitida(lead, 'p1', 'pay_nfse');
  const req = () => asaas.POST(asaasAvulsa('ev-nfse', { id: 'pay_nfse', customer: 'cus_test', externalReference: oferta.id, value: 20 }));
  await req();
  await req(); // webhook repetido (mesmo eventId): idempotente
  const notas = await prisma.notaFiscal.findMany();
  assert.equal(notas.length, 1);
  assert.equal(notas[0].origem, 'PAGAMENTO_AVULSO');
  assert.equal(notas[0].paymentId, 'pay_nfse');
  assert.equal(notas[0].valorCentavos, 2000);
  assert.equal(notas[0].estado, 'PENDENTE'); // aguardando emissão manual
  assert.equal(JSON.stringify(notas[0]).includes(CPF), false);
});

test('mensalidade paga cria NotaFiscal MENSALIDADE idempotente', async () => {
  await criarProfissional({ cpf: CPF, status: 'contatado' });
  await prisma.billingSubscription.create({ data: { professionalId: 'p1', territorySlug: 'sao-paulo-sp', environment: 'sandbox', state: 'READY', customerId: 'cus_test', subscriptionId: 'sub_test', valorCentavos: 9700 } });
  const ev = (id) => new NextRequest('http://localhost/api/asaas/webhook', { method: 'POST', headers: { 'asaas-access-token': 'test-webhook-token' },
    body: JSON.stringify({ id, event: 'PAYMENT_RECEIVED', dateCreated: '2026-12-08 12:00:00',
      payment: { id: 'pay_mensal', subscription: 'sub_test', customer: 'cus_test', dueDate: '2026-12-08', externalReference: 'p1' },
      subscription: { id: 'sub_test', customer: 'cus_test' } }) });
  await asaas.POST(ev('mensal-1'));
  await asaas.POST(ev('mensal-1'));
  const notas = await prisma.notaFiscal.findMany({ where: { origem: 'MENSALIDADE' } });
  assert.equal(notas.length, 1);
  assert.equal(notas[0].valorCentavos, 9700);
  assert.equal(notas[0].paymentId, 'pay_mensal');
  assert.equal(notas[0].estado, 'PENDENTE');
});

test('operations lista notas pendentes sem dados sensíveis', async () => {
  await prisma.notaFiscal.create({ data: { origem: 'PAGAMENTO_AVULSO', paymentId: 'pay_list', valorCentavos: 2000, professionalId: 'p1', estado: 'PENDENTE' } });
  const g = await (await ops.GET(opsGet())).json();
  assert.equal(g.notasPendentes.length, 1);
  assert.equal(g.attentionRequired, true);
});
