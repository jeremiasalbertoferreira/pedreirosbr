/* eslint-disable @typescript-eslint/no-require-imports -- Harness CJS instala transpiler antes de carregar as rotas TS. */
// Fase 3 — modelo novo (grátis por profissional, depois pago por cliente ou assinatura).
// Rede 100% simulada, no estilo de tests/safety.test.cjs. Banco descartável exclusivamente local.
const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const { createHmac } = require('node:crypto');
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
const meta = require('../src/app/api/whatsapp/webhook/route.ts');
const asaas = require('../src/app/api/asaas/webhook/route.ts');
const { distribuirLeadModeloNovo, expirarOfertasPagas, expirarEntregasVencidas } = require('../src/lib/modelo-novo.ts');
const { processarOutbox } = require('../src/lib/outbox.ts');
const { registrarEntrada } = require('../src/lib/contato-whatsapp.ts');

let calls;
let paymentSeq;
let mode;

beforeEach(async () => {
  await prisma.webhookReceipt.deleteMany();
  await prisma.outboundMessage.deleteMany();
  await prisma.messageDelivery.deleteMany();
  await prisma.contatoWhatsapp.deleteMany();
  await prisma.verificationRequest.deleteMany();
  await prisma.territorySeat.deleteMany();
  await prisma.leadDelivery.deleteMany();
  await prisma.lead.deleteMany();
  await prisma.billingPayment.deleteMany();
  await prisma.billingSubscription.deleteMany();
  await prisma.territory.deleteMany();
  await prisma.creditoMovimento.deleteMany(); await prisma.extraCompra.deleteMany(); await prisma.professional.deleteMany();
  await prisma.territory.create({ data: { slug: 'sao-paulo-sp', nome: 'São Paulo', tipo: 'cidade', uf: 'SP', assinaturaAtiva: true } });
  Object.assign(process.env, {
    WHATSAPP_APP_SECRET: 'test-app-secret', WHATSAPP_PHONE_NUMBER_ID: 'test-phone',
    WHATSAPP_VERIFY_TOKEN: 'test-verify', WHATSAPP_TOKEN: 'test-token',
    ASAAS_ENV: 'sandbox', ASAAS_API_KEY: 'test-key', ASAAS_BILLING_ENABLED: 'true',
    ASAAS_WEBHOOK_TOKEN: 'test-webhook-token', ASAAS_OVERDUE_POLICY: 'pause_cancel_after_7_days',
  });
  // Modelo novo: oferta de vaga por cidade AUSENTE; sem modelo fora-da-janela por padrão.
  delete process.env.OFERTA_VAGA_CIDADE_ENABLED;
  delete process.env.WHATSAPP_TEMPLATE_PEDIDO_DISPONIVEL;
  delete process.env.PEDIDOS_GRATIS_LIMITE;
  delete process.env.PRECO_POR_CLIENTE_CENTAVOS;
  delete process.env.ASSINATURA_VALOR_CENTAVOS;
  delete process.env.OWNER_ALERT_WHATSAPP;
  calls = []; paymentSeq = 0; mode = '';
  global.fetch = async (url, init) => {
    const u = new URL(url);
    calls.push({ path: u.pathname, method: init.method, body: init.body ? JSON.parse(init.body) : null });
    if (u.hostname === 'graph.facebook.com' && u.pathname.endsWith('/messages')) {
      if (mode === 'message-timeout') throw new Error('timeout depois de aceitar a mensagem');
      if (mode === 'message-4xx') return new Response(JSON.stringify({ error: { code: 131009 } }), { status: 400 });
      return json({ messages: [{ id: 'out-' + calls.length }] });
    }
    assert.equal(u.hostname, 'api-sandbox.asaas.com');
    if (u.pathname === '/v3/customers' && init.method === 'GET') return json({ data: [], hasMore: false });
    if (u.pathname === '/v3/customers' && init.method === 'POST') return json({ id: 'cus_test' });
    if (u.pathname === '/v3/payments' && init.method === 'POST') {
      paymentSeq++;
      return json({ id: 'pay_' + paymentSeq, invoiceUrl: 'https://sandbox.asaas.com/i/pay_' + paymentSeq });
    }
    if (/^\/v3\/payments\/[^/]+$/.test(u.pathname) && init.method === 'GET') {
      return json({ id: u.pathname.split('/').pop(), invoiceUrl: 'https://sandbox.asaas.com/i/' + u.pathname.split('/').pop() });
    }
    if (/^\/v3\/payments\/[^/]+$/.test(u.pathname) && init.method === 'DELETE') {
      return json({ deleted: true, id: u.pathname.split('/').pop() });
    }
    if (u.pathname === '/v3/subscriptions' && init.method === 'GET') return json({ data: [], hasMore: false });
    if (u.pathname === '/v3/subscriptions' && init.method === 'POST') return json({ id: 'sub_test' });
    if (u.pathname === '/v3/subscriptions/sub_test/payments') return json({ data: [{ invoiceUrl: 'https://sandbox.asaas.com/i/sub' }] });
    if (u.pathname === '/v3/subscriptions/sub_test' && init.method === 'DELETE') return json({ deleted: true, id: 'sub_test' });
    throw new Error('Rede não permitida no teste: ' + init.method + ' ' + u.pathname);
  };
});
after(async () => { await prisma.$disconnect(); });

function json(data) { return new Response(JSON.stringify(data), { status: 200 }); }
const CPF = '52998224725';

