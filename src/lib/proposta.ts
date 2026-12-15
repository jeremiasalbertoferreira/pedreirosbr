/**
 * Proposta ao pedreiro — fonte única dos números e textos do modelo novo.
 *
 * O pedreiro entra de graça (perfil público grátis) e recebe os primeiros
 * PEDIDOS_GRATIS_LIMITE clientes sem pagar. Depois disso ele decide ANTES de cada
 * cobrança: PRECO_POR_CLIENTE_CENTAVOS por cliente (vê o serviço e a região e só
 * recebe o telefone depois de pagar), ou a assinatura mensal ASSINATURA_VALOR_CENTAVOS
 * para receber todos. Sem fidelidade, sem exclusividade, sem garantia de quantidade.
 * Cada pedido vai a um único profissional.
 *
 * Todos os valores vêm do ambiente com padrão seguro — parse fail-closed no estilo de
 * demanda.ts: valor ausente, vazio ou inválido cai no padrão. Nenhuma página ou mensagem
 * repete número fixo: todo texto voltado ao pedreiro usa só estes helpers.
 */

import type { Lead } from "@prisma/client";
import { CONSENT_VERSION_PROFISSIONAL } from "./public-request";
import { disjuntorPausado } from "./disjuntor";

type Env = Record<string, string | undefined>;

/**
 * Data da mudança para preço por tamanho da obra (fase 19). O aviso de novidade só vale para profissionais
 * cadastrados ANTES desta data; o banner do painel/para-pedreiros aparece por 30 dias a partir daqui.
 */
export const DATA_PRECO_POR_PORTE = new Date("2026-12-15T00:00:00-03:00");

/** Inteiro dentro da faixa, ou o padrão. Nunca parseInt: "20abc" e "0" caem no padrão (fail-closed). */
function inteiroEntre(valor: string | undefined, min: number, max: number, padrao: number): number {
  if (valor === undefined || valor.trim() === "") return padrao;
  const n = Number(valor);
  return Number.isInteger(n) && n >= min && n <= max ? n : padrao;
}

/** Clientes grátis por pedreiro (contados POR PROFISSIONAL, nunca por cidade). Padrão 10. */
export function pedidosGratisLimite(env: Env = process.env): number {
  return inteiroEntre(env.PEDIDOS_GRATIS_LIMITE, 1, 100000, 10);
}

/**
 * Preço de um cliente avulso, em centavos. Padrão 2000 (R$ 20). PISO DE R$ 20 (2000 centavos): o modelo
 * é "R$ 20 por cliente" (visão do dono) e o experimento de preço por porte usa ESTE valor como piso —
 * então a config nunca aceita menos que R$ 20 (um valor menor cai no padrão de R$ 20, fail-closed).
 */
export function precoPorClienteCentavos(env: Env = process.env): number {
  return inteiroEntre(env.PRECO_POR_CLIENTE_CENTAVOS, 2000, 100000000, 2000);
}

// ---------------------------------------------------------------------------
// Preço por tamanho da obra (fase 19). Substitui o R$ 20 fixo por cliente: o preço do contato PAGO varia
// com o porte do pedido (pequeno/médio/grande). Piso = PRECO_POR_CLIENTE_CENTAVOS (nunca abaixo de R$ 20);
// teto de segurança por porte de R$ 200 (um valor de env acima disso cai no padrão, fail-closed). Mora aqui
// (nível baixo, puro, por ambiente) para experimentos.ts e os textos derivarem da mesma fonte, sem ciclo.
// ---------------------------------------------------------------------------

/**
 * Preço por tamanho da obra ATIVO? Padrão "on" (vale para TODOS os contatos PAGO). "off" volta ao preço
 * fixo PRECO_POR_CLIENTE_CENTAVOS, idêntico ao de hoje. Parse fail-closed (qualquer "off"/"false"/"0" desliga).
 */
export function precoPorPorteAtivo(env: Env = process.env): boolean {
  const v = (env.PRECO_POR_PORTE ?? "on").trim().toLowerCase();
  return v !== "off" && v !== "false" && v !== "0";
}

/** Teto de segurança por porte: R$ 200. Um valor de env acima disso é ignorado (cai no padrão). */
const TETO_PORTE_CENTAVOS = 20000;

