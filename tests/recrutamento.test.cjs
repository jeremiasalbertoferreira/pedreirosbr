/* eslint-disable @typescript-eslint/no-require-imports -- Harness CJS instala transpiler antes de carregar os módulos TS. */
const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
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

const { prisma } = require('../src/lib/db.ts');
const {
  enviarRecrutamento, enfileirarRecrutamentoPendente, processarRespostaRecrutamento, estadoRecrutamento,
  registrarStatusRecrutamento, reconciliarRecrutamentoEntrega,
} = require('../src/lib/captacao/recrutamento.ts');
const { vincularCandidatoPorRef, limparCaptacaoAntiga, montarListaOperadorAtualizada } = require('../src/lib/captacao/index.ts');
const auto = require('../src/lib/captacao/resposta-auto.ts');
const { processarOutbox } = require('../src/lib/outbox.ts');
const { distribuirLeadModeloNovo } = require('../src/lib/modelo-novo.ts');
const { mensagensDoNumero, mensagensRecrutamento } = require('../src/lib/whatsapp-payload.ts');

const OFICIAL = 'oficial-phone';
const RECRUT = 'recrut-phone';
const OWNER = '5562999999999';

let calls; // chamadas de rede: { phoneId, type, body }
beforeEach(async () => {
  await prisma.outboundMessage.deleteMany();
  await prisma.messageDelivery.deleteMany();
  await prisma.leadDelivery.deleteMany();
  await prisma.candidatoCaptacao.deleteMany();
  await prisma.recrutamentoContato.deleteMany();
  await prisma.requestLimit.deleteMany();
  await prisma.lead.deleteMany();
  await prisma.extraCompra.deleteMany(); await prisma.professional.deleteMany();

  Object.assign(process.env, {
    OWNER_ALERT_WHATSAPP: OWNER, WHATSAPP_TOKEN: 'test-token',
    WHATSAPP_PHONE_NUMBER_ID: OFICIAL, WHATSAPP_RECRUTAMENTO_PHONE_NUMBER_ID: RECRUT,
    CAPTACAO_RECRUTAMENTO_HABILITADO: 'true', RETENCAO_PSEUDONIMO_SEGREDO: 'segredo-teste-fixo',
    // Horário 0–24 por padrão: envios não dependem do relógio real (o teste de horário sobrescreve).
    CAPTACAO_RECRUTAMENTO_HORARIO: '0-24',
  });
  delete process.env.CAPTACAO_RECRUTAMENTO_MAX_DIA;
  delete process.env.OFERTA_VAGA_CIDADE_ENABLED;
  calls = [];

  global.fetch = async (url, init) => {
    const u = new URL(url);
    if (u.hostname === 'graph.facebook.com' && u.pathname.endsWith('/messages')) {
      const seg = u.pathname.split('/');
      const phoneId = seg[seg.length - 2];
      const body = init && init.body ? JSON.parse(init.body) : {};
      calls.push({ phoneId, type: body.type, body });
      return new Response(JSON.stringify({ messages: [{ id: 'graph-' + calls.length }] }), { status: 200 });
    }
    throw new Error('Rede não permitida no teste: ' + u.hostname + u.pathname);
  };
});
after(async () => { await prisma.$disconnect(); });

let seq = 0;
async function criarLeadAberto(over = {}) {
  return prisma.lead.create({ data: {
    servico: 'muro', territorySlug: 'goiania-go', whatsapp: '11987654321', origem: 'calculadora',
    verifiedAt: new Date(), consentAt: new Date(), deliveryState: 'WAITING_PROFESSIONAL',
    resultado: { summary: 'Construção de muro em Goiânia: R$ 9.398–R$ 12.008 (84 m²)', areaM2: 84 },
    ...over,
  } });
}
async function criarCandidato(leadId, over = {}) {
  seq++;
  return prisma.candidatoCaptacao.create({ data: {
    placeId: `pl-${seq}`, nome: 'Negócio Google', telefone: `6299111${String(1000 + seq).slice(-4)}`,
    nota: 4.8, avaliacoes: 23, endereco: 'Rua X, Goiânia - GO', cidade: 'Goiânia', uf: 'GO',
    territorySlug: 'goiania-go', servico: 'muro', codigo: `cod${seq}abcd`, status: 'sugerido', leadId,
    ...over,
  } });
}
const callsRecrut = () => calls.filter((c) => c.phoneId === RECRUT);
const callsOficial = () => calls.filter((c) => c.phoneId === OFICIAL);

// --------------------------------------------------------------------------
// 1) Trava do número: flag/numero/igual ao oficial; nunca o oficial para candidato
// --------------------------------------------------------------------------
test('flag desligada → nada é enviado a candidato', async () => {
  process.env.CAPTACAO_RECRUTAMENTO_HABILITADO = 'false';
  const lead = await criarLeadAberto();
  const cand = await criarCandidato(lead.id);
  assert.equal((await enfileirarRecrutamentoPendente()).enfileirados, 0);
  assert.equal((await enviarRecrutamento(cand.id)).tipo, 'descartar');
  await processarOutbox();
  assert.equal(calls.length, 0);
});

test('flag ligada sem número de recrutamento → nada é enviado', async () => {
  delete process.env.WHATSAPP_RECRUTAMENTO_PHONE_NUMBER_ID;
  const lead = await criarLeadAberto();
  const cand = await criarCandidato(lead.id);
  assert.equal((await enfileirarRecrutamentoPendente()).enfileirados, 0);
  const r = await enviarRecrutamento(cand.id);
  assert.equal(r.tipo, 'descartar');
  assert.equal(r.motivo, 'recrutamento_sem_numero');
  assert.equal(calls.length, 0);
});

