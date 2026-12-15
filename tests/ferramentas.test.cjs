/* eslint-disable @typescript-eslint/no-require-imports -- Harness CJS instala transpiler antes de carregar as rotas TS/TSX. */
// Fase 10 — Ferramentas do pedreiro: link pessoal /ir (contato PRÓPRIO, sempre grátis), orçamento em PDF e
// oferta do Pro no onboarding. Rede 100% simulada. Banco descartável exclusivamente local.
const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const { createHmac } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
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
const commonRoute = require('../src/app/api/lead/route.ts');
const leadPage = require('../src/app/ir/[slug]/page.tsx');
const { distribuirLeadModeloNovo } = require('../src/lib/modelo-novo.ts');
const { processarOutbox } = require('../src/lib/outbox.ts');
const { registrarEntrada } = require('../src/lib/contato-whatsapp.ts');
const { criarVerificacao } = require('../src/lib/verification.ts');
const { buscarPerfilPublico } = require('../src/lib/perfil-publico/dados.ts');
const { criarOrcamentoPdf, rodapeOrcamento, totalDoOrcamento, itensDoOrcamento } = require('../src/lib/orcamento-pdf.ts');
const { ofertaProTexto } = require('../src/lib/proposta.ts');
const { CONSENT_VERSION_PROFISSIONAL } = require('../src/lib/public-request.ts');
const { textoAnuncioPronto, urlLinkPessoal, svgCartaoAnuncio } = require('../src/lib/perfil-publico/anuncio.ts');

const ROOT = path.join(__dirname, '..');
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
  return metaWebhook.POST(new NextRequest('http://localhost/api/whatsapp/webhook', { method: 'POST', body: raw,
    headers: { 'x-hub-signature-256': sig(raw), 'content-type': 'application/json' } }));
}
const texto = (body, opts) => webhook({ type: 'text', text: { body } }, opts);
const textosEnviados = () => calls.filter(c => c.path.endsWith('/messages') && c.body?.type === 'text').map(c => c.body.text.body);
const tokenDaUrl = (url) => decodeURIComponent(url.split('text=')[1]).match(/CONFIRMAR ([a-f0-9]{48})/)[1];
function postJson(route, body, p = '/api/lead/x') {
  return route.POST(new NextRequest('http://localhost' + p, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }));
}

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
const chamadasAsaas = () => calls.filter(c => c.host.includes('asaas'));

// Faz o pedido pelo /ir e confirma pelo WhatsApp (fluxo real: POST → verificação → distribuição).
async function pedirEConfirmarProprio({ slug, whatsapp = '11955550010', descricao } = {}) {
  const res = await (await postJson(proprioRoute, { slug, whatsapp, descricao, quoteConsent: true, consentVersion: '2026-12-09' }, '/api/lead/proprio')).json();
  assert.equal(res.ok, true, 'rota /ir aceitou o pedido');
  const token = tokenDaUrl(res.verificationUrl);
  await texto(`CONFIRMAR ${token} AUTORIZO CONTATO`, { from: '55' + whatsapp });
  await processarOutbox();
  return prisma.lead.findFirst({ where: { whatsapp, origem: 'link_pedreiro' } });
}