async function criarProfissional(extra = {}) {
  const id = extra.id || 'p1';
  return prisma.professional.create({ data: {
    id, nome: extra.nome || 'João Silva', whatsapp: extra.whatsapp || '11999990001',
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
// Esgota a cota de grátis do profissional (pré-condição para ASSINAR, por decisão do dono).
async function esgotarGratis(id = 'p1') {
  const limite = Number(process.env.PEDIDOS_GRATIS_LIMITE ?? '10');
  for (let i = 0; i < limite; i++) {
    const l = await criarLead();
    await prisma.leadDelivery.create({ data: { leadId: l.id, professionalId: id, tipo: 'GRATIS', estado: 'ENTREGUE', entregueEm: new Date() } });
  }
}
function sig(raw) { return 'sha256=' + createHmac('sha256', 'test-app-secret').update(raw).digest('hex'); }
function webhook(text, { id = 'wamid-' + Math.random().toString(36).slice(2), from = '5511999990001' } = {}) {
  const body = { object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: {
    metadata: { phone_number_id: 'test-phone' }, messages: [{ id, from, type: 'text', text: { body: text } }],
  } }] }] };
  const raw = JSON.stringify(body);
  return meta.POST(new NextRequest('http://localhost/api/whatsapp/webhook', { method: 'POST', body: raw,
    headers: { 'x-hub-signature-256': sig(raw), 'content-type': 'application/json' } }));
}
function asaasPost(event, id, overrides = {}, date = '2026-12-08 12:00:00') {
  const body = { id, event, dateCreated: date, payment: { id: 'pay_1', customer: 'cus_test', ...overrides } };
  return asaas.POST(new NextRequest('http://localhost/api/asaas/webhook', { method: 'POST',
    headers: { 'asaas-access-token': 'test-webhook-token' }, body: JSON.stringify(body) }));
}
const textos = () => calls.filter(c => c.path.endsWith('/messages') && c.body?.type === 'text').map(c => c.body.text.body);
const templates = () => calls.filter(c => c.path.endsWith('/messages') && c.body?.type === 'template').map(c => c.body.template);
const paymentPosts = () => calls.filter(c => c.path === '/v3/payments' && c.method === 'POST');
const subscriptionPosts = () => calls.filter(c => c.path === '/v3/subscriptions' && c.method === 'POST');
const entregasDoLead = (leadId) => prisma.leadDelivery.findMany({ where: { leadId } });
// Distribui e CONFIRMA o envio: grátis/assinatura entram ENVIANDO e só viram ENTREGUE quando a Meta
// aceita (processarOutbox). Usar quando o teste depende da cota confirmada.
async function entregar(leadId) { const r = await distribuirLeadModeloNovo(leadId); await processarOutbox(); return r; }

// ---------------------------------------------------------------------------

test('10 clientes grátis por profissional; o 11º vira oferta sem telefone; contador é por profissional', async () => {
  await criarProfissional({ cpf: CPF }); // p1, recebePedidos
  for (let i = 0; i < 10; i++) {
    const lead = await criarLead();
    const r = await entregar(lead.id); // distribui e confirma o envio (ENVIANDO → ENTREGUE)
    assert.equal(r.tipo, 'GRATIS', `entrega ${i + 1} deveria ser grátis`);
  }
  assert.equal(await prisma.leadDelivery.count({ where: { professionalId: 'p1', tipo: 'GRATIS', estado: 'ENTREGUE' } }), 10);
  // 11º pedido: grátis esgotados (confirmados) → oferta paga, sem telefone.
  const l11 = await criarLead();
  const r11 = await distribuirLeadModeloNovo(l11.id);
  assert.equal(r11.tipo, 'PAGO');
  const [oferta] = await entregasDoLead(l11.id);
  assert.equal(oferta.estado, 'OFERECIDO');
  // Nenhuma cobrança foi criada só por ofertar.
  assert.equal(paymentPosts().length, 0);
  // Segundo profissional da mesma cidade começa do zero.
  await criarProfissional({ id: 'p2', whatsapp: '11999990002', cpf: CPF });
  await prisma.professional.update({ where: { id: 'p1' }, data: { recebePedidos: false } }); // só p2 apto agora
  const lead = await criarLead();
  const r = await entregar(lead.id);
  assert.equal(r.tipo, 'GRATIS');
  assert.equal(r.professionalId, 'p2');
  assert.equal(await prisma.leadDelivery.count({ where: { professionalId: 'p2', tipo: 'GRATIS', estado: 'ENTREGUE' } }), 1);
});

test('ninguém é cobrado antes do limite; nenhuma cobrança sem QUERO ESTE; QUERO ESTE repetido não duplica', async () => {
  process.env.PEDIDOS_GRATIS_LIMITE = '1';
  await criarProfissional({ cpf: CPF });
  await entregar((await criarLead()).id); // 1º grátis
  const l2 = await criarLead();
  await distribuirLeadModeloNovo(l2.id); // 2º vira oferta paga
  await registrarEntrada(prisma, '5511999990001', new Date()); // janela aberta
  await processarOutbox();
  assert.equal(paymentPosts().length, 0); // só ofertar não cobra
  // QUERO ESTE duas vezes (ids diferentes): uma única cobrança.
  await webhook('QUERO ESTE', { id: 'q1' });
  await webhook('QUERO ESTE', { id: 'q2' });
  assert.equal(paymentPosts().length, 1);
  const [oferta] = await entregasDoLead(l2.id);
  assert.equal(oferta.estado, 'AGUARDANDO_PAGAMENTO');
  assert.equal(oferta.cobrancaEstado, 'EMITIDA');
  assert.ok(textos().some(t => t.includes('sandbox.asaas.com/i/')));
});