test('número de recrutamento igual ao oficial → nada é enviado (trava inviolável)', async () => {
  process.env.WHATSAPP_RECRUTAMENTO_PHONE_NUMBER_ID = OFICIAL;
  const lead = await criarLeadAberto();
  const cand = await criarCandidato(lead.id);
  const r = await enviarRecrutamento(cand.id);
  assert.equal(r.tipo, 'descartar');
  assert.equal(r.motivo, 'recrutamento_sem_numero');
  assert.equal(calls.length, 0);
});

test('envio usa o phone_number_id de recrutamento e NUNCA o oficial', async () => {
  const lead = await criarLeadAberto();
  await criarCandidato(lead.id);
  assert.equal((await enfileirarRecrutamentoPendente()).enfileirados, 1);
  await processarOutbox({ incluirRecrutamento: true }); // worker drena os convites (nunca o webhook)
  const convite = callsRecrut().find((c) => c.type === 'template');
  assert.ok(convite, 'o convite deve sair pelo número de recrutamento');
  assert.equal(convite.body.template.name, 'convite_profissional_captacao');
  assert.equal(convite.body.template.components[0].parameters.length, 2); // {{1}} serviço, {{2}} Cidade/UF
  assert.ok(!JSON.stringify(convite.body).includes('11987654321')); // nunca o telefone do cliente
  assert.equal(callsOficial().length, 0); // o oficial nunca contata candidato
});

test('convites só drenam no WORKER: o outbox padrão (webhook) não envia convite a candidato', async () => {
  const lead = await criarLeadAberto();
  await criarCandidato(lead.id);
  await enfileirarRecrutamentoPendente();
  await processarOutbox(); // padrão (como o webhook): não drena RECRUTAMENTO
  assert.equal(callsRecrut().filter((c) => c.type === 'template').length, 0);
  assert.equal(await prisma.outboundMessage.count({ where: { kind: 'RECRUTAMENTO', state: 'PENDING' } }), 1);
  await processarOutbox({ incluirRecrutamento: true }); // worker: agora sim
  assert.equal(callsRecrut().filter((c) => c.type === 'template').length, 1);
});

// --------------------------------------------------------------------------
// 2) Teto diário e horário (aplicados no envio)
// --------------------------------------------------------------------------
test('teto diário: estourado, o excedente fica para a próxima janela (não envia, não perde)', async () => {
  process.env.CAPTACAO_RECRUTAMENTO_MAX_DIA = '1';
  const leadA = await criarLeadAberto();
  const leadB = await criarLeadAberto({ whatsapp: '11955551111' });
  await criarCandidato(leadA.id, { placeId: 'pa', telefone: '62991110001', codigo: 'aaaa1111' });
  await criarCandidato(leadB.id, { placeId: 'pb', telefone: '62991110002', codigo: 'bbbb2222' });
  await enfileirarRecrutamentoPendente();
  await processarOutbox({ incluirRecrutamento: true });
  assert.equal(callsRecrut().filter((c) => c.type === 'template').length, 1); // só 1 convite hoje
  const pendentes = await prisma.outboundMessage.count({ where: { kind: 'RECRUTAMENTO', state: 'PENDING' } });
  assert.equal(pendentes, 1); // o excedente fica PENDING para a próxima janela
});

test('horário: fora da janela de Brasília não envia (adia para a próxima abertura)', async () => {
  process.env.CAPTACAO_RECRUTAMENTO_HORARIO = '8-20';
  const lead = await criarLeadAberto();
  const cand = await criarCandidato(lead.id);
  const madrugada = new Date(Date.UTC(2026, 0, 2, 6, 0, 0)); // 03:00 em Brasília (fora de 8–20)
  const r = await enviarRecrutamento(cand.id, madrugada);
  assert.equal(r.tipo, 'adiar');
  assert.equal(calls.length, 0);
  assert.equal((await prisma.candidatoCaptacao.findUnique({ where: { id: cand.id } })).status, 'sugerido');
  assert.equal(await prisma.recrutamentoContato.count(), 0); // nenhuma tentativa registrada
});

// --------------------------------------------------------------------------
// 3) Uma tentativa por candidato, para sempre (placeId E telefone, entre pedidos)
// --------------------------------------------------------------------------
test('uma tentativa por candidato: dedup por placeId e por telefone, inclusive entre pedidos', async () => {
  const leadA = await criarLeadAberto();
  const a = await criarCandidato(leadA.id, { placeId: 'pX', telefone: '62991110010', codigo: 'xxxx1111' });
  assert.equal((await enviarRecrutamento(a.id)).tipo, 'enviado');

  // Outro pedido (servico diferente) com o MESMO placeId → dedup por placeId.
  const leadB = await criarLeadAberto({ whatsapp: '11955552222', servico: 'reboco' });
  const b = await criarCandidato(leadB.id, { placeId: 'pX', telefone: '62991110099', codigo: 'yyyy2222', servico: 'reboco' });
  const rb = await enviarRecrutamento(b.id);
  assert.equal(rb.tipo, 'descartar');
  assert.equal(rb.motivo, 'dedup');

  // Outro pedido com o MESMO telefone → dedup por telefone.
  const leadC = await criarLeadAberto({ whatsapp: '11955553333', servico: 'laje' });
  const c = await criarCandidato(leadC.id, { placeId: 'pZ', telefone: '62991110010', codigo: 'zzzz3333', servico: 'laje' });
  const rc = await enviarRecrutamento(c.id);
  assert.equal(rc.tipo, 'descartar');
  assert.equal(rc.motivo, 'dedup');

  assert.equal(callsRecrut().filter((x) => x.type === 'template').length, 1); // só o primeiro saiu
});

