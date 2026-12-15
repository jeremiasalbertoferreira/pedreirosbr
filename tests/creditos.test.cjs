/* eslint-disable @typescript-eslint/no-require-imports -- Harness CJS instala transpiler antes de carregar as rotas TS. */
// Fase 12 — ledger único de créditos + flags de experimento com holdout.
// Rede 100% simulada, no estilo de tests/modelo-novo.test.cjs. Banco descartável exclusivamente local.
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
const leadRoute = require('../src/app/api/lead/route.ts');
const operations = require('../src/app/api/internal/operations/route.ts');
const { distribuirLeadModeloNovo, expirarEntregasVencidas } = require('../src/lib/modelo-novo.ts');
const { processarOutbox } = require('../src/lib/outbox.ts');
const { registrarEntrada } = require('../src/lib/contato-whatsapp.ts');
const { CONSENT_VERSION_CLIENTE } = require('../src/lib/public-request.ts');
const creditos = require('../src/lib/creditos.ts');
const exp = require('../src/lib/experimentos.ts');

let calls, mode;
beforeEach(async () => {
  await prisma.creditoMovimento.deleteMany();
  await prisma.webhookReceipt.deleteMany();
  await prisma.outboundMessage.deleteMany();
  await prisma.messageDelivery.deleteMany();
  await prisma.contatoWhatsapp.deleteMany();
  await prisma.verificationRequest.deleteMany();
  await prisma.evento.deleteMany();
  await prisma.requestLimit.deleteMany();
  await prisma.leadDelivery.deleteMany();
  await prisma.lead.deleteMany();
  await prisma.billingPayment.deleteMany();
  await prisma.billingSubscription.deleteMany();
  await prisma.experimento.deleteMany();
  await prisma.territory.deleteMany();
  await prisma.extraCompra.deleteMany(); await prisma.professional.deleteMany();
  await prisma.territory.create({ data: { slug: 'sao-paulo-sp', nome: 'São Paulo', tipo: 'cidade', uf: 'SP', assinaturaAtiva: true } });
  Object.assign(process.env, {
    WHATSAPP_APP_SECRET: 'test-app-secret', WHATSAPP_PHONE_NUMBER_ID: 'test-phone',
    WHATSAPP_VERIFY_TOKEN: 'test-verify', WHATSAPP_TOKEN: 'test-token',
    ASAAS_ENV: 'sandbox', ASAAS_API_KEY: 'test-key', ASAAS_BILLING_ENABLED: 'true',
    ASAAS_WEBHOOK_TOKEN: 'test-webhook-token',
  });
  delete process.env.OFERTA_VAGA_CIDADE_ENABLED;
  delete process.env.WHATSAPP_TEMPLATE_PEDIDO_DISPONIVEL;
  delete process.env.PEDIDOS_GRATIS_LIMITE;
  delete process.env.PRECO_POR_CLIENTE_CENTAVOS;
  delete process.env.PRECO_PORTE_PEQUENO_CENTAVOS;
  delete process.env.PRECO_PORTE_MEDIO_CENTAVOS;
  delete process.env.PRECO_PORTE_GRANDE_CENTAVOS;
  delete process.env.PRECO_POR_PORTE;
  delete process.env.OWNER_ALERT_WHATSAPP;
  delete process.env.PERFIL_PUBLICO_ENABLED;
  delete process.env.INDICACAO_CREDITOS;
  delete process.env.CREDITO_72H_ENABLED;
  delete process.env.CREDITO_72H_MAX_30D;
  calls = []; mode = '';
  global.fetch = async (url, init) => {
    const u = new URL(url);
    calls.push({ path: u.pathname, method: init.method, body: init.body ? JSON.parse(init.body) : null });
    if (u.hostname === 'graph.facebook.com' && u.pathname.endsWith('/messages')) {
      if (mode === 'message-4xx') return new Response(JSON.stringify({ error: { code: 131009 } }), { status: 400 });
      return json({ messages: [{ id: 'out-' + calls.length }] });
    }
    // Asaas: só o DELETE de cobrança (cancelamento) é esperado nos fluxos de crédito.
    if (u.hostname === 'api-sandbox.asaas.com') {
      if (/^\/v3\/payments\/[^/]+$/.test(u.pathname) && init.method === 'DELETE') return json({ deleted: true, id: u.pathname.split('/').pop() });
      if (u.pathname === '/v3/customers' && init.method === 'GET') return json({ data: [], hasMore: false });
      if (u.pathname === '/v3/customers' && init.method === 'POST') return json({ id: 'cus_test' });
      if (u.pathname === '/v3/payments' && init.method === 'POST') return json({ id: 'pay_' + calls.length, invoiceUrl: 'https://sandbox.asaas.com/i/pay_' + calls.length });
      if (/^\/v3\/payments\/[^/]+$/.test(u.pathname) && init.method === 'GET') return json({ id: u.pathname.split('/').pop(), invoiceUrl: 'https://sandbox.asaas.com/i/x' });
    }
    throw new Error('Rede não permitida no teste: ' + init.method + ' ' + u.pathname);
  };
});
after(async () => { await prisma.$disconnect(); });

