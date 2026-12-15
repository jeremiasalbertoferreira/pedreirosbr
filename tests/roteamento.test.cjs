/* eslint-disable @typescript-eslint/no-require-imports -- Harness CJS instala transpiler antes de carregar TS. */
// Fase 9 — roteamento rápido e matching por regra (raio, ofício, disponibilidade, rodízio, 2 h, máx. 5).
// Rede 100% simulada, no estilo de tests/safety.test.cjs. Banco descartável exclusivamente local.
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
const roteamento = require('../src/lib/roteamento.ts');
const { distribuirLeadModeloNovo, expirarOfertasPagas, aceitarOfertaPaga, entregarPagamentoConfirmado } = require('../src/lib/modelo-novo.ts');
const { processarOutbox } = require('../src/lib/outbox.ts');
const { registrarEntrada } = require('../src/lib/contato-whatsapp.ts');
const { paraFormatoInternacional } = require('../src/lib/whatsapp.ts');

function publicRequest(route, body) {
  return new NextRequest('https://pedreirosbr.com.br/api/' + route, { method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'https://pedreirosbr.com.br' }, body: JSON.stringify(body) });
}

const CPF = '52998224725';
let calls, paymentSeq;

beforeEach(async () => {
  await prisma.webhookReceipt.deleteMany();
  await prisma.outboundMessage.deleteMany();
  await prisma.messageDelivery.deleteMany();
  await prisma.contatoWhatsapp.deleteMany();
  await prisma.leadDelivery.deleteMany();
  await prisma.lead.deleteMany();
  await prisma.billingPayment.deleteMany();
  await prisma.billingSubscription.deleteMany();
  await prisma.territory.deleteMany();
  await prisma.creditoMovimento.deleteMany(); await prisma.extraCompra.deleteMany(); await prisma.professional.deleteMany();
  for (const slug of ['sao-paulo-sp', 'guarulhos-sp', 'jundiai-sp']) {
    await prisma.territory.create({ data: { slug, nome: slug, tipo: 'cidade', uf: 'SP' } });
  }
  Object.assign(process.env, {
    WHATSAPP_APP_SECRET: 'test-app-secret', WHATSAPP_PHONE_NUMBER_ID: 'test-phone',
    WHATSAPP_VERIFY_TOKEN: 'test-verify', WHATSAPP_TOKEN: 'test-token',
    ASAAS_ENV: 'sandbox', ASAAS_API_KEY: 'test-key', ASAAS_BILLING_ENABLED: 'true',
    ASAAS_WEBHOOK_TOKEN: 'test-webhook-token', ASAAS_OVERDUE_POLICY: 'pause_cancel_after_7_days',
  });
  delete process.env.OFERTA_VAGA_CIDADE_ENABLED;
  delete process.env.WHATSAPP_TEMPLATE_PEDIDO_DISPONIVEL;
  delete process.env.ROTEAMENTO_RAIO_KM;
  delete process.env.OFERTA_PRAZO_ACEITE_HORAS;
  process.env.PEDIDOS_GRATIS_LIMITE = '10';
  delete process.env.PRECO_POR_CLIENTE_CENTAVOS;
  delete process.env.OWNER_ALERT_WHATSAPP;
  calls = []; paymentSeq = 0;
  const json = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'content-type': 'application/json' } });
  global.fetch = async (url, init) => {
    const u = new URL(url);
    calls.push({ path: u.pathname, host: u.hostname, method: init.method, body: init.body ? JSON.parse(init.body) : null });
    if (u.hostname === 'graph.facebook.com' && u.pathname.endsWith('/messages')) return json({ messages: [{ id: 'out-' + calls.length }] });
    assert.equal(u.hostname, 'api-sandbox.asaas.com');
    if (u.pathname === '/v3/customers' && init.method === 'GET') return json({ data: [], hasMore: false });
    if (u.pathname === '/v3/customers' && init.method === 'POST') return json({ id: 'cus_test' });
    if (u.pathname === '/v3/payments' && init.method === 'POST') { paymentSeq++; return json({ id: 'pay_' + paymentSeq, invoiceUrl: 'https://sandbox.asaas.com/i/pay_' + paymentSeq }); }
    if (/^\/v3\/payments\/[^/]+$/.test(u.pathname) && init.method === 'GET') return json({ id: u.pathname.split('/').pop(), invoiceUrl: 'https://x/' + u.pathname.split('/').pop() });
    if (/^\/v3\/payments\/[^/]+$/.test(u.pathname) && init.method === 'DELETE') return json({ deleted: true, id: u.pathname.split('/').pop() });
    throw new Error('Rede não permitida no teste: ' + init.method + ' ' + u.pathname);
  };
});
after(async () => { await prisma.$disconnect(); });