test('nunca reenvia após falha da Meta: a tentativa é registrada mesmo falhando', async () => {
  global.fetch = async (url) => {
    const u = new URL(url);
    const seg = u.pathname.split('/'); const phoneId = seg[seg.length - 2];
    calls.push({ phoneId, type: 'template' });
    return new Response(JSON.stringify({ error: { code: 131 } }), { status: 400 });
  };
  const lead = await criarLeadAberto();
  const cand = await criarCandidato(lead.id, { placeId: 'pf', telefone: '62991110020', codigo: 'ffff1111' });
  assert.equal((await enviarRecrutamento(cand.id)).tipo, 'falhou');
  assert.equal(await prisma.recrutamentoContato.count({ where: { contatadoEm: { not: null } } }), 1);
  // Nova tentativa: bloqueada pela dedup (nunca reenvia).
  assert.equal((await enviarRecrutamento(cand.id)).tipo, 'descartar');
});

// --------------------------------------------------------------------------
// 4) Opt-out (SAIR) — texto e botão; sobrevive à limpeza
// --------------------------------------------------------------------------
test('opt-out SAIR bloqueia futuros convites e sobrevive à limpeza de 30 dias', async () => {
  const lead = await criarLeadAberto();
  const cand = await criarCandidato(lead.id, { placeId: 'po', telefone: '62991110030', codigo: 'oooo1111' });
  await processarRespostaRecrutamento('5562991110030', 'SAIR');
  assert.equal((await prisma.candidatoCaptacao.findUnique({ where: { id: cand.id } })).status, 'saiu');
  const reg = await prisma.recrutamentoContato.findMany();
  assert.equal(reg.length, 1);
  assert.equal(reg[0].optOut, true);
  // Futuro convite para o mesmo telefone → bloqueado.
  const lead2 = await criarLeadAberto({ whatsapp: '11955559999', servico: 'reboco' });
  const cand2 = await criarCandidato(lead2.id, { placeId: 'po2', telefone: '62991110030', codigo: 'oooo2222', servico: 'reboco' });
  const r = await enviarRecrutamento(cand2.id);
  assert.equal(r.motivo, 'opt_out');
  // Sobrevive à limpeza (não guarda telefone em claro, só o hash).
  await limparCaptacaoAntiga();
  assert.equal(await prisma.recrutamentoContato.count({ where: { optOut: true } }), 1);
  assert.equal((await enviarRecrutamento(cand2.id)).motivo, 'opt_out'); // continua bloqueado
});

test('opt-out por BOTÃO SAIR também registra (parser do webhook resolve button→texto)', async () => {
  const payload = { object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: {
    metadata: { phone_number_id: RECRUT },
    messages: [{ id: 'm1', from: '5562991110040', type: 'button', button: { text: 'SAIR', payload: 'SAIR' } }],
  } }] }] };
  const msgs = mensagensRecrutamento(payload, RECRUT);
  assert.equal(msgs.length, 1);
  assert.equal(msgs[0].texto, 'SAIR');
  await processarRespostaRecrutamento(msgs[0].from, msgs[0].texto);
  assert.equal(await prisma.recrutamentoContato.count({ where: { optOut: true } }), 1);
});

// --------------------------------------------------------------------------
// 5) Pedido resolvido → descarta
// --------------------------------------------------------------------------
test('pedido resolvido (com entrega) → não contata o candidato', async () => {
  const lead = await criarLeadAberto();
  const cand = await criarCandidato(lead.id);
  const pro = await prisma.professional.create({ data: { nome: 'Pro', whatsapp: '62977776666', territorySlug: 'goiania-go', verifiedAt: new Date() } });
  await prisma.leadDelivery.create({ data: { leadId: lead.id, professionalId: pro.id, tipo: 'GRATIS', estado: 'ENTREGUE' } });
  const r = await enviarRecrutamento(cand.id);
  assert.equal(r.tipo, 'descartar');
  assert.equal(r.motivo, 'pedido_resolvido');
  assert.equal(calls.length, 0);
});

test('nunca contata telefone de profissional já cadastrado', async () => {
  const lead = await criarLeadAberto();
  const cand = await criarCandidato(lead.id, { telefone: '62991110050' });
  await prisma.professional.create({ data: { nome: 'Já é', whatsapp: '62991110050', territorySlug: 'goiania-go', verifiedAt: new Date() } });
  const r = await enviarRecrutamento(cand.id);
  assert.equal(r.motivo, 'ja_profissional');
  assert.equal(calls.length, 0);
});

// --------------------------------------------------------------------------
// 6) Webhook: roteia por metadata.phone_number_id; recrutamento não executa comandos do oficial
// --------------------------------------------------------------------------
test('webhook: payload do número de recrutamento não aparece como mensagem do oficial (isolamento)', () => {
  const payload = { object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: {
    metadata: { phone_number_id: RECRUT },
    messages: [{ id: 'm1', from: '5562991110060', type: 'text', text: { body: 'SIM' } }],
  } }] }] };
  assert.equal(mensagensDoNumero(payload, OFICIAL).length, 0); // o oficial não vê a mensagem do recrutamento
  assert.equal(mensagensRecrutamento(payload, RECRUT).length, 1);
});

