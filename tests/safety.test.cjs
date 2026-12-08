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
const asaas = require('../src/app/api/asaas/webhook/route.ts');
const { gerarCobrancaTerritorio, cancelarAssinatura } = require('../src/lib/asaas.ts');
const { processarUmaVez } = require('../src/lib/webhook-receipt.ts');
const { assinaturaMetaValida } = require('../src/lib/webhook-security.ts');

let calls;
let mode;
const billingOptions = { professionalId: 'test-professional', nome: 'Teste', whatsapp: '11900000001', cidadeLabel: 'São Paulo/SP', cpf: '52998224725' };
function json(data) { return new Response(JSON.stringify(data), { status: 200 }); }
beforeEach(async () => {
  await prisma.webhookReceipt.deleteMany();
  await prisma.outboundMessage.deleteMany();
  await prisma.messageDelivery.deleteMany();
  await prisma.verificationRequest.deleteMany();
  await prisma.requestLimit.deleteMany();
  await prisma.territorySeat.deleteMany();
  await prisma.leadDelivery.deleteMany();
  await prisma.lead.deleteMany();
  await prisma.territory.deleteMany();
  await prisma.billingPayment.deleteMany();
  await prisma.billingSubscription.deleteMany();
  await prisma.territoryEvent.deleteMany();
  await prisma.professional.deleteMany();
  await prisma.professional.create({ data: { id: billingOptions.professionalId, nome: 'Teste', whatsapp: billingOptions.whatsapp,
    territorySlug: 'sao-paulo-sp', cpf: billingOptions.cpf, status: 'contatado', verifiedAt: new Date() } });
  await prisma.territory.create({ data: { slug: 'sao-paulo-sp', nome: 'São Paulo', tipo: 'cidade', uf: 'SP', assinaturaAtiva: true } });
  Object.assign(process.env, { WHATSAPP_APP_SECRET: 'test-app-secret', WHATSAPP_PHONE_NUMBER_ID: 'test-phone',
    WHATSAPP_VERIFY_TOKEN: 'test-verify', WHATSAPP_TOKEN: 'test-token', WHATSAPP_BILLING_TEMPLATES_ENABLED: 'true', ASAAS_ENV: 'sandbox',
    ASAAS_API_KEY: 'test-key', ASAAS_BILLING_ENABLED: 'true', ASAAS_WEBHOOK_TOKEN: 'test-webhook-token',
    ASAAS_OVERDUE_POLICY: 'pause_cancel_after_7_days', ASAAS_OVERDUE_AUTOCANCEL_ENABLED: 'false' });
  // A oferta antiga de "vaga por cidade" só roda com esta flag; estes testes exercitam esse fluxo
  // legado (honrado). Os testes do modelo novo removem a flag explicitamente.
  process.env.OFERTA_VAGA_CIDADE_ENABLED = 'true';
  // A cidade de teste fica liberada à mão no portão de demanda; os testes do portão removem a liberação.
  process.env.COBRANCA_CIDADES_LIBERADAS = 'sao-paulo-sp';
  delete process.env.COBRANCA_DEMANDA_MINIMA_PEDIDOS;
  delete process.env.COBRANCA_DEMANDA_JANELA_DIAS;
  calls = []; mode = '';
  global.fetch = async (url, init) => {
    const u = new URL(url);
    calls.push({ path: u.pathname, method: init.method, body: init.body ? JSON.parse(init.body) : null });
    // Nenhuma rede real: toda rota inesperada interrompe o teste.
    if (u.hostname === 'graph.facebook.com' && u.pathname.endsWith('/messages')) {
      if (mode === 'message-failure') return new Response('{}', { status: 500 });
      // Recusa temporária declarada pela própria Meta: nada foi entregue.
      if (mode === 'message-transient') return new Response(JSON.stringify({ error: { code: 131016 } }), { status: 503 });
      if (mode === 'message-timeout') throw new Error('timeout depois de aceitar mensagem');
      if (mode === 'message-no-id') return json({ messages: [] });
      return json({ messages: [{ id: 'outbound-test-' + calls.length }] });
    }
    assert.equal(u.hostname, 'api-sandbox.asaas.com');
    if (u.pathname === '/v3/customers' && init.method === 'GET') {
      if (mode === 'customer-get-failure') return new Response('{}', { status: 500 });
      return json({ data: [], hasMore: false });
    }
    if (u.pathname === '/v3/customers' && init.method === 'POST') {
      // Recusa determinística dos dados pelo provedor: nada é criado.
      if (mode === 'customer-rejected') return new Response('{"errors":[{"code":"invalid_cpfCnpj"}]}', { status: 400 });
      return json({ id: 'cus_test' });
    }
    if (u.pathname === '/v3/subscriptions' && init.method === 'GET') {
      return json({ data: mode === 'legacy' ? [{ id: 'sub_legacy' }] : [], hasMore: false });
    }
    if (u.pathname === '/v3/subscriptions' && init.method === 'POST') {
      if (mode === 'ambiguous') throw new Error('timeout após provedor aceitar POST');
      return json({ id: 'sub_test' });
    }
    if (u.pathname === '/v3/subscriptions/sub_test/payments') {
      if (mode === 'invoice-failure') throw new Error('consulta de fatura indisponível');
      return json({ data: [{ invoiceUrl: 'https://sandbox.asaas.com/i/test' }] });
    }
    if (u.pathname === '/v3/subscriptions/sub_test' && init.method === 'GET') {
      return json({ id: 'sub_test', customer: mode === 'cancel-mismatch' ? 'other' : 'cus_test', externalReference: billingOptions.professionalId });
    }
    if (u.pathname === '/v3/payments/pay_test' && init.method === 'GET') {
      if (mode === 'overdue-fetch-failure') throw new Error('indisponivel');
      if (mode === 'paid-during-check') await asaas.POST(asaasRequest('PAYMENT_RECEIVED', 'paid-during-check', '2026-09-10 12:00:00'));
      return json({ id:'pay_test', customer: mode === 'overdue-wrong-owner' ? 'other' : 'cus_test',
        subscription:'sub_test', dueDate:'2026-09-08', status:mode === 'overdue-already-paid' ? 'RECEIVED' : 'OVERDUE' });
    }
    if (u.pathname === '/v3/subscriptions/sub_test' && init.method === 'DELETE') {
      if (mode === 'cancel-timeout') throw new Error('timeout apos DELETE');
      if (mode === 'cancel-early-webhook') await asaas.POST(asaasRequest('SUBSCRIPTION_DELETED', 'early-delete'));
      return json({ deleted: true, id: 'sub_test' });
    }
    throw new Error(`Rede não permitida no teste: ${u.pathname}`);
  };
});
after(async () => { await prisma.$disconnect(); });
function payload(id = 'wamid.test', text = 'QUERO', phone = 'test-phone', from = '5511900000001') {
  return { object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: {
    metadata: { phone_number_id: phone }, messages: [{ id, from, type: 'text', text: { body: text } }],
  } }] }] };
}
function request(data, signature) {
  const raw = typeof data === 'string' ? data : JSON.stringify(data);
  const sig = signature ?? `sha256=${createHmac('sha256', 'test-app-secret').update(raw).digest('hex')}`;
  return new NextRequest('http://localhost/api/whatsapp/webhook', { method: 'POST', body: raw,
    headers: { 'x-hub-signature-256': sig, 'content-type': 'application/json' } });
}
function subscriptionPosts() { return calls.filter(c => c.method === 'POST' && c.path === '/v3/subscriptions'); }
function publicRequest(route, body) {
  return new NextRequest('https://pedreirosbr.com.br/api/' + route, { method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'https://pedreirosbr.com.br' }, body: JSON.stringify(body) });
}
/** Pedido confirmado e autorizado, ainda sem destino: é o que permite convidar a fila. */
function pedidoAguardando(territorySlug = 'sao-paulo-sp', whatsapp = '11955550001', extra = {}) {
  return prisma.lead.create({ data: { whatsapp, territorySlug, servico: 'reboco', origem: 'calculadora',
    verifiedAt: new Date(), consentAt: new Date(), deliveryState: 'WAITING_PROFESSIONAL', resultado: { summary: 'Reboco de parede em teste' }, ...extra } });
}
function delivery(id, status = 'delivered') {
  return { object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: {
    metadata: { phone_number_id: 'test-phone' }, statuses: [{ id, status }],
  } }] }] };
}

test('cadastro público não altera profissional antes de confirmar telefone', async () => {
  const route = require('../src/app/api/profissional/route.ts');
  const input = { nome: 'Nome adulterado', whatsapp: billingOptions.whatsapp, territorySlug: 'sao-paulo-sp', consent: true, consentVersion: '2026-12-08' };
  const response = await route.POST(publicRequest('profissional', input));
  assert.equal(response.status, 200);
  assert.equal((await prisma.professional.findUnique({ where: { id: billingOptions.professionalId } })).nome, 'Teste');
  const url = new URL((await response.json()).verificationUrl);
  assert.equal(calls.length, 0);
  const command = url.searchParams.get('text');
  await meta.POST(request(payload('wrong-owner', command, 'test-phone', '5511900000002')));
  assert.equal((await prisma.professional.findUnique({ where: { id: billingOptions.professionalId } })).nome, 'Teste');
  await meta.POST(request(payload('right-owner', command)));
  assert.equal((await prisma.professional.findUnique({ where: { id: billingOptions.professionalId } })).nome, 'Nome adulterado');
  assert.equal(subscriptionPosts().length, 0);
  const count = await prisma.outboundMessage.count();
  await meta.POST(request(payload('same-confirmation-new-id', command)));
  assert.equal(await prisma.outboundMessage.count(), count);
});
test('cadastro sem consentimento e excesso de tentativas são bloqueados', async () => {
  const route = require('../src/app/api/profissional/route.ts');
  const input = { nome: 'Teste', whatsapp: '11900000002', territorySlug: 'sao-paulo-sp', consentVersion: '2026-12-08' };
  assert.equal((await route.POST(publicRequest('profissional', input))).status, 400);
  for (let i = 0; i < 5; i++) assert.equal((await route.POST(publicRequest('profissional', {...input, consent: true}))).status, 200);
  assert.equal((await route.POST(publicRequest('profissional', {...input, consent: true}))).status, 429);
  assert.equal(calls.length, 0);
});
test('confirmação vencida orienta sem validar lead e um novo link continua funcionando', async () => {
  const route = require('../src/app/api/lead/route.ts');
  const input = { whatsapp: '11900000002', territorySlug: 'sao-paulo-sp', uf: 'SP', servico: 'reboco', resumo: 'Resumo privado', materials: '1 saco', consentVersion: '2026-09-08', quoteConsent: true };
  const response = await route.POST(publicRequest('lead', input));
  const command = new URL((await response.json()).verificationUrl).searchParams.get('text');
  await prisma.verificationRequest.updateMany({ data: { expiresAt: new Date(Date.now() - 60000) } });
  await meta.POST(request(payload('expired', command, 'test-phone', '5511900000002')));
  await meta.POST(request(payload('expired-retry', command, 'test-phone', '5511900000002')));
  const expired = await prisma.verificationRequest.findFirst();
  assert.equal(expired.consumedAt, null);
  assert.equal((await prisma.lead.findFirst()).verifiedAt, null);
  assert.equal((await prisma.territory.findUnique({ where: { slug: 'sao-paulo-sp' } })).leads, 0);
  assert.equal(await prisma.outboundMessage.count(), 1);
  assert.ok(calls.some(c => c.body?.text?.body.includes('validade de 30 minutos')));
  assert.equal(calls.some(c => c.body?.text?.body.includes('Resumo privado')), false);
  assert.equal(subscriptionPosts().length, 0);
  const renewed = await route.POST(publicRequest('lead', input));
  const newCommand = new URL((await renewed.json()).verificationUrl).searchParams.get('text');
  await meta.POST(request(payload('renewed', newCommand, 'test-phone', '5511900000002')));
  assert.equal(await prisma.lead.count({ where: { verifiedAt: { not: null } } }), 1);
});
test('confirmações inválidas e de outro titular recebem aviso genérico limitado e sem dados privados', async () => {
  const { criarVerificacao, confirmarWhatsApp } = require('../src/lib/verification.ts');
  const url = await criarVerificacao('PROFESSIONAL', billingOptions.whatsapp, { nome: 'Nome privado', territorySlug: 'sao-paulo-sp' });
  const command = new URL(url).searchParams.get('text');
  await Promise.all([
    confirmarWhatsApp('5511900000002', command),
    confirmarWhatsApp('5511900000002', 'CONFIRMAR ' + 'a'.repeat(48)),
    confirmarWhatsApp('5511900000002', 'CONFIRMAR incompleto'),
  ]);
  assert.equal(await prisma.outboundMessage.count(), 1);
  const warning = await prisma.outboundMessage.findFirst();
  assert.equal(warning.recipient, '5511900000002');
  assert.equal(JSON.stringify(warning).includes('Nome privado'), false);
  assert.equal(JSON.stringify(warning).includes(billingOptions.whatsapp), false);
  assert.equal((await prisma.verificationRequest.findFirst()).consumedAt, null);
  assert.equal((await prisma.professional.findUnique({ where: { id: billingOptions.professionalId } })).nome, 'Teste');
  assert.equal(await prisma.billingSubscription.count(), 0);
  assert.equal(calls.length, 0);
  assert.equal(await confirmarWhatsApp('5511900000002', 'QUERO'), false);
});
test('lead só conta como demanda após confirmação e autorização de compartilhamento', async () => {
  const route = require('../src/app/api/lead/route.ts');
  const input = { whatsapp: '11900000002', territorySlug: 'sao-paulo-sp', uf: 'SP', servico: 'reboco', valores: { area: 40, acabamento: 'liso' },
    resumo: 'TEXTO-DO-FORMULARIO', materials: 'MATERIAL-DO-FORMULARIO', consentVersion: '2026-09-08', quoteConsent: true };
  const response = await route.POST(publicRequest('lead', input));
  assert.equal(response.status, 200);
  assert.equal((await prisma.lead.findFirst()).verifiedAt, null);
  assert.equal((await prisma.territory.findUnique({where:{slug:'sao-paulo-sp'}})).leads, 0);
  const command = new URL((await response.json()).verificationUrl).searchParams.get('text');
  await meta.POST(request(payload('lead-confirm', command, 'test-phone', '5511900000002')));
  assert.ok((await prisma.lead.findFirst()).verifiedAt);
  assert.equal((await prisma.lead.findFirst()).distribuido, false);
  assert.equal((await prisma.territory.findUnique({where:{slug:'sao-paulo-sp'}})).leads, 1);
  // O texto é montado no servidor a partir das medidas; nada do que o formulário escreveu é repetido.
  assert.ok(calls.some(c => c.body?.text?.body.includes('Cimento CP-II')));
  assert.equal(calls.some(c => JSON.stringify(c.body).includes('DO-FORMULARIO')), false);
});
test('dois profissionais concorrendo pela mesma cidade não geram duas assinaturas', async () => {
  await prisma.professional.create({ data: { id: 'other', nome: 'Outro', whatsapp: '11900000002', territorySlug: 'sao-paulo-sp', status: 'contatado', verifiedAt: new Date(), cpf: '52998224725' } });
  await Promise.all([gerarCobrancaTerritorio(billingOptions), gerarCobrancaTerritorio({...billingOptions, professionalId: 'other', whatsapp: '11900000002'})]);
  assert.equal(await prisma.territorySeat.count(), 1);
  assert.equal(subscriptionPosts().length, 1);
});
test('fila simultânea convida somente um profissional por cidade', async () => {
  const {notificarFilaCidade} = require('../src/lib/fila.ts');
  await prisma.professional.update({where:{id:billingOptions.professionalId},data:{status:'capturado'}});
  await prisma.professional.create({ data: { id:'other',nome:'Outro',whatsapp:'11900000002',territorySlug:'sao-paulo-sp',verifiedAt:new Date() } });
  await pedidoAguardando();
  await Promise.all(Array.from({length:10},()=>notificarFilaCidade('sao-paulo-sp')));
  assert.equal(await prisma.outboundMessage.count({where:{kind:'INVITE'}}), 1);
  assert.equal(await prisma.professional.count({where:{status:'contatado'}}), 1);
});
test('callback antecipado é reconciliado após envio e falha posterior não regride entrega', async () => {
  const {registrarEntregas,processarOutbox}=require('../src/lib/outbox.ts');
  await registrarEntregas(delivery('outbound-test-1'));
  await prisma.outboundMessage.create({data:{key:'early',recipient:'5511900000002',kind:'TEXT',payload:{text:'Teste'}}});
  await processarOutbox();
  assert.equal((await prisma.outboundMessage.findUnique({where:{key:'early'}})).state,'DELIVERED');
  await registrarEntregas(delivery('outbound-test-1','failed'));
  assert.equal((await prisma.outboundMessage.findUnique({where:{key:'early'}})).state,'DELIVERED');
});
test('outbox usa relógio do banco e preserva mensagens agendadas para o futuro', async () => {
  const {processarOutbox}=require('../src/lib/outbox.ts');
  await prisma.outboundMessage.create({data:{key:'due',recipient:'5511900000002',kind:'TEXT',payload:{text:'Agora'}}});
  await prisma.outboundMessage.create({data:{key:'future',recipient:'5511900000002',kind:'TEXT',payload:{text:'Depois'},nextAttemptAt:new Date(Date.now()+3600000)}});
  const RealDate=Date;
  const behind=RealDate.now()-3600000;
  global.Date=class extends RealDate { constructor(...args){super(...(args.length?args:[behind]));} static now(){return behind;} };
  try { assert.equal((await processarOutbox()).processed,1); } finally { global.Date=RealDate; }
  assert.equal((await prisma.outboundMessage.findUnique({where:{key:'due'}})).state,'SENT');
  assert.equal((await prisma.outboundMessage.findUnique({where:{key:'future'}})).state,'PENDING');
  assert.equal(calls.length,1);
});
test('lead só é distribuído após callback; cancelamento antes do envio bloqueia entrega', async () => {
  const {distribuirLead}=require('../src/lib/distribuicao.ts');
  const {processarOutbox,registrarEntregas}=require('../src/lib/outbox.ts');
  await prisma.professional.update({where:{id:billingOptions.professionalId},data:{status:'assinante',recebePedidos:true,recebePedidosEm:new Date()}});
  await prisma.territorySeat.create({data:{territorySlug:'sao-paulo-sp',professionalId:billingOptions.professionalId}});
  const lead=await prisma.lead.create({data:{whatsapp:'11900000002',territorySlug:'sao-paulo-sp',servico:'reboco',origem:'calculadora',verifiedAt:new Date(),consentAt:new Date(),deliveryState:'WAITING_PROFESSIONAL'}});
  await distribuirLead({leadId:lead.id});await processarOutbox();
  assert.equal((await prisma.lead.findUnique({where:{id:lead.id}})).distribuido,false);
  await registrarEntregas(delivery('outbound-test-1'));
  assert.equal((await prisma.lead.findUnique({where:{id:lead.id}})).distribuido,true);
  const second=await prisma.lead.create({data:{whatsapp:'11900000003',territorySlug:'sao-paulo-sp',servico:'reboco',origem:'calculadora',verifiedAt:new Date(),consentAt:new Date()}});
  await distribuirLead({leadId:second.id});
  await prisma.professional.update({where:{id:billingOptions.professionalId},data:{status:'inadimplente'}});
  const count=calls.length;await processarOutbox();assert.equal(calls.length,count);
});
test('job interno exige token correto antes de executar', async () => {
  const job=require('../src/app/api/internal/jobs/route.ts');
  process.env.INTERNAL_JOB_TOKEN='internal-test';
  assert.equal((await job.POST(new NextRequest('https://pedreirosbr.com.br/api/internal/jobs',{method:'POST'}))).status,403);
  assert.equal(calls.length,0);
});
function asaasRequest(event, id, date = '2026-09-08 12:00:00', overrides = {}) {
  return new NextRequest('http://localhost/api/asaas/webhook', { method: 'POST', headers: { 'asaas-access-token': 'test-webhook-token' },
    body: JSON.stringify({ id, event, dateCreated: date,
      payment: { id: 'pay_test', subscription: 'sub_test', customer: 'cus_test', dueDate: '2026-09-08', externalReference: billingOptions.professionalId },
      subscription: { id: 'sub_test', customer: 'cus_test' }, ...overrides }) });
}

