/**
 * Captação sob demanda (fase 15) — texto do convite ao candidato, link wa.me e a MENSAGEM COMPANHEIRA
 * ao operador. O convite é honesto e curto: sem "exclusivo", sem "vaga da cidade", sem garantia de
 * contratação/quantidade, sem NENHUM dado pessoal do cliente (nome, telefone, endereço). A oferta de
 * cobrança é escolhida pelo modelo (CAPTACAO_MODELO_COBRANCA) e só muda o TEXTO — nunca a cobrança real.
 */
import { reaisDeCentavos, pedidosGratisLimite, textoPrecoPorCliente, textoAssinaturaMensal, estadoCobranca } from "../proposta";
import { captacaoModeloCobranca, type ModeloCobranca, CAPTACAO_MAX_CANDIDATOS } from "./config";
import type { CandidatoBruto } from "./places";

type Env = Record<string, string | undefined>;

/** Dados do pedido que alimentam o convite. Tudo opcional menos cidade/UF/serviço; partes ausentes somem. */
export interface DadosConvite {
  servico: string; // nome legível, ex.: "Construção de muro"
  cidade: string;
  uf: string;
  tamanho?: string; // ex.: "84 m²"
  faixaMinCentavos?: number;
  faixaMaxCentavos?: number;
}

/**
 * Sufixo da oferta — SEMPRE verdadeiro com a cobrança EFETIVA (proposta.estadoCobranca). O modelo
 * (CAPTACAO_MODELO_COBRANCA) só escolhe a ÊNFASE do texto, e só quando a cobrança está ATIVA. Enquanto a
 * cobrança está em implantação ou pausada, nada é cobrado: o convite diz só a verdade (grátis). `percentage`
 * não tem fluxo real de cobrança → cai na oferta verdadeira (grátis). `per_lead` usa "a partir de" porque o
 * preço por porte (fase 12) pode ser maior que o piso. NÃO altera cobrança, preço, distribuição nem Asaas.
 */
export function ofertaConvite(modelo: ModeloCobranca = captacaoModeloCobranca(), env: Env = process.env): string {
  const n = pedidosGratisLimite(env);
  const gratis = `os primeiros ${n} contatos de clientes saem sem custo`;
  // Sem cobrança ativa (implantação/pausada): a única verdade é o grátis; nada é cobrado por enquanto.
  if (estadoCobranca(env) !== "ativa") return `${gratis}.`;
  switch (modelo) {
    case "per_lead":
      return `${gratis}; depois, a partir de ${textoPrecoPorCliente(env)} por contato, e só se você aceitar.`;
    case "subscription":
      return `${gratis}; depois, você escolhe pagar por contato ou assinar por ${textoAssinaturaMensal(env)}/mês, cancelando quando quiser.`;
    case "percentage":
    case "first_lead_free":
    default:
      return `${gratis}.`;
  }
}

/** Parte entre parênteses do convite (tamanho e/ou faixa). Omite o que faltar; "" se não houver nada. */
function trechoPorte(d: DadosConvite): string {
  const partes: string[] = [];
  if (d.tamanho && d.tamanho.trim()) partes.push(d.tamanho.trim());
  if (typeof d.faixaMinCentavos === "number" && typeof d.faixaMaxCentavos === "number") {
    partes.push(`estimado entre ${reaisDeCentavos(d.faixaMinCentavos)} e ${reaisDeCentavos(d.faixaMaxCentavos)}`);
  }
  return partes.length ? ` (${partes.join(", ")})` : "";
}

/** Texto do convite (pt-BR curto, honesto). Gerado a partir da proposta; sem número fixo nem PII do cliente. */
export function textoConvite(d: DadosConvite, modelo?: ModeloCobranca): string {
  return (
    `Olá! Tudo bem? Sou do PedreirosBR. Entrou um pedido de orçamento de ${d.servico} em ${d.cidade}/${d.uf}` +
    `${trechoPorte(d)} e estamos procurando profissional na cidade. Você atende esse tipo de serviço? ` +
    `O cadastro é gratuito em pedreirosbr.com.br e ${ofertaConvite(modelo)}`
  );
}