test('recrutamento não executa comandos do oficial (QUERO não liga recebePedidos)', async () => {
  const prof = await prisma.professional.create({ data: { nome: 'Fulano', whatsapp: '62991110070', territorySlug: 'goiania-go', verifiedAt: new Date(), recebePedidos: false } });
  await processarRespostaRecrutamento('5562991110070', 'QUERO'); // no fluxo do recrutamento, não é comando do oficial
  assert.equal((await prisma.professional.findUnique({ where: { id: prof.id } })).recebePedidos, false);
});

// --------------------------------------------------------------------------
// 7) Resposta SIM traz o link com ref; anti-laço
// --------------------------------------------------------------------------
test('resposta SIM responde com link de cadastro com ref (conviteToken), do número de recrutamento; status interessado', async () => {
  const lead = await criarLeadAberto();
  const cand = await criarCandidato(lead.id, { telefone: '62991110080', codigo: 'abcd1234' });
  await processarRespostaRecrutamento('5562991110080', 'SIM');
  const texto = callsRecrut().find((c) => c.type === 'text');
  assert.ok(texto, 'a resposta sai pelo número de recrutamento');
  const body = texto.body.text.body;
  assert.ok(body.includes('/para-pedreiros?'));
  // ref é o conviteToken de alta entropia (32 hex), distinto do código do operador, e não expõe o código.
  const m = /ref=([a-f0-9]{32})/.exec(body);
  assert.ok(m, 'o link deve trazer ref=<conviteToken 32 hex>');
  assert.ok(!body.includes('abcd1234')); // o código do operador NUNCA vai no link
  const row = await prisma.candidatoCaptacao.findUnique({ where: { id: cand.id } });
  assert.equal(row.conviteToken, m[1]); // o ref é o token gravado no candidato
  assert.ok(!body.includes('11987654321')); // nunca o telefone do cliente
  assert.equal(row.status, 'interessado');
});

test('opt-out reativo: quem já respondeu SAIR não recebe link ao mandar SIM depois', async () => {
  const lead = await criarLeadAberto();
  await criarCandidato(lead.id, { telefone: '62991110085', codigo: 'eeee5555' });
  await processarRespostaRecrutamento('5562991110085', 'SAIR'); // 1ª resposta: confirmação de saída
  const antes = callsRecrut().filter((c) => c.type === 'text').length;
  await processarRespostaRecrutamento('5562991110085', 'SIM'); // depois do opt-out: nada
  await processarRespostaRecrutamento('5562991110085', 'oi'); // ainda nada
  assert.equal(callsRecrut().filter((c) => c.type === 'text').length, antes); // nenhuma resposta nova
});

test('anti-laço: no máximo 3 respostas automáticas por telefone a cada 24 h', async () => {
  const lead = await criarLeadAberto();
  await criarCandidato(lead.id, { telefone: '62991110090', codigo: 'aaaabbbb' });
  for (let i = 0; i < 5; i++) await processarRespostaRecrutamento('5562991110090', 'oi de novo');
  assert.ok(callsRecrut().filter((c) => c.type === 'text').length <= 3);
});

test('remetente desconhecido: link sem pré-preenchimento, no máximo 1 por 24 h', async () => {
  for (let i = 0; i < 3; i++) await processarRespostaRecrutamento('5562991119999', 'SIM');
  const textos = callsRecrut().filter((c) => c.type === 'text');
  assert.equal(textos.length, 1);
  assert.ok(!textos[0].body.text.body.includes('ref=')); // sem ref (desconhecido)
});

// --------------------------------------------------------------------------
// 8) Cadastro com ref vincula o candidato
// --------------------------------------------------------------------------
test('cadastro com ref (conviteToken) vincula o candidato (cadastrado + professionalId, conteúdo removido, token zerado)', async () => {
  const token = 'a'.repeat(32); // conviteToken de 32 hex
  const lead = await criarLeadAberto();
  const cand = await criarCandidato(lead.id, { telefone: '62991110100', codigo: 'deadbeef', status: 'convidado', conviteToken: token });
  const prof = await prisma.professional.create({ data: { nome: 'Novo', whatsapp: '62900001234', territorySlug: 'goiania-go', verifiedAt: new Date() } });
  // Um telefone próprio verificado qualquer só vincula a linha dona EXATA do token (não adivinhável).
  await vincularCandidatoPorRef(token, '62900001234');
  const row = await prisma.candidatoCaptacao.findUnique({ where: { id: cand.id } });
  assert.equal(row.status, 'cadastrado');
  assert.equal(row.professionalId, prof.id);
  assert.equal(row.nome, '');
  assert.equal(row.telefone, '');
  assert.equal(row.leadId, null);
  assert.equal(row.conviteToken, null); // uso único: token zerado após vincular
});

test('ref inválido/curto não vincula nada (ignorado sem erro)', async () => {
  const lead = await criarLeadAberto();
  const cand = await criarCandidato(lead.id, { codigo: 'cafe1234', status: 'convidado', conviteToken: 'b'.repeat(32) });
  await prisma.professional.create({ data: { nome: 'X', whatsapp: '62900004321', territorySlug: 'goiania-go', verifiedAt: new Date() } });
  await vincularCandidatoPorRef('cafe1234', '62900004321'); // tenta com o CÓDIGO do operador (8 hex) → ignorado
  assert.equal((await prisma.candidatoCaptacao.findUnique({ where: { id: cand.id } })).status, 'convidado');
});