test('QUERO ESTE sem CPF pede o documento (sem cobrar); o CPF conclui a cobrança', async () => {
  process.env.PEDIDOS_GRATIS_LIMITE = '1';
  await criarProfissional({ cpf: null }); // sem CPF
  await entregar((await criarLead()).id);
  const l2 = await criarLead();
  await distribuirLeadModeloNovo(l2.id);
  await registrarEntrada(prisma, '5511999990001', new Date());
  await processarOutbox(); // a oferta precisa ser enviada antes de o profissional responder
  await webhook('QUERO ESTE', { id: 'q1' });
  assert.equal(paymentPosts().length, 0); // ainda não cobrou: falta CPF
  assert.ok(textos().some(t => t.includes('CPF ou CNPJ')));
  const [oferta] = await entregasDoLead(l2.id);
  assert.equal(oferta.cobrancaEstado, 'AGUARDANDO_CPF');
  await webhook(CPF, { id: 'cpf1' });
  assert.equal(paymentPosts().length, 1); // CPF válido → cobrança criada
  assert.equal((await prisma.professional.findUnique({ where: { id: 'p1' } })).cpf, CPF);
  assert.ok(textos().some(t => t.includes('sandbox.asaas.com/i/')));
});

test('pagamento confirmado entrega o telefone uma vez; evento repetido não reenvia', async () => {
  process.env.PEDIDOS_GRATIS_LIMITE = '1';
  await criarProfissional({ cpf: CPF });
  await entregar((await criarLead()).id);
  const l2 = await criarLead({ whatsapp: '11955559999' });
  await distribuirLeadModeloNovo(l2.id);
  await registrarEntrada(prisma, '5511999990001', new Date());
  await processarOutbox();
  await webhook('QUERO ESTE', { id: 'q1' });
  const [oferta] = await entregasDoLead(l2.id);
  const antes = textos().length;
  await asaasPost('PAYMENT_RECEIVED', 'pay-confirm-1', { id: oferta.paymentId, externalReference: oferta.id, value: 20 });
  await asaasPost('PAYMENT_RECEIVED', 'pay-confirm-1', { id: oferta.paymentId, externalReference: oferta.id, value: 20 }); // repetido
  await processarOutbox();
  assert.equal((await prisma.leadDelivery.findUnique({ where: { id: oferta.id } })).estado, 'ENTREGUE');
  const comTelefone = textos().slice(antes).filter(t => t.includes('11955559999'));
  assert.equal(comTelefone.length, 1); // telefone entregue exatamente uma vez
});

test('pagamento de oferta de pedido vencido não entrega e vai para revisão/estorno', async () => {
  process.env.PEDIDOS_GRATIS_LIMITE = '1';
  process.env.OWNER_ALERT_WHATSAPP = '11988887777';
  await criarProfissional({ cpf: CPF });
  await entregar((await criarLead()).id);
  const l2 = await criarLead({ whatsapp: '11955558888' });
  await distribuirLeadModeloNovo(l2.id);
  await registrarEntrada(prisma, '5511999990001', new Date());
  await processarOutbox();
  await webhook('QUERO ESTE', { id: 'q1' });
  const [oferta] = await entregasDoLead(l2.id);
  // O pedido vence antes do pagamento.
  await prisma.lead.update({ where: { id: l2.id }, data: { createdAt: new Date(Date.now() - 9 * 86400000) } });
  const antes = textos().length;
  await asaasPost('PAYMENT_RECEIVED', 'pay-expired', { id: oferta.paymentId, externalReference: oferta.id, value: 20 });
  await processarOutbox();
  const dep = await prisma.leadDelivery.findUnique({ where: { id: oferta.id } });
  assert.notEqual(dep.estado, 'ENTREGUE');
  assert.equal(dep.cobrancaEstado, 'REVIEW');
  assert.equal(textos().slice(antes).filter(t => t.includes('11955558888')).length, 0); // telefone NÃO entregue
  assert.ok(await prisma.outboundMessage.findFirst({ where: { key: { startsWith: 'alert:pagamento-revisao:' } } }));
});

test('assinante recebe sem cobrança por cliente; inadimplente volta à regra por cliente', async () => {
  process.env.PEDIDOS_GRATIS_LIMITE = '1';
  await criarProfissional({ status: 'assinante', cpf: CPF });
  // Assinante em dia exige registro financeiro com ciclo pago e não cancelado.
  await prisma.billingSubscription.create({ data: { professionalId: 'p1', territorySlug: 'sao-paulo-sp', environment: 'sandbox', state: 'READY', customerId: 'cus_test', subscriptionId: 'sub_p1', activePaymentId: 'pay_p1' } });
  // Ordem da fase 12: grátis → crédito → assinatura → pago. A assinatura só assume DEPOIS dos grátis
  // (na prática a assinatura só é liberada após esgotá-los), então a fixture esgota o grátis primeiro.
  await esgotarGratis();
  const r = await entregar((await criarLead()).id);
  assert.equal(r.tipo, 'ASSINATURA');
  assert.equal(paymentPosts().length, 0);
  assert.equal(subscriptionPosts().length, 0);
  // Inadimplente, com o grátis já usado: volta à oferta por cliente.
  await prisma.professional.update({ where: { id: 'p1' }, data: { status: 'inadimplente' } });
  await prisma.leadDelivery.create({ data: { leadId: (await criarLead({ whatsapp: '11955557777' })).id, professionalId: 'p1', tipo: 'GRATIS', estado: 'ENTREGUE', entregueEm: new Date() } });
  const r2 = await distribuirLeadModeloNovo((await criarLead({ whatsapp: '11955556666' })).id);
  assert.equal(r2.tipo, 'PAGO');
});

test('billing desligado: além do limite não recebe nem é cobrado; vai a outro apto com grátis', async () => {
  process.env.PEDIDOS_GRATIS_LIMITE = '1';
  process.env.ASAAS_BILLING_ENABLED = 'false';
  await criarProfissional({ cpf: CPF }); // p1
  await entregar((await criarLead()).id); // p1 usa seu grátis
  const l2 = await criarLead({ whatsapp: '11955555555' });
  const r2 = await distribuirLeadModeloNovo(l2.id);
  assert.equal(r2.distribuido, false);
  assert.equal(await prisma.leadDelivery.count({ where: { leadId: l2.id } }), 0);
  assert.equal((await prisma.lead.findUnique({ where: { id: l2.id } })).deliveryState, 'WAITING_PROFESSIONAL');
  assert.equal(paymentPosts().length, 0);
  // Outro apto com grátis recebe o mesmo pedido.
  await criarProfissional({ id: 'p2', whatsapp: '11999990002', cpf: CPF });
  const r3 = await distribuirLeadModeloNovo(l2.id);
  assert.equal(r3.tipo, 'GRATIS');
  assert.equal(r3.professionalId, 'p2');
});

