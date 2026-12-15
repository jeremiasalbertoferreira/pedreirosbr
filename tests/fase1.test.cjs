/* eslint-disable @typescript-eslint/no-require-imports -- Harness CJS instala transpiler antes de carregar as rotas TS. */
const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const { createHmac } = require('node:crypto');
const fs = require('node:fs');
const ts = require('typescript');

// Nunca carregar credenciais/banco de produção. Banco descartável exclusivamente local.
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
const proposta = require('../src/lib/proposta.ts');
const { ESTADOS_PEDIDO_VALIDO, expirarPedidosAntigos, JANELA_ENTREGA_DIAS } = require('../src/lib/pedidos.ts');
const { registrarEntrada, janelaAberta } = require('../src/lib/contato-whatsapp.ts');
const { notificarFilaCidade } = require('../src/lib/fila.ts');
const { gerarCobrancaTerritorio, valorAssinatura } = require('../src/lib/asaas.ts');
const { distribuirLead } = require('../src/lib/distribuicao.ts');
const { processarOutbox } = require('../src/lib/outbox.ts');

let calls;
beforeEach(async () => {
  await prisma.webhookReceipt.deleteMany();
  await prisma.outboundMessage.deleteMany();
  await prisma.contatoWhatsapp.deleteMany();
  await prisma.verificationRequest.deleteMany();
  await prisma.territorySeat.deleteMany();
  await prisma.leadDelivery.deleteMany();
  await prisma.lead.deleteMany();
  await prisma.billingPayment.deleteMany();
  await prisma.billingSubscription.deleteMany();
  await prisma.territory.deleteMany();
  await prisma.creditoMovimento.deleteMany(); await prisma.extraCompra.deleteMany(); await prisma.professional.deleteMany();
  Object.assign(process.env, {
    WHATSAPP_APP_SECRET: 'test-app-secret', WHATSAPP_PHONE_NUMBER_ID: 'test-phone',
    WHATSAPP_VERIFY_TOKEN: 'test-verify', WHATSAPP_TOKEN: 'test-token',
    ASAAS_ENV: 'sandbox', ASAAS_API_KEY: 'test-key', ASAAS_BILLING_ENABLED: 'true',
    COBRANCA_CIDADES_LIBERADAS: 'sao-paulo-sp',
  });
  // A trava do modelo novo depende de a oferta de vaga estar AUSENTE.
  delete process.env.OFERTA_VAGA_CIDADE_ENABLED;
  delete process.env.PEDIDOS_GRATIS_LIMITE;
  delete process.env.PRECO_POR_CLIENTE_CENTAVOS;
  delete process.env.ASSINATURA_VALOR_CENTAVOS;
  calls = [];
  global.fetch = async (url, init) => {
    const u = new URL(url);
    calls.push({ path: u.pathname, method: init.method, body: init.body ? JSON.parse(init.body) : null });
    if (u.hostname === 'graph.facebook.com' && u.pathname.endsWith('/messages')) {
      return new Response(JSON.stringify({ messages: [{ id: 'out-' + calls.length }] }), { status: 200 });
    }
    // Com a oferta de vaga desligada nenhuma chamada ao Asaas deve acontecer.
    throw new Error(`Rede não permitida no teste: ${u.hostname}${u.pathname}`);
  };
});
after(async () => { await prisma.$disconnect(); });

function payload(id, text, from = '5511900000001') {
  return { object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: {
    metadata: { phone_number_id: 'test-phone' }, messages: [{ id, from, type: 'text', text: { body: text } }],
  } }] }] };
}
function request(data) {
  const raw = JSON.stringify(data);
  const sig = `sha256=${createHmac('sha256', 'test-app-secret').update(raw).digest('hex')}`;
  return new NextRequest('http://localhost/api/whatsapp/webhook', { method: 'POST', body: raw,
    headers: { 'x-hub-signature-256': sig, 'content-type': 'application/json' } });
}
const textos = () => calls.filter(c => c.body?.type === 'text').map(c => c.body.text.body);
const criarProfissional = (extra = {}) => prisma.professional.create({ data: {
  id: 'p1', nome: 'João Silva', whatsapp: '11900000001', territorySlug: 'sao-paulo-sp',
  status: 'contatado', verifiedAt: new Date(), ...extra } });
