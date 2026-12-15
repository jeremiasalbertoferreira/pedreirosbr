/* eslint-disable @typescript-eslint/no-require-imports -- Harness CJS instala transpiler antes de carregar as rotas TS. */
// Fase 7 — medição de verdade (tabela Evento, painel, alertas, D+14, CTA, monitor de qualidade do WhatsApp).
// Rede 100% simulada, no estilo de tests/safety.test.cjs e tests/modelo-novo.test.cjs. Banco descartável local.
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
const { distribuirLeadModeloNovo } = require('../src/lib/modelo-novo.ts');
const { processarOutbox } = require('../src/lib/outbox.ts');
const { registrarEntrada } = require('../src/lib/contato-whatsapp.ts');
const { perguntarFechamentosDevidos } = require('../src/lib/metricas/fechamento.ts');
const { processarAlertas } = require('../src/lib/metricas/alertas.ts');
const { monitorarQualidadeWhatsapp, carregarQualidadeWhatsapp, mensagensNaoTransacionaisSuspensas } = require('../src/lib/metricas/whatsapp-qualidade.ts');
const { criarLinkPainel, consumirLinkPainel, sessaoPainelValida } = require('../src/lib/metricas/painel-sessao.ts');
const { resumoPainel } = require('../src/lib/metricas/consultas.ts');
const { QUANTIDADES, padroes } = require('../src/lib/quantidades/index.ts');
const asaas = require('../src/app/api/asaas/webhook/route.ts');

let calls, graphState;
function json(data) { return new Response(JSON.stringify(data), { status: 200 }); }
const CPF = '52998224725';
const OWNER = '5511988887777';

beforeEach(async () => {
  await prisma.webhookReceipt.deleteMany();
  await prisma.outboundMessage.deleteMany();
  await prisma.messageDelivery.deleteMany();
  await prisma.contatoWhatsapp.deleteMany();
  await prisma.verificationRequest.deleteMany();
  await prisma.painelSession.deleteMany();
  await prisma.evento.deleteMany();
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
    INTERNAL_JOB_TOKEN: 'job-token', OWNER_ALERT_WHATSAPP: OWNER,
  });
  delete process.env.OFERTA_VAGA_CIDADE_ENABLED;
  delete process.env.WHATSAPP_TEMPLATE_PEDIDO_DISPONIVEL;
  delete process.env.WHATSAPP_TEMPLATE_FECHAMENTO;
  delete process.env.PEDIDOS_GRATIS_LIMITE;
  for (const k of Object.keys(process.env)) if (k.startsWith('ALERTA_')) delete process.env[k];
  calls = [];
  graphState = { quality: 'GREEN', tier: 'TIER_1K', status: 'CONNECTED', templates: [{ name: 'novo_lead', status: 'APPROVED', category: 'UTILITY' }] };
  global.fetch = async (url, init = {}) => {
    const u = new URL(url);
    const method = init.method || 'GET';
    calls.push({ path: u.pathname, search: u.search, method, body: init.body ? JSON.parse(init.body) : null });
    if (u.hostname === 'graph.facebook.com') {
      if (u.pathname.endsWith('/messages')) return json({ messages: [{ id: 'out-' + calls.length }] });
      if (u.pathname.endsWith('/message_templates')) return json({ data: graphState.templates });
      // Número: quality_rating/messaging_limit_tier/status.
      return json({ quality_rating: graphState.quality, messaging_limit_tier: graphState.tier, status: graphState.status });
    }
    assert.equal(u.hostname, 'api-sandbox.asaas.com');
    if (u.pathname === '/v3/customers') return init.method === 'POST' ? json({ id: 'cus_test' }) : json({ data: [], hasMore: false });
    if (u.pathname === '/v3/payments' && init.method === 'POST') return json({ id: 'pay_x', invoiceUrl: 'https://sandbox.asaas.com/i/pay_x' });
    throw new Error('Rede não permitida no teste: ' + method + ' ' + u.pathname);
  };
  // Zera o cache de processo da suspensão (SystemState vazio ⇒ não suspenso).
  await carregarQualidadeWhatsapp(prisma);
});
after(async () => { await prisma.$disconnect(); });

