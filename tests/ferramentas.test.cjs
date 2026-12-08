/* eslint-disable @typescript-eslint/no-require-imports -- Harness CJS instala transpiler antes de carregar as rotas TS/TSX. */
// Fase 10 — Ferramentas do pedreiro: link pessoal /ir (contato PRÓPRIO, sempre grátis), orçamento em PDF e
// oferta do Pro no onboarding. Rede 100% simulada. Banco descartável exclusivamente local.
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
for (const ext of ['.ts', '.tsx']) require.extensions[ext] = (mod, file) => {
  mod._compile(ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true,
  } }).outputText, file);
};
process.env.OFICIO_SLUG = 'pedreiro';

const { NextRequest } = require('next/server');
const { prisma } = require('../src/lib/db.ts');
const metaWebhook = require('../src/app/api/whatsapp/webhook/route.ts');
const proprioRoute = require('../src/app/api/lead/proprio/route.ts');
const nominalRoute = require('../src/app/api/lead/nominal/route.ts');
const { distribuirLeadModeloNovo } = require('../src/lib/modelo-novo.ts');
const { processarOutbox } = require('../src/lib/outbox.ts');
const { registrarEntrada } = require('../src/lib/contato-whatsapp.ts');
const { buscarPerfilPublico } = require('../src/lib/perfil-publico/dados.ts');
const { criarOrcamentoPdf, rodapeOrcamento, totalDoOrcamento, itensDoOrcamento } = require('../src/lib/orcamento-pdf.ts');
const { ofertaProTexto } = require('../src/lib/proposta.ts');
const { textoAnuncioPronto, urlLinkPessoal, svgCartaoAnuncio } = require('../src/lib/perfil-publico/anuncio.ts');

const CPF = '52998224725';
let calls;

beforeEach(async () => {
  await prisma.webhookReceipt.deleteMany();
  await prisma.requestLimit.deleteMany();
  await prisma.outboundMessage.deleteMany();
  await prisma.messageDelivery.deleteMany();
  await prisma.contatoWhatsapp.deleteMany();
  await prisma.verificationRequest.deleteMany();
  await prisma.leadDelivery.deleteMany();
  await prisma.lead.deleteMany();
  await prisma.billingPayment.deleteMany();
  await prisma.billingSubscription.deleteMany();
  await prisma.evento.deleteMany();
  await prisma.territory.deleteMany();
  await prisma.professional.deleteMany();
  await prisma.territory.create({ data: { slug: 'sao-paulo-sp', nome: 'São Paulo', tipo: 'cidade', uf: 'SP', assinaturaAtiva: true } });
  Object.assign(process.env, {
    WHATSAPP_APP_SECRET: 'test-app-secret', WHATSAPP_PHONE_NUMBER_ID: 'test-phone',
    WHATSAPP_VERIFY_TOKEN: 'test-verify', WHATSAPP_TOKEN: 'test-token',
    ASAAS_ENV: 'sandbox', ASAAS_API_KEY: 'test-key', ASAAS_BILLING_ENABLED: 'true',
    PERFIL_PUBLICO_ENABLED: 'true',
  });
  delete process.env.PEDIDOS_GRATIS_LIMITE;
  delete process.env.OWNER_ALERT_WHATSAPP;
  delete process.env.COBRANCA_DISJUNTOR_PAUSADA;
  delete process.env.MODELO_POR_CLIENTE_ATIVO;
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
  await prisma.outboundMessage.deleteMany();
  await prisma.leadDelivery.deleteMany();
  await prisma.lead.deleteMany();
  await prisma.billingPayment.deleteMany();
  await prisma.billingSubscription.deleteMany();
  await prisma.evento.deleteMany();
  await prisma.verificationRequest.deleteMany();
  await prisma.professional.deleteMany();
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
  return metaWebhook.POST(new NextRequest('http://localhost/api/whatsapp/webhook', { method: 'POST', body: raw,
    headers: { 'x-hub-signature-256': sig(raw), 'content-type': 'application/json' } }));
}
const texto = (body, opts) => webhook({ type: 'text', text: { body } }, opts);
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
    servico: 'orcamento', origem: extra.origem || 'link_pedreiro', verifiedAt: new Date(), consentAt: new Date(),
    deliveryState: 'WAITING_PROFESSIONAL', resultado: { summary: 'Pedido de orçamento em teste' }, ...extra,
  } });
}
async function esgotarGratis(id, limite) {
  for (let i = 0; i < limite; i++) {
    const l = await criarLead({ origem: 'calculadora' });
    await prisma.leadDelivery.create({ data: { leadId: l.id, professionalId: id, tipo: 'GRATIS', estado: 'ENTREGUE', entregueEm: new Date() } });
  }
}
async function entregar(leadId) { const r = await distribuirLeadModeloNovo(leadId); await processarOutbox(); return r; }
const chamadasAsaas = () => calls.filter(c => c.host.includes('asaas'));