const criarCidade = () => prisma.territory.create({ data: { slug: 'sao-paulo-sp', nome: 'São Paulo', tipo: 'cidade', uf: 'SP', assinaturaAtiva: true } });
const pedidoAguardando = (extra = {}) => prisma.lead.create({ data: { whatsapp: '11955550001', territorySlug: 'sao-paulo-sp',
  servico: 'reboco', origem: 'calculadora', verifiedAt: new Date(), consentAt: new Date(), deliveryState: 'WAITING_PROFESSIONAL', ...extra } });
async function criarAssinanteComAssento(recebePedidos = true) {
  await criarCidade();
  await prisma.professional.create({ data: { id: 'p1', nome: 'João Silva', whatsapp: '11900000001',
    territorySlug: 'sao-paulo-sp', status: 'assinante', verifiedAt: new Date(), recebePedidos, recebePedidosEm: recebePedidos ? new Date() : null } });
  // Assinante em dia no modelo novo exige registro financeiro com ciclo pago e não cancelado.
  await prisma.billingSubscription.create({ data: { professionalId: 'p1', territorySlug: 'sao-paulo-sp', environment: 'sandbox', state: 'READY', customerId: 'cus_test', subscriptionId: 'sub_p1', activePaymentId: 'pay_p1' } });
  // Fase 12: a ordem é grátis → crédito → assinatura → pago. A assinatura só assume DEPOIS dos grátis
  // (como na prática ela só é liberada após esgotá-los), então o assinante do teste já tem o grátis esgotado.
  process.env.PEDIDOS_GRATIS_LIMITE = '1';
  const g = await prisma.lead.create({ data: { whatsapp: '11955550099', territorySlug: 'sao-paulo-sp', servico: 'reboco', origem: 'calculadora', verifiedAt: new Date(), consentAt: new Date(), deliveryState: 'DELIVERED', resultado: { summary: 'x' } } });
  await prisma.leadDelivery.create({ data: { leadId: g.id, professionalId: 'p1', tipo: 'GRATIS', estado: 'ENTREGUE', entregueEm: new Date() } });
}

// ---- proposta.ts: fonte única, parse fail-closed e helpers de texto ----
test('proposta: padrões seguros e parse fail-closed', () => {
  assert.equal(proposta.pedidosGratisLimite({}), 10);
  assert.equal(proposta.pedidosGratisLimite({ PEDIDOS_GRATIS_LIMITE: '0' }), 10);
  assert.equal(proposta.pedidosGratisLimite({ PEDIDOS_GRATIS_LIMITE: 'abc' }), 10);
  assert.equal(proposta.pedidosGratisLimite({ PEDIDOS_GRATIS_LIMITE: '5' }), 5);
  assert.equal(proposta.precoPorClienteCentavos({}), 2000);
  assert.equal(proposta.precoPorClienteCentavos({ PRECO_POR_CLIENTE_CENTAVOS: '-5' }), 2000);
  assert.equal(proposta.precoPorClienteCentavos({ PRECO_POR_CLIENTE_CENTAVOS: '3000' }), 3000);
});
test('proposta: assinatura em centavos com fallback para o legado em reais', () => {
  assert.equal(proposta.assinaturaValorCentavos({}), 9700);
  assert.equal(proposta.assinaturaValorCentavos({ ASSINATURA_VALOR_CENTAVOS: '5000' }), 5000);
  // Sem a nova variável, aceita o legado ASAAS_VALOR_ASSINATURA (reais) convertido para centavos.
  assert.equal(proposta.assinaturaValorCentavos({ ASAAS_VALOR_ASSINATURA: '97' }), 9700);
  assert.equal(proposta.assinaturaValorCentavos({ ASAAS_VALOR_ASSINATURA: '120' }), 12000);
  // A nova variável tem prioridade sobre o legado.
  assert.equal(proposta.assinaturaValorCentavos({ ASSINATURA_VALOR_CENTAVOS: '8000', ASAAS_VALOR_ASSINATURA: '97' }), 8000);
});
test('proposta: formatação de reais e textos', () => {
  assert.equal(proposta.reaisDeCentavos(2000), 'R$ 20');
  assert.equal(proposta.reaisDeCentavos(9700), 'R$ 97');
  assert.equal(proposta.reaisDeCentavos(123450), 'R$ 1.234,50');
  assert.equal(proposta.textoPrecoPorCliente({}), 'R$ 20');
  assert.equal(proposta.textoAssinaturaMensal({}), 'R$ 97');
  assert.equal(proposta.textoClientesGratis({}), '10 clientes grátis');
  assert.equal(proposta.textoClientesGratis({ PEDIDOS_GRATIS_LIMITE: '1' }), '1 cliente grátis');
  // A descrição ao pedreiro nunca fala em vaga nem exclusividade.
  assert.doesNotMatch(proposta.descricaoPropostaPedreiro({}), /vaga|exclusiv/i);
});
test('proposta: oferta de vaga travada em false no código, ignorando o ambiente', () => {
  assert.equal(proposta.ofertaVagaCidadeHabilitada(), false);
  // Mesmo com a variável de ambiente ligada, NÃO reativa (decisão do dono).
  const anterior = process.env.OFERTA_VAGA_CIDADE_ENABLED;
  process.env.OFERTA_VAGA_CIDADE_ENABLED = 'true';
  assert.equal(proposta.ofertaVagaCidadeHabilitada(), false);
  if (anterior === undefined) delete process.env.OFERTA_VAGA_CIDADE_ENABLED; else process.env.OFERTA_VAGA_CIDADE_ENABLED = anterior;
});