test('um pedido nunca é entregue a dois profissionais; o índice parcial garante', async () => {
  await criarProfissional({ id: 'p1', whatsapp: '11999990001', cpf: CPF });
  await criarProfissional({ id: 'p2', whatsapp: '11999990002', cpf: CPF });
  const lead = await criarLead();
  const r1 = await distribuirLeadModeloNovo(lead.id);
  assert.equal(r1.distribuido, true);
  assert.equal(await prisma.leadDelivery.count({ where: { leadId: lead.id, estado: { in: ['ENVIANDO', 'OFERECIDO', 'AGUARDANDO_PAGAMENTO', 'ENTREGUE'] } } }), 1);
  // Já comprometido: nova tentativa não cria segunda entrega.
  const r2 = await distribuirLeadModeloNovo(lead.id);
  assert.equal(r2.distribuido, false);
  assert.equal(await prisma.leadDelivery.count({ where: { leadId: lead.id } }), 1);
  // O banco recusa uma segunda entrega ativa para o mesmo pedido.
  await assert.rejects(prisma.leadDelivery.create({ data: { leadId: lead.id, professionalId: 'p2', tipo: 'GRATIS', estado: 'ENTREGUE', entregueEm: new Date() } }));
});

test('pedido com mais de 7 dias nunca é oferecido', async () => {
  await criarProfissional({ cpf: CPF });
  const velho = await criarLead({ createdAt: new Date(Date.now() - 9 * 86400000) });
  const r = await distribuirLeadModeloNovo(velho.id);
  assert.equal(r.distribuido, false);
  assert.equal(r.motivo, 'fora_do_prazo');
  assert.equal(await prisma.leadDelivery.count({ where: { leadId: velho.id } }), 0);
});

test('fora da janela de 24h sem modelo pedido_disponivel: oferta não é enviada e fica pendente', async () => {
  process.env.PEDIDOS_GRATIS_LIMITE = '1';
  process.env.OWNER_ALERT_WHATSAPP = '11988887777';
  await criarProfissional({ cpf: CPF });
  await entregar((await criarLead()).id);
  await processarOutbox(); // envia a entrega grátis (janela fechada → template)
  const l2 = await criarLead();
  await distribuirLeadModeloNovo(l2.id); // oferta OFERECIDO
  const antes = calls.length; // a partir daqui só interessa a OFERTA
  // Janela fechada (sem registrarEntrada) e sem WHATSAPP_TEMPLATE_PEDIDO_DISPONIVEL.
  await processarOutbox();
  const [oferta] = await entregasDoLead(l2.id);
  const job = await prisma.outboundMessage.findUnique({ where: { key: `oferta:${oferta.id}` } });
  assert.equal(job.state, 'PENDING'); // não enviada, aguardando
  assert.equal(oferta.ofertaEnviadaEm, null);
  assert.equal(calls.slice(antes).filter(c => c.path.endsWith('/messages')).length, 0);
  assert.ok(await prisma.outboundMessage.findFirst({ where: { key: { startsWith: 'alert:oferta-sem-modelo:' } } }));
  // Com o modelo configurado, a oferta sai pelo template pedido_disponivel.
  process.env.WHATSAPP_TEMPLATE_PEDIDO_DISPONIVEL = 'pedido_disponivel';
  await prisma.outboundMessage.update({ where: { key: `oferta:${oferta.id}` }, data: { nextAttemptAt: new Date(Date.now() - 1000) } });
  await processarOutbox();
  assert.ok(templates().some(t => t.name === 'pedido_disponivel'));
  assert.equal((await prisma.outboundMessage.findUnique({ where: { key: `oferta:${oferta.id}` } })).state, 'SENT');
});

test('NAO QUERO recusa a oferta e o pedido segue ao próximo apto', async () => {
  process.env.PEDIDOS_GRATIS_LIMITE = '1';
  await criarProfissional({ cpf: CPF }); // p1
  await entregar((await criarLead()).id);
  const l2 = await criarLead({ whatsapp: '11955554444' });
  await distribuirLeadModeloNovo(l2.id);
  await registrarEntrada(prisma, '5511999990001', new Date());
  await processarOutbox(); // envia a oferta antes de o profissional responder
  await webhook('NAO QUERO', { id: 'n1' });
  const [oferta] = await entregasDoLead(l2.id);
  assert.equal(oferta.estado, 'RECUSADO');
  assert.equal((await prisma.lead.findUnique({ where: { id: l2.id } })).deliveryState, 'WAITING_PROFESSIONAL');
  assert.equal(paymentPosts().length, 0);
  // Outro apto com grátis recebe depois (p1 já não é oferecido de novo para este pedido).
  await criarProfissional({ id: 'p2', whatsapp: '11999990002', cpf: CPF });
  const r = await distribuirLeadModeloNovo(l2.id);
  assert.equal(r.professionalId, 'p2');
});

test('ASSINAR com clientes grátis restantes NÃO cobra: responde com N e não emite', async () => {
  process.env.PEDIDOS_GRATIS_LIMITE = '10';
  await criarProfissional({ cpf: CPF });
  await entregar((await criarLead()).id); // usou 1, restam 9
  await registrarEntrada(prisma, '5511999990001', new Date());
  await webhook('ASSINAR', { id: 'a1' });
  assert.equal(subscriptionPosts().length, 0); // nada cobrado enquanto há grátis
  assert.equal(await prisma.billingSubscription.count(), 0); // nem registro durável
  assert.ok(textos().some(t => t.includes('9 clientes grátis')));
});