function json(data) { return new Response(JSON.stringify(data), { status: 200 }); }
const CPF = '52998224725';
let leadSeq = 0;

async function criarProfissional(extra = {}) {
  const id = extra.id || 'p1';
  return prisma.professional.create({ data: {
    id, nome: extra.nome || 'João Silva', whatsapp: extra.whatsapp || '11999990001',
    territorySlug: 'sao-paulo-sp', status: extra.status || 'capturado', verifiedAt: new Date(),
    recebePedidos: extra.recebePedidos !== undefined ? extra.recebePedidos : true,
    recebePedidosEm: new Date(), cpf: extra.cpf || null, slug: extra.slug || null,
    perfilPublicoOptIn: extra.perfilPublicoOptIn || false,
    indicadoPorProfessionalId: extra.indicadoPorProfessionalId || null,
  } });
}
function criarLead(extra = {}) {
  leadSeq++;
  return prisma.lead.create({ data: {
    whatsapp: extra.whatsapp || ('1195555' + String(1000 + leadSeq)), territorySlug: 'sao-paulo-sp',
    servico: 'reboco', origem: 'calculadora', verifiedAt: new Date(), consentAt: new Date(),
    deliveryState: 'WAITING_PROFESSIONAL', resultado: extra.resultado || { summary: 'Reboco de parede em teste' }, ...extra,
  } });
}
async function esgotarGratis(id = 'p1', limite = Number(process.env.PEDIDOS_GRATIS_LIMITE ?? '10')) {
  for (let i = 0; i < limite; i++) {
    const l = await criarLead();
    await prisma.leadDelivery.create({ data: { leadId: l.id, professionalId: id, tipo: 'GRATIS', estado: 'ENTREGUE', entregueEm: new Date() } });
  }
}
async function entregar(leadId) { const r = await distribuirLeadModeloNovo(leadId); await processarOutbox(); return r; }
function sig(raw) { return 'sha256=' + createHmac('sha256', 'test-app-secret').update(raw).digest('hex'); }
function webhook(text, { id = 'wamid-' + Math.random().toString(36).slice(2), from = '5511999990001' } = {}) {
  const body = { object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: {
    metadata: { phone_number_id: 'test-phone' }, messages: [{ id, from, type: 'text', text: { body: text } }],
  } }] }] };
  const raw = JSON.stringify(body);
  return meta.POST(new NextRequest('http://localhost/api/whatsapp/webhook', { method: 'POST', body: raw,
    headers: { 'x-hub-signature-256': sig(raw), 'content-type': 'application/json' } }));
}
const textos = () => calls.filter(c => c.path.endsWith('/messages') && c.body?.type === 'text').map(c => c.body.text.body);
const paymentPosts = () => calls.filter(c => c.path === '/v3/payments' && c.method === 'POST');
const saldo = (id = 'p1') => creditos.saldoCreditos(prisma, id);

// ===========================================================================
// 1. Ordem de uso e consumo do crédito
// ===========================================================================

test('ordem: grátis → crédito (telefone sem cobrança) → oferta paga', async () => {
  process.env.PEDIDOS_GRATIS_LIMITE = '1';
  await criarProfissional({ cpf: CPF });
  // 1 grátis.
  const r1 = await entregar((await criarLead()).id);
  assert.equal(r1.tipo, 'GRATIS');
  // 2 créditos no ledger (ajuste do operador).
  const aj = await creditos.ajusteOperador('p1', 2, 'teste');
  assert.equal(aj.saldo, 2);
  await registrarEntrada(prisma, '5511999990001', new Date()); // janela aberta para entregar o telefone
  // Próximas duas entregas usam crédito: telefone entregue, sem cobrança.
  const lc1 = await criarLead({ whatsapp: '11955551111' });
  const r2 = await entregar(lc1.id);
  assert.equal(r2.tipo, 'CREDITO');
  assert.equal((await prisma.leadDelivery.findFirst({ where: { leadId: lc1.id } })).estado, 'ENTREGUE');
  assert.ok(textos().some(t => t.includes('11955551111')), 'telefone deve ser entregue com crédito');
  assert.equal(paymentPosts().length, 0);
  assert.equal(await saldo(), 1);
  const r3 = await entregar((await criarLead({ whatsapp: '11955552222' })).id);
  assert.equal(r3.tipo, 'CREDITO');
  assert.equal(await saldo(), 0);
  // Sem crédito, cobrança ligada: vira oferta paga (sem telefone).
  const r4 = await distribuirLeadModeloNovo((await criarLead()).id);
  assert.equal(r4.tipo, 'PAGO');
  assert.equal(await saldo(), 0); // nunca negativo
});

