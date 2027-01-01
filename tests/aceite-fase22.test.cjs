/* eslint-disable @typescript-eslint/no-require-imports -- Harness CJS instala transpiler antes de carregar os módulos TS. */
// Testes de ACEITE da fase 22 (PR 38), escritos a partir dos cinco riscos do diagnóstico de 18/12/2026.
// Cada teste afirma o comportamento DESEJADO. Os cinco riscos estão corrigidos: todos os testes passam.
// Dados 100% fictícios, rede simulada, banco descartável local.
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
  module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true,
  } }).outputText, filename);
};

const { prisma } = require('../src/lib/db.ts');
const {
  enfileirarRecrutamentoPendente, processarRespostaRecrutamento, registrarStatusRecrutamento,
} = require('../src/lib/captacao/recrutamento.ts');
const { processarCaptacao, recuperarListaOperador, estadosConviteCandidatos } = require('../src/lib/captacao/index.ts');
const { tratarComandoCaptacao } = require('../src/lib/captacao/moderacao.ts');
const { processarOutbox } = require('../src/lib/outbox.ts');
const auto = require('../src/lib/captacao/resposta-auto.ts');

const OFICIAL = 'oficial-phone';
const RECRUT = 'recrut-phone';
const OWNER = '5562999999999';
const CLIENTE = '11987654321';

let calls, recrutModo, opModo;
let idSeq = 0; // id de mensagem da Meta simulada: nunca se repete, mesmo quando o teste zera `calls`
beforeEach(async () => {
  await prisma.outboundMessage.deleteMany();
  await prisma.messageDelivery.deleteMany();
  await prisma.leadDelivery.deleteMany();
  await prisma.candidatoCaptacao.deleteMany();
  await prisma.recrutamentoContato.deleteMany();
  await prisma.captacaoBuscaCache.deleteMany();
  await prisma.requestLimit.deleteMany();
  await prisma.lead.deleteMany();
  await prisma.extraCompra.deleteMany(); await prisma.professional.deleteMany();
  Object.assign(process.env, {
    OWNER_ALERT_WHATSAPP: OWNER, WHATSAPP_TOKEN: 'test-token', GOOGLE_PLACES_API_KEY: 'test-places-key',
    WHATSAPP_PHONE_NUMBER_ID: OFICIAL, WHATSAPP_RECRUTAMENTO_PHONE_NUMBER_ID: RECRUT,
    CAPTACAO_RECRUTAMENTO_HABILITADO: 'true', RETENCAO_PSEUDONIMO_SEGREDO: 'segredo-teste-fixo',
    CAPTACAO_RECRUTAMENTO_HORARIO: '0-24',
  });
  delete process.env.CAPTACAO_RECRUTAMENTO_MAX_DIA;
  delete process.env.OFERTA_VAGA_CIDADE_ENABLED;
  delete process.env.CAPTACAO_SOB_DEMANDA_HABILITADA;
  calls = []; recrutModo = ''; opModo = '';
  global.fetch = async (url, init) => {
    const u = new URL(url);
    if (u.hostname === 'graph.facebook.com' && u.pathname.endsWith('/messages')) {
      const seg = u.pathname.split('/');
      const phoneId = seg[seg.length - 2];
      const body = init && init.body ? JSON.parse(init.body) : {};
      calls.push({ phoneId, type: body.type, body });
      if (phoneId === RECRUT && body.type === 'template') {
        // 'timeout': resultado ambíguo (a Meta pode ter aceitado). '4xx': recusa definitiva.
        if (recrutModo === 'timeout') throw new Error('timeout');
        if (recrutModo === '4xx') return new Response(JSON.stringify({ error: { code: 131026 } }), { status: 400 });
      }
      if (phoneId === OFICIAL) {
        // Aviso ao operador: '429' = a Meta recusou por limite (não saiu, retentável); '4xx' = modelo recusado
        // e janela fechada (nem o modelo nem o texto livre saem).
        if (opModo === '429' && body.type === 'template') return new Response(JSON.stringify({ error: { code: 130429 } }), { status: 429 });
        if (opModo === '4xx') return new Response(JSON.stringify({ error: { code: 131047 } }), { status: 400 });
      }
      return new Response(JSON.stringify({ messages: [{ id: 'graph-' + (++idSeq) }] }), { status: 200 });
    }
    throw new Error('Rede não permitida no teste: ' + u.hostname + u.pathname);
  };
});
after(async () => { await prisma.$disconnect(); });