test('ASSINAR cria assinatura mensal sem assento; pagamento torna assinante', async () => {
  process.env.PEDIDOS_GRATIS_LIMITE = '1';
  await criarProfissional({ cpf: CPF });
  await esgotarGratis(); // só depois dos grátis a assinatura fica disponível
  await registrarEntrada(prisma, '5511999990001', new Date());
  await webhook('ASSINAR', { id: 'a1' });
  assert.equal(subscriptionPosts().length, 0); // ASSINAR só mostra o valor e pede confirmação
  assert.ok(textos().some(t => t.includes('CONFIRMAR ASSINATURA')));
  await webhook('CONFIRMAR ASSINATURA', { id: 'c1' });
  assert.equal(subscriptionPosts().length, 1);
  assert.equal(await prisma.territorySeat.count(), 0); // sem vaga/assento
  const b = await prisma.billingSubscription.findFirst();
  assert.equal(b.state, 'READY');
  await asaas.POST(new NextRequest('http://localhost/api/asaas/webhook', { method: 'POST',
    headers: { 'asaas-access-token': 'test-webhook-token' },
    body: JSON.stringify({ id: 'sub-paid', event: 'PAYMENT_RECEIVED', dateCreated: '2026-12-08 12:00:00',
      payment: { id: 'pay_sub', subscription: 'sub_test', customer: 'cus_test', dueDate: '2026-12-08', externalReference: 'p1' } }) }));
  assert.equal((await prisma.professional.findUnique({ where: { id: 'p1' } })).status, 'assinante');
});

test('MEUS PEDIDOS resume grátis restantes e situação, sem prometer quantidade', async () => {
  process.env.PEDIDOS_GRATIS_LIMITE = '10';
  await criarProfissional({ cpf: CPF });
  await entregar((await criarLead()).id); // usa 1 grátis
  await registrarEntrada(prisma, '5511999990001', new Date());
  await webhook('MEUS PEDIDOS', { id: 'm1' });
  const t = textos().join('\n');
  assert.ok(t.includes('9 de 10'));
  assert.ok(t.includes('único profissional'));
});

test('oferta paga sem resposta em 24h é liberada e o pedido volta à fila (próximo apto)', async () => {
  process.env.PEDIDOS_GRATIS_LIMITE = '1';
  await criarProfissional({ cpf: CPF });
  await entregar((await criarLead()).id);
  const l2 = await criarLead();
  await distribuirLeadModeloNovo(l2.id);
  const [oferta] = await entregasDoLead(l2.id);
  // A oferta foi enviada há mais de 24 h sem resposta.
  await prisma.leadDelivery.update({ where: { id: oferta.id }, data: { ofertaEnviadaEm: new Date(Date.now() - 25 * 3600000) } });
  assert.equal(await expirarOfertasPagas(), 1);
  assert.equal((await prisma.leadDelivery.findUnique({ where: { id: oferta.id } })).estado, 'EXPIRADO');
  assert.equal((await prisma.lead.findUnique({ where: { id: l2.id } })).deliveryState, 'WAITING_PROFESSIONAL');
});

test('oferta de pedido que passou dos 7 dias é cancelada e o pedido expira', async () => {
  process.env.PEDIDOS_GRATIS_LIMITE = '1';
  await criarProfissional({ cpf: CPF });
  await entregar((await criarLead()).id);
  const l2 = await criarLead();
  await distribuirLeadModeloNovo(l2.id);
  const [oferta] = await entregasDoLead(l2.id);
  await prisma.lead.update({ where: { id: l2.id }, data: { createdAt: new Date(Date.now() - 9 * 86400000) } });
  assert.equal(await expirarEntregasVencidas(), 1);
  assert.equal((await prisma.leadDelivery.findUnique({ where: { id: oferta.id } })).estado, 'EXPIRADO');
  assert.equal((await prisma.lead.findUnique({ where: { id: l2.id } })).deliveryState, 'EXPIRED');
});

test('nenhum texto ao profissional contém "exclusiv" ou "vaga"', async () => {
  process.env.PEDIDOS_GRATIS_LIMITE = '1';
  process.env.WHATSAPP_TEMPLATE_PEDIDO_DISPONIVEL = 'pedido_disponivel';
  await criarProfissional({ cpf: CPF });
  await registrarEntrada(prisma, '5511999990001', new Date());
  // grátis
  await entregar((await criarLead()).id);
  await processarOutbox();
  // oferta + aceite + assinatura + comandos
  const l2 = await criarLead({ whatsapp: '11955553333' });
  await distribuirLeadModeloNovo(l2.id);
  await processarOutbox();
  await webhook('MEUS PEDIDOS', { id: 'm1' });
  await webhook('QUERO ESTE', { id: 'q1' });
  await webhook('NAO QUERO', { id: 'n1' });
  await webhook('ASSINAR', { id: 'a1' });
  const corpos = [
    ...textos(),
    ...templates().flatMap(t => (t.components || []).flatMap(c => (c.parameters || []).map(p => p.text))),
  ].join('\n').toLowerCase();
  assert.equal(corpos.includes('exclusiv'), false);
  assert.equal(corpos.includes('vaga'), false);
});