// ---- Expiração de 7 dias (EXPIRED) ----
test('EXPIRED entra nos estados válidos e tem paridade com o script de reconciliação', () => {
  assert.ok(ESTADOS_PEDIDO_VALIDO.includes('EXPIRED'));
  assert.deepEqual(require('../scripts/reconciliar-contadores.cjs').ESTADOS_PEDIDO_VALIDO, [...ESTADOS_PEDIDO_VALIDO]);
});
test('expirarPedidosAntigos marca só os pedidos aguardando que passaram do prazo', async () => {
  await criarCidade();
  const recente = await pedidoAguardando({ whatsapp: '11955550010', createdAt: new Date(Date.now() - 2 * 86400000) });
  const vencido = await pedidoAguardando({ whatsapp: '11955550011', createdAt: new Date(Date.now() - (JANELA_ENTREGA_DIAS + 2) * 86400000) });
  const entregue = await pedidoAguardando({ whatsapp: '11955550012', deliveryState: 'DELIVERED', createdAt: new Date(Date.now() - (JANELA_ENTREGA_DIAS + 2) * 86400000) });
  const marcados = await expirarPedidosAntigos(prisma);
  assert.equal(marcados, 1);
  assert.equal((await prisma.lead.findUnique({ where: { id: recente.id } })).deliveryState, 'WAITING_PROFESSIONAL');
  assert.equal((await prisma.lead.findUnique({ where: { id: vencido.id } })).deliveryState, 'EXPIRED');
  assert.equal((await prisma.lead.findUnique({ where: { id: entregue.id } })).deliveryState, 'DELIVERED');
});

// ---- Janela de 24h do WhatsApp ----
test('janelaAberta: fechada sem registro, aberta dentro de 24h com margem', async () => {
  assert.equal(await janelaAberta(prisma, '5511999999999'), false);
  const agora = new Date();
  await registrarEntrada(prisma, '5511999999999', agora);
  assert.equal(await janelaAberta(prisma, '5511999999999', agora), true);
  // 23h30 depois: ainda aberta (margem de 15 min).
  assert.equal(await janelaAberta(prisma, '5511999999999', new Date(agora.getTime() + 23.5 * 3600000)), true);
  // 23h50 depois: já fechada pela margem.
  assert.equal(await janelaAberta(prisma, '5511999999999', new Date(agora.getTime() + (23 * 60 + 50) * 60000)), false);
  // 25h depois: fechada.
  assert.equal(await janelaAberta(prisma, '5511999999999', new Date(agora.getTime() + 25 * 3600000)), false);
});
test('o webhook registra a entrada do número na janela de 24h, sem conteúdo', async () => {
  const ts = Math.floor(Date.now() / 1000) - 60;
  const corpo = { object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: {
    metadata: { phone_number_id: 'test-phone' }, messages: [{ id: 'wa-janela', from: '5511900000001', type: 'text', text: { body: 'oi' }, timestamp: String(ts) }],
  } }] }] };
  await meta.POST(request(corpo));
  const contato = await prisma.contatoWhatsapp.findUnique({ where: { whatsapp: '5511900000001' } });
  assert.ok(contato);
  assert.deepEqual(contato.ultimaEntradaEm, new Date(ts * 1000));
  // Guardamos só número e instante: nada do conteúdo.
  assert.equal(JSON.stringify(contato).includes('oi'), false);
});