/** Inteiro de porte com teto: dentro de [1, teto] ou o padrão (fail-closed). */
function porteCentavos(valor: string | undefined, padrao: number): number {
  return inteiroEntre(valor, 1, TETO_PORTE_CENTAVOS, padrao);
}

/**
 * Preços por porte, em centavos. Piso = PRECO_POR_CLIENTE_CENTAVOS: nenhum porte fica abaixo dele. Padrões
 * da fase 19: pequeno R$ 20, médio R$ 35, grande R$ 50. Teto de segurança por porte de R$ 200.
 */
export function precosPorPorte(env: Env = process.env): { pequeno: number; medio: number; grande: number; piso: number } {
  // Piso = PRECO_POR_CLIENTE_CENTAVOS, porém NUNCA acima do teto de segurança no modo por porte: assim um
  // piso mal configurado (ex.: R$ 250) não empurra todos os portes acima de R$ 200.
  const piso = Math.min(precoPorClienteCentavos(env), TETO_PORTE_CENTAVOS);
  const comPiso = (v: number) => Math.max(piso, v);
  return {
    piso,
    pequeno: comPiso(porteCentavos(env.PRECO_PORTE_PEQUENO_CENTAVOS, 2000)),
    medio: comPiso(porteCentavos(env.PRECO_PORTE_MEDIO_CENTAVOS, 3500)),
    grande: comPiso(porteCentavos(env.PRECO_PORTE_GRANDE_CENTAVOS, 5000)),
  };
}

/**
 * Porte do pedido, derivado do snapshot que o SERVIDOR grava em Lead.resultado na criação do pedido
 * (src/app/api/lead/route.ts): `valorMaxCentavos` (teto estimado da faixa) e `areaM2` (área efetiva). São
 * os ÚNICOS sinais numéricos persistidos — nada de texto livre. Usa o valor quando houver; senão a área; na
 * falta de qualquer sinal (pedido legado, calculadora de quantidade sem área, link /ir sem cálculo),
 * "pequeno" (conservador — cai no piso). Nunca lança. Faixas: grande ≥ R$ 5.000, médio ≥ R$ 1.500.
 */
export function porteDoPedido(lead: Pick<Lead, "resultado">): "pequeno" | "medio" | "grande" {
  const r = (lead.resultado ?? null) as Record<string, unknown> | null;
  if (r && typeof r === "object") {
    const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
    const valor = num(r.valorMaxCentavos);
    if (valor !== undefined) {
      if (valor >= 500000) return "grande";   // >= R$ 5.000 estimados
      if (valor >= 150000) return "medio";     // >= R$ 1.500 estimados
      return "pequeno";
    }
    const area = num(r.areaM2);
    if (area !== undefined) {
      if (area >= 100) return "grande";
      if (area >= 30) return "medio";
      return "pequeno";
    }
  }
  return "pequeno";
}

/** "de R$ 20 a R$ 50" — faixa de preço por porte (do menor ao maior porte, derivada da config). */
export function textoFaixaPorPorte(env: Env = process.env): string {
  const p = precosPorPorte(env);
  return `de ${reaisDeCentavos(p.pequeno)} a ${reaisDeCentavos(p.grande)}`;
}

/**
 * Fragmento "... por cliente" SEM o parêntese do aceite — para sentenças que já explicam o aceite. Porte
 * ligado: "de R$ 20 a R$ 50 por cliente, conforme o tamanho da obra". Desligado: "R$ 20 por cliente".
 */
export function textoFaixaCobranca(env: Env = process.env): string {
  if (precoPorPorteAtivo(env)) return `${textoFaixaPorPorte(env)} por cliente, conforme o tamanho da obra`;
  return `${textoPrecoPorCliente(env)} por cliente`;
}

/**
 * Fragmento canônico "... por cliente" para textos curtos e standalone (fonte única). Porte ligado:
 * "de R$ 20 a R$ 50 por cliente, conforme o tamanho da obra (você vê o valor antes de aceitar)".
 * Desligado: "R$ 20 por cliente".
 */
export function textoCobrancaPorCliente(env: Env = process.env): string {
  if (precoPorPorteAtivo(env)) return `${textoFaixaCobranca(env)} (você vê o valor antes de aceitar)`;
  return `${textoPrecoPorCliente(env)} por cliente`;
}

/**
 * Descrição do porte de um pedido para a oferta. A faixa MONETÁRIA só entra quando o porte veio de uma
 * estimativa de valor (`comEstimativa`); quando veio da área ou da falta de dados, mostra só o tamanho —
 * não afirma uma estimativa em reais que não existe.
 */
