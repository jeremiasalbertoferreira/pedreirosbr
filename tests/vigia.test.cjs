/* eslint-disable @typescript-eslint/no-require-imports -- Harness CJS instala transpiler antes de carregar os módulos TS/TSX. */
// Vigilância própria e ativação por demanda.
//  - alerta fora do WhatsApp (e-mail): desligado por padrão, uma vez por chave, falha libera a reserva;
//  - sonda do WhatsApp: classifica a recusa da Meta, avisa por e-mail na falha e na volta, respeita a cadência;
//  - validade do token: avisa antes de vencer, uma vez por faixa;
//  - /api/health e /api/internal/operations mostram o estado, sem dado pessoal;
//  - monitor de qualidade: o aviso também sai por e-mail com a janela do operador fechada;
//  - vitrine de anúncios no modo "demanda": liga sozinha no limiar, trava ligada, a variável vence a trava;
//  - espaço vazio: aviso da casa só em cidade com demanda, sem rótulo de patrocinado, nunca no lugar de peça paga.
// Rede 100% simulada. Banco descartável local.
const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

const testUrl = new URL(process.env.TEST_DATABASE_URL || 'postgresql://invalid');
if (testUrl.hostname !== '127.0.0.1' || testUrl.pathname !== '/pedreirosbr_safety') {
  throw new Error('TEST_DATABASE_URL deve apontar para 127.0.0.1/pedreirosbr_safety');
}
process.env.DATABASE_URL = testUrl.href;
process.env.OFICIO_SLUG = 'pedreiro';
for (const ext of ['.ts', '.tsx']) require.extensions[ext] = (mod, file) => {
  mod._compile(ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true,
  } }).outputText, file);
};

const { NextRequest } = require('next/server');
const { prisma } = require('../src/lib/db.ts');
const externo = require('../src/lib/alerta-externo.ts');
const sonda = require('../src/lib/metricas/whatsapp-sonda.ts');
const { monitorarQualidadeWhatsapp, carregarQualidadeWhatsapp } = require('../src/lib/metricas/whatsapp-qualidade.ts');
const health = require('../src/app/api/health/route.ts');
const operations = require('../src/app/api/internal/operations/route.ts');
const jobs = require('../src/app/api/internal/jobs/route.ts');
const adsConfig = require('../src/lib/anuncios/config.ts');
const ativacao = require('../src/lib/anuncios/ativacao.ts');
const servirRoute = require('../src/app/api/anuncios/servir/route.ts');
const { aplicarLancamento } = require('../src/lib/anuncios/saldo.ts');
const { EspacoAnuncioDisponivel } = require('../src/components/PecaAnuncio.tsx');

const PHONE = 'test-phone';
const OWNER = '5511988887777';
const ENVS = ['ALERTA_EMAIL_API_KEY', 'ALERTA_EMAIL_DE', 'ALERTA_EMAIL_PARA', 'ALERTA_EMAIL_API_URL', 'WHATSAPP_SONDA_MINUTOS',
  'WHATSAPP_SONDA_FALHAS_ALERTA', 'WHATSAPP_TOKEN_DIAS_AVISO', 'ADS_HABILITADO', 'ADS_DEMANDA_CIDADES_MIN', 'ADS_ESPACO_VAZIO_HABILITADO',
  'ADS_SEGREDO', 'ADS_API_HABILITADA', 'OWNER_ALERT_WHATSAPP', 'WHATSAPP_WABA_ID', 'GOOGLE_PLACES_API_KEY'];

let emails, graph, emailStatus;
function json(data, status = 200) { return new Response(JSON.stringify(data), { status }); }
function ligarEmail() {
  Object.assign(process.env, { ALERTA_EMAIL_API_KEY: 're_test_key', ALERTA_EMAIL_DE: 'PedreirosBR <alertas@mail.example.com>', ALERTA_EMAIL_PARA: 'dono@example.com' });
}

async function limpar() {
  await prisma.anuncioEvento.deleteMany();
  await prisma.anuncioMetricaDia.deleteMany();
  await prisma.anuncioLancamento.deleteMany();
  await prisma.anuncioRecarga.deleteMany();
  await prisma.anuncioCampanha.deleteMany();
  await prisma.anuncioCriativo.deleteMany();
  await prisma.anunciante.deleteMany();
  await prisma.celulaEvento.deleteMany();
  await prisma.celula.deleteMany();
  await prisma.outboundMessage.deleteMany();
  await prisma.contatoWhatsapp.deleteMany();
  await prisma.systemState.deleteMany();
}