test('crédito nunca negativo; duas entregas concorrentes não gastam o mesmo crédito duas vezes', async () => {
  process.env.PEDIDOS_GRATIS_LIMITE = '1';
  await criarProfissional({ cpf: CPF });
  await esgotarGratis('p1', 1);
  await creditos.ajusteOperador('p1', 1, 'um crédito só');
  const la = await criarLead({ whatsapp: '11955550001' });
  const lb = await criarLead({ whatsapp: '11955550002' });
  await Promise.all([distribuirLeadModeloNovo(la.id), distribuirLeadModeloNovo(lb.id)]);
  const consumos = await prisma.creditoMovimento.count({ where: { professionalId: 'p1', tipo: 'CONSUMO' } });
  assert.equal(consumos, 1, 'apenas um crédito consumido');
  const creditoDeliveries = await prisma.leadDelivery.count({ where: { professionalId: 'p1', tipo: 'CREDITO' } });
  assert.equal(creditoDeliveries, 1);
  assert.equal(await saldo(), 0);
  // A outra entrega virou oferta paga.
  assert.equal(await prisma.leadDelivery.count({ where: { professionalId: 'p1', tipo: 'PAGO' } }), 1);
});

test('crédito independe de cobrança: billing desligado, grátis esgotado, 1 crédito ainda entrega', async () => {
  process.env.PEDIDOS_GRATIS_LIMITE = '1';
  process.env.ASAAS_BILLING_ENABLED = 'false';
  await criarProfissional({ cpf: CPF });
  await esgotarGratis('p1', 1);
  await creditos.ajusteOperador('p1', 1, 'crédito');
  await registrarEntrada(prisma, '5511999990001', new Date());
  const r = await entregar((await criarLead({ whatsapp: '11955553333' })).id);
  assert.equal(r.tipo, 'CREDITO');
  assert.ok(textos().some(t => t.includes('11955553333')));
  assert.equal(paymentPosts().length, 0);
  // Sem mais crédito e cobrança desligada: não entrega.
  const r2 = await distribuirLeadModeloNovo((await criarLead()).id);
  assert.equal(r2.distribuido, false);
});

test('ajuste do operador nunca deixa saldo negativo', async () => {
  await criarProfissional();
  await creditos.ajusteOperador('p1', 3, 'crédito inicial');
  const r = await creditos.ajusteOperador('p1', -5, 'tentativa de zerar além do saldo');
  assert.equal(r.ok, true);
  assert.equal(r.deltaAplicado, -3);
  assert.equal(await saldo(), 0);
  const vazio = await creditos.ajusteOperador('p1', -1, 'já zerado');
  assert.equal(vazio.ok, false);
  assert.equal(await saldo(), 0);
});

test('MEUS PEDIDOS mostra grátis restantes e créditos', async () => {
  process.env.PEDIDOS_GRATIS_LIMITE = '10';
  await criarProfissional({ cpf: CPF });
  await entregar((await criarLead()).id); // 1 grátis usado
  await creditos.ajusteOperador('p1', 2, 'bônus');
  await registrarEntrada(prisma, '5511999990001', new Date());
  await webhook('MEUS PEDIDOS', { id: 'm1' });
  const t = textos().join('\n');
  assert.ok(t.includes('9 de 10'));
  assert.ok(/2 cr[ée]ditos/.test(t));
});

// ===========================================================================
// 2. Indicação
// ===========================================================================

test('indicação: +2 ao indicador quando o indicado publica (uma vez só)', async () => {
  process.env.PERFIL_PUBLICO_ENABLED = 'true';
  const indicador = await criarProfissional({ id: 'pind', whatsapp: '11999990001', slug: 'joao-abcde', perfilPublicoOptIn: true });
  await criarProfissional({ id: 'pnovo', whatsapp: '11999990002', nome: 'Maria Souza', indicadoPorProfessionalId: 'pind' });
  // Maria publica o perfil pelo WhatsApp.
  await webhook('PUBLICAR PERFIL', { id: 'pub1', from: '5511999990002' });
  assert.equal(await saldo('pind'), 2);
  assert.equal(await prisma.creditoMovimento.count({ where: { professionalId: 'pind', tipo: 'INDICACAO' } }), 1);
  // Re-publicar não credita de novo; chamada direta idempotente também não.
  await webhook('PUBLICAR PERFIL', { id: 'pub2', from: '5511999990002' });
  await creditos.creditarIndicacaoAoPublicar('pnovo');
  assert.equal(await saldo('pind'), 2);
  assert.ok(indicador.id === 'pind');
});