export function descricaoPorte(porte: "pequeno" | "medio" | "grande", comEstimativa = true): string {
  if (!comEstimativa) {
    return porte === "grande" ? "Obra grande" : porte === "medio" ? "Obra média" : "Obra pequena";
  }
  switch (porte) {
    case "grande": return "Obra grande (estimativa de R$ 5.000 ou mais)";
    case "medio": return "Obra média (estimativa entre R$ 1.500 e R$ 5.000)";
    default: return "Obra pequena (estimativa abaixo de R$ 1.500)";
  }
}

/** Aviso único (dentro do produto) da mudança para preço por tamanho da obra. Deriva os números da config. */
export function textoNovidadePrecoPorPorte(env: Env = process.env): string {
  const p = precosPorPorte(env);
  const g = pedidosGratisLimite(env);
  return `Novidade: desde 15/12/2026 o valor por cliente varia com o tamanho da obra ` +
    `(${reaisDeCentavos(p.pequeno)}, ${reaisDeCentavos(p.medio)} ou ${reaisDeCentavos(p.grande)}). ` +
    `Os ${g} grátis e a assinatura não mudaram.`;
}

/** Banner discreto do aviso de novidade vale por 30 dias a partir da mudança (fase 19b). Só com porte ligado. */
export function avisoPrecoPorteVigente(env: Env = process.env, agora: Date = new Date()): boolean {
  if (!precoPorPorteAtivo(env)) return false;
  const fim = DATA_PRECO_POR_PORTE.getTime() + 30 * 86400000;
  return agora.getTime() >= DATA_PRECO_POR_PORTE.getTime() && agora.getTime() < fim;
}

/**
 * Assinatura mensal, em centavos. Preferimos ASSINATURA_VALOR_CENTAVOS; na ausência dela,
 * aceitamos o legado ASAAS_VALOR_ASSINATURA (em reais) convertido para centavos, para não
 * divergir do valor que a cobrança de assinatura ainda usa. Padrão 9700 (R$ 97, hipótese a validar).
 */
export function assinaturaValorCentavos(env: Env = process.env): number {
  const direto = env.ASSINATURA_VALOR_CENTAVOS;
  if (direto !== undefined && direto.trim() !== "") return inteiroEntre(direto, 1, 100000000, 9700);
  const legado = env.ASAAS_VALOR_ASSINATURA;
  if (legado !== undefined && legado.trim() !== "") {
    const reais = Number(legado);
    // Valida DEPOIS de converter para centavos: um valor que arredonda para menos de 1 centavo
    // (ex.: "0.001") cai no padrão, em vez de virar zero.
    const centavos = Math.round(reais * 100);
    if (Number.isFinite(reais) && reais <= 1000000 && centavos >= 1) return centavos;
  }
  return 9700;
}

/**
 * O modelo por cliente/assinatura está ATIVO quando a cobrança está ligada (`ASAAS_BILLING_ENABLED=true`):
 * aí os textos deixam de dizer "em implantação" e passam a descrever a cobrança real (depois dos grátis,
 * R$ por cliente ou assinatura). Sem a cobrança ligada, os contatos seguem grátis "por enquanto" e o texto
 * é honesto quanto a isso. `MODELO_POR_CLIENTE_ATIVO` continua aceito como override explícito
 * ("true"/"false") para cenários de homologação; na ausência dele, vale o estado real da cobrança.
 */
export function modeloPorClienteAtivo(env: Env = process.env): boolean {
  // Pausado pelo disjuntor (fase 6): o texto NÃO anuncia cobrança ativa (vale `cobrancaTemporariamentePausada`).
  if (disjuntorPausado(env)) return false;
  const override = (env.MODELO_POR_CLIENTE_ATIVO ?? "").trim().toLowerCase();
  if (override === "true") return true;
  if (override === "false") return false;
  // Mesma condição da emissão (asaas.cobrancaAutomaticaHabilitada): billing ligado E Asaas configurado.
  // Replicado aqui para evitar ciclo de import; assim o texto não anuncia cobrança sem o Asaas pronto.
  return cobrancaConfigurada(env);
}