beforeEach(async () => {
  await limpar();
  for (const k of ENVS) delete process.env[k];
  Object.assign(process.env, { WHATSAPP_TOKEN: 'test-token', WHATSAPP_PHONE_NUMBER_ID: PHONE, INTERNAL_JOB_TOKEN: 'job-token' });
  emails = []; emailStatus = 200;
  // graph.sonda / graph.token: função que devolve Response ou lança (erro de rede).
  graph = {
    sondas: 0, tokens: 0,
    sonda: () => json({ id: PHONE, status: 'CONNECTED' }),
    token: () => json({ data: { is_valid: true, expires_at: 0 } }),
    numero: { quality_rating: 'GREEN', messaging_limit_tier: 'TIER_1K', status: 'CONNECTED' },
    modelos: [{ name: 'novo_lead', status: 'APPROVED', category: 'UTILITY' }],
  };
  global.fetch = async (url, init = {}) => {
    const u = new URL(url);
    if (u.hostname === 'api.resend.com') {
      assert.equal(u.pathname, '/emails');
      assert.equal(init.method, 'POST');
      emails.push({ auth: init.headers.Authorization, body: JSON.parse(init.body) });
      return json({ id: 'email-' + emails.length }, emailStatus);
    }
    assert.equal(u.hostname, 'graph.facebook.com', 'rede não permitida no teste: ' + u.hostname);
    assert.equal(init.headers.Authorization, 'Bearer test-token');
    if (u.pathname.endsWith('/debug_token')) { graph.tokens++; assert.equal(u.searchParams.get('input_token'), 'test-token'); return graph.token(); }
    if (u.pathname.endsWith('/message_templates')) return json({ data: graph.modelos });
    if (u.searchParams.get('fields') === 'id,status') { graph.sondas++; return graph.sonda(); }
    return json(graph.numero);
  };
  adsConfig.definirAtivacaoAdsPorDemanda(false);
  await carregarQualidadeWhatsapp(prisma);
});
after(async () => { await prisma.$disconnect(); });

const T0 = new Date('2026-12-31T12:00:00.000Z');
const mais = (min) => new Date(T0.getTime() + min * 60000);

// ---------------------------------------------------------------- alerta fora do WhatsApp

test('e-mail de alerta: desligado por padrão e com configuração inválida não chama a rede', async () => {
  assert.equal(externo.alertaExternoConfigurado(), false);
  assert.equal(await externo.alertarForaDoWhatsappUmaVez(prisma, 'k1', 'Assunto', 'Texto'), 'desligado');
  const base = { ALERTA_EMAIL_API_KEY: 'k', ALERTA_EMAIL_DE: 'a@b.com', ALERTA_EMAIL_PARA: 'c@d.com' };
  assert.ok(externo.configAlertaExterno(base));
  assert.equal(externo.configAlertaExterno({ ...base, ALERTA_EMAIL_API_KEY: '' }), null);
  assert.equal(externo.configAlertaExterno({ ...base, ALERTA_EMAIL_PARA: 'sem-arroba' }), null);
  assert.equal(externo.configAlertaExterno({ ...base, ALERTA_EMAIL_PARA: 'a@b.com,c@d.com,e@f.com,g@h.com' }), null, 'no máximo 3 destinatários');
  assert.equal(externo.configAlertaExterno({ ...base, ALERTA_EMAIL_DE: 'sem remetente' }), null);
  assert.equal(externo.configAlertaExterno({ ...base, ALERTA_EMAIL_API_URL: 'http://inseguro.example.com/emails' }), null, 'só https');
  assert.equal(externo.configAlertaExterno({ ...base, ALERTA_EMAIL_API_URL: 'nao é url' }), null);
  assert.equal(emails.length, 0);
});