test('indicação honra INDICACAO_CREDITOS', async () => {
  process.env.PERFIL_PUBLICO_ENABLED = 'true';
  process.env.INDICACAO_CREDITOS = '3';
  await criarProfissional({ id: 'pind', whatsapp: '11999990001', slug: 'joao-xyzab', perfilPublicoOptIn: true });
  await criarProfissional({ id: 'pnovo', whatsapp: '11999990002', indicadoPorProfessionalId: 'pind' });
  await webhook('PUBLICAR PERFIL', { id: 'pub1', from: '5511999990002' });
  assert.equal(await saldo('pind'), 3);
});

test('auto-indicação bloqueada: mesmo cadastro e mesmo CPF não geram crédito', async () => {
  process.env.PERFIL_PUBLICO_ENABLED = 'true';
  // Mesmo id (aponta para si).
  await criarProfissional({ id: 'pself', whatsapp: '11999990003', indicadoPorProfessionalId: 'pself' });
  assert.equal(await creditos.creditarIndicacaoAoPublicar('pself'), false);
  // Mesmo CPF, telefones diferentes.
  await criarProfissional({ id: 'pA', whatsapp: '11999990001', slug: 'joao-ccccc', perfilPublicoOptIn: true, cpf: CPF });
  await criarProfissional({ id: 'pB', whatsapp: '11999990002', indicadoPorProfessionalId: 'pA', cpf: CPF });
  await webhook('PUBLICAR PERFIL', { id: 'pub1', from: '5511999990002' });
  assert.equal(await saldo('pA'), 0);
});

test('definirIndicador: uma vez só, bloqueia depois de publicado e auto-indicação', async () => {
  await criarProfissional({ id: 'pref', whatsapp: '11999990001', slug: 'joao-ddddd' });
  const novo = await criarProfissional({ id: 'pn', whatsapp: '11999990002' });
  const r1 = await creditos.definirIndicador('pn', 'joao-ddddd');
  assert.equal(r1.ok, true);
  const r2 = await creditos.definirIndicador('pn', 'joao-ddddd');
  assert.equal(r2.ok, false);
  assert.equal(r2.motivo, 'ja_tinha');
  // Já publicado: não aceita.
  await prisma.professional.update({ where: { id: 'pn' }, data: { perfilPublicoOptIn: true, indicadoPorProfessionalId: null } });
  const r3 = await creditos.definirIndicador('pn', 'joao-ddddd');
  assert.equal(r3.motivo, 'ja_publicado');
  assert.ok(novo.id === 'pn');
  // Auto-indicação pelo próprio slug.
  await prisma.professional.update({ where: { id: 'pref' }, data: { perfilPublicoOptIn: false } });
  const r4 = await creditos.definirIndicador('pref', 'joao-ddddd');
  assert.equal(r4.motivo, 'auto_indicacao');
});

// ===========================================================================
// 3. Crédito 72h (CLIENTE NAO RESPONDEU)
// ===========================================================================

async function entregaPaga(id = 'p1', entregueEm) {
  const l = await criarLead({ whatsapp: '1195555' + Math.floor(Math.random() * 9000 + 1000) });
  return prisma.leadDelivery.create({ data: {
    leadId: l.id, professionalId: id, tipo: 'PAGO', estado: 'ENTREGUE', valorCentavos: 2000,
    paymentId: 'pay_' + Math.random().toString(36).slice(2), cobrancaEstado: 'EMITIDA', entregueEm,
  } });
}

test('72h: crédito só para PAGO na janela 72h–7d; não estorna o Pix', async () => {
  await criarProfissional({ cpf: CPF });
  const agora = new Date('2026-12-08T12:00:00Z');
  await entregaPaga('p1', new Date(agora.getTime() - 4 * 86400000)); // 4 dias atrás: na janela
  const msg = await creditos.registrarCredito72h(await prof('p1'), agora);
  assert.ok(/cr[ée]dito/i.test(msg));
  assert.equal(await saldo(), 1);
  assert.equal(paymentPosts().length, 0); // nunca chama o Asaas (não estorna)
});