/** Billing ligado E Asaas configurado, IGNORANDO o disjuntor: a cobrança está montada, ainda que pausada. */
function cobrancaConfigurada(env: Env = process.env): boolean {
  const override = (env.MODELO_POR_CLIENTE_ATIVO ?? "").trim().toLowerCase();
  if (override === "true") return true;
  if (override === "false") return false;
  return (env.ASAAS_BILLING_ENABLED ?? "").trim().toLowerCase() === "true" &&
    !!env.ASAAS_API_KEY && ["sandbox", "production"].includes((env.ASAAS_ENV ?? "").trim());
}

/**
 * Cobrança montada, porém PAUSADA agora pelo disjuntor (fase 6). Distingue, no texto, a pausa temporária
 * (a cobrança existe e volta ao religar) da fase "em implantação" (a cobrança ainda nem foi montada).
 */
export function cobrancaTemporariamentePausada(env: Env = process.env): boolean {
  return cobrancaConfigurada(env) && disjuntorPausado(env);
}

/** Estado único da cobrança para o texto das páginas/mensagens: ativa | pausada | implantação. */
export function estadoCobranca(env: Env = process.env): "ativa" | "pausada" | "implantacao" {
  if (modeloPorClienteAtivo(env)) return "ativa";
  if (cobrancaTemporariamentePausada(env)) return "pausada";
  return "implantacao";
}

/**
 * Frase curta e honesta sobre a cobrança para as páginas (fonte única). Uma decisão para todos os textos:
 * ativa descreve a cobrança real; pausada diz que está temporariamente pausada; implantação diz que está
 * sendo liberada. Em pausada/implantação nada é cobrado.
 */
export function fraseCobrancaCurta(env: Env = process.env): string {
  const gratis = pedidosGratisLimite(env);
  switch (estadoCobranca(env)) {
    case "ativa":
      return `Os primeiros ${gratis} clientes são grátis; depois, ${textoCobrancaPorCliente(env)} ou a assinatura mensal de ${textoAssinaturaMensal(env)}.`;
    case "pausada":
      return `A cobrança está temporariamente pausada: os primeiros ${gratis} clientes são grátis e, por enquanto, nada é cobrado depois deles.`;
    default:
      return `A cobrança está em implantação (primeiros ${gratis} clientes grátis, depois por cliente ou assinatura).`;
  }
}

/**
 * Oferta do Pro (assinatura mensal) para o onboarding e a área do pedreiro (fase 10). Texto curto e
 * honesto: assinatura pelo valor de proposta.ts, recebe os clientes sem pagar por contato, cancela quando
 * quiser (sem fidelidade). SÓ aparece quando a cobrança está ATIVA (estadoCobranca "ativa"); com a cobrança
 * pausada ou em implantação devolve "" — não oferece. Sem urgência falsa; o comando ASSINAR já existe.
 */
export function ofertaProTexto(env: Env = process.env): string {
  // Mesma condição EFETIVA da emissão (asaas.cobrancaAutomaticaHabilitada): billing ligado + Asaas
  // configurado + disjuntor não pausado. IGNORA o override de texto MODELO_POR_CLIENTE_ATIVO — a oferta só
  // existe quando dá para assinar de verdade. (Replicado aqui para não criar ciclo de import com asaas.ts.)
  const billing = (env.ASAAS_BILLING_ENABLED ?? "").trim().toLowerCase() === "true" &&
    !!env.ASAAS_API_KEY && ["sandbox", "production"].includes((env.ASAAS_ENV ?? "").trim());
  if (!billing || disjuntorPausado(env)) return "";
  // O comando ASSINAR só libera a assinatura DEPOIS dos clientes grátis (assinarModeloNovo), então o convite
  // diz exatamente isso — sem urgência falsa e sem mandar assinar antes da hora.
  return (
    `PedreirosBR Pro: assinatura de ${textoAssinaturaMensal(env)}/mês para receber os clientes sem pagar por ` +
    `contato, com cancelamento quando quiser (sem fidelidade). Quando seus clientes grátis acabarem, você ` +
    `pode assinar: envie ASSINAR.`
  );
}

/**
 * Oferta antiga de "vaga exclusiva por cidade" (R$ 97/mês, um por cidade). TRAVADA EM FALSE NO CÓDIGO
 * (decisão do dono, 08/12/2026): a variável de ambiente `OFERTA_VAGA_CIDADE_ENABLED` é IGNORADA — a
 * venda de vaga não reativa por deploy. O código legado (convite da fila, assento, cobrança de
 * território) permanece no repositório porém DORMENTE: nenhuma via de produção o alcança. Assinaturas
 * já existentes continuam honradas (webhook/cancelamento compartilhados). O parâmetro `env` é mantido
 * só por compatibilidade de assinatura; não é lido.
 */