test('e-mail de alerta: formato do Resend, uma vez por chave, e falha libera a reserva para tentar de novo', async () => {
  ligarEmail();
  assert.equal(await externo.alertarForaDoWhatsappUmaVez(prisma, 'chave-a', 'Assunto A', 'Texto A'), 'enviado');
  assert.equal(emails.length, 1);
  assert.equal(emails[0].auth, 'Bearer re_test_key');
  assert.deepEqual(emails[0].body, { from: 'PedreirosBR <alertas@mail.example.com>', to: ['dono@example.com'], subject: '[PedreirosBR] Assunto A', text: 'Texto A' });
  assert.equal(await externo.alertarForaDoWhatsappUmaVez(prisma, 'chave-a', 'Assunto A', 'Texto A'), 'repetido');
  assert.equal(emails.length, 1, 'a mesma chave não manda de novo');

  emailStatus = 500;
  assert.equal(await externo.alertarForaDoWhatsappUmaVez(prisma, 'chave-b', 'B', 'B'), 'falhou');
  assert.equal(await prisma.systemState.count({ where: { key: externo.ALERTA_EXTERNO_PREFIXO + 'chave-b' } }), 0, 'reserva desfeita');
  emailStatus = 200;
  assert.equal(await externo.alertarForaDoWhatsappUmaVez(prisma, 'chave-b', 'B', 'B'), 'enviado');
  assert.equal(emails.length, 3);
});

test('e-mail de alerta: reservas com mais de 30 dias são apagadas; as outras chaves do sistema ficam', async () => {
  ligarEmail();
  await externo.alertarForaDoWhatsappUmaVez(prisma, 'velha', 'x', 'y');
  await externo.alertarForaDoWhatsappUmaVez(prisma, 'nova', 'x', 'y');
  await prisma.systemState.create({ data: { key: 'jobs:lastRunAt', value: 'x' } });
  await prisma.$executeRaw`UPDATE "SystemState" SET "updatedAt" = now() - interval '40 days' WHERE "key" IN (${externo.ALERTA_EXTERNO_PREFIXO + 'velha'}, 'jobs:lastRunAt')`;
  assert.equal(await externo.limparAlertasExternosAntigos(prisma), 1);
  assert.equal(await prisma.systemState.count({ where: { key: externo.ALERTA_EXTERNO_PREFIXO + 'nova' } }), 1);
  assert.equal(await prisma.systemState.count({ where: { key: 'jobs:lastRunAt' } }), 1);
});

// ---------------------------------------------------------------- sonda do WhatsApp

test('sonda: classifica as respostas da Meta em motivos estáveis', () => {
  const c = sonda.classificarRespostaSonda;
  assert.equal(c(200, { id: '1', status: 'CONNECTED' }), 'ok');
  assert.equal(c(200, { id: '1', status: 'FLAGGED' }), 'ok', 'FLAGGED ainda envia; o monitor diário avisa a mudança');
  assert.equal(c(200, { id: '1', status: 'DISCONNECTED' }), 'numero_desconectado');
  assert.equal(c(200, { id: '1', status: 'BANNED' }), 'numero_banido');
  assert.equal(c(401, { error: { code: 190 } }), 'token_invalido');
  assert.equal(c(400, { error: { code: 190 } }), 'token_invalido');
  assert.equal(c(400, { error: { code: 100 } }), 'numero_inacessivel');
  assert.equal(c(403, { error: { code: 200 } }), 'sem_permissao');
  assert.equal(c(429, { error: { code: 4 } }), 'limite_meta');
  assert.equal(c(503, null), 'meta_indisponivel');
  assert.equal(c(418, null), 'http_418');
});

test('sonda: Meta respondendo → estado ok, /api/health mostra "ok" e nenhum e-mail sai', async () => {
  ligarEmail();
  assert.equal((await (await health.GET()).json()).whatsapp, 'nao_verificado');
  const e = await sonda.sondarWhatsapp(prisma, new Date());
  assert.equal(e.ok, true);
  assert.equal(e.motivo, 'ok');
  const h = await health.GET();
  assert.equal(h.status, 200);
  const corpo = await h.json();
  assert.equal(corpo.ok, true);
  assert.equal(corpo.whatsapp, 'ok');
  assert.deepEqual(Object.keys(corpo).sort(), ['ok', 'whatsapp', 'worker', 'workerMinutosDesdeUltimaExecucao'], 'health não expõe motivo nem data');
  assert.equal(emails.length, 0);
});