// --------------------------------------------------------------------------
// 9) Pedido em espera ≤ 40 km vai ao novo profissional verificado; nunca ao não verificado
// --------------------------------------------------------------------------
test('pedido em espera ≤ 40 km é oferecido ao novo profissional verificado', async () => {
  // Pedido em Ibirité/MG com alcance 40 km; profissional verificado em Belo Horizonte/MG (~16 km).
  const lead = await criarLeadAberto({ territorySlug: 'ibirite-mg', alcanceKm: 40, whatsapp: '31988887777' });
  const prof = await prisma.professional.create({ data: { nome: 'Verificado', whatsapp: '31991112222', territorySlug: 'belo-horizonte-mg', verifiedAt: new Date(), recebePedidos: true } });
  const r = await distribuirLeadModeloNovo(lead.id);
  assert.equal(r.distribuido, true);
  const entrega = await prisma.leadDelivery.findFirst({ where: { leadId: lead.id } });
  assert.ok(entrega && entrega.professionalId === prof.id);
});

test('profissional NÃO verificado nunca recebe o pedido (nem o telefone do cliente)', async () => {
  const lead = await criarLeadAberto({ territorySlug: 'ibirite-mg', alcanceKm: 40, whatsapp: '31988887777' });
  await prisma.professional.create({ data: { nome: 'Sem verificar', whatsapp: '31991113333', territorySlug: 'ibirite-mg', verifiedAt: null, recebePedidos: true } });
  const r = await distribuirLeadModeloNovo(lead.id);
  assert.equal(r.distribuido, false);
  assert.equal(await prisma.leadDelivery.count({ where: { leadId: lead.id } }), 0);
  await processarOutbox();
  // Nenhuma mensagem com o telefone do cliente foi enviada a ninguém.
  assert.ok(!calls.some((c) => JSON.stringify(c.body || {}).includes('31988887777')));
});

// --------------------------------------------------------------------------
// 10) Limpeza de 30 dias cobre novos status e chaves
// --------------------------------------------------------------------------
test('limpeza 30 dias: convidado/interessado/saiu têm o conteúdo do Google apagado; chaves novas somem', async () => {
  const lead = await criarLeadAberto();
  const velho = new Date(Date.now() - 31 * 86400000);
  await criarCandidato(lead.id, { placeId: 'c1', status: 'convidado', conteudoObtidoEm: velho });
  await criarCandidato(lead.id, { placeId: 'c2', status: 'interessado', conteudoObtidoEm: velho });
  await criarCandidato(lead.id, { placeId: 'c3', status: 'saiu', conteudoObtidoEm: velho });
  await prisma.outboundMessage.create({ data: { key: 'captacao-op:lead:x', recipient: '62999999999', kind: 'CAPTACAO_OP', payload: { lista: 'Negócio 62991110000' }, state: 'REVIEW', createdAt: velho } });
  await prisma.outboundMessage.create({ data: { key: 'recrut:cand:x', recipient: '62991110000', kind: 'RECRUTAMENTO', payload: { candidatoId: 'x' }, state: 'SENT', createdAt: velho } });

  await limparCaptacaoAntiga();

  for (const pid of ['c1', 'c2', 'c3']) {
    const c = await prisma.candidatoCaptacao.findFirst({ where: { placeId: pid } });
    assert.equal(c.nome, '');
    assert.equal(c.telefone, '');
  }
  assert.equal(await prisma.outboundMessage.findUnique({ where: { key: 'captacao-op:lead:x' } }), null);
  assert.equal(await prisma.outboundMessage.findUnique({ where: { key: 'recrut:cand:x' } }), null);
});

// --------------------------------------------------------------------------
// 11) Painel: estado do recrutamento
// --------------------------------------------------------------------------
test('estadoRecrutamento reflete ligado/desligado e o teto', async () => {
  const ligado = await estadoRecrutamento();
  assert.equal(ligado.ligado, true);
  assert.equal(ligado.max, 20);
  delete process.env.WHATSAPP_RECRUTAMENTO_PHONE_NUMBER_ID;
  const semNumero = await estadoRecrutamento();
  assert.equal(semNumero.ligado, false);
  assert.equal(semNumero.motivo, 'recrutamento_sem_numero');
  process.env.CAPTACAO_RECRUTAMENTO_HABILITADO = 'false';
  const desligado = await estadoRecrutamento();
  assert.equal(desligado.motivo, 'flag');
});

// --------------------------------------------------------------------------
// 12) Filtro de resposta automática do WhatsApp Business (fase 22) — função pura
// --------------------------------------------------------------------------
test('classificador: frases automáticas óbvias são detectadas (saudação/ausência/menu)', () => {
  const casos = [
    'Mensagem automática: agradecemos seu contato',
    'Obrigado por entrar em contato! Em breve retornaremos.',
    'No momento não podemos atender. Nosso horário de atendimento é das 8h às 18h.',
    'Estamos ausentes no momento, retornaremos assim que possível.',
    'Olá, seja bem-vindo! Como podemos ajudar?',
    'Digite 1 para orçamento ou escolha uma opção do menu principal.',
  ];
  for (const t of casos) assert.equal(auto.ehRespostaAutomaticaWhatsapp(t), true, t);
});

test('classificador: interesse genuíno é preservado mesmo curto/rápido (contexto de rajada)', () => {
  const ctx = { segundosDesdeConvite: 3, rajada: true };
  for (const t of ['Sim', 'Quero', 'Como funciona?', 'Pode mandar', 'Tenho interesse', 'Opa, quero sim', 'Manda o link']) {
    assert.equal(auto.ehRespostaAutomaticaWhatsapp(t, ctx), false, t);
  }
});