/** Link wa.me pronto, com o convite já codificado (encodeURIComponent). telefone = DDD + número. */
export function linkWaMe(telefone: string, convite: string): string {
  return `https://wa.me/55${telefone}?text=${encodeURIComponent(convite)}`;
}

/** Linha legível de nota/avaliações de um candidato. */
function linhaNota(c: CandidatoBruto): string {
  if (c.nota == null) return c.avaliacoes > 0 ? `${c.avaliacoes} avaliações` : "sem nota";
  const nota = c.nota.toLocaleString("pt-BR", { maximumFractionDigits: 1 });
  return c.avaliacoes > 0 ? `nota ${nota} (${c.avaliacoes} avaliações)` : `nota ${nota}`;
}

/**
 * Estado do convite AUTOMÁTICO (recrutamento, fase 22) para o aviso ao operador:
 *  - "enviado": o convite automático já saiu (ou o candidato já respondeu) → operador NÃO reaborda.
 *  - "em_fila": o convite automático está enfileirado/adiado (horário/teto) → será enviado, sem reabordar.
 *  - "incerto": o convite foi tentado e o resultado ficou ambíguo (rede/5xx — a Meta pode ter aceitado). Fica
 *    no grupo automático, sem wa.me nem código: mandar abordar à mão aqui é o contato em dobro.
 *  - "nenhum": não houve convite automático (recrutamento desligado/falha/não elegível) → abordagem manual.
 */
export type EstadoConvite = "enviado" | "em_fila" | "incerto" | "nenhum";

/** Candidato já persistido (tem código do operador) + o telefone para o link. */
export interface CandidatoMensagem extends CandidatoBruto {
  codigo: string;
  /** id da linha CandidatoCaptacao (fase 22): base dos candidatoIds do CAPTACAO_OP (reconstrução no envio). */
  id?: string;
  /** Fase 22: estado do convite automático. Ausente = "nenhum" (comportamento manual de sempre). */
  conviteEstado?: EstadoConvite;
}

/** Estado do convite de um candidato, com padrão seguro "nenhum". */
function estadoDe(c: CandidatoMensagem): EstadoConvite {
  return c.conviteEstado ?? "nenhum";
}

/** Marcador curto do estado automático para o parâmetro/listagem. */
function marcadorAuto(e: EstadoConvite): string {
  if (e === "em_fila") return "convite automático em fila";
  return e === "incerto" ? "convite automático enviado, entrega não confirmada" : "convite automático enviado";
}

const LIMITE_MENSAGEM = 3_900;

/**
 * Sanea um parâmetro para a Meta (fase 17): sem quebra de linha, sem tabulação, sem mais de 4 espaços
 * seguidos (colapsa 2+ para 1, mais rígido e seguro) e sem bordas em branco. Nunca devolve string vazia
 * para quem precisa de não-vazio — o chamador garante conteúdo.
 */
export function sanitizarParametroMeta(s: string): string {
  return s.replace(/[\r\n\t]+/g, " ").replace(/ {2,}/g, " ").trim();
}

/**
 * Lista dos candidatos numa ÚNICA linha, para o parâmetro {{3}} do modelo captacao_candidatos_operador
 * (fase 17). Ex.: "1) Nome, nota 4,8 (23 avaliações), wa.me/5562999990000, código K7P2Q; 2) …". Trunca
 * por candidato INTEIRO para caber em ~700 caracteres (nunca corta um candidato no meio). Sem telefone do
 * cliente, sem quebra de linha. O wa.me vai sem o ?text= (a mensagem pronta fica no painel/texto livre).
 */