// ---------------------------------------------------------------------------
// 1) Contato PRÓPRIO pelo link /ir
// ---------------------------------------------------------------------------
test('contato PRÓPRIO: vai ao dono do link, é grátis, NÃO cobra e NÃO consome os clientes grátis', async () => {
  process.env.PEDIDOS_GRATIS_LIMITE = '2';
  await criarProfissional({ cpf: CPF, perfilPublicoOptIn: true, perfilPublicoOptInEm: new Date(), slug: 'joao-ir111', perfilBio: 'Pedreiro há 10 anos.' });
  await esgotarGratis('p1', 2); // grátis esgotados; com cobrança LIGADA, um pedido comum viraria oferta PAGA
  await registrarEntrada(prisma, '5511999990001', new Date()); // janela aberta: entrega em texto livre

  const lead = await criarLead({ origem: 'link_pedreiro', preferredProfessionalId: 'p1', whatsapp: '11955550010' });
  const r = await entregar(lead.id);
  assert.equal(r.tipo, 'PROPRIO');
  assert.equal(r.professionalId, 'p1');

  const entregas = await prisma.leadDelivery.findMany({ where: { leadId: lead.id } });
  assert.equal(entregas.length, 1);
  assert.equal(entregas[0].tipo, 'PROPRIO');
  assert.equal(entregas[0].estado, 'ENTREGUE');
  assert.equal(entregas[0].valorCentavos, null, 'contato próprio nunca tem valor cobrado');
  assert.equal(await prisma.leadDelivery.count({ where: { professionalId: 'p1', tipo: 'PAGO' } }), 0, 'não vira oferta paga');
  assert.equal(await prisma.leadDelivery.count({ where: { professionalId: 'p1', tipo: 'GRATIS', estado: 'ENTREGUE' } }), 2, 'grátis consumidos continuam 2 (PROPRIO não conta)');
  assert.equal(chamadasAsaas().length, 0, 'nenhuma cobrança no Asaas');
  const msg = textosEnviados().find(t => t.includes('11955550010'));
  assert.ok(msg, 'o telefone do cliente foi entregue ao dono do link');
  assert.match(msg, /link pessoal/, 'a nota explica que é um contato trazido pelo próprio profissional');
  // Funil registra o contato entregue como "proprio".
  const ev = await prisma.evento.findFirst({ where: { tipo: 'contato_entregue', professionalId: 'p1' } });
  assert.ok(ev && ev.dados && ev.dados.oferta === 'proprio');
});

test('contato PRÓPRIO: nomeado indisponível (PARAR PEDIDOS) pergunta ao cliente; nunca vai a outro sem SIM', async () => {
  await criarProfissional({ cpf: CPF, perfilPublicoOptIn: true, perfilPublicoOptInEm: new Date(), slug: 'joao-ir222', recebePedidos: false });
  await criarProfissional({ id: 'p2', whatsapp: '11999990002', cpf: CPF });
  const lead = await criarLead({ origem: 'link_pedreiro', preferredProfessionalId: 'p1', whatsapp: '11955550020' });
  const r = await distribuirLeadModeloNovo(lead.id);
  assert.equal(r.distribuido, false);
  const l = await prisma.lead.findUnique({ where: { id: lead.id } });
  assert.equal(l.nominalFallback, 'PERGUNTADO');
  assert.equal(await prisma.leadDelivery.count({ where: { leadId: lead.id } }), 0, 'nada vai a outro sem o SIM do cliente');
});