// ---------------------------------------------------------------------------
// 1) Contato PRÓPRIO pelo link /ir — fluxo completo
// ---------------------------------------------------------------------------
test('contato PRÓPRIO (POST /ir + confirmação real): entrega ao dono, grátis, sem cobrar, sem consumir grátis, sem telefone ao operador', async () => {
  process.env.PEDIDOS_GRATIS_LIMITE = '2';
  process.env.OWNER_ALERT_WHATSAPP = '11933334444';
  await criarProfissional({ cpf: CPF, perfilPublicoOptIn: true, perfilPublicoOptInEm: new Date(), slug: 'joao-ir111', perfilBio: 'Pedreiro há 10 anos.' });
  await esgotarGratis('p1', 2); // grátis esgotados: um pedido comum viraria oferta PAGA
  await registrarEntrada(prisma, '5511999990001', new Date()); // janela do pedreiro aberta

  // POST pela rota /ir; antes de confirmar, NADA é distribuído.
  const res = await (await postJson(proprioRoute, { slug: 'joao-ir111', whatsapp: '11955550010', descricao: 'preciso de um muro', quoteConsent: true, consentVersion: '2026-12-09' }, '/api/lead/proprio')).json();
  assert.equal(res.ok, true);
  const lead0 = await prisma.lead.findFirst({ where: { origem: 'link_pedreiro' } });
  assert.equal(lead0.verifiedAt, null, 'ainda não confirmado');
  assert.equal(await prisma.leadDelivery.count({ where: { leadId: lead0.id } }), 0, 'nada entregue antes da autorização');

  // Confirmação real pelo WhatsApp do cliente.
  const token = tokenDaUrl(res.verificationUrl);
  await texto(`CONFIRMAR ${token} AUTORIZO CONTATO`, { from: '5511955550010' });
  await processarOutbox();

  const entregas = await prisma.leadDelivery.findMany({ where: { leadId: lead0.id } });
  assert.equal(entregas.length, 1);
  assert.equal(entregas[0].professionalId, 'p1');
  assert.equal(entregas[0].tipo, 'PROPRIO');
  assert.equal(entregas[0].estado, 'ENTREGUE');
  assert.equal(entregas[0].valorCentavos, null);
  assert.equal(await prisma.leadDelivery.count({ where: { professionalId: 'p1', tipo: 'PAGO' } }), 0);
  assert.equal(await prisma.leadDelivery.count({ where: { professionalId: 'p1', tipo: 'GRATIS', estado: 'ENTREGUE' } }), 2, 'grátis não são consumidos pelo PROPRIO');
  assert.equal(chamadasAsaas().length, 0, 'nenhuma cobrança no Asaas');

  // Telefone entregue ao dono do link, com a nota e a observação do cliente.
  const aoPedreiro = textosEnviados().find(t => t.includes('11955550010'));
  assert.ok(aoPedreiro, 'telefone do cliente entregue ao dono do link');
  assert.match(aoPedreiro, /link pessoal/);
  assert.match(aoPedreiro, /O cliente escreveu: preciso de um muro/);

  // B1: o operador NÃO é avisado (o telefone do cliente nunca vai a ele num pedido do link).
  assert.equal(await prisma.outboundMessage.count({ where: { key: `alert:lead:${lead0.id}` } }), 0, 'sem alerta ao operador no pedido do link');

  // A confirmação ao cliente descreve o fluxo próprio (direto, sem custo), nunca "pagar uma taxa".
  const aoCliente = textosEnviados().find(t => /direto para João/.test(t));
  assert.ok(aoCliente, 'confirmação descreve entrega direta');
  assert.match(aoCliente, /sem custo/);
  assert.doesNotMatch(aoCliente, /pagar uma taxa/);
});

test('contato PRÓPRIO: nomeado indisponível → pergunta ao cliente; antes do SIM nada vai a outro nem ao operador; SIM libera (medidor normal)', async () => {
  process.env.OWNER_ALERT_WHATSAPP = '11933334444';
  await criarProfissional({ cpf: CPF, perfilPublicoOptIn: true, perfilPublicoOptInEm: new Date(), slug: 'joao-ir222', recebePedidos: false });
  await criarProfissional({ id: 'p2', whatsapp: '11999990002', cpf: CPF });
  const lead = await pedirEConfirmarProprio({ slug: 'joao-ir222', whatsapp: '11955550020' });
  assert.equal(lead.nominalFallback, 'PERGUNTADO');
  assert.equal(await prisma.leadDelivery.count({ where: { leadId: lead.id } }), 0, 'nada vai a outro sem o SIM');
  // Operador nunca recebeu nada (sem alerta e sem nenhuma mensagem ao número do operador).
  assert.equal(await prisma.outboundMessage.count({ where: { recipient: '11933334444' } }), 0);
  assert.equal(await prisma.outboundMessage.count({ where: { recipient: '5511933334444' } }), 0);

  // O cliente responde SIM depois que a pergunta saiu → vai ao p2 pelo medidor normal (GRATIS), não PROPRIO.
  await registrarEntrada(prisma, '5511955550020', new Date());
  await texto('SIM', { from: '5511955550020' });
  await processarOutbox();
  const l = await prisma.lead.findUnique({ where: { id: lead.id } });
  assert.equal(l.nominalFallback, 'LIBERADO');
  const entregas = await prisma.leadDelivery.findMany({ where: { leadId: lead.id } });
  assert.equal(entregas.length, 1);
  assert.equal(entregas[0].professionalId, 'p2');
  assert.equal(entregas[0].tipo, 'GRATIS', 'o OUTRO profissional segue o medidor normal, nunca PROPRIO');
});