test('renovação mantém ciclo mais recente mesmo com confirmação antiga entregue depois', async () => {
  await gerarCobrancaTerritorio(billingOptions);
  await asaas.POST(asaasRequest('PAYMENT_RECEIVED','cycle-september'));
  await asaas.POST(asaasRequest('PAYMENT_CONFIRMED','cycle-october','2026-10-08 12:00:00',{
    payment:{id:'pay_october',subscription:'sub_test',customer:'cus_test',dueDate:'2026-10-08'},
  }));
  await asaas.POST(asaasRequest('PAYMENT_RECEIVED','september-late','2026-10-09 12:00:00'));
  const b=await prisma.billingSubscription.findFirst();
  assert.equal(b.activePaymentId,'pay_october');
  assert.equal(b.latestPaymentDueDate,'2026-10-08');
  assert.equal(await prisma.billingPayment.count(),2);
  assert.equal(await prisma.outboundMessage.count({where:{kind:'BILLING'}}),1);
});
test('atraso pausa pedidos, preserva cidade e pagamento do ciclo correto reativa', async () => {
  await gerarCobrancaTerritorio(billingOptions);
  await asaas.POST(asaasRequest('PAYMENT_RECEIVED','paid-before-overdue'));
  const october={id:'pay_october',subscription:'sub_test',customer:'cus_test',dueDate:'2026-10-08'};
  await asaas.POST(asaasRequest('PAYMENT_OVERDUE','october-overdue','2026-10-09 12:00:00',{payment:october}));
  const since=(await prisma.billingSubscription.findFirst()).overdueSince;
  assert.equal((await prisma.professional.findFirst()).status,'inadimplente');
  assert.equal(await prisma.territorySeat.count(),1);
  await asaas.POST(asaasRequest('PAYMENT_OVERDUE','october-overdue-again','2026-10-10 12:00:00',{payment:october}));
  assert.equal((await prisma.billingSubscription.findFirst()).overdueSince,since);
  await asaas.POST(asaasRequest('PAYMENT_RECEIVED','september-late-overdue','2026-10-11 12:00:00'));
  assert.equal((await prisma.professional.findFirst()).status,'inadimplente');
  await asaas.POST(asaasRequest('PAYMENT_RECEIVED','october-paid','2026-10-12 12:00:00',{payment:october}));
  assert.equal((await prisma.professional.findFirst()).status,'assinante');
  assert.equal((await prisma.billingSubscription.findFirst()).overdueSince,null);
});
test('PARAR PEDIDOS sobrevive a atraso e pagamento: o pagamento não reativa o recebimento', async () => {
  await gerarCobrancaTerritorio(billingOptions);
  await asaas.POST(asaasRequest('PAYMENT_RECEIVED', 'p1'));
  // Primeira ativação (status era 'contatado'): o recebimento liga.
  assert.equal((await pro()).recebePedidos, true);
  // Profissional pausa com PARAR PEDIDOS (assinatura intacta).
  await meta.POST(request(payload('parar-pedidos', 'PARAR PEDIDOS')));
  assert.equal((await pro()).recebePedidos, false);
  // Atraso e nova mensalidade: renovação (inadimplente→assinante) NÃO reativa a preferência pausada.
  const october = { id: 'pay_october', subscription: 'sub_test', customer: 'cus_test', dueDate: '2026-10-08' };
  await asaas.POST(asaasRequest('PAYMENT_OVERDUE', 'ov', '2026-10-09 12:00:00', { payment: october }));
  assert.equal((await pro()).status, 'inadimplente');
  await asaas.POST(asaasRequest('PAYMENT_RECEIVED', 'oct-paid', '2026-10-12 12:00:00', { payment: october }));
  assert.equal((await pro()).status, 'assinante');
  assert.equal((await pro()).recebePedidos, false);
});
test('aviso de atraso atrasado não desfaz fatura paga e estorno é terminal por fatura', async () => {
  await gerarCobrancaTerritorio(billingOptions);
  await asaas.POST(asaasRequest('PAYMENT_RECEIVED','paid-for-late-overdue'));
  await asaas.POST(asaasRequest('PAYMENT_OVERDUE','late-overdue','2026-09-09 12:00:00'));
  assert.equal((await prisma.professional.findFirst()).status,'assinante');
  await asaas.POST(asaasRequest('PAYMENT_REFUNDED','terminal-refund','2026-09-10 12:00:00'));
  await asaas.POST(asaasRequest('PAYMENT_CONFIRMED','late-after-refund','2026-09-11 12:00:00'));
  assert.equal((await prisma.billingPayment.findFirst()).state,'REFUNDED');
  assert.equal((await prisma.professional.findFirst()).status,'interessado');
});
test('fatura sem vencimento válido, ciclo duplicado ou política ausente exige revisão sem commit', async () => {
  await gerarCobrancaTerritorio(billingOptions);
  for (const dueDate of [undefined,'2026-02-30','bad']) {
    assert.equal((await asaas.POST(asaasRequest('PAYMENT_RECEIVED','invalid-'+dueDate,undefined,{
      payment:{id:'pay_test',subscription:'sub_test',customer:'cus_test',dueDate},
    }))).status,503);
  }
  delete process.env.ASAAS_OVERDUE_POLICY;
  assert.equal((await asaas.POST(asaasRequest('PAYMENT_OVERDUE','policy-unset'))).status,503);
  assert.equal(await prisma.billingPayment.count(),0);
  await asaas.POST(asaasRequest('PAYMENT_RECEIVED','correct-payment'));
  assert.equal((await asaas.POST(asaasRequest('PAYMENT_RECEIVED','duplicate-cycle',undefined,{
    payment:{id:'pay_duplicate',subscription:'sub_test',customer:'cus_test',dueDate:'2026-09-08'},
  }))).status,503);
  assert.equal(await prisma.billingPayment.count(),1);
});
async function overdueCandidate(ageDays=8, jaPagou=true) {
  await gerarCobrancaTerritorio(billingOptions);
  // Assinante com um ciclo anterior pago: vale a regra de 7 dias. Sem pagamento algum, vale o prazo curto da reserva.
  if (jaPagou) await asaas.POST(asaasRequest('PAYMENT_RECEIVED','paid-august','2026-08-08 12:00:00',{
    payment:{id:'pay_august',subscription:'sub_test',customer:'cus_test',dueDate:'2026-08-08'}}));
  await asaas.POST(asaasRequest('PAYMENT_OVERDUE','overdue-candidate'));
  await prisma.billingSubscription.updateMany({data:{overdueSince:new Date(Date.now()-ageDays*86400000).toISOString()}});
}
test('cancelamento automático respeita trava e sete dias completos', async () => {
  const {processarInadimplencia}=require('../src/lib/asaas.ts');
  await overdueCandidate(6.99);
  assert.equal((await processarInadimplencia()).evaluated,0);
  process.env.ASAAS_OVERDUE_AUTOCANCEL_ENABLED='true';
  assert.equal((await processarInadimplencia()).evaluated,0);
  assert.equal(calls.filter(c=>c.method==='DELETE').length,0);
});
test('worker concorrente cancela atraso uma vez e só webhook libera cidade', async () => {
  const {processarInadimplencia}=require('../src/lib/asaas.ts');
  await overdueCandidate();
  process.env.ASAAS_OVERDUE_AUTOCANCEL_ENABLED='true';
  await Promise.all(Array.from({length:10},()=>processarInadimplencia()));
  assert.equal(calls.filter(c=>c.method==='DELETE').length,1);
  assert.equal((await prisma.billingSubscription.findFirst()).cancellationState,'SUBMITTED');
  assert.equal(await prisma.territorySeat.count(),1);
  await asaas.POST(asaasRequest('SUBSCRIPTION_DELETED','overdue-cancelled'));
  assert.equal(await prisma.territorySeat.count(),0);
  assert.equal((await prisma.billingSubscription.findFirst()).state,'CANCELLED');
});
for (const scenario of ['overdue-already-paid','overdue-wrong-owner','overdue-fetch-failure','paid-during-check','cancel-timeout']) {
  test(`cancelamento automático ${scenario} fica para conciliação sem repetição`,async()=>{
    const {processarInadimplencia}=require('../src/lib/asaas.ts');
    await overdueCandidate();
    process.env.ASAAS_OVERDUE_AUTOCANCEL_ENABLED='true'; mode=scenario;
    await processarInadimplencia(); await processarInadimplencia();
    assert.equal((await prisma.billingSubscription.findFirst()).cancellationState,'REVIEW');
    assert.equal(calls.filter(c=>c.method==='DELETE').length,scenario==='cancel-timeout'?1:0);
    assert.equal(await prisma.territorySeat.count(),1);
  });
}
test('diagnóstico operacional é protegido, somente leitura e não contém dados pessoais',async()=>{
  const ops=require('../src/app/api/internal/operations/route.ts');
  process.env.INTERNAL_JOB_TOKEN='test-internal';
  assert.equal((await ops.GET(new NextRequest('http://localhost/api/internal/operations'))).status,403);
  await prisma.outboundMessage.create({data:{key:'ops-test',recipient:'11900000001',kind:'TEXT',state:'REVIEW',payload:{text:'CONTEUDO PRIVADO'}}});
  const r=await ops.GET(new NextRequest('http://localhost/api/internal/operations',{headers:{authorization:'Bearer test-internal'}}));
  const data=await r.json();
  assert.equal(r.headers.get('cache-control'),'no-store');
  assert.equal(data.attentionRequired,true);assert.equal(data.outbox[0].key,'ops-test');
  assert.equal(JSON.stringify(data).includes('CONTEUDO PRIVADO'),false);
  assert.equal(JSON.stringify(data).includes('11900000001'),false);
  assert.equal(calls.length,0);
  assert.equal((await prisma.outboundMessage.findFirst()).state,'REVIEW');
});
test('evento Asaas com falha fica visível e pode ser retomado uma única vez',async()=>{
  assert.equal((await asaas.POST(asaasRequest('PAYMENT_RECEIVED','retry-after-link'))).status,503);
  assert.equal((await prisma.webhookReceipt.findFirst()).state,'FAILED');
  await gerarCobrancaTerritorio(billingOptions);
  const result=await Promise.all(Array.from({length:10},()=>asaas.POST(asaasRequest('PAYMENT_RECEIVED','retry-after-link'))));
  assert.ok(result.every(r=>r.status===200));
  assert.equal((await prisma.webhookReceipt.findFirst()).state,'DONE');
  assert.equal(await prisma.territoryEvent.count(),1);
  assert.equal(await prisma.outboundMessage.count(),1);
});
test('HMAC valida bytes originais, rejeita segredo errado, formato inválido e alteração de espaços', () => {
  const raw = Buffer.from('{"a":1}');
  const signature = `sha256=${createHmac('sha256', 'key').update(raw).digest('hex')}`;
  assert.equal(assinaturaMetaValida(raw, signature, 'key'), true);
  assert.equal(assinaturaMetaValida(raw, signature, 'other'), false);
  assert.equal(assinaturaMetaValida(Buffer.from('{"a": 1}'), signature, 'key'), false);
  for (const invalid of [null, '', 'sha256=zz', 'sha1=' + 'a'.repeat(40)]) assert.equal(assinaturaMetaValida(raw, invalid, 'key'), false);
});
test('GET usa verify token separado; POST falha fechado sem app secret', async () => {
  const good = new NextRequest('http://localhost/?hub.mode=subscribe&hub.verify_token=test-verify&hub.challenge=123');
  assert.equal(await (await meta.GET(good)).text(), '123');
  assert.equal((await meta.GET(new NextRequest('http://localhost/?hub.mode=subscribe&hub.verify_token=test-token&hub.challenge=123'))).status, 403);
  delete process.env.WHATSAPP_APP_SECRET;
  assert.equal((await meta.POST(request(payload()))).status, 503);
  assert.equal(await prisma.webhookReceipt.count(), 0);
});
test('assinatura inválida, JSON inválido e corpo excessivo não produzem efeitos', async () => {
  assert.equal((await meta.POST(request(payload(), 'sha256=' + '0'.repeat(64)))).status, 403);
  assert.equal((await meta.POST(request('{'))).status, 400);
  assert.equal((await meta.POST(request('x'.repeat(1024 * 1024 + 1)))).status, 413);
  assert.equal(calls.length, 0);
  assert.equal(await prisma.webhookReceipt.count(), 0);
});
test('outro telefone e status de entrega são ignorados; texto sem ID é rejeitado', async () => {
  assert.equal((await meta.POST(request(payload('foreign', 'QUERO', 'outro-phone')))).status, 200);
  const status = payload(); delete status.entry[0].changes[0].value.messages;
  assert.equal((await meta.POST(request(status))).status, 200);
  const missing = payload(); delete missing.entry[0].changes[0].value.messages[0].id;
  assert.equal((await meta.POST(request(missing))).status, 400);
  assert.equal(calls.length, 0);
});
test('reentrega do mesmo message ID não repete resposta nem assinatura', async () => {
  assert.equal((await meta.POST(request(payload()))).status, 200);
  const firstCalls = calls.length;
  assert.equal((await meta.POST(request(payload()))).status, 200);
  assert.equal(calls.length, firstCalls);
  assert.equal(subscriptionPosts().length, 1);
});
test('20 QUERO simultâneos com IDs diferentes emitem apenas uma assinatura', async () => {
  const results = await Promise.all(Array.from({ length: 20 }, (_, i) => meta.POST(request(payload(`concurrent-${i}`)))));
  assert.ok(results.every(r => r.status === 200));
  assert.equal(subscriptionPosts().length, 1);
  assert.equal(await prisma.billingSubscription.count(), 1);
});
test('concorrência no mesmo ID não executa dois handlers', async () => {
  let runs = 0;
  const results = await Promise.allSettled(Array.from({ length: 20 }, () => processarUmaVez('test', 'same', async () => {
    runs++; await new Promise(resolve => setTimeout(resolve, 20));
  })));
  assert.equal(runs, 1);
  assert.ok(results.some(r => r.status === 'fulfilled'));
  await processarUmaVez('test', 'same', async () => { runs++; });
  assert.equal(runs, 1);
});
test('timeout após POST permanece bloqueado mesmo com novo pedido', async () => {
  mode = 'ambiguous';
  assert.equal((await gerarCobrancaTerritorio(billingOptions)).motivo, 'assinatura_requer_revisao');
  mode = '';
  assert.equal((await gerarCobrancaTerritorio(billingOptions)).motivo, 'assinatura_requer_revisao');
  assert.equal(subscriptionPosts().length, 1);
  assert.equal((await prisma.billingSubscription.findUnique({ where: { professionalId: billingOptions.professionalId } })).state, 'REVIEW');
});
test('crash persistido em CREATING não permite nova emissão', async () => {
  await prisma.billingSubscription.create({ data: { professionalId: billingOptions.professionalId, territorySlug: 'sao-paulo-sp', environment: 'sandbox' } });
  assert.equal((await gerarCobrancaTerritorio(billingOptions)).motivo, 'assinatura_requer_revisao');
  assert.equal(calls.length, 0);
});
test('falha de consulta da fatura reutiliza subscriptionId já salvo', async () => {
  mode = 'invoice-failure';
  assert.equal((await gerarCobrancaTerritorio(billingOptions)).subscriptionId, 'sub_test');
  mode = '';
  assert.equal((await gerarCobrancaTerritorio(billingOptions)).ok, true);
  assert.equal(subscriptionPosts().length, 1);
});
test('assinatura legada e falha na consulta de cliente bloqueiam criação', async () => {
  mode = 'legacy';
  assert.equal((await gerarCobrancaTerritorio(billingOptions)).motivo, 'assinatura_requer_revisao');
  assert.equal(subscriptionPosts().length, 0);
});
test('falha ao consultar cliente não é interpretada como ausência', async () => {
  mode = 'customer-get-failure';
  await gerarCobrancaTerritorio(billingOptions);
  assert.equal(calls.filter(c => c.method === 'POST').length, 0);
});
test('billing desativado e ambiente indefinido impedem requisições financeiras', async () => {
  process.env.ASAAS_BILLING_ENABLED = 'false';
  assert.equal((await gerarCobrancaTerritorio(billingOptions)).motivo, 'cobranca_desabilitada');
  process.env.ASAAS_BILLING_ENABLED = 'true'; delete process.env.ASAAS_ENV;
  assert.equal((await gerarCobrancaTerritorio(billingOptions)).motivo, 'cobranca_desabilitada');
  assert.equal(calls.length, 0);
});
test('primeiro CPF recebido é utilizado na mesma tentativa', async () => {
  await prisma.professional.update({ where: { id: billingOptions.professionalId }, data: { cpf: null, status: 'interessado' } });
  assert.equal((await meta.POST(request(payload('cpf-first', '529.982.247-25')))).status, 200);
  assert.equal(calls.find(c => c.path === '/v3/customers' && c.method === 'POST').body.cpfCnpj, '52998224725');
  assert.equal(subscriptionPosts().length, 1);
});
test('falha de resposta WhatsApp permite retry sem nova assinatura', async () => {
  mode = 'message-failure';
  assert.equal((await meta.POST(request(payload()))).status, 503);
  mode = '';
  assert.equal((await meta.POST(request(payload()))).status, 200);
  assert.equal(subscriptionPosts().length, 1);
});
test('Asaas rejeita autenticação errada e assinatura sem vínculo', async () => {
  const bad = asaasRequest('PAYMENT_RECEIVED', 'e1'); bad.headers.set('asaas-access-token', 'bad');
  assert.equal((await asaas.POST(bad)).status, 403);
  assert.equal((await asaas.POST(asaasRequest('PAYMENT_RECEIVED', 'e2'))).status, 503);
  assert.equal(await prisma.webhookReceipt.count({where:{provider:'asaas',eventId:'e2',state:'FAILED'}}), 1);
});
test('cobranças de outros sistemas não bloqueiam fila Asaas nem alteram profissionais', async () => {
  const standalone = asaasRequest('PAYMENT_RECEIVED', 'standalone', undefined, {
    payment: { id: 'pay_other', customer: 'other' },
  });
  assert.equal((await asaas.POST(standalone)).status, 200);
  assert.equal((await asaas.POST(asaasRequest('SUBSCRIPTION_DELETED', 'foreign-sub', undefined, {
    subscription: { id: 'sub_other', customer: 'other' },
  }))).status, 200);
  assert.equal(await prisma.territoryEvent.count(), 0);
});
test('CPF não é coletado pelo webhook enquanto cobrança estiver desabilitada', async () => {
  process.env.ASAAS_BILLING_ENABLED = 'false';
  await prisma.professional.update({ where: { id: billingOptions.professionalId }, data: { cpf: null, status: 'interessado' } });
  await meta.POST(request(payload('disabled-cpf', '52998224725')));
  assert.equal((await prisma.professional.findUnique({ where: { id: billingOptions.professionalId } })).cpf, null);
  assert.equal(calls.length, 0);
});
test('não quero não gera cobrança; pedido de informação também não', async () => {
  await meta.POST(request(payload('question', 'quero saber os preços')));
  // A dúvida recebe só uma orientação por WhatsApp; nenhuma chamada financeira.
  assert.equal(calls.filter(c => !c.path.endsWith('/messages')).length, 0);
  await meta.POST(request(payload('optout', 'não quero')));
  assert.equal(subscriptionPosts().length, 0);
  assert.equal((await prisma.professional.findUnique({ where: { id: billingOptions.professionalId } })).status, 'recusado');
});
test('cadastros ambíguos com e sem DDI são bloqueados antes de cobrar', async () => {
  await prisma.professional.create({ data: { nome: 'Outro cadastro', whatsapp: '55' + billingOptions.whatsapp,
    territorySlug: 'sao-paulo-sp', cpf: billingOptions.cpf, status: 'contatado' } });
  assert.equal((await meta.POST(request(payload('ambiguous-sender')))).status, 503);
  assert.equal(calls.length, 0);
});
test('evento Asaas duplicado aplica alteração uma vez, cancelamento usa objeto subscription', async () => {
  await gerarCobrancaTerritorio(billingOptions);
  const results = await Promise.all(Array.from({ length: 10 }, () => asaas.POST(asaasRequest('PAYMENT_RECEIVED', 'paid'))));
  assert.ok(results.every(r => r.status === 200));
  assert.equal(await prisma.territoryEvent.count(), 1);
  assert.equal(calls.filter(c => c.path.endsWith('/messages')).length, 0);
  assert.equal(await prisma.outboundMessage.count({where:{kind:'BILLING'}}), 1);
  assert.equal((await prisma.professional.findUnique({ where: { id: billingOptions.professionalId } })).status, 'assinante');
  assert.equal((await asaas.POST(asaasRequest('SUBSCRIPTION_DELETED', 'cancelled', '2026-09-08 12:01:00', { payment: undefined }))).status, 200);
  assert.equal((await prisma.professional.findUnique({ where: { id: billingOptions.professionalId } })).status, 'cancelado');
  await asaas.POST(asaasRequest('PAYMENT_CONFIRMED', 'late', '2026-09-08 12:02:00'));
  assert.equal((await prisma.professional.findUnique({ where: { id: billingOptions.professionalId } })).status, 'cancelado');
});
test('exclusão de fatura diferente e pagamento antigo não alteram período atual', async () => {
  await gerarCobrancaTerritorio(billingOptions);
  await asaas.POST(asaasRequest('PAYMENT_RECEIVED', 'paid', '2026-09-08 12:02:00'));
  await asaas.POST(asaasRequest('PAYMENT_DELETED', 'deleted-other', '2026-09-08 12:03:00', {
    payment: { id: 'pay_other', subscription: 'sub_test', customer: 'cus_test', dueDate: '2026-10-08' },
  }));
  assert.equal((await prisma.professional.findUnique({ where: { id: billingOptions.professionalId } })).status, 'assinante');
  await asaas.POST(asaasRequest('PAYMENT_REFUNDED', 'refunded', '2026-09-08 12:04:00'));
  await asaas.POST(asaasRequest('PAYMENT_RECEIVED', 'old', '2026-09-08 12:01:00'));
  assert.equal((await prisma.professional.findUnique({ where: { id: billingOptions.professionalId } })).status, 'interessado');
});