export function listaCandidatosOperador(candidatos: CandidatoMensagem[], max = 700): string {
  const slice = candidatos.slice(0, CAPTACAO_MAX_CANDIDATOS);
  // Fase 22: quem já recebeu/entrou em fila de convite automático NÃO leva wa.me/código (não induz contato
  // em dobro); só quem fica para abordagem manual ("nenhum") mantém o link e o código.
  const partes = slice.map((c, i) => {
    const e = estadoDe(c);
    if (e !== "nenhum") return `${i + 1}) ${c.nome}, ${linhaNota(c)} (${marcadorAuto(e)})`;
    return `${i + 1}) ${c.nome}, ${linhaNota(c)}, wa.me/55${c.telefone}, código ${c.codigo}`;
  });
  // Se TODOS já receberam convite automático, deixa claro logo no início do parâmetro {{3}}.
  const todosEnviados = slice.length > 0 && slice.every((c) => estadoDe(c) === "enviado");
  const prefixo = todosEnviados ? "[Convite automático já enviado] " : "";
  let out = "";
  for (const p of partes) {
    const prox = out ? `${out}; ${p}` : p;
    if (sanitizarParametroMeta(prefixo + prox).length > max) break;
    out = prox;
  }
  // Se nem o primeiro couber (nome muito longo), devolve o primeiro saneado e cortado com segurança.
  return sanitizarParametroMeta(prefixo + (out || (partes[0] ?? ""))).slice(0, max);
}

/**
 * Mensagem companheira ao operador: cabeçalho legível (pedido, cidade/UF, tamanho, faixa — sem telefone do
 * cliente) + até 5 candidatos com nome, nota/avaliações, link wa.me e o código para marcar contatado/recusou.
 * Se passar de ~3.900 caracteres, corta candidatos do fim; o cabeçalho NUNCA é cortado.
 */
export function mensagemOperador(d: DadosConvite, candidatos: CandidatoMensagem[], modelo?: ModeloCobranca): string {
  const slice = candidatos.slice(0, CAPTACAO_MAX_CANDIDATOS);
  const manuais = slice.filter((c) => estadoDe(c) === "nenhum");
  const automaticos = slice.filter((c) => estadoDe(c) !== "nenhum");

  // (A) NENHUM convite automático (recrutamento desligado/falha/não elegível): comportamento manual de sempre.
  if (automaticos.length === 0) return mensagemOperadorManual(d, slice, modelo);
  // (B) TODOS já no automático: nada de "VOCÊ decide chamar"/"Nada foi enviado"/CONTATADO — só informa.
  if (manuais.length === 0) return mensagemOperadorTodosAuto(d, automaticos);
  // (C) MISTO: rotula quem já foi no automático (sem reabordar) e quem fica para abordagem manual.
  return mensagemOperadorMisto(d, automaticos, manuais, modelo);
}

/** (A) Texto manual clássico (fase 15): o operador decide chamar; nada foi enviado a ninguém. */
function mensagemOperadorManual(d: DadosConvite, candidatos: CandidatoMensagem[], modelo?: ModeloCobranca): string {
  const convite = textoConvite(d, modelo);
  const cabecalho = [
    "PedreirosBR — operador: pedido sem profissional na cidade.",
    `Pedido: ${d.servico} em ${d.cidade}/${d.uf}${trechoPorte(d)}.`,
    `Encontrei candidatos locais (Google). VOCÊ decide chamar — toque no link para abrir a conversa com a mensagem pronta. Nada foi enviado a ninguém.`,
  ].join("\n");
  const rodape = "Depois de falar, marque aqui: CONTATADO <código> ou RECUSOU <código>.";
  const blocos = candidatos.map((c, i) =>
    `${i + 1}. ${c.nome} — ${linhaNota(c)} [${c.codigo}]\n${linkWaMe(c.telefone, convite)}`,
  );
  // Monta cortando candidatos do fim enquanto estourar o limite; cabeçalho e rodapé sempre ficam.
  let usados = blocos.length;
  const montar = (n: number) => [cabecalho, "", ...blocos.slice(0, n), "", rodape].join("\n").trim();
  while (usados > 0 && montar(usados).length > LIMITE_MENSAGEM) usados--;
  if (usados === 0) return [cabecalho, "", rodape].join("\n").trim();
  return montar(usados);
}