export function ofertaVagaCidadeHabilitada(): boolean {
  return false;
}

/** "R$ 20", "R$ 97", "R$ 1.234,50" — espaço comum, sem ",00" quando o valor é redondo. */
export function reaisDeCentavos(centavos: number): string {
  const inteiro = Math.floor(centavos / 100);
  const resto = centavos % 100;
  const milhar = inteiro.toLocaleString("pt-BR");
  return resto === 0 ? `R$ ${milhar}` : `R$ ${milhar},${String(resto).padStart(2, "0")}`;
}

/** Ex.: "R$ 20". */
export function textoPrecoPorCliente(env: Env = process.env): string {
  return reaisDeCentavos(precoPorClienteCentavos(env));
}

/** Ex.: "R$ 97". */
export function textoAssinaturaMensal(env: Env = process.env): string {
  return reaisDeCentavos(assinaturaValorCentavos(env));
}

/** Ex.: "10 clientes grátis" / "1 cliente grátis". */
export function textoClientesGratis(env: Env = process.env): string {
  const n = pedidosGratisLimite(env);
  return `${n} ${n === 1 ? "cliente" : "clientes"} grátis`;
}

/** Props da proposta para o formulário de cadastro (componente cliente recebe só texto/números). */
export function propostaFormulario(env: Env = process.env) {
  return {
    gratisLimite: pedidosGratisLimite(env),
    precoCliente: textoPrecoPorCliente(env),
    cobrancaCliente: textoFaixaCobranca(env),
    assinatura: textoAssinaturaMensal(env),
    modeloAtivo: modeloPorClienteAtivo(env),
    estadoCobranca: estadoCobranca(env),
    consentVersion: CONSENT_VERSION_PROFISSIONAL,
  };
}

/**
 * Descrição do modelo para mensagens ao pedreiro e como base dos textos das páginas.
 * Enquanto `MODELO_POR_CLIENTE_ATIVO` estiver desligado (fase 1), a cobrança é apresentada como
 * "em implantação" — o que já vale é o perfil grátis e a preferência de receber contatos. Em todos
 * os casos: antes de qualquer cobrança o profissional recebe o preço e só paga se aceitar. Sem
 * promessa de quantidade, sem exclusividade, sem datas.
 */
export function descricaoPropostaPedreiro(env: Env = process.env): string {
  const comoVaiFuncionar =
    `Como a cobrança vai funcionar: os primeiros ${textoClientesGratis(env)}; depois, ` +
    `${textoFaixaCobranca(env)} ou uma assinatura mensal de ${textoAssinaturaMensal(env)}. ` +
    `Antes de qualquer cobrança você recebe o preço e só paga se aceitar. Sem fidelidade e sem ` +
    `garantia de quantidade. Cada pedido vai a um único profissional.`;
  if (cobrancaTemporariamentePausada(env)) {
    return (
      `Hoje seu perfil é grátis e você pode ativar a preferência de receber os contatos de clientes da ` +
      `sua cidade. A cobrança está temporariamente pausada: por enquanto, depois dos clientes grátis os ` +
      `próximos contatos ficam em espera e nada é cobrado. ${comoVaiFuncionar}`
    );
  }
  if (!modeloPorClienteAtivo(env)) {
    return (
      `Hoje seu perfil é grátis e você já pode ativar a preferência de receber os contatos de ` +
      `clientes da sua cidade; o recebimento está sendo liberado por aqui. ${comoVaiFuncionar}`
    );
  }
  return (
    `Você entra de graça e recebe os primeiros ${textoClientesGratis(env)}. Depois, ` +
    `${textoFaixaCobranca(env)} — você vê o serviço, a região e o valor, e só recebe o telefone ` +
    `depois de aceitar — ou a assinatura mensal de ${textoAssinaturaMensal(env)}, sem pagar por contato. ` +
    `Antes de qualquer cobrança você recebe o preço e só paga se aceitar. Sem fidelidade e sem ` +
    `garantia de quantidade. Cada pedido vai a um único profissional.`
  );
}
