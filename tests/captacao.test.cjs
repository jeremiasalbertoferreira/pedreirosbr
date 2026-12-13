/* eslint-disable @typescript-eslint/no-require-imports -- Harness CJS instala transpiler antes de carregar os módulos TS. */
const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const { execFileSync } = require('node:child_process');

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
const places = require('../src/lib/captacao/places.ts');
const convite = require('../src/lib/captacao/convite.ts');
const { processarCaptacao, dadosConviteDoLead, marcarCandidatoCadastrado } = require('../src/lib/captacao/index.ts');
const { lerComandoCaptacao, tratarComandoCaptacao } = require('../src/lib/captacao/moderacao.ts');
const { processarOutbox } = require('../src/lib/outbox.ts');

const OWNER = '5562999999999'; // número do operador (OWNER_ALERT_WHATSAPP)
const OWNER_NAC = '62999999999'; // forma canônica nacional (como o recipient é gravado)
const FIXTURE = JSON.parse(fs.readFileSync(path.resolve(__dirname, 'fixtures/places-goiania.json'), 'utf8'));

let calls; // chamadas de rede capturadas
let placesMode; // '', '500', '429', 'timeout', 'empty'
beforeEach(async () => {
  await prisma.candidatoCaptacao.deleteMany();
  await prisma.captacaoBuscaCache.deleteMany();
  await prisma.outboundMessage.deleteMany();
  await prisma.messageDelivery.deleteMany();
  await prisma.leadDelivery.deleteMany();
  await prisma.lead.deleteMany();
  await prisma.professional.deleteMany();
  await prisma.territory.deleteMany();
  await prisma.contatoWhatsapp.deleteMany();

  Object.assign(process.env, {
    OWNER_ALERT_WHATSAPP: OWNER, GOOGLE_PLACES_API_KEY: 'test-places-key',
    WHATSAPP_TOKEN: 'test-token', WHATSAPP_PHONE_NUMBER_ID: 'test-phone',
  });
  delete process.env.CAPTACAO_SOB_DEMANDA_HABILITADA;
  delete process.env.CAPTACAO_CACHE_DIAS;
  delete process.env.CAPTACAO_MODELO_COBRANCA;
  delete process.env.OFERTA_VAGA_CIDADE_ENABLED;
  delete process.env.ASAAS_BILLING_ENABLED;
  calls = []; placesMode = '';

  global.fetch = async (url, init) => {
    const u = new URL(url);
    calls.push({ host: u.hostname, path: u.pathname, body: init && init.body ? JSON.parse(init.body) : null, headers: init && init.headers });
    if (u.hostname === 'places.googleapis.com') {
      // A chave NUNCA deve aparecer senão no header dedicado; nunca na URL nem no corpo.
      assert.equal(u.search, '');
      if (placesMode === '500') return new Response('{}', { status: 500 });
      if (placesMode === '429') return new Response(JSON.stringify({ error: { code: 429 } }), { status: 429 });
      if (placesMode === 'timeout') throw new Error('timeout da busca');
      if (placesMode === 'empty') return new Response(JSON.stringify({ places: [] }), { status: 200 });
      return new Response(JSON.stringify(FIXTURE), { status: 200 });
    }
    if (u.hostname === 'graph.facebook.com' && u.pathname.endsWith('/messages')) {
      return new Response(JSON.stringify({ messages: [{ id: 'graph-' + calls.length }] }), { status: 200 });
    }
    throw new Error('Rede não permitida no teste: ' + u.hostname + u.pathname);
  };
});
after(async () => { await prisma.$disconnect(); });

async function criarCidade() {
  await prisma.territory.create({ data: { slug: 'goiania-go', nome: 'Goiânia', tipo: 'cidade', uf: 'GO' } });
}
async function criarPedido(extra = {}) {
  return prisma.lead.create({ data: {
    servico: 'muro', territorySlug: 'goiania-go', whatsapp: '11987654321', origem: 'calculadora',
    verifiedAt: new Date(), consentAt: new Date(), deliveryState: 'WAITING_PROFESSIONAL',
    resultado: { summary: 'Construção de muro em Goiânia: R$ 9.398–R$ 12.008 (84 m²)', areaM2: 84, valorMaxCentavos: 1200800 },
    ...extra,
  } });
}