/** Frase honesta do estado do conjunto automático: enviados, em fila, ou os dois. */
function fraseEstadoAutomatico(automaticos: CandidatoMensagem[]): string {
  const temEnviado = automaticos.some((c) => estadoDe(c) === "enviado");
  const temFila = automaticos.some((c) => estadoDe(c) === "em_fila");
  if (temEnviado && temFila) return "Os convites automáticos já foram enviados (alguns ainda na fila) pelo número de recrutamento.";
  const incerto = automaticos.some((c) => estadoDe(c) === "incerto")
    ? " Em pelo menos um deles o envio não foi confirmado: a mensagem pode ter chegado, então não aborde sem antes perguntar se ele recebeu."
    : "";
  if (temFila) return `Os convites automáticos estão na fila e serão enviados pelo número de recrutamento.${incerto}`;
  return `Os convites automáticos já foram enviados pelo número de recrutamento.${incerto}`;
}

/** (B) Todos os candidatos já estão no recrutamento automático (enviados e/ou em fila). */
function mensagemOperadorTodosAuto(d: DadosConvite, automaticos: CandidatoMensagem[]): string {
  const cabecalho = [
    "PedreirosBR — operador: pedido sem profissional na cidade.",
    `Pedido: ${d.servico} em ${d.cidade}/${d.uf}${trechoPorte(d)}.`,
    `${fraseEstadoAutomatico(automaticos)} Você NÃO precisa abordar ninguém — é só aguardar o retorno dos candidatos.`,
  ].join("\n");
  const blocos = automaticos.map((c, i) => `${i + 1}. ${c.nome} — ${linhaNota(c)} (${marcadorAuto(estadoDe(c))})`);
  // Corta candidatos do fim se estourar; o cabeçalho nunca é cortado.
  let usados = blocos.length;
  const montar = (n: number) => [cabecalho, "", ...blocos.slice(0, n)].join("\n").trim();
  while (usados > 0 && montar(usados).length > LIMITE_MENSAGEM) usados--;
  return montar(usados);
}

/** (C) Parte no automático, parte para abordagem manual: separa claramente e só pede CONTATADO/RECUSOU dos manuais. */
function mensagemOperadorMisto(d: DadosConvite, automaticos: CandidatoMensagem[], manuais: CandidatoMensagem[], modelo?: ModeloCobranca): string {
  const convite = textoConvite(d, modelo);
  const cabecalho = [
    "PedreirosBR — operador: pedido sem profissional na cidade.",
    `Pedido: ${d.servico} em ${d.cidade}/${d.uf}${trechoPorte(d)}.`,
    "Parte dos candidatos já está no recrutamento automático pelo número de recrutamento (NÃO reaborde esses). Os demais ficam para você chamar.",
  ].join("\n");
  const linhasAuto = automaticos.map((c, i) => `${i + 1}. ${c.nome} — ${linhaNota(c)} (${marcadorAuto(estadoDe(c))})`);
  const blocosManual = manuais.map((c, i) => `${i + 1}. ${c.nome} — ${linhaNota(c)} [${c.codigo}]\n${linkWaMe(c.telefone, convite)}`);
  const rodape = "Depois de falar com os que você chamou, marque aqui: CONTATADO <código> ou RECUSOU <código>.";
  // O cabeçalho, o bloco automático e o rodapé nunca são cortados; apenas candidatos MANUAIS do fim saem,
  // nunca pela metade (preserva o link wa.me inteiro e as instruções de moderação).
  let usados = blocosManual.length;
  const montar = (n: number) => [
    cabecalho, "", "Já no automático (não reabordar):", ...linhasAuto, "",
    "Para você chamar:", ...blocosManual.slice(0, n), "", rodape,
  ].join("\n").trim();
  while (usados > 0 && montar(usados).length > LIMITE_MENSAGEM) usados--;
  return montar(usados);
}