let seq = 0;
function criarPedido(over = {}) {
  return prisma.lead.create({ data: {
    servico: 'muro', territorySlug: 'goiania-go', whatsapp: CLIENTE, origem: 'calculadora',
    verifiedAt: new Date(), consentAt: new Date(), deliveryState: 'WAITING_PROFESSIONAL',
    resultado: { summary: 'Construção de muro em Goiânia: R$ 9.398–R$ 12.008 (84 m²)', areaM2: 84 },
    ...over,
  } });
}
function criarCandidato(leadId, over = {}) {
  seq++;
  return prisma.candidatoCaptacao.create({ data: {
    placeId: `pl-${seq}`, nome: `Negócio ${seq}`, telefone: `6299111${String(1000 + seq).slice(-4)}`,
    nota: 4.8, avaliacoes: 23, endereco: 'Rua X - Setor Central, Goiânia - GO', cidade: 'Goiânia', uf: 'GO',
    territorySlug: 'goiania-go', servico: 'muro', codigo: `c0d${String(1000 + seq)}ab`, status: 'sugerido', leadId,
    ...over,
  } });
}
/** Resultado do Places já em cache: a captação roda de verdade, sem chamar o Google. */
function semearCache(servico, negocios) {
  return prisma.captacaoBuscaCache.create({ data: {
    territorySlug: 'goiania-go', servico, cidade: 'Goiânia', uf: 'GO', buscadoEm: new Date(),
    resultados: negocios.map((n) => ({ placeId: n.placeId, nome: n.nome, telefone: n.telefone, celular: true, nota: 4.8, avaliacoes: 30,
      endereco: 'Rua Y - Setor Central, Goiânia - GO', mapsUri: null })),
  } });
}
const worker = async () => { const e = await enfileirarRecrutamentoPendente(); await processarOutbox({ incluirRecrutamento: true }); return e; };
const convites = () => calls.filter((c) => c.phoneId === RECRUT && c.type === 'template');
const links = () => calls.filter((c) => c.phoneId === RECRUT && c.type === 'text' && /para-pedreiros/.test(JSON.stringify(c.body)));
const textosRecrut = () => calls.filter((c) => c.phoneId === RECRUT && c.type === 'text').map((c) => c.body.text.body);
const avisosOperador = () => calls.filter((c) => c.phoneId === OFICIAL).map((c) => JSON.stringify(c.body));
const statusPayload = (id, status) => ({ entry: [{ changes: [{ value: { metadata: { phone_number_id: RECRUT }, statuses: [{ id, status }] } }] }] });
const espera = (ms) => new Promise((r) => setTimeout(r, ms));
/** Troca um método do Prisma por uma versão que falha quando `quando(args)` é verdadeiro. Devolve a função que restaura. */
function falharBanco(delegate, metodo, quando) {
  const original = delegate[metodo];
  delegate[metodo] = async (args) => { if (quando(args)) throw new Error('banco indisponível (simulado)'); return original.call(delegate, args); };
  return () => { delegate[metodo] = original; };
}
/** Convida um candidato de verdade (fila + envio) e devolve o candidato atualizado. */
async function convidar(over = {}) {
  const pedido = await criarPedido();
  const cand = await criarCandidato(pedido.id, over);
  await worker();
  assert.equal(convites().length, 1, 'pré-condição: o convite automático saiu');
  return { pedido, cand: await prisma.candidatoCaptacao.findUnique({ where: { id: cand.id } }) };
}
const DEPOIS = () => new Date(Date.now() + 10 * 60000); // resposta 10 minutos depois do convite (fora da janela de rajada)

// =====================================================================================================
// RISCO 1 — Aviso recuperado pode incluir telefone indevido ou alguém que pediu saída
// =====================================================================================================

test('R1a · aviso RECUPERADO não traz o telefone do próprio cliente quando ele também é um negócio do Places', async () => {
  // Pedido B (outro cliente) já gravou o negócio M como candidato. Depois o dono do negócio M faz o pedido A.
  const TEL_M = '62991110001';
  const pedidoB = await criarPedido({ whatsapp: '11911112222' });
  await criarCandidato(pedidoB.id, { telefone: TEL_M, nome: 'Construtora do Cliente' });
  await criarCandidato(pedidoB.id, { nome: 'Outro Negócio' });
  const pedidoA = await criarPedido({ whatsapp: TEL_M });
  // Companheira antiga do pedido A em REVIEW: o gatilho da recuperação única.
  await prisma.outboundMessage.create({ data: { key: `captacao-msg:lead:${pedidoA.id}`, recipient: OWNER, kind: 'TEXT', payload: { text: 'x' }, state: 'REVIEW' } });
  process.env.CAPTACAO_RECRUTAMENTO_HABILITADO = 'false'; // isola o aviso: sem convite automático no meio
  assert.equal((await recuperarListaOperador()).recuperadas, 1);
  await processarOutbox({ incluirRecrutamento: true });
  const enviados = avisosOperador().join('\n');
  assert.ok(enviados.includes('Outro Negócio'), 'pré-condição: o aviso recuperado saiu');
  const trecho = (enviados.match(/.{0,40}wa\.me\/5562991110001.{0,20}/) ?? [''])[0];
  assert.ok(!enviados.includes(TEL_M), `o operador recebeu o telefone do próprio cliente como candidato a contatar: «${trecho}»`);
});