function sig(raw) { return 'sha256=' + createHmac('sha256', 'test-app-secret').update(raw).digest('hex'); }
function webhook(text, { id = 'wamid-' + Math.random().toString(36).slice(2), from = '5511999990001' } = {}) {
  const body = { object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: {
    metadata: { phone_number_id: 'test-phone' }, messages: [{ id, from, type: 'text', text: { body: text } }],
  } }] }] };
  const raw = JSON.stringify(body);
  return meta.POST(new NextRequest('http://localhost/api/whatsapp/webhook', { method: 'POST', body: raw,
    headers: { 'x-hub-signature-256': sig(raw), 'content-type': 'application/json' } }));
}
function postLead(body) {
  return leadRoute.POST(new NextRequest('http://localhost/api/lead', { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }));
}
function asaasAvulso(event, id, overrides = {}) {
  const body = { id, event, dateCreated: '2026-12-08 12:00:00', payment: { id: 'pay_x', customer: 'cus_test', ...overrides } };
  return asaas.POST(new NextRequest('http://localhost/api/asaas/webhook', { method: 'POST',
    headers: { 'asaas-access-token': 'test-webhook-token' }, body: JSON.stringify(body) }));
}
// Abre a janela de 24h do operador (para os avisos de texto livre poderem ser enfileirados).
const abrirJanelaOperador = () => registrarEntrada(prisma, '5511988887777', new Date());
async function criarProfissional(extra = {}) {
  return prisma.professional.create({ data: {
    id: extra.id || 'p1', nome: extra.nome || 'João Silva', whatsapp: extra.whatsapp || '11999990001',
    territorySlug: extra.territorySlug || 'sao-paulo-sp', status: extra.status || 'capturado', verifiedAt: new Date(),
    recebePedidos: extra.recebePedidos !== undefined ? extra.recebePedidos : true, recebePedidosEm: new Date(), cpf: extra.cpf || null,
  } });
}
let leadSeq = 0;
function criarLead(extra = {}) {
  leadSeq++;
  return prisma.lead.create({ data: {
    whatsapp: extra.whatsapp || ('1195555' + (2000 + leadSeq)), territorySlug: 'sao-paulo-sp', servico: 'reboco',
    origem: 'calculadora', verifiedAt: new Date(), consentAt: new Date(), deliveryState: 'WAITING_PROFESSIONAL',
    resultado: { summary: 'Reboco de parede' }, ...extra,
  } });
}
const entregasDoLead = (leadId) => prisma.leadDelivery.findMany({ where: { leadId } });
async function entregar(leadId) { const r = await distribuirLeadModeloNovo(leadId); await processarOutbox(); return r; }
const textos = () => calls.filter(c => c.path.endsWith('/messages') && c.body?.type === 'text').map(c => c.body.text.body);
const templates = () => calls.filter(c => c.path.endsWith('/messages') && c.body?.type === 'template').map(c => c.body.template);
const eventos = (tipo) => prisma.evento.findMany({ where: tipo ? { tipo } : {} });
// Avisos ao operador ficam na outbox (fora da janela o texto livre não é entregue; o painel é o registro).
const avisosOperador = async () => (await prisma.outboundMessage.findMany({ where: { recipient: '11988887777', kind: 'TEXT' } })).map(m => (m.payload || {}).text || '');

// ---------------------------------------------------------------------------