test('anti-forja: a API comum (/api/lead) ignora origem/preferredProfessionalId forjados — não cria PROPRIO', async () => {
  await criarProfissional({ cpf: CPF });
  const res = await (await postJson(commonRoute, {
    servico: 'reboco', territorySlug: 'sao-paulo-sp', uf: 'SP', whatsapp: '11955550030',
    quoteConsent: true, consentVersion: '2026-12-09',
    origem: 'link_pedreiro', preferredProfessionalId: 'p1', // <- tentativa de forja
  }, '/api/lead')).json();
  assert.equal(res.ok, true);
  const lead = await prisma.lead.findFirst({ where: { whatsapp: '11955550030' } });
  assert.notEqual(lead.origem, 'link_pedreiro', 'origem forjada é ignorada');
  assert.equal(lead.preferredProfessionalId, null, 'preferredProfessionalId forjado é ignorado');
  // Distribuído, vira GRATIS (medidor normal), nunca PROPRIO.
  await prisma.lead.update({ where: { id: lead.id }, data: { verifiedAt: new Date(), deliveryState: 'WAITING_PROFESSIONAL' } });
  assert.equal((await distribuirLeadModeloNovo(lead.id)).tipo, 'GRATIS');
});

test('a rota /ir grava origem link_pedreiro; a nominal comum grava perfil_nominal (GRATIS, nunca PROPRIO)', async () => {
  await criarProfissional({ perfilPublicoOptIn: true, perfilPublicoOptInEm: new Date(), slug: 'joao-ir333', perfilBio: 'Pedreiro.' });
  const r1 = await (await postJson(proprioRoute, { slug: 'joao-ir333', whatsapp: '11955550031', quoteConsent: true, consentVersion: '2026-12-09' }, '/api/lead/proprio')).json();
  assert.equal(r1.ok, true);
  const proprio = await prisma.lead.findFirst({ where: { origem: 'link_pedreiro' } });
  assert.ok(proprio && proprio.preferredProfessionalId === 'p1');
  assert.equal(proprio.resultado.slug, 'joao-ir333', 'o slug validado fica no snapshot do pedido');

  const r2 = await (await postJson(nominalRoute, { slug: 'joao-ir333', whatsapp: '11955550032', quoteConsent: true, consentVersion: '2026-12-09' }, '/api/lead/nominal')).json();
  assert.equal(r2.ok, true);
  const nominal = await prisma.lead.findFirst({ where: { origem: 'perfil_nominal' } });
  assert.ok(nominal && nominal.preferredProfessionalId === 'p1');
  await prisma.lead.update({ where: { id: nominal.id }, data: { verifiedAt: new Date(), deliveryState: 'WAITING_PROFESSIONAL' } });
  assert.equal((await distribuirLeadModeloNovo(nominal.id)).tipo, 'GRATIS');
});

test('perfil não publicado: a rota /ir responde 404 e a página /ir chama notFound', async () => {
  await criarProfissional({ perfilPublicoOptIn: false, slug: 'zeca-unp11', perfilBio: 'Rascunho' });
  const res = await postJson(proprioRoute, { slug: 'zeca-unp11', whatsapp: '11955550040', quoteConsent: true, consentVersion: '2026-12-09' }, '/api/lead/proprio');
  assert.equal(res.status, 404);
  assert.equal(await buscarPerfilPublico('zeca-unp11'), null);
  // A página /ir chama notFound() (que lança) quando o perfil não está publicado.
  await assert.rejects(() => leadPage.default({ params: Promise.resolve({ slug: 'zeca-unp11' }) }));
  // Publicado, a página renderiza sem lançar.
  await criarProfissional({ id: 'pub', whatsapp: '11999990009', perfilPublicoOptIn: true, perfilPublicoOptInEm: new Date(), slug: 'ana-pub11', perfilBio: 'Publicada.' });
  const ok = await leadPage.default({ params: Promise.resolve({ slug: 'ana-pub11' }) });
  assert.ok(ok, 'página renderiza com perfil publicado');
});

