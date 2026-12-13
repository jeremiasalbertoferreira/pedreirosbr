/* eslint-disable @typescript-eslint/no-require-imports -- script CJS de linha de comando (dev/ops). */
/**
 * Dry-run da captação sob demanda (fase 15). Imprime a MENSAGEM COMPANHEIRA e os links wa.me SEM efeito
 * colateral: NÃO grava no banco, NÃO enfileira outbox, NÃO envia WhatsApp.
 *
 *   npm run captacao:dry-run -- --cidade "Goiânia" --uf GO --servico "construção de muro" \
 *       --tamanho "84 m²" --faixa 9398-12008
 *
 * Com GOOGLE_PLACES_API_KEY no ambiente, busca na API de verdade (só leitura). Sem a chave, exige
 * --fixture <arquivo.json> (uma resposta de exemplo do Places) e avisa que está sem chave. Veja um
 * exemplo em tests/fixtures/places-goiania.json. Nenhum teste nem este script chama o Google sem chave.
 */
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");

// Transpila TS sob demanda (mesmo esquema dos testes), para reusar os módulos de captação sem build.
require.extensions[".ts"] = (module, filename) => {
  const source = fs.readFileSync(filename, "utf8");
  module._compile(ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true,
  } }).outputText, filename);
};

// Só funções PURAS (sem banco): places (parse/busca/ranking) e convite (texto/links/mensagem).
const { parsePlaces, rankear, buscarPlaces, filtrarPorLocalidade } = require("../src/lib/captacao/places.ts");
const { mensagemOperador, linkWaMe, textoConvite } = require("../src/lib/captacao/convite.ts");

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) { out[a.slice(2)] = argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[++i] : "true"; }
  }
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const cidade = args.cidade;
  const uf = args.uf;
  const servico = args.servico;
  if (!cidade || !uf || !servico) {
    console.error('Uso: npm run captacao:dry-run -- --cidade "Goiânia" --uf GO --servico "construção de muro" [--tamanho "84 m²"] [--faixa 9398-12008] [--fixture tests/fixtures/places-goiania.json]');
    process.exit(2);
  }
  const dados = { servico, cidade, uf };
  if (args.tamanho) dados.tamanho = args.tamanho;
  if (args.faixa) {
    const m = /^(\d+)\s*[-–]\s*(\d+)$/.exec(String(args.faixa));
    if (m) { dados.faixaMinCentavos = Number(m[1]) * 100; dados.faixaMaxCentavos = Number(m[2]) * 100; }
  }

  let brutos;
  if (process.env.GOOGLE_PLACES_API_KEY) {
    console.log("[dry-run] usando a Google Places API (só leitura).");
    const r = await buscarPlaces({ servico, cidade, uf });
    if (!r.ok) console.log("[dry-run] a busca falhou (rede/HTTP) — seguiria sem candidatos em produção.");
    brutos = r.candidatos;
  } else {
    if (!args.fixture) {
      console.error("[dry-run] sem GOOGLE_PLACES_API_KEY: informe --fixture <arquivo.json> (ex.: tests/fixtures/places-goiania.json). Nenhuma chamada de rede foi feita.");
      process.exit(2);
    }
    console.log("[dry-run] SEM GOOGLE_PLACES_API_KEY — lendo candidatos do fixture (nenhuma chamada de rede).");
    const raw = JSON.parse(fs.readFileSync(path.resolve(args.fixture), "utf8"));
    brutos = filtrarPorLocalidade(parsePlaces(raw), cidade, uf);
  }

  const melhores = rankear(brutos);
  const comCodigo = melhores.map((c, i) => ({ ...c, codigo: `dryrun${i + 1}` }));
  console.log("\n===== MENSAGEM COMPANHEIRA AO OPERADOR =====\n");
  console.log(mensagemOperador(dados, comCodigo));
  console.log("\n===== LINKS wa.me =====\n");
  const convite = textoConvite(dados);
  for (const c of comCodigo) console.log(`${c.nome} [${c.codigo}] -> ${linkWaMe(c.telefone, convite)}`);
  console.log(`\n[dry-run] ${comCodigo.length} candidato(s). Nada foi gravado no banco, nada foi enfileirado, nada foi enviado.`);
}

main().catch((e) => { console.error("[dry-run] erro:", e.message); process.exit(1); });