let leadSeq = 0, profSeq = 0;
async function criarProfissional(extra = {}) {
  profSeq++;
  const id = extra.id || ('p' + profSeq);
  const prof = await prisma.professional.create({ data: {
    id, nome: extra.nome || ('Prof ' + id), whatsapp: extra.whatsapp || ('11999' + String(100000 + profSeq)),
    territorySlug: extra.territorySlug || 'sao-paulo-sp', status: extra.status || 'capturado', verifiedAt: new Date(),
    recebePedidos: extra.recebePedidos !== undefined ? extra.recebePedidos : true, recebePedidosEm: new Date(),
    cpf: extra.cpf || null, perfilOficios: extra.perfilOficios || [],
    disponivelAPartirDe: extra.disponivelAPartirDe || null, disponibilidadeAtualizadaEm: extra.disponibilidadeAtualizadaEm || null,
  } });
  // Abre a janela de 24 h do WhatsApp para o profissional, para o outbox enviar OFERTA/LEAD em texto livre.
  await registrarEntrada(prisma, paraFormatoInternacional(prof.whatsapp));
  return prof;
}
function criarLead(extra = {}) {
  leadSeq++;
  // Alcance congelado na criação (fase 9): por padrão o raio vigente (env), como faz a rota /api/lead.
  const alcanceKm = extra.alcanceKm !== undefined ? extra.alcanceKm : roteamento.raioRoteamentoKm();
  return prisma.lead.create({ data: {
    whatsapp: extra.whatsapp || ('1195555' + String(1000 + leadSeq)), territorySlug: extra.territorySlug || 'sao-paulo-sp',
    servico: 'reboco', origem: 'calculadora', verifiedAt: new Date(), consentAt: new Date(),
    deliveryState: 'WAITING_PROFESSIONAL', resultado: { summary: 'Reboco de parede em teste' }, ...extra, alcanceKm,
  } });
}
// Esgota a cota de grátis do profissional (entregas GRATIS/ENTREGUE confirmadas).
async function esgotarGratis(id) {
  const limite = Number(process.env.PEDIDOS_GRATIS_LIMITE);
  for (let i = 0; i < limite; i++) {
    const l = await criarLead({ whatsapp: '119000' + String(100000 + leadSeq) });
    await prisma.leadDelivery.create({ data: { leadId: l.id, professionalId: id, tipo: 'GRATIS', estado: 'ENTREGUE', entregueEm: new Date() } });
  }
}
const ATIVOS = ['ENVIANDO', 'OFERECIDO', 'AGUARDANDO_PAGAMENTO', 'ENTREGUE'];
const ativasDoLead = (leadId) => prisma.leadDelivery.count({ where: { leadId, estado: { in: ATIVOS } } });
const entregaDoLead = (leadId) => prisma.leadDelivery.findFirst({ where: { leadId }, orderBy: { createdAt: 'desc' } });

// ---------------------------------------------------------------------------
// Helpers de geografia (puros, sem banco)
// ---------------------------------------------------------------------------
test('haversine: vizinha a 39 km entra no raio 40, a 41 km não', () => {
  const base = { lat: -23.5, lon: -46.6 };
  const d39 = roteamento.distanciaKm(base.lat, base.lon, base.lat + 39 / 110.574, base.lon);
  const d41 = roteamento.distanciaKm(base.lat, base.lon, base.lat + 41 / 110.574, base.lon);
  assert.ok(Math.abs(d39 - 39) < 0.5, 'd39 ~ 39 km, veio ' + d39);
  assert.ok(Math.abs(d41 - 41) < 0.5, 'd41 ~ 41 km, veio ' + d41);
  assert.equal(d39 <= 40, true);
  assert.equal(d41 <= 40, false);
});

