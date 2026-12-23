/**
 * Transição entre dois apps/contas da Meta — SÓ PARA RECEBER.
 *
 * Quando os números mudam de conta (WABA) e de app, por um tempo podem chegar webhooks assinados pela chave
 * secreta do app antigo e do novo, com o phone_number_id antigo e o novo. Com uma chave só, um dos lados é
 * recusado (403); com um ID só, a mensagem do outro recebe 200 e se perde em silêncio.
 *
 * As variáveis *_TRANSICAO dizem o que MAIS aceitar na entrada, além do valor principal. Vazias (padrão),
 * nada muda. Elas NUNCA são usadas para enviar: envio usa sempre WHATSAPP_TOKEN e os IDs principais.
 *
 * Passo a passo e volta atrás: docs/WHATSAPP_META_SETUP.md §11.
 */
import { numeroRecrutamento } from "./captacao/config";

type Env = Record<string, string | undefined>;

const ler = (valor: string | undefined) => (valor ?? "").trim();

/** Chaves secretas aceitas na assinatura do webhook. Sem a principal, nenhuma vale (fail-closed). */
export function segredosDoApp(env: Env = process.env): string[] {
  const principal = env.WHATSAPP_APP_SECRET;
  if (!principal) return [];
  const extra = ler(env.WHATSAPP_APP_SECRET_TRANSICAO);
  return extra && extra !== principal ? [principal, extra] : [principal];
}

/**
 * IDs do número OFICIAL aceitos na entrada. O ID extra é ignorado se coincidir com qualquer ID de
 * recrutamento configurado: os dois fluxos são isolados e um engano aqui não pode misturá-los.
 */
export function numerosOficiais(env: Env = process.env): string[] {
  const principal = env.WHATSAPP_PHONE_NUMBER_ID;
  if (!principal) return [];
  const extra = ler(env.WHATSAPP_PHONE_NUMBER_ID_TRANSICAO);
  const doRecrutamento = [
    ler(env.WHATSAPP_RECRUTAMENTO_PHONE_NUMBER_ID), ler(env.WHATSAPP_RECRUTAMENTO_PHONE_NUMBER_ID_TRANSICAO),
  ];
  return extra && extra !== principal && !doRecrutamento.includes(extra) ? [principal, extra] : [principal];
}

/**
 * IDs do número de RECRUTAMENTO aceitos na entrada. Sem o número principal de recrutamento, o fluxo continua
 * desligado. O ID extra é ignorado se coincidir com qualquer ID oficial (principal ou de transição).
 */
export function numerosRecrutamento(env: Env = process.env): string[] {
  const principal = numeroRecrutamento(env);
  if (!principal) return [];
  const extra = ler(env.WHATSAPP_RECRUTAMENTO_PHONE_NUMBER_ID_TRANSICAO);
  const oficiais = [ler(env.WHATSAPP_PHONE_NUMBER_ID), ler(env.WHATSAPP_PHONE_NUMBER_ID_TRANSICAO)];
  return extra && extra !== principal && !oficiais.includes(extra) ? [principal, extra] : [principal];
}