// --------------------------------------------------------------------------
// 1) Parsing do Places e ranking
// --------------------------------------------------------------------------
test('parsePlaces descarta fechado e sem telefone, deduplica e lê os campos', () => {
  const r = places.parsePlaces(FIXTURE);
  const ids = r.map((c) => c.placeId);
  assert.ok(!ids.includes('place-fechada')); // CLOSED_PERMANENTLY fora
  assert.ok(!ids.includes('place-semtel')); // sem telefone fora
  assert.equal(r.length, 5);
  const silva = r.find((c) => c.placeId === 'place-silva');
  assert.equal(silva.nome, 'Construções Silva');
  assert.equal(silva.telefone, '62991415939');
  assert.equal(silva.celular, true);
  assert.equal(silva.nota, 4.8);
  assert.equal(silva.avaliacoes, 213);
});

test('parsePlaces deduplica place_id repetido mantendo o primeiro', () => {
  const dup = { places: [
    { id: 'p1', displayName: { text: 'A' }, nationalPhoneNumber: '(62) 99141-5939', businessStatus: 'OPERATIONAL' },
    { id: 'p1', displayName: { text: 'A bis' }, nationalPhoneNumber: '(62) 98888-7777', businessStatus: 'OPERATIONAL' },
    { id: 'p2', displayName: { text: 'B' }, nationalPhoneNumber: '(62) 99141-5939', businessStatus: 'OPERATIONAL' }, // telefone repetido
  ] };
  const r = places.parsePlaces(dup);
  assert.equal(r.length, 1);
  assert.equal(r[0].placeId, 'p1');
  assert.equal(r[0].nome, 'A');
});

test('ranking: nota manda, depois volume; celular na frente do fixo no empate', () => {
  const base = (over) => ({ placeId: over.placeId, nome: 'x', telefone: over.telefone, celular: over.celular, nota: over.nota, avaliacoes: over.avaliacoes, endereco: null, mapsUri: null });
  const porNota = places.rankear([
    base({ placeId: 'a', telefone: '62900000001', celular: true, nota: 4.2, avaliacoes: 999 }),
    base({ placeId: 'b', telefone: '62900000002', celular: true, nota: 4.9, avaliacoes: 3 }),
  ]);
  assert.equal(porNota[0].placeId, 'b'); // nota 4.9 > 4.2 apesar do volume

  const porVolume = places.rankear([
    base({ placeId: 'a', telefone: '62900000001', celular: true, nota: 4.5, avaliacoes: 10 }),
    base({ placeId: 'b', telefone: '62900000002', celular: true, nota: 4.5, avaliacoes: 500 }),
  ]);
  assert.equal(porVolume[0].placeId, 'b'); // mesma nota → mais avaliações

  const celularVsFixo = places.rankear([
    base({ placeId: 'fix', telefone: '6232501234', celular: false, nota: 4.5, avaliacoes: 100 }),
    base({ placeId: 'cel', telefone: '62900000002', celular: true, nota: 4.5, avaliacoes: 100 }),
  ]);
  assert.equal(celularVsFixo[0].placeId, 'cel'); // empate → celular primeiro
});

test('ranking entrega no máximo 5', () => {
  const muitos = Array.from({ length: 9 }, (_, i) => ({ placeId: 'p' + i, nome: 'x', telefone: '629000000' + (10 + i), celular: true, nota: 4.5, avaliacoes: i, endereco: null, mapsUri: null }));
  assert.equal(places.rankear(muitos).length, 5);
});

// --------------------------------------------------------------------------
// 2) Normalização de telefone e codificação do link wa.me
// --------------------------------------------------------------------------
test('normalização de telefone BR (celular, fixo, DDI, inválido)', () => {
  assert.deepEqual(places.normalizarTelefoneBR('(62) 99141-5939'), { telefone: '62991415939', celular: true });
  assert.deepEqual(places.normalizarTelefoneBR('+55 62 99141-5939'), { telefone: '62991415939', celular: true });
  assert.deepEqual(places.normalizarTelefoneBR('(62) 3250-1234'), { telefone: '6232501234', celular: false });
  assert.equal(places.normalizarTelefoneBR('123'), null);
  assert.equal(places.normalizarTelefoneBR(''), null);
  assert.equal(places.normalizarTelefoneBR(undefined), null);
});

test('link wa.me codifica acentos, R$, m² e parênteses', () => {
  const texto = convite.textoConvite({ servico: 'construção de muro', cidade: 'Goiânia', uf: 'GO', tamanho: '84 m²', faixaMinCentavos: 939800, faixaMaxCentavos: 1200800 });
  const link = convite.linkWaMe('62991415939', texto);
  assert.ok(link.startsWith('https://wa.me/5562991415939?text='));
  // Codificado: nada de espaço cru, R$ vira %24, m² codificado, cifrão e acento escapados.
  const qs = link.split('?text=')[1];
  assert.ok(!/ /.test(qs));
  assert.ok(qs.includes('%24')); // R$
  assert.ok(qs.includes('m%C2%B2')); // m²
  // E decodifica de volta ao texto original (links válidos).
  assert.equal(decodeURIComponent(qs), texto);
  assert.ok(texto.includes('R$ 9.398'));
  assert.ok(texto.includes('R$ 12.008'));
});