test('contato PRÓPRIO não altera o teto nem o rodízio dos pedidos comuns', async () => {
  process.env.PEDIDOS_GRATIS_LIMITE = '5';
  process.env.PEDIDOS_POR_DIA_MAX = '1';
  await criarProfissional({ cpf: CPF });
  // Uma entrega PROPRIO recente a p1 não deve consumir o teto diário dele para um pedido comum.
  const proprioLead = await criarLead({ origem: 'link_pedreiro', preferredProfessionalId: 'p1', whatsapp: '11955550050' });
  await prisma.leadDelivery.create({ data: { leadId: proprioLead.id, professionalId: 'p1', tipo: 'PROPRIO', estado: 'ENTREGUE', entregueEm: new Date() } });
  const comum = await criarLead({ origem: 'calculadora', whatsapp: '11955550051' });
  const r = await distribuirLeadModeloNovo(comum.id);
  assert.equal(r.tipo, 'GRATIS', 'o teto diário ignora o contato próprio');
  delete process.env.PEDIDOS_POR_DIA_MAX;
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
  assert.ok(msgs.some(t => t.includes('/ir/joao-ir444')));
  assert.ok(msgs.some(t => /texto pronto/i.test(t)));
  assert.equal(await prisma.evento.count({ where: { tipo: 'link_pedreiro_gerado', professionalId: 'p1' } }), 1);
});

test('MEU LINK sem perfil publicado orienta a publicar antes (sem link /ir)', async () => {
  await criarProfissional({ perfilPublicoOptIn: false });
  await registrarEntrada(prisma, '5511999990001', new Date());
  await texto('MEU LINK');
  await processarOutbox();
  const msgs = textosEnviados();
  assert.ok(msgs.some(t => /PUBLICAR PERFIL/i.test(t)));
  assert.ok(!msgs.some(t => t.includes('/ir/')));
});

test('ORCAMENTO devolve o link mágico da área logada', async () => {
  await criarProfissional({ perfilPublicoOptIn: true, perfilPublicoOptInEm: new Date(), slug: 'joao-ir555', perfilBio: 'Pedreiro.' });
  await registrarEntrada(prisma, '5511999990001', new Date());
  await texto('ORCAMENTO');
  await processarOutbox();
  assert.ok(textosEnviados().some(t => /\/pedreiro\/editar\/entrar\?t=/.test(t)));
  assert.equal(await prisma.verificationRequest.count({ where: { kind: 'PERFIL_EDIT' } }), 1);
});

// ---------------------------------------------------------------------------
// 3) PDF de orçamento (teste unitário do gerador)
// ---------------------------------------------------------------------------
test('PDF: os valores de mão de obra vêm SÓ do input; o total nunca é inventado; o PDF é gerado', () => {
  const base = [
    { descricao: 'Mão de obra', quantidade: 1, unidade: 'vb', valorUnitario: 0 },
    { descricao: 'Cimento', quantidade: 10, unidade: 'sacos', valorUnitario: 0 },
  ];
  assert.equal(totalDoOrcamento(base), 0, 'sem valor digitado, total zero (materiais não trazem preço)');
  const comValor = [
    { descricao: 'Mão de obra', quantidade: 1, unidade: 'vb', valorUnitario: 1500 },
    { descricao: 'Cimento', quantidade: 10, unidade: 'sacos', valorUnitario: 42 },
  ];
  assert.equal(totalDoOrcamento(comValor), 1920);
  const { doc, total } = criarOrcamentoPdf({ profissional: 'João', whatsapp: '', cliente: '', local: '', validade: '15 dias', obs: '', dominio: 'pedreirosbr.com.br', itens: comValor, oficios: ['Pedreiro (geral)'], perfilUrl: 'https://pedreirosbr.com.br/pedreiro/joao-ir' });
  assert.equal(total, 1920);
  assert.ok(doc.getNumberOfPages() >= 1 && doc.output('datauristring').startsWith('data:application/pdf'), 'gera um PDF de verdade');
  assert.equal(itensDoOrcamento([{ descricao: '', quantidade: 1, unidade: 'vb', valorUnitario: 0 }, ...comValor]).length, 2);
});

