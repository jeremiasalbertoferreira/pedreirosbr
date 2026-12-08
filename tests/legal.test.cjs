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
const { distribuirLeadModeloNovo, elegivelParaEntrega } = require('../src/lib/modelo-novo.ts');
const { gerarCobrancaCliente } = require('../src/lib/asaas.ts');
const { rodarRetencaoLgpd, rodarRetencaoLgpdSeDevido, RETENCAO_KEY } = require('../src/lib/retencao.ts');
const { carregarDisjuntor, definirDisjuntor, disjuntorPausado } = require('../src/lib/disjuntor.ts');

let calls, paymentSeq;
function json(data) { return new Response(JSON.stringify(data), { status: 200 }); }
const CPF = '52998224725';
const dias = (n) => new Date(Date.now() - n * 86400000);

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
  await prisma.professional.deleteMany();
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
  delete process.env.NFSE_AUTOMATICA;
  delete process.env.NFSE_SERVICO_CODIGO;
  delete process.env.NFSE_SERVICO_DESCRICAO;
  delete process.env.NFSE_ISS_ALIQUOTA;
  delete process.env.OWNER_ALERT_WHATSAPP;
  // Reseta o cache do disjuntor para o estado do banco (vazio = não pausado).
  await carregarDisjuntor(prisma);
  calls = []; paymentSeq = 0;
  global.fetch = async (url, init) => {
    const u = new URL(url);
    calls.push({ path: u.pathname, method: init.method, body: init.body ? JSON.parse(init.body) : null });
    if (u.hostname === 'graph.facebook.com' && u.pathname.endsWith('/messages')) return json({ messages: [{ id: 'out-' + calls.length }] });
    assert.equal(u.hostname, 'api-sandbox.asaas.com');
    if (u.pathname === '/v3/customers' && init.method === 'GET') return json({ data: [], hasMore: false });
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
// Oferta paga EMITIDA aguardando pagamento (como fica após QUERO ESTE + Pix emitido), pronta para o webhook.
async function ofertaPagaEmitida(lead, id = 'p1', payId = 'pay_av') {
  return prisma.leadDelivery.create({ data: {
    leadId: lead.id, professionalId: id, tipo: 'PAGO', estado: 'AGUARDANDO_PAGAMENTO',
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
  assert.equal(podeRepassar({ ...base, createdAt: dias(8) }), false);         // pedido com 8 dias
  assert.equal(podeRepassar({ ...base, consentAt: dias(8) }), false);         // consentimento com 8 dias
  assert.equal(podeRepassar({ ...base, deliveryState: 'REVOKED' }), false);
  assert.equal(podeRepassar({ ...base, deliveryState: 'EXPIRED' }), false);
  assert.equal(podeRepassar({ ...base, whatsapp: 'anon-deadbeefdeadbeef' }), false); // anonimizado
  assert.equal(telefoneApagado('anon-x'), true);
  assert.equal(telefoneApagado('11955551234'), false);
});

test('pedido que não passa na trava nunca é oferecido nem elegível à entrega', async () => {
  await criarProfissional();
  for (const extra of [{ consentAt: null }, { createdAt: dias(8), consentAt: dias(8) }, { deliveryState: 'WAITING_PROFESSIONAL', whatsapp: 'anon-deadbeefdeadbeef' }]) {
    const lead = await criarLead(extra);
    const r = await distribuirLeadModeloNovo(lead.id);
    assert.equal(r.distribuido, false);
    assert.equal(await prisma.leadDelivery.count({ where: { leadId: lead.id } }), 0);
  }
  // Revogado (consentAt nulo + estado REVOKED) também não vira entrega nem é elegível.
  const rev = await criarLead({ consentAt: null, deliveryState: 'REVOKED' });
  assert.equal(elegivelParaEntrega(await criarProfissional({ id: 'p2', whatsapp: '11999990002' }), rev, { exigeRecebePedidos: false }), false);
});

test('pagamento confirmado de pedido que falha na trava vai a REVIEW e não entrega o telefone', async () => {
  await criarProfissional({ cpf: CPF });
  const lead = await criarLead({ createdAt: dias(8), consentAt: dias(8), deliveryState: 'QUEUED' });
  await ofertaPagaEmitida(lead, 'p1', 'pay_old');
  await asaas.POST(asaasAvulsa('ev-trava', { id: 'pay_old', customer: 'cus_test', externalReference: (await prisma.leadDelivery.findFirst()).id, value: 20 }));
  const d = await prisma.leadDelivery.findFirst();
  assert.equal(d.estado, 'AGUARDANDO_PAGAMENTO'); // não entregou
  assert.equal(d.cobrancaEstado, 'REVIEW');
  assert.equal(await prisma.outboundMessage.count({ where: { kind: 'LEAD' } }), 0);
  assert.equal(await prisma.notaFiscal.count(), 0); // caminho de revisão não emite nota
});

// ---------------------------------------------------------------------------
// 2) Disjuntor da cobrança
// ---------------------------------------------------------------------------
test('padrão = cobrança normal: oferta paga nasce para quem esgotou os grátis', async () => {
  await criarProfissional();
  await esgotarGratis();
  const lead = await criarLead();
  const r = await distribuirLeadModeloNovo(lead.id);
  assert.equal(r.distribuido, true);
  assert.equal(r.tipo, 'PAGO');
  assert.equal(await prisma.leadDelivery.count({ where: { leadId: lead.id, tipo: 'PAGO' } }), 1);
});

test('disjuntor pausado não emite oferta paga nem cobrança nova; grátis seguem iguais', async () => {
  await definirDisjuntor(prisma, true, 'jeremias');
  assert.equal(disjuntorPausado(), true);
  // Esgotou os grátis: pausado, NÃO nasce oferta paga (igual a billing desligado).
  await criarProfissional();
  await esgotarGratis();
  const lead = await criarLead();
  const r = await distribuirLeadModeloNovo(lead.id);
  assert.equal(r.distribuido, false);
  assert.equal(await prisma.leadDelivery.count({ where: { leadId: lead.id, tipo: 'PAGO' } }), 0);
  // Cobrança nova (gerarCobrancaCliente) não é emitida.
  const oferta = await prisma.leadDelivery.create({ data: { leadId: lead.id, professionalId: 'p1', tipo: 'PAGO', estado: 'OFERECIDO', ofertaEnviadaEm: new Date() } });
  const cob = await gerarCobrancaCliente(oferta.id);
  assert.equal(cob.ok, false);
  assert.equal(cob.motivo, 'cobranca_desabilitada');
  assert.equal(calls.filter(c => c.path === '/v3/payments' && c.method === 'POST').length, 0);
  // Grátis continuam iguais: profissional novo com grátis recebe entrega grátis mesmo pausado.
  await criarProfissional({ id: 'p2', whatsapp: '11999990002' });
  const leadGratis = await criarLead({ whatsapp: '11955559999' });
  const rg = await distribuirLeadModeloNovo(leadGratis.id);
  assert.equal(rg.distribuido, true);
  assert.equal(rg.tipo, 'GRATIS');
});

test('env COBRANCA_DISJUNTOR_PAUSADA força pausa mesmo sem estado no banco', async () => {
  process.env.COBRANCA_DISJUNTOR_PAUSADA = 'true';
  assert.equal(disjuntorPausado(), true);
  await criarProfissional({ cpf: CPF });
  await esgotarGratis();
  const lead = await criarLead();
  const oferta = await prisma.leadDelivery.create({ data: { leadId: lead.id, professionalId: 'p1', tipo: 'PAGO', estado: 'OFERECIDO', valorCentavos: 2000, ofertaEnviadaEm: new Date() } });
  const cob = await gerarCobrancaCliente(oferta.id);
  assert.equal(cob.ok, false);
  assert.equal(calls.filter(c => c.path === '/v3/payments').length, 0);
});

test('cobrança já emitida e paga no prazo ENTREGA mesmo com o disjuntor pausado', async () => {
  await criarProfissional({ cpf: CPF });
  const lead = await criarLead({ deliveryState: 'QUEUED' });
  const oferta = await ofertaPagaEmitida(lead, 'p1', 'pay_emit');
  await definirDisjuntor(prisma, true, 'jeremias'); // pausa DEPOIS de a cobrança já existir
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
  const lead = await criarLead();
  assert.equal((await distribuirLeadModeloNovo(lead.id)).tipo, 'PAGO');
});

test('toggle do disjuntor exige token e registra quem/quando; GET expõe o estado', async () => {
  assert.equal((await ops.POST(new NextRequest('http://localhost/api/internal/operations', { method: 'POST', body: '{}' }))).status, 403);
  assert.equal((await ops.POST(opsPost({ acao: 'xpto' }))).status, 400);
  const r = await ops.POST(opsPost({ acao: 'pausar_cobranca', operador: 'jeremias' }));
  assert.equal(r.status, 200);
  const body = await r.json();
  assert.equal(body.cobrancaDisjuntor.pausado, true);
  assert.equal(body.cobrancaDisjuntor.por, 'jeremias');
  assert.equal(disjuntorPausado(), true); // toggle atualizou o cache do processo
  const g = await (await ops.GET(opsGet())).json();
  assert.equal(g.cobrancaDisjuntor.pausado, true);
  await ops.POST(opsPost({ acao: 'retomar_cobranca', operador: 'jeremias' }));
  assert.equal(disjuntorPausado(), false);
});

// ---------------------------------------------------------------------------
// 3) Retenção LGPD
// ---------------------------------------------------------------------------
test('retenção anonimiza EXPIRED com 31 dias e preserva o de 29 dias', async () => {
  const velho = await criarLead({ deliveryState: 'EXPIRED', createdAt: dias(31), consentAt: dias(31), whatsapp: '11955551111' });
  const novo = await criarLead({ deliveryState: 'EXPIRED', createdAt: dias(29), consentAt: dias(29), whatsapp: '11955552222' });
  const n = await rodarRetencaoLgpd(prisma);
  assert.equal(n, 1);
  const v = await prisma.lead.findUnique({ where: { id: velho.id } });
  assert.ok(v.whatsapp.startsWith('anon-'));
  assert.equal(v.descricao, null);
  assert.ok(v.dadosApagadosEm);
  const nn = await prisma.lead.findUnique({ where: { id: novo.id } });
  assert.equal(nn.whatsapp, '11955552222');
  assert.equal(nn.dadosApagadosEm, null);
});

test('lead com registro financeiro (LeadDelivery) é anonimizado, nunca apagado', async () => {
  await criarProfissional();
  const lead = await criarLead({ deliveryState: 'DELIVERED', createdAt: dias(200), whatsapp: '11955553333' });
  await prisma.leadDelivery.create({ data: { leadId: lead.id, professionalId: 'p1', tipo: 'PAGO', estado: 'ENTREGUE', entregueEm: dias(91), paymentId: 'pay_fin' } });
  const n = await rodarRetencaoLgpd(prisma);
  assert.equal(n, 1);
  const v = await prisma.lead.findUnique({ where: { id: lead.id } });
  assert.ok(v, 'o lead não pode ser apagado'); // linha preservada
  assert.ok(v.whatsapp.startsWith('anon-'));
  assert.equal(await prisma.leadDelivery.count({ where: { leadId: lead.id } }), 1); // registro financeiro mantido
  // Entregue com 89 dias (dentro dos 90) não é anonimizado.
  const recente = await criarLead({ deliveryState: 'DELIVERED', createdAt: dias(120), whatsapp: '11955554444' });
  await prisma.leadDelivery.create({ data: { leadId: recente.id, professionalId: 'p1', tipo: 'PAGO', estado: 'ENTREGUE', entregueEm: dias(89), paymentId: 'pay_fin2' } });
  await rodarRetencaoLgpd(prisma);
  assert.equal((await prisma.lead.findUnique({ where: { id: recente.id } })).dadosApagadosEm, null);
});

test('retenção roda no máximo uma vez por dia', async () => {
  await criarLead({ deliveryState: 'EXPIRED', createdAt: dias(31), consentAt: dias(31) });
  const primeira = await rodarRetencaoLgpdSeDevido(prisma);
  assert.equal(primeira.rodou, true);
  const segunda = await rodarRetencaoLgpdSeDevido(prisma);
  assert.equal(segunda.rodou, false);
  // Passados mais de 24 h desde a última execução, roda de novo.
  await prisma.systemState.update({ where: { key: RETENCAO_KEY }, data: { value: dias(2).toISOString() } });
  assert.equal((await rodarRetencaoLgpdSeDevido(prisma)).rodou, true);
});

test('pedido anonimizado nunca é repassado nem tem o telefone liberado', async () => {
  await criarProfissional({ cpf: CPF });
  const lead = await criarLead({ deliveryState: 'QUEUED', whatsapp: '11955556666' });
  const oferta = await ofertaPagaEmitida(lead, 'p1', 'pay_anon');
  // Anonimiza o lead (como faria a retenção) antes de o pagamento chegar.
  await prisma.lead.update({ where: { id: lead.id }, data: { whatsapp: 'anon-deadbeefdeadbeef', descricao: null, dadosApagadosEm: new Date() } });
  await asaas.POST(asaasAvulsa('ev-anon', { id: 'pay_anon', customer: 'cus_test', externalReference: oferta.id, value: 20 }));
  const d = await prisma.leadDelivery.findUnique({ where: { id: oferta.id } });
  assert.notEqual(d.estado, 'ENTREGUE');
  assert.equal(d.cobrancaEstado, 'REVIEW');
  assert.equal(await prisma.outboundMessage.count({ where: { kind: 'LEAD' } }), 0);
});

// ---------------------------------------------------------------------------
// 4) NFS-e (só o lado do código)
// ---------------------------------------------------------------------------
test('pagamento avulso confirmado cria 1 NotaFiscal PENDENTE_CONFIG e não duplica', async () => {
  await criarProfissional({ cpf: CPF });
  const lead = await criarLead({ deliveryState: 'QUEUED' });
  const oferta = await ofertaPagaEmitida(lead, 'p1', 'pay_nfse');
  const req1 = () => asaas.POST(asaasAvulsa('ev-nfse', { id: 'pay_nfse', customer: 'cus_test', externalReference: oferta.id, value: 20 }));
  await req1();
  await req1(); // webhook repetido (mesmo eventId): idempotente
  const notas = await prisma.notaFiscal.findMany();
  assert.equal(notas.length, 1);
  assert.equal(notas[0].origem, 'PAGAMENTO_AVULSO');
  assert.equal(notas[0].paymentId, 'pay_nfse');
  assert.equal(notas[0].valorCentavos, 2000);
  assert.equal(notas[0].estado, 'PENDENTE_CONFIG'); // sem config fiscal
  // Nunca guarda telefone/CPF.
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
});

test('operations lista notas pendentes sem dados sensíveis', async () => {
  await prisma.notaFiscal.create({ data: { origem: 'PAGAMENTO_AVULSO', paymentId: 'pay_list', valorCentavos: 2000, professionalId: 'p1', estado: 'PENDENTE_CONFIG' } });
  const g = await (await ops.GET(opsGet())).json();
  assert.equal(g.notasPendentes.length, 1);
  assert.equal(g.attentionRequired, true);
  assert.equal(g.safeguards.nfseAutomaticaEnabled, false);
  assert.equal(g.safeguards.nfseConfigurada, false);
});