test('cada etapa do funil grava o evento certo, sem PII; CTA cria lead com resultado e consentimento v2', async () => {
  await criarProfissional({ cpf: CPF }); // apto a receber grátis
  const resp = await postLead({ servico: 'reboco', territorySlug: 'sao-paulo-sp', uf: 'SP', whatsapp: '11955551234',
    valores: { area: 40, acabamento: 'liso' }, quoteConsent: true, origem: 'calculadora_cta', consentVersion: '2026-12-09' });
  const data = await resp.json();
  assert.equal(data.ok, true);
  // Lead criado com origem do CTA, consentimento v2 e snapshot do cálculo (resultado pré-preenchido).
  const lead = await prisma.lead.findFirst({ where: { whatsapp: '11955551234' } });
  assert.equal(lead.origem, 'calculadora_cta');
  assert.equal(lead.consentVersion, '2026-12-09');
  assert.ok(lead.consentAt);
  assert.ok((lead.resultado || {}).summary);
  // pedido_criado gravado, sem telefone nos dados.
  const criado = await eventos('pedido_criado');
  assert.equal(criado.length, 1);
  assert.equal(criado[0].dados.origem, 'calculadora_cta');
  assert.equal(criado[0].leadId, lead.id);

  // Confirma pelo WhatsApp (dono do número autoriza) → verificado + consentido + distribuição (oferta grátis).
  const token = decodeURIComponent(data.verificationUrl.split('text=')[1]).replace('CONFIRMAR ', '').replace(' AUTORIZO CONTATO', '');
  await webhook('CONFIRMAR ' + token + ' AUTORIZO CONTATO', { from: '5511955551234', id: 'conf1' });
  await processarOutbox(); // entrega o telefone ao profissional (grátis) → contato_entregue
  assert.equal((await eventos('pedido_verificado')).length, 1);
  assert.equal((await eventos('pedido_consentido')).length, 1);
  const ofertas = await eventos('oferta_enviada');
  assert.equal(ofertas.length, 1);
  assert.equal(ofertas[0].dados.oferta, 'gratis');
  assert.equal((await eventos('contato_entregue')).length, 1);

  // NENHUM evento guarda PII (telefone do cliente ou do profissional).
  const todos = await eventos();
  const telefones = ['11955551234', '5511955551234', '11999990001'];
  for (const e of todos) {
    const blob = JSON.stringify({ dados: e.dados });
    for (const tel of telefones) assert.ok(!blob.includes(tel), `evento ${e.tipo} não pode conter telefone`);
  }
});

test('falha ao gravar evento NÃO quebra o pedido', async () => {
  const original = prisma.evento.create;
  prisma.evento.create = async () => { throw new Error('falha simulada de telemetria'); };
  try {
    const resp = await postLead({ servico: 'reboco', territorySlug: 'sao-paulo-sp', uf: 'SP', whatsapp: '11955559999',
      valores: { area: 40, acabamento: 'liso' }, quoteConsent: true, origem: 'calculadora', consentVersion: '2026-12-09' });
    const data = await resp.json();
    assert.equal(data.ok, true, 'o pedido é criado mesmo com a telemetria falhando');
    assert.ok(await prisma.lead.findFirst({ where: { whatsapp: '11955559999' } }));
  } finally {
    prisma.evento.create = original;
  }
  // Nenhum evento gravado (a gravação falhou), mas o lead existe.
  assert.equal((await eventos('pedido_criado')).length, 0);
});

test('D+14: uma pergunta por entrega; só com janela ou modelo; FECHOU 1500 grava 150000; resposta repetida não duplica', async () => {
  const prof = await criarProfissional({ cpf: CPF });
  const lead = await prisma.lead.create({ data: { whatsapp: '11955551111', territorySlug: 'sao-paulo-sp', servico: 'reboco',
    origem: 'calculadora', verifiedAt: new Date(), consentAt: new Date(), deliveryState: 'DELIVERED', resultado: { summary: 'Reboco de parede' } } });
  const entregueEm = new Date(Date.now() - 15 * 86400000);
  const d = await prisma.leadDelivery.create({ data: { leadId: lead.id, professionalId: prof.id, tipo: 'GRATIS', estado: 'ENTREGUE', entregueEm } });

  // Fora da janela e SEM modelo: registra PENDENTE, não envia.
  assert.equal(await perguntarFechamentosDevidos(prisma), 0);
  assert.equal((await prisma.leadDelivery.findUnique({ where: { id: d.id } })).fechamentoEstado, 'PENDENTE');
  assert.equal(textos().filter(t => t.includes('fechou')).length, 0);

  // Com o modelo configurado: envia por template, UMA vez.
  process.env.WHATSAPP_TEMPLATE_FECHAMENTO = 'fechamento_servico';
  assert.equal(await perguntarFechamentosDevidos(prisma), 1);
  assert.equal(templates().filter(t => t.name === 'fechamento_servico').length, 1);
  assert.equal((await prisma.leadDelivery.findUnique({ where: { id: d.id } })).fechamentoEstado, 'PERGUNTADO');
  // Não repete.
  assert.equal(await perguntarFechamentosDevidos(prisma), 0);
  assert.equal(templates().filter(t => t.name === 'fechamento_servico').length, 1);

  // Resposta FECHOU 1500 → 150000 centavos + evento fechamento_respondido.
  await webhook('FECHOU 1500', { from: '5511999990001', id: 'f1' });
  const dep = await prisma.leadDelivery.findUnique({ where: { id: d.id } });
  assert.equal(dep.fechamentoEstado, 'RESPONDIDO');
  assert.equal(dep.fechamentoResposta, 'FECHOU');
  assert.equal(dep.fechamentoValorCentavos, 150000);
  const resp = await eventos('fechamento_respondido');
  assert.equal(resp.length, 1);
  assert.equal(resp[0].valorCentavos, 150000);
  assert.equal(resp[0].dados.resposta, 'FECHOU');
  // Resposta repetida não duplica.
  await webhook('FECHOU 2000', { from: '5511999990001', id: 'f2' });
  assert.equal((await eventos('fechamento_respondido')).length, 1);
  assert.equal((await prisma.leadDelivery.findUnique({ where: { id: d.id } })).fechamentoValorCentavos, 150000);
});