test('sonda: token recusado → avisa por e-mail na primeira falha, não repete, e avisa a volta uma vez', async () => {
  ligarEmail();
  graph.sonda = () => json({ error: { code: 190, message: 'expired' } }, 401);
  const f1 = await sonda.sondarWhatsapp(prisma, T0);
  assert.equal(f1.ok, false);
  assert.equal(f1.motivo, 'token_invalido');
  assert.equal(f1.alertado, true);
  assert.equal(emails.length, 1);
  assert.match(emails[0].body.subject, /WhatsApp parou de responder/);
  assert.match(emails[0].body.text, /token_invalido/);
  assert.match(emails[0].body.text, /WHATSAPP_TOKEN/);
  assert.doesNotMatch(emails[0].body.text, /test-token/, 'o token nunca vai no e-mail');

  const f2 = await sonda.sondarWhatsapp(prisma, mais(15));
  assert.equal(f2.falhasSeguidas, 2);
  assert.equal(f2.falhandoDesde, T0.toISOString(), 'guarda quando a falha começou');
  assert.equal(emails.length, 1, 'a mesma falha não gera segundo e-mail');
  const h = await (await health.GET()).json();
  assert.equal(h.ok, true, 'health continua 200/ok: falha do WhatsApp não reinicia o container');

  graph.sonda = () => json({ id: PHONE, status: 'CONNECTED' });
  const volta = await sonda.sondarWhatsapp(prisma, mais(30));
  assert.equal(volta.ok, true);
  assert.equal(emails.length, 2);
  assert.match(emails[1].body.subject, /voltou a responder/);
  await sonda.sondarWhatsapp(prisma, mais(45));
  assert.equal(emails.length, 2, 'a volta é avisada uma vez só');
});

test('sonda: número movido para outra conta (código 100) avisa na hora, com a orientação da migração', async () => {
  ligarEmail();
  graph.sonda = () => json({ error: { code: 100, error_subcode: 33 } }, 400);
  const e = await sonda.sondarWhatsapp(prisma, T0);
  assert.equal(e.motivo, 'numero_inacessivel');
  assert.equal(emails.length, 1);
  assert.match(emails[0].body.text, /WHATSAPP_PHONE_NUMBER_ID/);
});

test('sonda: falha passageira (rede) só avisa depois de N seguidas; uma resposta boa zera a contagem', async () => {
  ligarEmail();
  graph.sonda = () => { throw new Error('ECONNRESET'); };
  const a = await sonda.sondarWhatsapp(prisma, T0);
  assert.equal(a.motivo, 'erro_rede');
  assert.equal(emails.length, 0, 'um soluço de rede não avisa');
  graph.sonda = () => json({ id: PHONE, status: 'CONNECTED' });
  await sonda.sondarWhatsapp(prisma, mais(15));
  assert.equal(emails.length, 0, 'voltou sem ter avisado: não manda "voltou"');
  graph.sonda = () => { throw new Error('ECONNRESET'); };
  await sonda.sondarWhatsapp(prisma, mais(30));
  assert.equal(emails.length, 0);
  const b = await sonda.sondarWhatsapp(prisma, mais(45));
  assert.equal(b.falhasSeguidas, 2);
  assert.equal(emails.length, 1, 'duas seguidas → avisa');
});

test('sonda: sem e-mail configurado a falha fica registrada e o aviso sai quando o e-mail for ligado', async () => {
  graph.sonda = () => json({ error: { code: 190 } }, 401);
  const a = await sonda.sondarWhatsapp(prisma, T0);
  assert.equal(a.alertado, false);
  ligarEmail();
  const b = await sonda.sondarWhatsapp(prisma, mais(15));
  assert.equal(b.alertado, true);
  assert.equal(emails.length, 1);
});

test('sonda: /api/health diz "falha" com sondagem recente, "nao_verificado" com sondagem velha e "nao_configurado" sem WhatsApp', async () => {
  graph.sonda = () => json({ error: { code: 190 } }, 401);
  await sonda.sondarWhatsapp(prisma, new Date());
  assert.equal((await (await health.GET()).json()).whatsapp, 'falha');
  await sonda.sondarWhatsapp(prisma, new Date(Date.now() - 3 * 3600000));
  assert.equal((await (await health.GET()).json()).whatsapp, 'nao_verificado');
  delete process.env.WHATSAPP_TOKEN;
  assert.equal((await (await health.GET()).json()).whatsapp, 'nao_configurado');
  assert.equal(await sonda.sondarWhatsapp(prisma, new Date()), null, 'sem WhatsApp configurado a sonda não chama a rede');
});