test('R1b · quem pediu SAIR não reaparece no aviso ao operador num pedido de outro serviço', async () => {
  const TEL = '62991110002';
  // O negócio foi convidado num pedido de muro e respondeu SAIR no número de recrutamento.
  const pedidoMuro = await criarPedido();
  await criarCandidato(pedidoMuro.id, { placeId: 'pl-saiu', telefone: TEL, nome: 'Negócio Que Saiu' });
  await worker();
  await processarRespostaRecrutamento('55' + TEL, 'SAIR', DEPOIS(), 'wamid-sair');
  assert.equal((await prisma.recrutamentoContato.findFirst({ where: { optOut: true } }))?.optOut, true, 'pré-condição: saída registrada');
  calls.length = 0;
  // Novo pedido, outro serviço, mesma cidade: o Places devolve o mesmo negócio.
  await semearCache('reboco', [{ placeId: 'pl-saiu', nome: 'Negócio Que Saiu', telefone: TEL }, { placeId: 'pl-novo', nome: 'Negócio Novo', telefone: '62991110003' }]);
  const pedidoReboco = await criarPedido({ servico: 'reboco', whatsapp: '11933334444' });
  assert.equal((await processarCaptacao(pedidoReboco.id)).motivo, 'ok');
  await worker();
  const enviados = avisosOperador().join('\n');
  assert.ok(enviados.includes('Negócio Novo'), 'pré-condição: o aviso do pedido novo saiu');
  assert.equal(convites().filter((c) => JSON.stringify(c.body).includes(TEL)).length, 0, 'o convite automático respeita a saída');
  const trecho = (enviados.match(/.{0,30}wa\.me\/5562991110002.{0,10}/) ?? [''])[0];
  assert.ok(!enviados.includes(TEL) && !enviados.includes('Negócio Que Saiu'), `o aviso manda o operador abordar alguém que pediu SAIR: «${trecho}»`);
});

test('R1c · contato do operador trocado: o aviso pendente não vai para o número antigo', async () => {
  const pedido = await criarPedido();
  await semearCache('muro', [{ placeId: 'pl-a', nome: 'Negócio A', telefone: '62991110004' }]);
  await processarCaptacao(pedido.id);
  process.env.OWNER_ALERT_WHATSAPP = '5562988887777';
  await worker();
  assert.equal(avisosOperador().length, 0);
  assert.equal((await prisma.outboundMessage.findUnique({ where: { key: `captacao-op:lead:${pedido.id}` } })).state, 'REVIEW');
});

test('R1d · cliente retirou a autorização: o aviso pendente é descartado e nenhum convite sai', async () => {
  const pedido = await criarPedido();
  await semearCache('muro', [{ placeId: 'pl-b', nome: 'Negócio B', telefone: '62991110005' }]);
  await processarCaptacao(pedido.id);
  await prisma.lead.update({ where: { id: pedido.id }, data: { consentAt: null, deliveryState: 'REVOKED' } });
  await worker();
  assert.equal(calls.length, 0);
  assert.equal(await prisma.outboundMessage.count({ where: { key: `captacao-op:lead:${pedido.id}` } }), 0);
});

// =====================================================================================================
// RISCO 2 — Abordagem manual e automática em duplicidade
// =====================================================================================================

test('R2a · falha na fila do convite e nova tentativa: o mesmo candidato não recebe pedido de abordagem manual E convite automático', async () => {
  const TEL = '62991110010';
  const pedido = await criarPedido();
  await semearCache('muro', [{ placeId: 'pl-fila', nome: 'Negócio da Fila', telefone: TEL }]);
  await processarCaptacao(pedido.id);
  // Execução 1 do worker: o banco falha só ao enfileirar o convite.
  const restaurar = falharBanco(prisma.outboundMessage, 'createMany', (a) => [].concat(a?.data ?? []).some((d) => d.kind === 'RECRUTAMENTO'));
  try { await worker(); } finally { restaurar(); }
  const manual = avisosOperador().some((t) => t.includes('wa.me/55' + TEL));
  // Execução 2 (um minuto depois): a fila volta a funcionar.
  await worker();
  const automatico = convites().some((c) => JSON.stringify(c.body).includes(TEL));
  assert.ok(!(manual && automatico), 'o operador foi mandado abordar à mão e, na execução seguinte, o convite automático saiu para o mesmo candidato');
});

test('R2b · convite com resultado ambíguo (timeout): o aviso não manda abordar à mão sem ressalva', async () => {
  const TEL = '62991110011';
  const pedido = await criarPedido();
  await semearCache('muro', [{ placeId: 'pl-amb', nome: 'Negócio Ambíguo', telefone: TEL }]);
  await processarCaptacao(pedido.id);
  recrutModo = 'timeout';
  await worker();
  assert.equal(convites().length, 1, 'pré-condição: houve uma tentativa de convite');
  const aviso = avisosOperador().join('\n');
  assert.ok(aviso.includes('Negócio Ambíguo'), 'pré-condição: o aviso saiu');
  assert.ok(!aviso.includes('wa.me/55' + TEL), 'o convite pode ter sido entregue, e o aviso manda abordar o mesmo candidato à mão');
});