test('D+14 dentro da janela usa texto livre (sem modelo)', async () => {
  const prof = await criarProfissional({ cpf: CPF });
  const lead = await prisma.lead.create({ data: { whatsapp: '11955552222', territorySlug: 'sao-paulo-sp', servico: 'muro',
    origem: 'calculadora', verifiedAt: new Date(), consentAt: new Date(), deliveryState: 'DELIVERED', resultado: { summary: 'Muro de bloco' } } });
  await prisma.leadDelivery.create({ data: { leadId: lead.id, professionalId: prof.id, tipo: 'GRATIS', estado: 'ENTREGUE', entregueEm: new Date(Date.now() - 15 * 86400000) } });
  await registrarEntrada(prisma, '5511999990001', new Date()); // janela aberta
  assert.equal(await perguntarFechamentosDevidos(prisma), 1);
  assert.ok(textos().some(t => t.toLowerCase().includes('fechou')));
});

test('Painel: sessão inválida não vale; link é de uso único; só o operador dono recebe link ao mandar PAINEL', async () => {
  assert.equal(await sessaoPainelValida(undefined), false);
  assert.equal(await sessaoPainelValida('x'.repeat(48)), false);

  // Link de uso único.
  const url = await criarLinkPainel(OWNER);
  const token = url.split('t=')[1];
  const s1 = await consumirLinkPainel(token);
  assert.ok(s1 && s1.cookie);
  assert.equal(await consumirLinkPainel(token), null, 'segundo uso do link é recusado');
  assert.equal(await sessaoPainelValida(s1.cookie), true);

  // Outro número que manda PAINEL NÃO gera link novo.
  const antes = await prisma.verificationRequest.count({ where: { kind: 'PAINEL' } });
  await webhook('PAINEL', { from: '5511999990001', id: 'pn1' });
  assert.equal(await prisma.verificationRequest.count({ where: { kind: 'PAINEL' } }), antes, 'não-dono não gera link');
  assert.equal(textos().filter(t => t.includes('/admin/painel/entrar')).length, 0);

  // O operador dono recebe o link (texto livre, janela aberta pela própria mensagem).
  await webhook('PAINEL', { from: OWNER, id: 'pn2' });
  assert.equal(await prisma.verificationRequest.count({ where: { kind: 'PAINEL' } }), antes + 1, 'dono gera link');
  assert.ok(textos().some(t => t.includes('/admin/painel/entrar')));
});