test('classificador: rajada logo após o convite, sem interesse → automática', () => {
  assert.equal(auto.ehRespostaAutomaticaWhatsapp('Oi, tudo bem com você?', { segundosDesdeConvite: 6, rajada: true }), true);
  // Saudação longa (institucional) logo após o convite, sem rajada → automática.
  const longa = 'Olá, tudo bem? Aqui é da empresa e passamos para avisar que estamos à disposição para o que você precisar neste momento.';
  assert.equal(auto.ehRespostaAutomaticaWhatsapp(longa, { segundosDesdeConvite: 10 }), true);
  // Mesma mensagem ambígua curta SEM contexto de convite recente → não é tratada como automática.
  assert.equal(auto.ehRespostaAutomaticaWhatsapp('Oi, tudo bem com você?', {}), false);
});

// --------------------------------------------------------------------------
// 13) Resposta automática ignorada no fluxo; genuína posterior funciona
// --------------------------------------------------------------------------
test('resposta automática logo após o convite: não vira interessado, não envia link, não consome cota', async () => {
  const lead = await criarLeadAberto();
  const cand = await criarCandidato(lead.id, { telefone: '62991110200', codigo: 'auto1111' });
  assert.equal((await enviarRecrutamento(cand.id)).tipo, 'enviado'); // registra contatadoEm + conviteEnviadoEm
  await processarRespostaRecrutamento('5562991110200', 'Obrigado por entrar em contato. No momento não podemos atender.', new Date());
  let row = await prisma.candidatoCaptacao.findUnique({ where: { id: cand.id } });
  assert.equal(row.status, 'convidado'); // NÃO virou interessado
  assert.equal(await prisma.outboundMessage.count({ where: { kind: 'RECRUTAMENTO_LINK' } }), 0); // nenhum link
  // Resposta genuína horas depois: vira interessado e recebe o link (cota preservada).
  await processarRespostaRecrutamento('5562991110200', 'Sim, tenho interesse', new Date(Date.now() + 3600000));
  row = await prisma.candidatoCaptacao.findUnique({ where: { id: cand.id } });
  assert.equal(row.status, 'interessado');
  assert.equal(await prisma.outboundMessage.count({ where: { kind: 'RECRUTAMENTO_LINK' } }), 1);
});

test('rajada após o convite (saudação longa + 2ª em ~1 s) é ignorada; não dispara link', async () => {
  const lead = await criarLeadAberto();
  const cand = await criarCandidato(lead.id, { telefone: '62991110205', codigo: 'raja1111' });
  await enviarRecrutamento(cand.id);
  const t0 = new Date();
  // 1ª: saudação longa/institucional logo após o convite (suprimida por tamanho); registra a chegada.
  await processarRespostaRecrutamento('5562991110205', 'Olá, tudo bem? Aqui é da empresa e passamos para avisar que estamos à disposição para o que você precisar neste momento.', t0);
  // 2ª: curta e ambígua, ~1 s depois → rajada → suprimida.
  await processarRespostaRecrutamento('5562991110205', 'Tudo certo por aí?', new Date(t0.getTime() + 1000));
  const row = await prisma.candidatoCaptacao.findUnique({ where: { id: cand.id } });
  assert.equal(row.status, 'convidado'); // nenhuma virou interesse
  assert.equal(await prisma.outboundMessage.count({ where: { kind: 'RECRUTAMENTO_LINK' } }), 0);
});

// --------------------------------------------------------------------------
// 14) Persistência de entrega/leitura/falha do convite e do link (fase 22)
// --------------------------------------------------------------------------
function statusPayload(id, status) {
  return { entry: [{ changes: [{ value: { metadata: { phone_number_id: RECRUT }, statuses: [{ id, status }] } }] }] };
}

test('convite: callbacks delivered/read persistem em MessageDelivery e no candidato; reconciliam o OutboundMessage', async () => {
  const lead = await criarLeadAberto();
  const cand = await criarCandidato(lead.id, { telefone: '62991110210', codigo: 'del11111' });
  await enfileirarRecrutamentoPendente();
  await processarOutbox({ incluirRecrutamento: true });
  const job = await prisma.outboundMessage.findUnique({ where: { key: `recrut:cand:${cand.id}` } });
  assert.equal(job.state, 'SENT');
  const mid = job.messageId;
  assert.ok(mid);

  await registrarStatusRecrutamento(statusPayload(mid, 'delivered'));
  assert.ok(await prisma.messageDelivery.findUnique({ where: { messageId: mid } }));
  assert.equal((await prisma.outboundMessage.findUnique({ where: { key: job.key } })).state, 'DELIVERED');
  let row = await prisma.candidatoCaptacao.findUnique({ where: { id: cand.id } });
  assert.equal(row.conviteStatus, 'DELIVERED');
  assert.ok(row.conviteEntregueEm);
  assert.equal(row.conviteLidoEm, null);

  await registrarStatusRecrutamento(statusPayload(mid, 'read'));
  row = await prisma.candidatoCaptacao.findUnique({ where: { id: cand.id } });
  assert.equal(row.conviteStatus, 'READ');
  assert.ok(row.conviteLidoEm);
});

test('convite: callback failed marca o job em REVIEW e conviteStatus FAILED', async () => {
  const lead = await criarLeadAberto();
  const cand = await criarCandidato(lead.id, { telefone: '62991110215', codigo: 'fail1111' });
  await enfileirarRecrutamentoPendente();
  await processarOutbox({ incluirRecrutamento: true });
  const job = await prisma.outboundMessage.findUnique({ where: { key: `recrut:cand:${cand.id}` } });
  await registrarStatusRecrutamento(statusPayload(job.messageId, 'failed'));
  assert.equal((await prisma.outboundMessage.findUnique({ where: { key: job.key } })).state, 'REVIEW');
  assert.equal((await prisma.candidatoCaptacao.findUnique({ where: { id: cand.id } })).conviteStatus, 'FAILED');
});