test('raio: default 40, teto 80, fail-closed', () => {
  assert.equal(roteamento.raioRoteamentoKm({}), 40);
  assert.equal(roteamento.raioRoteamentoKm({ ROTEAMENTO_RAIO_KM: '60' }), 60);
  assert.equal(roteamento.raioRoteamentoKm({ ROTEAMENTO_RAIO_KM: '999' }), 40, 'acima do teto → padrão');
  assert.equal(roteamento.raioRoteamentoKm({ ROTEAMENTO_RAIO_KM: 'abc' }), 40);
});

test('cidadeAtendePedido: mesma cidade sempre; Guarulhos (14 km) no raio 40; Jundiaí (47 km) só em raio maior; Campinas (82 km) fora', () => {
  assert.equal(roteamento.cidadeAtendePedido('sao-paulo-sp', 'sao-paulo-sp', 40), true);
  assert.equal(roteamento.cidadeAtendePedido('guarulhos-sp', 'sao-paulo-sp', 40), true);
  assert.equal(roteamento.cidadeAtendePedido('jundiai-sp', 'sao-paulo-sp', 40), false);
  assert.equal(roteamento.cidadeAtendePedido('jundiai-sp', 'sao-paulo-sp', 60), true);
  assert.equal(roteamento.cidadeAtendePedido('campinas-sp', 'sao-paulo-sp', 80), false);
});

test('oficioCompativel: pedido sem ofício casa; generalista casa; pedreiro casa; senão exige a especialidade', () => {
  assert.equal(roteamento.oficioCompativel(['pintura'], null), true, 'pedido sem ofício');
  assert.equal(roteamento.oficioCompativel([], 'pintura'), true, 'generalista (sem especialidade marcada)');
  assert.equal(roteamento.oficioCompativel(['pedreiro'], 'pintura'), true, 'pedreiro geral casa com tudo');
  assert.equal(roteamento.oficioCompativel(['pintura'], 'pintura'), true);
  assert.equal(roteamento.oficioCompativel(['azulejista'], 'pintura'), false, 'especialidade diferente não casa');
});

test('disponivelParaRoteamento: só barra "a partir de" futuro e fresco; info velha ou passado não barra', () => {
  const agora = new Date('2026-12-08T12:00:00Z');
  const futuro = new Date('2026-12-20T00:00:00Z');
  const passado = new Date('2026-12-01T00:00:00Z');
  assert.equal(roteamento.disponivelParaRoteamento({ disponivelAPartirDe: null, disponibilidadeAtualizadaEm: null }, agora), true);
  assert.equal(roteamento.disponivelParaRoteamento({ disponivelAPartirDe: passado, disponibilidadeAtualizadaEm: agora }, agora), true);
  assert.equal(roteamento.disponivelParaRoteamento({ disponivelAPartirDe: futuro, disponibilidadeAtualizadaEm: agora }, agora), false, 'futuro e fresco → barra');
  const velha = new Date('2026-09-01T00:00:00Z');
  assert.equal(roteamento.disponivelParaRoteamento({ disponivelAPartirDe: futuro, disponibilidadeAtualizadaEm: velha }, agora), true, 'info >30 dias → ignora');
});

// ---------------------------------------------------------------------------
// Seleção de candidatos (com banco)
// ---------------------------------------------------------------------------
test('mesma cidade antes de vizinha: mesmo com um apto na vizinha, entrega ao da mesma cidade', async () => {
  await criarProfissional({ id: 'sp', territorySlug: 'sao-paulo-sp' });
  await criarProfissional({ id: 'gru', territorySlug: 'guarulhos-sp' });
  const lead = await criarLead();
  const r = await distribuirLeadModeloNovo(lead.id);
  assert.equal(r.distribuido, true);
  assert.equal(r.professionalId, 'sp');
});

