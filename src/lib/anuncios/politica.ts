/**
 * Moderação automática de criativos (fase 20). FUNÇÃO PURA e testável: recebe o criativo e devolve
 * APROVADO | EM_ANALISE | REPROVADO com motivo legível e o detalhe das checagens. Não toca no banco nem
 * na rede. O anúncio precisa ser útil, relevante para obra e claramente identificado — aqui barramos o
 * que não é. Ver docs/ANUNCIOS.md (regras) e o teste tests/anuncios.test.cjs.
 */
import { categoriaPermitida } from "./categorias";
import { normalizarWhatsApp } from "../public-request";

export const CHAMADAS = ["Ver ofertas", "Fazer orçamento", "Falar no WhatsApp", "Visitar site"] as const;
export type Chamada = (typeof CHAMADAS)[number];

export const TITULO_MAX = 40;
export const TEXTO_MAX = 90;
export const NOME_EXIBICAO_MAX = 40;

/** Palavras/expressões proibidas (ramos vetados + promessas + concorrentes de intermediação). */
const PROIBIDOS = [
  "emprestimo", "credito pessoal", "aposta", "apostas", "bet", "cassino", "cerveja", "cigarro",
  "vape", "arma", "armas", "remedio", "emagrecer", "bitcoin", "cripto", "criptomoeda",
  "dinheiro facil", "pedidos garantidos", "clientes garantidos", "100% garantido", "100 por cento garantido",
  "getninjas", "habitissimo", "triider", "luquim", "fixando", "99contratos",
];

/** Superlativo absoluto sem prova. */
const SUPERLATIVOS = ["o melhor do brasil", "a melhor do brasil", "melhor do brasil", "o mais barato", "a mais barata", "o numero 1", "nº 1", "numero 1 do brasil"];

/** Encurtadores proibidos no destino. */
const ENCURTADORES = ["bit.ly", "tinyurl.com", "cutt.ly", "encurtador.com.br", "t.co", "goo.gl", "ow.ly", "is.gd", "rebrand.ly", "shorturl.at"];

/** Domínios em lista de bloqueio (ramos vetados / fraude conhecida). */
const DOMINIOS_BLOQUEADOS = ["getninjas.com.br", "habitissimo.com.br", "triider.com.br"];

/** TLDs comuns no Brasil: destino fora disso gera alerta leve (EM_ANALISE), não reprovação. */
const TLDS_COMUNS = [".com.br", ".com", ".net.br", ".net", ".org.br", ".org", ".ind.br", ".app", ".store", ".shop"];