test('PDF: o rodapé cita o PedreirosBR, o link do perfil e deixa claro que o orçamento é do profissional', () => {
  const comPerfil = rodapeOrcamento({ dominio: 'pedreirosbr.com.br', perfilUrl: 'https://pedreirosbr.com.br/pedreiro/joao-ir' });
  assert.match(comPerfil, /Feito no PedreirosBR/);
  assert.match(comPerfil, /pedreiro\/joao-ir/);
  assert.match(comPerfil, /orçamento do profissional/);
  const semPerfil = rodapeOrcamento({ dominio: 'pedreirosbr.com.br' });
  assert.match(semPerfil, /pedreirosbr\.com\.br/);
  assert.match(semPerfil, /profissional/);
});

// ---------------------------------------------------------------------------
// 4) Oferta do Pro: só com a cobrança ATIVA (real), nas duas superfícies
// ---------------------------------------------------------------------------
test('oferta do Pro só aparece com a cobrança efetivamente ATIVA (ignora override sem Asaas; respeita o disjuntor)', () => {
  const ativa = ofertaProTexto({ ASAAS_BILLING_ENABLED: 'true', ASAAS_API_KEY: 'k', ASAAS_ENV: 'sandbox' });
  assert.match(ativa, /Pro/);
  assert.match(ativa, /ASSINAR/);
  assert.match(ativa, /grátis acabarem/, 'o convite só manda assinar depois dos grátis');
  // Billing desligado, mesmo com o override de texto ligado: NADA (usa a condição efetiva da emissão).
  assert.equal(ofertaProTexto({ MODELO_POR_CLIENTE_ATIVO: 'true', ASAAS_BILLING_ENABLED: 'false' }), '');
  // Implantação (sem Asaas) e disjuntor pausado: nada.
  assert.equal(ofertaProTexto({}), '');
  assert.equal(ofertaProTexto({ ASAAS_BILLING_ENABLED: 'true', ASAAS_API_KEY: 'k', ASAAS_ENV: 'sandbox', COBRANCA_DISJUNTOR_PAUSADA: 'true' }), '');
});

test('oferta do Pro aparece na boas-vindas (onboarding real) com a cobrança ativa, e na área logada', async () => {
  // Onboarding real: o profissional confirma o cadastro pelo WhatsApp e recebe a boas-vindas com a oferta do Pro.
  const url = await criarVerificacao('PROFESSIONAL', '11977778888',
    { nome: 'Novo Pedreiro', territorySlug: 'sao-paulo-sp', consentVersion: CONSENT_VERSION_PROFISSIONAL }, {});
  const token = tokenDaUrl(url);
  await texto(`CONFIRMAR ${token}`, { from: '5511977778888' });
  await processarOutbox();
  const boasVindas = textosEnviados().find(t => /Cadastro confirmado/.test(t));
  assert.ok(boasVindas, 'boas-vindas enviada');
  assert.match(boasVindas, /Pro/);
  assert.match(boasVindas, /ASSINAR/);
  // Área logada: a página de edição e a de orçamento passam a oferta do Pro ao componente.
  const editar = fs.readFileSync(path.join(ROOT, 'src/app/pedreiro/editar/page.tsx'), 'utf8');
  const orc = fs.readFileSync(path.join(ROOT, 'src/app/pedreiro/editar/orcamento/page.tsx'), 'utf8');
  assert.match(editar, /ofertaProTexto\(\)/);
  assert.match(orc, /ofertaPro=\{ofertaProTexto\(\)\}/);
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