test('pagamento é commitado com aviso durável; falha Meta fica em revisão sem envio duplicado', async () => {
  const { processarOutbox } = require('../src/lib/outbox.ts');
  await gerarCobrancaTerritorio(billingOptions);
  mode = 'message-failure';
  assert.equal((await asaas.POST(asaasRequest('PAYMENT_RECEIVED', 'durable-paid'))).status, 200);
  const job = await prisma.outboundMessage.findFirst();
  assert.equal(job.state, 'PENDING');
  assert.equal(calls.filter(c => c.path.endsWith('/messages')).length, 0);
  await processarOutbox();
  assert.equal((await prisma.outboundMessage.findUnique({where:{key:job.key}})).state, 'REVIEW');
  mode = '';
  await asaas.POST(asaasRequest('PAYMENT_RECEIVED', 'durable-paid'));
  await processarOutbox();
  assert.equal(calls.filter(c => c.path.endsWith('/messages')).length, 1);
  assert.equal(await prisma.outboundMessage.count(), 1);
});
test('avisos financeiros recebem callback de entrega pela outbox', async () => {
  const { processarOutbox, registrarEntregas } = require('../src/lib/outbox.ts');
  await gerarCobrancaTerritorio(billingOptions);
  await asaas.POST(asaasRequest('PAYMENT_RECEIVED', 'delivery-paid'));
  await processarOutbox();
  const job = await prisma.outboundMessage.findFirst();
  assert.equal(job.state, 'SENT');
  await registrarEntregas(delivery(job.messageId));
  assert.equal((await prisma.outboundMessage.findUnique({where:{key:job.key}})).state, 'DELIVERED');
});
test('cancelamento fora de ordem é terminal e bloqueia aviso de ativação ainda pendente', async () => {
  const { processarOutbox } = require('../src/lib/outbox.ts');
  await gerarCobrancaTerritorio(billingOptions);
  await asaas.POST(asaasRequest('PAYMENT_RECEIVED', 'paid-newer', '2026-09-08 12:03:00'));
  await asaas.POST(asaasRequest('SUBSCRIPTION_DELETED', 'cancel-older', '2026-09-08 12:01:00'));
  await processarOutbox();
  const sent = calls.filter(c => c.path.endsWith('/messages'));
  assert.equal(sent.length, 1);
  assert.equal(sent[0].body.type, 'template');
  assert.equal(sent[0].body.template.name, 'assinatura_cancelada');
  assert.equal(sent[0].body.text, undefined);
  assert.equal(await prisma.territorySeat.count(), 0);
  assert.equal((await prisma.billingSubscription.findFirst()).cancellationState, 'CONFIRMED');
  assert.equal(await prisma.outboundMessage.count({where:{state:'REVIEW'}}), 1);
});
test('aviso financeiro usa template pt_BR e cidade da assinatura, nunca texto legado', async () => {
  const { processarOutbox } = require('../src/lib/outbox.ts');
  await gerarCobrancaTerritorio(billingOptions);
  await asaas.POST(asaasRequest('PAYMENT_RECEIVED', 'template-paid'));
  const job = await prisma.outboundMessage.findFirst();
  await prisma.outboundMessage.update({ where: { key: job.key }, data: {
    payload: { ...job.payload, text: 'Texto legado que nao deve ser enviado', city: 'Cidade incorreta' },
  } });
  await Promise.all([processarOutbox(), processarOutbox(), processarOutbox()]);
  const sent = calls.filter(c => c.path.endsWith('/messages'));
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].body, {
    messaging_product: 'whatsapp', to: '5511900000001', type: 'template',
    template: { name: 'pagamento_confirmado', language: { code: 'pt_BR' },
      components: [{ type: 'body', parameters: [{ type: 'text', text: 'São Paulo/SP' }] }] },
  });
  assert.equal((await prisma.outboundMessage.findUnique({where:{key:job.key}})).attempts, 1);
});
test('trava financeira ausente ou falsa preserva fila sem tentativas nem bloqueio de outros avisos', async () => {
  const { processarOutbox } = require('../src/lib/outbox.ts');
  const { enviarAvisoFinanceiro } = require('../src/lib/whatsapp.ts');
  await gerarCobrancaTerritorio(billingOptions);
  await asaas.POST(asaasRequest('PAYMENT_RECEIVED', 'gated-paid'));
  const job = await prisma.outboundMessage.findFirst();
  await prisma.outboundMessage.createMany({ data: Array.from({ length: 12 }, (_, i) => ({
    key: 'gated-extra-' + i, kind: 'BILLING', recipient: job.recipient, payload: job.payload,
    createdAt: new Date('2020-01-01'),
  })) });
  await prisma.outboundMessage.create({ data: { key: 'unblocked-text', kind: 'TEXT',
    recipient: job.recipient, payload: { text: 'Resposta solicitada de teste' } } });
  delete process.env.WHATSAPP_BILLING_TEMPLATES_ENABLED;
  assert.equal((await enviarAvisoFinanceiro(job.recipient, 'PAID', 'São Paulo/SP')).ok, false);
  assert.equal((await processarOutbox()).processed, 1);
  for (const value of ['false', 'TRUE', '1']) {
    process.env.WHATSAPP_BILLING_TEMPLATES_ENABLED = value;
    assert.equal((await processarOutbox()).processed, 0);
  }
  assert.equal(await prisma.outboundMessage.count({where:{kind:'BILLING',state:'PENDING',attempts:0}}), 13);
  assert.equal(calls.filter(c => c.path.endsWith('/messages')).length, 1);
  assert.equal(calls.find(c => c.path.endsWith('/messages')).body.type, 'text');
});
test('aviso financeiro pendente pode retomar após liberação sem depender de habilitar cobranças', async () => {
  const { processarOutbox } = require('../src/lib/outbox.ts');
  await gerarCobrancaTerritorio(billingOptions);
  await asaas.POST(asaasRequest('PAYMENT_RECEIVED', 'resume-paid'));
  process.env.WHATSAPP_BILLING_TEMPLATES_ENABLED = 'false';
  assert.equal((await processarOutbox()).processed, 0);
  process.env.ASAAS_BILLING_ENABLED = 'false';
  process.env.WHATSAPP_BILLING_TEMPLATES_ENABLED = 'true';
  assert.equal((await processarOutbox()).processed, 1);
  assert.equal((await prisma.outboundMessage.findFirst()).state, 'SENT');
  assert.equal(subscriptionPosts().length, 1); // somente criação fictícia anterior à trava
});
for (const failureMode of ['message-timeout', 'message-no-id']) {
  test(`template financeiro ${failureMode} exige revisão sem repetição ou fallback em texto`, async () => {
    const { processarOutbox } = require('../src/lib/outbox.ts');
    await gerarCobrancaTerritorio(billingOptions);
    await asaas.POST(asaasRequest('PAYMENT_RECEIVED', failureMode));
    mode = failureMode;
    await processarOutbox();
    await processarOutbox();
    const job = await prisma.outboundMessage.findFirst();
    assert.equal(job.state, 'REVIEW');
    assert.equal(job.attempts, 1);
    assert.equal(job.messageId, null);
    const sent = calls.filter(c => c.path.endsWith('/messages'));
    assert.equal(sent.length, 1);
    assert.equal(sent[0].body.type, 'template');
  });
}
test('template financeiro com destinatário divergente não é enviado', async () => {
  const { processarOutbox } = require('../src/lib/outbox.ts');
  await gerarCobrancaTerritorio(billingOptions);
  await asaas.POST(asaasRequest('PAYMENT_RECEIVED', 'wrong-recipient'));
  await prisma.outboundMessage.updateMany({data:{recipient:'11900000002'}});
  await processarOutbox();
  assert.equal((await prisma.outboundMessage.findFirst()).state, 'REVIEW');
  assert.equal(calls.filter(c => c.path.endsWith('/messages')).length, 0);
});
test('remetente financeiro recusa ação ou cidade inválida sem rede', async () => {
  const { enviarAvisoFinanceiro } = require('../src/lib/whatsapp.ts');
  for (const [action, city] of [['OTHER', 'São Paulo/SP'], ['PAID', '  '], ['CANCELLED', 'x'.repeat(201)]]) {
    assert.equal((await enviarAvisoFinanceiro(billingOptions.whatsapp, action, city)).ok, false);
  }
  assert.equal(calls.length, 0);
});
test('kind desconhecido da outbox não é tratado como convite', async () => {
  const { processarOutbox } = require('../src/lib/outbox.ts');
  await prisma.outboundMessage.create({data:{key:'unknown-kind',kind:'UNKNOWN',recipient:billingOptions.whatsapp,payload:{}}});
  await processarOutbox();
  assert.equal((await prisma.outboundMessage.findFirst()).state, 'REVIEW');
  assert.equal(calls.length, 0);
});
test('cancelamento em um passo pelo titular autenticado; número estranho não cancela', async () => {
  await gerarCobrancaTerritorio(billingOptions);
  await prisma.professional.update({where:{id:billingOptions.professionalId},data:{status:'assinante',recebePedidos:true,recebePedidosEm:new Date()}});
  await meta.POST(request(payload('cancel-foreign', 'CANCELAR ASSINATURA', 'test-phone', '5511900000002')));
  assert.equal(calls.filter(c => c.method === 'DELETE').length, 0);
  assert.equal((await prisma.billingSubscription.findFirst()).cancellationState, null);
  await meta.POST(request(payload('cancel-request', 'CANCELAR ASSINATURA')));
  assert.equal(calls.filter(c => c.method === 'DELETE').length, 1);
  assert.equal((await prisma.billingSubscription.findFirst()).cancellationState, 'SUBMITTED');
  assert.equal(await prisma.territorySeat.count(), 1); // só liberar no evento confirmado
  await asaas.POST(asaasRequest('SUBSCRIPTION_DELETED', 'cancel-confirmed'));
  assert.equal((await prisma.professional.findFirst()).status, 'cancelado');
  assert.equal(await prisma.territorySeat.count(), 0);
  await meta.POST(request(payload('cancel-again', 'CONFIRMAR CANCELAMENTO')));
  assert.equal(calls.filter(c => c.method === 'DELETE').length, 1);
});
test('pedido legado REQUESTED (fluxo antigo) é concluído por um novo CANCELAR', async () => {
  await gerarCobrancaTerritorio(billingOptions);
  await prisma.billingSubscription.update({where:{professionalId:billingOptions.professionalId},data:{cancellationState:'REQUESTED',cancellationRequestedAt:new Date(Date.now()-31*60_000)}});
  assert.match(await cancelarAssinatura(billingOptions.professionalId), /^Pronto: cancelamos/);
  assert.equal(calls.filter(c => c.method === 'DELETE').length, 1);
  assert.equal((await prisma.billingSubscription.findFirst()).cancellationState, 'SUBMITTED');
});
test('dez cancelamentos concorrentes emitem somente um DELETE', async () => {
  await gerarCobrancaTerritorio(billingOptions);
  await Promise.all(Array.from({length:10},()=>cancelarAssinatura(billingOptions.professionalId)));
  assert.equal(calls.filter(c => c.method === 'DELETE').length, 1);
  assert.equal((await prisma.billingSubscription.findFirst()).cancellationState, 'SUBMITTED');
});
test('timeout de cancelamento exige revisão, não reemite DELETE nem libera cidade', async () => {
  await gerarCobrancaTerritorio(billingOptions);
  mode = 'cancel-timeout';
  await cancelarAssinatura(billingOptions.professionalId);
  mode = '';
  assert.match(await cancelarAssinatura(billingOptions.professionalId), /em conferência/);
  assert.equal(calls.filter(c => c.method === 'DELETE').length, 1);
  assert.equal((await prisma.billingSubscription.findFirst()).cancellationState, 'REVIEW');
  assert.equal(await prisma.territorySeat.count(), 1);
});
test('cancelamento confere vínculo remoto antes de apagar assinatura', async () => {
  await gerarCobrancaTerritorio(billingOptions);
  mode = 'cancel-mismatch';
  await cancelarAssinatura(billingOptions.professionalId);
  assert.equal(calls.filter(c => c.method === 'DELETE').length, 0);
  assert.equal((await prisma.billingSubscription.findFirst()).cancellationState, 'REVIEW');
});
test('callback durante DELETE não regride cancelamento confirmado para submetido', async () => {
  await gerarCobrancaTerritorio(billingOptions);
  mode = 'cancel-early-webhook';
  await cancelarAssinatura(billingOptions.professionalId);
  const billing = await prisma.billingSubscription.findFirst();
  assert.equal(billing.state, 'CANCELLED');
  assert.equal(billing.cancellationState, 'CONFIRMED');
});
test('desativar novas cobranças não impede cancelamento de contrato já existente', async () => {
  await gerarCobrancaTerritorio(billingOptions);
  process.env.ASAAS_BILLING_ENABLED = 'false';
  await cancelarAssinatura(billingOptions.professionalId);
  assert.equal(calls.filter(c => c.method === 'DELETE').length, 1);
});
test('titular não verificado e ambiente divergente não iniciam cancelamento', async () => {
  await gerarCobrancaTerritorio(billingOptions);
  await prisma.professional.update({where:{id:billingOptions.professionalId},data:{verifiedAt:null}});
  await cancelarAssinatura(billingOptions.professionalId);
  assert.equal((await prisma.billingSubscription.findFirst()).cancellationState, null);
  await prisma.professional.update({where:{id:billingOptions.professionalId},data:{verifiedAt:new Date()}});
  process.env.ASAAS_ENV='production';
  await cancelarAssinatura(billingOptions.professionalId);
  assert.equal((await prisma.billingSubscription.findFirst()).cancellationState, null);
  assert.equal(calls.filter(c=>c.method==='DELETE').length,0);
});
test('não quero, quero cancelar e cancelar pedido não encerram contrato; cancelamento pendente não reenvia fatura', async () => {
  await gerarCobrancaTerritorio(billingOptions);
  await prisma.professional.update({where:{id:billingOptions.professionalId},data:{status:'assinante',recebePedidos:true,recebePedidosEm:new Date()}});
  await meta.POST(request(payload('not-cancel', 'não quero')));
  await meta.POST(request(payload('want-cancel', 'quero cancelar')));
  await meta.POST(request(payload('cancel-order', 'cancelar pedido')));
  assert.equal((await prisma.billingSubscription.findFirst()).cancellationState,null);
  assert.equal(calls.filter(c=>c.method==='DELETE').length,0);
  mode = 'cancel-timeout';
  await cancelarAssinatura(billingOptions.professionalId);
  mode = '';
  assert.equal((await gerarCobrancaTerritorio(billingOptions)).ok,false);
  assert.equal(subscriptionPosts().length,1);
});


