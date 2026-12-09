/* eslint-disable @typescript-eslint/no-require-imports -- Harness CJS instala transpiler antes de carregar os módulos TS/TSX. */
// Fase 14 — aparência e usabilidade (a partir da auditoria UX). Verifica o que é checável
// estaticamente ou por render de componente, sem rede e sem banco: viewport acessível,
// rótulos/alt, 404 em pt-BR, banner de cookies compacto, tokens de contraste e alvos de toque.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
for (const ext of ['.ts', '.tsx']) require.extensions[ext] = (mod, file) => {
  mod._compile(ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true,
  } }).outputText, file);
};
process.env.OFICIO_SLUG = 'pedreiro';
global.fetch = () => { throw new Error('UX: nenhum teste pode usar a rede'); };
const render = c => renderToStaticMarkup(c);
const ROOT = path.join(__dirname, '..');
const ler = p => fs.readFileSync(path.join(ROOT, p), 'utf8');

// Lista de todos os .tsx em src/ (para varreduras de alt e de cores soltas).
function tsxDeSrc(dir = path.join(ROOT, 'src'), saida = []) {
  for (const nome of fs.readdirSync(dir)) {
    const p = path.join(dir, nome);
    const st = fs.statSync(p);
    if (st.isDirectory()) tsxDeSrc(p, saida);
    else if (nome.endsWith('.tsx')) saida.push(p);
  }
  return saida;
}

test('viewport é acessível: largura do dispositivo, escala 1 e SEM travar o zoom (WCAG 1.4.4)', () => {
  const layout = ler('src/app/layout.tsx');
  assert.match(layout, /export const viewport/);
  assert.match(layout, /width:\s*["']device-width["']/);
  assert.match(layout, /initialScale:\s*1/);
  // Nunca desabilitar o zoom do usuário, em nenhum arquivo do app.
  for (const f of tsxDeSrc()) {
    const src = fs.readFileSync(f, 'utf8');
    assert.doesNotMatch(src, /user-scalable\s*=\s*no|userScalable:\s*false|maximumScale|maximum-scale/, f);
  }
});

test('o HTML declara pt-BR e mantém o link "Pular para o conteúdo"', () => {
  const layout = ler('src/app/layout.tsx');
  assert.match(layout, /lang="pt-BR"/);
  assert.match(layout, /Pular para o conteúdo/);
});

test('toda <img> do site tem texto alternativo (alt)', () => {
  for (const f of tsxDeSrc()) {
    const src = fs.readFileSync(f, 'utf8');
    for (const tag of src.match(/<img\b[^>]*>/g) || []) {
      assert.match(tag, /\balt=/, `${path.relative(ROOT, f)}: <img> sem alt`);
    }
  }
});

test('404 em pt-BR: título próprio, noindex, um H1, e botões para calcular e voltar ao início', () => {
  const mod = require('../src/app/not-found.tsx');
  assert.equal(mod.metadata.robots.index, false);
  assert.match(mod.metadata.title.absolute, /não encontrada/i);
  assert.match(mod.metadata.title.absolute, /PedreirosBR/);
  const html = render(React.createElement(mod.default));
  assert.doesNotMatch(html, /could not be found|This page/i); // não é mais o 404 padrão em inglês
  assert.match(html, /Não achamos esta página/);
  assert.equal((html.match(/<h1/g) || []).length, 1);
  assert.match(html, /href="\/calculadoras"/);
  assert.match(html, /href="\/"/);
  assert.match(html, /Calcular minha obra/);
  assert.match(html, /Voltar ao início/);
});

test('banner de cookies: compacto, Recusar com o mesmo peso de Aceitar, e nada aparece no servidor', () => {
  const { ConsentimentoCookies } = require('../src/components/ConsentimentoCookies.tsx');
  // No servidor/primeira render: nada (contrato preservado da fase de monetização).
  assert.equal(render(React.createElement(ConsentimentoCookies, { medicao: true, publicidade: true })), '');
  const src = ler('src/components/ConsentimentoCookies.tsx');
  assert.match(src, /role="dialog"/);
  // Dois botões principais lado a lado, largura total.
  assert.match(src, /grid grid-cols-2/);
  assert.match(src, /Aceitar tudo/);
  assert.match(src, /Recusar opcionais/);
  // Reserva de espaço no corpo para não cobrir CTAs/rodapé no mobile.
  assert.match(src, /--altura-banner-cookies/);
  // No desktop flutua no canto (largura limitada), não ocupa a largura toda.
  assert.match(src, /sm:max-w-md/);
});

test('tokens de contraste e tipografia de corpo existem em globals.css (WCAG AA)', () => {
  const css = ler('src/app/globals.css');
  for (const token of ['--color-accent-on-dark', '--color-success', '--color-danger', '--color-line', '--color-warning-soft']) {
    assert.match(css, new RegExp(token.replace(/[-]/g, '\\-')), token);
  }
  assert.match(css, /line-height:\s*1\.6/);
  assert.match(css, /--altura-banner-cookies/);
});

test('home: numerais decorativos não dependem de contraste fraco (aria-hidden) e os eyebrows sobre fundo escuro usam cor legível', () => {
  const home = ler('src/app/page.tsx');
  assert.doesNotMatch(home, /text-accent\/25/); // contraste de 1,43:1 removido (F07)
  assert.match(home, /aria-hidden="true" className="font-display text-4xl font-black text-accent"/);
  assert.match(home, /text-accent-on-dark">Para pedreiros/); // eyebrow sobre o bloco escuro
});

test('rodapé: links com alvo de toque de 44 px e textos legais em 14 px, não 12 px', () => {
  const layout = ler('src/app/layout.tsx');
  assert.match(layout, /\[&_a\]:min-h-11/);
  // Copyright/CNPJ saíram de text-xs (12 px) para text-sm (14 px).
  assert.match(layout, /border-t border-ink\/10 pt-6 text-sm text-ink-soft/);
});

test('editar sem sessão: botão que abre o WhatsApp com a mensagem pronta e lista do que se edita (F17)', () => {
  const src = ler('src/app/pedreiro/editar/page.tsx');
  assert.match(src, /wa\.me/);
  assert.match(src, /EDITAR PERFIL/);
  assert.match(src, /Abrir WhatsApp e pedir o link/);
  assert.match(src, /bg-success/);
  assert.match(src, /Fotos de obras/);
  assert.match(src, /Serviços que você faz/);
  assert.match(src, /Disponibilidade e apresentação/);
});

test('cores: os arquivos revisados na fase 14 usam só tokens do tema, sem cores Tailwind soltas', () => {
  const revisados = [
    'src/app/page.tsx', 'src/app/layout.tsx', 'src/app/not-found.tsx',
    'src/components/ConsentimentoCookies.tsx', 'src/app/pedreiro/editar/page.tsx',
  ];
  const cru = /(?:bg|text|border|shadow|ring|from|to|via)-(?:orange|green|red|blue|yellow|emerald|lime|slate|gray|zinc)-[0-9]/;
  for (const f of revisados) assert.doesNotMatch(ler(f), cru, f);
});