test('convite: callback delivered fora de ordem (antes do messageId salvo) é reconciliado no envio', async () => {
  // O convite retorna um id FIXO e o callback já chegou (MessageDelivery) ANTES de o envio gravar o messageId.
  global.fetch = async (url, init) => {
    const u = new URL(url);
    if (u.hostname === 'graph.facebook.com' && u.pathname.endsWith('/messages')) {
      const seg = u.pathname.split('/'); const phoneId = seg[seg.length - 2];
      const body = init && init.body ? JSON.parse(init.body) : {};
      calls.push({ phoneId, type: body.type, body });
      return new Response(JSON.stringify({ messages: [{ id: 'early-conv-1' }] }), { status: 200 });
    }
    throw new Error('Rede não permitida no teste: ' + u.hostname + u.pathname);
  };
  await prisma.messageDelivery.create({ data: { messageId: 'early-conv-1', state: 'DELIVERED' } });
  const lead = await criarLeadAberto();
  const cand = await criarCandidato(lead.id, { telefone: '62991110220', codigo: 'early111' });
  await enfileirarRecrutamentoPendente();
  await processarOutbox({ incluirRecrutamento: true });
  const job = await prisma.outboundMessage.findUnique({ where: { key: `recrut:cand:${cand.id}` } });
  assert.equal(job.state, 'DELIVERED'); // reconciliado no envio com o callback precoce
  assert.equal((await prisma.candidatoCaptacao.findUnique({ where: { id: cand.id } })).conviteStatus, 'DELIVERED');
});

test('link de cadastro: envio persistido como RECRUTAMENTO_LINK SENT, com auditoria no candidato e sem PII', async () => {
  const lead = await criarLeadAberto();
  const cand = await criarCandidato(lead.id, { telefone: '62991110230', codigo: 'link1111' });
  await processarRespostaRecrutamento('5562991110230', 'Sim');
  const link = await prisma.outboundMessage.findFirst({ where: { kind: 'RECRUTAMENTO_LINK' } });
  assert.ok(link && link.state === 'SENT' && link.messageId);
  assert.ok(link.key.startsWith('recrut:link:')); // chave limpa pela retenção de 30 dias (prefixo recrut:)
  assert.ok(!JSON.stringify(link.payload).includes('11987654321')); // nunca o telefone do cliente
  assert.notEqual(link.recipient, '62991110230'); // recipient é o id do candidato, nunca o telefone
  const row = await prisma.candidatoCaptacao.findUnique({ where: { id: cand.id } });
  assert.equal(row.linkStatus, 'SENT');
  assert.ok(row.linkEnviadoEm && row.linkMessageId);
});

test('link de cadastro: falha no envio NÃO é engolida (REVIEW + linkStatus FAILED, sem lançar)', async () => {
  global.fetch = async (url, init) => {
    const u = new URL(url);
    if (u.hostname === 'graph.facebook.com' && u.pathname.endsWith('/messages')) {
      const body = init && init.body ? JSON.parse(init.body) : {};
      calls.push({ type: body.type });
      return new Response(JSON.stringify({ error: { code: 131 } }), { status: 400 }); // recusa definitiva
    }
    throw new Error('Rede não permitida: ' + u.hostname);
  };
  const lead = await criarLeadAberto();
  const cand = await criarCandidato(lead.id, { telefone: '62991110240', codigo: 'linkf111' });
  await processarRespostaRecrutamento('5562991110240', 'Sim'); // não lança
  const link = await prisma.outboundMessage.findFirst({ where: { kind: 'RECRUTAMENTO_LINK' } });
  assert.ok(link && link.state === 'REVIEW');
  assert.equal((await prisma.candidatoCaptacao.findUnique({ where: { id: cand.id } })).linkStatus, 'FAILED');
});

test('link de cadastro: reserva ANTES do envio e é idempotente por mensagem recebida (não reenvia no reprocesso)', async () => {
  const lead = await criarLeadAberto();
  await criarCandidato(lead.id, { telefone: '62991110245', codigo: 'idem1111' });
  await processarRespostaRecrutamento('5562991110245', 'Sim', new Date(), 'wamid-abc');
  await processarRespostaRecrutamento('5562991110245', 'Sim', new Date(), 'wamid-abc'); // mesmo id → não reenvia
  assert.equal(await prisma.outboundMessage.count({ where: { kind: 'RECRUTAMENTO_LINK' } }), 1);
  assert.equal(callsRecrut().filter((c) => c.type === 'text').length, 1);
});

test('link de cadastro: callbacks delivered/read atualizam a auditoria do link no candidato', async () => {
  const lead = await criarLeadAberto();
  const cand = await criarCandidato(lead.id, { telefone: '62991110250', codigo: 'linkd111' });
  await processarRespostaRecrutamento('5562991110250', 'Sim');
  const link = await prisma.outboundMessage.findFirst({ where: { kind: 'RECRUTAMENTO_LINK' } });
  await registrarStatusRecrutamento(statusPayload(link.messageId, 'delivered'));
  let row = await prisma.candidatoCaptacao.findUnique({ where: { id: cand.id } });
  assert.equal(row.linkStatus, 'DELIVERED');
  assert.ok(row.linkEntregueEm && !row.linkLidoEm);
  await registrarStatusRecrutamento(statusPayload(link.messageId, 'read'));
  row = await prisma.candidatoCaptacao.findUnique({ where: { id: cand.id } });
  assert.equal(row.linkStatus, 'READ');
  assert.ok(row.linkLidoEm);
});