// ---------------------------------------------------------------------------
// Auditoria de 19/11/2026 — cada teste abaixo falhava antes da correção.
// Dados fictícios; nenhuma rede real.
// ---------------------------------------------------------------------------
function publicRequestIp(route, body, ip) {
  return new NextRequest('https://pedreirosbr.com.br/api/' + route, { method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'https://pedreirosbr.com.br', 'x-forwarded-for': '203.0.113.9, ' + ip }, body: JSON.stringify(body) });
}
function jobRequest() {
  process.env.INTERNAL_JOB_TOKEN = 'job-token';
  return new NextRequest('http://localhost/api/internal/jobs', { method: 'POST', headers: { authorization: 'Bearer job-token' } });
}
const leadBody = (whatsapp, extra = {}) => ({ servico: 'reboco', territorySlug: 'sao-paulo-sp', uf: 'SP', whatsapp,
  quoteConsent: false, consentVersion: '2026-09-08', resumo: 'x', materials: 'y', ...extra });

test('nono dígito: forma canônica do telefone', () => {
  const { normalizarWhatsApp } = require('../src/lib/public-request.ts');
  assert.equal(normalizarWhatsApp('(35) 98765-4321'), '35987654321');
  assert.equal(normalizarWhatsApp('3587654321'), '35987654321'); // celular digitado no formato antigo
  assert.equal(normalizarWhatsApp('+55 11 98765-4321'), '11987654321');
  assert.equal(normalizarWhatsApp('3532221111'), '3532221111'); // fixo não ganha o 9
  assert.equal(normalizarWhatsApp('123'), null);
});
test('nono dígito: cliente de DDD 35 confirma mesmo com remetente da Meta sem o 9', async () => {
  const route = require('../src/app/api/lead/route.ts');
  const r = await route.POST(publicRequest('lead', leadBody('35987654321', { territorySlug: 'pocos-de-caldas-mg', uf: 'MG' })));
  const command = new URL((await r.json()).verificationUrl).searchParams.get('text');
  assert.equal((await meta.POST(request(payload('nono-lead', command, 'test-phone', '553587654321')))).status, 200);
  assert.ok((await prisma.lead.findFirst({ where: { whatsapp: '35987654321' } })).verifiedAt);
  const reply = await prisma.outboundMessage.findFirst();
  assert.match(reply.key, /^verification:/);
  assert.equal(reply.recipient, '553587654321'); // responde ao identificador que a Meta enviou
});
test('nono dígito: profissional de DDD 31 confirma, é convidado e responde QUERO', async () => {
  const route = require('../src/app/api/profissional/route.ts');
  const { notificarFilaCidade } = require('../src/lib/fila.ts');
  const r = await route.POST(publicRequest('profissional', { nome: 'Pedreiro Fictício', whatsapp: '31987654321',
    territorySlug: 'belo-horizonte-mg', consent: true, consentVersion: '2026-12-08' }));
  const command = new URL((await r.json()).verificationUrl).searchParams.get('text');
  await meta.POST(request(payload('nono-pro', command, 'test-phone', '553187654321')));
  const pro = await prisma.professional.findUnique({ where: { whatsapp: '31987654321' } });
  assert.equal(pro.status, 'capturado');
  await prisma.territory.create({ data: { slug: 'belo-horizonte-mg', nome: 'Belo Horizonte', tipo: 'cidade', uf: 'MG', assinaturaAtiva: true } });
  process.env.COBRANCA_CIDADES_LIBERADAS = 'sao-paulo-sp,belo-horizonte-mg';
  await pedidoAguardando('belo-horizonte-mg', '31955550001');
  await notificarFilaCidade('belo-horizonte-mg');
  await meta.POST(request(payload('nono-quero', 'QUERO', 'test-phone', '553187654321')));
  assert.equal((await prisma.professional.findUnique({ where: { id: pro.id } })).status, 'interessado');
});
test('evento: teto por origem, nome da base interna e meta restrito', async () => {
  const route = require('../src/app/api/evento/route.ts');
  const body = { territorySlug: 'osasco-sp', nomeTerritorio: 'TEXTO DO VISITANTE', uf: 'SP', tipo: 'calculo', servico: 'reboco',
    meta: { totalMax: 1234, lixo: 'x'.repeat(5000), aninhado: { a: 1 } } };
  const statuses = [];
  for (let i = 0; i < 125; i++) statuses.push((await route.POST(publicRequestIp('evento', body, '198.51.100.7'))).status);
  assert.equal(statuses.filter(s => s === 200).length, 120);
  assert.equal(statuses.filter(s => s === 429).length, 5);
  // Outra origem não é afetada pelo teto da primeira.
  assert.equal((await route.POST(publicRequestIp('evento', body, '198.51.100.8'))).status, 200);
  const territory = await prisma.territory.findUnique({ where: { slug: 'osasco-sp' } });
  assert.equal(territory.nome, 'Osasco');
  assert.equal(territory.calculos, 121);
  assert.deepEqual((await prisma.territoryEvent.findFirst({ where: { territorySlug: 'osasco-sp' } })).meta, { totalMax: 1234 });
  assert.equal((await route.POST(publicRequestIp('evento', { ...body, servico: 'servico-inventado' }, '198.51.100.9'))).status, 200);
  assert.equal(await prisma.territoryEvent.count({ where: { servico: 'servico-inventado' } }), 0);
});
test('cadastros: teto por origem mesmo variando o telefone', async () => {
  const route = require('../src/app/api/lead/route.ts');
  const statuses = [];
  for (let i = 0; i < 23; i++) statuses.push((await route.POST(publicRequestIp('lead', leadBody('1198' + String(1000000 + i)), '198.51.100.20'))).status);
  assert.equal(statuses.filter(s => s === 200).length, 20);
  assert.equal(statuses.filter(s => s === 429).length, 3);
  assert.equal(await prisma.lead.count(), 20);
});
test('limpeza: pedido nunca confirmado é apagado em 7 dias; confirmado é preservado', async () => {
  const jobs = require('../src/app/api/internal/jobs/route.ts');
  const base = { servico: 'reboco', territorySlug: 'sao-paulo-sp', origem: 'calculadora' };
  await prisma.lead.create({ data: { ...base, id: 'antigo-nao-confirmado', whatsapp: '11911110001', createdAt: new Date(Date.now() - 8 * 86400000) } });
  await prisma.lead.create({ data: { ...base, id: 'recente-nao-confirmado', whatsapp: '11911110002', createdAt: new Date(Date.now() - 6 * 86400000) } });
  await prisma.lead.create({ data: { ...base, id: 'antigo-confirmado', whatsapp: '11911110003', createdAt: new Date(Date.now() - 90 * 86400000), verifiedAt: new Date(Date.now() - 90 * 86400000) } });
  assert.equal((await jobs.POST(jobRequest())).status, 200);
  assert.deepEqual((await prisma.lead.findMany({ select: { id: true }, orderBy: { id: 'asc' } })).map(l => l.id), ['antigo-confirmado', 'recente-nao-confirmado']);
});
test('fila: convite sem resposta expira e a vez passa ao próximo', async () => {
  const jobs = require('../src/app/api/internal/jobs/route.ts');
  await prisma.professional.create({ data: { id: 'segundo', nome: 'Segundo Fictício', whatsapp: '11900000002', territorySlug: 'sao-paulo-sp', status: 'capturado', verifiedAt: new Date() } });
  await pedidoAguardando();
  // Dentro do prazo (47 h): ninguém mais é convidado.
  await prisma.$executeRawUnsafe(`UPDATE "Professional" SET "updatedAt" = (now() AT TIME ZONE 'UTC') - interval '47 hours' WHERE id = 'test-professional'`);
  await jobs.POST(jobRequest());
  assert.equal((await prisma.professional.findUnique({ where: { id: 'segundo' } })).status, 'capturado');
  // Passado o prazo (49 h): o primeiro expira e o segundo recebe o convite.
  await prisma.$executeRawUnsafe(`UPDATE "Professional" SET "updatedAt" = (now() AT TIME ZONE 'UTC') - interval '49 hours' WHERE id = 'test-professional'`);
  await jobs.POST(jobRequest());
  assert.equal((await prisma.professional.findUnique({ where: { id: billingOptions.professionalId } })).status, 'expirado');
  assert.equal((await prisma.professional.findUnique({ where: { id: 'segundo' } })).status, 'contatado');
  assert.equal(await prisma.outboundMessage.count({ where: { kind: 'INVITE', recipient: '11900000002' } }), 1);
});
test('fila: quem expirou volta à fila ao se cadastrar de novo e recebe novo convite', async () => {
  const route = require('../src/app/api/profissional/route.ts');
  const { notificarFilaCidade } = require('../src/lib/fila.ts');
  // Convite antigo já enviado a este profissional, com a chave do cadastro anterior.
  const antigo = await prisma.professional.findUnique({ where: { id: billingOptions.professionalId } });
  await prisma.outboundMessage.create({ data: { key: `invite:${antigo.id}:${antigo.createdAt.getTime() - 1000}`, recipient: antigo.whatsapp, kind: 'INVITE', payload: {}, state: 'DELIVERED' } });
  await prisma.professional.update({ where: { id: antigo.id }, data: { status: 'expirado' } });
  const r = await route.POST(publicRequest('profissional', { nome: 'Teste', whatsapp: billingOptions.whatsapp, territorySlug: 'sao-paulo-sp', consent: true, consentVersion: '2026-12-08' }));
  const command = new URL((await r.json()).verificationUrl).searchParams.get('text');
  await meta.POST(request(payload('volta-fila', command)));
  assert.equal((await prisma.professional.findUnique({ where: { id: antigo.id } })).status, 'capturado');
  await pedidoAguardando();
  await notificarFilaCidade('sao-paulo-sp');
  assert.equal((await prisma.professional.findUnique({ where: { id: antigo.id } })).status, 'contatado');
  assert.equal(await prisma.outboundMessage.count({ where: { kind: 'INVITE' } }), 2);
});
test('fila: quem tem cobrança ou vaga reservada não expira pelo prazo do convite', async () => {
  const jobs = require('../src/app/api/internal/jobs/route.ts');
  await gerarCobrancaTerritorio(billingOptions);
  await prisma.professional.update({ where: { id: billingOptions.professionalId }, data: { status: 'interessado' } });
  await prisma.$executeRawUnsafe(`UPDATE "Professional" SET "updatedAt" = now() - interval '30 days' WHERE id = 'test-professional'`);
  await jobs.POST(jobRequest());
  assert.equal((await prisma.professional.findUnique({ where: { id: billingOptions.professionalId } })).status, 'interessado');
  assert.ok(await prisma.territorySeat.findUnique({ where: { territorySlug: 'sao-paulo-sp' } }));
});
test('dúvida com a palavra "não" não tira da fila; recusa isolada tira', async () => {
  await meta.POST(request(payload('duvida-1', 'Oi, não entendi. Como funciona e quanto custa?')));
  await meta.POST(request(payload('duvida-2', 'Não sei se vale a pena, pode explicar?')));
  assert.equal((await prisma.professional.findUnique({ where: { id: billingOptions.professionalId } })).status, 'contatado');
  // Uma única orientação por hora, sem chamada financeira.
  assert.equal(await prisma.outboundMessage.count({ where: { key: { startsWith: 'invite-help:' } } }), 1);
  assert.equal(calls.filter(c => !c.path.endsWith('/messages')).length, 0);
  await meta.POST(request(payload('recusa', 'Não.')));
  assert.equal((await prisma.professional.findUnique({ where: { id: billingOptions.professionalId } })).status, 'recusado');
});
test('diagnóstico mostra vaga reservada há mais de 5 dias sem fatura registrada', async () => {
  const ops = require('../src/app/api/internal/operations/route.ts');
  process.env.INTERNAL_JOB_TOKEN = 'job-token';
  const read = async () => (await ops.GET(new NextRequest('http://localhost/api/internal/operations', { headers: { authorization: 'Bearer job-token' } }))).json();
  await gerarCobrancaTerritorio(billingOptions);
  assert.equal((await read()).billing.length, 0);
  await prisma.$executeRawUnsafe(`UPDATE "BillingSubscription" SET "createdAt" = now() - interval '6 days'`);
  const report = await read();
  assert.equal(report.billing.length, 1);
  assert.equal(report.attentionRequired, true);
});
test('recusa temporária da Meta é repetida com espera; timeout continua em revisão', async () => {
  const route = require('../src/app/api/lead/route.ts');
  const { processarOutbox } = require('../src/lib/outbox.ts');
  const r = await route.POST(publicRequest('lead', leadBody('11987650000')));
  const command = new URL((await r.json()).verificationUrl).searchParams.get('text');
  mode = 'message-transient';
  await meta.POST(request(payload('transient', command, 'test-phone', '5511987650000')));
  let job = await prisma.outboundMessage.findFirst({ where: { recipient: '5511987650000' } });
  assert.equal(job.state, 'PENDING');
  assert.equal(job.attempts, 1);
  assert.ok(job.nextAttemptAt > new Date());
  // Antes do horário marcado nada é reenviado.
  const before = calls.length;
  await processarOutbox();
  assert.equal(calls.length, before);
  // Chegada a hora, com a Meta normalizada, a mensagem sai uma única vez.
  mode = '';
  await prisma.$executeRawUnsafe(`UPDATE "OutboundMessage" SET "nextAttemptAt" = now() - interval '1 hour'`);
  await processarOutbox();
  job = await prisma.outboundMessage.findUnique({ where: { key: job.key } });
  assert.equal(job.state, 'SENT');
  assert.equal(calls.filter(c => c.path.endsWith('/messages')).length, 2);
});
test('recusa temporária persistente vai para revisão após a 4ª tentativa', async () => {
  const { processarOutbox } = require('../src/lib/outbox.ts');
  await prisma.outboundMessage.create({ data: { key: 'persistente', recipient: '5511900000009', kind: 'TEXT', payload: { text: 'teste' } } });
  mode = 'message-transient';
  for (let i = 0; i < 6; i++) {
    await processarOutbox();
    await prisma.$executeRawUnsafe(`UPDATE "OutboundMessage" SET "nextAttemptAt" = now() - interval '1 hour'`);
  }
  const job = await prisma.outboundMessage.findUnique({ where: { key: 'persistente' } });
  assert.equal(job.state, 'REVIEW');
  assert.equal(job.attempts, 4);
});