test('ASSINAR sem CPF pede o documento e o CPF conclui a assinatura (uma única emissão)', async () => {
  process.env.PEDIDOS_GRATIS_LIMITE = '1';
  await criarProfissional({ cpf: null });
  await esgotarGratis();
  await registrarEntrada(prisma, '5511999990001', new Date());
  await webhook('ASSINAR', { id: 'a1' }); // mostra o valor e pede CONFIRMAR ASSINATURA
  assert.ok(textos().some(t => t.includes('CONFIRMAR ASSINATURA')));
  await webhook('CONFIRMAR ASSINATURA', { id: 'c1' });
  assert.equal(subscriptionPosts().length, 0); // ainda não emitiu: falta CPF
  assert.ok(textos().some(t => t.includes('CPF ou CNPJ')));
  assert.equal((await prisma.billingSubscription.findFirst()).state, 'AGUARDANDO_CPF');
  await webhook(CPF, { id: 'cpf1' });
  assert.equal(subscriptionPosts().length, 1);
  assert.equal((await prisma.billingSubscription.findFirst()).state, 'READY');
  assert.equal((await prisma.professional.findUnique({ where: { id: 'p1' } })).cpf, CPF);
  assert.ok(textos().some(t => t.includes('sandbox.asaas.com/i/sub')));
});

test('dois CONFIRMAR ASSINATURA concorrentes emitem uma só assinatura', async () => {
  process.env.PEDIDOS_GRATIS_LIMITE = '1';
  await criarProfissional({ cpf: CPF });
  await esgotarGratis();
  await registrarEntrada(prisma, '5511999990001', new Date());
  await webhook('ASSINAR', { id: 'a1' }); // prepara a intenção
  await Promise.all([webhook('CONFIRMAR ASSINATURA', { id: 'c1' }), webhook('CONFIRMAR ASSINATURA', { id: 'c2' })]);
  assert.equal(subscriptionPosts().length, 1);
  assert.equal(await prisma.billingSubscription.count(), 1);
});

test('a oferta paga enviada não contém o telefone do cliente', async () => {
  process.env.PEDIDOS_GRATIS_LIMITE = '1';
  await criarProfissional({ cpf: CPF });
  await entregar((await criarLead()).id);
  await processarOutbox();
  const l2 = await criarLead({ whatsapp: '11955551212' });
  await distribuirLeadModeloNovo(l2.id);
  await registrarEntrada(prisma, '5511999990001', new Date());
  const antes = calls.length;
  await processarOutbox();
  const enviados = calls.slice(antes).filter(c => c.path.endsWith('/messages'));
  assert.equal(enviados.length, 1); // só a oferta
  assert.equal(JSON.stringify(enviados[0].body).includes('11955551212'), false);
});

test('dois pedidos concorrentes na última vaga grátis: só um grátis é reservado', async () => {
  process.env.PEDIDOS_GRATIS_LIMITE = '1';
  await criarProfissional({ cpf: CPF });
  const a = await criarLead({ whatsapp: '11955550001' });
  const b = await criarLead({ whatsapp: '11955550002' });
  await Promise.all([distribuirLeadModeloNovo(a.id), distribuirLeadModeloNovo(b.id)]);
  // Serializado por profissional (FOR UPDATE): exatamente UM grátis reservado — nunca dois. O outro
  // pedido NÃO vira pago enquanto o grátis não confirma (continua aguardando).
  assert.equal(await prisma.leadDelivery.count({ where: { professionalId: 'p1', tipo: 'GRATIS', estado: { in: ['ENVIANDO', 'ENTREGUE'] } } }), 1);
  assert.equal(await prisma.leadDelivery.count({ where: { professionalId: 'p1', tipo: 'PAGO' } }), 0);
  const emEspera = await prisma.lead.count({ where: { id: { in: [a.id, b.id] }, deliveryState: 'WAITING_PROFESSIONAL' } });
  assert.equal(emEspera, 1);
  // Confirmado o grátis, o segundo pedido pode então virar oferta paga.
  await processarOutbox();
  const pendente = await prisma.lead.findFirst({ where: { id: { in: [a.id, b.id] }, deliveryState: 'WAITING_PROFESSIONAL' } });
  const r = await distribuirLeadModeloNovo(pendente.id);
  assert.equal(r.tipo, 'PAGO');
});

test('oferta com Pix emitido não paga em 24h é cancelada no Asaas (DELETE) e o pedido volta à fila', async () => {
  process.env.PEDIDOS_GRATIS_LIMITE = '1';
  await criarProfissional({ cpf: CPF });
  await entregar((await criarLead()).id);
  const l2 = await criarLead();
  await distribuirLeadModeloNovo(l2.id);
  await registrarEntrada(prisma, '5511999990001', new Date());
  await processarOutbox();
  await webhook('QUERO ESTE', { id: 'q1' });
  const [oferta] = await entregasDoLead(l2.id);
  assert.ok(oferta.paymentId);
  await prisma.leadDelivery.update({ where: { id: oferta.id }, data: { ofertaEnviadaEm: new Date(Date.now() - 25 * 3600000) } });
  const del = calls.filter(c => c.method === 'DELETE').length;
  assert.equal(await expirarOfertasPagas(), 1);
  assert.equal(calls.filter(c => c.method === 'DELETE').length, del + 1);
  assert.equal((await prisma.leadDelivery.findUnique({ where: { id: oferta.id } })).estado, 'EXPIRADO');
  assert.equal((await prisma.lead.findUnique({ where: { id: l2.id } })).deliveryState, 'WAITING_PROFESSIONAL');
});