test('R2c · caminho normal: convite enviado → aviso diz "automático" e não traz link de abordagem', async () => {
  const TEL = '62991110012';
  const pedido = await criarPedido();
  await semearCache('muro', [{ placeId: 'pl-ok', nome: 'Negócio Normal', telefone: TEL }]);
  await processarCaptacao(pedido.id);
  await worker();
  assert.equal(convites().length, 1);
  const aviso = avisosOperador().join('\n');
  assert.ok(aviso.includes('Negócio Normal') && !aviso.includes('wa.me/55' + TEL));
  await worker(); await worker();
  assert.equal(convites().length, 1, 'uma tentativa só, mesmo com o worker rodando de novo');
});

test('R2 · aviso enviado com o recrutamento DESLIGADO: ligar o recrutamento depois não convida quem já foi apresentado à mão', async () => {
  const TEL = '62991110013';
  const pedido = await criarPedido();
  await semearCache('muro', [{ placeId: 'pl-desl', nome: 'Negócio Manual', telefone: TEL }]);
  await processarCaptacao(pedido.id);
  process.env.CAPTACAO_RECRUTAMENTO_HABILITADO = 'false';
  await worker();
  assert.ok(avisosOperador().some((t) => t.includes('wa.me/55' + TEL)), 'pré-condição: aviso manual enviado');
  process.env.CAPTACAO_RECRUTAMENTO_HABILITADO = 'true';
  await worker(); await worker();
  assert.equal(convites().length, 0);
  assert.equal(await prisma.outboundMessage.count({ where: { kind: 'RECRUTAMENTO' } }), 0, 'nem entra na fila');
});

test('R2 · aviso que a Meta recusou por limite NÃO trava ninguém: o convite automático sai e o aviso seguinte reflete', async () => {
  const TEL = '62991110014';
  const pedido = await criarPedido();
  await semearCache('muro', [{ placeId: 'pl-429', nome: 'Negócio 429', telefone: TEL }]);
  await processarCaptacao(pedido.id);
  // Execução 1: a fila do convite falha e, além disso, a Meta recusa o aviso por limite (o operador não viu nada).
  const restaurar = falharBanco(prisma.outboundMessage, 'createMany', (a) => [].concat(a?.data ?? []).some((d) => d.kind === 'RECRUTAMENTO'));
  opModo = '429';
  try { await worker(); } finally { restaurar(); }
  opModo = '';
  assert.ok(avisosOperador().some((t) => t.includes('wa.me/55' + TEL)), 'pré-condição: o aviso recusado era de abordagem manual');
  calls.length = 0; // a tentativa recusada não chegou ao operador: não conta como aviso recebido
  assert.equal((await prisma.outboundMessage.findUnique({ where: { key: `captacao-op:lead:${pedido.id}` } })).state, 'PENDING');
  await worker();
  assert.equal(convites().length, 1, 'ninguém foi apresentado à mão, então o automático segue');
  await prisma.outboundMessage.update({ where: { key: `captacao-op:lead:${pedido.id}` }, data: { nextAttemptAt: new Date(0) } });
  await worker();
  const aviso = avisosOperador().filter((t) => t.includes('Negócio 429')).join('\n');
  assert.ok(aviso && !aviso.includes('wa.me/55' + TEL), 'o aviso que finalmente sai já mostra o convite automático');
});

test('R2 · modelo do aviso rejeitado e janela fechada: o operador não viu a lista, então a trava é solta', async () => {
  const TEL = '62991110015';
  const pedido = await criarPedido();
  await semearCache('muro', [{ placeId: 'pl-rej', nome: 'Negócio Rejeitado', telefone: TEL }]);
  await processarCaptacao(pedido.id);
  const restaurar = falharBanco(prisma.outboundMessage, 'createMany', (a) => [].concat(a?.data ?? []).some((d) => d.kind === 'RECRUTAMENTO'));
  opModo = '4xx';
  try { await worker(); } finally { restaurar(); }
  assert.equal((await prisma.outboundMessage.findUnique({ where: { key: `captacao-op:lead:${pedido.id}` } })).state, 'REVIEW');
  await worker();
  assert.equal(convites().length, 1, 'um modelo rejeitado na Meta não pode deixar todo candidato sem convite automático');
});

test('R2b · convite incerto aparece no aviso como "entrega não confirmada", no grupo automático', async () => {
  const pedido = await criarPedido();
  await semearCache('muro', [{ placeId: 'pl-inc', nome: 'Negócio Incerto', telefone: '62991110016' }, { placeId: 'pl-inc2', nome: 'Negócio Certo', telefone: '62991110017' }]);
  await processarCaptacao(pedido.id);
  recrutModo = 'timeout';
  await enfileirarRecrutamentoPendente();
  await processarOutbox({ incluirRecrutamento: true });
  const aviso = avisosOperador().join('\n');
  assert.match(aviso, /entrega não confirmada/);
  assert.ok(!aviso.includes('wa.me/'), 'nenhum dos dois vira abordagem manual');
  assert.equal((await estadosConviteCandidatos((await prisma.candidatoCaptacao.findMany()).map((c) => c.id))).size, 2);
});

// =====================================================================================================
// RISCO 3 — Saudação ou recusa interpretada como interesse
// =====================================================================================================