// ---------------------------------------------------------------------------
// Ativação da cobrança — dezembro/2026.
// Convite no primeiro pedido, cobrança que não trava a cidade e entrega do que
// a tela promete. Dados fictícios; nenhuma rede real.
// ---------------------------------------------------------------------------
const textos = () => calls.filter(c => c.path.endsWith('/messages') && c.body?.type === 'text').map(c => c.body.text.body);
const modelos = () => calls.filter(c => c.path.endsWith('/messages') && c.body?.type === 'template').map(c => c.body.template);
const pro = () => prisma.professional.findUnique({ where: { id: billingOptions.professionalId } });
const pedidoBody = (extra = {}) => ({ servico: 'reboco', territorySlug: 'sao-paulo-sp', uf: 'SP', whatsapp: '11955550001',
  valores: { area: 40, acabamento: 'liso' }, quoteConsent: true, consentVersion: '2026-09-08', ...extra });
async function pedirEConfirmar(id, extra = {}, editar = t => t) {
  const route = require('../src/app/api/lead/route.ts');
  const body = pedidoBody(extra);
  const r = await route.POST(publicRequest('lead', body));
  assert.equal(r.status, 200);
  const command = new URL((await r.json()).verificationUrl).searchParams.get('text');
  await meta.POST(request(payload(id, editar(command), 'test-phone', '55' + body.whatsapp)));
  return command;
}

test('convite: só sai quando há pedido confirmado aguardando dentro do prazo de entrega', async () => {
  const { notificarFilaCidade } = require('../src/lib/fila.ts');
  await prisma.professional.update({ where: { id: billingOptions.professionalId }, data: { status: 'capturado' } });
  // Cidade aberta, mas sem pedido para entregar: ninguém é chamado.
  await notificarFilaCidade('sao-paulo-sp');
  assert.equal(await prisma.outboundMessage.count({ where: { kind: 'INVITE' } }), 0);
  // Pedido de 8 dias atrás já saiu do prazo de entrega.
  await pedidoAguardando('sao-paulo-sp', '11955550009', { createdAt: new Date(Date.now() - 8 * 86400000) });
  await notificarFilaCidade('sao-paulo-sp');
  assert.equal(await prisma.outboundMessage.count({ where: { kind: 'INVITE' } }), 0);
  await pedidoAguardando();
  await notificarFilaCidade('sao-paulo-sp');
  assert.equal(await prisma.outboundMessage.count({ where: { kind: 'INVITE' } }), 1);
  assert.equal((await pro()).status, 'contatado');
});

test('primeiro pedido confirmado e autorizado abre a cidade e convida o primeiro da fila', async () => {
  const jobs = require('../src/app/api/internal/jobs/route.ts');
  await prisma.territory.deleteMany();
  await prisma.professional.update({ where: { id: billingOptions.professionalId }, data: { status: 'capturado' } });
  await jobs.POST(jobRequest());
  assert.equal(modelos().length, 0);
  await pedirEConfirmar('abre-cidade');
  const cidade = await prisma.territory.findUnique({ where: { slug: 'sao-paulo-sp' } });
  assert.equal(cidade.assinaturaAtiva, true);
  assert.equal(cidade.leads, 1);
  await jobs.POST(jobRequest());
  assert.equal((await pro()).status, 'contatado');
  assert.deepEqual(modelos().map(t => t.name), ['convite_territorio']);
  assert.equal(subscriptionPosts().length, 0);
});

test('cidade aberta não volta a fechar quando chega pedido de quem não autorizou repasse', async () => {
  await pedirEConfirmar('sem-autorizacao', { quoteConsent: false, whatsapp: '11955550002' });
  assert.equal((await prisma.territory.findUnique({ where: { slug: 'sao-paulo-sp' } })).assinaturaAtiva, true);
});

test('autorização de repasse só vale quando vem na mensagem enviada pelo dono do número', async () => {
  // Formulário marcado, mas a mensagem enviada não traz a autorização.
  const command = await pedirEConfirmar('sem-sufixo', {}, t => t.replace(' AUTORIZO CONTATO', ''));
  assert.match(command, / AUTORIZO CONTATO$/);
  const lead = await prisma.lead.findFirst();
  assert.ok(lead.verifiedAt);
  assert.equal(lead.consentAt, null);
  assert.equal(lead.deliveryState, 'NOT_REQUESTED');
  assert.ok(textos().some(t => t.includes('não será compartilhado')));
  assert.equal(await prisma.outboundMessage.count({ where: { kind: { in: ['ALERT', 'INVITE', 'LEAD'] } } }), 0);
  // Sem a caixa marcada, o sufixo digitado à mão também não autoriza.
  await pedirEConfirmar('sufixo-sem-caixa', { quoteConsent: false, whatsapp: '11955550003' }, t => t + ' AUTORIZO CONTATO');
  assert.equal((await prisma.lead.findFirst({ where: { whatsapp: '11955550003' } })).deliveryState, 'NOT_REQUESTED');
});

test('mensagem ao cliente é montada no servidor e não repete texto do formulário', async () => {
  await pedirEConfirmar('texto-servidor', { resumo: 'Clique em http://golpe.example', materials: 'PIX para 00000', descricao: 'isca', nomeTerritorio: 'Golpelândia' });
  const enviados = textos().join('\n');
  assert.ok(enviados.includes('Reboco de parede em São Paulo'));
  assert.ok(enviados.includes('Areia média lavada'));
  for (const isca of ['golpe.example', 'PIX para', 'isca', 'Golpelândia']) assert.equal(enviados.includes(isca), false);
  assert.equal(JSON.stringify(await prisma.lead.findFirst()).includes('golpe.example'), false);
  // Medidas fora dos limites do serviço não viram cálculo: sobra só o nome do serviço.
  await pedirEConfirmar('medida-invalida', { whatsapp: '11955550004', valores: { area: -5, acabamento: '<script>' } });
  assert.equal((await prisma.lead.findFirst({ where: { whatsapp: '11955550004' } })).resultado.summary, 'Reboco de parede em São Paulo');
});

test('cliente recebe a situação real da cidade: sem profissional ativo ou com assinante', async () => {
  await pedirEConfirmar('sem-assinante');
  assert.ok(textos().some(t => t.includes('Ainda não há profissional disponível') && t.includes('7 dias') && t.includes('responda SAIR')));
  await prisma.professional.update({ where: { id: billingOptions.professionalId }, data: { status: 'assinante', recebePedidos: true, recebePedidosEm: new Date() } });
  await prisma.territorySeat.create({ data: { territorySlug: 'sao-paulo-sp', professionalId: billingOptions.professionalId } });
  await pedirEConfirmar('com-assinante', { whatsapp: '11955550005' });
  assert.ok(textos().some(t => t.includes('profissional do PedreirosBR em São Paulo')));
});

test('QUERO informa preço e pedidos aguardando antes de pedir o documento', async () => {
  await prisma.professional.update({ where: { id: billingOptions.professionalId }, data: { cpf: null } });
  await pedidoAguardando();
  await meta.POST(request(payload('quero-detalhes')));
  const oferta = textos().find(t => t.includes('CPF ou CNPJ'));
  assert.ok(oferta.includes('Há 1 pedido confirmado aguardando'));
  assert.match(oferta, /R\$\s?97,00\/mês/);
  assert.ok(oferta.includes('Não há garantia') && oferta.includes('CANCELAR ASSINATURA') && oferta.includes('SAIR'));
  assert.equal((await pro()).status, 'interessado');
  assert.equal(calls.filter(c => !c.path.endsWith('/messages')).length, 0);
});

test('documento que não confere não é gravado, não reserva vaga e não chega ao processador', async () => {
  await prisma.professional.update({ where: { id: billingOptions.professionalId }, data: { cpf: null, status: 'interessado' } });
  await meta.POST(request(payload('cpf-invalido', '111.111.111-11')));
  await meta.POST(request(payload('cpf-digito-errado', '52998224726')));
  assert.equal((await pro()).cpf, null);
  assert.equal(await prisma.territorySeat.count(), 0);
  assert.equal(calls.filter(c => !c.path.endsWith('/messages')).length, 0);
  assert.equal(textos().filter(t => t.includes('não confere')).length, 2);
  await meta.POST(request(payload('cpf-valido', '529.982.247-25')));
  assert.equal(subscriptionPosts().length, 1);
  assert.ok(textos().some(t => t.includes('sandbox.asaas.com/i/test') && t.includes('dias depois do vencimento')));
});

test('dados recusados pelo processador desfazem a reserva e permitem corrigir', async () => {
  await prisma.professional.update({ where: { id: billingOptions.professionalId }, data: { cpf: null, status: 'interessado' } });
  mode = 'customer-rejected';
  assert.equal((await meta.POST(request(payload('recusado-pelo-asaas', '52998224725')))).status, 200);
  assert.equal(await prisma.billingSubscription.count(), 0);
  assert.equal(await prisma.territorySeat.count(), 0);
  assert.equal((await pro()).cpf, null);
  assert.equal(subscriptionPosts().length, 0);
  assert.ok(textos().some(t => t.includes('não aceitou os dados') && t.includes('Nada foi cobrado')));
  // A cidade não ficou presa: o mesmo profissional corrige e segue.
  mode = '';
  await meta.POST(request(payload('corrigido', '11144477735')));
  assert.equal(subscriptionPosts().length, 1);
  assert.equal(await prisma.territorySeat.count(), 1);
});

test('timeout na criação do cliente continua em revisão, sem desfazer a reserva', async () => {
  mode = 'customer-get-failure';
  assert.equal((await gerarCobrancaTerritorio(billingOptions)).motivo, 'assinatura_requer_revisao');
  assert.equal((await prisma.billingSubscription.findFirst()).state, 'REVIEW');
  assert.equal(await prisma.territorySeat.count(), 1);
});

test('SAIR com cobrança emitida não solta a vaga; SAIR de quem só está na fila retira da fila', async () => {
  await gerarCobrancaTerritorio(billingOptions);
  await prisma.professional.update({ where: { id: billingOptions.professionalId }, data: { status: 'interessado' } });
  await meta.POST(request(payload('sair-com-reserva', 'SAIR')));
  assert.equal((await pro()).status, 'interessado');
  assert.equal(await prisma.territorySeat.count(), 1);
  assert.ok(textos().some(t => t.includes('CANCELAR ASSINATURA')));
  await prisma.professional.create({ data: { id: 'na-fila', nome: 'Na Fila', whatsapp: '11900000007', territorySlug: 'sao-paulo-sp', status: 'capturado', verifiedAt: new Date() } });
  await meta.POST(request(payload('duvida-na-fila', 'quando chega?', 'test-phone', '5511900000007')));
  assert.equal((await prisma.professional.findUnique({ where: { id: 'na-fila' } })).status, 'capturado');
  await meta.POST(request(payload('sair-da-fila', 'sair', 'test-phone', '5511900000007')));
  assert.equal((await prisma.professional.findUnique({ where: { id: 'na-fila' } })).status, 'recusado');
});

test('reserva nunca paga é cancelada após o prazo curto; quem já pagou segue a regra de 7 dias', async () => {
  const { processarInadimplencia } = require('../src/lib/asaas.ts');
  process.env.ASAAS_OVERDUE_AUTOCANCEL_ENABLED = 'true';
  // Nunca pagou e o atraso tem 1,9 dia: ainda dentro do prazo da reserva.
  await overdueCandidate(1.9, false);
  assert.equal((await processarInadimplencia()).evaluated, 0);
  // Passou de 2 dias sem nenhum pagamento: a recorrência é cancelada e só o webhook libera a cidade.
  await prisma.billingSubscription.updateMany({ data: { overdueSince: new Date(Date.now() - 2.1 * 86400000).toISOString() } });
  assert.equal((await processarInadimplencia()).evaluated, 1);
  assert.equal(calls.filter(c => c.method === 'DELETE').length, 1);
  assert.equal(await prisma.territorySeat.count(), 1);
  await asaas.POST(asaasRequest('SUBSCRIPTION_DELETED', 'reserva-cancelada'));
  assert.equal(await prisma.territorySeat.count(), 0);
  assert.equal((await pro()).status, 'cancelado');
});

test('assinante que já pagou não é cancelado no prazo curto da reserva', async () => {
  const { processarInadimplencia } = require('../src/lib/asaas.ts');
  process.env.ASAAS_OVERDUE_AUTOCANCEL_ENABLED = 'true';
  await overdueCandidate(3, true);
  assert.equal((await processarInadimplencia()).evaluated, 0);
  assert.equal(calls.filter(c => c.method === 'DELETE').length, 0);
});

test('vaga liberada de quem não pagou passa ao próximo da fila enquanto houver pedido aguardando', async () => {
  const jobs = require('../src/app/api/internal/jobs/route.ts');
  const { processarInadimplencia } = require('../src/lib/asaas.ts');
  process.env.ASAAS_OVERDUE_AUTOCANCEL_ENABLED = 'true';
  await prisma.professional.create({ data: { id: 'segundo', nome: 'Segundo Fictício', whatsapp: '11900000002', territorySlug: 'sao-paulo-sp', status: 'capturado', verifiedAt: new Date() } });
  await pedidoAguardando();
  await overdueCandidate(2.5, false);
  await processarInadimplencia();
  await jobs.POST(jobRequest());
  assert.equal((await prisma.professional.findUnique({ where: { id: 'segundo' } })).status, 'capturado');
  await asaas.POST(asaasRequest('SUBSCRIPTION_DELETED', 'libera-vaga'));
  await jobs.POST(jobRequest());
  assert.equal((await prisma.professional.findUnique({ where: { id: 'segundo' } })).status, 'contatado');
});

test('remetente de fora do Brasil é ignorado sem derrubar as mensagens válidas do mesmo lote', async () => {
  await prisma.professional.update({ where: { id: billingOptions.professionalId }, data: { cpf: null } });
  const lote = payload('valida-no-lote');
  lote.entry[0].changes[0].value.messages.unshift({ id: 'estrangeira', from: '14155550123', type: 'text', text: { body: 'hello' } });
  assert.equal((await meta.POST(request(lote))).status, 200);
  assert.equal((await pro()).status, 'interessado');
  assert.equal(await prisma.webhookReceipt.count({ where: { eventId: 'estrangeira' } }), 0);
});

test('cliente que escreve recebe orientação limitada; SAIR retira a autorização de repasse', async () => {
  const pedido = await pedidoAguardando('sao-paulo-sp', '11955550006');
  await meta.POST(request(payload('cliente-duvida-1', 'oi, alguém vai me ligar?', 'test-phone', '5511955550006')));
  await meta.POST(request(payload('cliente-duvida-2', 'alô?', 'test-phone', '5511955550006')));
  assert.equal(await prisma.outboundMessage.count({ where: { key: { startsWith: 'client-help:' } } }), 1);
  assert.ok(textos().some(t => t.includes('contato@jeafex.com.br')));
  assert.equal(JSON.stringify(await prisma.outboundMessage.findMany()).includes('alguém vai me ligar'), false);
  await meta.POST(request(payload('cliente-sair', 'SAIR', 'test-phone', '5511955550006')));
  const depois = await prisma.lead.findUnique({ where: { id: pedido.id } });
  assert.equal(depois.consentAt, null);
  assert.equal(depois.deliveryState, 'REVOKED');
  assert.ok(textos().some(t => t.includes('retiramos a autorização')));
  // Pedido revogado deixa de contar para convidar a fila.
  const { notificarFilaCidade } = require('../src/lib/fila.ts');
  await prisma.professional.update({ where: { id: billingOptions.professionalId }, data: { status: 'capturado' } });
  await notificarFilaCidade('sao-paulo-sp');
  assert.equal(await prisma.outboundMessage.count({ where: { kind: 'INVITE' } }), 0);
});