test('sonda no worker: respeita o intervalo e confere o token uma vez por dia', async () => {
  const r1 = await sonda.sondarWhatsappSeDevido(prisma, T0);
  assert.deepEqual(r1, { sondou: true, conferiuToken: true });
  const r2 = await sonda.sondarWhatsappSeDevido(prisma, mais(1));
  assert.deepEqual(r2, { sondou: false, conferiuToken: false }, 'um minuto depois não repete');
  const r3 = await sonda.sondarWhatsappSeDevido(prisma, mais(15));
  assert.deepEqual(r3, { sondou: true, conferiuToken: false });
  assert.equal(graph.sondas, 2);
  assert.equal(graph.tokens, 1);
  const r4 = await sonda.sondarWhatsappSeDevido(prisma, mais(24 * 60));
  assert.equal(r4.conferiuToken, true);
  process.env.WHATSAPP_SONDA_MINUTOS = '2'; // fora da faixa (mínimo 5) → padrão 15
  assert.equal(sonda.sondaIntervaloMin(), 15);
});

test('worker: roda a sonda, guarda o estado e nunca quebra quando a Meta está fora', async () => {
  graph.sonda = () => { throw new Error('ECONNRESET'); };
  graph.token = () => { throw new Error('ECONNRESET'); };
  const resp = await jobs.POST(new NextRequest('http://localhost/api/internal/jobs', { method: 'POST', headers: { authorization: 'Bearer job-token' } }));
  assert.equal(resp.status, 200);
  const estado = await sonda.lerEstadoSonda(prisma);
  assert.equal(estado.ok, false);
  assert.equal(estado.motivo, 'erro_rede');
  assert.equal((await (await health.GET()).json()).worker, 'ok');
});

// ---------------------------------------------------------------- validade do token

test('token: avisa por e-mail quando faltam poucos dias, uma vez por faixa, e de novo com 2 dias', async () => {
  ligarEmail();
  const vence = new Date(T0.getTime() + 5 * 86400000 + 3600000);
  graph.token = () => json({ data: { is_valid: true, expires_at: Math.floor(vence.getTime() / 1000) } });
  const e = await sonda.verificarValidadeToken(prisma, T0);
  assert.equal(e.diasRestantes, 5);
  assert.equal(emails.length, 1);
  assert.match(emails[0].body.subject, /vence em 5 dia/);
  await sonda.verificarValidadeToken(prisma, mais(24 * 60));
  assert.equal(emails.length, 1, 'mesma faixa não repete');
  await sonda.verificarValidadeToken(prisma, mais(4 * 24 * 60));
  assert.equal(emails.length, 2, 'com 2 dias ou menos sai o segundo aviso');
  assert.match(emails[1].body.subject, /vence em 1 dia/);
});

test('token: sem vencimento, longe do vencimento ou resposta inesperada → nenhum aviso', async () => {
  ligarEmail();
  const naoVence = await sonda.verificarValidadeToken(prisma, T0);
  assert.equal(naoVence.expiraEm, null);
  graph.token = () => json({ data: { is_valid: true, expires_at: Math.floor(T0.getTime() / 1000) + 40 * 86400 } });
  assert.equal((await sonda.verificarValidadeToken(prisma, T0)).diasRestantes, 40);
  graph.token = () => json({ error: { code: 100 } }, 400);
  assert.equal(await sonda.verificarValidadeToken(prisma, T0), null);
  graph.token = () => json({ data: { algo: 'diferente' } });
  assert.equal(await sonda.verificarValidadeToken(prisma, T0), null, 'formato inesperado: silêncio, não alarme falso');
  assert.equal((await sonda.lerEstadoToken(prisma)).diasRestantes, 40, 'mantém a última leitura válida');
  assert.equal(emails.length, 0);
});

// ---------------------------------------------------------------- diagnóstico e monitor