function semAcento(s: string): string {
  return s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

/** Contém alguma das expressões (comparação sem acento, por limite de palavra flexível). */
function contemAlguma(texto: string, lista: string[]): string | null {
  const t = semAcento(texto);
  for (const termo of lista) {
    const alvo = semAcento(termo);
    // \b não funciona bem com "%", então usamos busca por substring com fronteira simples.
    const re = new RegExp(`(^|[^a-z0-9])${alvo.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^a-z0-9]|$)`);
    if (re.test(t)) return termo;
  }
  return null;
}

/** Proporção de letras em CAIXA ALTA (só conta caracteres alfabéticos). */
export function proporcaoCaixaAlta(texto: string): number {
  const letras = texto.replace(/[^a-zA-ZáàâãéèêíïóôõöúçñÁÀÂÃÉÈÊÍÏÓÔÕÖÚÇÑ]/g, "");
  if (letras.length === 0) return 0;
  const maiusc = [...letras].filter((c) => c === c.toUpperCase() && c !== c.toLowerCase()).length;
  return maiusc / letras.length;
}

const RE_TELEFONE = /(\(?\d{2}\)?\s?)?\d{4,5}[-\s.]?\d{4}/;
const RE_EMAIL = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i;
const RE_URL = /(https?:\/\/|www\.|\b[a-z0-9-]+\.(com|br|net|org|io|shop|store)\b)/i;
const RE_IP = /^\d{1,3}(\.\d{1,3}){3}$/;

export interface CriativoEntrada {
  titulo: string;
  texto: string;
  chamada: string;
  destinoTipo: string; // site | whatsapp
  destinoUrl: string;
  categoria: string;
  nomeExibicao: string;
  temLogoNovo?: boolean;
}

export type ResultadoModeracao = "APROVADO" | "EM_ANALISE" | "REPROVADO";

export interface Moderacao {
  status: ResultadoModeracao;
  motivo: string | null;
  checagens: Record<string, boolean | string>;
}

/** Valida o destino. Devolve motivo de reprovação (string) ou null se ok. `alerta` sinaliza alerta leve. */
function avaliarDestino(tipo: string, url: string, checagens: Record<string, boolean | string>): { erro: string | null; alerta: boolean } {
  const bruto = (url ?? "").trim();
  if (tipo === "whatsapp") {
    // wa.me/55 + número; o número é validado pelo normalizador canônico (DDD e tamanho corretos).
    const m = /^https:\/\/wa\.me\/55(\d{10,11})$/.exec(bruto);
    const ok = !!m && normalizarWhatsApp(m[1]) !== null;
    checagens.destino_whatsapp = ok;
    return { erro: ok ? null : "O destino de WhatsApp precisa ser wa.me/55 seguido de um número válido.", alerta: false };
  }
  // destino site
  let u: URL;
  try {
    u = new URL(bruto);
  } catch {
    checagens.destino_url_valida = false;
    return { erro: "O destino do site precisa ser um endereço https válido.", alerta: false };
  }
  if (u.protocol !== "https:") return { erro: "O destino do site precisa começar com https.", alerta: false };
  if (u.username || u.password) return { erro: "O destino não pode conter usuário/senha na URL.", alerta: false };
  const host = u.hostname.toLowerCase();
  if (RE_IP.test(host)) return { erro: "O destino não pode ser um endereço IP.", alerta: false };
  if (u.port) return { erro: "O destino não pode ter porta.", alerta: false };
  if (!host.includes(".") || host.length < 4) return { erro: "O destino precisa ter um domínio válido.", alerta: false };
  if (ENCURTADORES.some((e) => host === e || host.endsWith("." + e))) return { erro: "Encurtadores de link não são aceitos no destino.", alerta: false };
  if (DOMINIOS_BLOQUEADOS.some((d) => host === d || host.endsWith("." + d))) return { erro: "Este domínio não é aceito.", alerta: false };
  checagens.destino_url_valida = true;
  const alerta = !TLDS_COMUNS.some((t) => host.endsWith(t));
  return { erro: null, alerta };
}

/**
 * Avalia um criativo. Qualquer violação clara → REPROVADO. Sem violação mas com logo novo OU alerta leve
 * (destino/nome) → EM_ANALISE. Tudo ok e sem logo → APROVADO.
 */
export function avaliarCriativo(c: CriativoEntrada): Moderacao {
  const checagens: Record<string, boolean | string> = {};
  const reprovar = (motivo: string): Moderacao => ({ status: "REPROVADO", motivo, checagens });

  // 1) Categoria
  checagens.categoria = categoriaPermitida(c.categoria);
  if (!checagens.categoria) return reprovar("Categoria fora da lista permitida.");

  // 2) Tamanhos
  checagens.titulo_tamanho = (c.titulo ?? "").length <= TITULO_MAX && (c.titulo ?? "").trim().length > 0;
  if (!checagens.titulo_tamanho) return reprovar(`O título precisa ter de 1 a ${TITULO_MAX} caracteres.`);
  checagens.texto_tamanho = (c.texto ?? "").length <= TEXTO_MAX && (c.texto ?? "").trim().length > 0;
  if (!checagens.texto_tamanho) return reprovar(`O texto precisa ter de 1 a ${TEXTO_MAX} caracteres.`);
  checagens.nome_tamanho = (c.nomeExibicao ?? "").length <= NOME_EXIBICAO_MAX && (c.nomeExibicao ?? "").trim().length > 0;
  if (!checagens.nome_tamanho) return reprovar(`O nome de exibição precisa ter de 1 a ${NOME_EXIBICAO_MAX} caracteres.`);

  // 3) Chamada
  checagens.chamada = (CHAMADAS as readonly string[]).includes(c.chamada);
  if (!checagens.chamada) return reprovar("Chamada inválida.");

  const conjunto = `${c.titulo} ${c.texto} ${c.nomeExibicao}`;

  // 4) Palavras proibidas
  const proibida = contemAlguma(conjunto, PROIBIDOS);
  checagens.sem_proibidos = !proibida;
  if (proibida) return reprovar(`Contém termo não permitido: “${proibida}”.`);

  // 5) Superlativo sem prova
  const superl = contemAlguma(conjunto, SUPERLATIVOS);
  checagens.sem_superlativo = !superl;
  if (superl) return reprovar(`Evite superlativos sem prova: “${superl}”.`);

  // 6) Caixa alta — no TEXTO PUBLICITÁRIO inteiro (título + texto), não só no corpo.
  const textoPublicitario = `${c.titulo} ${c.texto}`;
  const ratio = proporcaoCaixaAlta(textoPublicitario);
  checagens.caixa_alta_ok = ratio <= 0.3 || textoPublicitario.replace(/[^a-zA-Z]/g, "").length < 8;
  if (!checagens.caixa_alta_ok) return reprovar("Evite CAIXA ALTA (máximo 30% das letras do título e do texto).");

  // 7) Telefone / e-mail / URL em QUALQUER campo público (título, texto e nome): o contato vai no destino.
  const publico = `${c.titulo} ${c.texto} ${c.nomeExibicao}`;
  checagens.sem_telefone = !RE_TELEFONE.test(publico);
  if (!checagens.sem_telefone) return reprovar("Não inclua telefone — o contato vai no destino.");
  checagens.sem_email = !RE_EMAIL.test(publico);
  if (!checagens.sem_email) return reprovar("Não inclua e-mail — o contato vai no destino.");
  checagens.sem_url = !RE_URL.test(publico);
  if (!checagens.sem_url) return reprovar("Não inclua endereço de site no título/texto/nome — o destino é configurado à parte.");

  // 8) Destino
  const dest = avaliarDestino(c.destinoTipo, c.destinoUrl, checagens);
  if (dest.erro) return reprovar(dest.erro);

  // Decisão final: alerta leve ou logo novo → fila do operador.
  const alertaLeve = dest.alerta;
  checagens.alerta_leve_destino = alertaLeve;
  checagens.logo_novo = !!c.temLogoNovo;
  if (c.temLogoNovo || alertaLeve) {
    return { status: "EM_ANALISE", motivo: c.temLogoNovo ? "Logo em conferência pelo operador." : "Destino em conferência pelo operador.", checagens };
  }
  return { status: "APROVADO", motivo: null, checagens };
}