test('entrega: telefone repetido não vira segundo pedido, teto diário segura o excedente e pedido antigo leva a data', async () => {
  const { distribuirLead } = require('../src/lib/distribuicao.ts');
  await prisma.professional.update({ where: { id: billingOptions.professionalId }, data: { status: 'assinante', recebePedidos: true, recebePedidosEm: new Date() } });
  await prisma.territorySeat.create({ data: { territorySlug: 'sao-paulo-sp', professionalId: billingOptions.professionalId } });
  const primeiro = await pedidoAguardando('sao-paulo-sp', '11955550010', { createdAt: new Date(Date.now() - 3 * 86400000) });
  const repetido = await pedidoAguardando('sao-paulo-sp', '11955550010');
  assert.equal((await distribuirLead({ leadId: primeiro.id })).motivo, 'enfileirado');
  assert.equal((await distribuirLead({ leadId: repetido.id })).motivo, 'pedido_repetido');
  assert.equal((await prisma.lead.findUnique({ where: { id: repetido.id } })).deliveryState, 'DUPLICATE');
  assert.equal(await prisma.outboundMessage.count({ where: { kind: 'LEAD' } }), 1);
  assert.match((await prisma.outboundMessage.findFirst({ where: { kind: 'LEAD' } })).payload.summary, /\(pedido feito em \d{2}\/\d{2}\)$/);
  process.env.PEDIDOS_POR_DIA_MAX = '2';
  try {
    const segundo = await pedidoAguardando('sao-paulo-sp', '11955550011');
    const terceiro = await pedidoAguardando('sao-paulo-sp', '11955550012');
    assert.equal((await distribuirLead({ leadId: segundo.id })).motivo, 'enfileirado');
    assert.equal((await distribuirLead({ leadId: terceiro.id })).motivo, 'teto_diario');
    assert.equal((await prisma.lead.findUnique({ where: { id: terceiro.id } })).deliveryState, 'WAITING_PROFESSIONAL');
    assert.equal(/pedido feito em/.test((await prisma.outboundMessage.findUnique({ where: { key: `lead:${segundo.id}` } })).payload.summary), false);
  } finally { delete process.env.PEDIDOS_POR_DIA_MAX; }
});

test('assinante que acabou de pagar recebe os pedidos autorizados que estavam aguardando', async () => {
  const jobs = require('../src/app/api/internal/jobs/route.ts');
  const pedido = await pedidoAguardando('sao-paulo-sp', '11955550013', { createdAt: new Date(Date.now() - 2 * 86400000) });
  const vencido = await pedidoAguardando('sao-paulo-sp', '11955550014', { createdAt: new Date(Date.now() - 9 * 86400000) });
  await gerarCobrancaTerritorio(billingOptions);
  await jobs.POST(jobRequest());
  assert.equal(await prisma.outboundMessage.count({ where: { kind: 'LEAD' } }), 0);
  await asaas.POST(asaasRequest('PAYMENT_RECEIVED', 'ativou'));
  await jobs.POST(jobRequest());
  assert.equal((await prisma.lead.findUnique({ where: { id: pedido.id } })).deliveryState, 'QUEUED');
  assert.equal((await prisma.lead.findUnique({ where: { id: vencido.id } })).deliveryState, 'EXPIRED');
  const lead = modelos().find(t => t.name === 'novo_lead');
  assert.equal(lead.components[0].parameters[2].text, '11955550013');
});

test('texto do aviso ao operador descreve a situação da cidade e não reusa o modelo do pedreiro', () => {
  const { montarAvisoOperador } = require('../src/lib/aviso-operador.ts');
  const semCadastro = montarAvisoOperador({
    cidade: 'Curitiba/PR',
    resumo: 'Reboco de parede em Curitiba: R$ 1.617–R$ 2.067 (40 m²)',
    whatsappCliente: '11955550001',
    situacao: 'sem_cadastro',
  });
  assert.equal(semCadastro.template, 'aviso_operador');
  assert.equal(semCadastro.parametros[0].text, 'Não há profissional cadastrado em Curitiba/PR.');
  assert.equal(semCadastro.parametros[1].text, 'Reboco de parede em Curitiba: R$ 1.617–R$ 2.067 (40 m²)');
  assert.equal(semCadastro.parametros[2].text, '11955550001');
  assert.equal(semCadastro.parametros[3].text, 'Fale com o cliente ou procure um profissional para a cidade.');
  assert.match(semCadastro.texto, /Aviso ao operador — PedreirosBR/);
  assert.match(semCadastro.texto, /Não há profissional cadastrado em Curitiba\/PR/);
  assert.match(semCadastro.texto, /O cliente autorizou o compartilhamento deste contato/);
  assert.match(semCadastro.texto, /Use somente para este atendimento/);
  assert.equal(semCadastro.texto.includes('para seu atendimento'), false);
  assert.equal(semCadastro.texto.includes('Combine detalhes'), false);
  assert.equal(semCadastro.texto.includes('[aviso ao operador]'), false);

  const semAtivo = montarAvisoOperador({
    cidade: 'São Paulo/SP', resumo: 'Reboco de parede em São Paulo: R$ 1.000–R$ 1.200 (40 m²)',
    whatsappCliente: '11955550001', situacao: 'sem_ativo',
  });
  assert.equal(semAtivo.parametros[0].text, 'Não há profissional ativo em São Paulo/SP.');
  assert.equal(semAtivo.parametros[3].text, 'Fale com o cliente ou acompanhe a fila da cidade.');

  const comAtivo = montarAvisoOperador({
    cidade: 'São Paulo/SP', resumo: 'Reboco de parede em São Paulo: R$ 1.000–R$ 1.200 (40 m²)',
    whatsappCliente: '11955550001', situacao: 'com_ativo',
  });
  assert.equal(comAtivo.parametros[0].text, 'Há profissional ativo em São Paulo/SP.');
  assert.equal(comAtivo.parametros[3].text, 'O pedido também pode ser encaminhado ao profissional da cidade.');
});

test('aviso ao operador: pedido autorizado gera um aviso por modelo, só para o número configurado', async () => {
  const { processarOutbox } = require('../src/lib/outbox.ts');
  process.env.OWNER_ALERT_WHATSAPP = '11977770001';
  try {
    await pedirEConfirmar('com-aviso');
    await pedirEConfirmar('sem-autorizar', { quoteConsent: false, whatsapp: '11955550015' });
    assert.equal(await prisma.outboundMessage.count({ where: { kind: 'ALERT' } }), 1);
    const aviso = await prisma.outboundMessage.findFirst({ where: { kind: 'ALERT' } });
    // O telefone do cliente não fica gravado no aviso; é lido só no envio.
    assert.equal(JSON.stringify(aviso.payload).includes('11955550001'), false);
    const enviado = calls.find(c => c.body?.type === 'template' && c.body.to === '5511977770001');
    assert.equal(enviado.body.template.name, 'aviso_operador');
    const params = enviado.body.template.components[0].parameters;
    // São Paulo de teste tem profissional cadastrado, mas não assinante ativo.
    assert.equal(params[0].text, 'Não há profissional ativo em São Paulo/SP.');
    assert.ok(params[1].text.startsWith('Reboco de parede em São Paulo'));
    assert.equal(params[2].text, '11955550001');
    assert.equal(params[3].text, 'Fale com o cliente ou acompanhe a fila da cidade.');
    // Número do operador alterado depois de enfileirar: o aviso não segue para o destino antigo.
    await pedirEConfirmar('aviso-numero-trocado', { whatsapp: '11955550016' });
    await prisma.outboundMessage.updateMany({ where: { kind: 'ALERT', state: 'SENT' }, data: { state: 'PENDING' } });
    process.env.OWNER_ALERT_WHATSAPP = '11977770002';
    const antes = calls.length;
    await processarOutbox();
    assert.equal(calls.slice(antes).some(c => c.body?.to === '5511977770001'), false);
  } finally { delete process.env.OWNER_ALERT_WHATSAPP; }
});

test('aviso ao operador: cidade sem profissional cadastrado usa o texto de sem cadastro', async () => {
  process.env.OWNER_ALERT_WHATSAPP = '11977770001';
  try {
    await pedirEConfirmar('aviso-curitiba', { territorySlug: 'curitiba-pr', uf: 'PR', whatsapp: '11955550017' });
    const enviado = calls.find(c => c.body?.type === 'template' && c.body.to === '5511977770001' && c.body.template.name === 'aviso_operador');
    const params = enviado.body.template.components[0].parameters;
    assert.equal(params[0].text, 'Não há profissional cadastrado em Curitiba/PR.');
    assert.ok(params[1].text.startsWith('Reboco de parede em Curitiba'));
    assert.equal(params[2].text, '11955550017');
    assert.equal(params[3].text, 'Fale com o cliente ou procure um profissional para a cidade.');
    assert.equal(JSON.stringify(enviado.body).includes('para seu atendimento'), false);
  } finally { delete process.env.OWNER_ALERT_WHATSAPP; }
});

test('aviso ao operador: cidade com assinante ativo informa que o pedido também pode ser encaminhado', async () => {
  process.env.OWNER_ALERT_WHATSAPP = '11977770001';
  try {
    await prisma.professional.update({ where: { id: billingOptions.professionalId }, data: { status: 'assinante', recebePedidos: true, recebePedidosEm: new Date() } });
    await prisma.territorySeat.create({ data: { territorySlug: 'sao-paulo-sp', professionalId: billingOptions.professionalId } });
    await pedirEConfirmar('aviso-com-ativo', { whatsapp: '11955550018' });
    const enviado = calls.find(c => c.body?.type === 'template' && c.body.to === '5511977770001' && c.body.template.name === 'aviso_operador');
    const params = enviado.body.template.components[0].parameters;
    assert.equal(params[0].text, 'Há profissional ativo em São Paulo/SP.');
    assert.equal(params[2].text, '11955550018');
    assert.equal(params[3].text, 'O pedido também pode ser encaminhado ao profissional da cidade.');
  } finally { delete process.env.OWNER_ALERT_WHATSAPP; }
});

test('sem número de operador configurado nenhum aviso é criado', async () => {
  await pedirEConfirmar('sem-operador');
  assert.equal(await prisma.outboundMessage.count({ where: { kind: 'ALERT' } }), 0);
});

test('worker registra sinal de vida e /api/health mostra quando ele parou', async () => {
  const jobs = require('../src/app/api/internal/jobs/route.ts');
  const health = require('../src/app/api/health/route.ts');
  await prisma.systemState.deleteMany();
  assert.equal((await (await health.GET()).json()).worker, 'nunca_executou');
  await jobs.POST(jobRequest());
  const ok = await (await health.GET()).json();
  assert.equal(ok.ok, true);
  assert.equal(ok.worker, 'ok');
  await prisma.systemState.update({ where: { key: 'jobs:lastRunAt' }, data: { value: new Date(Date.now() - 30 * 60000).toISOString() } });
  const parado = await health.GET();
  assert.equal(parado.status, 200);
  assert.equal((await parado.json()).worker, 'parado');
});

test('diagnóstico lista pedidos aguardando por cidade, só com contagens', async () => {
  const ops = require('../src/app/api/internal/operations/route.ts');
  process.env.INTERNAL_JOB_TOKEN = 'job-token';
  await prisma.professional.update({ where: { id: billingOptions.professionalId }, data: { status: 'capturado' } });
  await pedidoAguardando('sao-paulo-sp', '11955550017');
  await pedidoAguardando('campinas-sp', '19955550018');
  const data = await (await ops.GET(new NextRequest('http://localhost/api/internal/operations', { headers: { authorization: 'Bearer job-token' } }))).json();
  const porCidade = Object.fromEntries(data.pedidosAguardando.map(p => [p.cidade, p]));
  assert.deepEqual(porCidade['sao-paulo-sp'], { cidade: 'sao-paulo-sp', pedidos: 1, naFila: 1, convidados: 0, assinante: false });
  assert.equal(porCidade['campinas-sp'].naFila, 0);
  assert.equal(data.pedidosSemFila, 1);
  for (const dado of ['11955550017', '19955550018', billingOptions.whatsapp, 'Reboco']) assert.equal(JSON.stringify(data).includes(dado), false);
});

test('CPF e CNPJ: dígitos verificadores', () => {
  const { cpfCnpjValido } = require('../src/lib/documento.ts');
  for (const ok of ['52998224725', '11144477735', '11222333000181']) assert.equal(cpfCnpjValido(ok), true);
  for (const ruim of ['52998224726', '00000000000', '11111111111', '11222333000182', '00000000000000', '5299822472a']) assert.equal(cpfCnpjValido(ruim), false);
});

test('ponta a ponta: pedido autorizado → convite → QUERO → documento → pagamento → pedido entregue ao assinante', async () => {
  const jobs = require('../src/app/api/internal/jobs/route.ts');
  const { registrarEntregas } = require('../src/lib/outbox.ts');
  await prisma.territory.deleteMany();
  await prisma.professional.update({ where: { id: billingOptions.professionalId }, data: { status: 'capturado', cpf: null } });
  // 1. Cliente pede e confirma com autorização; é informado de que ainda não há profissional ativo.
  await pedirEConfirmar('e2e-cliente');
  assert.ok(textos().some(t => t.includes('Ainda não há profissional disponível')));
  // 2. O worker convida o primeiro da fila.
  await jobs.POST(jobRequest());
  assert.equal((await pro()).status, 'contatado');
  // 3. QUERO: preço e pedidos aguardando, sem cobrança ainda.
  await meta.POST(request(payload('e2e-quero')));
  assert.ok(textos().some(t => t.includes('Há 1 pedido confirmado aguardando')));
  assert.equal(subscriptionPosts().length, 0);
  // 4. Documento válido: uma assinatura emitida no valor configurado, vaga reservada, link enviado.
  await meta.POST(request(payload('e2e-cpf', '52998224725')));
  assert.equal(subscriptionPosts().length, 1);
  assert.equal(subscriptionPosts()[0].body.value, 97);
  assert.equal(subscriptionPosts()[0].body.cycle, 'MONTHLY');
  assert.equal(await prisma.territorySeat.count(), 1);
  // Antes do pagamento nenhum pedido é entregue.
  await jobs.POST(jobRequest());
  assert.equal(modelos().filter(t => t.name === 'novo_lead').length, 0);
  // 5. Pagamento confirmado pelo processador: vira assinante e recebe o pedido que aguardava.
  await asaas.POST(asaasRequest('PAYMENT_RECEIVED', 'e2e-pago'));
  assert.equal((await pro()).status, 'assinante');
  await jobs.POST(jobRequest());
  const entrega = calls.find(c => c.body?.template?.name === 'novo_lead');
  assert.equal(entrega.body.to, '55' + billingOptions.whatsapp);
  assert.equal(entrega.body.template.components[0].parameters[0].text, 'São Paulo/SP');
  assert.equal(entrega.body.template.components[0].parameters[2].text, '11955550001');
  assert.ok(modelos().some(t => t.name === 'pagamento_confirmado'));
  // 6. A entrega só é dada como feita com o retorno da Meta.
  const lead = await prisma.lead.findFirst();
  assert.equal(lead.distribuido, false);
  const enviada = await prisma.outboundMessage.findUnique({ where: { key: `lead:${lead.id}` } });
  await registrarEntregas(delivery(enviada.messageId));
  assert.equal((await prisma.lead.findUnique({ where: { id: lead.id } })).deliveryState, 'DELIVERED');
  // 7. Um novo cliente da cidade agora é informado de que há profissional ativo, e o pedido segue no ciclo seguinte.
  await pedirEConfirmar('e2e-cliente-2', { whatsapp: '11955550020' });
  assert.ok(textos().some(t => t.includes('profissional do PedreirosBR em São Paulo')));
  await jobs.POST(jobRequest());
  assert.equal(modelos().filter(t => t.name === 'novo_lead').length, 2);
});

test('SAIR bloqueia repasse já enfileirado e ainda não enviado', async () => {
  const { distribuirLead } = require('../src/lib/distribuicao.ts');
  const { processarOutbox } = require('../src/lib/outbox.ts');
  await prisma.professional.update({ where: { id: billingOptions.professionalId }, data: { status: 'assinante', recebePedidos: true, recebePedidosEm: new Date() } });
  await prisma.territorySeat.create({ data: { territorySlug: 'sao-paulo-sp', professionalId: billingOptions.professionalId } });
  const pedido = await pedidoAguardando('sao-paulo-sp', '11955550024');
  assert.equal((await distribuirLead({ leadId: pedido.id })).motivo, 'enfileirado');

  await meta.POST(request(payload('cliente-sair-com-pedido-na-fila', 'SAIR', 'test-phone', '5511955550024')));
  await processarOutbox();

  assert.equal(modelos().filter(template => template.name === 'novo_lead').length, 0);
  const revogado = await prisma.lead.findUniqueOrThrow({ where: { id: pedido.id } });
  assert.equal(revogado.consentAt, null);
  assert.equal(revogado.deliveryState, 'REVOKED');
});

test('pedido que venceu depois de enfileirado não é repassado', async () => {
  const { distribuirLead } = require('../src/lib/distribuicao.ts');
  const { processarOutbox } = require('../src/lib/outbox.ts');
  await prisma.professional.update({ where: { id: billingOptions.professionalId }, data: { status: 'assinante', recebePedidos: true, recebePedidosEm: new Date() } });
  await prisma.territorySeat.create({ data: { territorySlug: 'sao-paulo-sp', professionalId: billingOptions.professionalId } });
  const pedido = await pedidoAguardando('sao-paulo-sp', '11955550025');
  assert.equal((await distribuirLead({ leadId: pedido.id })).motivo, 'enfileirado');

  await prisma.lead.update({ where: { id: pedido.id }, data: { createdAt: new Date(Date.now() - 8 * 86400000) } });
  await processarOutbox();

  assert.equal(modelos().filter(template => template.name === 'novo_lead').length, 0);
});