test('72h: dentro das 72h não credita; grátis não credita; além de 7d não credita', async () => {
  const agora = new Date('2026-12-08T12:00:00Z');
  // Dentro das 72h.
  await criarProfissional({ id: 'p1', whatsapp: '11999990001', cpf: CPF });
  await entregaPaga('p1', new Date(agora.getTime() - 1 * 86400000));
  const m1 = await creditos.registrarCredito72h(await prof('p1'), agora);
  assert.ok(/72 horas/.test(m1));
  assert.equal(await saldo('p1'), 0);
  // Grátis entregue na janela: não é PAGO, não credita.
  await criarProfissional({ id: 'p2', whatsapp: '11999990002' });
  const lg = await criarLead();
  await prisma.leadDelivery.create({ data: { leadId: lg.id, professionalId: 'p2', tipo: 'GRATIS', estado: 'ENTREGUE', entregueEm: new Date(agora.getTime() - 4 * 86400000) } });
  const m2 = await creditos.registrarCredito72h(await prof('p2'), agora);
  assert.equal(await saldo('p2'), 0);
  assert.ok(/n[aã]o encontrei/i.test(m2));
  // PAGO além de 7 dias.
  await criarProfissional({ id: 'p3', whatsapp: '11999990003', cpf: CPF });
  await entregaPaga('p3', new Date(agora.getTime() - 9 * 86400000));
  await creditos.registrarCredito72h(await prof('p3'), agora);
  assert.equal(await saldo('p3'), 0);
});

test('72h: no máximo 1 por 30 dias por pedreiro', async () => {
  await criarProfissional({ cpf: CPF });
  const agora = new Date('2026-12-08T12:00:00Z');
  await entregaPaga('p1', new Date(agora.getTime() - 4 * 86400000));
  await entregaPaga('p1', new Date(agora.getTime() - 5 * 86400000));
  assert.ok(/cr[ée]dito/i.test(await creditos.registrarCredito72h(await prof('p1'), agora)));
  assert.equal(await saldo(), 1);
  // Segunda tentativa no mesmo mês: barrada pelo teto de 1/30 dias.
  const m2 = await creditos.registrarCredito72h(await prof('p1'), agora);
  assert.equal(await saldo(), 1);
  assert.ok(/m[eê]s|per[ií]odo|j[aá] usou/i.test(m2));
});

test('72h: comando CLIENTE NAO RESPONDEU pelo WhatsApp credita; flag desligada não credita', async () => {
  await criarProfissional({ cpf: CPF });
  const agora = Date.now();
  await prisma.leadDelivery.create({ data: {
    leadId: (await criarLead()).id, professionalId: 'p1', tipo: 'PAGO', estado: 'ENTREGUE',
    paymentId: 'pay_zzz', cobrancaEstado: 'EMITIDA', entregueEm: new Date(agora - 4 * 86400000),
  } });
  await registrarEntrada(prisma, '5511999990001', new Date());
  await webhook('CLIENTE NAO RESPONDEU', { id: 'c72a' });
  assert.equal(await saldo(), 1);
  // Desligada: não credita.
  process.env.CREDITO_72H_ENABLED = 'false';
  await prisma.leadDelivery.create({ data: {
    leadId: (await criarLead()).id, professionalId: 'p1', tipo: 'PAGO', estado: 'ENTREGUE',
    paymentId: 'pay_zzz2', cobrancaEstado: 'EMITIDA', entregueEm: new Date(agora - 4 * 86400000),
  } });
  await webhook('CLIENTE NAO RESPONDEU', { id: 'c72b' });
  assert.equal(await saldo(), 1);
});

async function prof(id) { return prisma.professional.findUnique({ where: { id } }); }

// ===========================================================================
// 4. Experimentos
// ===========================================================================

test('experimento desligado = preço idêntico ao de hoje (R$ 20) e sem exposição', async () => {
  process.env.PEDIDOS_GRATIS_LIMITE = '1';
  process.env.PRECO_POR_PORTE = 'off'; // fase 19: sem preço por porte, o experimento (desligado) = preço fixo
  await criarProfissional({ cpf: CPF });
  await esgotarGratis('p1', 1);
  // Shape REAL gravado pela rota de lead: valorMaxCentavos (porte grande).
  const l = await criarLead({ resultado: { summary: 'Obra grande', materials: '', valorMaxCentavos: 900000 } });
  const r = await distribuirLeadModeloNovo(l.id);
  assert.equal(r.tipo, 'PAGO');
  const d = await prisma.leadDelivery.findFirst({ where: { leadId: l.id } });
  assert.equal(d.valorCentavos, 2000); // piso = preço de hoje, apesar do porte grande
  assert.equal(await prisma.evento.count({ where: { tipo: 'experimento_exposicao' } }), 0);
});