// ---- Trava da oferta antiga (OFERTA_VAGA_CIDADE_ENABLED ausente) ----
test('trava: fila não convida ninguém com a oferta de vaga desligada', async () => {
  await criarCidade();
  await criarProfissional({ status: 'capturado' });
  await pedidoAguardando();
  await notificarFilaCidade('sao-paulo-sp');
  assert.equal(await prisma.outboundMessage.count({ where: { kind: 'INVITE' } }), 0);
});
test('trava: gerarCobrancaTerritorio não cria cobrança nem reserva de vaga', async () => {
  await criarCidade();
  await criarProfissional({ cpf: '52998224725' });
  const r = await gerarCobrancaTerritorio({ professionalId: 'p1', nome: 'João Silva', whatsapp: '11900000001', cidadeLabel: 'São Paulo/SP', cpf: '52998224725' });
  assert.equal(r.ok, false);
  assert.equal(r.motivo, 'oferta_vaga_desabilitada');
  assert.equal(await prisma.billingSubscription.count(), 0);
  assert.equal(await prisma.territorySeat.count(), 0);
  // Nenhuma chamada ao Asaas (o fetch mock jogaria erro se houvesse).
  assert.equal(calls.length, 0);
});
test('trava: QUERO não cobra, liga o recebimento e não fala em vaga/exclusivo', async () => {
  await criarCidade();
  await criarProfissional({ status: 'contatado', cpf: null });
  await pedidoAguardando();
  await meta.POST(request(payload('quero-sem-oferta', 'QUERO')));
  // Nenhuma assinatura criada e nenhuma chamada ao Asaas.
  assert.equal(await prisma.billingSubscription.count(), 0);
  assert.equal(calls.some(c => c.path.startsWith('/v3/')), false);
  // Opt-in ligado e resposta com a proposta nova, sem termos da oferta antiga.
  const p = await prisma.professional.findUnique({ where: { id: 'p1' } });
  assert.equal(p.recebePedidos, true);
  assert.ok(p.recebePedidosEm);
  const todas = textos().join('\n');
  assert.doesNotMatch(todas, /vaga|exclusiv|R\$ 97\/mês/i);
  assert.match(todas, /RECEBER PEDIDOS|PARAR PEDIDOS|contatos de clientes/);
});