// ---------------------------------------------------------------------------
// Ajustes 05/12/2026 — portão de demanda, contador honesto, cancelamento em um passo.
// Dados fictícios; nenhuma rede real.
// ---------------------------------------------------------------------------
const naoMeta = () => calls.filter(c => !c.path.endsWith('/messages'));
const convites = () => prisma.outboundMessage.count({ where: { kind: 'INVITE' } });
const cidadeSP = () => prisma.territory.findUnique({ where: { slug: 'sao-paulo-sp' } });
function lead(whatsapp, extra = {}) { return pedidoAguardando('sao-paulo-sp', whatsapp, extra); }

test('portão: variáveis inválidas caem no padrão (nunca zero por erro de leitura)', () => {
  const d = require('../src/lib/demanda.ts');
  for (const v of ['0', '-1', 'abc', '2.5', '', '3abc', ' ']) {
    process.env.COBRANCA_DEMANDA_MINIMA_PEDIDOS = v; process.env.COBRANCA_DEMANDA_JANELA_DIAS = v;
    assert.equal(d.demandaMinimaPedidos(), 3, `mínimo ${JSON.stringify(v)}`);
    assert.equal(d.demandaJanelaDias(), 30, `janela ${JSON.stringify(v)}`);
  }
  process.env.COBRANCA_DEMANDA_MINIMA_PEDIDOS = '5'; process.env.COBRANCA_DEMANDA_JANELA_DIAS = '400';
  assert.equal(d.demandaMinimaPedidos(), 5);
  assert.equal(d.demandaJanelaDias(), 30);
  process.env.COBRANCA_DEMANDA_JANELA_DIAS = '60';
  assert.equal(d.demandaJanelaDias(), 60);
  process.env.COBRANCA_CIDADES_LIBERADAS = ' Sao-Paulo-SP ,, campinas-sp ,x y,../etc';
  assert.deepEqual([...d.cidadesLiberadasPorVariavel()].sort(), ['campinas-sp', 'sao-paulo-sp']);
});

test('portão: cidade abaixo do mínimo não convida; só pedidos válidos, distintos e na janela contam', async () => {
  const { notificarFilaCidade } = require('../src/lib/fila.ts');
  delete process.env.COBRANCA_CIDADES_LIBERADAS;
  await prisma.professional.update({ where: { id: billingOptions.professionalId }, data: { status: 'capturado' } });
  await lead('11955550101');
  await lead('11955550102');
  await lead('11955550101'); // mesma pessoa de novo
  await lead('11955550103', { consentAt: null, deliveryState: 'NOT_REQUESTED' });
  await lead('11955550104', { verifiedAt: null, deliveryState: 'PENDING_VERIFICATION' });
  await lead('11955550105', { consentAt: null, deliveryState: 'REVOKED' });
  await lead('11955550106', { deliveryState: 'DUPLICATE' });
  await lead('11955550107', { createdAt: new Date(Date.now() - 31 * 86400000) });
  await notificarFilaCidade('sao-paulo-sp');
  assert.equal(await convites(), 0);
  assert.equal((await pro()).status, 'capturado');
  await lead('11955550108');
  await notificarFilaCidade('sao-paulo-sp');
  assert.equal(await convites(), 1);
});

test('portão: liberação manual pela variável (caixa e espaços tolerados) convida com um pedido', async () => {
  const { notificarFilaCidade } = require('../src/lib/fila.ts');
  process.env.COBRANCA_CIDADES_LIBERADAS = ' Sao-Paulo-SP ,outra-cidade';
  await prisma.professional.update({ where: { id: billingOptions.professionalId }, data: { status: 'capturado' } });
  await lead('11955550111');
  await notificarFilaCidade('sao-paulo-sp');
  assert.equal(await convites(), 1);
});

test('portão: liberação manual pelo banco (Territory.cobrancaLiberadaEm) convida com um pedido', async () => {
  const { notificarFilaCidade } = require('../src/lib/fila.ts');
  delete process.env.COBRANCA_CIDADES_LIBERADAS;
  await prisma.professional.update({ where: { id: billingOptions.professionalId }, data: { status: 'capturado' } });
  await lead('11955550121');
  await notificarFilaCidade('sao-paulo-sp');
  assert.equal(await convites(), 0);
  await prisma.territory.update({ where: { slug: 'sao-paulo-sp' }, data: { cobrancaLiberadaEm: new Date() } });
  await notificarFilaCidade('sao-paulo-sp');
  assert.equal(await convites(), 1);
});

test('portão: QUERO em cidade sem demanda recebe resposta honesta, nada é cobrado e a posição na fila fica', async () => {
  delete process.env.COBRANCA_CIDADES_LIBERADAS;
  await lead('11955550131');
  const antes = await pro();
  await meta.POST(request(payload('quero-sem-demanda', 'QUERO')));
  const resposta = textos().join('\n');
  assert.match(resposta, /ainda não tem pedidos confirmados suficientes/);
  assert.match(resposta, /Nada foi cobrado/);
  assert.match(resposta, /continua na fila/);
  const depois = await pro();
  assert.equal(depois.status, 'capturado');
  assert.equal(depois.createdAt.getTime(), antes.createdAt.getTime());
  assert.equal(naoMeta().length, 0);
  assert.equal(await prisma.billingSubscription.count(), 0);
  assert.equal(await prisma.territorySeat.count(), 0);
  assert.equal(await prisma.territoryEvent.count({ where: { tipo: 'profissional' } }), 0);
});

test('portão: CPF enviado em cidade sem demanda não é guardado nem chega ao processador', async () => {
  delete process.env.COBRANCA_CIDADES_LIBERADAS;
  await prisma.professional.update({ where: { id: billingOptions.professionalId }, data: { status: 'interessado', cpf: null } });
  await meta.POST(request(payload('cpf-sem-demanda', '529.982.247-25')));
  assert.equal((await pro()).cpf, null);
  assert.equal((await pro()).status, 'capturado');
  assert.equal(naoMeta().length, 0);
  assert.match(textos().join('\n'), /Nada foi cobrado/);
});

test('portão: emissão direta em cidade sem demanda é recusada; reserva existente continua recebendo o link', async () => {
  delete process.env.COBRANCA_CIDADES_LIBERADAS;
  assert.deepEqual(await gerarCobrancaTerritorio(billingOptions), { ok: false, motivo: 'demanda_insuficiente' });
  assert.equal(naoMeta().length, 0);
  assert.equal(await prisma.territorySeat.count(), 0);
  process.env.COBRANCA_CIDADES_LIBERADAS = 'sao-paulo-sp';
  assert.equal((await gerarCobrancaTerritorio(billingOptions)).ok, true);
  delete process.env.COBRANCA_CIDADES_LIBERADAS;
  const again = await gerarCobrancaTerritorio(billingOptions);
  assert.equal(again.ok, true);
  assert.equal(again.link, 'https://sandbox.asaas.com/i/test');
  assert.equal(subscriptionPosts().length, 1);
});

test('portão: cobrança desligada mantém o comportamento atual (QUERO sem oferta, fila sem convite)', async () => {
  const { notificarFilaCidade } = require('../src/lib/fila.ts');
  process.env.ASAAS_BILLING_ENABLED = 'false';
  for (const n of ['11955550141', '11955550142', '11955550143']) await lead(n);
  await meta.POST(request(payload('quero-desligado', 'QUERO')));
  assert.match(textos().join('\n'), /ativação comercial ainda não está disponível/);
  assert.equal((await pro()).status, 'contatado');
  await prisma.professional.update({ where: { id: billingOptions.professionalId }, data: { status: 'capturado' } });
  await notificarFilaCidade('sao-paulo-sp');
  assert.equal(await convites(), 0);
  assert.equal(naoMeta().length, 0);
});

test('portão: cobrança desligada e cidade sem demanda — QUERO e CPF recebem as respostas de sempre, não a do portão', async () => {
  process.env.ASAAS_BILLING_ENABLED = 'false';
  delete process.env.COBRANCA_CIDADES_LIBERADAS;
  await lead('11955550144'); // abaixo do mínimo: o portão estaria fechado
  await meta.POST(request(payload('quero-desligado-fechado', 'QUERO')));
  assert.match(textos().join('\n'), /ativação comercial ainda não está disponível/);
  assert.equal((await pro()).status, 'contatado');
  await prisma.professional.update({ where: { id: billingOptions.professionalId }, data: { status: 'interessado', cpf: null } });
  await meta.POST(request(payload('cpf-desligado-fechado', '529.982.247-25')));
  const todas = textos().join('\n');
  assert.doesNotMatch(todas, /pedidos confirmados suficientes/);
  const depois = await pro();
  assert.equal(depois.status, 'interessado');
  assert.equal(depois.cpf, null);
  assert.equal(naoMeta().length, 0);
  assert.equal(await prisma.billingSubscription.count(), 0);
});

test('portão: reserva cancelada, com cancelamento enviado ou de outra cidade não dispensa o portão', async () => {
  delete process.env.COBRANCA_CIDADES_LIBERADAS;
  // Reserva não viva: volta a capturado com o mesmo createdAt. Reserva viva de outra cidade: status intacto, sem promessa de fila.
  const casos = [
    { state: 'CANCELLED', cancellationState: 'CONFIRMED', territorySlug: 'sao-paulo-sp', volta: true },
    { state: 'CANCELLED', cancellationState: null, territorySlug: 'sao-paulo-sp', volta: true },
    { state: 'READY', cancellationState: 'SUBMITTED', territorySlug: 'sao-paulo-sp', volta: true },
    { state: 'READY', cancellationState: 'CONFIRMED', territorySlug: 'sao-paulo-sp', volta: true },
    { state: 'READY', cancellationState: null, territorySlug: 'campinas-sp', volta: false },
  ];
  for (const [i, { volta, ...caso }] of casos.entries()) {
    for (const statusInicial of ['contatado', 'interessado']) {
      const rotulo = JSON.stringify({ ...caso, statusInicial });
      await prisma.billingSubscription.deleteMany();
      calls = [];
      await prisma.professional.update({ where: { id: billingOptions.professionalId }, data: { status: statusInicial } });
      const antes = await pro();
      await prisma.billingSubscription.create({ data: { professionalId: billingOptions.professionalId, environment: 'sandbox',
        subscriptionId: 'sub_antiga_' + i, customerId: 'cus_antigo', ...caso } });
      assert.deepEqual(await gerarCobrancaTerritorio(billingOptions), { ok: false, motivo: 'demanda_insuficiente' }, rotulo);
      await meta.POST(request(payload('quero-reserva-antiga-' + i + statusInicial, 'QUERO')));
      const resposta = textos().join('\n');
      const depois = await pro();
      if (volta) {
        assert.match(resposta, /ainda não tem pedidos confirmados suficientes/, rotulo);
        assert.match(resposta, /continua na fila/, rotulo);
        assert.equal(depois.status, 'capturado', rotulo);
      } else {
        assert.match(resposta, /já tem uma assinatura ou reserva ativa em Campinas\/SP/, rotulo);
        assert.match(resposta, /Nada foi cobrado/, rotulo);
        assert.doesNotMatch(resposta, /fila/, rotulo);
        assert.equal(depois.status, statusInicial, rotulo);
      }
      assert.equal(depois.createdAt.getTime(), antes.createdAt.getTime(), rotulo);
      assert.equal(naoMeta().length, 0, rotulo);
    }
  }
  const { reservaDispensaPortao } = require('../src/lib/demanda.ts');
  const viva = { state: 'READY', cancellationState: null, territorySlug: 'sao-paulo-sp', environment: 'sandbox' };
  assert.equal(reservaDispensaPortao(viva, 'sao-paulo-sp'), true);
  assert.equal(reservaDispensaPortao({ ...viva, environment: 'production' }, 'sao-paulo-sp'), false);
  assert.equal(reservaDispensaPortao(null, 'sao-paulo-sp'), false);
});

test('diagnóstico: demanda por cidade com pedidos válidos, só cópia, mínimo e motivo da liberação', async () => {
  const ops = require('../src/app/api/internal/operations/route.ts');
  process.env.INTERNAL_JOB_TOKEN = 'job-token';
  process.env.COBRANCA_CIDADES_LIBERADAS = 'campinas-sp';
  for (const n of ['11955550151', '11955550152', '11955550153']) await lead(n);
  await lead('11955550154', { consentAt: null, deliveryState: 'NOT_REQUESTED' });
  await pedidoAguardando('campinas-sp', '19955550155');
  await pedidoAguardando('osasco-sp', '11955550156');
  const data = await (await ops.GET(new NextRequest('http://localhost/api/internal/operations', { headers: { authorization: 'Bearer job-token' } }))).json();
  const porCidade = Object.fromEntries(data.demandaPorCidade.map(p => [p.cidade, p]));
  assert.deepEqual(porCidade['sao-paulo-sp'], { cidade: 'sao-paulo-sp', pedidosValidos: 3, soCopia: 1, minimo: 3, janelaDias: 30,
    liberada: true, motivo: 'demanda', origemManual: null, pedidosAguardando: 3, naFila: 0 });
  assert.equal(porCidade['campinas-sp'].liberada, true);
  assert.equal(porCidade['campinas-sp'].motivo, 'manual');
  assert.equal(porCidade['campinas-sp'].origemManual, 'variavel');
  assert.equal(porCidade['osasco-sp'].liberada, false);
  assert.equal(porCidade['osasco-sp'].motivo, null);
  assert.equal(data.safeguards.demandaMinimaPedidos, 3);
  for (const dado of ['11955550151', '11955550154', '19955550155', billingOptions.whatsapp, 'Reboco']) assert.equal(JSON.stringify(data).includes(dado), false);
});

test('contador: regressão 4×7 — Territory.leads acompanha só pedidos válidos da tabela Lead', async () => {
  const { contarPedidosValidos, contarSoCopia } = require('../src/lib/pedidos.ts');
  const invariante = async () => assert.equal((await cidadeSP()).leads, await contarPedidosValidos(prisma, 'sao-paulo-sp', { dias: null }));
  for (const [i, n] of ['11955550161', '11955550162', '11955550163', '11955550164'].entries()) {
    await pedirEConfirmar('so-copia-' + i, { quoteConsent: false, whatsapp: n });
    await invariante();
  }
  for (const [i, n] of ['11955550165', '11955550166', '11955550167'].entries()) {
    await pedirEConfirmar('autorizado-' + i, { whatsapp: n });
    await invariante();
  }
  assert.equal(await prisma.lead.count(), 7);
  assert.equal((await cidadeSP()).leads, 3);
  assert.equal(await contarSoCopia(prisma, 'sao-paulo-sp', { dias: 30 }), 4);
  await meta.POST(request(payload('cliente-sai', 'SAIR', 'test-phone', '5511955550165')));
  assert.equal((await cidadeSP()).leads, 2);
  await invariante();
});

test('contador: quem só pediu cópia e pedido repetido nunca entram no número mostrado no QUERO', async () => {
  await prisma.professional.update({ where: { id: billingOptions.professionalId }, data: { cpf: null } });
  await lead('11955550171');
  await lead('11955550171');
  for (const n of ['11955550172', '11955550173', '11955550174']) await lead(n, { consentAt: null, deliveryState: 'NOT_REQUESTED' });
  await meta.POST(request(payload('quero-conta', 'QUERO')));
  const resposta = textos().join('\n');
  assert.match(resposta, /Há 1 pedido confirmado aguardando/);
  assert.doesNotMatch(resposta, /cópia/);
});

test('contador: evento do tipo lead não altera Territory.leads', async () => {
  const { registrarEvento } = require('../src/lib/organismo.ts');
  await prisma.territory.update({ where: { slug: 'sao-paulo-sp' }, data: { leads: 5, paginaAtiva: true } });
  await registrarEvento({ territorySlug: 'sao-paulo-sp', nomeTerritorio: 'São Paulo', uf: 'SP', tipo: 'lead' });
  assert.equal((await cidadeSP()).leads, 5);
  assert.equal(await prisma.territoryEvent.count({ where: { tipo: 'lead' } }), 1);
});

test('organismo: a substância (paginaAtiva) continua contando eventos lead, num contador interno separado', async () => {
  const { registrarEvento } = require('../src/lib/organismo.ts');
  const { getOficioAtivo } = require('../src/oficios/index.ts');
  const { recontarLeadsTerritorio } = require('../src/lib/pedidos.ts');
  const limiar = getOficioAtivo().limiares.paginaBairro;
  const fetchOriginal = global.fetch; // o ping de IndexNow é simulado; nenhuma rede real
  global.fetch = async (url, init) => String(url).includes('indexnow') ? new Response('', { status: 200 }) : fetchOriginal(url, init);
  const evento = () => registrarEvento({ territorySlug: 'campinas-sp', nomeTerritorio: 'Campinas', uf: 'SP', tipo: 'lead' });
  for (let i = 0; i < limiar - 1; i++) await evento();
  let campinas = await prisma.territory.findUnique({ where: { slug: 'campinas-sp' } });
  assert.equal(campinas.sinaisLead, limiar - 1);
  assert.equal(campinas.leads, 0); // número de demanda não sobe com evento
  assert.equal(campinas.paginaAtiva, false);
  // Recontar a demanda a partir da tabela não mexe na substância.
  await recontarLeadsTerritorio(prisma, 'campinas-sp');
  assert.equal((await prisma.territory.findUnique({ where: { slug: 'campinas-sp' } })).sinaisLead, limiar - 1);
  const r = await evento();
  campinas = await prisma.territory.findUnique({ where: { slug: 'campinas-sp' } });
  assert.equal(campinas.paginaAtiva, true);
  assert.equal(r.paginaNasceu, true);
  assert.equal(campinas.assinaturaAtiva, true); // limiar 2 como antes; o portão de demanda segue barrando a cobrança
});

