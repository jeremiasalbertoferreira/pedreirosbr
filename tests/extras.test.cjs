/* eslint-disable @typescript-eslint/no-require-imports -- Harness CJS instala transpiler antes de carregar as rotas TS. */
// Fase 19 — preço por tamanho da obra + extras pagos do profissional (destaque, prioridade, selo).
// Rede 100% simulada (Asaas/Meta), no estilo de tests/modelo-novo.test.cjs. Banco descartável local.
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
const { distribuirLeadModeloNovo } = require('../src/lib/modelo-novo.ts');
const { processarOutbox } = require('../src/lib/outbox.ts');
const { registrarEntrada } = require('../src/lib/contato-whatsapp.ts');
const { expirarExtras, aprovarSelo, recusarSelo, destaquesAtivosDaCidade } = require('../src/lib/extras.ts');
const { listarPerfisPublicadosDaCidade, buscarPerfilPublico } = require('../src/lib/perfil-publico/dados.ts');
const proposta = require('../src/lib/proposta.ts');
const exp = require('../src/lib/experimentos.ts');

let calls, paymentSeq, msgSeq;
beforeEach(async () => {
  await prisma.webhookReceipt.deleteMany();
  await prisma.outboundMessage.deleteMany();
  await prisma.messageDelivery.deleteMany();
  await prisma.contatoWhatsapp.deleteMany();
  await prisma.verificationRequest.deleteMany();
  await prisma.evento.deleteMany();
  await prisma.extraCompra.deleteMany();
  await prisma.leadDelivery.deleteMany();
  await prisma.lead.deleteMany();
  await prisma.billingPayment.deleteMany();
  await prisma.billingSubscription.deleteMany();
  await prisma.experimento.deleteMany();
  await prisma.territory.deleteMany();
  await prisma.professional.deleteMany();
  await prisma.territory.create({ data: { slug: 'sao-paulo-sp', nome: 'São Paulo', tipo: 'cidade', uf: 'SP', assinaturaAtiva: true } });
  Object.assign(process.env, {
    WHATSAPP_APP_SECRET: 'test-app-secret', WHATSAPP_PHONE_NUMBER_ID: 'test-phone',
    WHATSAPP_VERIFY_TOKEN: 'test-verify', WHATSAPP_TOKEN: 'test-token',
    ASAAS_ENV: 'sandbox', ASAAS_API_KEY: 'test-key', ASAAS_BILLING_ENABLED: 'true',
    ASAAS_WEBHOOK_TOKEN: 'test-webhook-token', PERFIL_PUBLICO_ENABLED: 'true',
  });
  for (const k of ['OFERTA_VAGA_CIDADE_ENABLED', 'WHATSAPP_TEMPLATE_PEDIDO_DISPONIVEL', 'PEDIDOS_GRATIS_LIMITE',
    'PRECO_POR_CLIENTE_CENTAVOS', 'PRECO_PORTE_PEQUENO_CENTAVOS', 'PRECO_PORTE_MEDIO_CENTAVOS',
    'PRECO_PORTE_GRANDE_CENTAVOS', 'PRECO_POR_PORTE', 'EXTRAS_PROFISSIONAL', 'EXTRA_DESTAQUE_CENTAVOS',
    'EXTRA_PRIORIDADE_CENTAVOS', 'EXTRA_SELO_CENTAVOS', 'EXTRA_DURACAO_DIAS', 'EXTRA_DESTAQUE_MAX_CIDADE',
    'OWNER_ALERT_WHATSAPP', 'COBRANCA_DISJUNTOR_PAUSADA']) delete process.env[k];
  calls = []; paymentSeq = 0; msgSeq = 0;
  global.fetch = async (url, init) => {
    const u = new URL(url);
    calls.push({ path: u.pathname, method: init.method, body: init.body ? JSON.parse(init.body) : null });
    if (u.hostname === 'graph.facebook.com' && u.pathname.endsWith('/messages')) return json({ messages: [{ id: 'out-' + (++msgSeq) }] });
    assert.equal(u.hostname, 'api-sandbox.asaas.com');
    if (u.pathname === '/v3/customers' && init.method === 'GET') return json({ data: [], hasMore: false });
    if (u.pathname === '/v3/customers' && init.method === 'POST') return json({ id: 'cus_test' });
    if (u.pathname === '/v3/payments' && init.method === 'POST') { paymentSeq++; return json({ id: 'pay_' + paymentSeq, invoiceUrl: 'https://sandbox.asaas.com/i/pay_' + paymentSeq }); }
    if (/^\/v3\/payments\/[^/]+$/.test(u.pathname) && init.method === 'GET') return json({ id: u.pathname.split('/').pop(), invoiceUrl: 'https://sandbox.asaas.com/i/x' });
    if (/^\/v3\/payments\/[^/]+$/.test(u.pathname) && init.method === 'DELETE') return json({ deleted: true, id: u.pathname.split('/').pop() });
    throw new Error('Rede não permitida no teste: ' + init.method + ' ' + u.pathname);
  };
});
after(async () => { await prisma.$disconnect(); });