test('vizinha entra quando não há apto na mesma cidade; fora do alcance não entra', async () => {
  await criarProfissional({ id: 'gru', territorySlug: 'guarulhos-sp' }); // 14 km
  await criarProfissional({ id: 'jun', territorySlug: 'jundiai-sp' });   // 47 km (fora do alcance 40)
  const lead = await criarLead(); // alcance 40
  const r = await distribuirLeadModeloNovo(lead.id);
  assert.equal(r.professionalId, 'gru', 'vizinha dentro do alcance recebe');

  // Guarulhos para de receber: resta só Jundiaí, fora do alcance 40 → sem candidato.
  await prisma.professional.update({ where: { id: 'gru' }, data: { recebePedidos: false } });
  const lead2 = await criarLead({ alcanceKm: 40 });
  const r2 = await distribuirLeadModeloNovo(lead2.id);
  assert.equal(r2.distribuido, false);
  assert.equal(r2.motivo, 'sem_profissional_apto');

  // Um pedido autorizado com alcance 60 (congelado na criação) alcança Jundiaí.
  const lead3 = await criarLead({ alcanceKm: 60 });
  const r3 = await distribuirLeadModeloNovo(lead3.id);
  assert.equal(r3.professionalId, 'jun');
});

test('alcance do pedido na seleção: Jundiaí (47 km) fica fora com alcance 46 e entra com 47', async () => {
  await criarProfissional({ id: 'jun', territorySlug: 'jundiai-sp' }); // ~46.8 km de São Paulo
  const fora = await criarLead({ alcanceKm: 46 });
  assert.equal((await distribuirLeadModeloNovo(fora.id)).motivo, 'sem_profissional_apto');
  const dentro = await criarLead({ alcanceKm: 47 });
  assert.equal((await distribuirLeadModeloNovo(dentro.id)).professionalId, 'jun');
});

test('consentimento do alcance: pedido legado (alcanceKm nulo) só vai à mesma cidade, não à vizinha', async () => {
  await criarProfissional({ id: 'gru', territorySlug: 'guarulhos-sp' }); // 14 km
  const legado = await criarLead({ alcanceKm: null });
  const r = await distribuirLeadModeloNovo(legado.id);
  assert.equal(r.distribuido, false);
  assert.equal(r.motivo, 'sem_profissional_apto', 'pedido antigo fica restrito à própria cidade');
});

test('rodízio: alterna entre dois aptos da mesma cidade', async () => {
  await criarProfissional({ id: 'p-a', territorySlug: 'sao-paulo-sp' });
  await criarProfissional({ id: 'p-b', territorySlug: 'sao-paulo-sp' });
  const destinos = [];
  for (let i = 0; i < 4; i++) {
    const lead = await criarLead();
    const r = await distribuirLeadModeloNovo(lead.id);
    await processarOutbox(); // confirma a entrega grátis (ENTREGUE) e avança o relógio do rodízio
    destinos.push(r.professionalId);
  }
  assert.deepEqual(destinos, ['p-a', 'p-b', 'p-a', 'p-b'], 'alterna justo entre os dois');
});

test('ofício: pedido com ofício só vai a profissional compatível', async () => {
  await criarProfissional({ id: 'pint', territorySlug: 'sao-paulo-sp', perfilOficios: ['pintura'] });
  const lead = await criarLead({ oficio: 'azulejista' });
  const r = await distribuirLeadModeloNovo(lead.id);
  assert.equal(r.distribuido, false, 'nenhum azulejista apto');
  assert.equal(r.motivo, 'sem_profissional_apto');
  // Pedido de pintura casa com o pintor.
  const lead2 = await criarLead({ oficio: 'pintura' });
  const r2 = await distribuirLeadModeloNovo(lead2.id);
  assert.equal(r2.professionalId, 'pint');
});

test('disponibilidade: "a partir de" futuro barra; data no passado não barra', async () => {
  const futuro = new Date(Date.now() + 10 * 86400000);
  await criarProfissional({ id: 'fut', disponivelAPartirDe: futuro, disponibilidadeAtualizadaEm: new Date() });
  const lead = await criarLead();
  const r = await distribuirLeadModeloNovo(lead.id);
  assert.equal(r.distribuido, false, 'indisponível agora');
  // Passa a estar disponível (data no passado).
  await prisma.professional.update({ where: { id: 'fut' }, data: { disponivelAPartirDe: new Date(Date.now() - 86400000) } });
  const r2 = await distribuirLeadModeloNovo(lead.id);
  assert.equal(r2.professionalId, 'fut');
});