// ---- Opt-in por comando de WhatsApp (RECEBER / PARAR PEDIDOS), idempotente ----
test('RECEBER PEDIDOS e PARAR PEDIDOS são idempotentes e com resposta clara', async () => {
  await criarCidade();
  await criarProfissional({ status: 'capturado', recebePedidos: false });
  await meta.POST(request(payload('receber-1', 'RECEBER PEDIDOS')));
  let p = await prisma.professional.findUnique({ where: { id: 'p1' } });
  assert.equal(p.recebePedidos, true);
  const em1 = p.recebePedidosEm;
  assert.ok(em1);
  // Repetir não quebra nada; segue ligado.
  await meta.POST(request(payload('receber-2', 'RECEBER PEDIDOS')));
  p = await prisma.professional.findUnique({ where: { id: 'p1' } });
  assert.equal(p.recebePedidos, true);
  assert.deepEqual(p.recebePedidosEm, em1); // não remarca quando já estava ligado

  await meta.POST(request(payload('parar-1', 'PARAR PEDIDOS')));
  p = await prisma.professional.findUnique({ where: { id: 'p1' } });
  assert.equal(p.recebePedidos, false);
  assert.equal(p.recebePedidosEm, null);
  await meta.POST(request(payload('parar-2', 'PARAR PEDIDOS')));
  p = await prisma.professional.findUnique({ where: { id: 'p1' } });
  assert.equal(p.recebePedidos, false);
  // PARAR PEDIDOS não cancela assinatura; a resposta explica isso.
  assert.ok(textos().some(t => /CANCELAR ASSINATURA/.test(t)));
});
test('cadastro só liga recebePedidos quando o opt-in é marcado; nenhum caminho fala em vaga', async () => {
  const { criarVerificacao, confirmarWhatsApp } = require('../src/lib/verification.ts');
  // Link novo (com a versão aceita no payload), opt-in NÃO marcado: perfil criado, sem receber contatos.
  const url = await criarVerificacao('PROFESSIONAL', '11900000001', { nome: 'João Silva', territorySlug: 'sao-paulo-sp', recebePedidos: false, consentVersion: '2026-12-08' });
  const comando = new URL(url).searchParams.get('text');
  await confirmarWhatsApp('5511900000001', comando);
  let p = await prisma.professional.findUnique({ where: { whatsapp: '11900000001' } });
  assert.equal(p.recebePedidos, false);
  // Grava a versão aceita (a do payload), não divergindo.
  assert.equal(p.consentVersion, '2026-12-08');
  // Opt-in marcado para outro número: liga recebePedidos.
  const url2 = await criarVerificacao('PROFESSIONAL', '11900000002', { nome: 'Maria Souza', territorySlug: 'sao-paulo-sp', recebePedidos: true, consentVersion: '2026-12-08' });
  const comando2 = new URL(url2).searchParams.get('text');
  await confirmarWhatsApp('5511900000002', comando2);
  const p2 = await prisma.professional.findUnique({ where: { whatsapp: '11900000002' } });
  assert.equal(p2.recebePedidos, true);
  assert.ok(p2.recebePedidosEm);
  assert.doesNotMatch(textos().join('\n'), /vaga|exclusiv/i);
});
test('link legado SEM consentVersion no payload grava a versão anterior, não a nova', async () => {
  const { criarVerificacao, confirmarWhatsApp } = require('../src/lib/verification.ts');
  // Simula um link emitido antes do deploy: o payload não traz consentVersion.
  const url = await criarVerificacao('PROFESSIONAL', '11900000001', { nome: 'João Silva', territorySlug: 'sao-paulo-sp', recebePedidos: false });
  await confirmarWhatsApp('5511900000001', new URL(url).searchParams.get('text'));
  const p = await prisma.professional.findUnique({ where: { whatsapp: '11900000001' } });
  // O profissional viu os termos ANTERIORES: registra 2026-09-08, nunca a versão nova.
  assert.equal(p.consentVersion, '2026-09-08');
});
test('proposta: fallback ASAAS_VALOR_ASSINATURA que arredonda para < 1 centavo cai no padrão', () => {
  assert.equal(proposta.assinaturaValorCentavos({ ASAAS_VALOR_ASSINATURA: '0.001' }), 9700);
  assert.equal(proposta.assinaturaValorCentavos({ ASAAS_VALOR_ASSINATURA: '0' }), 9700);
  assert.equal(proposta.assinaturaValorCentavos({ ASAAS_VALOR_ASSINATURA: '0.01' }), 1); // 1 centavo é válido
});
test('elegibilidade: titular pausado não é anunciado como apto ao cliente nem recebe entrega', async () => {
  const { cidadeTemAssinanteAtivo } = require('../src/lib/pedidos.ts');
  await criarAssinanteComAssento(false); // assinante com recebePedidos=false (pausado/legado)
  assert.equal(await cidadeTemAssinanteAtivo(prisma, 'sao-paulo-sp'), false);
  const lead = await pedidoAguardando({ whatsapp: '11955550009' });
  const d = await distribuirLead({ leadId: lead.id });
  // Modelo novo: pausado (recebePedidos=false) não é profissional apto; o pedido não é entregue.
  assert.equal(d.motivo, 'sem_profissional_apto');
  assert.equal((await prisma.lead.findUnique({ where: { id: lead.id } })).deliveryState, 'WAITING_PROFESSIONAL');
  // Com o recebimento ligado, passa a ser apto e a entrega acontece.
  await prisma.professional.update({ where: { id: 'p1' }, data: { recebePedidos: true, recebePedidosEm: new Date() } });
  assert.equal(await cidadeTemAssinanteAtivo(prisma, 'sao-paulo-sp'), true);
});

// ---- Trava no ponto de ENVIO: convite pendente não sai com a oferta desligada ----
test('trava: convite_territorio pendente na outbox não é enviado com a flag ausente', async () => {
  await prisma.outboundMessage.create({ data: { key: 'invite:x', recipient: '5511900000001', kind: 'INVITE', payload: { name: 'João', city: 'São Paulo/SP' } } });
  await processarOutbox();
  assert.equal((await prisma.outboundMessage.findUnique({ where: { key: 'invite:x' } })).state, 'REVIEW');
  // Nenhuma mensagem enviada à Meta.
  assert.equal(calls.filter(c => c.path.endsWith('/messages')).length, 0);
});