test('preco_por_porte ligado: preço pelo porte (shape real), nunca < piso; exposição no envio, com deliveryId', async () => {
  process.env.PEDIDOS_GRATIS_LIMITE = '1';
  process.env.PRECO_POR_PORTE = 'off'; // fase 19: exercita o EXPERIMENTO (só tem efeito com o preço por porte desligado)
  // holdout 0 ⇒ todo mundo no tratamento, para o teste ser determinístico.
  await prisma.experimento.create({ data: { chave: 'preco_por_porte', ligado: true, percentualHoldout: 0 } });
  await criarProfissional({ cpf: CPF });
  await esgotarGratis('p1', 1);
  await registrarEntrada(prisma, '5511999990001', new Date()); // janela aberta para a oferta sair
  const l = await criarLead({ resultado: { summary: 'Obra grande', materials: '', valorMaxCentavos: 900000 } });
  const r = await distribuirLeadModeloNovo(l.id);
  assert.equal(r.tipo, 'PAGO');
  const d = await prisma.leadDelivery.findFirst({ where: { leadId: l.id } });
  assert.equal(d.valorCentavos, 5000); // porte grande (padrão fase 19)
  assert.ok(d.valorCentavos >= 2000); // nunca abaixo do piso
  // Exposição só quando a oferta SAI ao profissional (não na seleção).
  assert.equal(await prisma.evento.count({ where: { tipo: 'experimento_exposicao' } }), 0);
  await processarOutbox();
  const ev = await prisma.evento.findFirst({ where: { tipo: 'experimento_exposicao' } });
  assert.ok(ev);
  assert.equal(ev.deliveryId, d.id); // exposição amarrada à entrega
  assert.equal(ev.dados.experimento, 'preco_por_porte');
  assert.equal(ev.dados.holdout, false);
  assert.equal(ev.dados.porte, 'grande');
});

test('porte vem do shape REAL gravado pela rota de lead (área grande → preço grande)', async () => {
  process.env.PEDIDOS_GRATIS_LIMITE = '1';
  process.env.PRECO_POR_PORTE = 'off'; // fase 19: exercita o EXPERIMENTO (preço por porte desligado)
  await prisma.experimento.create({ data: { chave: 'preco_por_porte', ligado: true, percentualHoldout: 0 } });
  const body = { whatsapp: '11955550000', uf: 'SP', territorySlug: 'sao-paulo-sp', servico: 'reboco',
    valores: { area: 300, acabamento: 'liso' }, consentVersion: CONSENT_VERSION_CLIENTE, quoteConsent: true };
  const resp = await leadRoute.POST(new NextRequest('http://localhost/api/lead', { method: 'POST',
    body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }));
  assert.equal((await resp.json()).ok, true);
  const lead = await prisma.lead.findFirst({ orderBy: { createdAt: 'desc' } });
  // A rota persistiu um sinal numérico de porte (não existia antes: só summary/materials).
  assert.equal(typeof lead.resultado.valorMaxCentavos, 'number');
  assert.ok(lead.resultado.valorMaxCentavos > 0);
  assert.equal(exp.porteDoPedido(lead), 'grande'); // 300 m² de reboco → obra grande
  // E o preço do contato segue o porte (tratamento), nunca abaixo do piso.
  const pc = await exp.precoDoContato(prisma, lead, 'pX');
  assert.equal(pc.valorCentavos, 5000); // porte grande (padrão fase 19)
  assert.ok(pc.valorCentavos >= 2000);
});

test('preco_por_porte nunca abaixo do piso mesmo com valores de env menores', async () => {
  process.env.PRECO_POR_CLIENTE_CENTAVOS = '2500'; // piso
  process.env.PRECO_PORTE_PEQUENO_CENTAVOS = '1000'; // abaixo do piso
  const precos = exp.precosPorPorte(process.env);
  assert.equal(precos.piso, 2500);
  assert.equal(precos.pequeno, 2500); // elevado ao piso
  assert.ok(precos.medio >= 2500 && precos.grande >= 2500);
});

test('atribuição determinística e holdout ~10% estável', async () => {
  const variantes = ['por_porte'];
  // Mesmo sujeito: mesma atribuição sempre.
  const a1 = exp.atribuir('x', 'p1|l1', true, 10, variantes);
  const a2 = exp.atribuir('x', 'p1|l1', true, 10, variantes);
  assert.deepEqual(a1, a2);
  // Desligado: sempre controle, sem exposição.
  const off = exp.atribuir('x', 'p1|l1', false, 10, variantes);
  assert.equal(off.holdout, true);
  assert.equal(off.ligado, false);
  // ~10% no holdout entre muitos sujeitos.
  let holdout = 0;
  const N = 4000;
  for (let i = 0; i < N; i++) if (exp.atribuir('x', 's' + i, true, 10, variantes).holdout) holdout++;
  const frac = holdout / N;
  assert.ok(frac > 0.07 && frac < 0.13, `holdout fora do esperado: ${frac}`);
});

test('porteDoPedido deriva porte do shape real (valorMaxCentavos / areaM2)', () => {
  assert.equal(exp.porteDoPedido({ resultado: { valorMaxCentavos: 900000 } }), 'grande');
  assert.equal(exp.porteDoPedido({ resultado: { valorMaxCentavos: 200000 } }), 'medio');
  assert.equal(exp.porteDoPedido({ resultado: { valorMaxCentavos: 50000 } }), 'pequeno');
  assert.equal(exp.porteDoPedido({ resultado: { summary: 'x', materials: 'y' } }), 'pequeno'); // só texto: conservador
  assert.equal(exp.porteDoPedido({ resultado: null }), 'pequeno'); // sem sinal: conservador
  assert.equal(exp.porteDoPedido({ resultado: { areaM2: 120 } }), 'grande');
});