test('inadimplência pelo webhook volta à regra por cliente (oferta paga)', async () => {
  process.env.PEDIDOS_GRATIS_LIMITE = '1';
  await criarProfissional({ cpf: CPF });
  await entregar((await criarLead()).id); // esgota o único grátis
  await registrarEntrada(prisma, '5511999990001', new Date());
  await webhook('ASSINAR', { id: 'a1' });
  await webhook('CONFIRMAR ASSINATURA', { id: 'c1' }); // emite a recorrência
  const sub = (overrides, event, id) => asaas.POST(new NextRequest('http://localhost/api/asaas/webhook', { method: 'POST',
    headers: { 'asaas-access-token': 'test-webhook-token' },
    body: JSON.stringify({ id, event, dateCreated: '2026-12-08 12:00:00', payment: { id: 'pay_sub', subscription: 'sub_test', customer: 'cus_test', dueDate: '2026-12-08', externalReference: 'p1', ...overrides } }) }));
  await sub({}, 'PAYMENT_RECEIVED', 'paid1');
  assert.equal((await prisma.professional.findUnique({ where: { id: 'p1' } })).status, 'assinante');
  // Assinante recebe sem cobrança por cliente.
  assert.equal((await distribuirLeadModeloNovo((await criarLead()).id)).tipo, 'ASSINATURA');
  // Atraso do ciclo seguinte → inadimplente → volta à regra por cliente.
  await sub({ id: 'pay_oct', dueDate: '2027-01-08' }, 'PAYMENT_OVERDUE', 'ov1');
  assert.equal((await prisma.professional.findUnique({ where: { id: 'p1' } })).status, 'inadimplente');
  const r = await distribuirLeadModeloNovo((await criarLead({ whatsapp: '11955559090' })).id);
  assert.equal(r.tipo, 'PAGO');
});

// --- Rodada 4: cota confirmada, cancelamento de intenção, elegibilidade e webhook exato ---
function delivery(id, status = 'delivered') {
  return { object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: {
    metadata: { phone_number_id: 'test-phone' }, statuses: [{ id, status }],
  } }] }] };
}
const { registrarEntregas } = require('../src/lib/outbox.ts');

test('grátis ainda em andamento (não confirmado) NÃO libera a assinatura', async () => {
  process.env.PEDIDOS_GRATIS_LIMITE = '1';
  await criarProfissional({ cpf: CPF });
  await distribuirLeadModeloNovo((await criarLead()).id); // grátis fica ENVIANDO (não confirmado)
  await registrarEntrada(prisma, '5511999990001', new Date());
  await webhook('ASSINAR', { id: 'a1' });
  assert.equal(subscriptionPosts().length, 0);
  assert.equal(await prisma.billingSubscription.count(), 0);
  assert.ok(textos().some(t => t.includes('1 cliente grátis'))); // tratado como grátis em andamento
});

test('callback failed de uma entrega grátis devolve a cota e o pedido à fila', async () => {
  process.env.PEDIDOS_GRATIS_LIMITE = '1';
  await criarProfissional({ cpf: CPF });
  const lead = await criarLead();
  await distribuirLeadModeloNovo(lead.id);
  await processarOutbox(); // envio aceito → ENVIANDO vira ENTREGUE
  const [entrega] = await entregasDoLead(lead.id);
  assert.equal(entrega.estado, 'ENTREGUE');
  const job = await prisma.outboundMessage.findUnique({ where: { key: `lead:${entrega.id}` } });
  await registrarEntregas(delivery(job.messageId, 'failed')); // a Meta falhou a entrega
  assert.equal((await prisma.leadDelivery.findUnique({ where: { id: entrega.id } })).estado, 'CANCELADO');
  assert.equal((await prisma.lead.findUnique({ where: { id: lead.id } })).deliveryState, 'WAITING_PROFESSIONAL');
  assert.equal(await prisma.leadDelivery.count({ where: { professionalId: 'p1', tipo: 'GRATIS', estado: 'ENTREGUE' } }), 0);
});

test('timeout da Meta numa entrega grátis NÃO redistribui (fica em revisão, não consome a cota ainda)', async () => {
  process.env.PEDIDOS_GRATIS_LIMITE = '1';
  await criarProfissional({ cpf: CPF });
  const lead = await criarLead();
  await distribuirLeadModeloNovo(lead.id);
  const [entrega] = await entregasDoLead(lead.id);
  mode = 'message-timeout';
  await processarOutbox();
  const dep = await prisma.leadDelivery.findUnique({ where: { id: entrega.id } });
  assert.equal(dep.estado, 'ENVIANDO'); // não cancela (envio ambíguo)
  assert.equal((await prisma.lead.findUnique({ where: { id: lead.id } })).deliveryState, 'QUEUED'); // não reexpõe
  assert.equal((await prisma.outboundMessage.findUnique({ where: { key: `lead:${entrega.id}` } })).state, 'REVIEW');
});

test('CANCELAR ASSINATURA durante AGUARDANDO_CPF encerra a intenção; o CPF depois não emite', async () => {
  process.env.PEDIDOS_GRATIS_LIMITE = '1';
  await criarProfissional({ cpf: null });
  await esgotarGratis();
  await registrarEntrada(prisma, '5511999990001', new Date());
  await webhook('ASSINAR', { id: 'a1' });
  await webhook('CONFIRMAR ASSINATURA', { id: 'c1' }); // sem CPF → AGUARDANDO_CPF
  assert.equal((await prisma.billingSubscription.findFirst()).state, 'AGUARDANDO_CPF');
  await webhook('CANCELAR ASSINATURA', { id: 'x1' });
  assert.equal(await prisma.billingSubscription.count(), 0); // intenção encerrada
  await webhook(CPF, { id: 'cpf1' }); // CPF chega depois
  assert.equal(subscriptionPosts().length, 0); // não emite nada
  assert.equal(await prisma.billingSubscription.count(), 0);
});