// ---- PARAR PEDIDOS pausa a entrega de verdade: o telefone NÃO sai, nem o enfileirado; assinatura intacta ----
test('PARAR PEDIDOS: entrega enfileirada não sai após a pausa; novo pedido não é distribuído; assinatura preservada', async () => {
  await criarAssinanteComAssento(true);
  const lead1 = await pedidoAguardando({ whatsapp: '11955550001' });
  const d1 = await distribuirLead({ leadId: lead1.id });
  assert.equal(d1.motivo, 'entregue');
  assert.equal(d1.tipo, 'ASSINATURA');
  assert.equal((await prisma.lead.findUnique({ where: { id: lead1.id } })).deliveryState, 'QUEUED');
  const entrega = await prisma.leadDelivery.findFirst({ where: { leadId: lead1.id } });
  // Pausa ANTES do envio: o telefone NÃO sai; a entrega é cancelada (cota não consumida) e o pedido volta à fila.
  await prisma.professional.update({ where: { id: 'p1' }, data: { recebePedidos: false, recebePedidosEm: null } });
  await processarOutbox();
  assert.equal(calls.filter(c => c.path.endsWith('/messages')).length, 0);
  assert.equal((await prisma.leadDelivery.findUnique({ where: { id: entrega.id } })).estado, 'CANCELADO');
  assert.equal((await prisma.lead.findUnique({ where: { id: lead1.id } })).deliveryState, 'WAITING_PROFESSIONAL');
  // Novo pedido enquanto pausado: sem profissional apto, continua aguardando.
  const lead2 = await pedidoAguardando({ whatsapp: '11955550002' });
  const d2 = await distribuirLead({ leadId: lead2.id });
  assert.equal(d2.motivo, 'sem_profissional_apto');
  assert.equal((await prisma.lead.findUnique({ where: { id: lead2.id } })).deliveryState, 'WAITING_PROFESSIONAL');
  // Assinatura continua de pé.
  assert.equal((await prisma.professional.findUnique({ where: { id: 'p1' } })).status, 'assinante');
});

// ---- SAIR do cliente vale mesmo quando o número também é profissional ----
test('SAIR revoga o pedido de cliente mesmo com cadastro profissional no mesmo número', async () => {
  await criarCidade();
  await criarProfissional({ status: 'capturado' }); // whatsapp 11900000001
  const lead = await prisma.lead.create({ data: { whatsapp: '11900000001', territorySlug: 'sao-paulo-sp',
    servico: 'reboco', origem: 'calculadora', verifiedAt: new Date(), consentAt: new Date(), deliveryState: 'WAITING_PROFESSIONAL' } });
  await meta.POST(request(payload('sair-duplo', 'SAIR')));
  const depois = await prisma.lead.findUnique({ where: { id: lead.id } });
  assert.equal(depois.deliveryState, 'REVOKED');
  assert.equal(depois.consentAt, null);
});

// ---- Aviso ao operador não sai para pedido vencido/expirado ----
test('aviso ao operador não é enviado para pedido fora do prazo ou EXPIRED', async () => {
  process.env.OWNER_ALERT_WHATSAPP = '11988887777';
  await criarCidade();
  const velho = await prisma.lead.create({ data: { whatsapp: '11955550003', territorySlug: 'sao-paulo-sp',
    servico: 'reboco', origem: 'calculadora', verifiedAt: new Date(), consentAt: new Date(),
    deliveryState: 'EXPIRED', createdAt: new Date(Date.now() - (JANELA_ENTREGA_DIAS + 2) * 86400000) } });
  await prisma.outboundMessage.create({ data: { key: `alert:lead:${velho.id}`, recipient: '11988887777', kind: 'ALERT',
    payload: { leadId: velho.id, city: 'São Paulo/SP', summary: 'Reboco' } } });
  await processarOutbox();
  assert.equal((await prisma.outboundMessage.findUnique({ where: { key: `alert:lead:${velho.id}` } })).state, 'REVIEW');
  assert.equal(calls.filter(c => c.path.endsWith('/messages')).length, 0);
  delete process.env.OWNER_ALERT_WHATSAPP;
});