// ---------------------------------------------------------------------------
// Oferta paga: 2 h, nunca duas ativas, máximo de 5, primeiro não recebe telefone
// ---------------------------------------------------------------------------
test('oferta sem resposta em 2 h passa ao próximo; primeiro não recebe telefone; nunca duas ativas; máximo de 5', async () => {
  process.env.PEDIDOS_GRATIS_LIMITE = '1';
  const ids = ['pa', 'pb', 'pc', 'pd', 'pe', 'pf'];
  for (const id of ids) { await criarProfissional({ id }); await esgotarGratis(id); }
  const lead = await criarLead();

  const tentados = [];
  for (let i = 0; i < ids.length; i++) {
    const r = await distribuirLeadModeloNovo(lead.id);
    if (i < 5) {
      assert.equal(r.distribuido, true, 'rodada ' + i + ' deve ofertar');
      assert.equal(r.tipo, 'PAGO');
      await processarOutbox(); // envia a OFERTA (sem telefone) e carimba ofertaEnviadaEm
      assert.equal(await ativasDoLead(lead.id), 1, 'nunca mais de uma oferta ativa');
      const ativa = await prisma.leadDelivery.findFirst({ where: { leadId: lead.id, estado: 'OFERECIDO' } });
      assert.ok(ativa, 'há uma oferta OFERECIDO');
      tentados.push(ativa.professionalId);
      // 2 h sem resposta: a oferta expira e o pedido volta à fila.
      await prisma.leadDelivery.update({ where: { id: ativa.id }, data: { ofertaEnviadaEm: new Date(Date.now() - 3 * 3600000) } });
      const liberadas = await expirarOfertasPagas();
      assert.equal(liberadas, 1);
      assert.equal((await prisma.lead.findUnique({ where: { id: lead.id } })).deliveryState, 'WAITING_PROFESSIONAL');
    } else {
      // 6ª rodada: já percorreu 5 profissionais → não vai a mais ninguém.
      assert.equal(r.distribuido, false);
      assert.equal(r.motivo, 'limite_profissionais');
    }
  }
  assert.equal(new Set(tentados).size, 5, 'cinco profissionais distintos, sem repetir');
  // O primeiro NUNCA recebeu o telefone do cliente: nenhuma mensagem LEAD foi para ele.
  const primeiro = await prisma.professional.findUnique({ where: { id: tentados[0] } });
  const leadMsgs = await prisma.outboundMessage.count({ where: { recipient: primeiro.whatsapp, kind: 'LEAD' } });
  assert.equal(leadMsgs, 0, 'o primeiro só recebeu OFERTA, nunca o contato');
  const phoneVazou = calls.some(c => c.host === 'graph.facebook.com' && JSON.stringify(c.body || '').includes(lead.whatsapp));
  assert.equal(phoneVazou, false, 'o telefone do cliente não saiu em nenhuma mensagem');
  // Pedido segue aguardando até expirar nos 7 dias (nunca entregue).
  assert.equal(await ativasDoLead(lead.id), 0);
});

test('rodízio não é furado por assinante: alterna com um profissional no grátis', async () => {
  await criarProfissional({ id: 'p-assin', status: 'assinante', cpf: CPF });
  await prisma.billingSubscription.create({ data: { professionalId: 'p-assin', territorySlug: 'sao-paulo-sp', environment: 'sandbox', state: 'READY', customerId: 'cus', subscriptionId: 'sub_a', activePaymentId: 'pay_a' } });
  await criarProfissional({ id: 'p-gratis' });
  const destinos = [];
  for (let i = 0; i < 4; i++) {
    const lead = await criarLead();
    const r = await distribuirLeadModeloNovo(lead.id);
    await processarOutbox();
    destinos.push(r.professionalId);
  }
  // Se o assinante furasse a fila, receberia os quatro. Com rodízio puro, alterna com o do grátis.
  assert.deepEqual(destinos, ['p-assin', 'p-gratis', 'p-assin', 'p-gratis']);
});