function json(data) { return new Response(JSON.stringify(data), { status: 200 }); }
const CPF = '52998224725';
const textos = () => calls.filter(c => c.path.endsWith('/messages') && c.body?.type === 'text').map(c => c.body.text.body);
const paymentPosts = () => calls.filter(c => c.path === '/v3/payments' && c.method === 'POST');

async function criarProfissional(extra = {}) {
  const id = extra.id || 'p1';
  return prisma.professional.create({ data: {
    id, nome: extra.nome || 'João Silva', whatsapp: extra.whatsapp || '11999990001',
    territorySlug: extra.territorySlug || 'sao-paulo-sp', status: extra.status || 'capturado', verifiedAt: new Date(),
    recebePedidos: extra.recebePedidos !== undefined ? extra.recebePedidos : true,
    cpf: extra.cpf !== undefined ? extra.cpf : CPF,
    ...(extra.createdAt ? { createdAt: extra.createdAt } : {}),
    ...(extra.publicado ? { perfilPublicoOptIn: true, perfilPublicoOptInEm: new Date(), slug: extra.slug || ('joao-' + id), perfilBio: 'Faço reboco e alvenaria há 15 anos.' } : {}),
  } });
}
let leadSeq = 0;
function criarLead(extra = {}) {
  leadSeq++;
  return prisma.lead.create({ data: {
    whatsapp: extra.whatsapp || ('1195555' + String(1000 + leadSeq)), territorySlug: extra.territorySlug || 'sao-paulo-sp',
    servico: 'reboco', origem: 'calculadora', verifiedAt: new Date(), consentAt: new Date(),
    deliveryState: 'WAITING_PROFESSIONAL', resultado: extra.resultado || { summary: 'Reboco de parede' },
    ...(extra.preferredProfessionalId ? { preferredProfessionalId: extra.preferredProfessionalId } : {}),
    ...(extra.origem ? { origem: extra.origem } : {}),
  } });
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
function asaasExtra(event, id, overrides = {}, date = '2026-12-16 12:00:00') {
  const body = { id, event, dateCreated: date, payment: { id: 'pay_1', customer: 'cus_test', ...overrides } };
  return asaas.POST(new NextRequest('http://localhost/api/asaas/webhook', { method: 'POST',
    headers: { 'asaas-access-token': 'test-webhook-token' }, body: JSON.stringify(body) }));
}
/** Emite um extra: cria a intenção (comando), confirma (SIM) e devolve a ExtraCompra emitida. */
async function emitirExtra(tipo, from = '5511999990001') {
  await webhook(tipo, { from });
  await webhook('SIM', { from });
  return prisma.extraCompra.findFirst({ where: { tipo, estado: 'AGUARDANDO_PAGAMENTO' }, orderBy: { createdAt: 'desc' } });
}

// ===========================================================================
// 1. Preço por tamanho da obra
// ===========================================================================

test('preço por porte: pequeno 20, médio 35, grande 50; piso e teto de segurança', async () => {
  const p = proposta.precosPorPorte({});
  assert.equal(p.pequeno, 2000);
  assert.equal(p.medio, 3500);
  assert.equal(p.grande, 5000);
  // Teto de R$ 200: um valor de env acima disso cai no padrão.
  assert.equal(proposta.precosPorPorte({ PRECO_PORTE_GRANDE_CENTAVOS: '25000' }).grande, 5000);
  // Piso = PRECO_POR_CLIENTE_CENTAVOS: nenhum porte abaixo dele.
  const comPiso = proposta.precosPorPorte({ PRECO_POR_CLIENTE_CENTAVOS: '3000', PRECO_PORTE_PEQUENO_CENTAVOS: '1000' });
  assert.equal(comPiso.pequeno, 3000);
});

test('precoDoContato por porte (PRECO_POR_PORTE on, padrão): 20/35/50 conforme o pedido', async () => {
  const peq = await exp.precoDoContato(prisma, { id: 'a', resultado: { valorMaxCentavos: 100000 } }, 'p');
  const med = await exp.precoDoContato(prisma, { id: 'b', resultado: { valorMaxCentavos: 200000 } }, 'p');
  const gra = await exp.precoDoContato(prisma, { id: 'c', resultado: { valorMaxCentavos: 900000 } }, 'p');
  assert.equal(peq.valorCentavos, 2000);
  assert.equal(med.valorCentavos, 3500);
  assert.equal(gra.valorCentavos, 5000);
});

test('PRECO_POR_PORTE=off é idêntico a hoje (preço fixo), e o experimento desligado não expõe', async () => {
  process.env.PRECO_POR_PORTE = 'off';
  const pc = await exp.precoDoContato(prisma, { id: 'x', resultado: { valorMaxCentavos: 900000 } }, 'p');
  assert.equal(pc.valorCentavos, 2000); // porte grande, mas sem preço por porte → fixo de hoje
  assert.equal(pc.atribuicao.ligado, false);
});

test('PRECO_POR_PORTE=on: o experimento preco_por_porte fica SEM EFEITO (sem exposição) e o preço vem do porte', async () => {
  process.env.PEDIDOS_GRATIS_LIMITE = '1';
  await prisma.experimento.create({ data: { chave: 'preco_por_porte', ligado: true, percentualHoldout: 0 } });
  await criarProfissional();
  const g = await criarLead(); // esgota o grátis
  await prisma.leadDelivery.create({ data: { leadId: g.id, professionalId: 'p1', tipo: 'GRATIS', estado: 'ENTREGUE', entregueEm: new Date() } });
  await registrarEntrada(prisma, '5511999990001', new Date());
  const l = await criarLead({ resultado: { summary: 'grande', valorMaxCentavos: 900000 } });
  const r = await distribuirLeadModeloNovo(l.id);
  assert.equal(r.tipo, 'PAGO');
  const d = await prisma.leadDelivery.findFirst({ where: { leadId: l.id } });
  assert.equal(d.valorCentavos, 5000); // preço pelo porte, mesmo com o experimento ligado
  await processarOutbox();
  assert.equal(await prisma.evento.count({ where: { tipo: 'experimento_exposicao' } }), 0); // sem efeito ⇒ sem exposição
});

test('oferta já emitida não é repreçada: muda o env, mas o valor persistido na entrega não muda', async () => {
  process.env.PEDIDOS_GRATIS_LIMITE = '1';
  await criarProfissional();
  const g = await criarLead();
  await prisma.leadDelivery.create({ data: { leadId: g.id, professionalId: 'p1', tipo: 'GRATIS', estado: 'ENTREGUE', entregueEm: new Date() } });
  const l = await criarLead({ resultado: { summary: 'médio', valorMaxCentavos: 200000 } });
  await distribuirLeadModeloNovo(l.id);
  const d1 = await prisma.leadDelivery.findFirst({ where: { leadId: l.id } });
  assert.equal(d1.valorCentavos, 3500);
  process.env.PRECO_PORTE_MEDIO_CENTAVOS = '9000'; // repreçar o ambiente não altera a oferta já emitida
  const d2 = await prisma.leadDelivery.findFirst({ where: { leadId: l.id } });
  assert.equal(d2.valorCentavos, 3500);
});

test('textos: com porte ligado, nada de "R$ 20 por cliente" fixo; aparece "de R$ 20 a R$ 50"', async () => {
  // Cobrança ativa no ambiente de teste (billing + asaas) → estado "ativa".
  assert.match(proposta.fraseCobrancaCurta(), /de R\$ 20 a R\$ 50/);
  assert.doesNotMatch(proposta.fraseCobrancaCurta(), /R\$ 20 por cliente/);
  assert.match(proposta.descricaoPropostaPedreiro(), /de R\$ 20 a R\$ 50/);
  // Desligado: volta ao texto fixo de hoje.
  process.env.PRECO_POR_PORTE = 'off';
  assert.match(proposta.fraseCobrancaCurta(), /R\$ 20 por cliente/);
});

test('grátis segue inalterado: grátis entrega qualquer porte, sem cobrança', async () => {
  process.env.PEDIDOS_GRATIS_LIMITE = '1';
  await criarProfissional();
  await registrarEntrada(prisma, '5511999990001', new Date());
  const l = await criarLead({ resultado: { summary: 'grande', valorMaxCentavos: 900000 } });
  const r = await distribuirLeadModeloNovo(l.id);
  assert.equal(r.tipo, 'GRATIS'); // grátis entrega qualquer porte, sem cobrança
  assert.equal(paymentPosts().length, 0);
});

test('assinatura segue inalterada: assinante em dia recebe porte grande sem cobrança por cliente', async () => {
  process.env.PEDIDOS_GRATIS_LIMITE = '1';
  await criarProfissional({ status: 'assinante' });
  await prisma.billingSubscription.create({ data: { professionalId: 'p1', territorySlug: 'sao-paulo-sp', environment: 'sandbox', state: 'READY', customerId: 'cus_test', subscriptionId: 'sub_test', activePaymentId: 'pay_sub' } });
  const g = await criarLead();
  await prisma.leadDelivery.create({ data: { leadId: g.id, professionalId: 'p1', tipo: 'GRATIS', estado: 'ENTREGUE', entregueEm: new Date() } }); // esgota o grátis
  await registrarEntrada(prisma, '5511999990001', new Date());
  const l = await criarLead({ resultado: { summary: 'grande', valorMaxCentavos: 900000 } });
  const r = await distribuirLeadModeloNovo(l.id);
  assert.equal(r.tipo, 'ASSINATURA');
  assert.equal(paymentPosts().length, 0);
  const d = await prisma.leadDelivery.findFirst({ where: { leadId: l.id } });
  assert.equal(d.valorCentavos, null); // assinatura não cobra por contato, independentemente do porte
});

test('oferta paga por porte: o QUERO ESTE cobra EXATAMENTE o valor persistido (porte), não o env do momento', async () => {
  process.env.PEDIDOS_GRATIS_LIMITE = '1';
  await criarProfissional();
  const g = await criarLead();
  await prisma.leadDelivery.create({ data: { leadId: g.id, professionalId: 'p1', tipo: 'GRATIS', estado: 'ENTREGUE', entregueEm: new Date() } });
  await registrarEntrada(prisma, '5511999990001', new Date());
  const l = await criarLead({ resultado: { summary: 'médio', valorMaxCentavos: 200000 } });
  await distribuirLeadModeloNovo(l.id); // porte médio → R$ 35 persistido
  await processarOutbox();
  process.env.PRECO_PORTE_MEDIO_CENTAVOS = '9000'; // mudar o env não pode mudar o que será cobrado
  await webhook('QUERO ESTE', { id: 'q1' });
  const post = paymentPosts()[0];
  assert.ok(post, 'esperava a emissão do Pix');
  assert.equal(post.body.value, 35); // valor persistido (R$ 35), não o novo env
});

test('PRECO_POR_PORTE=off com experimento ligado: preço por porte (comportamento de hoje), textos fixos', async () => {
  process.env.PRECO_POR_PORTE = 'off';
  await prisma.experimento.create({ data: { chave: 'preco_por_porte', ligado: true, percentualHoldout: 0 } });
  const gra = await exp.precoDoContato(prisma, { id: 'z', resultado: { valorMaxCentavos: 900000 } }, 'p');
  assert.equal(gra.valorCentavos, 5000); // experimento reativado com off → preço por porte
  assert.match(proposta.fraseCobrancaCurta(), /R\$ 20 por cliente/); // texto volta ao fixo com off
});

// ===========================================================================
// 2. Aviso de novidade (uma vez por profissional cadastrado antes da mudança)
// ===========================================================================

test('aviso de novidade sai UMA vez a quem foi cadastrado antes da mudança; nunca a quem entrou depois', async () => {
  process.env.PEDIDOS_GRATIS_LIMITE = '1';
  await criarProfissional({ createdAt: new Date('2026-12-01T00:00:00-03:00') });
  const g = await criarLead();
  await prisma.leadDelivery.create({ data: { leadId: g.id, professionalId: 'p1', tipo: 'GRATIS', estado: 'ENTREGUE', entregueEm: new Date() } });
  await registrarEntrada(prisma, '5511999990001', new Date());
  // 1ª oferta paga: traz a novidade.
  await distribuirLeadModeloNovo((await criarLead()).id);
  await processarOutbox();
  assert.ok(textos().some(t => /Novidade: desde 15\/12\/2026/.test(t)), 'esperava a linha de novidade na 1ª oferta');
  assert.ok((await prisma.professional.findUnique({ where: { id: 'p1' } })).avisoPrecoPorteEm);
  // 2ª oferta paga: não repete.
  calls = [];
  const l2 = await criarLead();
  await distribuirLeadModeloNovo(l2.id);
  await processarOutbox();
  assert.ok(!textos().some(t => /Novidade: desde/.test(t)), 'novidade não deve repetir');

  // Profissional cadastrado DEPOIS da mudança nunca recebe a novidade.
  await criarProfissional({ id: 'p2', whatsapp: '11999990002', createdAt: new Date('2026-12-20T00:00:00-03:00') });
  const g2 = await criarLead({ whatsapp: '11955550002' });
  await prisma.leadDelivery.create({ data: { leadId: g2.id, professionalId: 'p2', tipo: 'GRATIS', estado: 'ENTREGUE', entregueEm: new Date() } });
  await registrarEntrada(prisma, '5511999990002', new Date());
  calls = [];
  await distribuirLeadModeloNovo((await criarLead({ whatsapp: '11955550003' })).id);
  await processarOutbox();
  assert.ok(!textos().some(t => /Novidade: desde/.test(t)), 'quem entrou depois não recebe a novidade');
});

// ===========================================================================
// 3. Extras: oferta/emissão só com cobrança ativa, idempotência, webhook estrito
// ===========================================================================

test('EXTRAS só com cobrança ativa e sem disjuntor', async () => {
  await criarProfissional();
  process.env.ASAAS_BILLING_ENABLED = 'false';
  await webhook('EXTRAS');
  assert.ok(textos().some(t => /ainda não estão disponíveis/.test(t)));
  calls = [];
  await webhook('DESTAQUE');
  assert.ok(textos().some(t => /não está disponível/.test(t)));
  assert.equal(await prisma.extraCompra.count(), 0); // billing off: não cria intenção

  process.env.ASAAS_BILLING_ENABLED = 'true';
  process.env.COBRANCA_DISJUNTOR_PAUSADA = 'true';
  calls = [];
  await webhook('PRIORIDADE');
  assert.ok(textos().some(t => /não está disponível/.test(t)));
  assert.equal(await prisma.extraCompra.count(), 0); // disjuntor pausado: não cria
});

test('idempotência: DESTAQUE repetido não cria segunda intenção pendente; SIM emite uma cobrança', async () => {
  await criarProfissional({ publicado: true });
  await webhook('DESTAQUE');
  await webhook('DESTAQUE'); // repetido: reusa a intenção (ainda aguardando confirmação)
  assert.equal(await prisma.extraCompra.count({ where: { professionalId: 'p1', tipo: 'DESTAQUE', estado: 'AGUARDANDO_CONFIRMACAO' } }), 1);
  assert.equal(paymentPosts().length, 0); // nada cobrado antes do SIM
  await webhook('SIM');
  assert.equal(paymentPosts().length, 1);
  const e = await prisma.extraCompra.findFirst({ where: { tipo: 'DESTAQUE' } });
  assert.equal(e.estado, 'AGUARDANDO_PAGAMENTO');
  assert.ok(textos().some(t => t.includes('sandbox.asaas.com/i/')));
});

test('nada é cobrado sem o SIM: CPF enviado sem confirmar não emite Pix', async () => {
  await criarProfissional({ publicado: true, cpf: null });
  await webhook('DESTAQUE'); // intenção, aguardando SIM
  await webhook(CPF, { }); // CPF sem SIM antes: não deve emitir
  assert.equal(paymentPosts().length, 0);
  assert.equal((await prisma.extraCompra.findFirst({ where: { tipo: 'DESTAQUE' } })).estado, 'AGUARDANDO_CONFIRMACAO');
  // Agora confirma e manda o CPF: aí sim emite.
  await webhook('SIM');
  assert.ok(textos().some(t => /CPF ou CNPJ/.test(t))); // SIM pede o CPF (faltava)
  await webhook(CPF);
  assert.equal(paymentPosts().length, 1);
});

test('confirmações concorrentes (dois SIM) emitem UM único Pix', async () => {
  await criarProfissional({ publicado: true });
  await webhook('DESTAQUE');
  await Promise.all([webhook('SIM', { id: 's-a' }), webhook('SIM', { id: 's-b' })]);
  assert.equal(paymentPosts().length, 1); // nunca dois Pix
  assert.equal(await prisma.extraCompra.count({ where: { tipo: 'DESTAQUE' } }), 1);
});

test('webhook estrito: valor divergente → REVIEW, sem ativar', async () => {
  await criarProfissional({ publicado: true });
  const e = await emitirExtra('DESTAQUE');
  await asaasExtra('PAYMENT_RECEIVED', 'ev-div', { id: e.paymentId, customer: 'cus_test', externalReference: `extra:${e.id}`, value: 99 });
  assert.equal((await prisma.extraCompra.findUnique({ where: { id: e.id } })).estado, 'REVIEW');
});

test('webhook estrito: customer divergente → REVIEW', async () => {
  await criarProfissional({ publicado: true });
  const e = await emitirExtra('DESTAQUE');
  await asaasExtra('PAYMENT_RECEIVED', 'ev-cust', { id: e.paymentId, customer: 'cus_outro', externalReference: `extra:${e.id}`, value: 29 });
  assert.equal((await prisma.extraCompra.findUnique({ where: { id: e.id } })).estado, 'REVIEW');
});

test('webhook: pagamento com paymentId que não é desta compra é ignorado (não ativa nem força REVIEW na linha errada)', async () => {
  await criarProfissional({ publicado: true });
  const e = await emitirExtra('DESTAQUE'); // paymentId = pay_1
  // Um pagamento cuja ref aponta para esta compra, mas cujo paymentId NÃO é o gravado: não é correlação
  // nossa → ignora. A compra não vira ATIVO nem REVIEW (não mexemos na linha errada).
  await asaasExtra('PAYMENT_RECEIVED', 'ev-pid', { id: 'pay_outro', customer: 'cus_test', externalReference: `extra:${e.id}`, value: 29 });
  assert.equal((await prisma.extraCompra.findUnique({ where: { id: e.id } })).estado, 'AGUARDANDO_PAGAMENTO');
});

test('webhook estrito: ref ausente numa confirmação (mesmo paymentId) → REVIEW, sem ativar', async () => {
  await criarProfissional({ publicado: true });
  const e = await emitirExtra('DESTAQUE');
  // paymentId confere, mas sem externalReference apontando para a compra: ativação exige o vínculo completo.
  await asaasExtra('PAYMENT_RECEIVED', 'ev-noref', { id: e.paymentId, customer: 'cus_test', value: 29 });
  assert.equal((await prisma.extraCompra.findUnique({ where: { id: e.id } })).estado, 'REVIEW');
});

test('webhook estrito: ambiente divergente → REVIEW', async () => {
  await criarProfissional({ publicado: true });
  const e = await emitirExtra('DESTAQUE');
  process.env.ASAAS_ENV = 'production'; // ambiente diferente do gravado (sandbox)
  await asaasExtra('PAYMENT_RECEIVED', 'ev-env', { id: e.paymentId, customer: 'cus_test', externalReference: `extra:${e.id}`, value: 29 });
  assert.equal((await prisma.extraCompra.findUnique({ where: { id: e.id } })).estado, 'REVIEW');
});

test('estorno antes da confirmação não deixa o extra ser ativado por confirmação tardia', async () => {
  await criarProfissional({ publicado: true });
  const e = await emitirExtra('DESTAQUE'); // AGUARDANDO_PAGAMENTO
  // Estorno chega primeiro (correlaciona por paymentId mesmo sem ref).
  await asaasExtra('PAYMENT_REFUNDED', 'ev-ref', { id: e.paymentId, customer: 'cus_test', value: 29 });
  assert.equal((await prisma.extraCompra.findUnique({ where: { id: e.id } })).estado, 'CANCELADO');
  // Confirmação tardia do mesmo pagamento NÃO ativa (CANCELADO → vai a REVIEW).
  await asaasExtra('PAYMENT_RECEIVED', 'ev-late', { id: e.paymentId, customer: 'cus_test', externalReference: `extra:${e.id}`, value: 29 });
  assert.notEqual((await prisma.extraCompra.findUnique({ where: { id: e.id } })).estado, 'ATIVO');
});

test('ativação do destaque: vínculo exato ativa; repetido não duplica; telefone de cliente nunca é liberado', async () => {
  await criarProfissional({ publicado: true });
  const e = await emitirExtra('DESTAQUE');
  await asaasExtra('PAYMENT_RECEIVED', 'ev-ok', { id: e.paymentId, customer: 'cus_test', externalReference: `extra:${e.id}`, value: 29 });
  await asaasExtra('PAYMENT_RECEIVED', 'ev-ok', { id: e.paymentId, customer: 'cus_test', externalReference: `extra:${e.id}`, value: 29 }); // repetido
  const ativo = await prisma.extraCompra.findUnique({ where: { id: e.id } });
  assert.equal(ativo.estado, 'ATIVO');
  assert.ok(ativo.inicio && ativo.fim && ativo.fim > ativo.inicio);
  // Nenhum contato de cliente foi criado por causa do extra.
  assert.equal(await prisma.leadDelivery.count(), 0);
});

test('extensão: comprar de novo um destaque ativo começa a partir do fim atual (não sobrepõe)', async () => {
  await criarProfissional({ publicado: true });
  const e1 = await emitirExtra('DESTAQUE');
  await asaasExtra('PAYMENT_RECEIVED', 'ev1', { id: e1.paymentId, customer: 'cus_test', externalReference: `extra:${e1.id}`, value: 29 });
  const a1 = await prisma.extraCompra.findUnique({ where: { id: e1.id } });
  const e2 = await emitirExtra('DESTAQUE');
  await asaasExtra('PAYMENT_RECEIVED', 'ev2', { id: e2.paymentId, customer: 'cus_test', externalReference: `extra:${e2.id}`, value: 29 });
  const a2 = await prisma.extraCompra.findUnique({ where: { id: e2.id } });
  assert.equal(a2.inicio.getTime(), a1.fim.getTime()); // começa onde o anterior termina
  assert.ok(a2.fim > a1.fim);
});

test('expiração: destaque vencido vira EXPIRADO; cobrança emitida há >24 h e não paga é cancelada', async () => {
  await criarProfissional({ publicado: true });
  // Destaque ativo porém vencido.
  await prisma.extraCompra.create({ data: { professionalId: 'p1', tipo: 'DESTAQUE', valorCentavos: 2900, estado: 'ATIVO', inicio: new Date(Date.now() - 40 * 86400000), fim: new Date(Date.now() - 86400000) } });
  // Cobrança EMITIDA há 2 dias (emitidoEm), não paga → cancela.
  const velha = await prisma.extraCompra.create({ data: { professionalId: 'p1', tipo: 'PRIORIDADE', valorCentavos: 4900, estado: 'AGUARDANDO_PAGAMENTO', paymentId: 'pay_velha', emitidoEm: new Date(Date.now() - 2 * 86400000), environment: 'sandbox' } });
  const n = await expirarExtras();
  assert.ok(n >= 1);
  assert.equal((await prisma.extraCompra.findFirst({ where: { tipo: 'DESTAQUE' } })).estado, 'EXPIRADO');
  assert.equal((await prisma.extraCompra.findUnique({ where: { id: velha.id } })).estado, 'CANCELADO');
});

test('o prazo do Pix conta de emitidoEm: cobrança recém-emitida (intenção antiga) NÃO é cancelada', async () => {
  await criarProfissional({ publicado: true, id: 'p2', whatsapp: '11999990002' });
  // Intenção criada há 3 dias, mas Pix emitido agora: não pode ser cancelado pelo prazo de 24 h.
  const fresca = await prisma.extraCompra.create({ data: { professionalId: 'p2', tipo: 'PRIORIDADE', valorCentavos: 4900, estado: 'AGUARDANDO_PAGAMENTO', paymentId: 'pay_fresca', createdAt: new Date(Date.now() - 3 * 86400000), emitidoEm: new Date(), environment: 'sandbox' } });
  await expirarExtras();
  assert.equal((await prisma.extraCompra.findUnique({ where: { id: fresca.id } })).estado, 'AGUARDANDO_PAGAMENTO');
});

// ===========================================================================
// 4. Destaque na cidade: ordenação, rótulo e limite de 3
// ===========================================================================

test('destaque ordena a cidade (aparece primeiro) e marca o cartão; limite de 3 por cidade', async () => {
  // 3 destaques ativos na cidade.
  for (let i = 1; i <= 3; i++) {
    await criarProfissional({ id: 'd' + i, whatsapp: '119999900' + i, publicado: true, slug: 'dest-' + i });
    await prisma.extraCompra.create({ data: { professionalId: 'd' + i, tipo: 'DESTAQUE', valorCentavos: 2900, estado: 'ATIVO', inicio: new Date(Date.now() - 1000), fim: new Date(Date.now() + 30 * 86400000) } });
  }
  // Um profissional comum publicado, sem destaque.
  await criarProfissional({ id: 'c1', whatsapp: '11988880001', publicado: true, slug: 'comum-1' });
  const destaques = await destaquesAtivosDaCidade('sao-paulo-sp');
  assert.equal(destaques.size, 3);
  const lista = await listarPerfisPublicadosDaCidade('sao-paulo-sp');
  assert.ok(lista.slice(0, 3).every(c => c.destaque), 'os 3 primeiros devem ser destaques');
  assert.equal(lista.find(c => c.slug === 'comum-1').destaque, false);

  // 4º profissional não consegue comprar destaque (cidade cheia).
  await criarProfissional({ id: 'q1', whatsapp: '11977770001', publicado: true, slug: 'quarto-1' });
  const r = await webhook('DESTAQUE', { from: '5511977770001' });
  void r;
  assert.ok(textos().some(t => /número máximo de destaques/.test(t)));
  assert.equal(await prisma.extraCompra.count({ where: { professionalId: 'q1' } }), 0);
});

test('destaque exige perfil publicado', async () => {
  await criarProfissional({ publicado: false });
  await webhook('DESTAQUE');
  assert.ok(textos().some(t => /perfil publicado/.test(t)));
  assert.equal(await prisma.extraCompra.count(), 0);
});

// ===========================================================================
// 5. Prioridade no raio
// ===========================================================================

test('prioridade só REORDENA aptos (recebe antes); nunca torna apto quem não é', async () => {
  process.env.PEDIDOS_GRATIS_LIMITE = '10';
  await criarProfissional({ id: 'p1', whatsapp: '11999990001' });
  await criarProfissional({ id: 'p2', whatsapp: '11999990002' });
  // p2 tem prioridade ativa: deve receber antes de p1 (que ganharia por ordem de id).
  await prisma.extraCompra.create({ data: { professionalId: 'p2', tipo: 'PRIORIDADE', valorCentavos: 4900, estado: 'ATIVO', inicio: new Date(Date.now() - 1000), fim: new Date(Date.now() + 30 * 86400000) } });
  const l = await criarLead();
  const r = await distribuirLeadModeloNovo(l.id);
  assert.equal(r.professionalId, 'p2');

  // Agora p2 não é apto (recebePedidos false): a prioridade não o torna apto; vai a p1.
  await prisma.leadDelivery.deleteMany();
  await prisma.professional.update({ where: { id: 'p2' }, data: { recebePedidos: false } });
  const l2 = await criarLead();
  const r2 = await distribuirLeadModeloNovo(l2.id);
  assert.equal(r2.professionalId, 'p1');
});

test('prioridade não afeta o pedido nominal (vai ao escolhido)', async () => {
  process.env.PEDIDOS_GRATIS_LIMITE = '10';
  await criarProfissional({ id: 'p1', whatsapp: '11999990001' });
  await criarProfissional({ id: 'p2', whatsapp: '11999990002' });
  await prisma.extraCompra.create({ data: { professionalId: 'p2', tipo: 'PRIORIDADE', valorCentavos: 4900, estado: 'ATIVO', inicio: new Date(Date.now() - 1000), fim: new Date(Date.now() + 30 * 86400000) } });
  const l = await criarLead({ preferredProfessionalId: 'p1' });
  const r = await distribuirLeadModeloNovo(l.id);
  assert.equal(r.professionalId, 'p1'); // nominal ignora a prioridade de outro
});

// ===========================================================================
// 6. Selo: só aparece após aprovação do operador; recusa → REEMBOLSO_PENDENTE
// ===========================================================================

test('selo: pago vai para a fila do operador; só aparece no perfil após aprovação; recusa → reembolso', async () => {
  process.env.OWNER_ALERT_WHATSAPP = '5511888887777';
  await criarProfissional({ publicado: true, slug: 'joao-selo' });
  const e = await emitirExtra('SELO');
  await asaasExtra('PAYMENT_RECEIVED', 'ev-selo', { id: e.paymentId, customer: 'cus_test', externalReference: `extra:${e.id}`, value: 19 });
  const paga = await prisma.extraCompra.findUnique({ where: { id: e.id } });
  assert.equal(paga.estado, 'AGUARDANDO_OPERADOR'); // na fila, ainda não aparece
  assert.ok(paga.codigo);
  let perfil = await buscarPerfilPublico('joao-selo');
  assert.equal(perfil.seloConferidoEm, null);

  // Aprovação pelo operador (pela conversa).
  await aprovarSelo(paga.codigo);
  perfil = await buscarPerfilPublico('joao-selo');
  assert.ok(perfil.seloConferidoEm, 'selo deve aparecer após aprovação');

  // Outro selo recusado vira REEMBOLSO_PENDENTE.
  await criarProfissional({ id: 'p9', whatsapp: '11999990009', publicado: true, slug: 'maria-selo' });
  const e2 = await emitirExtra('SELO', '5511999990009');
  await asaasExtra('PAYMENT_RECEIVED', 'ev-selo2', { id: e2.paymentId, customer: 'cus_test', externalReference: `extra:${e2.id}`, value: 19 });
  const paga2 = await prisma.extraCompra.findUnique({ where: { id: e2.id } });
  const rr = await recusarSelo(paga2.codigo);
  assert.equal(rr.ok, true);
  assert.equal((await prisma.extraCompra.findUnique({ where: { id: e2.id } })).estado, 'REEMBOLSO_PENDENTE');
  assert.equal((await buscarPerfilPublico('maria-selo')).seloConferidoEm, null);
});

test('operador aprova/recusa o selo por comando no WhatsApp (APROVAR/RECUSAR SELO <codigo>)', async () => {
  process.env.OWNER_ALERT_WHATSAPP = '5511888887777';
  await criarProfissional({ publicado: true, slug: 'joao-selo' });
  const e = await emitirExtra('SELO');
  await asaasExtra('PAYMENT_RECEIVED', 'ev-selo', { id: e.paymentId, customer: 'cus_test', externalReference: `extra:${e.id}`, value: 19 });
  const codigo = (await prisma.extraCompra.findUnique({ where: { id: e.id } })).codigo;
  calls = [];
  await webhook(`APROVAR SELO ${codigo}`, { from: '5511888887777' });
  assert.equal((await prisma.extraCompra.findUnique({ where: { id: e.id } })).estado, 'ATIVO');
  assert.ok(textos().some(t => /aprovado/.test(t)));
});