test('diagnóstico autenticado mostra sonda, token, tráfego e anúncios — sem telefone', async () => {
  ligarEmail();
  graph.sonda = () => json({ error: { code: 190 } }, 401);
  await sonda.sondarWhatsapp(prisma, new Date());
  await prisma.contatoWhatsapp.create({ data: { whatsapp: '5511999990001', ultimaEntradaEm: new Date() } });
  await prisma.outboundMessage.create({ data: { key: 'k-ok', recipient: '11999990001', kind: 'TEXT', payload: { text: 'oi' }, state: 'SENT' } });
  await prisma.outboundMessage.create({ data: { key: 'k-rev', recipient: '11999990002', kind: 'TEXT', payload: { text: 'oi' }, state: 'REVIEW' } });
  const semToken = await operations.GET(new NextRequest('http://localhost/api/internal/operations'));
  assert.equal(semToken.status, 403);
  const resp = await operations.GET(new NextRequest('http://localhost/api/internal/operations', { headers: { authorization: 'Bearer job-token' } }));
  assert.equal(resp.status, 200);
  const texto = await resp.text();
  const d = JSON.parse(texto);
  assert.equal(d.whatsapp.situacao, 'falha');
  assert.equal(d.whatsapp.sonda.motivo, 'token_invalido');
  assert.equal(d.whatsapp.emRevisao24h, 1);
  assert.ok(d.whatsapp.ultimaMensagemRecebida);
  assert.ok(d.whatsapp.ultimoEnvioAceito);
  assert.equal(d.whatsapp.alertaPorEmailConfigurado, true);
  assert.deepEqual(d.anuncios, { modo: 'desligado', ligado: false, cidadesComDemanda: 0, minimoParaLigar: 10, ligadoPorDemandaDesde: null, espacoVazioSeAnuncia: false });
  assert.doesNotMatch(texto, /5511999990001|test-token|re_test_key|dono@example\.com/);
});

test('teste do alerta por e-mail pelo operador: exige token, avisa quando não está configurado e envia mensagem fixa', async () => {
  const post = (auth) => operations.POST(new NextRequest('http://localhost/api/internal/operations', {
    method: 'POST', headers: { 'content-type': 'application/json', ...(auth ? { authorization: auth } : {}) }, body: JSON.stringify({ acao: 'testar_alerta_email' }) }));
  assert.equal((await post(null)).status, 403);
  const semConfig = await post('Bearer job-token');
  assert.equal(semConfig.status, 400);
  assert.equal((await semConfig.json()).error, 'alerta_email_nao_configurado');
  ligarEmail();
  const ok = await post('Bearer job-token');
  assert.equal(ok.status, 200);
  assert.equal(emails.length, 1);
  assert.match(emails[0].body.subject, /Teste do alerta por e-mail/);
  emailStatus = 403;
  const recusado = await post('Bearer job-token');
  assert.equal(recusado.status, 502);
  assert.equal((await recusado.json()).error, 'envio_recusado');
});

test('monitor de qualidade: modelo rejeitado avisa por e-mail mesmo com a janela do operador fechada', async () => {
  ligarEmail();
  process.env.OWNER_ALERT_WHATSAPP = OWNER;
  await monitorarQualidadeWhatsapp(prisma, T0);
  assert.equal(emails.length, 0, 'primeira leitura sem problema não avisa');
  graph.modelos = [{ name: 'novo_lead', status: 'APPROVED', category: 'UTILITY' }, { name: 'aviso_operador', status: 'REJECTED', category: 'UTILITY' }];
  await monitorarQualidadeWhatsapp(prisma, mais(24 * 60));
  assert.equal(emails.length, 1);
  assert.match(emails[0].body.text, /aviso_operador \(REJECTED\)/);
  assert.equal(await prisma.outboundMessage.count(), 0, 'janela fechada: nada vai pelo WhatsApp, o e-mail é o que chega');
  await monitorarQualidadeWhatsapp(prisma, mais(24 * 60 + 5));
  assert.equal(emails.length, 1, 'sem mudança, sem novo aviso');
});

// ---------------------------------------------------------------- vitrine de anúncios por demanda

async function celulas(estados) {
  const cidades = ['sao-paulo-sp', 'curitiba-pr', 'fortaleza-ce', 'salvador-ba', 'recife-pe'];
  await prisma.celulaEvento.deleteMany();
  await prisma.celula.deleteMany();
  for (let i = 0; i < estados.length; i++) await prisma.celula.create({ data: { territorySlug: cidades[i], oficio: 'pedreiro', estado: estados[i] } });
}

test('anúncios: ADS_HABILITADO aceita true, demanda ou desligado; valor desconhecido desliga', () => {
  assert.equal(adsConfig.modoAds({}), 'desligado');
  assert.equal(adsConfig.modoAds({ ADS_HABILITADO: 'true' }), 'ligado');
  assert.equal(adsConfig.modoAds({ ADS_HABILITADO: ' Demanda ' }), 'demanda');
  assert.equal(adsConfig.modoAds({ ADS_HABILITADO: 'talvez' }), 'desligado');
  assert.equal(adsConfig.adsHabilitado({ ADS_HABILITADO: 'demanda' }), false, 'modo demanda nasce desligado');
  assert.equal(adsConfig.adsHabilitado({ ADS_HABILITADO: 'true' }), true);
  assert.equal(adsConfig.adsDemandaCidadesMin({ ADS_DEMANDA_CIDADES_MIN: '0' }), 10, 'fora da faixa → padrão');
  assert.equal(adsConfig.adsDemandaCidadesMin({ ADS_DEMANDA_CIDADES_MIN: '3' }), 3);
});