test('Monitor: RED suspende só as mensagens não transacionais (D+14), mantendo entrega de contato', async () => {
  await abrirJanelaOperador(); // janela aberta → o aviso de texto livre pode ser enfileirado
  graphState.quality = 'RED';
  await monitorarQualidadeWhatsapp(prisma);
  assert.equal(mensagensNaoTransacionaisSuspensas(), true);
  assert.ok((await avisosOperador()).some(t => t.includes('VERMELHO')), 'operador avisado da qualidade RED');

  // D+14 (não transacional) NÃO sai com RED, mesmo com janela aberta.
  const prof = await criarProfissional({ cpf: CPF });
  const lead = await prisma.lead.create({ data: { whatsapp: '11955553333', territorySlug: 'sao-paulo-sp', servico: 'reboco',
    origem: 'calculadora', verifiedAt: new Date(), consentAt: new Date(), deliveryState: 'DELIVERED', resultado: { summary: 'Reboco' } } });
  const d = await prisma.leadDelivery.create({ data: { leadId: lead.id, professionalId: prof.id, tipo: 'GRATIS', estado: 'ENTREGUE', entregueEm: new Date(Date.now() - 15 * 86400000) } });
  await registrarEntrada(prisma, '5511999990001', new Date());
  const antes = textos().length;
  assert.equal(await perguntarFechamentosDevidos(prisma), 0);
  assert.equal(textos().length, antes, 'nenhuma pergunta D+14 enviada sob RED');
  assert.equal((await prisma.leadDelivery.findUnique({ where: { id: d.id } })).fechamentoEstado, null);

  // Entrega de contato (transacional) continua funcionando sob RED.
  const novo = await prisma.lead.create({ data: { whatsapp: '11955554444', territorySlug: 'sao-paulo-sp', servico: 'reboco',
    origem: 'calculadora', verifiedAt: new Date(), consentAt: new Date(), deliveryState: 'WAITING_PROFESSIONAL', resultado: { summary: 'Reboco' } } });
  await distribuirLeadModeloNovo(novo.id);
  await processarOutbox();
  assert.equal((await prisma.leadDelivery.findFirst({ where: { leadId: novo.id } })).estado, 'ENTREGUE', 'contato entregue mesmo sob RED');
});

test('Alertas: dispara uma vez na mudança, respeita o mínimo de amostra, não repete', async () => {
  // Abaixo do mínimo de cadastros (padrão 20): nenhum alerta de publicação, mesmo com 0% publicado.
  for (let i = 0; i < 5; i++) await criarProfissional({ id: 'a' + i, whatsapp: '119000000' + (10 + i), recebePedidos: false });
  const r1 = await processarAlertas(prisma);
  assert.equal(r1.ativados.includes('publicacao'), false, 'amostra insuficiente não dispara');

  // Atinge o mínimo de cadastros com 0 publicado: dispara uma vez.
  for (let i = 5; i < 20; i++) await criarProfissional({ id: 'a' + i, whatsapp: '119000000' + (10 + i), recebePedidos: false });
  await abrirJanelaOperador(); // janela aberta → o aviso de texto livre pode ser enfileirado
  const r2 = await processarAlertas(prisma);
  assert.equal(r2.ativados.includes('publicacao'), true, 'dispara ao cruzar o limiar');
  assert.ok((await avisosOperador()).some(t => t.includes('Publicação de perfis baixa')), 'operador avisado uma vez');

  // Não repete: segunda avaliação sem mudança não reativa.
  const r3 = await processarAlertas(prisma);
  assert.equal(r3.ativados.includes('publicacao'), false, 'não repete sem mudança de estado');
});

test('entrega grátis grava contato_entregue NA CIDADE certa; mediana até o aceite é calculada', async () => {
  process.env.PEDIDOS_GRATIS_LIMITE = '1';
  await criarProfissional({ cpf: CPF }); // p1
  // 1º grátis: entregue → contato_entregue com a cidade do pedido (fluxo dominante).
  const l1 = await criarLead();
  await entregar(l1.id);
  const entregues = await eventos('contato_entregue');
  assert.equal(entregues.length, 1);
  assert.equal(entregues[0].territorySlug, 'sao-paulo-sp', 'contato_entregue grátis precisa da cidade');
  assert.equal(entregues[0].dados.oferta, 'gratis');

  // 2º pedido → oferta paga. Envia a oferta (janela aberta) e aceita (QUERO ESTE) → par envio↔aceite.
  const l2 = await criarLead();
  await distribuirLeadModeloNovo(l2.id);
  await registrarEntrada(prisma, '5511999990001', new Date()); // janela do profissional
  await processarOutbox(); // envia a OFERTA → grava oferta_enviada (paga) com deliveryId
  const [oferta] = await entregasDoLead(l2.id);
  const enviadas = await eventos('oferta_enviada');
  assert.ok(enviadas.some(e => e.deliveryId === oferta.id && e.dados.oferta === 'paga'), 'oferta_enviada paga precisa do deliveryId');
  await webhook('QUERO ESTE', { id: 'q-med', from: '5511999990001' });
  const aceites = await eventos('oferta_aceita');
  assert.ok(aceites.some(e => e.deliveryId === oferta.id), 'oferta_aceita precisa do mesmo deliveryId');

  // Painel: a mediana "até o aceite" (par envio↔aceite por deliveryId) deixa de ser nula; a cidade tem entrega.
  const r = await resumoPainel(prisma, 30);
  assert.notEqual(r.total.medianaAceiteSeg, null, 'mediana até o aceite deve existir');
  const sp = r.cidades.find(c => c.cidade === 'sao-paulo-sp');
  assert.ok(sp && sp.entregas >= 1, 'a cidade real precisa contabilizar a entrega');
  assert.equal(r.cidades.find(c => c.cidade === '_sem_cidade'), undefined, 'nenhuma entrega cai em (sem cidade)');
});