test('a rota /ir (proprio) grava origem link_pedreiro; a nominal comum grava perfil_nominal (API comum não cria PROPRIO)', async () => {
  await criarProfissional({ perfilPublicoOptIn: true, perfilPublicoOptInEm: new Date(), slug: 'joao-ir333', perfilBio: 'Pedreiro.' });
  const post = (route, slug) => route.POST(new NextRequest('http://localhost/api/lead/x', {
    method: 'POST', body: JSON.stringify({ slug, whatsapp: '11955550030', descricao: 'muro de 20m', quoteConsent: true, consentVersion: '2026-12-09' }),
    headers: { 'content-type': 'application/json' },
  }));
  const r1 = await (await post(proprioRoute, 'joao-ir333')).json();
  assert.equal(r1.ok, true);
  const proprio = await prisma.lead.findFirst({ where: { origem: 'link_pedreiro' } });
  assert.ok(proprio && proprio.preferredProfessionalId === 'p1');

  const r2 = await (await post(nominalRoute, 'joao-ir333')).json();
  assert.equal(r2.ok, true);
  const nominal = await prisma.lead.findFirst({ where: { origem: 'perfil_nominal' } });
  assert.ok(nominal && nominal.preferredProfessionalId === 'p1');
  assert.equal(await prisma.lead.count({ where: { origem: 'link_pedreiro' } }), 1, 'só a rota /ir cria link_pedreiro');

  // Um pedido NOMINAL (origem perfil_nominal) ao próprio nomeado é GRATIS, nunca PROPRIO.
  await prisma.lead.update({ where: { id: nominal.id }, data: { verifiedAt: new Date(), deliveryState: 'WAITING_PROFESSIONAL' } });
  const r3 = await distribuirLeadModeloNovo(nominal.id);
  assert.equal(r3.tipo, 'GRATIS');
});

test('perfil não publicado: a rota /ir responde 404 e a página não encontra o perfil', async () => {
  await criarProfissional({ perfilPublicoOptIn: false, slug: 'zeca-unp11', perfilBio: 'Rascunho' });
  const res = await proprioRoute.POST(new NextRequest('http://localhost/api/lead/proprio', {
    method: 'POST', body: JSON.stringify({ slug: 'zeca-unp11', whatsapp: '11955550040', quoteConsent: true, consentVersion: '2026-12-09' }),
    headers: { 'content-type': 'application/json' },
  }));
  assert.equal(res.status, 404);
  assert.equal(await buscarPerfilPublico('zeca-unp11'), null, 'a página /ir chama notFound quando o perfil não está publicado');
});

test('invariante: pedido comum (origem calculadora) com grátis segue GRATIS; esgotado vira oferta PAGA', async () => {
  process.env.PEDIDOS_GRATIS_LIMITE = '1';
  await criarProfissional({ cpf: CPF });                                   // p1 com grátis disponível
  await criarProfissional({ id: 'p2', whatsapp: '11999990002', cpf: CPF }); // p2 com grátis esgotado
  await esgotarGratis('p2', 1);
  const comGratis = await criarLead({ origem: 'calculadora', whatsapp: '11955550098' });
  assert.equal((await distribuirLeadModeloNovo(comGratis.id)).tipo, 'GRATIS');
  // p1 pegou o grátis acima; para p2 (grátis esgotado, cobrança ligada) o próximo vira oferta PAGA.
  await prisma.professional.update({ where: { id: 'p1' }, data: { recebePedidos: false } }); // só p2 recebe
  const depois = await criarLead({ origem: 'calculadora', whatsapp: '11955550099' });
  assert.equal((await distribuirLeadModeloNovo(depois.id)).tipo, 'PAGO');
});

// ---------------------------------------------------------------------------
// 2) Comandos MEU LINK e ORCAMENTO
// ---------------------------------------------------------------------------
test('MEU LINK devolve o link /ir e um texto pronto quando o perfil está publicado; registra evento', async () => {
  await criarProfissional({ perfilPublicoOptIn: true, perfilPublicoOptInEm: new Date(), slug: 'joao-ir444', perfilBio: 'Pedreiro.' });
  await registrarEntrada(prisma, '5511999990001', new Date());
  await texto('MEU LINK');
  await processarOutbox();
  const msgs = textosEnviados();
  assert.ok(msgs.some(t => t.includes('/ir/joao-ir444')), 'manda o link pessoal');
  assert.ok(msgs.some(t => /texto pronto/i.test(t)), 'manda texto pronto para compartilhar');
  assert.equal(await prisma.evento.count({ where: { tipo: 'link_pedreiro_gerado', professionalId: 'p1' } }), 1);
});

test('MEU LINK sem perfil publicado orienta a publicar antes (sem link /ir)', async () => {
  await criarProfissional({ perfilPublicoOptIn: false });
  await registrarEntrada(prisma, '5511999990001', new Date());
  await texto('MEU LINK');
  await processarOutbox();
  const msgs = textosEnviados();
  assert.ok(msgs.some(t => /PUBLICAR PERFIL/i.test(t)));
  assert.ok(!msgs.some(t => t.includes('/ir/')), 'não há link pessoal antes de publicar');
});