test('callback READ precoce (antes do messageId salvo) preserva a LEITURA na reconciliação', async () => {
  // MessageDelivery guarda READ; a reconciliação no envio não rebaixa para DELIVERED.
  await prisma.messageDelivery.create({ data: { messageId: 'early-read-1', state: 'READ' } });
  const lead = await criarLeadAberto();
  const cand = await criarCandidato(lead.id, { telefone: '62991110255', codigo: 'eread111', status: 'convidado', conviteMessageId: 'early-read-1', conviteStatus: 'SENT' });
  await prisma.outboundMessage.create({ data: { key: `recrut:cand:${cand.id}`, recipient: cand.id, kind: 'RECRUTAMENTO', payload: { candidatoId: cand.id }, state: 'SENT', messageId: 'early-read-1' } });
  await reconciliarRecrutamentoEntrega('early-read-1');
  const row = await prisma.candidatoCaptacao.findUnique({ where: { id: cand.id } });
  assert.equal(row.conviteStatus, 'READ'); // leitura preservada, não virou só DELIVERED
  assert.ok(row.conviteLidoEm);
  assert.equal((await prisma.outboundMessage.findUnique({ where: { key: `recrut:cand:${cand.id}` } })).state, 'DELIVERED');
});

test('callback failed TARDIO não rebaixa um convite já entregue/lido', async () => {
  const lead = await criarLeadAberto();
  const cand = await criarCandidato(lead.id, { telefone: '62991110260', codigo: 'late1111' });
  await enfileirarRecrutamentoPendente();
  await processarOutbox({ incluirRecrutamento: true });
  const job = await prisma.outboundMessage.findUnique({ where: { key: `recrut:cand:${cand.id}` } });
  await registrarStatusRecrutamento(statusPayload(job.messageId, 'read'));
  await registrarStatusRecrutamento(statusPayload(job.messageId, 'failed')); // tardio
  assert.equal((await prisma.outboundMessage.findUnique({ where: { key: job.key } })).state, 'DELIVERED'); // não rebaixou
  assert.equal((await prisma.candidatoCaptacao.findUnique({ where: { id: cand.id } })).conviteStatus, 'READ');
});

test('resposta automática NÃO consome a cota: após 1 saudação automática + 3 "Sim", saem 3 links', async () => {
  const lead = await criarLeadAberto();
  const cand = await criarCandidato(lead.id, { telefone: '62991110265', codigo: 'cota1111' });
  await enviarRecrutamento(cand.id); // registra contatadoEm (base do tempo/rajada)
  await processarRespostaRecrutamento('5562991110265', 'Obrigado por entrar em contato, em breve retornaremos.', new Date(Date.now() + 60000));
  for (let i = 0; i < 3; i++) await processarRespostaRecrutamento('5562991110265', 'Sim', new Date(Date.now() + (2 + i) * 3600000));
  assert.equal(await prisma.outboundMessage.count({ where: { kind: 'RECRUTAMENTO_LINK' } }), 3); // cota intacta (3/24h)
});

// --------------------------------------------------------------------------
// 15) Lista ao operador x estado do recrutamento (fase 22, integração com o banco)
// --------------------------------------------------------------------------
test('lista ao operador: adiado (teto/horário) aparece como "em fila"; recrutamento ligado', async () => {
  const lead = await criarLeadAberto();
  const c = await criarCandidato(lead.id, { telefone: '62991110270', codigo: 'fila1111' });
  // Convite adiado: job RECRUTAMENTO PENDING (fora da janela/teto) — recrutamento ATIVO neste suite.
  await prisma.outboundMessage.create({ data: { key: `recrut:cand:${c.id}`, recipient: c.id, kind: 'RECRUTAMENTO', payload: { candidatoId: c.id }, state: 'PENDING' } });
  const r = await montarListaOperadorAtualizada(lead.id, [c.id]);
  assert.ok(r && r.algumAutomatico && r.lista.includes('convite automático em fila'));
  assert.ok(!r.lista.includes('wa.me/55')); // não induz contato manual
});

test('lista ao operador: recrutamento DESLIGADO deixa o pendente como manual', async () => {
  process.env.CAPTACAO_RECRUTAMENTO_HABILITADO = 'false';
  const lead = await criarLeadAberto();
  const c = await criarCandidato(lead.id, { telefone: '62991110275', codigo: 'manu1111' });
  await prisma.outboundMessage.create({ data: { key: `recrut:cand:${c.id}`, recipient: c.id, kind: 'RECRUTAMENTO', payload: { candidatoId: c.id }, state: 'PENDING' } });
  const r = await montarListaOperadorAtualizada(lead.id, [c.id]);
  assert.ok(r && r.algumAutomatico === false);
  assert.ok(r.lista.includes('wa.me/55') && r.lista.includes('código manu1111'));
});

test('classificador: "Já vamos te atender" e menus com "interesse/cadastro" não passam como interesse', () => {
  assert.equal(auto.ehRespostaAutomaticaWhatsapp('Já vamos te atender!'), true);
  assert.equal(auto.ehRespostaAutomaticaWhatsapp('Obrigado pelo contato! Já vamos te atender.'), true);
  assert.equal(auto.ehRespostaAutomaticaWhatsapp('Seja bem-vindo! Digite 1 para interesse ou 2 para cadastro.'), true);
  // Interesse real segue preservado.
  assert.equal(auto.ehRespostaAutomaticaWhatsapp('Tenho interesse, pode mandar'), false);
});