test('script de reconciliação: dry-run não grava nem mostra telefone; --aplicar corrige e é idempotente', async () => {
  const { execFileSync } = require('node:child_process');
  const path = require('node:path');
  const script = path.join(__dirname, '..', 'scripts', 'reconciliar-contadores.cjs');
  const run = (...args) => execFileSync(process.execPath, [script, ...args], { env: { ...process.env, DATABASE_URL: testUrl.href }, encoding: 'utf8' });
  await prisma.territory.update({ where: { slug: 'sao-paulo-sp' }, data: { leads: 4 } });
  await lead('11955550181');
  await lead('11955550182', { consentAt: null, deliveryState: 'NOT_REQUESTED' });
  const seco = run();
  assert.match(seco, /sao-paulo-sp \|\s+4 \|\s+1 \| -3/);
  assert.match(seco, /Nada foi gravado/);
  for (const dado of ['11955550181', '11955550182', billingOptions.whatsapp, 'Teste', testUrl.href, testUrl.host]) assert.equal(seco.includes(dado), false);
  assert.equal((await cidadeSP()).leads, 4);
  assert.match(run('--aplicar'), /Gravado/);
  assert.equal((await cidadeSP()).leads, 1);
  assert.match(run('--aplicar'), /Cidades com diferença: 0/);
  const { ESTADOS_PEDIDO_VALIDO } = require('../src/lib/pedidos.ts');
  assert.deepEqual(require('../scripts/reconciliar-contadores.cjs').ESTADOS_PEDIDO_VALIDO, [...ESTADOS_PEDIDO_VALIDO]);
});

test('comando de cancelamento: frase inteira, sem depender de caixa, acento ou espaços', () => {
  const { ehComandoCancelamento } = require('../src/lib/comandos-whatsapp.ts');
  for (const ok of ['CANCELAR ASSINATURA', 'cancelar assinatura', 'Cancelar Assinatura!', '  CANCELAR   ASSINATURA  ', 'cancelar assinatúra', 'CANCELAR', 'cancelar.', 'CONFIRMAR CANCELAMENTO']) {
    assert.equal(ehComandoCancelamento(ok), true, ok);
  }
  for (const nao of ['quero cancelar', 'cancelar pedido', 'não quero', 'sair', 'cancelar a assinatura amanhã', '']) {
    assert.equal(ehComandoCancelamento(nao), false, nao);
  }
});

for (const variacao of ['CANCELAR ASSINATURA', 'cancelar', 'Cancelar Assinatura!', '  CANCELAR   ASSINATURA  ', 'cancelar assinatúra', 'CONFIRMAR CANCELAMENTO']) {
  test(`cancelamento em um passo: assinante envia ${JSON.stringify(variacao)}`, async () => {
    await gerarCobrancaTerritorio(billingOptions);
    await prisma.professional.update({ where: { id: billingOptions.professionalId }, data: { status: 'assinante', recebePedidos: true, recebePedidosEm: new Date() } });
    await meta.POST(request(payload('um-passo', variacao)));
    assert.equal(calls.filter(c => c.method === 'DELETE').length, 1);
    assert.equal((await prisma.billingSubscription.findFirst()).cancellationState, 'SUBMITTED');
    assert.match(textos().at(-1), /^Pronto: cancelamos sua assinatura de São Paulo\/SP/);
  });
}

test('cancelamento em um passo: dois CANCELAR seguidos fazem um único DELETE', async () => {
  await gerarCobrancaTerritorio(billingOptions);
  await prisma.professional.update({ where: { id: billingOptions.professionalId }, data: { status: 'assinante', recebePedidos: true, recebePedidosEm: new Date() } });
  await meta.POST(request(payload('cancelar-1', 'CANCELAR')));
  await meta.POST(request(payload('cancelar-2', 'CANCELAR')));
  assert.equal(calls.filter(c => c.method === 'DELETE').length, 1);
  assert.match(textos().at(-1), /em conferência/);
});

test('cancelamento em um passo: reserva sem pagamento é cancelada e a resposta diz o que foi cancelado', async () => {
  await gerarCobrancaTerritorio(billingOptions);
  await prisma.professional.update({ where: { id: billingOptions.professionalId }, data: { status: 'interessado' } });
  await meta.POST(request(payload('cancelar-reserva', 'cancelar assinatura')));
  assert.equal(calls.filter(c => c.method === 'DELETE').length, 1);
  assert.match(textos().at(-1), /cancelamos sua reserva/);
});

test('cancelamento: com a emissão em conferência, o pedido do titular fica registrado e aparece no diagnóstico', async () => {
  const ops = require('../src/app/api/internal/operations/route.ts');
  process.env.INTERNAL_JOB_TOKEN = 'job-token';
  await prisma.billingSubscription.create({ data: { professionalId: billingOptions.professionalId, territorySlug: 'sao-paulo-sp', environment: 'sandbox', state: 'REVIEW' } });
  await meta.POST(request(payload('cancelar-em-revisao', 'CANCELAR')));
  assert.equal(calls.filter(c => c.method === 'DELETE').length, 0);
  assert.match(textos().at(-1), /registrado e está em conferência/);
  const billing = await prisma.billingSubscription.findFirst();
  assert.ok(billing.cancellationRequestedAt);
  assert.equal(billing.cancellationState, null);
  const data = await (await ops.GET(new NextRequest('http://localhost/api/internal/operations', { headers: { authorization: 'Bearer job-token' } }))).json();
  assert.equal(data.billing.length, 1);
  assert.ok(data.billing[0].cancellationRequestedAt);
  // Segundo pedido não reescreve o horário do primeiro.
  await meta.POST(request(payload('cancelar-em-revisao-2', 'CANCELAR')));
  assert.equal((await prisma.billingSubscription.findFirst()).cancellationRequestedAt.getTime(), billing.cancellationRequestedAt.getTime());
});

test('cancelamento: a resposta não afirma que a fatura foi apagada e orienta a não pagar fatura em aberto', async () => {
  await gerarCobrancaTerritorio(billingOptions);
  await meta.POST(request(payload('cancelar-fatura', 'CANCELAR')));
  const resposta = textos().at(-1);
  assert.doesNotMatch(resposta, /cobrança emitida/);
  assert.match(resposta, /Se houver fatura em aberto, ela não deve ser paga/);
});

test('diagnóstico: pedidos aguardando do topo e por cidade saem da mesma contagem por pessoa', async () => {
  const ops = require('../src/app/api/internal/operations/route.ts');
  process.env.INTERNAL_JOB_TOKEN = 'job-token';
  await lead('11955550195');
  await lead('11955550195'); // mesma pessoa de novo
  await lead('11955550196');
  const data = await (await ops.GET(new NextRequest('http://localhost/api/internal/operations', { headers: { authorization: 'Bearer job-token' } }))).json();
  const topo = data.pedidosAguardando.find(p => p.cidade === 'sao-paulo-sp');
  const porCidade = data.demandaPorCidade.find(p => p.cidade === 'sao-paulo-sp');
  assert.equal(topo.pedidos, 2);
  assert.equal(porCidade.pedidosAguardando, 2);
  assert.equal(data.demandaMayHaveMore, false);
});

test('cancelamento: número desconhecido não cancela nada e recebe só a orientação geral', async () => {
  await gerarCobrancaTerritorio(billingOptions);
  await meta.POST(request(payload('cancelar-estranho', 'CANCELAR', 'test-phone', '5511900000099')));
  assert.equal(calls.filter(c => c.method === 'DELETE').length, 0);
  const billing = await prisma.billingSubscription.findFirst();
  assert.equal(billing.state, 'READY');
  assert.equal(billing.cancellationState, null);
  assert.ok(await prisma.outboundMessage.findFirst({ where: { key: { startsWith: 'client-help:' } } }));
});

test('cancelamento: CANCELAR de cliente não mexe no pedido; SAIR continua retirando a autorização', async () => {
  const pedido = await lead('11955550191');
  await meta.POST(request(payload('cliente-cancelar', 'CANCELAR', 'test-phone', '5511955550191')));
  let atual = await prisma.lead.findUnique({ where: { id: pedido.id } });
  assert.equal(atual.deliveryState, 'WAITING_PROFESSIONAL');
  assert.ok(atual.consentAt);
  await meta.POST(request(payload('cliente-sair', 'SAIR', 'test-phone', '5511955550191')));
  atual = await prisma.lead.findUnique({ where: { id: pedido.id } });
  assert.equal(atual.deliveryState, 'REVOKED');
});

test('cancelamento: profissional só na fila, sem cobrança, recebe orientação e nada muda', async () => {
  await prisma.professional.update({ where: { id: billingOptions.professionalId }, data: { status: 'capturado' } });
  await meta.POST(request(payload('fila-cancelar', 'CANCELAR')));
  assert.equal((await pro()).status, 'capturado');
  assert.ok(await prisma.outboundMessage.findFirst({ where: { key: { startsWith: 'cancel-help:' } } }));
  assert.equal(naoMeta().length, 0);
});

test('noindex de cidades: regra sem-conteudo conta profissional ativo e paginaAtiva; um pedido isolado ou vaga antiga não bastam', async () => {
  const { consultaConteudoPrisma, cidadesComNoindex } = require('../src/lib/seo/noindex-cidades.ts');
  // beforeEach: profissional confirmado em sao-paulo-sp. Ativar recebePedidos o torna profissional ativo (conteúdo).
  await prisma.professional.update({ where: { id: billingOptions.professionalId }, data: { recebePedidos: true } });
  await prisma.territory.create({ data: { slug: 'osasco-sp/jardim-rosa', nome: 'Jardim Rosa', tipo: 'bairro', uf: 'SP', paginaAtiva: true } }); // bairro paginaAtiva conta para a cidade
  await prisma.territory.create({ data: { slug: 'barueri-sp', nome: 'Barueri', tipo: 'cidade', uf: 'SP', paginaAtiva: false } });
  // Um único pedido de cliente NÃO faz a cidade aparecer no sitemap (fase 3).
  await prisma.lead.create({ data: { servico: 'reboco', territorySlug: 'curitiba-pr', whatsapp: '11900000009', origem: 'calculadora', verifiedAt: new Date() } });
  // Vaga do modelo antigo (TerritorySeat) também não conta mais.
  await prisma.territorySeat.create({ data: { territorySlug: 'guarulhos-sp', professionalId: 'vaga-pendente' } });
  // Profissional sem verifiedAt, ou verificado porém sem recebePedidos: não é "ativo", não conta.
  await prisma.professional.create({ data: { nome: 'Sem confirmar', whatsapp: '11900000007', territorySlug: 'santos-sp', recebePedidos: true } });
  await prisma.professional.create({ data: { nome: 'Sem receber', whatsapp: '11900000006', territorySlug: 'campinas-sp', verifiedAt: new Date() } });

  const slugs = ['sao-paulo-sp', 'osasco-sp', 'curitiba-pr', 'guarulhos-sp', 'barueri-sp', 'campinas-sp', 'santos-sp'];
  const comConteudo = await consultaConteudoPrisma(slugs);
  assert.deepEqual([...comConteudo].sort(), ['osasco-sp', 'sao-paulo-sp']);
  const noindex = await cidadesComNoindex(slugs, { env: { SEO_NOINDEX_CIDADES: 'sem-conteudo' } });
  assert.deepEqual([...noindex].sort(), ['barueri-sp', 'campinas-sp', 'curitiba-pr', 'guarulhos-sp', 'santos-sp']);
});

test('medição de tráfego: desligada = 204 e nada gravado; ligada grava só campos limpos, sem IP, e recusa origem estranha', async () => {
  const rota = require('../src/app/api/monetizacao/evento/route.ts');
  const req = (body, headers = {}) => new NextRequest('https://pedreirosbr.com.br/api/monetizacao/evento', { method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.9', ...headers }, body: JSON.stringify(body) });
  await prisma.eventoTrafego.deleteMany();
  delete process.env.MEDICAO_ORIGEM_ENABLED;
  assert.equal((await rota.POST(req({ tipo: 'visita', pagina: '/' }))).status, 204);
  assert.equal(await prisma.eventoTrafego.count(), 0);
  process.env.MEDICAO_ORIGEM_ENABLED = 'true';
  try {
    const ok = await rota.POST(req({ tipo: 'clique_afiliado', pagina: '/calculadoras/concreto?x=1', origem: 'Google', referrerHost: 'www.google.com',
      parceiro: 'amazon', item: 'cimento cp ii 50kg', calculadora: 'concreto', ip: '203.0.113.9', whatsapp: '11999999999' }));
    assert.equal(ok.status, 200);
    const [linha] = await prisma.eventoTrafego.findMany();
    assert.deepEqual(Object.keys(linha).sort(), ['calculadora', 'campanha', 'createdAt', 'id', 'item', 'meio', 'origem', 'pagina', 'parceiro', 'referrerHost', 'tipo']);
    assert.equal(linha.pagina, '/calculadoras/concreto');
    assert.equal(linha.origem, 'google');
    assert.equal(JSON.stringify(linha).includes('203.0.113.9'), false);
    assert.equal(JSON.stringify(linha).includes('11999999999'), false);
    assert.equal((await rota.POST(req({ tipo: 'invalido', pagina: '/' }))).status, 400);
    assert.equal((await rota.POST(req({ tipo: 'visita', pagina: '/' }, { origin: 'https://evil.example' }))).status, 400);
    assert.equal(await prisma.eventoTrafego.count(), 1);
    // O worker interno apaga medição com mais de 13 meses.
    await prisma.eventoTrafego.create({ data: { tipo: 'visita', pagina: '/', createdAt: new Date(Date.now() - 400 * 86400000) } });
    process.env.INTERNAL_JOB_TOKEN = 'test-internal';
    const job = require('../src/app/api/internal/jobs/route.ts');
    await job.POST(new NextRequest('https://pedreirosbr.com.br/api/internal/jobs', { method: 'POST', headers: { authorization: 'Bearer test-internal' } }));
    assert.equal(await prisma.eventoTrafego.count(), 1);
    // Uso de calculadora (de serviço ou de quantidade): grava só tipo, página e slug; parceiro, item e medidas são descartados.
    const calc = await rota.POST(req({ tipo: 'calculo', pagina: '/pedreiro-em/curitiba-pr', calculadora: 'reboco', parceiro: 'amazon', item: 'cimento', area: 40, whatsapp: '11999999999' }));
    assert.equal(calc.status, 200);
    const uso = await prisma.eventoTrafego.findFirst({ where: { tipo: 'calculo' } });
    assert.equal(uso.pagina, '/pedreiro-em/curitiba-pr');
    assert.equal(uso.calculadora, 'reboco');
    assert.equal(uso.parceiro, null);
    assert.equal(uso.item, null);
    assert.equal(JSON.stringify(uso).includes('11999999999'), false);
  } finally { delete process.env.MEDICAO_ORIGEM_ENABLED; await prisma.eventoTrafego.deleteMany(); }
});

/* ---------- Perfil público do pedreiro (desligado por padrão) ---------- */
test('perfil público: migration aditiva, flag desligada não muda o webhook, ligada publica só com PUBLICAR PERFIL', async () => {
  const { buscarPerfilPublico } = require('../src/lib/perfil-publico/dados.ts');
  const colunas = await prisma.$queryRaw`SELECT column_name, column_default, is_nullable FROM information_schema.columns WHERE table_name = 'Professional' AND column_name LIKE 'perfil%' ORDER BY column_name`;
  assert.deepEqual(colunas.map(c => c.column_name), ['perfilBio', 'perfilPublicoOptIn', 'perfilPublicoOptInEm', 'perfilServicos', 'perfilWhatsappPublico']);
  assert.match(colunas.find(c => c.column_name === 'perfilPublicoOptIn').column_default, /false/);
  assert.match(colunas.find(c => c.column_name === 'perfilWhatsappPublico').column_default, /false/);

  const prof = () => prisma.professional.findUnique({ where: { id: billingOptions.professionalId } });
  // Desligada: PUBLICAR PERFIL segue o fluxo de sempre (profissional "contatado" sem ativação comercial: nada muda).
  delete process.env.PERFIL_PUBLICO_ENABLED;
  await meta.POST(request(payload('wamid.perfil-off', 'PUBLICAR PERFIL')));
  let p = await prof();
  assert.equal(p.perfilPublicoOptIn, false);
  assert.equal(p.slug, null);

  process.env.PERFIL_PUBLICO_ENABLED = 'true';
  try {
    await meta.POST(request(payload('wamid.perfil-on', 'PUBLICAR PERFIL')));
    p = await prof();
    assert.equal(p.perfilPublicoOptIn, true);
    assert.match(p.slug, /^teste-[a-z2-9]{5}$/);
    const publico = await buscarPerfilPublico(p.slug);
    assert.equal(publico.nome, 'Teste');
    assert.equal(publico.whatsappUrl, null);
    assert.equal(JSON.stringify(publico).includes(billingOptions.cpf), false);

    await meta.POST(request(payload('wamid.perfil-bio', 'BIO: Pedreiro com 10 anos de experiência em reboco')));
    await meta.POST(request(payload('wamid.perfil-serv', 'SERVICOS: reboco, muro')));
    p = await prof();
    assert.equal(p.perfilBio, 'Pedreiro com 10 anos de experiência em reboco');
    assert.deepEqual(p.perfilServicos, ['reboco', 'muro']);
    // Comandos de sempre continuam valendo com a flag ligada.
    assert.equal(p.status, 'contatado');

    await meta.POST(request(payload('wamid.perfil-desp', 'DESPUBLICAR PERFIL')));
    assert.equal(await buscarPerfilPublico(p.slug), null);
  } finally { delete process.env.PERFIL_PUBLICO_ENABLED; }
});