test('CTA exige aceite v2 e cidade; calculadora de quantidade também abre o pedido pré-preenchido', async () => {
  // CTA sem consentimento → recusado (não vira pedido pelo CTA).
  const semAceite = await postLead({ servico: 'reboco', territorySlug: 'sao-paulo-sp', uf: 'SP', whatsapp: '11955558881',
    valores: { area: 40, acabamento: 'liso' }, quoteConsent: false, origem: 'calculadora_cta', consentVersion: '2026-12-09' });
  assert.equal(semAceite.status, 400);
  // CTA com aceite + cidade → cria o pedido com origem calculadora_cta e consentimento v2.
  const comAceite = await postLead({ servico: 'reboco', territorySlug: 'sao-paulo-sp', uf: 'SP', whatsapp: '11955558882',
    valores: { area: 40, acabamento: 'liso' }, quoteConsent: true, origem: 'calculadora_cta', consentVersion: '2026-12-09' });
  assert.equal((await comAceite.json()).ok, true);
  const leadCta = await prisma.lead.findFirst({ where: { whatsapp: '11955558882' } });
  assert.equal(leadCta.origem, 'calculadora_cta');
  assert.equal(leadCta.consentVersion, '2026-12-09');
  assert.ok(leadCta.consentAt);

  // Calculadora de QUANTIDADE: CTA abre o pedido; o servidor refaz a conta e cria o lead.
  const q = QUANTIDADES[0];
  const rq = await postLead({ tipoCalc: 'quantidade', quantidadeSlug: q.slug, territorySlug: 'sao-paulo-sp', uf: 'SP',
    whatsapp: '11955558883', valores: padroes(q), quoteConsent: true, origem: 'calculadora_cta', consentVersion: '2026-12-09' });
  assert.equal((await rq.json()).ok, true);
  const leadQ = await prisma.lead.findFirst({ where: { whatsapp: '11955558883' } });
  assert.equal(leadQ.servico, q.slug);
  assert.equal(leadQ.origem, 'calculadora_cta');
  assert.ok((leadQ.resultado || {}).summary, 'o resultado da quantidade fica pré-preenchido no pedido');
});

test('receita (pagamento_confirmado) é gravada UMA vez por pagamento, mesmo com CONFIRMED + RECEIVED', async () => {
  process.env.PEDIDOS_GRATIS_LIMITE = '1';
  await criarProfissional({ cpf: CPF });
  await entregar((await criarLead()).id); // consome o grátis
  const l2 = await criarLead();
  await distribuirLeadModeloNovo(l2.id);
  await registrarEntrada(prisma, '5511999990001', new Date());
  await processarOutbox();            // envia a oferta paga
  await webhook('QUERO ESTE', { id: 'q-rev', from: '5511999990001' }); // emite a cobrança (pay_x)
  const [oferta] = await entregasDoLead(l2.id);
  assert.equal(oferta.cobrancaEstado, 'EMITIDA');
  const valor = oferta.valorCentavos;
  // Dois webhooks do MESMO pagamento (ids diferentes): CONFIRMED depois RECEIVED.
  await asaasAvulso('PAYMENT_CONFIRMED', 'wh-1', { externalReference: oferta.id, value: valor / 100 });
  await asaasAvulso('PAYMENT_RECEIVED', 'wh-2', { externalReference: oferta.id, value: valor / 100 });
  const receita = await eventos('pagamento_confirmado');
  assert.equal(receita.length, 1, 'receita contada uma única vez por pagamento');
  assert.equal(receita[0].valorCentavos, valor);
});