test('anúncios por demanda: fica desligado abaixo do limiar, liga sozinho no limiar e avisa o dono uma vez', async () => {
  ligarEmail();
  Object.assign(process.env, { ADS_HABILITADO: 'demanda', ADS_DEMANDA_CIDADES_MIN: '3' });
  await celulas(['DEMANDA', 'IGNICAO', 'FECHADA', 'DORMENTE']);
  const antes = await ativacao.avaliarAtivacaoAds(prisma, T0);
  assert.deepEqual(antes, { modo: 'demanda', ligado: false, cidades: 2 }, 'FECHADA e DORMENTE não contam');
  assert.equal(adsConfig.adsHabilitado(), false);
  assert.equal(emails.length, 0);

  await celulas(['DEMANDA', 'IGNICAO', 'LIQUIDA']);
  const depois = await ativacao.avaliarAtivacaoAds(prisma, T0);
  assert.deepEqual(depois, { modo: 'demanda', ligado: true, cidades: 3 });
  assert.equal(adsConfig.adsHabilitado(), true);
  assert.equal(adsConfig.adsApiHabilitada(), false, 'a API/MCP continua exigindo a própria flag');
  assert.equal(emails.length, 1);
  assert.match(emails[0].body.subject, /vitrine de anúncios ligou sozinha/);
  await ativacao.avaliarAtivacaoAds(prisma, mais(1));
  assert.equal(emails.length, 1, 'avisa uma vez só');
});

test('anúncios por demanda: ligou, fica ligado mesmo se a demanda cair; a variável false sempre desliga', async () => {
  Object.assign(process.env, { ADS_HABILITADO: 'demanda', ADS_DEMANDA_CIDADES_MIN: '2' });
  await celulas(['DEMANDA', 'DEMANDA']);
  await ativacao.avaliarAtivacaoAds(prisma, T0);
  assert.equal(adsConfig.adsHabilitado(), true);

  await celulas(['FECHADA']);
  await ativacao.avaliarAtivacaoAds(prisma, mais(24 * 60));
  assert.equal(adsConfig.adsHabilitado(), true, 'trava: anunciante que pagou não some porque a contagem oscilou');

  // Restart frio: o cache volta desligado até o worker recarregar do banco.
  adsConfig.definirAtivacaoAdsPorDemanda(false);
  assert.equal(adsConfig.adsHabilitado(), false);
  assert.equal(await ativacao.carregarAtivacaoAds(prisma), true);

  process.env.ADS_HABILITADO = 'false';
  assert.equal(adsConfig.adsHabilitado(), false, 'ADS_HABILITADO=false vence a trava');
  process.env.ADS_HABILITADO = 'true';
  assert.equal(adsConfig.adsHabilitado(), true);
});

test('anúncios: no modo manual (true/false) a avaliação por demanda não grava nem liga nada', async () => {
  await celulas(['DEMANDA', 'DEMANDA', 'DEMANDA', 'DEMANDA', 'DEMANDA']);
  process.env.ADS_DEMANDA_CIDADES_MIN = '1';
  assert.deepEqual(await ativacao.avaliarAtivacaoAds(prisma, T0), { modo: 'desligado', ligado: false, cidades: null });
  assert.equal(await prisma.systemState.count({ where: { key: ativacao.ADS_ATIVACAO_KEY } }), 0);
  assert.equal((await servir('posicao=cidade&cidade=curitiba-pr')).status, 204);
});

// ---------------------------------------------------------------- espaço vazio

function servir(q) { return servirRoute.GET(new NextRequest('http://localhost/api/anuncios/servir?' + q)); }