test('QUERO ESTE após o prazo de 2 h: oferta já expirada não cobra e segue ao próximo', async () => {
  process.env.PEDIDOS_GRATIS_LIMITE = '1';
  const prof = await criarProfissional({ id: 'pz', cpf: CPF });
  await esgotarGratis('pz');
  const lead = await criarLead();
  await distribuirLeadModeloNovo(lead.id);
  await processarOutbox();
  const oferta = await prisma.leadDelivery.findFirst({ where: { leadId: lead.id, estado: 'OFERECIDO' } });
  await prisma.leadDelivery.update({ where: { id: oferta.id }, data: { ofertaEnviadaEm: new Date(Date.now() - 3 * 3600000) } });
  const msg = await aceitarOfertaPaga(prof);
  assert.match(msg, /expirou/i);
  const d = await prisma.leadDelivery.findUnique({ where: { id: oferta.id } });
  assert.equal(d.estado, 'EXPIRADO');
  assert.equal(d.paymentId, null, 'nada foi cobrado após o prazo');
  assert.equal(calls.filter(c => c.path === '/v3/payments' && c.method === 'POST').length, 0);
  assert.equal((await prisma.lead.findUnique({ where: { id: lead.id } })).deliveryState, 'WAITING_PROFESSIONAL');
});

test('grátis por profissional: esgotar um mantém o outro da mesma cidade elegível para grátis', async () => {
  process.env.PEDIDOS_GRATIS_LIMITE = '1';
  await criarProfissional({ id: 'g-a' });
  await esgotarGratis('g-a'); // g-a esgotou o grátis
  await criarProfissional({ id: 'g-b' }); // g-b ainda tem grátis
  const lead = await criarLead();
  const r = await distribuirLeadModeloNovo(lead.id);
  assert.equal(r.professionalId, 'g-b', 'o rodízio leva ao que nunca recebeu');
  assert.equal(r.tipo, 'GRATIS', 'a cota grátis é contada por profissional');
});

test('API /api/lead popula o ofício do serviço e o alcance; o roteamento respeita o ofício', async () => {
  const leadRoute = require('../src/app/api/lead/route.ts');
  const input = { whatsapp: '11911112222', territorySlug: 'sao-paulo-sp', uf: 'SP', servico: 'reboco',
    valores: { area: 40, acabamento: 'liso' }, consentVersion: '2026-12-09', quoteConsent: true };
  const resp = await leadRoute.POST(publicRequest('lead', input));
  assert.equal(resp.status, 200);
  const lead = await prisma.lead.findFirst({ where: { whatsapp: '11911112222' } });
  assert.equal(lead.oficio, 'reboco', 'a rota derivou o ofício do serviço');
  assert.equal(lead.alcanceKm, 40, 'a rota congelou o alcance vigente');
  // Simula a confirmação (verificação) e roteia.
  await prisma.lead.update({ where: { id: lead.id }, data: { verifiedAt: new Date(), deliveryState: 'WAITING_PROFESSIONAL' } });
  await criarProfissional({ id: 'so-pintor', perfilOficios: ['pintura'] });
  assert.equal((await distribuirLeadModeloNovo(lead.id)).distribuido, false, 'pintor estrito não atende reboco');
  await criarProfissional({ id: 'rebocador', perfilOficios: ['reboco'] });
  assert.equal((await distribuirLeadModeloNovo(lead.id)).professionalId, 'rebocador');
});

test('índice parcial: nunca duas entregas ativas para o mesmo pedido', async () => {
  await criarProfissional({ id: 'x1' });
  await criarProfissional({ id: 'x2' });
  const lead = await criarLead();
  await prisma.leadDelivery.create({ data: { leadId: lead.id, professionalId: 'x1', tipo: 'GRATIS', estado: 'ENVIANDO' } });
  await assert.rejects(
    prisma.leadDelivery.create({ data: { leadId: lead.id, professionalId: 'x2', tipo: 'GRATIS', estado: 'ENVIANDO' } }),
    'o índice parcial rejeita uma segunda entrega ativa',
  );
});

