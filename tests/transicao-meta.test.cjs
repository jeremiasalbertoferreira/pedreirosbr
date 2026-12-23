/* eslint-disable @typescript-eslint/no-require-imports -- Harness CJS instala transpiler antes de carregar os módulos TS. */
// Regras puras da transição entre apps da Meta: sem banco, sem rede. O webhook inteiro é testado em safety.test.cjs.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');

require.extensions['.ts'] = (module, filename) => {
  const source = fs.readFileSync(filename, 'utf8');
  module._compile(ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true,
  } }).outputText, filename);
};

const { segredosDoApp, numerosOficiais, numerosRecrutamento } = require('../src/lib/whatsapp-transicao.ts');
const { mensagensDoNumero, entradasDoNumero, mensagensRecrutamento } = require('../src/lib/whatsapp-payload.ts');

const BASE = { WHATSAPP_APP_SECRET: 's1', WHATSAPP_PHONE_NUMBER_ID: 'of1', WHATSAPP_RECRUTAMENTO_PHONE_NUMBER_ID: 'rec1' };
function corpo(phone, id) {
  return { object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: {
    metadata: { phone_number_id: phone },
    messages: [{ id, from: '5511900000001', timestamp: '1700000000', type: 'text', text: { body: 'oi' } }],
  } }] }] };
}

test('sem variáveis de transição, vale só o principal', () => {
  for (const vazio of [undefined, '', '   ']) {
    const env = { ...BASE, WHATSAPP_APP_SECRET_TRANSICAO: vazio, WHATSAPP_PHONE_NUMBER_ID_TRANSICAO: vazio,
      WHATSAPP_RECRUTAMENTO_PHONE_NUMBER_ID_TRANSICAO: vazio };
    assert.deepEqual(segredosDoApp(env), ['s1']);
    assert.deepEqual(numerosOficiais(env), ['of1']);
    assert.deepEqual(numerosRecrutamento(env), ['rec1']);
  }
});

test('sem o valor principal, a transição não liga nada sozinha (fail-closed)', () => {
  assert.deepEqual(segredosDoApp({ WHATSAPP_APP_SECRET_TRANSICAO: 's2' }), []);
  assert.deepEqual(numerosOficiais({ WHATSAPP_PHONE_NUMBER_ID_TRANSICAO: 'of2' }), []);
  assert.deepEqual(numerosRecrutamento({ WHATSAPP_PHONE_NUMBER_ID: 'of1', WHATSAPP_RECRUTAMENTO_PHONE_NUMBER_ID_TRANSICAO: 'rec2' }), []);
});

test('com transição, aceita os dois; valor repetido não duplica', () => {
  const env = { ...BASE, WHATSAPP_APP_SECRET_TRANSICAO: ' s2 ', WHATSAPP_PHONE_NUMBER_ID_TRANSICAO: 'of2',
    WHATSAPP_RECRUTAMENTO_PHONE_NUMBER_ID_TRANSICAO: 'rec2' };
  assert.deepEqual(segredosDoApp(env), ['s1', 's2']);
  assert.deepEqual(numerosOficiais(env), ['of1', 'of2']);
  assert.deepEqual(numerosRecrutamento(env), ['rec1', 'rec2']);
  assert.deepEqual(segredosDoApp({ ...BASE, WHATSAPP_APP_SECRET_TRANSICAO: 's1' }), ['s1']);
});

test('oficial e recrutamento nunca se misturam, mesmo com variável trocada por engano', () => {
  assert.deepEqual(numerosOficiais({ ...BASE, WHATSAPP_PHONE_NUMBER_ID_TRANSICAO: 'rec1' }), ['of1']);
  assert.deepEqual(numerosRecrutamento({ ...BASE, WHATSAPP_RECRUTAMENTO_PHONE_NUMBER_ID_TRANSICAO: 'of1' }), ['rec1']);
  // O mesmo ID nas duas variáveis de transição é ambíguo: nenhum dos fluxos aceita.
  const ambos = { ...BASE, WHATSAPP_PHONE_NUMBER_ID_TRANSICAO: 'x', WHATSAPP_RECRUTAMENTO_PHONE_NUMBER_ID_TRANSICAO: 'x' };
  assert.deepEqual(numerosOficiais(ambos), ['of1']);
  assert.deepEqual(numerosRecrutamento(ambos), ['rec1']);
});

test('leitura do webhook aceita um ID ou uma lista, e ignora ID desconhecido', () => {
  for (const ler of [mensagensDoNumero, entradasDoNumero, mensagensRecrutamento]) {
    assert.equal(ler(corpo('of2', 'a'), ['of1', 'of2']).length, 1);
    assert.equal(ler(corpo('of1', 'b'), 'of1').length, 1);
    assert.equal(ler(corpo('outro', 'c'), ['of1', 'of2']).length, 0);
    assert.equal(ler(corpo('of', 'd'), 'of1').length, 0); // sem casar por pedaço do ID
    assert.equal(ler(corpo(undefined, 'e'), ['of1']).length, 0);
  }
});
