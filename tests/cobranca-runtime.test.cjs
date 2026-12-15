/* eslint-disable @typescript-eslint/no-require-imports -- teste estático de fontes (lê os arquivos, não carrega rotas). */
// Fase 3b — as páginas leem o estado da cobrança em tempo de execução.
// Teste estático (sem rede, sem banco): garante que toda página que exibe cobrança é renderizada a cada
// requisição (force-dynamic ou revalidate = 0) e que nenhum texto "em implantação" aparece sem o
// condicional do helper modeloPorClienteAtivo (ou o modeloAtivo derivado dele).
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');

const raiz = path.join(__dirname, '..');
const ler = (rel) => fs.readFileSync(path.join(raiz, rel), 'utf8');

// Páginas que exibem estado de cobrança/preços/grátis (importam de lib/proposta).
const PAGINAS_COBRANCA = [
  'src/app/page.tsx',
  'src/app/para-pedreiros/page.tsx',
  'src/app/termos/page.tsx',
  'src/app/quanto-cobrar/page.tsx',
  'src/app/pedreiro-em/[cidade]/page.tsx',
  // Painel do operador (fase 7): usa reaisDeCentavos para exibir receita/ticket em tempo real; é dinâmico.
  'src/app/admin/painel/page.tsx',
  // Ferramentas do pedreiro (fase 10): área logada que mostra a oferta do Pro só com a cobrança ativa.
  'src/app/pedreiro/editar/page.tsx',
  'src/app/pedreiro/editar/orcamento/page.tsx',
  // Vitrine de anúncios (fase 20): /anuncie mostra preços do config (reaisDeCentavos) quando a flag liga; dinâmica.
  'src/app/anuncie/page.tsx',
  // Painel do anunciante (fase 20): mostra saldo/extrato em reais (reaisDeCentavos); noindex e dinâmico.
  'src/app/anuncie/painel/page.tsx',
];

function arquivos(dir, filtro, acc = []) {
  for (const nome of fs.readdirSync(dir)) {
    const full = path.join(dir, nome);
    if (fs.statSync(full).isDirectory()) arquivos(full, filtro, acc);
    else if (filtro(nome, full)) acc.push(full);
  }
  return acc;
}

test('toda página que importa lib/proposta está na lista de páginas de cobrança (a lista não regride)', () => {
  const paginas = arquivos(
    path.join(raiz, 'src/app'),
    (nome) => /^page\.(ts|tsx)$/.test(nome),
  ).filter((full) => /lib\/proposta/.test(fs.readFileSync(full, 'utf8')))
    .map((full) => path.relative(raiz, full).split(path.sep).join('/'));
  for (const p of paginas) {
    assert.ok(PAGINAS_COBRANCA.includes(p), `página nova usa lib/proposta e precisa entrar na lista e ser dinâmica: ${p}`);
  }
});

test('páginas de cobrança são renderizadas a cada requisição (force-dynamic ou revalidate = 0)', () => {
  for (const p of PAGINAS_COBRANCA) {
    const src = ler(p);
    const forceDynamic = /export const dynamic\s*=\s*["']force-dynamic["']/.test(src);
    const revalidateZero = /export const revalidate\s*=\s*0\b/.test(src);
    assert.ok(forceDynamic || revalidateZero, `${p} precisa de export const dynamic = "force-dynamic" (ou revalidate = 0)`);
  }
});

test('nenhuma página de cobrança usa ISR (revalidate com número > 0), que congelaria o estado da cobrança', () => {
  for (const p of PAGINAS_COBRANCA) {
    const src = ler(p);
    assert.doesNotMatch(src, /export const revalidate\s*=\s*[1-9]/, `${p} não pode usar ISR (revalidate > 0)`);
  }
});

test('nenhum texto "em implantação" aparece em src sem o condicional do helper', () => {
  const fontes = arquivos(path.join(raiz, 'src'), (nome) => /\.(ts|tsx)$/.test(nome));
  for (const full of fontes) {
    const src = fs.readFileSync(full, 'utf8');
    if (/em implanta/i.test(src)) {
      assert.match(
        src,
        /modeloPorClienteAtivo|modeloAtivo|emImplantacao|estadoCobranca|fraseCobrancaCurta/,
        `${path.relative(raiz, full)} tem "em implantação" sem o condicional do helper`,
      );
    }
  }
});