test('cancelamento registrado durante EMITINDO é honrado ao concluir (DELETE da recorrência)', async () => {
  process.env.PEDIDOS_GRATIS_LIMITE = '1';
  await criarProfissional({ cpf: CPF });
  await esgotarGratis();
  await registrarEntrada(prisma, '5511999990001', new Date());
  await webhook('ASSINAR', { id: 'a1' }); // marcador AGUARDANDO_CONFIRMACAO
  // Simula pedido de cancelamento registrado enquanto a emissão ainda não concluiu.
  await prisma.billingSubscription.update({ where: { professionalId: 'p1' }, data: { cancellationRequestedAt: new Date() } });
  await webhook('CONFIRMAR ASSINATURA', { id: 'c1' }); // emite e, ao concluir, honra o cancelamento
  assert.equal(subscriptionPosts().length, 1);
  assert.equal(calls.filter(c => c.method === 'DELETE' && c.path.includes('/subscriptions/')).length, 1);
  assert.equal((await prisma.billingSubscription.findFirst()).state, 'CANCELLED');
});

test('pagamento pago entregue a profissional que ficou inelegível vai a revisão (não entrega)', async () => {
  process.env.PEDIDOS_GRATIS_LIMITE = '1';
  process.env.OWNER_ALERT_WHATSAPP = '11988887777';
  await criarProfissional({ cpf: CPF });
  await entregar((await criarLead()).id);
  const l2 = await criarLead({ whatsapp: '11955552020' });
  await distribuirLeadModeloNovo(l2.id);
  await registrarEntrada(prisma, '5511999990001', new Date());
  await processarOutbox();
  await webhook('QUERO ESTE', { id: 'q1' });
  const [oferta] = await entregasDoLead(l2.id);
  await prisma.professional.update({ where: { id: 'p1' }, data: { status: 'bloqueado' } }); // bloqueado após a cobrança
  const antes = textos().length;
  await asaasPost('PAYMENT_RECEIVED', 'pay-blocked', { id: oferta.paymentId, externalReference: oferta.id, value: 20 });
  await processarOutbox();
  assert.equal((await prisma.leadDelivery.findUnique({ where: { id: oferta.id } })).estado, 'AGUARDANDO_PAGAMENTO');
  assert.equal((await prisma.leadDelivery.findUnique({ where: { id: oferta.id } })).cobrancaEstado, 'REVIEW');
  assert.equal(textos().slice(antes).filter(t => t.includes('11955552020')).length, 0);
  assert.ok(await prisma.outboundMessage.findFirst({ where: { key: { startsWith: 'alert:pagamento-revisao:' } } }));
});

test('webhook avulso com valor divergente não entrega: registra para conciliação', async () => {
  process.env.PEDIDOS_GRATIS_LIMITE = '1';
  process.env.OWNER_ALERT_WHATSAPP = '11988887777';
  await criarProfissional({ cpf: CPF });
  await entregar((await criarLead()).id);
  const l2 = await criarLead({ whatsapp: '11955553030' });
  await distribuirLeadModeloNovo(l2.id);
  await registrarEntrada(prisma, '5511999990001', new Date());
  await processarOutbox();
  await webhook('QUERO ESTE', { id: 'q1' });
  const [oferta] = await entregasDoLead(l2.id);
  const antes = textos().length;
  // valor divergente (R$ 99 != R$ 20 persistidos).
  await asaasPost('PAYMENT_RECEIVED', 'pay-divergente', { id: oferta.paymentId, externalReference: oferta.id, value: 99 });
  await processarOutbox();
  assert.notEqual((await prisma.leadDelivery.findUnique({ where: { id: oferta.id } })).estado, 'ENTREGUE');
  assert.equal(textos().slice(antes).filter(t => t.includes('11955553030')).length, 0);
  assert.ok(await prisma.outboundMessage.findFirst({ where: { key: { startsWith: 'alert:pagamento-revisao:' } } }));
});

test('webhook avulso sem valor ou com externalReference diferente não entrega (vínculo estrito)', async () => {
  process.env.PEDIDOS_GRATIS_LIMITE = '1';
  process.env.OWNER_ALERT_WHATSAPP = '11988887777';
  await criarProfissional({ cpf: CPF });
  await entregar((await criarLead()).id);
  const l2 = await criarLead({ whatsapp: '11955554040' });
  await distribuirLeadModeloNovo(l2.id);
  await registrarEntrada(prisma, '5511999990001', new Date());
  await processarOutbox();
  await webhook('QUERO ESTE', { id: 'q1' });
  const [oferta] = await entregasDoLead(l2.id);
  assert.equal(oferta.cobrancaEstado, 'EMITIDA');
  const antes = textos().length;
  await asaasPost('PAYMENT_RECEIVED', 'pay-sem-valor', { id: oferta.paymentId, externalReference: oferta.id });
  await asaasPost('PAYMENT_RECEIVED', 'pay-ref-errada', { id: oferta.paymentId, externalReference: 'outra-coisa', value: 20 });
  await processarOutbox();
  assert.notEqual((await prisma.leadDelivery.findUnique({ where: { id: oferta.id } })).estado, 'ENTREGUE');
  assert.equal(textos().slice(antes).filter(t => t.includes('11955554040')).length, 0);
});

test('cota grátis que volta depois da oferta: QUERO ESTE não cobra e CONFIRMAR ASSINATURA não emite', async () => {
  process.env.PEDIDOS_GRATIS_LIMITE = '1';
  await criarProfissional({ cpf: CPF });
  const l1 = await criarLead();
  await entregar(l1.id);
  const l2 = await criarLead();
  await distribuirLeadModeloNovo(l2.id);
  await registrarEntrada(prisma, '5511999990001', new Date());
  await processarOutbox();
  await webhook('ASSINAR', { id: 'a1' });
  // A entrega grátis falha depois (callback failed): a cota volta.
  await prisma.leadDelivery.updateMany({ where: { leadId: l1.id }, data: { estado: 'CANCELADO' } });
  await webhook('QUERO ESTE', { id: 'q1' });
  await webhook('CONFIRMAR ASSINATURA', { id: 'c1' });
  assert.equal(paymentPosts().length, 0);
  assert.equal(subscriptionPosts().length, 0);
  assert.ok(textos().some(t => t.includes('nada foi cobrado')));
});