for (const texto of ['Não tenho interesse', 'Não, obrigado', 'Não estou interessado', 'Agora não', 'Não']) {
  test(`R3 · recusa "${texto}" (10 min depois do convite): sem link, sem mensagem, sem cota; vira "recusou"`, async () => {
    const { cand } = await convidar();
    await processarRespostaRecrutamento('55' + cand.telefone, texto, DEPOIS(), 'wamid-' + seq);
    const depois = await prisma.candidatoCaptacao.findUnique({ where: { id: cand.id } });
    assert.equal(links().length, 0, 'o link de cadastro foi enviado sem manifestação positiva');
    assert.equal(textosRecrut().length, 0, 'quem recusou não recebe outra mensagem');
    assert.equal(depois.status, 'recusou');
    assert.equal(depois.conviteToken, null);
    assert.equal(await prisma.requestLimit.count(), 0, 'a cota de respostas foi consumida');
  });
}

for (const texto of ['Não quero receber isso', 'Pare de me mandar mensagem', 'Não me mande mais nada', 'me tira dessa lista']) {
  test(`R3 · pedido de saída em linguagem natural "${texto}": vale como SAIR, sem link`, async () => {
    const { cand } = await convidar();
    await processarRespostaRecrutamento('55' + cand.telefone, texto, DEPOIS(), 'wamid-' + seq);
    assert.equal(links().length, 0);
    assert.equal((await prisma.candidatoCaptacao.findUnique({ where: { id: cand.id } })).status, 'saiu');
    assert.equal((await prisma.recrutamentoContato.findFirst({ where: { optOut: true } }))?.optOut, true, 'saída durável registrada');
    assert.deepEqual(textosRecrut().map((t) => /não vai mais receber/.test(t)), [true], 'só a confirmação da saída');
    await processarRespostaRecrutamento('55' + cand.telefone, 'Sim', DEPOIS(), 'wamid-depois-' + seq);
    assert.equal(links().length, 0, 'depois da saída, nem o "Sim" recebe resposta');
  });
}

for (const texto of ['Oi, bom dia', 'Quem é?', 'Não atendo esse serviço']) {
  test(`R3 · resposta neutra "${texto}": sem link, não vira interessado, um esclarecimento, cota do link intacta`, async () => {
    const { cand } = await convidar();
    const t = DEPOIS();
    await processarRespostaRecrutamento('55' + cand.telefone, texto, t, 'wamid-n1-' + seq);
    await processarRespostaRecrutamento('55' + cand.telefone, texto, new Date(t.getTime() + 60000), 'wamid-n2-' + seq);
    assert.equal(links().length, 0, 'o link de cadastro foi enviado sem manifestação positiva');
    assert.equal((await prisma.candidatoCaptacao.findUnique({ where: { id: cand.id } })).status, 'convidado', 'o status não muda');
    assert.equal(textosRecrut().length, 1, 'um esclarecimento por telefone a cada 24 h');
    assert.match(textosRecrut()[0], /responda SIM/);
    assert.doesNotMatch(textosRecrut()[0], /para-pedreiros/);
    // A cota do link (3 por 24 h) não foi tocada: três "Sim" em mensagens distintas ainda geram três links.
    for (let i = 0; i < 3; i++) await processarRespostaRecrutamento('55' + cand.telefone, 'Sim', new Date(t.getTime() + 120000 + i * 60000), `wamid-sim-${seq}-${i}`);
    assert.equal(links().length, 3);
  });
}

test('R3 · classificador: recusa, saída, interesse e neutra (frases soltas)', () => {
  const c = (t) => auto.classificarResposta(t, {});
  for (const t of ['Sim', 'Quero', 'Como funciona?', 'Pode mandar', 'Tenho interesse', 'Opa, quero sim', 'Manda o link', 'ok', 'Pode ser', 'tenho interesse sim, mas agora não posso', 'Não conheço, como funciona?']) assert.equal(c(t), 'interesse', t);
  for (const t of ['Não tenho interesse', 'nao quero', 'Não, muito obrigado', 'sem interesse', 'não me interessa', 'Por enquanto não', 'Número errado', 'Não vou querer']) assert.notEqual(c(t), 'interesse', t);
  for (const t of ['Não tenho interesse', 'nao quero', 'Não, muito obrigado', 'sem interesse', 'não me interessa', 'Por enquanto não', 'Número errado']) assert.equal(c(t), 'recusa', t);
  for (const t of ['não quero mais receber mensagens', 'para de mandar isso', 'Não me chame mais', 'vou bloquear']) assert.equal(c(t), 'saida', t);
  for (const t of ['Oi', 'Bom dia', 'Quem fala?', 'De onde é?', 'Não faço muro', 'Opa']) assert.equal(c(t), 'neutra', t);
  for (const t of ['Obrigado por entrar em contato. No momento não podemos atender.', 'Digite 1 para orçamento']) assert.equal(c(t), 'automatica', t);
  assert.equal(auto.classificarResposta('Tudo certo por aí?', { segundosDesdeConvite: 5 }), 'automatica', 'quase imediata continua sendo tratada como automática');
  assert.equal(auto.classificarResposta('Não tenho interesse', { segundosDesdeConvite: 5 }), 'recusa', 'recusa rápida continua sendo recusa');
});

