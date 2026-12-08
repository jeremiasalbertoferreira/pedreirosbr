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

import { CONSENT_VERSION_PROFISSIONAL } from "./public-request";
import { disjuntorPausado } from "./disjuntor";

type Env = Record<string, string | undefined>;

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
      return `Os primeiros ${gratis} clientes são grátis; depois, ${textoPrecoPorCliente(env)} por cliente ou a assinatura mensal de ${textoAssinaturaMensal(env)}.`;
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
    `${textoPrecoPorCliente(env)} por cliente ou uma assinatura mensal de ${textoAssinaturaMensal(env)}. ` +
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
    `${textoPrecoPorCliente(env)} por cliente (você vê o serviço e a região e só recebe o telefone ` +
    `depois de aceitar) ou a assinatura mensal de ${textoAssinaturaMensal(env)}, sem pagar por contato. ` +
    `Antes de qualquer cobrança você recebe o preço e só paga se aceitar. Sem fidelidade e sem ` +
    `garantia de quantidade. Cada pedido vai a um único profissional.`
  );
}