test('convite não promete exclusividade/quantidade e omite partes ausentes', () => {
  const semPorte = convite.textoConvite({ servico: 'reboco', cidade: 'Goiânia', uf: 'GO' });
  assert.ok(!/exclusiv/i.test(semPorte));
  assert.ok(!/vaga/i.test(semPorte));
  assert.ok(!semPorte.includes('(')); // sem tamanho e sem faixa → sem parênteses
  assert.ok(semPorte.includes('pedreirosbr.com.br'));
});

test('texto da oferta muda conforme o modelo de cobrança (first_lead_free padrão)', () => {
  assert.match(convite.ofertaConvite('first_lead_free'), /sem custo/);
  assert.match(convite.ofertaConvite('per_lead'), /por contato/);
  assert.match(convite.ofertaConvite('subscription'), /assinatura mensal/);
  assert.match(convite.ofertaConvite('percentage'), /forma de pagamento/);
});

// --------------------------------------------------------------------------
// 3) Ponta a ponta Goiânia (via processarCaptacao)
// --------------------------------------------------------------------------
test('ponta a ponta Goiânia: candidatos gravados e mensagem companheira sem telefone do cliente', async () => {
  await criarCidade();
  const lead = await criarPedido();
  const r = await processarCaptacao(lead.id);
  assert.equal(r.motivo, 'ok');
  assert.equal(r.candidatos, 5);

  const cands = await prisma.candidatoCaptacao.findMany({ where: { territorySlug: 'goiania-go' } });
  assert.equal(cands.length, 5);
  assert.ok(cands.every((c) => c.status === 'sugerido' && c.servico === 'muro' && c.leadId === lead.id));

  const msg = await prisma.outboundMessage.findUnique({ where: { key: `captacao-msg:lead:${lead.id}` } });
  assert.ok(msg);
  assert.equal(msg.kind, 'TEXT');
  assert.equal(msg.recipient, OWNER_NAC);
  const texto = msg.payload.text;
  assert.ok(texto.includes('Goiânia/GO'));
  assert.ok(texto.includes('84 m²'));
  assert.ok(texto.includes('R$ 9.398'));
  assert.ok(texto.includes('R$ 12.008'));
  // Nunca o telefone do cliente.
  assert.ok(!texto.includes('11987654321'));
  // Até 5 links wa.me.
  const links = texto.match(/https:\/\/wa\.me\//g) || [];
  assert.ok(links.length >= 1 && links.length <= 5);

  // Nenhuma mensagem para candidato: nenhum destinatário é telefone de candidato.
  const todos = await prisma.outboundMessage.findMany();
  const telefones = new Set(cands.map((c) => c.telefone).concat(cands.map((c) => '55' + c.telefone)));
  assert.ok(todos.every((m) => !telefones.has(m.recipient)));
});

test('idempotente: reprocessar não duplica candidatos nem a mensagem', async () => {
  await criarCidade();
  const lead = await criarPedido();
  await processarCaptacao(lead.id);
  await processarCaptacao(lead.id);
  assert.equal(await prisma.candidatoCaptacao.count(), 5);
  assert.equal(await prisma.outboundMessage.count({ where: { key: `captacao-msg:lead:${lead.id}` } }), 1);
});

// --------------------------------------------------------------------------
// 4) Cache (hit dentro de 30 dias; miss/expirado chama a API)
// --------------------------------------------------------------------------
test('cache: hit dentro de 30 dias não chama a API; expirado chama de novo', async () => {
  await criarCidade();
  const lead = await criarPedido();
  await processarCaptacao(lead.id);
  const chamadas1 = calls.filter((c) => c.host === 'places.googleapis.com').length;
  assert.equal(chamadas1, 1);
  assert.equal(await prisma.captacaoBuscaCache.count(), 1);

  // Segundo processamento (mesma cidade×serviço): cache fresco → nenhuma chamada nova.
  const lead2 = await criarPedido({ whatsapp: '11955554444' });
  await processarCaptacao(lead2.id);
  assert.equal(calls.filter((c) => c.host === 'places.googleapis.com').length, 1);

  // Expira o cache (> 30 dias) → nova chamada.
  await prisma.captacaoBuscaCache.updateMany({ data: { buscadoEm: new Date(Date.now() - 31 * 86400000) } });
  const lead3 = await criarPedido({ whatsapp: '11955553333' });
  await processarCaptacao(lead3.id);
  assert.equal(calls.filter((c) => c.host === 'places.googleapis.com').length, 2);
});

// --------------------------------------------------------------------------
// 5) Dedup: profissional cadastrado e candidato "recusou" ficam de fora
// --------------------------------------------------------------------------
test('exclui telefone de profissional cadastrado e candidato recusou', async () => {
  await criarCidade();
  // place-silva (62991415939) já é profissional cadastrado.
  await prisma.professional.create({ data: { nome: 'Silva', whatsapp: '62991415939', territorySlug: 'goiania-go', verifiedAt: new Date() } });
  // place-goias marcado como recusou numa rodada anterior.
  await prisma.candidatoCaptacao.create({ data: { placeId: 'place-goias', nome: 'Empreiteira Goiás', telefone: '62988887777',
    cidade: 'Goiânia', uf: 'GO', territorySlug: 'goiania-go', servico: 'muro', codigo: 'recusado1', status: 'recusou' } });

  const lead = await criarPedido();
  const r = await processarCaptacao(lead.id);
  assert.equal(r.motivo, 'ok');
  const sugeridos = await prisma.candidatoCaptacao.findMany({ where: { status: 'sugerido' } });
  const ids = sugeridos.map((c) => c.placeId);
  assert.ok(!ids.includes('place-silva')); // profissional cadastrado fora
  assert.ok(!ids.includes('place-goias')); // recusou fora
  assert.ok(ids.includes('place-centro'));
});

test('cadastro de profissional marca candidato correspondente como cadastrado', async () => {
  await criarCidade();
  await prisma.candidatoCaptacao.create({ data: { placeId: 'place-x', nome: 'X', telefone: '62991415939',
    cidade: 'Goiânia', uf: 'GO', territorySlug: 'goiania-go', servico: 'muro', codigo: 'cadx1', status: 'sugerido' } });
  await marcarCandidatoCadastrado('62991415939');
  assert.equal((await prisma.candidatoCaptacao.findFirst()).status, 'cadastrado');
});

// --------------------------------------------------------------------------
// 6) Fail-safe: nada lança, nenhuma mensagem companheira é criada
// --------------------------------------------------------------------------
for (const modo of ['500', '429', 'timeout', 'empty']) {
  test(`fail-safe (${modo}): processarCaptacao não lança nem cria mensagem`, async () => {
    await criarCidade();
    const lead = await criarPedido();
    placesMode = modo;
    const r = await processarCaptacao(lead.id);
    assert.equal(r.candidatos, 0);
    assert.equal(await prisma.candidatoCaptacao.count(), 0);
    assert.equal(await prisma.outboundMessage.count({ where: { key: `captacao-msg:lead:${lead.id}` } }), 0);
  });
}

test('sem GOOGLE_PLACES_API_KEY: captação desligada, nenhuma chamada de rede', async () => {
  await criarCidade();
  delete process.env.GOOGLE_PLACES_API_KEY;
  const lead = await criarPedido();
  const r = await processarCaptacao(lead.id);
  assert.equal(r.motivo, 'desligada');
  assert.equal(calls.length, 0);
  assert.equal(await prisma.candidatoCaptacao.count(), 0);
});

test('pedido já atendido (com entrega) não gera captação', async () => {
  await criarCidade();
  const lead = await criarPedido();
  const pro = await prisma.professional.create({ data: { nome: 'Pro', whatsapp: '62911112222', territorySlug: 'goiania-go', verifiedAt: new Date() } });
  await prisma.leadDelivery.create({ data: { leadId: lead.id, professionalId: pro.id, tipo: 'GRATIS', estado: 'ENTREGUE' } });
  const r = await processarCaptacao(lead.id);
  assert.equal(r.motivo, 'ja_atendido');
  assert.equal(calls.length, 0);
});

// --------------------------------------------------------------------------
// 7) Aviso ao operador sai EXATAMENTE como hoje (via outbox), com captação falhando
// --------------------------------------------------------------------------
test('aviso ao operador (template aviso_operador, 4 parâmetros) inalterado com captação ativa e Places em falha', async () => {
  await criarCidade();
  const lead = await criarPedido();
  placesMode = '500';
  await prisma.outboundMessage.create({ data: { key: `alert:lead:${lead.id}`, recipient: OWNER, kind: 'ALERT',
    payload: { leadId: lead.id, city: 'Goiânia/GO', summary: 'Construção de muro em Goiânia' } } });
  await processarOutbox(); // envia o ALERT e enfileira o job CAPTACAO
  const envioAlerta = calls.find((c) => c.host === 'graph.facebook.com');
  assert.ok(envioAlerta);
  assert.equal(envioAlerta.body.type, 'template');
  assert.equal(envioAlerta.body.template.name, 'aviso_operador');
  assert.equal(envioAlerta.body.template.components[0].parameters.length, 4);
  assert.equal((await prisma.outboundMessage.findUnique({ where: { key: `alert:lead:${lead.id}` } })).state, 'SENT');
  // O job de captação foi enfileirado.
  assert.ok(await prisma.outboundMessage.findUnique({ where: { key: `captacao:lead:${lead.id}` } }));

  // Processa o job de captação com Places em falha: não lança, sem mensagem companheira.
  await processarOutbox();
  assert.equal(await prisma.outboundMessage.count({ where: { key: `captacao-msg:lead:${lead.id}` } }), 0);
  // O aviso ao operador continua único e enviado (não foi reenviado nem alterado).
  assert.equal(calls.filter((c) => c.host === 'graph.facebook.com').length, 1);
});

// --------------------------------------------------------------------------
// 8) Comando do operador CONTATADO/RECUSOU
// --------------------------------------------------------------------------
test('lerComandoCaptacao reconhece CONTATADO/RECUSOU com código', () => {
  assert.deepEqual(lerComandoCaptacao('CONTATADO abc123'), { acao: 'contatado', codigo: 'abc123' });
  assert.deepEqual(lerComandoCaptacao('recusou  deadbeef'), { acao: 'recusou', codigo: 'deadbeef' });
  assert.equal(lerComandoCaptacao('qualquer coisa'), null);
});

test('operador marca candidato RECUSOU; número estranho não altera nada', async () => {
  await criarCidade();
  await prisma.candidatoCaptacao.create({ data: { placeId: 'place-y', nome: 'Y', telefone: '62900001111',
    cidade: 'Goiânia', uf: 'GO', territorySlug: 'goiania-go', servico: 'muro', codigo: 'abc12345', status: 'sugerido' } });
  let respostas = [];
  const responder = async (_para, t) => { respostas.push(t); };

  // Número que não é o operador: ignora.
  assert.equal(await tratarComandoCaptacao('5511999998888', 'RECUSOU abc12345', responder), false);
  assert.equal((await prisma.candidatoCaptacao.findFirst()).status, 'sugerido');

  // Operador: marca recusou.
  assert.equal(await tratarComandoCaptacao(OWNER, 'RECUSOU abc12345', responder), true);
  assert.equal((await prisma.candidatoCaptacao.findFirst()).status, 'recusou');
  assert.ok(respostas[0].includes('recusou'));
});

test('dry-run imprime a mensagem sem tocar banco nem outbox', async () => {
  await criarCidade();
  const script = path.resolve(__dirname, '../scripts/captacao-dry-run.cjs');
  const fixture = path.resolve(__dirname, 'fixtures/places-goiania.json');
  // Sem GOOGLE_PLACES_API_KEY o dry-run usa o fixture e não chama rede.
  const env = { ...process.env };
  delete env.GOOGLE_PLACES_API_KEY;
  const out = execFileSync('node', [script, '--cidade', 'Goiânia', '--uf', 'GO', '--servico', 'construção de muro',
    '--tamanho', '84 m²', '--faixa', '9398-12008', '--fixture', fixture], { env, encoding: 'utf8' });
  assert.ok(out.includes('https://wa.me/'));
  assert.ok(out.includes('R$ 9.398'));
  assert.ok(out.includes('Nada foi gravado no banco'));
  // Nenhum efeito colateral no banco.
  assert.equal(await prisma.candidatoCaptacao.count(), 0);
  assert.equal(await prisma.captacaoBuscaCache.count(), 0);
  assert.equal(await prisma.outboundMessage.count(), 0);
});

test('dadosConviteDoLead deriva serviço, tamanho e faixa do pedido', async () => {
  await criarCidade();
  const lead = await criarPedido();
  const d = dadosConviteDoLead(lead);
  assert.equal(d.servico, 'Construção de muro');
  assert.equal(d.cidade, 'Goiânia');
  assert.equal(d.uf, 'GO');
  assert.equal(d.tamanho, '84 m²');
  assert.equal(d.faixaMinCentavos, 939800);
  assert.equal(d.faixaMaxCentavos, 1200800);
});