test('R3 · sequência saudação → recusa: nenhuma das duas dispara o link', async () => {
  const { cand } = await convidar();
  const t = DEPOIS();
  await processarRespostaRecrutamento('55' + cand.telefone, 'Oi', t, 'wamid-s1');
  await processarRespostaRecrutamento('55' + cand.telefone, 'não tenho interesse, obrigado', new Date(t.getTime() + 30000), 'wamid-s2');
  assert.equal(links().length, 0);
  assert.equal((await prisma.candidatoCaptacao.findUnique({ where: { id: cand.id } })).status, 'recusou');
  assert.equal(textosRecrut().length, 1, 'só o esclarecimento à saudação; a recusa não recebe mensagem');
});

test('R3 · quem recusou no número de recrutamento não aparece mais na lista do operador', async () => {
  const TEL = '62991110020';
  const pedido = await criarPedido();
  await semearCache('muro', [{ placeId: 'pl-rec', nome: 'Negócio Que Recusou', telefone: TEL }, { placeId: 'pl-fica', nome: 'Negócio Que Fica', telefone: '62991110021' }]);
  await processarCaptacao(pedido.id);
  await enfileirarRecrutamentoPendente();
  await processarOutbox({ incluirRecrutamento: true });
  await processarRespostaRecrutamento('55' + TEL, 'Não tenho interesse', DEPOIS(), 'wamid-rec');
  calls.length = 0;
  await semearCache('reboco', [{ placeId: 'pl-rec', nome: 'Negócio Que Recusou', telefone: TEL }, { placeId: 'pl-outro', nome: 'Negócio Outro', telefone: '62991110022' }]);
  const pedido2 = await criarPedido({ servico: 'reboco', whatsapp: '11955556666' });
  await processarCaptacao(pedido2.id);
  await worker();
  const aviso = avisosOperador().join('\n');
  assert.ok(aviso.includes('Negócio Outro'));
  assert.ok(!aviso.includes(TEL) && !aviso.includes('Negócio Que Recusou'));
});

test('R3 · controle: "Sim" continua recebendo o link e virando interessado', async () => {
  const { cand } = await convidar();
  await processarRespostaRecrutamento('55' + cand.telefone, 'Sim', DEPOIS(), 'wamid-sim');
  assert.equal(links().length, 1);
  assert.equal((await prisma.candidatoCaptacao.findUnique({ where: { id: cand.id } })).status, 'interessado');
});

// =====================================================================================================
// RISCO 4 — Erro de persistência confundido com sucesso
// =====================================================================================================

test('R4a · banco falha ANTES do envio do link: ou a falha aparece (erro/revisão) ou o candidato não fica como atendido', async () => {
  const { cand } = await convidar();
  const restaurar = falharBanco(prisma.outboundMessage, 'createMany', (a) => [].concat(a?.data ?? []).some((d) => d.kind === 'RECRUTAMENTO_LINK'));
  let lancou = false;
  try { await processarRespostaRecrutamento('55' + cand.telefone, 'Sim', DEPOIS(), 'wamid-r4a'); } catch { lancou = true; } finally { restaurar(); }
  assert.equal(links().length, 0, 'pré-condição: o link não saiu');
  const registro = await prisma.outboundMessage.count({ where: { kind: 'RECRUTAMENTO_LINK' } });
  const estado = (await estadosConviteCandidatos([cand.id])).get(cand.id);
  const depois = await prisma.candidatoCaptacao.findUnique({ where: { id: cand.id } });
  assert.ok(lancou || registro > 0 || depois.status !== 'interessado',
    `o link não saiu, nada foi registrado para revisão, o webhook terminou sem erro, e o candidato ficou "${depois.status}" (aviso ao operador: "${estado}")`);
  assert.equal(lancou, true, 'a falha do banco propaga: o webhook devolve 503 e a Meta reentrega');
  assert.equal(await prisma.requestLimit.count(), 0, 'a tentativa que falhou não consome a cota');
  // Reentrega da MESMA mensagem, com o banco de volta: o link sai, uma vez.
  await processarRespostaRecrutamento('55' + cand.telefone, 'Sim', DEPOIS(), 'wamid-r4a');
  await processarRespostaRecrutamento('55' + cand.telefone, 'Sim', DEPOIS(), 'wamid-r4a');
  assert.equal(links().length, 1);
});

test('R4b · banco falha DEPOIS de a Meta aceitar o link: reprocessar a mesma mensagem não envia de novo', async () => {
  const { cand } = await convidar();
  const restaurar = falharBanco(prisma.outboundMessage, 'update', (a) => String(a?.where?.key ?? '').startsWith('recrut:link:') && a?.data?.state === 'SENT');
  try { await processarRespostaRecrutamento('55' + cand.telefone, 'Sim', DEPOIS(), 'wamid-r4b'); } finally { restaurar(); }
  assert.equal(links().length, 1);
  await processarRespostaRecrutamento('55' + cand.telefone, 'Sim', DEPOIS(), 'wamid-r4b');
  assert.equal(links().length, 1, 'o link foi enviado duas vezes para a mesma mensagem');
});