// ---------------------------------------------------------------------------
// Pagamento após expiração / grátis / travas
// ---------------------------------------------------------------------------
test('Pix pago após expiração da oferta não entrega: vai a REVIEW, sem repassar telefone', async () => {
  process.env.PEDIDOS_GRATIS_LIMITE = '1';
  const prof = await criarProfissional({ id: 'pg', cpf: CPF });
  await esgotarGratis('pg');
  const lead = await criarLead();
  await distribuirLeadModeloNovo(lead.id);
  await processarOutbox();
  // QUERO ESTE: emite o Pix (AGUARDANDO_PAGAMENTO).
  await aceitarOfertaPaga(prof);
  let entrega = await entregaDoLead(lead.id);
  assert.equal(entrega.estado, 'AGUARDANDO_PAGAMENTO');
  assert.ok(entrega.paymentId, 'Pix emitido');
  // Passa das 24 h de pagamento → a oferta expira (cobrança cancelada).
  await prisma.leadDelivery.update({ where: { id: entrega.id }, data: { ofertaEnviadaEm: new Date(Date.now() - 25 * 3600000) } });
  await expirarOfertasPagas();
  entrega = await entregaDoLead(lead.id);
  assert.equal(entrega.estado, 'EXPIRADO');
  // Pagamento confirmado DEPOIS da expiração: não entrega, vai a revisão.
  await entregarPagamentoConfirmado(entrega.id);
  entrega = await prisma.leadDelivery.findUnique({ where: { id: entrega.id } });
  assert.equal(entrega.estado, 'EXPIRADO', 'não vira ENTREGUE');
  assert.equal(entrega.cobrancaEstado, 'REVIEW');
  const leadMsgs = await prisma.outboundMessage.count({ where: { recipient: prof.whatsapp, kind: 'LEAD' } });
  assert.equal(leadMsgs, 0, 'telefone não foi entregue');
});

test('grátis conta por profissional e ninguém é cobrado antes de usar os grátis', async () => {
  process.env.PEDIDOS_GRATIS_LIMITE = '2';
  await criarProfissional({ id: 'g1', cpf: CPF });
  for (let i = 0; i < 2; i++) {
    const lead = await criarLead();
    const r = await distribuirLeadModeloNovo(lead.id);
    assert.equal(r.tipo, 'GRATIS');
    await processarOutbox();
  }
  const gratis = await prisma.leadDelivery.count({ where: { professionalId: 'g1', tipo: 'GRATIS', estado: 'ENTREGUE' } });
  assert.equal(gratis, 2, 'dois grátis confirmados para este profissional');
  const pagamentos = calls.filter(c => c.host === 'api-sandbox.asaas.com' && c.path === '/v3/payments' && c.method === 'POST');
  assert.equal(pagamentos.length, 0, 'nenhuma cobrança emitida enquanto havia grátis');
  // 3º pedido: grátis esgotados → vira OFERTA paga (ainda sem cobrança até QUERO ESTE).
  const lead3 = await criarLead();
  const r3 = await distribuirLeadModeloNovo(lead3.id);
  assert.equal(r3.tipo, 'PAGO');
  assert.equal(calls.filter(c => c.path === '/v3/payments' && c.method === 'POST').length, 0, 'OFERTA não cobra sozinha');
});

test('pedido com mais de 7 dias ou sem consentimento nunca é oferecido (trava única)', async () => {
  await criarProfissional({ id: 'z1' });
  const antigo = await criarLead({ createdAt: new Date(Date.now() - 8 * 86400000) });
  const r1 = await distribuirLeadModeloNovo(antigo.id);
  assert.equal(r1.distribuido, false);
  assert.equal(r1.motivo, 'fora_do_prazo');
  assert.equal(await prisma.leadDelivery.count({ where: { leadId: antigo.id } }), 0);

  const semConsent = await criarLead({ consentAt: null });
  const r2 = await distribuirLeadModeloNovo(semConsent.id);
  assert.equal(r2.distribuido, false);
  assert.equal(r2.motivo, 'sem_consentimento_confirmado');
  assert.equal(await prisma.leadDelivery.count({ where: { leadId: semConsent.id } }), 0);
});