test('espaço vazio: aviso da casa só com a flag, só na posição cidade e só em cidade com demanda', async () => {
  Object.assign(process.env, { ADS_HABILITADO: 'true', ADS_SEGREDO: 'segredo-teste' });
  await celulas(['FECHADA', 'DEMANDA']); // sao-paulo-sp fechada, curitiba-pr com demanda
  assert.equal((await servir('posicao=cidade&cidade=curitiba-pr')).status, 204, 'flag desligada (padrão): continua vazio');

  process.env.ADS_ESPACO_VAZIO_HABILITADO = 'true';
  const r = await servir('posicao=cidade&cidade=curitiba-pr');
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('cache-control'), 'no-store');
  const d = await r.json();
  assert.equal(d.casa, true);
  assert.match(d.titulo, /Curitiba/);
  assert.equal(d.urlClique, '/anuncie');
  assert.equal(d.tokenImpressao, undefined, 'sem token: não conta impressão nem clique');
  assert.equal((await servir('posicao=cidade&cidade=sao-paulo-sp')).status, 204, 'cidade sem demanda: vazio');
  assert.equal((await servir('posicao=cidade&cidade=fortaleza-ce')).status, 204, 'cidade sem célula: vazio');
  assert.equal((await servir('posicao=materiais&cidade=curitiba-pr&servico=reboco')).status, 204, 'outras posições: vazio');
  assert.equal(await prisma.anuncioEvento.count(), 0);

  process.env.ADS_HABILITADO = 'false';
  assert.equal((await servir('posicao=cidade&cidade=curitiba-pr')).status, 204, 'vitrine desligada: nada, nem o aviso da casa');
});

test('espaço vazio: nunca aparece no lugar de uma peça paga', async () => {
  Object.assign(process.env, { ADS_HABILITADO: 'true', ADS_SEGREDO: 'segredo-teste', ADS_ESPACO_VAZIO_HABILITADO: 'true' });
  await celulas(['FECHADA', 'DEMANDA']);
  const an = await prisma.anunciante.create({ data: {
    codigo: 'an-vigia', cnpj: '10000000000199', razaoSocial: 'Empresa Vigia', nomeExibicao: 'Loja Vigia', emailContato: 'v@ex.com',
    whatsappResponsavel: '11999991234', categoria: 'materiais-construcao', status: 'ATIVO', verificadoEm: new Date(),
    termosVersao: '2026-12-15', termosAceitosEm: new Date(),
  } });
  await aplicarLancamento({ anuncianteId: an.id, tipo: 'CREDITO_RECARGA', valorCentavos: 10000, referencia: 'seed:vigia' });
  const cr = await prisma.anuncioCriativo.create({ data: {
    codigo: 'cr-vigia', anuncianteId: an.id, titulo: 'Material de obra', texto: 'Cimento e areia com entrega.', chamada: 'Ver ofertas',
    destinoTipo: 'site', destinoUrl: 'https://loja.example.com', status: 'APROVADO',
  } });
  await prisma.anuncioCampanha.create({ data: {
    codigo: 'cp-vigia', anuncianteId: an.id, criativoId: cr.id, tipo: 'CPC', nome: 'Teste', status: 'ATIVA', posicoes: ['cidade'],
    lanceCentavos: 100, orcamentoDiarioCentavos: 1000,
  } });
  const r = await servir('posicao=cidade&cidade=curitiba-pr');
  assert.equal(r.status, 200);
  const d = await r.json();
  assert.equal(d.casa, undefined);
  assert.equal(d.nomeAnunciante, 'Loja Vigia');
  assert.ok(d.tokenImpressao);
});

test('espaço vazio: o aviso é da casa — sem "Patrocinado", sem rel=sponsored, link interno na mesma aba', () => {
  const html = renderToStaticMarkup(React.createElement(EspacoAnuncioDisponivel, { peca: {
    titulo: 'Sua loja aqui, em Curitiba', texto: 'Texto do espaço.', chamada: 'Anunciar neste espaço', urlClique: '/anuncie' } }));
  assert.match(html, /data-anuncio="espaco-disponivel"/);
  assert.match(html, /Espaço para anunciante · aviso do PedreirosBR/);
  assert.match(html, /href="\/anuncie"/);
  assert.doesNotMatch(html, /Patrocinado|sponsored|_blank/);
});

test('isolamento: os módulos novos não são importados por roteamento, distribuição nem pedidos', () => {
  for (const f of ['src/lib/roteamento.ts', 'src/lib/distribuicao.ts', 'src/lib/pedidos.ts', 'src/lib/modelo-novo.ts']) {
    const src = fs.readFileSync(require('node:path').join(__dirname, '..', f), 'utf8');
    assert.doesNotMatch(src, /alerta-externo|whatsapp-sonda|anuncios\/ativacao/, f);
  }
});