test('ORCAMENTO devolve o link mágico da área logada', async () => {
  await criarProfissional({ perfilPublicoOptIn: true, perfilPublicoOptInEm: new Date(), slug: 'joao-ir555', perfilBio: 'Pedreiro.' });
  await registrarEntrada(prisma, '5511999990001', new Date());
  await texto('ORCAMENTO');
  await processarOutbox();
  assert.ok(textosEnviados().some(t => /\/pedreiro\/editar\/entrar\?t=/.test(t)), 'manda o link mágico');
  assert.equal(await prisma.verificationRequest.count({ where: { kind: 'PERFIL_EDIT' } }), 1);
});

// ---------------------------------------------------------------------------
// 3) PDF de orçamento (teste unitário do gerador)
// ---------------------------------------------------------------------------
test('PDF: os valores de mão de obra vêm SÓ do input; o total nunca é inventado', () => {
  const base = [
    { descricao: 'Mão de obra', quantidade: 1, unidade: 'vb', valorUnitario: 0 },
    { descricao: 'Cimento', quantidade: 10, unidade: 'sacos', valorUnitario: 0 },
  ];
  // Sem valor digitado, total é zero (materiais da calculadora não trazem preço).
  assert.equal(totalDoOrcamento(base), 0);
  // Só o que o pedreiro digita entra no total.
  const comValor = [
    { descricao: 'Mão de obra', quantidade: 1, unidade: 'vb', valorUnitario: 1500 },
    { descricao: 'Cimento', quantidade: 10, unidade: 'sacos', valorUnitario: 42 },
  ];
  assert.equal(totalDoOrcamento(comValor), 1920);
  const { total } = criarOrcamentoPdf({ profissional: 'João', whatsapp: '', cliente: '', local: '', validade: '15 dias', obs: '', dominio: 'pedreirosbr.com.br', itens: comValor, oficios: ['Pedreiro (geral)'], perfilUrl: 'https://pedreirosbr.com.br/pedreiro/joao-ir' });
  assert.equal(total, 1920, 'o total do PDF é a soma só dos valores digitados');
  // Itens sem descrição nem valor são descartados (não entram no PDF).
  assert.equal(itensDoOrcamento([{ descricao: '', quantidade: 1, unidade: 'vb', valorUnitario: 0 }, ...comValor]).length, 2);
});

test('PDF: o rodapé cita o PedreirosBR, o link do perfil e deixa claro que o orçamento é do profissional', () => {
  const comPerfil = rodapeOrcamento({ dominio: 'pedreirosbr.com.br', perfilUrl: 'https://pedreirosbr.com.br/pedreiro/joao-ir' });
  assert.match(comPerfil, /Feito no PedreirosBR/);
  assert.match(comPerfil, /pedreiro\/joao-ir/);
  assert.match(comPerfil, /orçamento do profissional/);
  // Uso público (sem perfil) mantém o rodapé de sempre, também responsabilizando o profissional.
  const semPerfil = rodapeOrcamento({ dominio: 'pedreirosbr.com.br' });
  assert.match(semPerfil, /pedreirosbr\.com\.br/);
  assert.match(semPerfil, /profissional/);
});

// ---------------------------------------------------------------------------
// 4) Oferta do Pro: só com a cobrança ativa
// ---------------------------------------------------------------------------
test('oferta do Pro só aparece com a cobrança ATIVA (pausada ou em implantação não oferece)', () => {
  const ativa = ofertaProTexto({ ASAAS_BILLING_ENABLED: 'true', ASAAS_API_KEY: 'k', ASAAS_ENV: 'sandbox' });
  assert.match(ativa, /Pro/);
  assert.match(ativa, /ASSINAR/);
  // Implantação (cobrança não configurada): nada.
  assert.equal(ofertaProTexto({}), '');
  // Pausada pelo disjuntor duro: nada.
  assert.equal(ofertaProTexto({ ASAAS_BILLING_ENABLED: 'true', ASAAS_API_KEY: 'k', ASAAS_ENV: 'sandbox', COBRANCA_DISJUNTOR_PAUSADA: 'true' }), '');
});

test('anúncio pronto: texto e cartão não vazam telefone e trazem nome/cidade', () => {
  const t = textoAnuncioPronto('João da Silva', 'joao-ir444', 'sao-paulo-sp');
  assert.match(t, /\/ir\/joao-ir444/);
  assert.ok(!/\d{4,}/.test(t.replace('joao-ir444', '')), 'o texto pronto não leva telefone');
  assert.equal(urlLinkPessoal('joao-ir444').endsWith('/ir/joao-ir444'), true);
  const svg = svgCartaoAnuncio({ nome: 'João da Silva', oficios: ['Pedreiro (geral)'], cidade: 'São Paulo/SP' });
  assert.match(svg, /João da Silva/);
  assert.match(svg, /São Paulo\/SP/);
  assert.match(svg, /Pedreiro/);
});
