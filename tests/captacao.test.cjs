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
const { processarCaptacao, processarCaptacoesPendentes, captacaoAindaValida, dadosConviteDoLead, marcarCandidatoCadastrado, limparCaptacaoAntiga, recuperarListaOperador, classificarEstadoConvite, montarListaOperadorAtualizada } = require('../src/lib/captacao/index.ts');
const { lerComandoCaptacao, tratarComandoCaptacao } = require('../src/lib/captacao/moderacao.ts');
const { processarOutbox } = require('../src/lib/outbox.ts');

const OWNER = '5562999999999'; // número do operador (OWNER_ALERT_WHATSAPP)
const OWNER_NAC = '62999999999'; // forma canônica nacional (como o recipient é gravado)
const FIXTURE = JSON.parse(fs.readFileSync(path.resolve(__dirname, 'fixtures/places-goiania.json'), 'utf8'));

let calls; // chamadas de rede capturadas
let placesMode; // '', '500', '429', 'timeout', 'empty'
let graphMode; // '', 'op_fail_4xx' (modelo do operador recusado, não retentável), 'op_fail_429' (retentável)
beforeEach(async () => {
  await prisma.candidatoCaptacao.deleteMany();
  await prisma.captacaoBuscaCache.deleteMany();
  await prisma.recrutamentoContato.deleteMany();
  await prisma.requestLimit.deleteMany();
  await prisma.outboundMessage.deleteMany();
  await prisma.messageDelivery.deleteMany();
  await prisma.leadDelivery.deleteMany();
  await prisma.lead.deleteMany();
  await prisma.extraCompra.deleteMany(); await prisma.professional.deleteMany();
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
  delete process.env.CAPTACAO_RECRUTAMENTO_HABILITADO;
  delete process.env.WHATSAPP_RECRUTAMENTO_PHONE_NUMBER_ID;
  delete process.env.WHATSAPP_TEMPLATE_CAPTACAO_OPERADOR;
  calls = []; placesMode = ''; graphMode = '';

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
      const body = init && init.body ? JSON.parse(init.body) : {};
      const ehModeloOperador = body.type === 'template' && body.template && String(body.template.name || '').startsWith('captacao_candidatos');
      if (ehModeloOperador && graphMode === 'op_fail_4xx') return new Response(JSON.stringify({ error: { code: 132 } }), { status: 400 });
      if (ehModeloOperador && graphMode === 'op_fail_429') return new Response(JSON.stringify({ error: { code: 429 } }), { status: 429 });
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
let seqCand = 0;
// Candidato com conteúdo do Google preenchido (fase 16) — base dos testes de retenção. placeId/codigo únicos.
async function criarCandidato(over = {}) {
  seqCand++;
  return prisma.candidatoCaptacao.create({ data: {
    placeId: `p-${seqCand}`, nome: 'Negócio Google', telefone: '62991110000', nota: 4.7, avaliacoes: 42,
    endereco: 'Rua X - Setor Central, Goiânia - GO', mapsUri: 'https://maps.google/x',
    cidade: 'Goiânia', uf: 'GO', territorySlug: 'goiania-go', servico: 'muro',
    codigo: `cod${seqCand}abcd`, status: 'sugerido', ...over,
  } });
}
// Linha de candidato por (placeId, territorySlug, servico) — sempre 'goiania-go'/'muro' nos testes de retenção.
const acharCand = (placeId) => prisma.candidatoCaptacao.findUnique({
  where: { placeId_territorySlug_servico: { placeId, territorySlug: 'goiania-go', servico: 'muro' } },
});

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
test('normalização de telefone BR (celular, fixo, DDI, inválido, DDD inexistente, celular sem 9)', () => {
  assert.deepEqual(places.normalizarTelefoneBR('(62) 99141-5939'), { telefone: '62991415939', celular: true });
  assert.deepEqual(places.normalizarTelefoneBR('+55 62 99141-5939'), { telefone: '62991415939', celular: true });
  assert.deepEqual(places.normalizarTelefoneBR('(62) 3250-1234'), { telefone: '6232501234', celular: false });
  assert.equal(places.normalizarTelefoneBR('123'), null);
  assert.equal(places.normalizarTelefoneBR(''), null);
  assert.equal(places.normalizarTelefoneBR(undefined), null);
  assert.equal(places.normalizarTelefoneBR('(10) 99999-9999'), null); // DDD 10 não existe
  assert.equal(places.normalizarTelefoneBR('(20) 3250-1234'), null); // DDD 20 não existe
  assert.equal(places.normalizarTelefoneBR('62812345678'), null); // 11 dígitos mas assinante não começa em 9
});

test('filtro de localidade (fase 17): cidade por palavra inteira OU ≤40 km; UF sozinha não basta; sem endereço e sem coordenadas sai', () => {
  const base = (over) => ({ placeId: over.placeId, nome: 'x', telefone: '62991415939', celular: true, nota: 4.5, avaliacoes: 5, endereco: over.endereco ?? null, mapsUri: null, lat: over.lat ?? null, lon: over.lon ?? null });
  const GOIANIA = { lat: -16.6864, lon: -49.2643 };
  const IBIRITE = { lat: -20.0252, lon: -44.0569 };
  const BH = { lat: -19.9102, lon: -43.9266 };

  // (1) Nome da cidade por PALAVRA INTEIRA, sem acento.
  const cidade = places.filtrarPorLocalidade([
    base({ placeId: 'exato', endereco: 'Rua X, Ibirité - MG' }),
    base({ placeId: 'prefixo', endereco: 'Rua Y, Ibiritepe - MG' }), // "ibirite" não casa "ibiritepe"
  ], 'Ibirité', 'MG');
  const cidadeIds = cidade.map((c) => c.placeId);
  assert.ok(cidadeIds.includes('exato'));
  assert.ok(!cidadeIds.includes('prefixo'));

  // (2) UF sozinha NÃO basta: endereço de BH (MG), pedido de Ibirité (MG), sem coordenadas → fora.
  const soUf = places.filtrarPorLocalidade([
    base({ placeId: 'bh', endereco: 'Av. Afonso Pena - Belo Horizonte - MG' }),
  ], 'Ibirité', 'MG');
  assert.equal(soUf.length, 0);

  // (3) Com coordenadas e cidade do pedido: dentro de 40 km fica, fora sai (mesmo raio do roteamento).
  const porDistancia = places.filtrarPorLocalidade([
    base({ placeId: 'perto', endereco: null, lat: IBIRITE.lat, lon: IBIRITE.lon }), // 0 km
    base({ placeId: 'longe', endereco: null, lat: BH.lat, lon: BH.lon }),           // BH dista <40 km? não
  ], 'Ibirité', 'MG', IBIRITE);
  const distIds = porDistancia.map((c) => c.placeId);
  assert.ok(distIds.includes('perto'));
  // BH ↔ Ibirité ~16 km: dentro do raio. Usamos um ponto comprovadamente distante para o caso "fora".
  const foraRaio = places.filtrarPorLocalidade([
    base({ placeId: 'go', endereco: null, lat: GOIANIA.lat, lon: GOIANIA.lon }), // Goiânia ~>600 km
  ], 'Ibirité', 'MG', IBIRITE);
  assert.equal(foraRaio.length, 0);

  // (4) Sem endereço E sem coordenadas → fora (mesmo com coordenadas da cidade disponíveis).
  const semNada = places.filtrarPorLocalidade([
    base({ placeId: 'sem-end', endereco: null }),
  ], 'Ibirité', 'MG', IBIRITE);
  assert.equal(semNada.length, 0);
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

test('oferta: sem cobrança ativa, o convite diz só o grátis (verdade atual)', () => {
  const env = {}; // implantação: nada é cobrado
  for (const m of ['first_lead_free', 'per_lead', 'subscription', 'percentage']) {
    assert.match(convite.ofertaConvite(m, env), /sem custo/);
  }
});
test('oferta: com cobrança ativa, o modelo escolhe a ênfase sem prometer o que não existe', () => {
  const env = { ASAAS_BILLING_ENABLED: 'true', ASAAS_API_KEY: 'k', ASAAS_ENV: 'sandbox' };
  assert.match(convite.ofertaConvite('per_lead', env), /a partir de .* por contato/); // porte pode subir o preço
  assert.match(convite.ofertaConvite('subscription', env), /assinar por/);
  assert.match(convite.ofertaConvite('subscription', env), /sem custo/); // continua honesto sobre os grátis
  assert.match(convite.ofertaConvite('percentage', env), /sem custo/); // sem fluxo real → cai na verdade (grátis)
  assert.match(convite.ofertaConvite('first_lead_free', env), /sem custo/);
  assert.ok(!/exclusiv|vaga|garant/i.test(convite.ofertaConvite('subscription', env)));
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

  // Fase 17: a lista ao operador sai pelo MODELO captacao_candidatos_operador (kind CAPTACAO_OP).
  const msg = await prisma.outboundMessage.findUnique({ where: { key: `captacao-op:lead:${lead.id}` } });
  assert.ok(msg);
  assert.equal(msg.kind, 'CAPTACAO_OP');
  assert.equal(msg.recipient, OWNER_NAC);
  // Parâmetros do modelo: serviço, Cidade/UF, lista (uma linha só), link do painel.
  assert.equal(msg.payload.cidadeUf, 'Goiânia/GO');
  assert.ok(msg.payload.painelUrl.includes('/admin/painel'));
  const lista = msg.payload.lista;
  assert.ok(!/[\n\t]/.test(lista)); // sem quebra de linha nem tabulação
  assert.ok(!/ {5,}/.test(lista)); // nunca mais de 4 espaços seguidos
  assert.ok(lista.length <= 700);
  assert.ok(lista.includes('wa.me/55'));
  assert.ok(lista.includes('código'));
  assert.ok(!lista.includes('11987654321')); // nunca o telefone do cliente
  // Texto livre de fallback (tentado 1x se o modelo falhar): tem os dados do pedido e nenhum telefone do cliente.
  const texto = msg.payload.texto;
  assert.ok(texto.includes('Goiânia/GO'));
  assert.ok(texto.includes('84 m²'));
  assert.ok(texto.includes('R$ 9.398'));
  assert.ok(texto.includes('R$ 12.008'));
  // Nunca o telefone do cliente.
  assert.ok(!texto.includes('11987654321'));
  // Até 5 links wa.me — e cada convite, DECODIFICADO, tem os dados e NUNCA o telefone do cliente.
  const links = [...texto.matchAll(/https:\/\/wa\.me\/55(\d+)\?text=([^\s]+)/g)];
  assert.ok(links.length >= 1 && links.length <= 5);
  for (const [, numero, encoded] of links) {
    const convidado = decodeURIComponent(encoded);
    assert.ok(convidado.includes('Goiânia/GO'));
    assert.ok(convidado.includes('84 m²'));
    assert.ok(convidado.includes('R$ 9.398') && convidado.includes('R$ 12.008'));
    assert.ok(!convidado.includes('11987654321')); // nunca o telefone do cliente
    assert.ok(!/exclusiv|vaga/i.test(convidado));
    assert.ok(cands.some((c) => c.telefone === numero)); // o número é de um candidato gravado
  }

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
  assert.equal(await prisma.outboundMessage.count({ where: { key: `captacao-op:lead:${lead.id}` } }), 1);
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

test('exclui o próprio telefone do cliente caso apareça nos resultados do Places', async () => {
  await criarCidade();
  const lead = await criarPedido({ whatsapp: '62991415939' }); // = telefone do place-silva
  await processarCaptacao(lead.id);
  const ids = (await prisma.candidatoCaptacao.findMany()).map((c) => c.placeId);
  assert.ok(!ids.includes('place-silva'));
});

test('falha no Places não vira cache negativo: a próxima tentativa chama de novo', async () => {
  await criarCidade();
  placesMode = '500';
  const lead = await criarPedido();
  await processarCaptacao(lead.id);
  assert.equal(await prisma.captacaoBuscaCache.count(), 0); // falha não cacheia
  placesMode = '';
  const lead2 = await criarPedido({ whatsapp: '11955551111' });
  assert.equal((await processarCaptacao(lead2.id)).motivo, 'ok');
  assert.equal(await prisma.captacaoBuscaCache.count(), 1);
});

test('pedido nominal ainda restrito e contato próprio não geram captação', async () => {
  await criarCidade();
  const proprio = await criarPedido({ origem: 'link_pedreiro' });
  assert.equal((await processarCaptacao(proprio.id)).motivo, 'pedido_nao_apto');
  const nominal = await criarPedido({ whatsapp: '11955552222', preferredProfessionalId: 'algum-id', nominalFallback: null });
  assert.equal((await processarCaptacao(nominal.id)).motivo, 'pedido_nao_apto');
  assert.equal(calls.filter((c) => c.host === 'places.googleapis.com').length, 0); // nem buscou
  const liberado = await criarPedido({ whatsapp: '11955553333', preferredProfessionalId: 'algum-id', nominalFallback: 'LIBERADO' });
  assert.equal((await processarCaptacao(liberado.id)).motivo, 'ok'); // liberado volta a captar
});

test('companheira não é enviada se o pedido foi atendido entre a busca e o envio', async () => {
  await criarCidade();
  const lead = await criarPedido();
  await processarCaptacao(lead.id);
  const msgKey = `captacao-op:lead:${lead.id}`;
  assert.ok(await prisma.outboundMessage.findUnique({ where: { key: msgKey } }));
  const pro = await prisma.professional.create({ data: { nome: 'Pro', whatsapp: '62999887766', territorySlug: 'goiania-go', verifiedAt: new Date() } });
  await prisma.leadDelivery.create({ data: { leadId: lead.id, professionalId: pro.id, tipo: 'GRATIS', estado: 'ENTREGUE' } });
  assert.equal(await captacaoAindaValida(lead.id), false);
  await processarOutbox({ incluirRecrutamento: true }); // descarta a lista ao operador em vez de enviá-la
  assert.equal(await prisma.outboundMessage.findUnique({ where: { key: msgKey } }), null);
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
for (const modo of ['500', '429', 'timeout', 'empty']) {
  test(`aviso ao operador (template aviso_operador, 4 parâmetros) inalterado com Places em ${modo}`, async () => {
    await criarCidade();
    const lead = await criarPedido();
    placesMode = modo;
    await prisma.outboundMessage.create({ data: { key: `alert:lead:${lead.id}`, recipient: OWNER, kind: 'ALERT',
      payload: { leadId: lead.id, city: 'Goiânia/GO', summary: 'Construção de muro em Goiânia' } } });
    await processarOutbox(); // envia o ALERT e enfileira o job CAPTACAO (NÃO processa o Places no webhook)
    const envioAlerta = calls.find((c) => c.host === 'graph.facebook.com');
    assert.ok(envioAlerta);
    assert.equal(envioAlerta.body.type, 'template');
    assert.equal(envioAlerta.body.template.name, 'aviso_operador');
    // Os 4 parâmetros, inteiros: situação, resumo, telefone do cliente e ação.
    const params = envioAlerta.body.template.components[0].parameters;
    assert.equal(params.length, 4);
    assert.ok(params.every((p) => p.type === 'text' && typeof p.text === 'string'));
    assert.equal((await prisma.outboundMessage.findUnique({ where: { key: `alert:lead:${lead.id}` } })).state, 'SENT');
    // O webhook NÃO roda o Places: nenhuma chamada ao host do Places até aqui.
    assert.equal(calls.filter((c) => c.host === 'places.googleapis.com').length, 0);
    const jobCaptacao = await prisma.outboundMessage.findUnique({ where: { key: `captacao:lead:${lead.id}` } });
    assert.ok(jobCaptacao && jobCaptacao.state === 'PENDING');

    // Worker processa o job com Places em falha/vazio: não lança, sem mensagem companheira.
    await processarCaptacoesPendentes();
    assert.equal(await prisma.outboundMessage.count({ where: { key: `captacao-msg:lead:${lead.id}` } }), 0);
    // O aviso ao operador continua único e enviado (não foi reenviado nem alterado).
    assert.equal(calls.filter((c) => c.host === 'graph.facebook.com').length, 1);
  });
}

test('webhook não dispara a busca do Places (sem atraso na resposta); worker drena o job', async () => {
  await criarCidade();
  const lead = await criarPedido();
  await prisma.outboundMessage.create({ data: { key: `alert:lead:${lead.id}`, recipient: OWNER, kind: 'ALERT',
    payload: { leadId: lead.id, city: 'Goiânia/GO', summary: 'Construção de muro em Goiânia' } } });
  await processarOutbox();
  assert.equal(calls.filter((c) => c.host === 'places.googleapis.com').length, 0); // nada de Places no webhook
  await processarCaptacoesPendentes(); // worker: aqui sim chama o Places e grava candidatos
  assert.equal(calls.filter((c) => c.host === 'places.googleapis.com').length, 1);
  assert.equal(await prisma.candidatoCaptacao.count(), 5);
  // O job CAPTACAO foi concluído (SENT), não fica repetindo.
  assert.equal((await prisma.outboundMessage.findUnique({ where: { key: `captacao:lead:${lead.id}` } })).state, 'SENT');
});

test('sem a chave, o aviso ao operador não enfileira job de captação algum', async () => {
  await criarCidade();
  delete process.env.GOOGLE_PLACES_API_KEY;
  const lead = await criarPedido();
  await prisma.outboundMessage.create({ data: { key: `alert:lead:${lead.id}`, recipient: OWNER, kind: 'ALERT',
    payload: { leadId: lead.id, city: 'Goiânia/GO', summary: 'Construção de muro em Goiânia' } } });
  await processarOutbox();
  assert.equal(await prisma.outboundMessage.count({ where: { kind: 'CAPTACAO' } }), 0);
  assert.equal(calls.filter((c) => c.host === 'places.googleapis.com').length, 0);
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

// --------------------------------------------------------------------------
// 9) Retenção do conteúdo do Google (fase 16)
// --------------------------------------------------------------------------
const CAMPOS_GOOGLE_VAZIOS = (c) => {
  assert.equal(c.nome, '');
  assert.equal(c.telefone, '');
  assert.equal(c.nota, null);
  assert.equal(c.avaliacoes, 0);
  assert.equal(c.endereco, null);
  assert.equal(c.mapsUri, null);
};

test('conteudoObtidoEm: busca fresca marca agora; reaproveitado do cache mantém a data da busca original', async () => {
  await criarCidade();
  const antes = Date.now();
  const lead = await criarPedido();
  await processarCaptacao(lead.id);
  const fresco = await acharCand('place-silva');
  assert.ok(fresco.conteudoObtidoEm && fresco.conteudoObtidoEm.getTime() >= antes - 2000); // ~agora

  // Recua a data da busca no cache e limpa os candidatos; o reprocessamento lê do cache.
  const dataCache = new Date(Date.now() - 10 * 86400000);
  await prisma.captacaoBuscaCache.updateMany({ data: { buscadoEm: dataCache } });
  await prisma.candidatoCaptacao.deleteMany();
  const lead2 = await criarPedido({ whatsapp: '11955557777' });
  await processarCaptacao(lead2.id);
  const doCache = await acharCand('place-silva');
  assert.equal(doCache.conteudoObtidoEm.getTime(), dataCache.getTime()); // mantém a data da busca original
});

test('retenção 30 dias: não-cadastrado obtido há mais de 30 dias fica sem conteúdo do Google; o recente intacto', async () => {
  await criarCidade();
  await criarCandidato({ placeId: 'velho', status: 'contatado', conteudoObtidoEm: new Date(Date.now() - 31 * 86400000) });
  await criarCandidato({ placeId: 'recusou-velho', status: 'recusou', conteudoObtidoEm: new Date(Date.now() - 45 * 86400000) });
  await criarCandidato({ placeId: 'novo', status: 'sugerido', conteudoObtidoEm: new Date(Date.now() - 5 * 86400000) });
  await limparCaptacaoAntiga();

  // Velhos (contatado e recusou): conteúdo do Google apagado, mas a LINHA fica (place_id, status, datas).
  for (const pid of ['velho', 'recusou-velho']) {
    const c = await acharCand(pid);
    assert.ok(c, `${pid} deve continuar existindo`);
    CAMPOS_GOOGLE_VAZIOS(c);
    assert.equal(c.placeId, pid);
    assert.ok(c.createdAt && c.conteudoObtidoEm); // datas preservadas
  }
  assert.equal((await acharCand('velho')).status, 'contatado');
  assert.equal((await acharCand('recusou-velho')).status, 'recusou');

  // Recente (< 30 dias): intacto.
  const novo = await acharCand('novo');
  assert.equal(novo.nome, 'Negócio Google');
  assert.equal(novo.telefone, '62991110000');
  assert.equal(novo.nota, 4.7);
});

test('retenção: resto só com place_id/status/datas/chaves do pedido — nenhum campo do Google', async () => {
  await criarCidade();
  await criarCandidato({ placeId: 'so-place', status: 'sugerido', leadId: null, conteudoObtidoEm: new Date(Date.now() - 40 * 86400000) });
  await limparCaptacaoAntiga();
  const c = await acharCand('so-place');
  CAMPOS_GOOGLE_VAZIOS(c);
  // Chaves do PEDIDO (não do Google) ficam.
  assert.equal(c.territorySlug, 'goiania-go');
  assert.equal(c.servico, 'muro');
  assert.equal(c.cidade, 'Goiânia');
  assert.equal(c.uf, 'GO');
  assert.equal(c.placeId, 'so-place');
});

test('retenção: linha antiga sem conteudoObtidoEm usa createdAt de forma conservadora', async () => {
  await criarCidade();
  await criarCandidato({ placeId: 'antigo', status: 'recusou', conteudoObtidoEm: null, createdAt: new Date(Date.now() - 40 * 86400000) });
  await criarCandidato({ placeId: 'recente-sem-data', status: 'sugerido', conteudoObtidoEm: null, createdAt: new Date(Date.now() - 10 * 86400000) });
  await limparCaptacaoAntiga();
  CAMPOS_GOOGLE_VAZIOS(await acharCand('antigo')); // createdAt > 30 dias → limpo
  assert.equal((await acharCand('recente-sem-data')).telefone, '62991110000'); // createdAt < 30 dias → mantido
});

test('retenção: cache com mais de 30 dias apagado; mais novo mantido', async () => {
  await criarCidade();
  await prisma.captacaoBuscaCache.create({ data: { territorySlug: 'goiania-go', servico: 'muro', cidade: 'Goiânia', uf: 'GO', resultados: [], buscadoEm: new Date(Date.now() - 31 * 86400000) } });
  await prisma.captacaoBuscaCache.create({ data: { territorySlug: 'goiania-go', servico: 'reboco', cidade: 'Goiânia', uf: 'GO', resultados: [], buscadoEm: new Date(Date.now() - 5 * 86400000) } });
  await limparCaptacaoAntiga();
  const restantes = (await prisma.captacaoBuscaCache.findMany()).map((c) => c.servico);
  assert.ok(!restantes.includes('muro')); // > 30 dias some
  assert.ok(restantes.includes('reboco')); // < 30 dias fica
});

test('retenção: cache não passa de 30 dias mesmo com CAPTACAO_CACHE_DIAS configurado alto', async () => {
  await criarCidade();
  process.env.CAPTACAO_CACHE_DIAS = '365'; // config já limita a 30; a limpeza também não passa de 30
  await prisma.captacaoBuscaCache.create({ data: { territorySlug: 'goiania-go', servico: 'muro', cidade: 'Goiânia', uf: 'GO', resultados: [], buscadoEm: new Date(Date.now() - 31 * 86400000) } });
  await limparCaptacaoAntiga();
  assert.equal(await prisma.captacaoBuscaCache.count(), 0);
});

test('dedup depois da limpeza: recusou já limpo (só place_id) continua fora das sugestões', async () => {
  await criarCidade();
  // place-silva recusado e já limpo: telefone vazio, sobra só o place_id como memória de dedup.
  await prisma.candidatoCaptacao.create({ data: { placeId: 'place-silva', nome: '', telefone: '',
    cidade: 'Goiânia', uf: 'GO', territorySlug: 'goiania-go', servico: 'muro', codigo: 'rlimpo1', status: 'recusou' } });
  const lead = await criarPedido();
  const r = await processarCaptacao(lead.id);
  assert.equal(r.motivo, 'ok');
  const sugeridos = (await prisma.candidatoCaptacao.findMany({ where: { status: 'sugerido' } })).map((c) => c.placeId);
  assert.ok(!sugeridos.includes('place-silva')); // continua fora SÓ pelo place_id
  assert.ok(sugeridos.includes('place-centro'));
});

test('cadastrado: vincular remove o conteúdo do Google e guarda o professionalId', async () => {
  await criarCidade();
  const prof = await prisma.professional.create({ data: { nome: 'Silva', whatsapp: '62991415939', territorySlug: 'goiania-go', verifiedAt: new Date() } });
  const cand = await criarCandidato({ placeId: 'p-cad', telefone: '62991415939', status: 'sugerido' });
  await marcarCandidatoCadastrado('62991415939');
  const c = await prisma.candidatoCaptacao.findUnique({ where: { id: cand.id } });
  assert.equal(c.status, 'cadastrado');
  assert.equal(c.professionalId, prof.id); // vínculo com o cadastro do próprio profissional
  CAMPOS_GOOGLE_VAZIOS(c); // dados do Google removidos (vêm do cadastro agora)
  assert.equal(c.placeId, 'p-cad'); // place_id fica
});

test('cadastrado: a limpeza remove conteúdo residual do Google de linhas já cadastradas', async () => {
  await criarCidade();
  const cand = await criarCandidato({ placeId: 'p-resid', status: 'cadastrado' }); // conteúdo residual
  await limparCaptacaoAntiga();
  CAMPOS_GOOGLE_VAZIOS(await prisma.candidatoCaptacao.findUnique({ where: { id: cand.id } }));
});

test('limpeza idempotente: a segunda rodada não reescreve o que já está limpo', async () => {
  await criarCidade();
  await criarCandidato({ placeId: 'idem', status: 'contatado', conteudoObtidoEm: new Date(Date.now() - 31 * 86400000) });
  await limparCaptacaoAntiga();
  const depois1 = await acharCand('idem');
  CAMPOS_GOOGLE_VAZIOS(depois1);
  await limparCaptacaoAntiga();
  const depois2 = await acharCand('idem');
  CAMPOS_GOOGLE_VAZIOS(depois2);
  assert.equal(depois1.updatedAt.getTime(), depois2.updatedAt.getTime()); // guarda telefone!="" evita reescrita
});

test('painel/comando não quebram com candidato já limpo', async () => {
  await criarCidade();
  // Candidato já limpo (sem telefone) ainda com código: comando pelo código responde com rótulo neutro.
  await prisma.candidatoCaptacao.create({ data: { placeId: 'p-limp', nome: '', telefone: '',
    cidade: 'Goiânia', uf: 'GO', territorySlug: 'goiania-go', servico: 'muro', codigo: 'aa11bb22', status: 'sugerido' } });
  const respostas = [];
  const responder = async (_p, t) => { respostas.push(t); };
  assert.equal(await tratarComandoCaptacao(OWNER, 'CONTATADO aa11bb22', responder), true);
  assert.equal((await prisma.candidatoCaptacao.findUnique({ where: { codigo: 'aa11bb22' } })).status, 'contatado');
  assert.ok(respostas[0].includes('aa11bb22')); // rótulo neutro usa o código
  assert.ok(!respostas[0].includes('null') && !respostas[0].includes('undefined'));
});

test('painel: a MESMA consulta do painel exclui candidatos limpos (telefone vazio) antes do limite', async () => {
  await criarCidade();
  await criarCandidato({ placeId: 'ativo', status: 'sugerido', telefone: '62991110000' });
  await prisma.candidatoCaptacao.create({ data: { placeId: 'limpo', nome: '', telefone: '',
    cidade: 'Goiânia', uf: 'GO', territorySlug: 'goiania-go', servico: 'muro', codigo: 'limpo999', status: 'sugerido' } });
  // Consulta idêntica à de src/app/admin/painel/page.tsx (filtro no banco, antes do take).
  const vis = (await prisma.candidatoCaptacao.findMany({
    where: { status: { in: ['sugerido', 'contatado'] }, telefone: { not: '' } }, select: { placeId: true },
  })).map((c) => c.placeId);
  assert.ok(vis.includes('ativo'));
  assert.ok(!vis.includes('limpo')); // linha limpa não ocupa vaga do painel
  assert.ok(convite.linkWaMe('62991110000', 'oi').startsWith('https://wa.me/5562991110000'));
});

test('CONTATADO não reabre uma recusa (nem após a limpeza); o place_id segue fora das sugestões', async () => {
  await criarCidade();
  // place-silva recusado e já limpo (só place_id resta).
  await prisma.candidatoCaptacao.create({ data: { placeId: 'place-silva', nome: '', telefone: '',
    cidade: 'Goiânia', uf: 'GO', territorySlug: 'goiania-go', servico: 'muro', codigo: 'aa11bb33', status: 'recusou' } });
  const respostas = [];
  const responder = async (_p, t) => { respostas.push(t); };
  assert.equal(await tratarComandoCaptacao(OWNER, 'CONTATADO aa11bb33', responder), true);
  assert.equal((await prisma.candidatoCaptacao.findUnique({ where: { codigo: 'aa11bb33' } })).status, 'recusou'); // manteve recusou
  assert.ok(/recus/i.test(respostas[0]));
  // Nova captação: place-silva continua fora pelo place_id.
  const lead = await criarPedido();
  await processarCaptacao(lead.id);
  const sugeridos = (await prisma.candidatoCaptacao.findMany({ where: { status: 'sugerido' } })).map((c) => c.placeId);
  assert.ok(!sugeridos.includes('place-silva'));
});

test('busca NÃO repovoa candidato já cadastrado quando o Places devolve o mesmo place_id com telefone diferente', async () => {
  await criarCidade();
  // place-silva já cadastrado, com telefone diferente do que o FIXTURE devolve (62991415939).
  const cand = await prisma.candidatoCaptacao.create({ data: { placeId: 'place-silva', nome: '', telefone: '62900000000',
    cidade: 'Goiânia', uf: 'GO', territorySlug: 'goiania-go', servico: 'muro', codigo: 'cadsilva1', status: 'cadastrado' } });
  const lead = await criarPedido();
  await processarCaptacao(lead.id);
  const row = await prisma.candidatoCaptacao.findUnique({ where: { id: cand.id } });
  assert.equal(row.status, 'cadastrado'); // status preservado
  assert.equal(row.telefone, '62900000000'); // NÃO repovoado com o telefone do Places
  const sugeridos = (await prisma.candidatoCaptacao.findMany({ where: { status: 'sugerido' } })).map((c) => c.placeId);
  assert.ok(!sugeridos.includes('place-silva')); // nem re-sugerido
});

test('cadastrado legado (sem professionalId) é vinculado pelo telefone ANTES de a limpeza apagá-lo', async () => {
  await criarCidade();
  const prof = await prisma.professional.create({ data: { nome: 'Silva', whatsapp: '62991415939', territorySlug: 'goiania-go', verifiedAt: new Date() } });
  const cand = await criarCandidato({ placeId: 'p-legado', status: 'cadastrado', telefone: '62991415939', professionalId: null });
  await limparCaptacaoAntiga();
  const row = await prisma.candidatoCaptacao.findUnique({ where: { id: cand.id } });
  assert.equal(row.professionalId, prof.id); // vínculo resolvido pelo telefone
  CAMPOS_GOOGLE_VAZIOS(row); // e só então o conteúdo do Google foi removido
});

test('retenção: leadId é desvinculado ao limpar o candidato (não é chave de retenção)', async () => {
  await criarCidade();
  const lead = await criarPedido();
  const cand = await criarCandidato({ placeId: 'p-lead', status: 'sugerido', leadId: lead.id, conteudoObtidoEm: new Date(Date.now() - 31 * 86400000) });
  await limparCaptacaoAntiga();
  const row = await prisma.candidatoCaptacao.findUnique({ where: { id: cand.id } });
  assert.equal(row.leadId, null);
  CAMPOS_GOOGLE_VAZIOS(row);
});

test('retenção: mensagem companheira vencida (30 dias desde a obtenção) é apagada em QUALQUER estado', async () => {
  await criarCidade();
  const velha = new Date(Date.now() - 31 * 86400000);
  await prisma.outboundMessage.create({ data: { key: 'captacao-msg:lead:vencida', recipient: OWNER_NAC, kind: 'TEXT', payload: { text: 'Construções Silva 62991415939' }, state: 'REVIEW', createdAt: velha } });
  await prisma.outboundMessage.create({ data: { key: 'captacao-msg:lead:recente', recipient: OWNER_NAC, kind: 'TEXT', payload: { text: 'recente' }, state: 'SENT', createdAt: new Date(Date.now() - 5 * 86400000) } });
  await limparCaptacaoAntiga();
  assert.equal(await prisma.outboundMessage.findUnique({ where: { key: 'captacao-msg:lead:vencida' } }), null); // REVIEW vencida some
  assert.ok(await prisma.outboundMessage.findUnique({ where: { key: 'captacao-msg:lead:recente' } })); // recente fica
});

test('outbox descarta a companheira vencida SEM enviar', async () => {
  await criarCidade();
  const lead = await criarPedido();
  await prisma.outboundMessage.create({ data: { key: `captacao-msg:lead:${lead.id}`, recipient: OWNER_NAC, kind: 'TEXT',
    payload: { text: 'Construções Silva 62991415939' }, state: 'PENDING', createdAt: new Date(Date.now() - 31 * 86400000) } });
  await processarOutbox();
  assert.equal(await prisma.outboundMessage.findUnique({ where: { key: `captacao-msg:lead:${lead.id}` } }), null); // descartada
  assert.equal(calls.filter((c) => c.host === 'graph.facebook.com').length, 0); // nada enviado
});

test('companheira: createdAt = data de obtenção do conteúdo (expira pela obtenção, não pelo envio)', async () => {
  await criarCidade();
  const lead = await criarPedido();
  await processarCaptacao(lead.id); // busca fresca: createdAt ~ agora
  const fresca = await prisma.outboundMessage.findUnique({ where: { key: `captacao-op:lead:${lead.id}` } });
  assert.ok(Date.now() - fresca.createdAt.getTime() < 5000);
  // Reaproveitando o cache recuado 29 dias, a companheira nasce com createdAt de 29 dias atrás.
  const dataCache = new Date(Date.now() - 29 * 86400000);
  await prisma.captacaoBuscaCache.updateMany({ data: { buscadoEm: dataCache } });
  await prisma.candidatoCaptacao.deleteMany();
  await prisma.outboundMessage.deleteMany();
  const lead2 = await criarPedido({ whatsapp: '11955558888' });
  await processarCaptacao(lead2.id);
  const doCache = await prisma.outboundMessage.findUnique({ where: { key: `captacao-op:lead:${lead2.id}` } });
  assert.equal(doCache.createdAt.getTime(), dataCache.getTime()); // obtenção original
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

// --------------------------------------------------------------------------
// 10) Lista ao operador pelo MODELO (fase 17): 4 parâmetros, truncamento e fallback
// --------------------------------------------------------------------------
test('listaCandidatosOperador: uma linha só, sanitizada, truncada por candidato inteiro (~700)', () => {
  const cand = (i, nome) => ({ placeId: 'p' + i, nome, telefone: '629910000' + (10 + i), celular: true, nota: 4.8, avaliacoes: 23, endereco: null, mapsUri: null, codigo: 'cod' + i });
  const lista = convite.listaCandidatosOperador([
    cand(1, 'Construções\nSilva\tLtda    com    muitos    espaços'),
    cand(2, 'Reformas Centro'),
  ]);
  assert.ok(!/[\n\t]/.test(lista)); // sem quebra de linha nem tabulação
  assert.ok(!/ {5,}/.test(lista)); // nunca mais de 4 espaços seguidos
  assert.ok(lista.includes('1)') && lista.includes('wa.me/55') && lista.includes('código cod1'));

  // Truncamento por candidato inteiro: com nomes enormes, não estoura 700 e não corta um candidato no meio.
  const enormes = Array.from({ length: 5 }, (_, i) => cand(i, 'Nome Enorme '.repeat(30) + i));
  const l2 = convite.listaCandidatosOperador(enormes);
  assert.ok(l2.length <= 700);
  // Só entram candidatos inteiros: todo "n)" presente tem seu "código codN".
  for (const m of l2.matchAll(/(\d)\)/g)) assert.ok(l2.includes('código cod' + (Number(m[1]) - 1)));
});

test('operador: a lista sai pelo modelo captacao_candidatos_operador com 4 parâmetros sem quebra de linha', async () => {
  await criarCidade();
  const lead = await criarPedido();
  await processarCaptacao(lead.id);
  await processarOutbox({ incluirRecrutamento: true }); // envia a CAPTACAO_OP pelo modelo
  const envio = calls.find((c) => c.host === 'graph.facebook.com' && c.body && c.body.type === 'template');
  assert.ok(envio);
  assert.equal(envio.body.template.name, 'captacao_candidatos_operador');
  assert.equal(envio.body.to.startsWith('55'), true);
  const params = envio.body.template.components[0].parameters;
  assert.equal(params.length, 4);
  for (const p of params) {
    assert.equal(p.type, 'text');
    assert.ok(typeof p.text === 'string' && p.text.length > 0); // não vazio
    assert.ok(!/[\n\t]/.test(p.text)); // sem quebra de linha nem tabulação
    assert.ok(!/ {5,}/.test(p.text)); // nunca mais de 4 espaços seguidos
  }
  assert.ok(params[3].text.includes('/admin/painel'));
  assert.ok(!params.some((p) => p.text.includes('11987654321'))); // nunca o telefone do cliente
  assert.equal((await prisma.outboundMessage.findUnique({ where: { key: `captacao-op:lead:${lead.id}` } })).state, 'SENT');
});

test('operador: modelo recusado (não retentável) cai no texto livre uma vez; os dois falhando → REVIEW', async () => {
  await criarCidade();
  const lead = await criarPedido();
  await processarCaptacao(lead.id);
  // Abre a janela de 24 h do operador (texto livre funciona) e recusa o modelo de forma não retentável.
  await prisma.contatoWhatsapp.create({ data: { whatsapp: '55' + OWNER_NAC, ultimaEntradaEm: new Date() } }).catch(() => {});
  graphMode = 'op_fail_4xx';
  await processarOutbox({ incluirRecrutamento: true });
  const envios = calls.filter((c) => c.host === 'graph.facebook.com');
  assert.ok(envios.some((c) => c.body.type === 'template')); // tentou o modelo
  assert.ok(envios.some((c) => c.body.type === 'text')); // caiu no texto livre
  assert.equal((await prisma.outboundMessage.findUnique({ where: { key: `captacao-op:lead:${lead.id}` } })).state, 'SENT');
});

test('operador: modelo recusado e janela fechada (texto livre também falha) → REVIEW, sem laço', async () => {
  await criarCidade();
  const lead = await criarPedido();
  await processarCaptacao(lead.id);
  // Janela do operador FECHADA (nenhuma entrada registrada): o texto livre fora da janela não vale.
  // Para o texto livre falhar no teste, derrubamos o envio de texto respondendo 400 do graph.
  graphMode = 'op_fail_4xx';
  const fetchOriginal = global.fetch;
  global.fetch = async (url, init) => {
    const u = new URL(url);
    if (u.hostname === 'graph.facebook.com' && u.pathname.endsWith('/messages')) {
      calls.push({ host: u.hostname, path: u.pathname, body: init && init.body ? JSON.parse(init.body) : null });
      return new Response(JSON.stringify({ error: { code: 131 } }), { status: 400 }); // tudo recusado
    }
    return fetchOriginal(url, init);
  };
  await processarOutbox({ incluirRecrutamento: true });
  global.fetch = fetchOriginal;
  assert.equal((await prisma.outboundMessage.findUnique({ where: { key: `captacao-op:lead:${lead.id}` } })).state, 'REVIEW');
});

test('recuperação única: captacao-msg em REVIEW (≤7 dias, pedido aberto) vira captacao-op uma vez só', async () => {
  await criarCidade();
  const lead = await criarPedido();
  await processarCaptacao(lead.id); // cria candidatos + captacao-op
  await prisma.outboundMessage.deleteMany({ where: { key: { startsWith: 'captacao-op:' } } }); // simula fase 15/16
  // Companheira legada em REVIEW, criada há 2 dias.
  await prisma.outboundMessage.create({ data: { key: `captacao-msg:lead:${lead.id}`, recipient: OWNER_NAC, kind: 'TEXT',
    payload: { text: 'legado' }, state: 'REVIEW', createdAt: new Date(Date.now() - 2 * 86400000) } });
  const r1 = await recuperarListaOperador();
  assert.equal(r1.recuperadas, 1);
  const op = await prisma.outboundMessage.findUnique({ where: { key: `captacao-op:lead:${lead.id}` } });
  assert.ok(op && op.kind === 'CAPTACAO_OP');
  assert.ok(op.payload.lista.includes('wa.me/55'));
  // A antiga foi marcada SENT (sai do conjunto de recuperação).
  assert.equal((await prisma.outboundMessage.findUnique({ where: { key: `captacao-msg:lead:${lead.id}` } })).state, 'SENT');
  // Segunda rodada: não repete para o mesmo pedido.
  const r2 = await recuperarListaOperador();
  assert.equal(r2.recuperadas, 0);
});

test('recuperação única: NÃO recupera companheira com mais de 7 dias nem pedido resolvido', async () => {
  await criarCidade();
  // (a) > 7 dias
  const velho = await criarPedido();
  await processarCaptacao(velho.id);
  await prisma.outboundMessage.deleteMany({ where: { key: { startsWith: 'captacao-op:' } } });
  await prisma.outboundMessage.create({ data: { key: `captacao-msg:lead:${velho.id}`, recipient: OWNER_NAC, kind: 'TEXT',
    payload: { text: 'legado' }, state: 'REVIEW', createdAt: new Date(Date.now() - 8 * 86400000) } });
  // (b) pedido resolvido (com entrega), companheira recente
  const resolvido = await criarPedido({ whatsapp: '11955550000' });
  await processarCaptacao(resolvido.id);
  await prisma.outboundMessage.deleteMany({ where: { key: { startsWith: 'captacao-op:' } } });
  const pro = await prisma.professional.create({ data: { nome: 'Pro', whatsapp: '62977776666', territorySlug: 'goiania-go', verifiedAt: new Date() } });
  await prisma.leadDelivery.create({ data: { leadId: resolvido.id, professionalId: pro.id, tipo: 'GRATIS', estado: 'ENTREGUE' } });
  await prisma.outboundMessage.create({ data: { key: `captacao-msg:lead:${resolvido.id}`, recipient: OWNER_NAC, kind: 'TEXT',
    payload: { text: 'legado' }, state: 'REVIEW', createdAt: new Date(Date.now() - 1 * 86400000) } });
  const r = await recuperarListaOperador();
  assert.equal(r.recuperadas, 0);
  assert.equal(await prisma.outboundMessage.count({ where: { key: { startsWith: 'captacao-op:' } } }), 0);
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

// --------------------------------------------------------------------------
// 11) Aviso ao operador x recrutamento automático (fase 22): não induzir contato em dobro
// --------------------------------------------------------------------------
const candMsg = (over) => ({ placeId: over.placeId || 'p', nome: over.nome || 'Negócio', telefone: over.telefone || '62991110000',
  celular: true, nota: 4.8, avaliacoes: 10, endereco: null, mapsUri: null, codigo: over.codigo || 'cod0abcd', conviteEstado: over.conviteEstado });

test('classificarEstadoConvite: status e estado do job mapeiam para enviado/em_fila/nenhum', () => {
  assert.equal(classificarEstadoConvite('interessado', undefined), 'enviado');
  assert.equal(classificarEstadoConvite('convidado', undefined), 'enviado');
  assert.equal(classificarEstadoConvite('sugerido', 'SENT'), 'enviado');
  assert.equal(classificarEstadoConvite('sugerido', 'DELIVERED'), 'enviado');
  assert.equal(classificarEstadoConvite('sugerido', 'PENDING', true), 'em_fila');
  assert.equal(classificarEstadoConvite('sugerido', 'PENDING', false), 'nenhum'); // recrutamento desligado → manual
  assert.equal(classificarEstadoConvite('sugerido', 'SENT', false), 'enviado'); // já saiu, independe da flag
  assert.equal(classificarEstadoConvite('convidado', 'REVIEW'), 'nenhum'); // falha no envio → manual
  assert.equal(classificarEstadoConvite('sugerido', undefined), 'nenhum');
});

test('listaCandidatosOperador: enviado/em fila sem wa.me nem código; manual mantém', () => {
  const l = convite.listaCandidatosOperador([
    candMsg({ placeId: 'p1', codigo: 'cod1', telefone: '62991110001', conviteEstado: 'enviado' }),
    candMsg({ placeId: 'p2', codigo: 'cod2', telefone: '62991110002', conviteEstado: 'em_fila' }),
    candMsg({ placeId: 'p3', codigo: 'cod3', telefone: '62991110003', conviteEstado: 'nenhum' }),
  ]);
  assert.ok(l.includes('convite automático enviado'));
  assert.ok(l.includes('convite automático em fila'));
  assert.ok(l.includes('código cod3'));
  assert.equal((l.match(/wa\.me\/55/g) || []).length, 1); // só o manual tem link
  assert.ok(!l.includes('cod1') && !l.includes('cod2')); // automáticos não expõem código de abordagem
});

test('listaCandidatosOperador: todos no automático ganham prefixo e nenhum wa.me', () => {
  const l = convite.listaCandidatosOperador([
    candMsg({ placeId: 'p1', codigo: 'cod1', telefone: '62991110001', conviteEstado: 'enviado' }),
    candMsg({ placeId: 'p2', codigo: 'cod2', telefone: '62991110002', conviteEstado: 'enviado' }),
  ]);
  assert.ok(l.startsWith('[Convite automático já enviado]'));
  assert.ok(!/wa\.me/.test(l));
});

test('mensagemOperador: todos no automático não pede CONTATADO nem "Nada foi enviado"', () => {
  const d = { servico: 'Construção de muro', cidade: 'Goiânia', uf: 'GO', tamanho: '84 m²' };
  const t = convite.mensagemOperador(d, [
    candMsg({ placeId: 'p1', codigo: 'cod1', telefone: '62991110001', conviteEstado: 'enviado' }),
    candMsg({ placeId: 'p2', codigo: 'cod2', telefone: '62991110002', conviteEstado: 'em_fila' }),
  ]);
  assert.ok(!/VOCÊ decide chamar/.test(t));
  assert.ok(!/Nada foi enviado/.test(t));
  assert.ok(!/CONTATADO/.test(t));
  assert.ok(/convite autom/i.test(t));
});

test('mensagemOperador: misto separa automáticos e manuais; CONTATADO só para os manuais', () => {
  const d = { servico: 'Construção de muro', cidade: 'Goiânia', uf: 'GO' };
  const t = convite.mensagemOperador(d, [
    candMsg({ placeId: 'p1', nome: 'Auto', codigo: 'cod1', telefone: '62991110001', conviteEstado: 'enviado' }),
    candMsg({ placeId: 'p2', nome: 'Manual', codigo: 'cod2', telefone: '62991110002', conviteEstado: 'nenhum' }),
  ]);
  assert.ok(/CONTATADO/.test(t)); // há manual
  assert.ok(t.includes('wa.me/5562991110002')); // link só do manual
  assert.ok(!t.includes('wa.me/5562991110001')); // o automático não tem link
  assert.ok(/não reabord/i.test(t));
});

test('mensagemOperador: nenhum automático mantém o texto manual de sempre', () => {
  const d = { servico: 'Construção de muro', cidade: 'Goiânia', uf: 'GO' };
  const t = convite.mensagemOperador(d, [candMsg({ placeId: 'p1', codigo: 'cod1', telefone: '62991110001' })]);
  assert.ok(/VOCÊ decide chamar/.test(t));
  assert.ok(/CONTATADO/.test(t));
});

test('montarListaOperadorAtualizada reflete o estado real: convidado→enviado, job PENDING→em fila, sugerido→manual', async () => {
  // Recrutamento ATIVO: job pendente conta como "em fila".
  Object.assign(process.env, { CAPTACAO_RECRUTAMENTO_HABILITADO: 'true', WHATSAPP_RECRUTAMENTO_PHONE_NUMBER_ID: 'recrut-phone' });
  await criarCidade();
  const lead = await criarPedido();
  const enviado = await criarCandidato({ placeId: 'pe', codigo: 'ggg1abcd', telefone: '62991110001', status: 'convidado', leadId: lead.id });
  const fila = await criarCandidato({ placeId: 'pf', codigo: 'ggg2abcd', telefone: '62991110002', status: 'sugerido', leadId: lead.id });
  const manual = await criarCandidato({ placeId: 'pm', codigo: 'ggg3abcd', telefone: '62991110003', status: 'sugerido', leadId: lead.id });
  await prisma.outboundMessage.create({ data: { key: `recrut:cand:${fila.id}`, recipient: fila.id, kind: 'RECRUTAMENTO', payload: { candidatoId: fila.id }, state: 'PENDING' } });
  const r = await montarListaOperadorAtualizada(lead.id, [enviado.id, fila.id, manual.id]);
  assert.ok(r && r.algumAutomatico && r.vazio === false);
  assert.ok(r.lista.includes('convite automático enviado'));
  assert.ok(r.lista.includes('convite automático em fila'));
  assert.ok(r.lista.includes('código ggg3abcd')); // só o manual
  assert.equal((r.lista.match(/wa\.me\/55/g) || []).length, 1);
});

test('montarListaOperadorAtualizada: recrutamento desligado deixa job pendente como manual (não "em fila")', async () => {
  // Env padrão do beforeEach: recrutamento DESLIGADO.
  await criarCidade();
  const lead = await criarPedido();
  const c = await criarCandidato({ placeId: 'pd', codigo: 'ddd1abcd', telefone: '62991110006', status: 'sugerido', leadId: lead.id });
  await prisma.outboundMessage.create({ data: { key: `recrut:cand:${c.id}`, recipient: c.id, kind: 'RECRUTAMENTO', payload: { candidatoId: c.id }, state: 'PENDING' } });
  const r = await montarListaOperadorAtualizada(lead.id, [c.id]);
  assert.ok(r && r.algumAutomatico === false); // desligado → manual
  assert.ok(r.lista.includes('wa.me/55') && r.lista.includes('código ddd1abcd'));
});

test('montarListaOperadorAtualizada: todos saíram/limparam → vazio=true (outbox cancela o aviso)', async () => {
  await criarCidade();
  const lead = await criarPedido();
  const saiu = await criarCandidato({ placeId: 'px', codigo: 'xxx1abcd', telefone: '62991110007', status: 'saiu', leadId: lead.id });
  const r = await montarListaOperadorAtualizada(lead.id, [saiu.id]);
  assert.ok(r && r.vazio === true);
});

test('montarListaOperadorAtualizada NÃO mistura candidato de outro pedido nem o telefone do cliente', async () => {
  await criarCidade();
  const lead = await criarPedido({ whatsapp: '62991119999' }); // telefone do cliente
  const original = await criarCandidato({ placeId: 'po1', codigo: 'ooo1abcd', telefone: '62991110008', status: 'sugerido', leadId: lead.id });
  // Candidato de OUTRO pedido, mesma cidade/serviço, e um com o telefone do cliente — não podem entrar.
  await criarCandidato({ placeId: 'po2', codigo: 'ooo2abcd', telefone: '62991110009', status: 'sugerido' });
  await criarCandidato({ placeId: 'po3', codigo: 'ooo3abcd', telefone: '62991119999', status: 'sugerido' });
  const r = await montarListaOperadorAtualizada(lead.id, [original.id]);
  assert.ok(r && !r.vazio);
  assert.ok(r.lista.includes('código ooo1abcd'));
  assert.ok(!r.lista.includes('ooo2abcd') && !r.lista.includes('ooo3abcd'));
  assert.ok(!r.lista.includes('62991119999')); // nunca o telefone do cliente
});

test('CAPTACAO_OP no envio: aviso reflete convite automático enviado e não induz abordagem manual', async () => {
  await criarCidade();
  const lead = await criarPedido();
  const cand = await criarCandidato({ placeId: 'pc', codigo: 'hhh2abcd', telefone: '62991110005', status: 'convidado', leadId: lead.id });
  await prisma.outboundMessage.create({ data: { key: `captacao-op:lead:${lead.id}`, recipient: OWNER_NAC, kind: 'CAPTACAO_OP',
    payload: { leadId: lead.id, servico: 'Construção de muro', cidadeUf: 'Goiânia/GO', lista: '1) X, wa.me/5562991110005, código hhh2abcd', painelUrl: 'http://x/admin/painel', texto: 'manual', candidatoIds: [cand.id] }, state: 'PENDING' } });
  await processarOutbox({ incluirRecrutamento: true });
  const envio = calls.find((c) => c.host === 'graph.facebook.com' && c.body && c.body.type === 'template' && String(c.body.template.name).startsWith('captacao_candidatos'));
  assert.ok(envio);
  const lista = envio.body.template.components[0].parameters[2].text;
  assert.ok(lista.includes('convite automático'));
  assert.ok(!lista.includes('wa.me/5562991110005')); // não induz contato em dobro
  assert.equal((await prisma.outboundMessage.findUnique({ where: { key: `captacao-op:lead:${lead.id}` } })).state, 'SENT');
});

// --------------------------------------------------------------------------
// 12) Cobertura: pedido origem "calculadora" dispara captação (ao contrário de link_pedreiro)
// --------------------------------------------------------------------------
test('pedido origem calculadora sem profissional apto dispara enfileirarCaptacao; link_pedreiro não capta', async () => {
  await criarCidade();
  const calc = await criarPedido({ origem: 'calculadora' });
  await prisma.outboundMessage.create({ data: { key: `alert:lead:${calc.id}`, recipient: OWNER, kind: 'ALERT',
    payload: { leadId: calc.id, city: 'Goiânia/GO', summary: 'Construção de muro em Goiânia' } } });
  await processarOutbox();
  assert.ok(await prisma.outboundMessage.findUnique({ where: { key: `captacao:lead:${calc.id}` } })); // CAPTACAO enfileirado
  // Contato próprio (/ir): origem link_pedreiro nunca gera captação.
  const prop = await criarPedido({ whatsapp: '11955559999', origem: 'link_pedreiro' });
  assert.equal((await processarCaptacao(prop.id)).motivo, 'pedido_nao_apto');
});