test('R4c · Meta RECUSA o convite: o operador consegue marcar CONTATADO depois de abordar à mão', async () => {
  const pedido = await criarPedido();
  const cand = await criarCandidato(pedido.id);
  recrutModo = '4xx';
  await worker();
  assert.equal((await prisma.outboundMessage.findUnique({ where: { key: `recrut:cand:${cand.id}` } })).state, 'REVIEW', 'pré-condição: convite recusado');
  assert.equal((await estadosConviteCandidatos([cand.id])).get(cand.id), 'nenhum', 'pré-condição: o aviso trata como abordagem manual');
  const respostas = [];
  await tratarComandoCaptacao(OWNER, `CONTATADO ${cand.codigo}`, async (_para, texto) => { respostas.push(texto); });
  const depois = await prisma.candidatoCaptacao.findUnique({ where: { id: cand.id } });
  assert.equal(depois.status, 'contatado', `o candidato ficou "${depois.status}" apesar de o convite ter falhado; resposta ao operador: ${respostas[0] ?? '(nenhuma)'}`);
  await worker();
  assert.equal(convites().length, 1, 'continua sendo uma tentativa automática só: o convite recusado não é repetido');
});

test('R4c · Meta RECUSA o convite: o candidato volta a "sugerido" (não fica como convidado) e sem credencial de convite', async () => {
  const pedido = await criarPedido();
  const cand = await criarCandidato(pedido.id);
  recrutModo = '4xx';
  await worker();
  const depois = await prisma.candidatoCaptacao.findUnique({ where: { id: cand.id } });
  assert.equal(depois.status, 'sugerido');
  assert.equal(depois.conviteToken, null);
  assert.equal(depois.conviteStatus, 'FAILED');
});

test('R4c · convite com resultado incerto (timeout): fica "convidado", mas o CONTATADO do operador é aceito', async () => {
  const pedido = await criarPedido();
  const cand = await criarCandidato(pedido.id);
  recrutModo = 'timeout';
  await worker();
  assert.equal((await prisma.candidatoCaptacao.findUnique({ where: { id: cand.id } })).status, 'convidado', 'a Meta pode ter aceitado: não desfaz');
  await tratarComandoCaptacao(OWNER, `CONTATADO ${cand.codigo}`, async () => {});
  assert.equal((await prisma.candidatoCaptacao.findUnique({ where: { id: cand.id } })).status, 'contatado');
});

test('R4c · convite que saiu normalmente continua fora do alcance do CONTATADO', async () => {
  const { cand } = await convidar();
  const respostas = [];
  await tratarComandoCaptacao(OWNER, `CONTATADO ${cand.codigo}`, async (_p, t) => { respostas.push(t); });
  assert.equal((await prisma.candidatoCaptacao.findUnique({ where: { id: cand.id } })).status, 'convidado');
  assert.match(respostas[0], /não foi alterado/);
});

test('R4d · banco falha ANTES do envio do convite: nada é enviado e o aviso trata como abordagem manual', async () => {
  const pedido = await criarPedido();
  const cand = await criarCandidato(pedido.id);
  const restaurar = falharBanco(prisma.candidatoCaptacao, 'updateMany', (a) => a?.data?.status === 'convidado');
  try { await worker(); } finally { restaurar(); }
  assert.equal(convites().length, 0);
  assert.equal((await estadosConviteCandidatos([cand.id])).get(cand.id), 'nenhum');
  await worker();
  assert.equal(convites().length, 0, 'não repete o envio');
});

// =====================================================================================================
// RISCO 5 — Recibos fora de ordem
// =====================================================================================================

async function conviteEnviado() {
  const { cand } = await convidar();
  assert.ok(cand.conviteMessageId);
  return cand;
}

test('R5a · recibo de leitura REPETIDO não muda o horário da leitura já confirmada', async () => {
  const cand = await conviteEnviado();
  await registrarStatusRecrutamento(statusPayload(cand.conviteMessageId, 'read'));
  const primeira = (await prisma.candidatoCaptacao.findUnique({ where: { id: cand.id } })).conviteLidoEm;
  await espera(60);
  await registrarStatusRecrutamento(statusPayload(cand.conviteMessageId, 'read'));
  const segunda = (await prisma.candidatoCaptacao.findUnique({ where: { id: cand.id } })).conviteLidoEm;
  assert.equal(segunda.getTime(), primeira.getTime());
});

test('R5b · leitura depois da entrega não sobrescreve o horário da entrega', async () => {
  const cand = await conviteEnviado();
  await registrarStatusRecrutamento(statusPayload(cand.conviteMessageId, 'delivered'));
  const entrega = (await prisma.candidatoCaptacao.findUnique({ where: { id: cand.id } })).conviteEntregueEm;
  await espera(60);
  await registrarStatusRecrutamento(statusPayload(cand.conviteMessageId, 'read'));
  const depois = await prisma.candidatoCaptacao.findUnique({ where: { id: cand.id } });
  assert.equal(depois.conviteStatus, 'READ');
  assert.equal(depois.conviteEntregueEm.getTime(), entrega.getTime());
});