test('ate_3_orcamentos só registrado, sem comportamento (não atribui tratamento)', async () => {
  await prisma.experimento.create({ data: { chave: 'ate_3_orcamentos', ligado: true, percentualHoldout: 0 } });
  const a = await exp.atribuirExperimento(prisma, 'ate_3_orcamentos', 'p1|l1');
  // Não implementado ⇒ controle mesmo ligado.
  assert.equal(a.holdout, true);
  assert.equal(a.variante, exp.CONTROLE);
});

// ===========================================================================
// 5. Correções da revisão
// ===========================================================================

test('entrega CREDITO que falha no envio (4xx) devolve o crédito e volta o pedido à fila', async () => {
  process.env.PEDIDOS_GRATIS_LIMITE = '1';
  await criarProfissional({ cpf: CPF });
  await esgotarGratis('p1', 1);
  await creditos.ajusteOperador('p1', 1, 'crédito');
  await registrarEntrada(prisma, '5511999990001', new Date());
  mode = 'message-4xx'; // o envio do telefone falha definitivamente
  const l = await criarLead({ whatsapp: '11955557777' });
  await entregar(l.id); // distribui (CREDITO, consome) e tenta enviar (falha 4xx)
  const d = await prisma.leadDelivery.findFirst({ where: { leadId: l.id } });
  assert.equal(d.estado, 'CANCELADO');
  assert.equal(await saldo(), 1, 'crédito devolvido');
  assert.equal((await prisma.lead.findUnique({ where: { id: l.id } })).deliveryState, 'WAITING_PROFESSIONAL');
  assert.equal(await prisma.creditoMovimento.count({ where: { professionalId: 'p1', tipo: 'ESTORNO' } }), 1);
});

test('entrega CREDITO que expira (7 dias) devolve o crédito', async () => {
  process.env.PEDIDOS_GRATIS_LIMITE = '1';
  await criarProfissional({ cpf: CPF });
  await esgotarGratis('p1', 1);
  await creditos.ajusteOperador('p1', 1, 'crédito');
  const l = await criarLead({ whatsapp: '11955558888' });
  const r = await distribuirLeadModeloNovo(l.id); // CREDITO ENVIANDO (consome), sem outbox
  assert.equal(r.tipo, 'CREDITO');
  assert.equal(await saldo(), 0);
  await prisma.lead.update({ where: { id: l.id }, data: { createdAt: new Date(Date.now() - 9 * 86400000) } });
  await expirarEntregasVencidas();
  assert.equal((await prisma.leadDelivery.findFirst({ where: { leadId: l.id } })).estado, 'EXPIRADO');
  assert.equal(await saldo(), 1, 'crédito devolvido na expiração');
});

test('oferta paga aberta: crédito concedido antes do QUERO ESTE não cobra, entrega por crédito ao mesmo profissional', async () => {
  process.env.PEDIDOS_GRATIS_LIMITE = '1';
  await criarProfissional({ cpf: CPF });
  await esgotarGratis('p1', 1);
  const l = await criarLead({ whatsapp: '11955559999' });
  await distribuirLeadModeloNovo(l.id); // oferta PAGO
  await registrarEntrada(prisma, '5511999990001', new Date());
  await processarOutbox(); // envia a oferta (ofertaEnviadaEm)
  // Crédito chega entre a oferta e o QUERO ESTE (ex.: indicação concluída).
  await creditos.ajusteOperador('p1', 2, 'indicação');
  await webhook('QUERO ESTE', { id: 'q1' });
  assert.equal(paymentPosts().length, 0, 'não cobra: há crédito');
  const d = await prisma.leadDelivery.findFirst({ where: { leadId: l.id } });
  assert.equal(d.tipo, 'CREDITO'); // MESMA entrega convertida (índice único leadId+profId respeitado)
  assert.equal(await saldo(), 1); // 2 concedidos − 1 consumido
  assert.ok(textos().some(t => t.includes('11955559999')), 'telefone entregue por crédito');
});

test('72h: dois CLIENTE NAO RESPONDEU concorrentes creditam no máximo 1 (teto 1/30 dias sob trava)', async () => {
  await criarProfissional({ cpf: CPF });
  const agora = new Date();
  await entregaPaga('p1', new Date(agora.getTime() - 4 * 86400000));
  await entregaPaga('p1', new Date(agora.getTime() - 5 * 86400000));
  await Promise.all([
    creditos.registrarCredito72h(await prof('p1'), agora),
    creditos.registrarCredito72h(await prof('p1'), agora),
  ]);
  assert.equal(await prisma.creditoMovimento.count({ where: { professionalId: 'p1', tipo: 'CREDITO_72H' } }), 1);
  assert.equal(await saldo(), 1);
});