// ---- Janela 24h: só avança; registra qualquer tipo de mensagem; sem timestamp não atualiza ----
test('registrarEntrada só avança o instante (reenvio/lote fora de ordem não regride)', async () => {
  const t1 = new Date(Date.now() - 3600000); // 1h atrás
  const t0 = new Date(Date.now() - 7200000); // 2h atrás (mais antigo)
  await registrarEntrada(prisma, '5511900000001', t1);
  await registrarEntrada(prisma, '5511900000001', t0); // mais antigo: não regride
  assert.deepEqual((await prisma.contatoWhatsapp.findUnique({ where: { whatsapp: '5511900000001' } })).ultimaEntradaEm, t1);
});
test('registrarEntrada ignora instante no futuro; janelaAberta é fail-closed com registro adiantado', async () => {
  const futuro = new Date(Date.now() + 3600000); // relógio do remetente adiantado
  await registrarEntrada(prisma, '5511900000001', futuro);
  // Não gravou nada (não abre a janela com data no futuro).
  assert.equal(await prisma.contatoWhatsapp.findUnique({ where: { whatsapp: '5511900000001' } }), null);
  assert.equal(await janelaAberta(prisma, '5511900000001'), false);
  // Mesmo que um registro adiantado tenha sido persistido por outra via, a leitura é fail-closed.
  await prisma.contatoWhatsapp.create({ data: { whatsapp: '5511900000002', ultimaEntradaEm: futuro } });
  assert.equal(await janelaAberta(prisma, '5511900000002'), false);
});
test('webhook: reenvio não reabre a janela e mensagem SEM TEXTO (imagem) também registra entrada', async () => {
  const ts = Math.floor(Date.now() / 1000) - 3600; // 1h atrás
  const comTs = (id) => ({ object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: {
    metadata: { phone_number_id: 'test-phone' }, messages: [{ id, from: '5511900000001', type: 'text', text: { body: 'oi' }, timestamp: String(ts) }],
  } }] }] });
  await meta.POST(request(comTs('m1')));
  const primeiro = (await prisma.contatoWhatsapp.findUnique({ where: { whatsapp: '5511900000001' } })).ultimaEntradaEm;
  assert.deepEqual(primeiro, new Date(ts * 1000));
  // Reenvio com id novo mas timestamp igual/antigo não avança.
  await meta.POST(request(comTs('m2')));
  assert.deepEqual((await prisma.contatoWhatsapp.findUnique({ where: { whatsapp: '5511900000001' } })).ultimaEntradaEm, primeiro);
  // Mensagem sem texto (imagem) COM timestamp registra a entrada (qualquer tipo conta para a janela).
  const tsImg = Math.floor(Date.now() / 1000) - 1800;
  const imagem = { object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: {
    metadata: { phone_number_id: 'test-phone' }, messages: [{ id: 'img1', from: '5511922223333', type: 'image', image: {}, timestamp: String(tsImg) }],
  } }] }] };
  await meta.POST(request(imagem));
  assert.deepEqual((await prisma.contatoWhatsapp.findUnique({ where: { whatsapp: '5511922223333' } })).ultimaEntradaEm, new Date(tsImg * 1000));
  // Mensagem SEM timestamp válido não atualiza (não usamos o relógio de processamento).
  const semTs = { object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: {
    metadata: { phone_number_id: 'test-phone' }, messages: [{ id: 'audio1', from: '5511933334444', type: 'audio', audio: {} }],
  } }] }] };
  await meta.POST(request(semTs));
  assert.equal(await prisma.contatoWhatsapp.findUnique({ where: { whatsapp: '5511933334444' } }), null);
});

// ---- Preço centralizado: valorAssinatura (cobrança legada) = assinaturaValorCentavos ----
test('valorAssinatura deriva de proposta.ts e concorda com valores personalizados', () => {
  assert.equal(valorAssinatura(), proposta.assinaturaValorCentavos({}) / 100);
  process.env.ASSINATURA_VALOR_CENTAVOS = '8000';
  try {
    assert.equal(valorAssinatura(), 80);
    assert.equal(valorAssinatura() * 100, proposta.assinaturaValorCentavos(process.env));
  } finally { delete process.env.ASSINATURA_VALOR_CENTAVOS; }
});