test('R5c · "falhou" e depois "entregue": a fila e o candidato ficam no mesmo estado', async () => {
  const cand = await conviteEnviado();
  await registrarStatusRecrutamento(statusPayload(cand.conviteMessageId, 'failed'));
  await registrarStatusRecrutamento(statusPayload(cand.conviteMessageId, 'delivered'));
  const job = await prisma.outboundMessage.findUnique({ where: { key: `recrut:cand:${cand.id}` } });
  const depois = await prisma.candidatoCaptacao.findUnique({ where: { id: cand.id } });
  const recibo = await prisma.messageDelivery.findUnique({ where: { messageId: cand.conviteMessageId } });
  const entregue = (s) => s === 'DELIVERED' || s === 'READ';
  assert.equal(entregue(job.state), entregue(depois.conviteStatus), `fila=${job.state}, candidato=${depois.conviteStatus}, recibo=${recibo.state}`);
});

test('R5d · leitura e depois entrega (fora de ordem): continua como lido', async () => {
  const cand = await conviteEnviado();
  await registrarStatusRecrutamento(statusPayload(cand.conviteMessageId, 'read'));
  await registrarStatusRecrutamento(statusPayload(cand.conviteMessageId, 'delivered'));
  await registrarStatusRecrutamento(statusPayload(cand.conviteMessageId, 'delivered'));
  assert.equal((await prisma.candidatoCaptacao.findUnique({ where: { id: cand.id } })).conviteStatus, 'READ');
  assert.equal((await prisma.messageDelivery.findUnique({ where: { messageId: cand.conviteMessageId } })).state, 'READ');
});

test('R5e · entrega e leitura SIMULTÂNEAS, antes de o id da mensagem ser gravado: a leitura nunca se perde', async () => {
  let perdidas = 0;
  const RODADAS = 40;
  for (let i = 0; i < RODADAS; i++) {
    const id = `wamid-precoce-${i}`;
    await Promise.all([registrarStatusRecrutamento(statusPayload(id, 'delivered')), registrarStatusRecrutamento(statusPayload(id, 'read'))]);
    const recibo = await prisma.messageDelivery.findUnique({ where: { messageId: id } });
    if (recibo?.state !== 'READ') perdidas++;
  }
  assert.equal(perdidas, 0, `a leitura se perdeu em ${perdidas} de ${RODADAS} rodadas`);
});

test('R5 · "falhou" tardio não derruba um convite já entregue (fila e candidato seguem entregues)', async () => {
  const cand = await conviteEnviado();
  await registrarStatusRecrutamento(statusPayload(cand.conviteMessageId, 'delivered'));
  await registrarStatusRecrutamento(statusPayload(cand.conviteMessageId, 'failed'));
  assert.equal((await prisma.outboundMessage.findUnique({ where: { key: `recrut:cand:${cand.id}` } })).state, 'DELIVERED');
  assert.equal((await prisma.candidatoCaptacao.findUnique({ where: { id: cand.id } })).conviteStatus, 'DELIVERED');
  assert.equal((await prisma.messageDelivery.findUnique({ where: { messageId: cand.conviteMessageId } })).state, 'DELIVERED');
});

test('R5 · recibos do LINK de cadastro: leitura repetida e leitura depois da entrega preservam os horários', async () => {
  const { cand } = await convidar();
  await processarRespostaRecrutamento('55' + cand.telefone, 'Sim', DEPOIS(), 'wamid-r5-link');
  const linkId = (await prisma.candidatoCaptacao.findUnique({ where: { id: cand.id } })).linkMessageId;
  assert.ok(linkId);
  await registrarStatusRecrutamento(statusPayload(linkId, 'delivered'));
  await espera(40);
  await registrarStatusRecrutamento(statusPayload(linkId, 'read'));
  const a = await prisma.candidatoCaptacao.findUnique({ where: { id: cand.id } });
  await espera(40);
  await registrarStatusRecrutamento(statusPayload(linkId, 'read'));
  const b = await prisma.candidatoCaptacao.findUnique({ where: { id: cand.id } });
  assert.equal(b.linkStatus, 'READ');
  assert.ok(a.linkEntregueEm < a.linkLidoEm, 'entrega antes da leitura');
  assert.equal(b.linkEntregueEm.getTime(), a.linkEntregueEm.getTime());
  assert.equal(b.linkLidoEm.getTime(), a.linkLidoEm.getTime());
});

test('R5 · leitura e entrega SIMULTÂNEAS com o convite já gravado: o candidato termina como lido', async () => {
  for (let i = 0; i < 10; i++) {
    const cand = await conviteEnviado();
    await Promise.all([registrarStatusRecrutamento(statusPayload(cand.conviteMessageId, 'delivered')), registrarStatusRecrutamento(statusPayload(cand.conviteMessageId, 'read'))]);
    const d = await prisma.candidatoCaptacao.findUnique({ where: { id: cand.id } });
    assert.equal(d.conviteStatus, 'READ', `rodada ${i}`);
    assert.ok(d.conviteEntregueEm && d.conviteLidoEm);
    calls.length = 0;
  }
});