test('indicação: auto-indicação por CPF descoberto depois estorna o crédito', async () => {
  process.env.PERFIL_PUBLICO_ENABLED = 'true';
  await criarProfissional({ id: 'pA', whatsapp: '11999990001', slug: 'joao-eeeee', perfilPublicoOptIn: true, cpf: CPF });
  await criarProfissional({ id: 'pB', whatsapp: '11999990002', indicadoPorProfessionalId: 'pA' }); // ainda sem CPF
  await webhook('PUBLICAR PERFIL', { id: 'pub1', from: '5511999990002' });
  assert.equal(await saldo('pA'), 2); // creditou: CPF do indicado ainda não comparável
  // O indicado informa um CPF igual ao do indicador (auto-indicação por dois números).
  await prisma.professional.update({ where: { id: 'pB' }, data: { cpf: CPF } });
  await creditos.reconciliarIndicacaoPorCpf('pB');
  assert.equal(await saldo('pA'), 0, 'crédito de indicação estornado');
});

function opReq(body, token) {
  return new NextRequest('http://localhost/api/internal/operations', { method: 'POST',
    body: JSON.stringify(body), headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` } });
}

test('ligar_experimento: holdout abaixo de 10% é recusado (garantia do holdout)', async () => {
  process.env.INTERNAL_JOB_TOKEN = 'jobtok';
  delete process.env.OWNER_OPERATIONS_TOKEN;
  const r0 = await operations.POST(opReq({ acao: 'ligar_experimento', chave: 'preco_por_porte', percentualHoldout: 0 }, 'jobtok'));
  assert.equal(r0.status, 400);
  assert.equal((await r0.json()).error, 'holdout_invalido');
  const r10 = await operations.POST(opReq({ acao: 'ligar_experimento', chave: 'preco_por_porte', percentualHoldout: 10 }, 'jobtok'));
  assert.equal(r10.status, 200);
  assert.equal((await prisma.experimento.findUnique({ where: { chave: 'preco_por_porte' } })).percentualHoldout, 10);
});

test('experimento/ajuste exigem o token do DONO quando OWNER_OPERATIONS_TOKEN está definido', async () => {
  process.env.INTERNAL_JOB_TOKEN = 'jobtok';
  process.env.OWNER_OPERATIONS_TOKEN = 'ownertok';
  // Token do worker é recusado para ligar experimento.
  const rJob = await operations.POST(opReq({ acao: 'ligar_experimento', chave: 'preco_por_porte', percentualHoldout: 10 }, 'jobtok'));
  assert.equal(rJob.status, 403);
  assert.equal((await rJob.json()).error, 'requer_token_do_dono');
  // Token do dono liga.
  const rDono = await operations.POST(opReq({ acao: 'ligar_experimento', chave: 'preco_por_porte', percentualHoldout: 10 }, 'ownertok'));
  assert.equal(rDono.status, 200);
  // Ajuste de crédito também exige o dono.
  await criarProfissional({ id: 'pz', whatsapp: '11999990009' });
  const rAjJob = await operations.POST(opReq({ acao: 'ajuste_credito', professionalId: 'pz', delta: 1, motivo: 'x' }, 'jobtok'));
  assert.equal(rAjJob.status, 403);
  const rAjDono = await operations.POST(opReq({ acao: 'ajuste_credito', professionalId: 'pz', delta: 1, motivo: 'x' }, 'ownertok'));
  assert.equal(rAjDono.status, 200);
  assert.equal(await saldo('pz'), 1);
});

test('MEUS PEDIDOS mostra grátis e créditos também para assinante (os dois saldos)', async () => {
  process.env.PEDIDOS_GRATIS_LIMITE = '10';
  await criarProfissional({ cpf: CPF, status: 'assinante' });
  await prisma.billingSubscription.create({ data: { professionalId: 'p1', territorySlug: 'sao-paulo-sp', environment: 'sandbox', state: 'READY', customerId: 'cus_test', subscriptionId: 'sub_p1', activePaymentId: 'pay_p1' } });
  await creditos.ajusteOperador('p1', 3, 'bônus');
  await registrarEntrada(prisma, '5511999990001', new Date());
  await webhook('MEUS PEDIDOS', { id: 'm1' });
  const t = textos().join('\n');
  assert.ok(/Assinatura: ativa/.test(t));
  assert.ok(/Clientes gr[áa]tis: 10 de 10/.test(t), 'mostra grátis mesmo para assinante');
  assert.ok(/3 cr[ée]ditos/.test(t));
});
